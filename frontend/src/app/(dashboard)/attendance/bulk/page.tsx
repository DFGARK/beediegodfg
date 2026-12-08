'use client';
import { Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { ArrowLeft, ChevronLeft, ChevronRight, Download, Search } from 'lucide-react';
import api from '@/lib/axios';
import { useAuthStore } from '@/store/authStore';
import { useGrades } from '@/lib/useGrades';
import { downloadFile } from '@/lib/download';
import { todayGt, fmtDay, MANAGERS } from '@/lib/calendarMeta';
import Modal from '@/components/ui/Modal';
import StudentLink from '@/components/StudentLink';
import { BulkAttStatus, BulkBatch, BulkEligible, BulkSummary, CalendarException } from '@/types';

type Tab = 'new' | 'history';
type Mark = BulkAttStatus | null;
const STATUSES: BulkAttStatus[] = ['PRESENT', 'LATE', 'ABSENT', 'EXCUSED'];
const LABEL: Record<BulkAttStatus, string> = { PRESENT: 'Presente', LATE: 'Tarde', ABSENT: 'Ausente', EXCUSED: 'Justificado' };
const CHIP: Record<BulkAttStatus, string> = {
  PRESENT: 'bg-green-100 text-green-800 border-green-300', LATE: 'bg-yellow-100 text-yellow-800 border-yellow-300',
  ABSENT: 'bg-red-100 text-red-700 border-red-300', EXCUSED: 'bg-blue-100 text-blue-800 border-blue-300',
};
const SOURCE: Record<string, string> = { RFID: 'RFID', MANUAL: 'manual', BULK: 'registro masivo', IMPORT: 'importación', CORRECTION: 'corrección' };
const field = 'w-full border border-gray-200 rounded-lg px-3 py-2 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-[#F5C400]';
const label = 'block text-xs font-medium text-gray-700 mb-1';
const PAGE = 50;
const errText = (e: unknown, fb: string) => (e as { response?: { data?: { error?: string } } })?.response?.data?.error || (e instanceof Error ? e.message : fb);

interface Setup { date: string; exceptionId: string; scope: 'SCHOOL' | 'GRADES' | 'SECTIONS'; gradeNames: string[]; gradeIds: string[]; method: 'EXCEPTION' | 'SELECTION'; unselected: 'ABSENT' | 'NONE'; name: string; reason: string }
const initialSetup = (): Setup => ({ date: todayGt(), exceptionId: '', scope: 'SCHOOL', gradeNames: [], gradeIds: [], method: 'EXCEPTION', unselected: 'ABSENT', name: '', reason: '' });

function BulkInner() {
  const role = useAuthStore(s => s.user?.role) || '';
  const canUse = MANAGERS.includes(role);
  const params = useSearchParams();
  const { grades, gradeNames, sectionsFor } = useGrades();

  const [tab, setTab] = useState<Tab>('new');
  const [setup, setSetup] = useState<Setup>(initialSetup());
  const [activities, setActivities] = useState<CalendarException[]>([]);
  const [students, setStudents] = useState<BulkEligible[] | null>(null);
  const [info, setInfo] = useState<{ target: 'OFFICIAL' | 'ACTIVITY'; excludedByCalendar: number } | null>(null);
  const [marks, setMarks] = useState<Record<string, Mark>>({});
  const [draftId, setDraftId] = useState<string | null>(null);
  const [draftKey] = useState(() => `draft-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  // filtros de la lista
  const [q, setQ] = useState('');
  const [fGrade, setFGrade] = useState('');
  const [fSection, setFSection] = useState('');
  const [fStatus, setFStatus] = useState<'' | BulkAttStatus | 'NONE'>('');
  const [page, setPage] = useState(1);
  const [applyTo, setApplyTo] = useState<'filtered' | 'all'>('filtered');

  const [ask, setAsk] = useState<{ title: string; body: string; ok: () => void } | null>(null);
  const [review, setReview] = useState<{ summary: BulkSummary; policy: 'KEEP' | 'OVERWRITE'; verified: boolean } | null>(null);
  const [done, setDone] = useState<{ batchId: string; applied: { created: number; overwritten: number; kept: number; unchanged: number }; summary: BulkSummary } | null>(null);

  const activity = activities.find(a => a.id === setup.exceptionId) || null;
  const mandatory = activity ? activity.mandatory : true;

  // Actividades con asistencia propia que cubren la fecha elegida.
  useEffect(() => {
    if (!canUse || !/^\d{4}-\d{2}-\d{2}$/.test(setup.date)) return;
    api.get<CalendarException[]>('/calendar', { params: { from: setup.date, to: setup.date } })
      .then(r => setActivities(r.data.filter(e => e.separateAttendance))).catch(() => setActivities([]));
  }, [setup.date, canUse]);

  const initialMarks = (list: BulkEligible[], method: Setup['method']): Record<string, Mark> =>
    Object.fromEntries(list.map(s => [s.id, method === 'EXCEPTION' ? 'PRESENT' : null]));

  const scopeBody = (s: Setup) => ({
    date: s.date, ...(s.exceptionId ? { exceptionId: s.exceptionId } : { scope: s.scope, ...(s.scope === 'GRADES' ? { gradeNames: s.gradeNames } : {}), ...(s.scope === 'SECTIONS' ? { gradeIds: s.gradeIds } : {}) }),
  });

  const loadStudents = async (s: Setup = setup, restore?: BulkBatch) => {
    setLoading(true); setError(''); setNotice('');
    try {
      if (!s.exceptionId && s.scope === 'GRADES' && !s.gradeNames.length) throw new Error('Elige al menos un grado.');
      if (!s.exceptionId && s.scope === 'SECTIONS' && !s.gradeIds.length) throw new Error('Elige al menos una sección.');
      const r = await api.post<{ target: 'OFFICIAL' | 'ACTIVITY'; excludedByCalendar: number; students: BulkEligible[] }>('/bulk-attendance/eligible', scopeBody(s));
      setStudents(r.data.students); setInfo({ target: r.data.target, excludedByCalendar: r.data.excludedByCalendar });
      let m = initialMarks(r.data.students, s.method);
      if (restore) m = Object.fromEntries(r.data.students.map(st => [st.id, (restore.overrides?.[st.id] ?? restore.defaultStatus ?? null) as Mark]));
      setMarks(m); setPage(1); setQ(''); setFGrade(''); setFSection(''); setFStatus('');
      if (!r.data.students.length) setError(r.data.excludedByCalendar ? 'Ese día no es escolar para los grupos elegidos (según el calendario), así que no hay estudiantes por registrar.' : 'No hay estudiantes activos para ese alcance.');
    } catch (e) { setStudents(null); setError(errText(e, 'No se pudieron cargar los estudiantes.')); }
    setLoading(false);
  };

  // Continuar un borrador desde el historial (?draft=ID)
  const draftParam = params.get('draft');
  const resume = useCallback(async (id: string) => {
    try {
      const b = (await api.get<BulkBatch>(`/bulk-attendance/${id}`)).data;
      const s: Setup = {
        date: b.date.slice(0, 10), exceptionId: b.exceptionId || '', scope: b.scope === 'SECTIONS' ? 'SECTIONS' : b.scope === 'GRADES' ? 'GRADES' : 'SCHOOL',
        gradeNames: (b.scopeData || []).map(x => x.gradeName).filter(Boolean) as string[], gradeIds: (b.scopeData || []).map(x => x.gradeId).filter(Boolean) as string[],
        method: b.method, unselected: b.defaultStatus === 'ABSENT' ? 'ABSENT' : 'NONE', name: b.name, reason: b.reason || '',
      };
      setSetup(s); setDraftId(b.id); setTab('new'); await loadStudents(s, b);
      setNotice('Borrador cargado. Revisa las marcas y confírmalo cuando verifiques la asistencia.');
    } catch (e) { setError(errText(e, 'No se pudo abrir el borrador.')); }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => { if (draftParam && canUse) resume(draftParam); }, [draftParam, canUse, resume]);

  // ---------- Lista filtrada ----------
  const filtered = useMemo(() => {
    if (!students) return [];
    const terms = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return students.filter(s => {
      const hay = `${s.firstName} ${s.lastName} ${s.studentCode}`.toLowerCase();
      if (terms.some(t => !hay.includes(t))) return false;
      if (fGrade && s.grade !== fGrade) return false;
      if (fSection && s.section !== fSection) return false;
      if (fStatus === 'NONE') return !marks[s.id];
      if (fStatus) return marks[s.id] === fStatus;
      return true;
    });
  }, [students, q, fGrade, fSection, fStatus, marks]);
  const pages = Math.max(1, Math.ceil(filtered.length / PAGE));
  const view = filtered.slice((Math.min(page, pages) - 1) * PAGE, Math.min(page, pages) * PAGE);

  const counts = useMemo(() => {
    const c = { PRESENT: 0, LATE: 0, ABSENT: 0, EXCUSED: 0, NONE: 0 };
    (students || []).forEach(s => { const m = marks[s.id]; if (m) c[m]++; else c.NONE++; });
    const base = c.PRESENT + c.LATE + c.ABSENT;
    return { ...c, rate: base > 0 ? Math.round(((c.PRESENT + c.LATE) / base) * 1000) / 10 : null };
  }, [students, marks]);
  const conflictsLocal = useMemo(() => (students || []).filter(s => s.existing && marks[s.id] && s.existing.status !== marks[s.id]).length, [students, marks]);

  const setMark = (id: string, m: Mark) => setMarks(p => ({ ...p, [id]: p[id] === m && setup.method === 'SELECTION' ? null : m }));
  const bulkApply = (m: Mark) => {
    const target = applyTo === 'all' ? students || [] : filtered;
    if (!target.length) return;
    setAsk({
      title: m ? `Marcar como ${LABEL[m].toLowerCase()}` : 'Quitar marcas',
      body: `Se ${m ? `marcarán ${target.length} estudiantes como ${LABEL[m].toLowerCase()}s` : `quitará la marca de ${target.length} estudiantes`} (${applyTo === 'all' ? 'toda la población cargada' : 'solo los resultados filtrados'}). Nada se guarda hasta que confirmes el registro.`,
      ok: () => { setMarks(p => ({ ...p, ...Object.fromEntries(target.map(s => [s.id, m])) })); setAsk(null); },
    });
  };
  const reset = () => setAsk({
    title: 'Restablecer borrador', body: 'Se descartan las marcas hechas en pantalla y se vuelve al punto de partida del método elegido.',
    ok: () => { setMarks(initialMarks(students || [], setup.method)); setAsk(null); },
  });

  // ---------- Guardar borrador / confirmar ----------
  const draftBody = () => {
    const overrides: Record<string, BulkAttStatus> = {};
    for (const s of students || []) {
      const m = marks[s.id];
      if (m && !(setup.method === 'EXCEPTION' && m === 'PRESENT')) overrides[s.id] = m;
    }
    return {
      name: (setup.name || activity?.name || 'Registro masivo de asistencia').slice(0, 100), ...scopeBody(setup), method: setup.method,
      defaultStatus: setup.method === 'EXCEPTION' ? 'PRESENT' : setup.unselected === 'ABSENT' ? 'ABSENT' : null,
      overrides, reason: setup.reason || null,
    };
  };
  const saveDraft = async (): Promise<string | null> => {
    setSaving(true); setError('');
    try {
      const body = draftBody();
      let id = draftId;
      if (id) await api.put(`/bulk-attendance/${id}`, body);
      else { const r = await api.post<BulkBatch>('/bulk-attendance', { ...body, idempotencyKey: draftKey }); id = r.data.id; setDraftId(id); }
      setSaving(false); return id;
    } catch (e) { setError(errText(e, 'No se pudo guardar el borrador.')); setSaving(false); return null; }
  };
  const onSaveDraft = async () => { const id = await saveDraft(); if (id) setNotice('Borrador guardado. Todavía no se registró ninguna asistencia.'); };
  const onReview = async () => {
    const id = await saveDraft(); if (!id) return;
    try {
      const r = await api.post<BulkSummary>(`/bulk-attendance/${id}/preview`);
      setReview({ summary: r.data, policy: 'KEEP', verified: false });
    } catch (e) { setError(errText(e, 'No se pudo generar la vista previa.')); }
  };
  const onConfirm = async () => {
    if (!review || !draftId) return;
    setSaving(true); setError('');
    try {
      const r = await api.post(`/bulk-attendance/${draftId}/confirm`, { verified: true, ...(review.summary.conflicts ? { conflictPolicy: review.policy } : {}) });
      setDone({ batchId: draftId, applied: r.data.applied || { created: 0, overwritten: 0, kept: 0, unchanged: 0 }, summary: r.data.summary || review.summary });
      setReview(null);
    } catch (e) { setError(errText(e, 'No se pudo confirmar el registro.')); setReview(null); }
    setSaving(false);
  };
  const newRecord = () => { setDone(null); setStudents(null); setMarks({}); setDraftId(null); setSetup(initialSetup()); setNotice(''); setError(''); };
  const exportBatch = async (id: string, status = '') => {
    try { await downloadFile(`/bulk-attendance/${id}/export`, status ? { status } : {}); } catch (e) { setError(errText(e, 'No se pudo descargar.')); }
  };

  if (!canUse) return <div className="p-6"><p className="text-sm text-gray-600">El registro masivo está reservado a Coordinación y roles autorizados por el colegio.</p></div>;

  const toggleIn = (k: 'gradeNames' | 'gradeIds', v: string) => setSetup(p => ({ ...p, [k]: p[k].includes(v) ? p[k].filter(x => x !== v) : [...p[k], v] }));

  return (
    <div className="p-4 sm:p-6 space-y-4">
      <div>
        <Link href="/attendance" className="inline-flex items-center gap-1 text-sm text-gray-500 hover:text-black"><ArrowLeft size={14} />Asistencias</Link>
        <h1 className="text-xl font-semibold text-gray-900 mt-1">Registro masivo de asistencia</h1>
        <p className="text-sm text-gray-500">Para voluntariados, excursiones y actividades donde conviene marcar solo a quienes faltaron.</p>
      </div>
      <div role="tablist" className="inline-flex bg-gray-100 rounded-lg p-1 text-sm">
        {([['new', 'Nuevo registro'], ['history', 'Historial']] as [Tab, string][]).map(([k, l]) => (
          <button key={k} role="tab" aria-selected={tab === k} onClick={() => setTab(k)} className={`px-4 py-1.5 rounded-md ${tab === k ? 'bg-white shadow-sm font-medium' : 'text-gray-500'}`}>{l}</button>
        ))}
      </div>

      {notice && <div role="status" className="rounded-lg bg-green-50 border border-green-200 text-green-800 text-sm px-3 py-2">{notice}</div>}
      {error && <div role="alert" className="rounded-lg bg-red-50 border border-red-200 text-red-700 text-sm px-3 py-2">{error}</div>}

      {tab === 'history' && <History onResume={resume} onExport={exportBatch} onError={setError} onNotice={setNotice} />}

      {tab === 'new' && done && (
        <div className="bg-white border border-gray-200 rounded-xl p-5 space-y-4" role="status">
          <h2 className="text-base font-semibold text-gray-900">Registro confirmado</h2>
          <SummaryCards s={done.summary} />
          <p className="text-sm text-gray-600">Se crearon {done.applied.created} registros{done.applied.overwritten ? `, se corrigieron ${done.applied.overwritten}` : ''}{done.applied.kept ? `, se respetaron ${done.applied.kept} ya existentes` : ''}{done.applied.unchanged ? ` y ${done.applied.unchanged} ya estaban iguales` : ''}. No se enviaron avisos a las familias.</p>
          <div className="flex flex-wrap gap-2">
            <button onClick={() => exportBatch(done.batchId)} className="flex items-center gap-2 px-4 py-2 bg-[#F5C400] hover:bg-[#e0b300] rounded-lg text-sm font-semibold"><Download size={15} />Exportar Excel</button>
            <button onClick={() => exportBatch(done.batchId, 'ABSENT')} className="px-4 py-2 border border-gray-200 rounded-lg text-sm hover:bg-gray-50">Solo ausentes</button>
            <button onClick={newRecord} className="px-4 py-2 border border-gray-200 rounded-lg text-sm hover:bg-gray-50">Nuevo registro</button>
            <button onClick={() => { setDone(null); setTab('history'); }} className="px-4 py-2 border border-gray-200 rounded-lg text-sm hover:bg-gray-50">Ver historial</button>
          </div>
        </div>
      )}

      {tab === 'new' && !done && (
        <>
          {/* Paso 1-4: fecha/actividad, alcance y método */}
          <div className="bg-white border border-gray-200 rounded-xl p-4 space-y-4">
            <div className="grid sm:grid-cols-2 gap-3">
              <div><label className={label} htmlFor="b-date">Fecha</label><input id="b-date" type="date" max={todayGt()} value={setup.date} disabled={!!students} onChange={e => setSetup(p => ({ ...p, date: e.target.value, exceptionId: '' }))} className={field} /></div>
              <div><label className={label} htmlFor="b-act">Actividad</label>
                <select id="b-act" value={setup.exceptionId} disabled={!!students} onChange={e => {
                  const a = activities.find(x => x.id === e.target.value);
                  setSetup(p => ({ ...p, exceptionId: e.target.value, name: a ? a.name : p.name, method: a && !a.mandatory ? 'SELECTION' : 'EXCEPTION', unselected: a && !a.mandatory ? 'NONE' : 'ABSENT' }));
                }} className={field}>
                  <option value="">Asistencia escolar oficial del día</option>
                  {activities.map(a => <option key={a.id} value={a.id}>{a.name}{a.mandatory ? '' : ' (opcional)'}</option>)}
                </select></div>
            </div>
            {setup.exceptionId ? (
              <p className="text-sm text-gray-600 bg-gray-50 rounded-lg px-3 py-2">Se registra la asistencia <strong>a la actividad</strong>, aparte de la asistencia escolar. {activity && !activity.mandatory ? 'Es opcional: quien no participa no se registra y no queda ausente.' : 'El alcance es el de la actividad.'}</p>
            ) : (
              <>
                <fieldset className="space-y-2" disabled={!!students}><legend className={label}>Alcance</legend>
                  <div className="flex flex-wrap gap-x-5 gap-y-1">
                    {([['SCHOOL', 'Todo el colegio'], ['GRADES', 'Grados específicos'], ['SECTIONS', 'Secciones específicas']] as [Setup['scope'], string][]).map(([v, l]) => (
                      <label key={v} className="flex items-center gap-2 text-sm"><input type="radio" name="b-scope" checked={setup.scope === v} onChange={() => setSetup(p => ({ ...p, scope: v }))} />{l}</label>
                    ))}
                  </div>
                  {setup.scope === 'GRADES' && <div className="flex flex-wrap gap-1.5">{gradeNames.map(g => <button type="button" key={g} onClick={() => toggleIn('gradeNames', g)} aria-pressed={setup.gradeNames.includes(g)} className={`px-2.5 py-1 rounded-full text-xs border ${setup.gradeNames.includes(g) ? 'bg-[#F5C400] border-[#F5C400] font-medium' : 'border-gray-200 hover:bg-gray-50'}`}>{g}</button>)}</div>}
                  {setup.scope === 'SECTIONS' && <div className="flex flex-wrap gap-1.5">{grades.map(g => <button type="button" key={g.id} onClick={() => toggleIn('gradeIds', g.id)} aria-pressed={setup.gradeIds.includes(g.id)} className={`px-2.5 py-1 rounded-full text-xs border ${setup.gradeIds.includes(g.id) ? 'bg-[#F5C400] border-[#F5C400] font-medium' : 'border-gray-200 hover:bg-gray-50'}`}>{g.name} {g.section}</button>)}</div>}
                </fieldset>
                <p className="text-xs text-gray-400 -mt-2">Solo se cargan estudiantes activos para quienes ese día es escolar según el calendario.</p>
              </>
            )}
            <fieldset className="space-y-2" disabled={!!students}><legend className={label}>Método</legend>
              <label className="flex items-start gap-2 text-sm"><input className="mt-1" type="radio" name="b-method" checked={setup.method === 'EXCEPTION'} onChange={() => setSetup(p => ({ ...p, method: 'EXCEPTION', unselected: 'ABSENT' }))} /><span><strong>Por excepción:</strong> todos parten como presentes y marcas solo a quienes faltaron.</span></label>
              <label className="flex items-start gap-2 text-sm"><input className="mt-1" type="radio" name="b-method" checked={setup.method === 'SELECTION'} onChange={() => setSetup(p => ({ ...p, method: 'SELECTION' }))} /><span><strong>Por selección:</strong> marcas únicamente a quienes asistieron.</span></label>
              {setup.method === 'SELECTION' && (
                <div className="ml-6"><label className={label} htmlFor="b-uns">A quienes no marques</label>
                  <select id="b-uns" value={setup.unselected} onChange={e => setSetup(p => ({ ...p, unselected: e.target.value as Setup['unselected'] }))} className={`${field} max-w-xs`}>
                    <option value="ABSENT">Quedan ausentes</option><option value="NONE">No se registran (sin penalizar)</option></select></div>
              )}
            </fieldset>
            <div className="grid sm:grid-cols-2 gap-3">
              <div><label className={label} htmlFor="b-name">Nombre del registro</label><input id="b-name" value={setup.name} maxLength={100} placeholder="Ej.: Voluntariado institucional" onChange={e => setSetup(p => ({ ...p, name: e.target.value }))} className={field} /></div>
              <div><label className={label} htmlFor="b-reason">Motivo u observaciones</label><input id="b-reason" value={setup.reason} maxLength={500} onChange={e => setSetup(p => ({ ...p, reason: e.target.value }))} className={field} /></div>
            </div>
            {!students ? (
              <button onClick={() => loadStudents()} disabled={loading} className="px-4 py-2.5 bg-[#F5C400] hover:bg-[#e0b300] rounded-lg text-sm font-semibold disabled:opacity-50">{loading ? 'Cargando...' : 'Cargar estudiantes'}</button>
            ) : (
              <p className="text-xs text-gray-500">Para cambiar fecha, actividad, alcance o método, descarta este borrador con “Empezar de nuevo”. <button onClick={() => setAsk({ title: 'Empezar de nuevo', body: 'Se cierra esta pantalla y se pierden las marcas que no hayas guardado como borrador.', ok: () => { setAsk(null); newRecord(); } })} className="underline">Empezar de nuevo</button></p>
            )}
          </div>

          {students && (
            <>
              <div className="rounded-lg bg-amber-50 border border-amber-200 text-amber-900 text-sm px-3 py-2">
                Borrador en pantalla: <strong>nada se ha registrado todavía</strong>. Se guardará la asistencia solo cuando confirmes el registro.
                {info && info.excludedByCalendar > 0 && <> {info.excludedByCalendar} estudiantes no se cargaron porque ese día no es escolar para ellos.</>}
              </div>

              <div className="sticky top-0 z-10 -mx-1 px-1 py-2 bg-gray-50/95 backdrop-blur">
                <div className="grid grid-cols-3 sm:grid-cols-6 gap-2" aria-live="polite">
                  <Stat label="Estudiantes" value={students.length} /><Stat label="Presentes" value={counts.PRESENT} tone="text-green-700" /><Stat label="Tarde" value={counts.LATE} tone="text-yellow-700" />
                  <Stat label="Ausentes" value={counts.ABSENT} tone="text-red-600" /><Stat label="Justificados" value={counts.EXCUSED} tone="text-blue-700" />
                  <Stat label={setup.method === 'SELECTION' ? 'Sin marcar' : 'Asistencia'} value={setup.method === 'SELECTION' ? counts.NONE : counts.rate === null ? '—' : `${counts.rate}%`} />
                </div>
                {setup.method === 'SELECTION' && counts.rate !== null && <p className="text-xs text-gray-500 mt-1">{counts.rate}% de asistencia propuesta (sin contar justificados).</p>}
              </div>

              <div className="bg-white border border-gray-200 rounded-xl p-3 space-y-3">
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  <div className="relative col-span-2 sm:col-span-1"><Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" /><input type="search" aria-label="Filtrar estudiantes de la lista" value={q} onChange={e => { setQ(e.target.value); setPage(1); }} placeholder="Nombre, apellido o código" className={`${field} pl-8`} /></div>
                  <select aria-label="Grado" value={fGrade} onChange={e => { setFGrade(e.target.value); setFSection(''); setPage(1); }} className={field}><option value="">Todos los grados</option>{gradeNames.map(g => <option key={g}>{g}</option>)}</select>
                  <select aria-label="Sección" value={fSection} onChange={e => { setFSection(e.target.value); setPage(1); }} className={field}><option value="">Todas las secciones</option>{sectionsFor(fGrade).map(s => <option key={s}>{s}</option>)}</select>
                  <select aria-label="Estado" value={fStatus} onChange={e => { setFStatus(e.target.value as typeof fStatus); setPage(1); }} className={field}>
                    <option value="">Todos los estados</option><option value="PRESENT">Solo presentes</option><option value="ABSENT">Solo ausentes</option><option value="EXCUSED">Solo justificados</option><option value="LATE">Solo tarde</option><option value="NONE">Sin marcar</option></select>
                </div>
                <div className="flex flex-wrap items-center gap-2 border-t border-gray-100 pt-3">
                  <span className="text-xs font-medium text-gray-700">Aplicar a:</span>
                  <label className="flex items-center gap-1.5 text-sm"><input type="radio" name="b-apply" checked={applyTo === 'filtered'} onChange={() => setApplyTo('filtered')} />Resultados filtrados ({filtered.length})</label>
                  <label className="flex items-center gap-1.5 text-sm"><input type="radio" name="b-apply" checked={applyTo === 'all'} onChange={() => setApplyTo('all')} />Toda la población ({students.length})</label>
                  <span className="hidden sm:block flex-1" />
                  <button onClick={() => bulkApply('PRESENT')} className="px-3 py-1.5 border border-green-300 text-green-800 bg-green-50 rounded-lg text-sm hover:bg-green-100">Marcar presentes</button>
                  <button onClick={() => bulkApply('ABSENT')} className="px-3 py-1.5 border border-red-300 text-red-700 bg-red-50 rounded-lg text-sm hover:bg-red-100">Marcar ausentes</button>
                  {setup.method === 'SELECTION' && <button onClick={() => bulkApply(null)} className="px-3 py-1.5 border border-gray-200 rounded-lg text-sm hover:bg-gray-50">Quitar marcas</button>}
                </div>
              </div>

              <div className="bg-white border border-gray-200 rounded-xl overflow-hidden">
                {filtered.length === 0 ? <p className="text-sm text-gray-500 text-center py-10">Ningún estudiante coincide con los filtros.</p> : (
                  <ul className="divide-y divide-gray-100">
                    {view.map(s => (
                      <li key={s.id} className="px-3 sm:px-4 py-2.5 flex flex-wrap items-center gap-x-4 gap-y-2">
                        <div className="min-w-0 flex-1 basis-48">
                          <p className="text-sm font-medium text-gray-900 truncate"><StudentLink id={s.id} firstName={s.firstName} lastName={s.lastName}>{s.lastName}, {s.firstName}</StudentLink></p>
                          <p className="text-xs text-gray-500">{s.studentCode} · {s.grade} {s.section}</p>
                          {(s.existing || s.excused) && (
                            <p className="text-xs text-amber-700 mt-0.5">
                              {s.existing && `Ya registrado: ${LABEL[s.existing.status].toLowerCase()} (${SOURCE[s.existing.source] || s.existing.source})`}{s.existing && s.excused ? ' · ' : ''}{s.excused && 'tiene excusa aprobada'}
                            </p>
                          )}
                        </div>
                        <div role="group" aria-label={`Estado de ${s.firstName} ${s.lastName}`} className="flex gap-1">
                          {STATUSES.map(st => (
                            <button key={st} type="button" onClick={() => setMark(s.id, st)} aria-pressed={marks[s.id] === st}
                              className={`px-2.5 py-1.5 rounded-md text-xs border ${marks[s.id] === st ? `${CHIP[st]} font-semibold` : 'border-gray-200 text-gray-500 hover:bg-gray-50'}`}>{LABEL[st]}</button>
                          ))}
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
                {filtered.length > PAGE && (
                  <div className="flex items-center justify-between px-4 py-3 border-t border-gray-100 text-sm text-gray-500">
                    <span>{(Math.min(page, pages) - 1) * PAGE + 1}–{Math.min(Math.min(page, pages) * PAGE, filtered.length)} de {filtered.length}</span>
                    <div className="flex gap-1">
                      <button onClick={() => setPage(p => Math.max(1, p - 1))} disabled={page <= 1} aria-label="Página anterior" className="p-2 border border-gray-200 rounded-lg disabled:opacity-40"><ChevronLeft size={16} /></button>
                      <button onClick={() => setPage(p => Math.min(pages, p + 1))} disabled={page >= pages} aria-label="Página siguiente" className="p-2 border border-gray-200 rounded-lg disabled:opacity-40"><ChevronRight size={16} /></button>
                    </div>
                  </div>
                )}
              </div>

              {conflictsLocal > 0 && <p className="text-xs text-amber-700">{conflictsLocal} estudiantes ya tienen una asistencia distinta a la marcada; podrás decidir qué hacer al confirmar.</p>}
              <div className="flex flex-wrap gap-2 pb-6">
                <button onClick={onReview} disabled={saving} className="px-5 py-2.5 bg-[#F5C400] hover:bg-[#e0b300] rounded-lg text-sm font-semibold disabled:opacity-50">{saving ? 'Procesando...' : 'Vista previa y confirmar'}</button>
                <button onClick={onSaveDraft} disabled={saving} className="px-4 py-2.5 border border-gray-200 rounded-lg text-sm hover:bg-gray-50 disabled:opacity-50">Guardar borrador</button>
                <button onClick={reset} className="px-4 py-2.5 border border-gray-200 rounded-lg text-sm hover:bg-gray-50">Restablecer borrador</button>
              </div>
            </>
          )}
        </>
      )}

      <Modal open={!!ask} onClose={() => setAsk(null)} title={ask?.title || ''} size="sm">
        {ask && <div className="space-y-4 text-sm"><p className="text-gray-700">{ask.body}</p>
          <div className="flex justify-end gap-2"><button onClick={() => setAsk(null)} className="px-4 py-2 border border-gray-200 rounded-lg hover:bg-gray-50">Cancelar</button><button onClick={ask.ok} className="px-4 py-2 bg-[#F5C400] hover:bg-[#e0b300] rounded-lg font-semibold">Continuar</button></div></div>}
      </Modal>

      <Modal open={!!review} onClose={() => setReview(null)} title="Confirmar registro masivo" size="lg">
        {review && (
          <div className="space-y-4 text-sm">
            <SummaryCards s={review.summary} />
            <p className="text-gray-600">{review.summary.target === 'ACTIVITY' ? 'Se guardará la asistencia a la actividad; la asistencia escolar oficial no cambia.' : 'Se guardará como asistencia escolar oficial, con origen “registro masivo” y sin hora de ingreso.'}</p>
            {review.summary.excludedByCalendar > 0 && <p className="text-xs text-gray-500">{review.summary.excludedByCalendar} estudiantes excluidos por el calendario.</p>}
            {review.summary.conflicts > 0 && (
              <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 space-y-2">
                <p className="font-medium text-amber-900">{review.summary.conflicts} estudiantes ya tienen una asistencia distinta registrada</p>
                <ul className="text-xs text-amber-900 max-h-32 overflow-y-auto space-y-0.5">{review.summary.conflictSample.map(c => <li key={c.studentId}>{c.name} ({c.code}): hay {LABEL[c.existingStatus].toLowerCase()} ({SOURCE[c.existingSource] || c.existingSource}), el borrador dice {LABEL[c.newStatus].toLowerCase()}</li>)}</ul>
                <label className="flex items-start gap-2"><input className="mt-1" type="radio" name="pol" checked={review.policy === 'KEEP'} onChange={() => setReview({ ...review, policy: 'KEEP' })} /><span><strong>Respetar lo ya registrado</strong> (recomendado): esos estudiantes no cambian.</span></label>
                <label className="flex items-start gap-2"><input className="mt-1" type="radio" name="pol" checked={review.policy === 'OVERWRITE'} onChange={() => setReview({ ...review, policy: 'OVERWRITE' })} /><span><strong>Sobrescribir con el borrador</strong>: queda como corrección autorizada y se puede revertir; la hora RFID original se conserva.</span></label>
              </div>
            )}
            <label className="flex items-start gap-2 bg-gray-50 rounded-lg p-3"><input className="mt-0.5" type="checkbox" checked={review.verified} onChange={e => setReview({ ...review, verified: e.target.checked })} /><span>Confirmo que se ha verificado la asistencia del grupo.</span></label>
            <div className="flex justify-end gap-2">
              <button onClick={() => setReview(null)} className="px-4 py-2 border border-gray-200 rounded-lg hover:bg-gray-50">Volver</button>
              <button onClick={onConfirm} disabled={!review.verified || saving} className="px-4 py-2 bg-[#F5C400] hover:bg-[#e0b300] rounded-lg font-semibold disabled:opacity-40">{saving ? 'Guardando...' : 'Confirmar registro masivo'}</button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}

function Stat({ label: l, value, tone = 'text-gray-900' }: { label: string; value: number | string; tone?: string }) {
  return <div className="bg-white border border-gray-200 rounded-xl px-3 py-2"><p className="text-[11px] text-gray-500">{l}</p><p className={`text-lg font-semibold ${tone}`}>{value}</p></div>;
}
function SummaryCards({ s }: { s: BulkSummary }) {
  return (
    <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
      <Stat label="Registrados" value={s.recorded} /><Stat label="Presentes" value={s.counts.PRESENT + s.counts.LATE} tone="text-green-700" /><Stat label="Ausentes" value={s.counts.ABSENT} tone="text-red-600" />
      <Stat label="Justificados" value={s.counts.EXCUSED} tone="text-blue-700" /><Stat label="Asistencia" value={s.rate === null ? '—' : `${s.rate}%`} />
    </div>
  );
}

// ---------- Historial ----------
function History({ onResume, onExport, onError, onNotice }: { onResume: (id: string) => void; onExport: (id: string) => void; onError: (m: string) => void; onNotice: (m: string) => void }) {
  const [data, setData] = useState<{ items: BulkBatch[]; page: number; pages: number; total: number } | null>(null);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [revert, setRevert] = useState<BulkBatch | null>(null);
  const [reason, setReason] = useState('');
  const [discard, setDiscard] = useState<BulkBatch | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try { setData((await api.get('/bulk-attendance', { params: { page, pageSize: 15 } })).data); } catch (e) { onError(errText(e, 'No se pudo cargar el historial.')); }
    setLoading(false);
  }, [page, onError]);
  useEffect(() => { load(); }, [load]);

  const doRevert = async () => {
    if (!revert) return; setBusy(true);
    try {
      const r = await api.post(`/bulk-attendance/${revert.id}/revert`, { reason });
      onNotice(`Registro revertido: ${r.data.removed ?? 0} registros retirados, ${r.data.restored ?? 0} restaurados${r.data.skipped?.length ? `, ${r.data.skipped.length} no se tocaron porque se modificaron después` : ''}.`);
      setRevert(null); setReason(''); load();
    } catch (e) { onError(errText(e, 'No se pudo revertir.')); setRevert(null); }
    setBusy(false);
  };
  const doDiscard = async () => {
    if (!discard) return; setBusy(true);
    try { await api.delete(`/bulk-attendance/${discard.id}`); onNotice('Borrador descartado.'); setDiscard(null); load(); } catch (e) { onError(errText(e, 'No se pudo descartar.')); setDiscard(null); }
    setBusy(false);
  };
  const badge = (s: BulkBatch['status']) => s === 'CONFIRMED' ? 'bg-green-100 text-green-800' : s === 'REVERTED' ? 'bg-gray-200 text-gray-700' : 'bg-yellow-100 text-yellow-800';
  const text = { DRAFT: 'Borrador', CONFIRMED: 'Confirmado', REVERTED: 'Revertido' };

  return (
    <div className="bg-white border border-gray-200 rounded-xl overflow-hidden">
      {loading && !data ? <p className="text-sm text-gray-400 text-center py-10">Cargando historial...</p>
        : !data || data.items.length === 0 ? <p className="text-sm text-gray-500 text-center py-10">Todavía no hay registros masivos.</p> : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-gray-50 text-xs text-gray-500"><tr><th className="text-left px-3 py-2">Fecha</th><th className="text-left px-3 py-2">Registro</th><th className="text-left px-3 py-2">Estado</th><th className="text-left px-3 py-2">Creado por</th><th className="px-3 py-2" /></tr></thead>
            <tbody className="divide-y divide-gray-100">
              {data.items.map(b => (
                <tr key={b.id}>
                  <td className="px-3 py-2 whitespace-nowrap">{fmtDay(b.date.slice(0, 10))}</td>
                  <td className="px-3 py-2"><span className="font-medium text-gray-900">{b.name}</span>{b.exception && <span className="block text-xs text-gray-500">Actividad: {b.exception.name}</span>}{b.revertReason && <span className="block text-xs text-gray-500">Motivo de reversión: {b.revertReason}</span>}</td>
                  <td className="px-3 py-2"><span className={`text-xs px-2 py-1 rounded-full ${badge(b.status)}`}>{text[b.status]}</span></td>
                  <td className="px-3 py-2 text-gray-600">{b.createdBy || '—'}</td>
                  <td className="px-3 py-2 text-right whitespace-nowrap space-x-1">
                    {b.status === 'DRAFT' && <><button onClick={() => onResume(b.id)} className="px-2.5 py-1.5 border border-gray-200 rounded-lg text-xs hover:bg-gray-50">Continuar</button><button onClick={() => setDiscard(b)} className="px-2.5 py-1.5 border border-gray-200 rounded-lg text-xs hover:bg-red-50 text-red-600">Descartar</button></>}
                    {b.status !== 'DRAFT' && <button onClick={() => onExport(b.id)} className="px-2.5 py-1.5 border border-gray-200 rounded-lg text-xs hover:bg-gray-50">Excel</button>}
                    {b.status === 'CONFIRMED' && <button onClick={() => { setRevert(b); setReason(''); }} className="px-2.5 py-1.5 border border-gray-200 rounded-lg text-xs hover:bg-gray-50">Revertir</button>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {data && data.pages > 1 && (
        <div className="flex items-center justify-between px-4 py-3 border-t border-gray-100 text-sm text-gray-500">
          <span>Página {data.page} de {data.pages}</span>
          <div className="flex gap-1">
            <button onClick={() => setPage(p => p - 1)} disabled={page <= 1} aria-label="Página anterior" className="p-2 border border-gray-200 rounded-lg disabled:opacity-40"><ChevronLeft size={16} /></button>
            <button onClick={() => setPage(p => p + 1)} disabled={page >= data.pages} aria-label="Página siguiente" className="p-2 border border-gray-200 rounded-lg disabled:opacity-40"><ChevronRight size={16} /></button>
          </div>
        </div>
      )}
      <Modal open={!!revert} onClose={() => setRevert(null)} title="Revertir registro masivo" size="sm">
        {revert && <div className="space-y-3 text-sm">
          <p>Se retirarán los registros que creó <strong>{revert.name}</strong> y se restaurará lo que corrigió. Lo que se haya modificado después no se toca. Queda constancia en la auditoría.</p>
          <div><label className={label} htmlFor="rv-reason">Motivo (obligatorio)</label><textarea id="rv-reason" rows={2} maxLength={500} value={reason} onChange={e => setReason(e.target.value)} className={field} /></div>
          <div className="flex justify-end gap-2"><button onClick={() => setRevert(null)} className="px-4 py-2 border border-gray-200 rounded-lg hover:bg-gray-50">Cancelar</button><button onClick={doRevert} disabled={busy || reason.trim().length < 3} className="px-4 py-2 bg-red-600 text-white rounded-lg hover:bg-red-700 disabled:opacity-40">Revertir</button></div>
        </div>}
      </Modal>
      <Modal open={!!discard} onClose={() => setDiscard(null)} title="Descartar borrador" size="sm">
        {discard && <div className="space-y-3 text-sm"><p>¿Descartar el borrador <strong>{discard.name}</strong>? No se había registrado ninguna asistencia.</p>
          <div className="flex justify-end gap-2"><button onClick={() => setDiscard(null)} className="px-4 py-2 border border-gray-200 rounded-lg hover:bg-gray-50">Cancelar</button><button onClick={doDiscard} disabled={busy} className="px-4 py-2 bg-red-600 text-white rounded-lg hover:bg-red-700">Descartar</button></div></div>}
      </Modal>
    </div>
  );
}

export default function BulkAttendancePage() {
  return <Suspense fallback={<div className="p-6 text-sm text-gray-400">Cargando...</div>}><BulkInner /></Suspense>;
}
