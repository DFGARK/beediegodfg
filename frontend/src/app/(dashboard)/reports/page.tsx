'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Download, FileSpreadsheet, Search, ChevronLeft, ChevronRight } from 'lucide-react';
import api from '@/lib/axios';
import { Student } from '@/types';
import StudentLink from '@/components/StudentLink';
import { useGrades } from '@/lib/useGrades';
import { usePersistedState } from '@/lib/usePersistedState';

type Tab = 'daily' | 'weekly' | 'monthly' | 'range' | 'student';
type Mode = 'selection' | 'workbook' | 'zip';

const TABS: { key: Tab; label: string }[] = [
  { key: 'daily', label: 'Diario' }, { key: 'weekly', label: 'Semanal' }, { key: 'monthly', label: 'Mensual' },
  { key: 'range', label: 'Personalizado' }, { key: 'student', label: 'Por estudiante' },
];
const MODES: { key: Mode; label: string; hint: string }[] = [
  { key: 'selection', label: 'Excel de la seleccion', hint: 'Un archivo con lo que ves en pantalla' },
  { key: 'workbook', label: 'Excel con hojas por grado y seccion', hint: 'Un archivo, una hoja por cada grado y seccion, mas un resumen' },
  { key: 'zip', label: 'ZIP con archivos Excel separados', hint: 'Un Excel por grado y seccion, para repartir a docentes' },
];
const STATUS_OPTIONS = [
  { value: '', label: 'Todos' }, { value: 'PRESENT', label: 'Presente' }, { value: 'LATE', label: 'Tarde' },
  { value: 'ABSENT', label: 'Ausente' }, { value: 'EXCUSED', label: 'Excusado' },
];
const CODE_CLASS: Record<string, string> = { P: 'bg-green-100 text-green-800', T: 'bg-yellow-100 text-yellow-800', A: 'bg-red-100 text-red-700', E: 'bg-blue-100 text-blue-800' };
const CODE_LABEL: Record<string, string> = { P: 'Presente', T: 'Tarde', A: 'Ausente', E: 'Excusado' };
const STATUS_CODE: Record<string, string> = { PRESENT: 'P', LATE: 'T', ABSENT: 'A', EXCUSED: 'E' };

interface Row { id: string; studentCode: string; name: string; grade: string; section: string; cells?: string[]; counts: { P: number; T: number; A: number; E: number }; time: string | null; rate: number | null }
interface Preview {
  school: string; period: string; from: string; to: string; skippedDays: string[]; days: { date: string; day: number }[]; notSchoolDay: string | null;
  stats: { students: number; present: number; late: number; absent: number; excused: number; rate: number | null };
  groups: { grade: string; section: string; students: number }[]; fileName: string;
  rows: Row[]; total: number; page: number; pageSize: number; pages: number;
}
interface StudentPreview {
  student: { id: string; studentCode: string; firstName: string; lastName: string; grade: string; section: string };
  from: string; to: string; skippedDays: string[]; counts: Record<string, number>; rate: number | null; fileName: string;
  rows: { date: string; status: string; time: string | null; origin: string | null }[];
}

const todayStr = () => new Date().toLocaleDateString('en-CA');
const monthStr = () => todayStr().slice(0, 7);
const yearStart = () => `${todayStr().slice(0, 4)}-01-01`;
const fmt = (iso: string) => iso.split('-').reverse().join('/');
// Aviso de dias laborables omitidos por no tener ningun registro en el colegio (nunca se ocultan).
function SkippedNote({ days }: { days?: string[] }) {
  if (!days || days.length === 0) return null;
  const shown = days.slice(0, 6).map(fmt).join(', ');
  return (
    <p className="text-xs text-amber-700 bg-amber-50 border border-amber-100 rounded-lg px-3 py-2">
      No se contaron {days.length} {days.length === 1 ? 'dia laborable' : 'dias laborables'} porque no hay ningun registro de asistencia en el colegio ({shown}{days.length > 6 ? ` y ${days.length - 6} mas` : ''}).
      Si fueron feriados o vacaciones, registralos en Configuracion &gt; Calendario escolar.
    </p>
  );
}
const pct = (n: number | null) => (n === null ? '—' : `${n}%`);

interface State { tab: Tab; date: string; month: string; from: string; to: string; grade: string; section: string; status: string; mode: Mode; page: number; sFrom: string; sTo: string }
const INITIAL = (): State => ({ tab: 'daily', date: todayStr(), month: monthStr(), from: yearStart(), to: todayStr(), grade: '', section: '', status: '', mode: 'selection', page: 1, sFrom: yearStart(), sTo: todayStr() });

const field = 'w-full border border-gray-200 rounded-lg px-3 py-2 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-[#F5C400]';

// El error de una descarga llega como Blob; se lee para mostrar el mensaje del servidor.
async function downloadError(e: unknown): Promise<string> {
  const data = (e as { response?: { data?: unknown } })?.response?.data;
  if (data instanceof Blob) { try { return JSON.parse(await data.text()).error || 'No se pudo generar el reporte.'; } catch { /* nada */ } }
  return 'No se pudo generar el reporte. Intenta de nuevo.';
}
function saveBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = name; a.click();
  URL.revokeObjectURL(url);
}
const nameFrom = (disp: string | undefined, fallback: string) => /filename="([^"]+)"/.exec(disp || '')?.[1] || fallback;

export default function ReportsPage() {
  const { gradeNames, sectionsFor } = useGrades();
  const [s, setS, ready] = usePersistedState<State>('attendvo:reports', INITIAL());
  const set = (patch: Partial<State>) => setS(p => ({ ...p, ...patch, page: patch.page ?? 1 }));

  const [preview, setPreview] = useState<Preview | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [downloading, setDownloading] = useState(false);

  // ---- Parametros comunes (los mismos para vista previa y descarga) ----
  const params = useCallback((extra: Record<string, string | number> = {}) => {
    const p: Record<string, string | number> = { type: s.tab, ...extra };
    if (s.tab === 'daily' || s.tab === 'weekly') p.date = s.date;
    if (s.tab === 'monthly') { const [y, m] = s.month.split('-'); p.year = y; p.month = parseInt(m, 10); }
    if (s.tab === 'range') { p.from = s.from; p.to = s.to; }
    if (s.grade) p.grade = s.grade;
    if (s.section) p.section = s.section;
    if (s.status) p.status = s.status;
    return p;
  }, [s.tab, s.date, s.month, s.from, s.to, s.grade, s.section, s.status]);

  // ---- Vista previa automatica ----
  useEffect(() => {
    if (!ready || s.tab === 'student') return;
    const ctl = new AbortController();
    const t = setTimeout(async () => {
      setLoading(true); setError('');
      try {
        const { data } = await api.get<Preview>('/reports/preview', { params: params({ page: s.page, pageSize: 50 }), signal: ctl.signal });
        setPreview(data);
      } catch (e) {
        if ((e as { code?: string }).code === 'ERR_CANCELED') return;
        setPreview(null);
        setError((e as { response?: { data?: { error?: string } } })?.response?.data?.error || 'No se pudo cargar la vista previa. Intenta de nuevo.');
      }
      setLoading(false);
    }, 300);
    return () => { clearTimeout(t); ctl.abort(); };
  }, [ready, s.tab, s.page, params]);

  const download = async () => {
    setDownloading(true); setError('');
    try {
      const res = await api.get('/reports/export', { params: params({ mode: s.mode }), responseType: 'blob' });
      saveBlob(res.data, nameFrom(res.headers['content-disposition'], displayName));
    } catch (e) { setError(await downloadError(e)); }
    setDownloading(false);
  };

  // ---- Reporte por estudiante ----
  const [sq, setSq] = useState(''); const [sGrade, setSGrade] = useState(''); const [sSection, setSSection] = useState('');
  const [found, setFound] = useState<Student[]>([]);
  const [searching, setSearching] = useState(false);
  const [picked, setPicked] = useState<Student | null>(null);
  const [sPrev, setSPrev] = useState<StudentPreview | null>(null);
  const [sLoading, setSLoading] = useState(false);
  const debounce = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (s.tab !== 'student') return;
    if (sq.trim().length < 2 && !sGrade && !sSection) { setFound([]); return; }
    if (debounce.current) clearTimeout(debounce.current);
    setSearching(true);
    debounce.current = setTimeout(async () => {
      try {
        const { data } = await api.get<Student[]>('/students', { params: { search: sq.trim() || undefined, grade: sGrade || undefined, section: sSection || undefined, isActive: 'true', limit: 10 } });
        setFound(data);
      } catch { setFound([]); }
      setSearching(false);
    }, 300);
    return () => { if (debounce.current) clearTimeout(debounce.current); };
  }, [sq, sGrade, sSection, s.tab]);

  useEffect(() => {
    if (s.tab !== 'student' || !picked) { setSPrev(null); return; }
    const ctl = new AbortController();
    setSLoading(true); setError('');
    api.get<StudentPreview>(`/reports/student/${picked.id}/preview`, { params: { from: s.sFrom, to: s.sTo }, signal: ctl.signal })
      .then(r => setSPrev(r.data))
      .catch(e => { if ((e as { code?: string }).code !== 'ERR_CANCELED') { setSPrev(null); setError((e as { response?: { data?: { error?: string } } })?.response?.data?.error || 'No se pudo cargar la vista previa.'); } })
      .finally(() => setSLoading(false));
    return () => ctl.abort();
  }, [picked, s.sFrom, s.sTo, s.tab]);

  const downloadStudent = async () => {
    if (!picked) return;
    setDownloading(true); setError('');
    try {
      const res = await api.get(`/reports/student/${picked.id}`, { params: { from: s.sFrom, to: s.sTo }, responseType: 'blob' });
      saveBlob(res.data, nameFrom(res.headers['content-disposition'], sPrev?.fileName || 'ATTENDVO_Estudiante.xlsx'));
    } catch (e) { setError(await downloadError(e)); }
    setDownloading(false);
  };

  const base = s.tab === 'student' ? sPrev?.fileName : preview?.fileName;
  const displayName = base ? (s.mode === 'zip' && s.tab !== 'student' ? base.replace(/\.xlsx$/, '.zip') : base) : '—';
  const multiDay = (preview?.days.length ?? 0) > 1;
  const showCells = multiDay && (preview?.days.length ?? 0) <= 31 && !!preview?.rows[0]?.cells;
  const canDownload = s.tab === 'student' ? !!picked && !!sPrev : !!preview && !preview.notSchoolDay && preview.total > 0;

  const GradeSection = ({ g, sec, onG, onS }: { g: string; sec: string; onG: (v: string) => void; onS: (v: string) => void }) => (
    <>
      <label className="text-xs text-gray-500">Grado
        <select value={g} onChange={e => onG(e.target.value)} className={field}><option value="">Todos los grados</option>{gradeNames.map(n => <option key={n}>{n}</option>)}</select>
      </label>
      <label className="text-xs text-gray-500">Seccion
        <select value={sec} onChange={e => onS(e.target.value)} className={field}><option value="">Todas las secciones</option>{sectionsFor(g).map(n => <option key={n}>{n}</option>)}</select>
      </label>
    </>
  );

  return (
    <div className="p-4 sm:p-6 space-y-5">
      <div>
        <h1 className="text-xl font-bold text-gray-900">Reportes</h1>
        <p className="text-sm text-gray-500">Consulta y exportacion de asistencias.</p>
      </div>

      <div role="tablist" className="flex gap-1 overflow-x-auto bg-gray-100 rounded-lg p-1 w-full sm:w-fit">
        {TABS.map(t => (
          <button key={t.key} role="tab" aria-selected={s.tab === t.key} onClick={() => { setError(''); set({ tab: t.key }); }}
            className={`px-3.5 py-1.5 text-sm rounded-md whitespace-nowrap transition ${s.tab === t.key ? 'bg-white text-gray-900 font-medium shadow-sm' : 'text-gray-500 hover:text-gray-800'}`}>{t.label}</button>
        ))}
      </div>

      {/* ───────── Filtros ───────── */}
      <div className="bg-white rounded-xl border border-gray-200 p-4 space-y-4">
        {s.tab !== 'student' ? (
          <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
            {(s.tab === 'daily' || s.tab === 'weekly') && (
              <label className="text-xs text-gray-500 col-span-2 lg:col-span-1">{s.tab === 'daily' ? 'Fecha del reporte' : 'Cualquier dia de la semana'}
                <input type="date" value={s.date} onChange={e => set({ date: e.target.value })} className={field} />
              </label>
            )}
            {s.tab === 'monthly' && (
              <label className="text-xs text-gray-500 col-span-2 lg:col-span-1">Mes y anio
                <input type="month" value={s.month} onChange={e => e.target.value && set({ month: e.target.value })} className={field} />
              </label>
            )}
            {s.tab === 'range' && (<>
              <label className="text-xs text-gray-500">Desde<input type="date" value={s.from} max={s.to} onChange={e => set({ from: e.target.value })} className={field} /></label>
              <label className="text-xs text-gray-500">Hasta<input type="date" value={s.to} min={s.from} onChange={e => set({ to: e.target.value })} className={field} /></label>
            </>)}
            <GradeSection g={s.grade} sec={s.section} onG={v => set({ grade: v, section: '' })} onS={v => set({ section: v })} />
            <label className="text-xs text-gray-500">Estado de asistencia
              <select value={s.status} onChange={e => set({ status: e.target.value })} className={field}>{STATUS_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}</select>
            </label>
          </div>
        ) : (
          <div className="space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="relative sm:col-span-1">
                <Search size={14} className="absolute left-3 top-[1.9rem] text-gray-400" />
                <label className="text-xs text-gray-500">Nombre, apellido o codigo
                  <input type="search" value={sq} onChange={e => { setSq(e.target.value); setPicked(null); }} placeholder="Buscar estudiante..." className={`${field} pl-8`} />
                </label>
              </div>
              <GradeSection g={sGrade} sec={sSection} onG={v => { setSGrade(v); setSSection(''); setPicked(null); }} onS={v => { setSSection(v); setPicked(null); }} />
            </div>
            {searching && <p className="text-xs text-gray-400">Buscando...</p>}
            {!searching && !picked && (sq.trim().length >= 2 || sGrade || sSection) && found.length === 0 && <p className="text-sm text-gray-400">No se encontraron estudiantes.</p>}
            {!picked && found.length > 0 && (
              <ul className="border border-gray-200 rounded-lg divide-y divide-gray-100 overflow-hidden">
                {found.map(st => (
                  <li key={st.id} className="flex items-center justify-between gap-3 px-3 py-2 text-sm hover:bg-gray-50">
                    <div className="min-w-0">
                      <StudentLink id={st.id} firstName={st.firstName} lastName={st.lastName} className="font-medium text-gray-900" />
                      <p className="text-xs text-gray-400">{st.studentCode} · {st.grade?.name} · Seccion {st.grade?.section}</p>
                    </div>
                    <button onClick={() => setPicked(st)} className="shrink-0 px-3 py-1.5 text-xs rounded-lg bg-black text-white hover:bg-gray-800">Seleccionar</button>
                  </li>
                ))}
              </ul>
            )}
            {picked && (
              <div className="flex items-center justify-between bg-yellow-50 border border-yellow-200 rounded-lg px-3 py-2">
                <div>
                  <StudentLink id={picked.id} firstName={picked.firstName} lastName={picked.lastName} className="text-sm font-medium text-gray-900" />
                  <p className="text-xs text-gray-500">{picked.studentCode} · {picked.grade?.name} {picked.grade?.section}</p>
                </div>
                <button onClick={() => setPicked(null)} className="text-xs text-gray-500 hover:text-red-500">Cambiar</button>
              </div>
            )}
            <div className="grid grid-cols-2 gap-3 sm:max-w-md">
              <label className="text-xs text-gray-500">Desde<input type="date" value={s.sFrom} max={s.sTo} onChange={e => set({ sFrom: e.target.value })} className={field} /></label>
              <label className="text-xs text-gray-500">Hasta<input type="date" value={s.sTo} min={s.sFrom} onChange={e => set({ sTo: e.target.value })} className={field} /></label>
            </div>
          </div>
        )}

        {/* Descarga */}
        <div className="border-t border-gray-100 pt-4 grid gap-4 lg:grid-cols-[1fr_auto] items-end">
          <div className="space-y-3">
            {s.tab !== 'student' && (
              <fieldset>
                <legend className="text-xs font-medium text-gray-700 mb-1.5">Formato de descarga</legend>
                <div className="grid gap-2 sm:grid-cols-3">
                  {MODES.map(m => (
                    <label key={m.key} className={`cursor-pointer rounded-lg border-2 px-3 py-2 text-sm transition ${s.mode === m.key ? 'border-[#F5C400] bg-yellow-50' : 'border-gray-200 hover:border-gray-300'}`}>
                      <input type="radio" name="mode" className="sr-only" checked={s.mode === m.key} onChange={() => set({ mode: m.key, page: s.page })} />
                      <span className="font-medium block">{m.label}</span>
                      <span className="text-xs text-gray-400">{m.hint}</span>
                    </label>
                  ))}
                </div>
              </fieldset>
            )}
            <div>
              <p className="text-xs font-medium text-gray-700 mb-1">Nombre automatico del archivo</p>
              <p className="font-mono text-xs bg-gray-50 border border-gray-100 rounded-lg px-3 py-2 break-all text-gray-700">{displayName}</p>
              {s.tab !== 'student' && s.mode !== 'selection' && <p className="text-xs text-gray-400 mt-1">{s.mode === 'zip' ? 'Dentro del ZIP, cada archivo lleva su propio grado y seccion en el nombre.' : 'El libro trae una hoja por grado y seccion y una hoja Resumen.'}</p>}
            </div>
          </div>
          <button onClick={s.tab === 'student' ? downloadStudent : download} disabled={!canDownload || downloading}
            className="flex items-center justify-center gap-2 bg-[#F5C400] text-black font-bold rounded-lg px-6 py-3 text-sm hover:bg-yellow-400 transition disabled:opacity-40">
            <Download size={16} />{downloading ? 'Generando...' : s.mode === 'zip' && s.tab !== 'student' ? 'Descargar ZIP' : 'Descargar Excel'}
          </button>
        </div>
      </div>

      {error && <div role="alert" className="bg-red-50 border border-red-200 text-red-700 text-sm rounded-lg px-3 py-2">{error}</div>}

      {/* ───────── Vista previa: diario / semanal / mensual / personalizado ───────── */}
      {s.tab !== 'student' && (
        <div className={`space-y-4 transition-opacity ${loading && preview ? 'opacity-60' : ''}`}>
          <div className="flex items-center gap-2 text-sm text-gray-500"><FileSpreadsheet size={16} /> Vista previa{preview ? ` — ${preview.period}` : ''}</div>
          {loading && !preview && <div className="bg-white rounded-xl border border-gray-200 py-10 text-center text-sm text-gray-400">Cargando...</div>}
          {preview?.notSchoolDay && <div className="bg-yellow-50 border border-yellow-200 text-yellow-800 text-sm rounded-lg px-3 py-2">{preview.notSchoolDay}</div>}
          {preview && !preview.notSchoolDay && (<>
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
              {[
                ['Estudiantes', preview.stats.students, 'text-gray-900'], ['Presentes', preview.stats.present, 'text-green-700'], ['Tarde', preview.stats.late, 'text-yellow-700'],
                ['Ausentes', preview.stats.absent, 'text-red-600'], ['Excusados', preview.stats.excused, 'text-blue-700'], ['Asistencia', pct(preview.stats.rate), 'text-gray-900'],
              ].map(([l, v, c]) => (
                <div key={l as string} className="bg-white rounded-xl border border-gray-200 px-4 py-3"><p className="text-xs text-gray-400">{l}</p><p className={`text-xl font-bold ${c}`}>{v}</p></div>
              ))}
            </div>
            <SkippedNote days={preview.skippedDays} />
            <p className="text-xs text-gray-400">
              {preview.total} {preview.total === 1 ? 'estudiante' : 'estudiantes'} en {preview.groups.length} {preview.groups.length === 1 ? 'grupo' : 'grupos'} (grado y seccion) · {preview.days.length} {preview.days.length === 1 ? 'dia escolar' : 'dias escolares'}
              {s.status && ' · solo estudiantes con al menos un dia en ese estado'} · el porcentaje no cuenta los dias excusados
            </p>

            <div className="bg-white rounded-xl border border-gray-200 overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead><tr className="bg-gray-50 border-b border-gray-100 text-xs text-gray-500">
                    <th className="px-3 py-2.5 text-left font-medium">Estudiante</th><th className="px-3 py-2.5 text-left font-medium">Grado</th><th className="px-3 py-2.5 text-left font-medium">Secc.</th>
                    {!multiDay && <><th className="px-3 py-2.5 text-left font-medium">Estado</th><th className="px-3 py-2.5 text-left font-medium">Hora</th></>}
                    {showCells && preview.days.map(d => <th key={d.date} className="px-1 py-2.5 text-center font-medium min-w-[1.75rem]" title={fmt(d.date)}>{d.day}</th>)}
                    {multiDay && ['P', 'T', 'A', 'E', '%'].map(h => <th key={h} className="px-2 py-2.5 text-center font-medium">{h}</th>)}
                  </tr></thead>
                  <tbody className="divide-y divide-gray-50">
                    {preview.rows.length === 0 ? (
                      <tr><td colSpan={12} className="text-center py-10 text-gray-400">No hay estudiantes que coincidan con los filtros.</td></tr>
                    ) : preview.rows.map(r => {
                      const [last, first] = r.name.split(', ');
                      return (
                        <tr key={r.id} className="hover:bg-gray-50">
                          <td className="px-3 py-2"><StudentLink id={r.id} firstName={first} lastName={last} className="font-medium text-gray-900">{r.name}</StudentLink><span className="block text-xs text-gray-400">{r.studentCode}</span></td>
                          <td className="px-3 py-2 text-gray-600 whitespace-nowrap">{r.grade}</td><td className="px-3 py-2 text-gray-600">{r.section}</td>
                          {!multiDay && <>
                            <td className="px-3 py-2"><span className={`text-xs font-medium px-2.5 py-0.5 rounded-full ${CODE_CLASS[r.cells?.[0] ?? 'A']}`}>{CODE_LABEL[r.cells?.[0] ?? 'A']}</span></td>
                            <td className="px-3 py-2 text-gray-500 text-xs">{r.time || '—'}</td></>}
                          {showCells && r.cells!.map((c, i) => <td key={i} className="px-0.5 py-2 text-center"><span className={`inline-block w-6 rounded text-[11px] font-semibold py-0.5 ${CODE_CLASS[c]}`}>{c}</span></td>)}
                          {multiDay && [r.counts.P, r.counts.T, r.counts.A, r.counts.E, pct(r.rate)].map((v, i) => <td key={i} className="px-2 py-2 text-center text-gray-700 tabular-nums">{v}</td>)}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              {preview.total > 0 && (
                <div className="flex items-center justify-between gap-3 px-4 py-3 border-t border-gray-100 text-sm text-gray-500">
                  <span>Pagina {preview.page} de {preview.pages}</span>
                  <div className="flex gap-2">
                    <button onClick={() => setS(p => ({ ...p, page: preview.page - 1 }))} disabled={preview.page <= 1 || loading} aria-label="Pagina anterior" className="p-2 border border-gray-200 rounded-lg disabled:opacity-40 hover:bg-gray-50"><ChevronLeft size={16} /></button>
                    <button onClick={() => setS(p => ({ ...p, page: preview.page + 1 }))} disabled={preview.page >= preview.pages || loading} aria-label="Pagina siguiente" className="p-2 border border-gray-200 rounded-lg disabled:opacity-40 hover:bg-gray-50"><ChevronRight size={16} /></button>
                  </div>
                </div>
              )}
            </div>
          </>)}
        </div>
      )}

      {/* ───────── Vista previa: estudiante ───────── */}
      {s.tab === 'student' && picked && (
        <div className="space-y-4">
          {sLoading && !sPrev && <div className="bg-white rounded-xl border border-gray-200 py-10 text-center text-sm text-gray-400">Cargando...</div>}
          {sPrev && (<>
            <SkippedNote days={sPrev.skippedDays} />
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
              {[['Dias escolares', sPrev.rows.length], ['Presentes', sPrev.counts.PRESENT], ['Tarde', sPrev.counts.LATE], ['Ausentes', sPrev.counts.ABSENT], ['Asistencia', pct(sPrev.rate)]].map(([l, v]) => (
                <div key={l as string} className="bg-white rounded-xl border border-gray-200 px-4 py-3"><p className="text-xs text-gray-400">{l}</p><p className="text-xl font-bold text-gray-900">{v}</p></div>
              ))}
            </div>
            <div className="bg-white rounded-xl border border-gray-200 overflow-hidden max-h-[28rem] overflow-y-auto">
              <table className="w-full text-sm">
                <thead className="sticky top-0"><tr className="bg-gray-50 border-b border-gray-100 text-xs text-gray-500">{['Fecha', 'Estado', 'Hora', 'Origen'].map(h => <th key={h} className="px-3 py-2.5 text-left font-medium">{h}</th>)}</tr></thead>
                <tbody className="divide-y divide-gray-50">
                  {sPrev.rows.length === 0 ? <tr><td colSpan={4} className="text-center py-8 text-gray-400">No hay dias escolares en ese periodo.</td></tr> : sPrev.rows.map(r => (
                    <tr key={r.date}><td className="px-3 py-2 text-gray-600">{fmt(r.date)}</td>
                      <td className="px-3 py-2"><span className={`text-xs font-medium px-2.5 py-0.5 rounded-full ${CODE_CLASS[STATUS_CODE[r.status]]}`}>{CODE_LABEL[STATUS_CODE[r.status]]}</span></td>
                      <td className="px-3 py-2 text-gray-500 text-xs">{r.time || '—'}</td><td className="px-3 py-2 text-gray-500 text-xs">{r.origin || '—'}</td></tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>)}
        </div>
      )}
    </div>
  );
}
