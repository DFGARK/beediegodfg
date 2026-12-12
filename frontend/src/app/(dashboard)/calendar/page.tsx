'use client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Download, Pencil, Trash2, X, Search, Layers } from 'lucide-react';
import api from '@/lib/axios';
import { useAuthStore } from '@/store/authStore';
import { useGrades } from '@/lib/useGrades';
import { usePersistedState } from '@/lib/usePersistedState';
import Modal from '@/components/ui/Modal';
import { CalendarDay, CalendarDayType, CalendarException, CalendarScope } from '@/types';
import {
  TYPES, TYPE_LABEL, TYPE_DEFAULTS, TYPE_STYLE, MONTHS, WEEKDAYS, MANAGERS, addDays, daysBetween, fmtDay, longDay,
  mondayOf, monthGrid, rangeDays, todayGt,
} from '@/lib/calendarMeta';

type View = 'month' | 'week' | 'year' | 'list';
interface Filters { view: View; cursor: string; grade: string; section: string; type: string }
const INITIAL = (): Filters => ({ view: 'month', cursor: todayGt(), grade: '', section: '', type: '' });

const field = 'w-full border border-gray-200 rounded-lg px-3 py-2 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-[#F5C400]';
const label = 'block text-xs font-medium text-gray-700 mb-1';
const errText = (e: unknown, fallback: string) => (e as { response?: { data?: { error?: string } } })?.response?.data?.error || fallback;

interface Form {
  name: string; type: CalendarDayType; customType: string; scope: CalendarScope; gradeNames: string[]; gradeIds: string[];
  students: { id: string; label: string }[]; reason: string; notes: string; startTime: string; endTime: string; lateTime: string;
  mandatory: boolean; countsAttendance: boolean; separateAttendance: boolean; method: string; location: string; responsible: string;
}
const emptyForm = (): Form => ({
  name: '', type: 'HOLIDAY', customType: '', scope: 'SCHOOL', gradeNames: [], gradeIds: [], students: [], reason: '', notes: '',
  startTime: '', endTime: '', lateTime: '', mandatory: true, countsAttendance: false, separateAttendance: false, method: '', location: '', responsible: '',
});
// Valores por defecto del tipo: una actividad opcional no cierra la jornada (sigue siendo día escolar).
const defaultsFor = (type: CalendarDayType, mandatory: boolean) => {
  const [counts, separate] = TYPE_DEFAULTS[type];
  return { countsAttendance: !mandatory && separate ? true : counts, separateAttendance: separate };
};
const fromException = (e: CalendarException): Form => ({
  name: e.name, type: e.type, customType: e.customType || '', scope: e.scope,
  gradeNames: e.scopes.map(s => s.gradeName).filter(Boolean) as string[], gradeIds: e.scopes.map(s => s.gradeId).filter(Boolean) as string[],
  students: e.scopes.filter(s => s.studentId).map(s => ({ id: s.studentId as string, label: 'Estudiante seleccionado' })),
  reason: e.reason || '', notes: e.notes || '', startTime: e.startTime || '', endTime: e.endTime || '', lateTime: e.lateTime || '',
  mandatory: e.mandatory, countsAttendance: e.countsAttendance, separateAttendance: e.separateAttendance, method: e.method || '', location: e.location || '', responsible: e.responsible || '',
});

interface Pending { kind: 'CONFLICT' | 'RETROACTIVE'; data: ApiRanges; retry: (flags: Record<string, boolean>) => Promise<void> }
interface ApiRanges {
  error?: string; conflicts?: { id: string; name: string; dateFrom: string; dateTo: string }[];
  ranges?: { range: { from: string; to: string }; conflicts: { id: string; name: string }[]; overrides: { id: string; name: string }[];
    retroactive: null | { from: string; to: string; days: number; students: number; existingRecords: Record<string, number>; totalRecords: number; effect: string; message: string } }[];
  retroactive?: { from: string; to: string; days: number; students: number; existingRecords: Record<string, number>; totalRecords: number; effect: string; message: string };
}

export default function CalendarPage() {
  const role = useAuthStore(s => s.user?.role) || '';
  const canManage = MANAGERS.includes(role);
  const { grades, gradeNames, sectionsFor } = useGrades();
  const [f, setF, ready] = usePersistedState<Filters>('attendvo:calendar:filters', INITIAL());
  const set = (p: Partial<Filters>) => setF(prev => ({ ...prev, ...p }));
  const today = todayGt();

  const [items, setItems] = useState<CalendarException[]>([]);
  const [days, setDays] = useState<Record<string, CalendarDay>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const [sel, setSel] = useState<string[]>([]);
  const [anchor, setAnchor] = useState('');
  const [multi, setMulti] = useState(false);
  const [form, setForm] = useState<Form>(emptyForm());
  const [touched, setTouched] = useState(false);
  const [editing, setEditing] = useState<CalendarException | null>(null);
  const [saving, setSaving] = useState(false);
  const [pending, setPending] = useState<Pending | null>(null);
  const [confirmDel, setConfirmDel] = useState<CalendarException | null>(null);
  const [sq, setSq] = useState('');
  const [found, setFound] = useState<{ id: string; firstName: string; lastName: string; studentCode: string }[]>([]);

  const year = Number(f.cursor.slice(0, 4));
  // Rango visible en cada vista (para pedir al servidor la resolución día por día).
  const range = useMemo<[string, string]>(() => {
    if (f.view === 'year') return [`${year}-01-01`, `${year}-12-31`];
    if (f.view === 'week') { const m = mondayOf(f.cursor); return [m, addDays(m, 6)]; }
    const g = monthGrid(f.cursor); return [g[0], g[41]];
  }, [f.view, f.cursor, year]);

  const gradeId = useMemo(() => (f.grade && f.section ? grades.find(g => g.name === f.grade && g.section === f.section)?.id || '' : ''), [grades, f.grade, f.section]);

  const load = useCallback(async () => {
    if (!ready) return;
    setLoading(true); setError('');
    try {
      const params: Record<string, string> = { from: `${year}-01-01`, to: `${year}-12-31` };
      if (f.grade) params.grade = f.grade;
      if (f.section) params.section = f.section;
      if (f.type) params.type = f.type;
      const reqs: Promise<unknown>[] = [api.get<CalendarException[]>('/calendar', { params }).then(r => setItems(r.data))];
      if (f.view !== 'list') {
        const dp: Record<string, string> = { from: range[0], to: range[1] };
        if (gradeId) dp.gradeId = gradeId; else if (f.grade) dp.grade = f.grade;
        reqs.push(api.get<CalendarDay[]>('/calendar/days', { params: dp }).then(r => setDays(Object.fromEntries(r.data.map(d => [d.date, d])))));
      }
      await Promise.all(reqs);
    } catch (e) { setError(errText(e, 'No se pudo cargar el calendario.')); }
    setLoading(false);
  }, [ready, year, f.grade, f.section, f.type, f.view, range, gradeId]);
  useEffect(() => { load(); }, [load]);

  // Búsqueda de estudiantes para reglas por estudiante.
  useEffect(() => {
    if (form.scope !== 'STUDENTS' || sq.trim().length < 2) { setFound([]); return; }
    const id = setTimeout(() => {
      api.get('/students', { params: { search: sq.trim(), limit: 6 } }).then(r => setFound(r.data)).catch(() => setFound([]));
    }, 250);
    return () => clearTimeout(id);
  }, [sq, form.scope]);

  // ---------- Selección: clic = una fecha; Ctrl/⌘ o "varias" = sumar; Mayús = rango ----------
  const pick = (day: string, ev?: { shiftKey?: boolean; ctrlKey?: boolean; metaKey?: boolean }) => {
    if (editing) return;
    if (ev?.shiftKey && anchor) {
      const [a, b] = anchor <= day ? [anchor, day] : [day, anchor];
      if (daysBetween(a, b) <= 366) setSel(rangeDays(a, b));
      return;
    }
    setAnchor(day);
    if (multi || ev?.ctrlKey || ev?.metaKey) setSel(p => (p.includes(day) ? p.filter(x => x !== day) : [...p, day].sort()));
    else setSel(p => (p.length === 1 && p[0] === day ? [] : [day]));
  };
  const clearSel = () => { setSel([]); setEditing(null); setForm(emptyForm()); setTouched(false); setSq(''); };

  const setField = <K extends keyof Form>(k: K, v: Form[K]) => setForm(p => {
    const next = { ...p, [k]: v };
    if ((k === 'type' || k === 'mandatory') && !touched) Object.assign(next, defaultsFor(next.type, next.mandatory));
    return next;
  });
  const toggleIn = (k: 'gradeNames' | 'gradeIds', v: string) => setForm(p => ({ ...p, [k]: p[k].includes(v) ? p[k].filter(x => x !== v) : [...p[k], v] }));

  const rulesOn = (day: string) => items.filter(e => e.dateFrom.slice(0, 10) <= day && day <= e.dateTo.slice(0, 10));
  const selRules = useMemo(() => (sel.length === 1 ? rulesOn(sel[0]) : []), [sel, items]); // eslint-disable-line react-hooks/exhaustive-deps

  const payload = () => {
    const b: Record<string, unknown> = {
      name: form.name.trim(), type: form.type, scope: form.scope, mandatory: form.mandatory,
      countsAttendance: form.countsAttendance, separateAttendance: form.separateAttendance,
      reason: form.reason || null, notes: form.notes || null, location: form.location || null, responsible: form.responsible || null,
      startTime: form.startTime || null, endTime: form.endTime || null, lateTime: form.lateTime || null, method: form.method || null,
    };
    if (form.type === 'CUSTOM') b.customType = form.customType;
    if (form.scope === 'GRADES') b.gradeNames = form.gradeNames;
    if (form.scope === 'SECTIONS') b.gradeIds = form.gradeIds;
    if (form.scope === 'STUDENTS') b.studentIds = form.students.map(s => s.id);
    if (editing) { b.dateFrom = editing.dateFrom.slice(0, 10); b.dateTo = editing.dateTo.slice(0, 10); } else b.dates = sel;
    return b;
  };

  const save = async (flags: Record<string, boolean> = {}) => {
    setSaving(true); setError(''); setNotice('');
    try {
      const body = { ...payload(), ...flags };
      if (editing) await api.put(`/calendar/${editing.id}`, body); else await api.post('/calendar', body);
      setPending(null); setNotice(editing ? 'Excepción actualizada.' : `Excepción guardada para ${sel.length} ${sel.length === 1 ? 'día' : 'días'}.`);
      clearSel(); await load();
    } catch (e) {
      const data = (e as { response?: { status?: number; data?: ApiRanges & { code?: string } } })?.response;
      if (data?.status === 409 && (data.data?.code === 'CONFLICT' || data.data?.code === 'RETROACTIVE')) {
        const kind = data.data.code as 'CONFLICT' | 'RETROACTIVE';
        setPending({ kind, data: data.data, retry: (extra) => save({ ...flags, ...extra }) });
      } else setError(errText(e, 'No se pudo guardar la excepción.'));
    }
    setSaving(false);
  };

  const submit = () => {
    if (!form.name.trim()) { setError('Escribe el nombre de la actividad o día.'); return; }
    if (!editing && !sel.length) { setError('Selecciona al menos una fecha en el calendario.'); return; }
    save();
  };

  const remove = async (e: CalendarException, confirmRetro = false) => {
    setError('');
    try {
      await api.delete(`/calendar/${e.id}`, { params: confirmRetro ? { confirmRetroactive: 'true' } : {} });
      setConfirmDel(null); setPending(null); setNotice('Excepción eliminada. Los registros de asistencia no se borran.'); clearSel(); await load();
    } catch (err) {
      const r = (err as { response?: { status?: number; data?: ApiRanges & { code?: string } } })?.response;
      if (r?.status === 409 && r.data?.code === 'RETROACTIVE') setPending({ kind: 'RETROACTIVE', data: r.data, retry: async () => { await remove(e, true); } });
      else setError(errText(err, 'No se pudo eliminar.'));
    }
  };

  const startEdit = (e: CalendarException) => {
    setEditing(e); setForm(fromException(e)); setTouched(true); setSel([e.dateFrom.slice(0, 10)]); setNotice(''); setError('');
  };

  const exportExcel = async () => {
    try {
      const r = await api.get('/calendar/export', { params: { year }, responseType: 'blob' });
      const name = /filename="([^"]+)"/.exec(r.headers['content-disposition'] || '')?.[1] || `ATTENDVO_Calendario_Escolar_${year}.xlsx`;
      const url = URL.createObjectURL(r.data); const a = document.createElement('a'); a.href = url; a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch { setError('No se pudo descargar el calendario.'); }
  };

  // ---------- Navegación ----------
  const move = (dir: 1 | -1) => {
    const d = new Date(`${f.cursor}T00:00:00Z`);
    if (f.view === 'week') set({ cursor: addDays(f.cursor, 7 * dir) });
    else if (f.view === 'year') set({ cursor: `${year + dir}-${f.cursor.slice(5)}` });
    else { d.setUTCMonth(d.getUTCMonth() + dir, 1); set({ cursor: d.toISOString().slice(0, 10) }); }
  };
  const title = f.view === 'year' ? String(year) : f.view === 'week' ? `${fmtDay(range[0])} – ${fmtDay(range[1])}` : `${MONTHS[Number(f.cursor.slice(5, 7)) - 1]} ${year}`;

  // Una fecha dentro de la vista: la información que pinta el calendario.
  const info = (day: string) => {
    const d = days[day];
    const wd = (new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7;
    const typeOk = (t: CalendarDayType | null) => !f.type || t === f.type;
    const acts = (d?.activities || []).filter(a => typeOk(a.type));
    const own = d?.type && typeOk(d.type) ? d : null;
    return { d, weekend: wd >= 5, own, acts, closed: d ? !d.counts : wd >= 5 };
  };
  const cellClass = (day: string, inMonth = true) => {
    const { own, closed, weekend } = info(day);
    const base = own?.type ? TYPE_STYLE[own.type].cell : closed || weekend ? 'bg-gray-50 text-gray-400' : 'bg-white text-gray-800';
    const selected = sel.includes(day) ? 'ring-2 ring-[#F5C400] bg-yellow-50' : '';
    return `${selected ? selected : base} ${inMonth ? '' : 'opacity-40'} ${day === today ? 'outline outline-2 outline-black' : ''}`;
  };

  const dayCell = (day: string, inMonth = true) => {
    const { d, own, acts, closed } = info(day);
    return (
      <button key={day} type="button" onClick={(e) => pick(day, e)} aria-pressed={sel.includes(day)} aria-label={`${longDay(day)}${d?.name ? ', ' + d.name : ''}`}
        className={`relative text-left rounded-lg p-1.5 sm:p-2 min-h-[56px] sm:min-h-[84px] border border-gray-100 transition-colors hover:border-[#F5C400] focus:outline-none focus-visible:ring-2 focus-visible:ring-[#F5C400] ${cellClass(day, inMonth)}`}>
        <span className={`text-xs sm:text-sm font-semibold ${day === today ? 'bg-black text-white rounded-full px-1.5' : ''}`}>{Number(day.slice(8))}</span>
        {own?.name && <span className="hidden sm:block mt-1 text-[11px] leading-tight font-medium break-words line-clamp-2">{own.name}</span>}
        {closed && !own?.name && info(day).weekend === false && <span className="hidden sm:block mt-1 text-[11px]">No escolar</span>}
        {d?.lateTime && <span className="hidden sm:block text-[10px] text-amber-800">Límite {d.lateTime}</span>}
        <span className="absolute bottom-1 right-1.5 flex gap-0.5">
          {own?.type && <span className={`w-2 h-2 rounded-full sm:hidden ${TYPE_STYLE[own.type].dot}`} />}
          {acts.slice(0, 3).map(a => <span key={a.id} title={a.name} className={`w-2 h-2 rounded-full ${TYPE_STYLE[a.type].dot}`} />)}
        </span>
      </button>
    );
  };

  const hasSelection = sel.length > 0;
  const sorted = [...sel].sort();
  const selText = sorted.length === 0 ? '' : sorted.length === 1 ? longDay(sorted[0]) : `${sorted.length} días (${fmtDay(sorted[0])} … ${fmtDay(sorted[sorted.length - 1])})`;
  const formRef = useRef<HTMLDivElement>(null);
  useEffect(() => { if (editing) formRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); }, [editing]);

  const scopeLabelOf = (e: CalendarException) => e.scope === 'SCHOOL' ? 'Todo el colegio' : e.scope === 'GRADES' ? e.scopes.map(s => s.gradeName).join(', ')
    : e.scope === 'SECTIONS' ? `${e.scopes.length} sección(es)` : `${e.scopes.length} estudiante(s)`;

  return (
    <div className="p-4 sm:p-6 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-gray-900">Calendario escolar</h1>
          <p className="text-sm text-gray-500">Gestiona actividades y días especiales</p>
        </div>
        <button onClick={exportExcel} className="flex items-center gap-2 px-3 py-2 border border-gray-200 rounded-lg text-sm hover:bg-gray-50"><Download size={15} />Exportar Excel</button>
      </div>

      {/* Barra: vistas, navegación y filtros */}
      <div className="bg-white border border-gray-200 rounded-xl p-3 space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <div role="tablist" aria-label="Vista" className="inline-flex bg-gray-100 rounded-lg p-1 text-sm">
            {([['month', 'Mensual'], ['week', 'Semanal'], ['year', 'Anual'], ['list', 'Listado']] as [View, string][]).map(([v, l]) => (
              <button key={v} role="tab" aria-selected={f.view === v} onClick={() => set({ view: v })} className={`px-3 py-1.5 rounded-md ${f.view === v ? 'bg-white shadow-sm font-medium text-gray-900' : 'text-gray-500 hover:text-gray-800'}`}>{l}</button>
            ))}
          </div>
          {f.view !== 'list' && (
            <div className="flex items-center gap-1 ml-auto">
              <button onClick={() => move(-1)} aria-label="Anterior" className="p-2 border border-gray-200 rounded-lg hover:bg-gray-50"><ChevronLeft size={16} /></button>
              <span className="min-w-[8.5rem] text-center text-sm font-semibold text-gray-900">{title}</span>
              <button onClick={() => move(1)} aria-label="Siguiente" className="p-2 border border-gray-200 rounded-lg hover:bg-gray-50"><ChevronRight size={16} /></button>
              <button onClick={() => set({ cursor: today })} className="ml-1 px-3 py-2 border border-gray-200 rounded-lg text-sm hover:bg-gray-50">Hoy</button>
            </div>
          )}
          {f.view === 'list' && (
            <div className="flex items-center gap-1 ml-auto">
              <button onClick={() => set({ cursor: `${year - 1}-01-01` })} aria-label="Año anterior" className="p-2 border border-gray-200 rounded-lg hover:bg-gray-50"><ChevronLeft size={16} /></button>
              <span className="min-w-[4rem] text-center text-sm font-semibold">{year}</span>
              <button onClick={() => set({ cursor: `${year + 1}-01-01` })} aria-label="Año siguiente" className="p-2 border border-gray-200 rounded-lg hover:bg-gray-50"><ChevronRight size={16} /></button>
            </div>
          )}
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
          <select aria-label="Grado" value={f.grade} onChange={e => set({ grade: e.target.value, section: '' })} className={field}><option value="">Todos los grados</option>{gradeNames.map(g => <option key={g}>{g}</option>)}</select>
          <select aria-label="Sección" value={f.section} onChange={e => set({ section: e.target.value })} className={field}><option value="">Todas las secciones</option>{sectionsFor(f.grade).map(s => <option key={s}>{s}</option>)}</select>
          <select aria-label="Tipo de actividad" value={f.type} onChange={e => set({ type: e.target.value })} className={`${field} col-span-2 sm:col-span-1`}><option value="">Todos los tipos</option>{TYPES.map(t => <option key={t} value={t}>{TYPE_LABEL[t]}</option>)}</select>
          {canManage && f.view !== 'list' && (
            <button onClick={() => setMulti(m => !m)} aria-pressed={multi} className={`col-span-2 sm:col-span-1 flex items-center justify-center gap-2 px-3 py-2 border rounded-lg text-sm ${multi ? 'border-[#F5C400] bg-yellow-50 font-medium' : 'border-gray-200 hover:bg-gray-50'}`}><Layers size={15} />Seleccionar varios días</button>
          )}
        </div>
        {canManage && f.view !== 'list' && <p className="text-xs text-gray-400">Clic en un día para seleccionarlo. Mayús + clic selecciona un rango; Ctrl/⌘ + clic (o el botón “Seleccionar varios días”) suma fechas sueltas.</p>}
      </div>

      {notice && <div role="status" className="rounded-lg bg-green-50 border border-green-200 text-green-800 text-sm px-3 py-2">{notice}</div>}
      {error && <div role="alert" className="rounded-lg bg-red-50 border border-red-200 text-red-700 text-sm px-3 py-2 flex justify-between gap-2">{error}<button onClick={() => setError('')} aria-label="Cerrar"><X size={14} /></button></div>}

      <div className="grid lg:grid-cols-[1fr_22rem] gap-4 items-start">
        <div className="min-w-0">
          {loading && !items.length && f.view === 'list' && <p className="text-sm text-gray-400 py-8 text-center">Cargando calendario...</p>}

          {f.view === 'month' && (
            <div className={`bg-white border border-gray-200 rounded-xl p-2 sm:p-3 ${loading ? 'opacity-70' : ''}`}>
              <div className="grid grid-cols-7 gap-1 mb-1">{WEEKDAYS.map(w => <div key={w} className="text-center text-xs font-medium text-gray-500 py-1">{w}</div>)}</div>
              <div className="grid grid-cols-7 gap-1">{monthGrid(f.cursor).map(d => dayCell(d, d.slice(0, 7) === f.cursor.slice(0, 7)))}</div>
            </div>
          )}

          {f.view === 'week' && (
            <div className={`bg-white border border-gray-200 rounded-xl divide-y divide-gray-100 ${loading ? 'opacity-70' : ''}`}>
              {rangeDays(range[0], range[1]).map(day => {
                const { d, own, acts, closed } = info(day);
                return (
                  <button key={day} onClick={(e) => pick(day, e)} className={`w-full text-left px-4 py-3 flex flex-wrap items-center gap-x-4 gap-y-1 hover:bg-gray-50 ${sel.includes(day) ? 'bg-yellow-50 ring-2 ring-inset ring-[#F5C400]' : ''}`}>
                    <span className="w-44 text-sm font-medium text-gray-900">{longDay(day)}{day === today && <span className="ml-2 text-[10px] bg-black text-white px-1.5 py-0.5 rounded-full">Hoy</span>}</span>
                    <span className={`text-xs px-2 py-1 rounded-full ${own?.type ? TYPE_STYLE[own.type].cell : closed ? 'bg-gray-100 text-gray-500' : 'bg-green-50 text-green-800'}`}>
                      {own?.name || (closed ? 'Sin clases' : 'Día escolar')}{d?.lateTime ? ` · límite ${d.lateTime}` : ''}
                    </span>
                    {acts.map(a => <span key={a.id} className={`text-xs px-2 py-1 rounded-full ${TYPE_STYLE[a.type].cell}`}>{a.name}{a.mandatory ? '' : ' (opcional)'}</span>)}
                  </button>
                );
              })}
            </div>
          )}

          {f.view === 'year' && (
            <div className={`grid sm:grid-cols-2 xl:grid-cols-3 gap-3 ${loading ? 'opacity-70' : ''}`}>
              {MONTHS.map((m, mi) => {
                const first = `${year}-${String(mi + 1).padStart(2, '0')}-01`;
                return (
                  <div key={m} className="bg-white border border-gray-200 rounded-xl p-3">
                    <button onClick={() => set({ view: 'month', cursor: first })} className="text-sm font-semibold text-gray-900 hover:underline mb-2">{m}</button>
                    <div className="grid grid-cols-7 gap-0.5 text-[10px] text-gray-400 mb-0.5">{WEEKDAYS.map(w => <span key={w} className="text-center">{w[0]}</span>)}</div>
                    <div className="grid grid-cols-7 gap-0.5">
                      {monthGrid(first).map(d => d.slice(0, 7) !== first.slice(0, 7)
                        ? <span key={d} />
                        : <button key={d} onClick={(e) => pick(d, e)} aria-label={`${longDay(d)}${days[d]?.name ? ', ' + days[d].name : ''}`} title={days[d]?.name || undefined} className={`aspect-square text-[11px] rounded ${cellClass(d)}`}>{Number(d.slice(8))}</button>)}
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {f.view === 'list' && (
            <div className="bg-white border border-gray-200 rounded-xl overflow-hidden">
              {items.length === 0 && !loading ? <p className="text-sm text-gray-500 text-center py-10">No hay actividades ni excepciones en {year} con esos filtros.</p> : (
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead className="bg-gray-50 text-xs text-gray-500"><tr><th className="text-left px-3 py-2">Fechas</th><th className="text-left px-3 py-2">Nombre</th><th className="text-left px-3 py-2">Tipo</th><th className="text-left px-3 py-2">Aplica a</th><th className="text-left px-3 py-2">Asistencia oficial</th>{canManage && <th className="px-3 py-2" />}</tr></thead>
                    <tbody className="divide-y divide-gray-100">
                      {items.map(e => (
                        <tr key={e.id}>
                          <td className="px-3 py-2 whitespace-nowrap">{e.dateFrom.slice(0, 10) === e.dateTo.slice(0, 10) ? fmtDay(e.dateFrom.slice(0, 10)) : `${fmtDay(e.dateFrom.slice(0, 10))} – ${fmtDay(e.dateTo.slice(0, 10))}`}</td>
                          <td className="px-3 py-2 font-medium text-gray-900">{e.name}{e.lateTime && <span className="block text-xs font-normal text-amber-700">Hora límite {e.lateTime}</span>}</td>
                          <td className="px-3 py-2"><span className={`text-xs px-2 py-1 rounded-full ${TYPE_STYLE[e.type].cell}`}>{e.type === 'CUSTOM' && e.customType ? e.customType : TYPE_LABEL[e.type]}</span></td>
                          <td className="px-3 py-2 text-gray-600">{scopeLabelOf(e)}</td>
                          <td className="px-3 py-2 text-gray-600">{e.countsAttendance ? 'Cuenta' : 'No cuenta'}{e.separateAttendance ? ' · asistencia propia' : ''}{e.mandatory ? '' : ' · opcional'}</td>
                          {canManage && <td className="px-3 py-2 text-right whitespace-nowrap">
                            <button onClick={() => startEdit(e)} aria-label={`Editar ${e.name}`} className="p-2 text-gray-500 hover:text-black"><Pencil size={15} /></button>
                            <button onClick={() => setConfirmDel(e)} aria-label={`Eliminar ${e.name}`} className="p-2 text-gray-500 hover:text-red-600"><Trash2 size={15} /></button>
                          </td>}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {f.view !== 'list' && (
            <div className="flex flex-wrap gap-x-4 gap-y-1 mt-3 text-xs text-gray-500" aria-label="Leyenda">
              {(['SUSPENSION', 'HOLIDAY', 'VOLUNTEERING', 'SPECIAL_SCHEDULE', 'MAKEUP'] as CalendarDayType[]).map(t => <span key={t} className="flex items-center gap-1.5"><span className={`w-3 h-3 rounded ${TYPE_STYLE[t].dot}`} />{t === 'HOLIDAY' ? 'No escolar (feriado/vacaciones)' : TYPE_LABEL[t]}</span>)}
              <span className="flex items-center gap-1.5"><span className="w-3 h-3 rounded bg-gray-100 border border-gray-200" />Fin de semana</span>
            </div>
          )}
        </div>

        {/* Panel lateral: detalle y configuración */}
        <aside ref={formRef} className="bg-white border border-gray-200 rounded-xl p-4 space-y-4 lg:sticky lg:top-4">
          {!hasSelection && (
            <div className="text-sm text-gray-500 space-y-2">
              <p className="font-medium text-gray-900">Selecciona uno o varios días</p>
              <p>{canManage ? 'Podrás marcar feriados, vacaciones, suspensiones, voluntariados, excursiones y horarios especiales, para todo el colegio o solo para ciertos grados y secciones.' : 'Toca un día para ver sus detalles.'}</p>
              <p className="text-xs text-gray-400">Un día no escolar no genera ausencias ni cuenta en el porcentaje de asistencia. Los registros RFID existentes se conservan.</p>
            </div>
          )}

          {hasSelection && (
            <>
              <div className="flex items-start justify-between gap-2">
                <div><p className="text-xs text-gray-500">{editing ? 'Editando' : 'Configurar'}</p><p className="text-sm font-semibold text-gray-900">{selText}</p></div>
                <button onClick={clearSel} aria-label="Quitar selección" className="p-1 text-gray-400 hover:text-gray-700"><X size={16} /></button>
              </div>

              {selRules.length > 0 && !editing && (
                <div className="space-y-2">
                  <p className="text-xs font-medium text-gray-700">Ya configurado para este día</p>
                  {selRules.map(e => (
                    <div key={e.id} className="border border-gray-100 rounded-lg p-2.5 text-sm">
                      <div className="flex justify-between gap-2">
                        <div className="min-w-0"><p className="font-medium text-gray-900 break-words">{e.name}</p>
                          <p className="text-xs text-gray-500">{e.type === 'CUSTOM' && e.customType ? e.customType : TYPE_LABEL[e.type]} · {scopeLabelOf(e)}</p>
                          <p className="text-xs text-gray-500">{e.countsAttendance ? 'Cuenta para asistencia oficial' : 'No cuenta para asistencia oficial'}{e.separateAttendance ? ' · con asistencia propia' : ''}</p>
                          {e.reason && <p className="text-xs text-gray-500 mt-1">{e.reason}</p>}</div>
                        {canManage && <div className="flex shrink-0">
                          <button onClick={() => startEdit(e)} aria-label={`Editar ${e.name}`} className="p-1.5 text-gray-500 hover:text-black"><Pencil size={14} /></button>
                          <button onClick={() => setConfirmDel(e)} aria-label={`Eliminar ${e.name}`} className="p-1.5 text-gray-500 hover:text-red-600"><Trash2 size={14} /></button>
                        </div>}
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {canManage && (
                <form onSubmit={(e) => { e.preventDefault(); submit(); }} className="space-y-3">
                  <p className="text-xs font-medium text-gray-700">{editing ? 'Modificar excepción' : 'Nueva excepción'}</p>
                  <div><label className={label} htmlFor="cal-name">Nombre de la actividad <span className="text-red-500">*</span></label><input id="cal-name" value={form.name} maxLength={100} onChange={e => setField('name', e.target.value)} className={field} placeholder="Ej.: Suspensión de clases" /></div>
                  <div><label className={label} htmlFor="cal-type">Tipo de día</label>
                    <select id="cal-type" value={form.type} onChange={e => setField('type', e.target.value as CalendarDayType)} className={field}>{TYPES.map(t => <option key={t} value={t}>{TYPE_LABEL[t]}</option>)}</select></div>
                  {form.type === 'CUSTOM' && <div><label className={label} htmlFor="cal-custom">Nombre del tipo</label><input id="cal-custom" value={form.customType} maxLength={50} onChange={e => setField('customType', e.target.value)} className={field} /></div>}

                  <fieldset className="space-y-2"><legend className={label}>Aplicar a</legend>
                    {([['SCHOOL', 'Todo el colegio'], ['GRADES', 'Grados específicos'], ['SECTIONS', 'Secciones específicas'], ['STUDENTS', 'Estudiantes específicos']] as [CalendarScope, string][]).map(([v, l]) => (
                      <label key={v} className="flex items-center gap-2 text-sm"><input type="radio" name="scope" checked={form.scope === v} onChange={() => setField('scope', v)} />{l}</label>
                    ))}
                    {form.scope === 'GRADES' && <div className="flex flex-wrap gap-1.5">{gradeNames.map(g => <button type="button" key={g} onClick={() => toggleIn('gradeNames', g)} aria-pressed={form.gradeNames.includes(g)} className={`px-2.5 py-1 rounded-full text-xs border ${form.gradeNames.includes(g) ? 'bg-[#F5C400] border-[#F5C400] font-medium' : 'border-gray-200 hover:bg-gray-50'}`}>{g}</button>)}</div>}
                    {form.scope === 'SECTIONS' && <div className="flex flex-wrap gap-1.5 max-h-36 overflow-y-auto">{grades.map(g => <button type="button" key={g.id} onClick={() => toggleIn('gradeIds', g.id)} aria-pressed={form.gradeIds.includes(g.id)} className={`px-2.5 py-1 rounded-full text-xs border ${form.gradeIds.includes(g.id) ? 'bg-[#F5C400] border-[#F5C400] font-medium' : 'border-gray-200 hover:bg-gray-50'}`}>{g.name} {g.section}</button>)}</div>}
                    {form.scope === 'STUDENTS' && (
                      <div className="space-y-2">
                        <div className="relative"><Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" /><input type="search" value={sq} onChange={e => setSq(e.target.value)} placeholder="Nombre, apellido o código..." className={`${field} pl-8`} /></div>
                        {found.map(s => <button type="button" key={s.id} onClick={() => { setForm(p => p.students.some(x => x.id === s.id) ? p : { ...p, students: [...p.students, { id: s.id, label: `${s.firstName} ${s.lastName}` }] }); setSq(''); setFound([]); }} className="w-full text-left px-3 py-1.5 text-sm border border-gray-100 rounded-lg hover:bg-gray-50">{s.firstName} {s.lastName} <span className="text-xs text-gray-400">{s.studentCode}</span></button>)}
                        <div className="flex flex-wrap gap-1.5">{form.students.map(s => <span key={s.id} className="inline-flex items-center gap-1 bg-yellow-50 border border-yellow-200 rounded-full px-2.5 py-1 text-xs">{s.label}<button type="button" aria-label={`Quitar ${s.label}`} onClick={() => setForm(p => ({ ...p, students: p.students.filter(x => x.id !== s.id) }))}><X size={11} /></button></span>)}</div>
                      </div>
                    )}
                  </fieldset>

                  <div className="grid grid-cols-3 gap-2">
                    <div><label className={label} htmlFor="cal-st">Inicio</label><input id="cal-st" type="time" value={form.startTime} onChange={e => setField('startTime', e.target.value)} className={field} /></div>
                    <div><label className={label} htmlFor="cal-en">Fin</label><input id="cal-en" type="time" value={form.endTime} onChange={e => setField('endTime', e.target.value)} className={field} /></div>
                    <div><label className={label} htmlFor="cal-late">Hora límite</label><input id="cal-late" type="time" value={form.lateTime} onChange={e => setField('lateTime', e.target.value)} className={field} /></div>
                  </div>
                  {form.lateTime && <p className="text-xs text-gray-500 -mt-1">La hora límite de llegada puntual de ese día pasa a ser {form.lateTime} (la tolerancia de tardanza se desplaza igual).</p>}

                  <div className="space-y-1.5">
                    <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={form.mandatory} onChange={e => setField('mandatory', e.target.checked)} />Actividad obligatoria</label>
                    <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={form.countsAttendance} onChange={e => { setTouched(true); setForm(p => ({ ...p, countsAttendance: e.target.checked })); }} />Contabilizar asistencia escolar oficial este día</label>
                    <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={form.separateAttendance} onChange={e => { setTouched(true); setForm(p => ({ ...p, separateAttendance: e.target.checked })); }} />Requiere asistencia independiente (actividad)</label>
                    <p className="text-xs text-gray-400">{form.countsAttendance ? 'El día sigue siendo escolar para los afectados.' : 'El día no genera ausencias ni cuenta en el porcentaje de los afectados.'}{form.separateAttendance ? ' La asistencia de la actividad se lleva aparte y no modifica la oficial.' : ''}</p>
                  </div>
                  {form.separateAttendance && (
                    <div className="grid grid-cols-2 gap-2">
                      <div><label className={label} htmlFor="cal-loc">Lugar</label><input id="cal-loc" value={form.location} maxLength={100} onChange={e => setField('location', e.target.value)} className={field} /></div>
                      <div><label className={label} htmlFor="cal-resp">Responsable</label><input id="cal-resp" value={form.responsible} maxLength={100} onChange={e => setField('responsible', e.target.value)} className={field} /></div>
                    </div>
                  )}
                  <div><label className={label} htmlFor="cal-method">Método de registro</label>
                    <select id="cal-method" value={form.method} onChange={e => setField('method', e.target.value)} className={field}><option value="">Sin definir</option><option value="RFID">RFID</option><option value="MANUAL">Manual</option><option value="BULK">Registro masivo</option></select></div>
                  <div><label className={label} htmlFor="cal-reason">Motivo</label><input id="cal-reason" value={form.reason} maxLength={500} onChange={e => setField('reason', e.target.value)} className={field} /></div>
                  <div><label className={label} htmlFor="cal-notes">Observaciones</label><textarea id="cal-notes" value={form.notes} maxLength={1000} rows={2} onChange={e => setField('notes', e.target.value)} className={field} /></div>
                  <div className="flex gap-2">
                    <button type="submit" disabled={saving} className="flex-1 bg-[#F5C400] hover:bg-[#e0b300] text-black font-semibold rounded-lg px-4 py-2.5 text-sm disabled:opacity-50">{saving ? 'Guardando...' : editing ? 'Guardar cambios' : 'Guardar excepción'}</button>
                    {editing && <button type="button" onClick={clearSel} className="px-4 py-2.5 border border-gray-200 rounded-lg text-sm hover:bg-gray-50">Cancelar</button>}
                  </div>
                </form>
              )}
            </>
          )}
        </aside>
      </div>

      {/* Conflictos y cambios en fechas pasadas: se confirman antes de guardar */}
      <Modal open={!!pending} onClose={() => setPending(null)} title={pending?.kind === 'CONFLICT' ? 'Reglas que se contradicen' : 'Esto modifica fechas pasadas'} size="md">
        {pending && (
          <div className="space-y-3 text-sm">
            {pending.kind === 'CONFLICT' && (
              <>
                <p className="text-gray-700">Ya existe una regla del mismo nivel para esas fechas con un resultado distinto. Si continúas, gana la creada más recientemente.</p>
                <ul className="list-disc pl-5 text-gray-600">{(pending.data.conflicts || []).map(c => <li key={c.id}>{c.name} ({fmtDay(c.dateFrom)}{c.dateTo !== c.dateFrom ? ` – ${fmtDay(c.dateTo)}` : ''})</li>)}</ul>
              </>
            )}
            {pending.kind === 'RETROACTIVE' && [...(pending.data.ranges || []).map(r => r.retroactive), pending.data.retroactive || null].filter(Boolean).map((r, i) => r && (
              <div key={i} className="rounded-lg bg-amber-50 border border-amber-200 p-3 space-y-1">
                <p className="font-medium text-amber-900">{fmtDay(r.from)}{r.to !== r.from ? ` – ${fmtDay(r.to)}` : ''} · {r.days} {r.days === 1 ? 'día' : 'días'} · {r.students} estudiantes</p>
                <p className="text-amber-900">{r.message}</p>
                <p className="text-xs text-amber-800">Registros existentes: {r.existingRecords.PRESENT} presentes, {r.existingRecords.LATE} tarde, {r.existingRecords.ABSENT} ausentes, {r.existingRecords.EXCUSED} excusados.</p>
              </div>
            ))}
            <p className="text-xs text-gray-500">Los registros de asistencia originales nunca se eliminan: solo cambia qué días entran en estadísticas y reportes.</p>
            <div className="flex justify-end gap-2 pt-1">
              <button onClick={() => setPending(null)} className="px-4 py-2 border border-gray-200 rounded-lg text-sm hover:bg-gray-50">Cancelar</button>
              <button disabled={saving} onClick={() => pending.retry(pending.kind === 'CONFLICT' ? { acknowledgeConflicts: true } : { confirmRetroactive: true })} className="px-4 py-2 bg-[#F5C400] hover:bg-[#e0b300] rounded-lg text-sm font-semibold disabled:opacity-50">Confirmar y guardar</button>
            </div>
          </div>
        )}
      </Modal>

      <Modal open={!!confirmDel} onClose={() => setConfirmDel(null)} title="Eliminar excepción" size="sm">
        {confirmDel && (
          <div className="space-y-4 text-sm">
            <p>¿Eliminar <strong>{confirmDel.name}</strong>? Los días vuelven a regirse por el calendario general. No se borra ninguna asistencia.</p>
            <div className="flex justify-end gap-2">
              <button onClick={() => setConfirmDel(null)} className="px-4 py-2 border border-gray-200 rounded-lg hover:bg-gray-50">Cancelar</button>
              <button onClick={() => remove(confirmDel)} className="px-4 py-2 bg-red-600 text-white rounded-lg hover:bg-red-700">Eliminar</button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
