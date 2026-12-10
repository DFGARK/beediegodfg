'use client';
import { useCallback, useEffect, useState } from 'react';
import { Plus, Search, X, ChevronLeft, ChevronRight, Eye, Pencil, Trash2, Check, Ban } from 'lucide-react';
import api from '@/lib/axios';
import { Excuse, ExcuseStatus, ExcuseType, Paged, Student } from '@/types';
import Modal from '@/components/ui/Modal';
import StudentLink, { StudentAvatar } from '@/components/StudentLink';
import { useAuthStore } from '@/store/authStore';
import { useGrades } from '@/lib/useGrades';
import { usePersistedState, useScrollRestore } from '@/lib/usePersistedState';
import { getSocket } from '@/lib/socket';

const EXCUSE_TYPES: { value: ExcuseType; label: string; color: string }[] = [
  { value: 'MEDICAL', label: 'Medica', color: 'bg-red-100 text-red-700' },
  { value: 'FAMILY', label: 'Familiar', color: 'bg-purple-100 text-purple-700' },
  { value: 'OFFICIAL', label: 'Oficial', color: 'bg-blue-100 text-blue-700' },
  { value: 'OTHER', label: 'Otra', color: 'bg-gray-100 text-gray-600' },
];
const typeConfig = Object.fromEntries(EXCUSE_TYPES.map(t => [t.value, t]));

const STATUSES: { value: ExcuseStatus; label: string; color: string }[] = [
  { value: 'PENDING', label: 'Pendiente', color: 'bg-yellow-100 text-yellow-800' },
  { value: 'APPROVED', label: 'Aprobada', color: 'bg-green-100 text-green-800' },
  { value: 'REJECTED', label: 'Rechazada', color: 'bg-red-100 text-red-700' },
  { value: 'NEEDS_INFO', label: 'Requiere informacion', color: 'bg-orange-100 text-orange-800' },
];
const statusConfig = Object.fromEntries(STATUSES.map(s => [s.value, s]));

const AUDIT_LABEL: Record<string, string> = {
  CREATED: 'Registrada', UPDATED: 'Modificada', APPROVED: 'Aprobada', REJECTED: 'Rechazada', DELETED: 'Eliminada',
  INFO_REQUESTED: 'Se pidio informacion', INFO_PROVIDED: 'El encargado respondio',
};

// Quien puede hacer que (el servidor lo vuelve a comprobar en cada peticion).
const WRITERS = ['ADMIN', 'DIRECTOR', 'SECRETARY', 'COORDINATOR'];
const REVIEWERS = ['COORDINATOR'];

const PAGE_SIZE = 25;
const today = () => new Date().toLocaleDateString('en-CA');
const fmtDate = (iso: string) => new Date(iso).toLocaleDateString('es-GT', { timeZone: 'UTC' });
const fmtDateTime = (iso: string) => new Date(iso).toLocaleString('es-GT');
const period = (e: Excuse) => {
  const a = fmtDate(e.absenceFrom); const b = fmtDate(e.absenceTo);
  return a === b ? a : `${a} - ${b}`;
};
const errText = (e: unknown, fallback: string) =>
  (e as { response?: { data?: { error?: string } } })?.response?.data?.error || fallback;

interface Filters {
  q: string; grade: string; section: string; type: string; status: string; from: string; to: string; page: number;
}
const EMPTY: Filters = { q: '', grade: '', section: '', type: '', status: '', from: '', to: '', page: 1 };

interface FormState { studentId: string; type: ExcuseType; reason: string; description: string; range: boolean; dateFrom: string; dateTo: string }
const emptyForm = (): FormState => ({ studentId: '', type: 'OTHER', reason: '', description: '', range: false, dateFrom: today(), dateTo: today() });

const selectCls = 'w-full border border-gray-200 rounded-lg px-2.5 py-2 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-[#F5C400]';

export default function ExcusesPage() {
  const role = useAuthStore(s => s.user?.role) || '';
  const canWrite = WRITERS.includes(role);
  const canReview = REVIEWERS.includes(role);
  const { gradeNames, sectionsFor } = useGrades();

  // Los filtros y la pagina se conservan al ir a un perfil y volver.
  const [filters, setFilters, ready] = usePersistedState<Filters>('attendvo:excuses:filters', EMPTY);
  const [qInput, setQInput] = useState('');
  const [data, setData] = useState<Paged<Excuse> | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  useScrollRestore('attendvo:excuses:scroll', ready && !loading, data?.total);

  // La caja de busqueda escribe en un estado local y actualiza el filtro con una pausa corta.
  useEffect(() => { if (ready) setQInput(filters.q); /* solo al restaurar */ // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready]);
  useEffect(() => {
    if (!ready || qInput === filters.q) return;
    const t = setTimeout(() => setFilters(f => ({ ...f, q: qInput, page: 1 })), 300);
    return () => clearTimeout(t);
  }, [qInput, ready, filters.q, setFilters]);

  const set = (patch: Partial<Filters>) => setFilters(f => ({ ...f, ...patch, page: patch.page ?? 1 }));

  const fetchExcuses = useCallback(async () => {
    if (!ready) return;
    setLoading(true); setError('');
    try {
      const params: Record<string, string | number> = { page: filters.page, pageSize: PAGE_SIZE };
      (['q', 'grade', 'section', 'type', 'status', 'from', 'to'] as const).forEach(k => { if (filters[k]) params[k] = filters[k]; });
      const { data } = await api.get<Paged<Excuse>>('/excuses', { params });
      setData(data);
    } catch (e) { setError(errText(e, 'No se pudieron cargar las excusas. Intenta de nuevo.')); }
    setLoading(false);
  }, [filters, ready]);

  useEffect(() => { fetchExcuses(); }, [fetchExcuses]);

  const hasFilters = Object.entries(filters).some(([k, v]) => k !== 'page' && v);
  const clear = () => { setQInput(''); setFilters(EMPTY); };

  // ---- Nueva / editar ----
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<Excuse | null>(null);
  const [form, setForm] = useState<FormState>(emptyForm());
  const [picked, setPicked] = useState<Pick<Student, 'id' | 'firstName' | 'lastName' | 'studentCode'> & { gradeLabel: string } | null>(null);
  const [formError, setFormError] = useState('');
  const [saving, setSaving] = useState(false);

  // Buscador de estudiantes del formulario (nombre, codigo, grado y seccion).
  const [sq, setSq] = useState(''); const [sGrade, setSGrade] = useState(''); const [sSection, setSSection] = useState('');
  const [results, setResults] = useState<Student[]>([]);
  const [searching, setSearching] = useState(false);
  useEffect(() => {
    if (!formOpen || editing || picked) return;
    if (sq.trim().length < 2 && !sGrade && !sSection) { setResults([]); return; }
    setSearching(true);
    const t = setTimeout(async () => {
      try {
        const { data } = await api.get<Student[]>('/students', { params: { search: sq.trim() || undefined, grade: sGrade || undefined, section: sSection || undefined, isActive: 'true', limit: 8 } });
        setResults(data);
      } catch { setResults([]); }
      setSearching(false);
    }, 300);
    return () => clearTimeout(t);
  }, [sq, sGrade, sSection, formOpen, editing, picked]);

  const openNew = () => {
    setEditing(null); setForm(emptyForm()); setPicked(null); setSq(''); setSGrade(''); setSSection(''); setResults([]); setFormError(''); setFormOpen(true);
  };
  const openEdit = (e: Excuse) => {
    setDetail(null);
    setEditing(e);
    setPicked({ id: e.student.id, firstName: e.student.firstName, lastName: e.student.lastName, studentCode: e.student.studentCode, gradeLabel: `${e.student.grade?.name ?? ''} ${e.student.grade?.section ?? ''}` });
    setForm({
      studentId: e.studentId, type: e.type, reason: e.reason, description: e.description || '',
      range: e.absenceFrom.slice(0, 10) !== e.absenceTo.slice(0, 10),
      dateFrom: e.absenceFrom.slice(0, 10), dateTo: e.absenceTo.slice(0, 10),
    });
    setFormError(''); setFormOpen(true);
  };

  const save = async () => {
    setFormError('');
    if (!picked) return setFormError('Selecciona un estudiante.');
    if (!form.reason.trim()) return setFormError('Escribe el motivo.');
    if (!form.dateFrom || (form.range && !form.dateTo)) return setFormError('Indica las fechas.');
    if (form.range && form.dateTo < form.dateFrom) return setFormError('La fecha final no puede ser anterior a la inicial.');
    setSaving(true);
    const body = { type: form.type, reason: form.reason.trim(), description: form.description.trim() || null, dateFrom: form.dateFrom, dateTo: form.range ? form.dateTo : form.dateFrom };
    try {
      if (editing) await api.put(`/excuses/${editing.id}`, body);
      else await api.post('/excuses', { ...body, studentId: picked.id });
      setFormOpen(false);
      setNotice(editing ? 'Excusa actualizada.' : 'Excusa registrada. Queda pendiente hasta que Coordinacion la revise.');
      fetchExcuses();
    } catch (e) { setFormError(errText(e, 'No se pudo guardar. Intenta de nuevo.')); }
    setSaving(false);
  };

  // ---- Detalle, revision y eliminacion ----
  const [detail, setDetail] = useState<Excuse | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [note, setNote] = useState('');
  const [actionError, setActionError] = useState('');
  const [acting, setActing] = useState(false);

  const openDetail = async (e: Excuse) => {
    setDetail(e); setNote(''); setActionError(''); setDetailLoading(true);
    try { setDetail((await api.get<Excuse>(`/excuses/${e.id}`)).data); } catch { /* se muestra lo que ya hay */ }
    setDetailLoading(false);
  };
  // Solicitudes desde ATTENDVO Family aparecen sin recargar.
  useEffect(() => {
    const socket = getSocket();
    const onNew = (p: { source?: string }) => { if (p && p.source === 'FAMILY') setNotice('Nueva solicitud o respuesta desde ATTENDVO Family.'); fetchExcuses(); };
    socket.on('excuse:new', onNew);
    return () => { socket.off('excuse:new', onNew); };
  }, [fetchExcuses]);

  const review = async (decision: 'approve' | 'reject' | 'request-info') => {
    if (!detail) return;
    if (decision === 'reject' && !note.trim()) return setActionError('Indica el motivo del rechazo.');
    if (decision === 'request-info' && !note.trim()) return setActionError('Escribe que informacion necesitas.');
    setActing(true); setActionError('');
    try {
      await api.post(`/excuses/${detail.id}/${decision}`, { note: note.trim() || undefined });
      setDetail(null);
      setNotice(decision === 'approve' ? 'Excusa aprobada.' : decision === 'reject' ? 'Excusa rechazada.' : 'Se pidio informacion al encargado.');
      fetchExcuses();
    } catch (e) { setActionError(errText(e, 'No se pudo completar la accion.')); }
    setActing(false);
  };
  const remove = async (e: Excuse) => {
    if (!confirm('Eliminar esta excusa? Se conserva el registro de auditoria.')) return;
    try { await api.delete(`/excuses/${e.id}`); setDetail(null); setNotice('Excusa eliminada.'); fetchExcuses(); }
    catch (err) { alert(errText(err, 'No se pudo eliminar.')); }
  };

  const items = data?.items ?? [];
  const canEditRow = (e: Excuse) => canWrite && e.status === 'PENDING';
  const canDeleteRow = (e: Excuse) => canWrite && e.status !== 'APPROVED';

  const Actions = ({ e }: { e: Excuse }) => (
    <div className="flex items-center gap-1 justify-end">
      <button onClick={() => openDetail(e)} aria-label="Ver detalle" title="Ver detalle" className="p-2 text-gray-400 hover:text-black transition-colors"><Eye size={15} /></button>
      {canEditRow(e) && <button onClick={() => openEdit(e)} aria-label="Modificar" title="Modificar" className="p-2 text-gray-400 hover:text-black transition-colors"><Pencil size={15} /></button>}
      {canDeleteRow(e) && <button onClick={() => remove(e)} aria-label="Eliminar" title="Eliminar" className="p-2 text-gray-300 hover:text-red-500 transition-colors"><Trash2 size={15} /></button>}
    </div>
  );

  return (
    <div className="p-4 sm:p-6 space-y-4">
      <div className="flex items-start sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-gray-900">Excusas</h1>
          <p className="text-sm text-gray-500" aria-live="polite">
            {loading && !data ? 'Cargando...' : `${data?.total ?? 0} ${data?.total === 1 ? 'registro encontrado' : 'registros encontrados'}`}
          </p>
        </div>
        {canWrite && (
          <button onClick={openNew} className="flex items-center gap-2 bg-black text-white rounded-lg px-3 sm:px-4 py-2 text-sm font-medium hover:bg-gray-800 transition shrink-0">
            <Plus size={16} /> <span className="sm:hidden">Nueva</span><span className="hidden sm:inline">Nueva excusa</span>
          </button>
        )}
      </div>

      {notice && (
        <div role="status" className="flex items-start justify-between gap-3 bg-green-50 border border-green-200 text-green-800 text-sm rounded-lg px-3 py-2">
          <span>{notice}</span>
          <button onClick={() => setNotice('')} aria-label="Cerrar aviso"><X size={14} /></button>
        </div>
      )}

      {/* Filtros: se aplican solos y a la vez */}
      <div className="bg-white rounded-xl border border-gray-200 p-3 sm:p-4 space-y-3">
        <div className="relative">
          <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
          <input
            type="search" value={qInput} onChange={e => setQInput(e.target.value)}
            placeholder="Buscar por nombre, apellido o codigo de estudiante..."
            aria-label="Buscar estudiante"
            className="w-full pl-9 pr-3 py-2 border border-gray-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-[#F5C400]"
          />
        </div>
        <div className="grid grid-cols-2 md:grid-cols-4 xl:grid-cols-7 gap-2">
          <label className="text-xs text-gray-500">Grado
            <select value={filters.grade} onChange={e => set({ grade: e.target.value, section: '' })} className={selectCls}>
              <option value="">Todos</option>{gradeNames.map(g => <option key={g}>{g}</option>)}
            </select>
          </label>
          <label className="text-xs text-gray-500">Seccion
            <select value={filters.section} onChange={e => set({ section: e.target.value })} className={selectCls}>
              <option value="">Todas</option>{sectionsFor(filters.grade).map(s => <option key={s}>{s}</option>)}
            </select>
          </label>
          <label className="text-xs text-gray-500">Tipo
            <select value={filters.type} onChange={e => set({ type: e.target.value })} className={selectCls}>
              <option value="">Todos</option>{EXCUSE_TYPES.map(t => <option key={t.value} value={t.value}>{t.label}</option>)}
            </select>
          </label>
          <label className="text-xs text-gray-500">Estado
            <select value={filters.status} onChange={e => set({ status: e.target.value })} className={selectCls}>
              <option value="">Todos</option>{STATUSES.map(s => <option key={s.value} value={s.value}>{s.label}</option>)}
            </select>
          </label>
          <label className="text-xs text-gray-500">Desde
            <input type="date" value={filters.from} max={filters.to || undefined} onChange={e => set({ from: e.target.value })} className={selectCls} />
          </label>
          <label className="text-xs text-gray-500">Hasta
            <input type="date" value={filters.to} min={filters.from || undefined} onChange={e => set({ to: e.target.value })} className={selectCls} />
          </label>
          <div className="flex items-end col-span-2 md:col-span-1">
            <button onClick={clear} disabled={!hasFilters} className="w-full px-3 py-2 text-sm border border-gray-200 rounded-lg text-gray-600 hover:bg-gray-50 disabled:opacity-40 transition">
              Limpiar filtros
            </button>
          </div>
        </div>
        <p className="text-xs text-gray-400">Presiona el nombre de un estudiante para consultar su perfil.</p>
      </div>

      {error && <div role="alert" className="bg-red-50 border border-red-200 text-red-700 text-sm rounded-lg px-3 py-2">{error}</div>}

      <div className={`bg-white rounded-xl border border-gray-200 overflow-hidden transition-opacity ${loading && data ? 'opacity-60' : ''}`}>
        {/* Celular: tarjetas */}
        <ul className="md:hidden divide-y divide-gray-100">
          {loading && !data ? (
            <li className="text-center py-10 text-gray-400 text-sm">Cargando...</li>
          ) : items.length === 0 ? (
            <li className="text-center py-10 text-gray-400 text-sm">{hasFilters ? 'No hay excusas con esos filtros.' : 'Aun no hay excusas registradas.'}</li>
          ) : items.map(ex => (
            <li key={ex.id} className="px-4 py-3 space-y-2">
              <div className="flex items-center gap-3">
                <StudentAvatar id={ex.student.id} firstName={ex.student.firstName} lastName={ex.student.lastName} />
                <div className="min-w-0 flex-1">
                  <StudentLink id={ex.student.id} firstName={ex.student.firstName} lastName={ex.student.lastName} className="font-medium text-gray-900 text-sm truncate block" />
                  <p className="text-xs text-gray-400 break-words">{ex.student.grade?.name} · Seccion {ex.student.grade?.section} · {period(ex)}</p>
                </div>
                <span className={`text-xs font-medium px-2.5 py-0.5 rounded-full shrink-0 ${statusConfig[ex.status].color}`}>{statusConfig[ex.status].label}</span>
              </div>
              <div className="pl-12 flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <span className={`text-[11px] font-medium px-2 py-0.5 rounded-full ${typeConfig[ex.type].color}`}>{typeConfig[ex.type].label}</span>
                  <p className="text-sm text-gray-700 break-words mt-1">{ex.reason}</p>
                </div>
                <Actions e={ex} />
              </div>
            </li>
          ))}
        </ul>

        {/* Tablet/computadora: tabla */}
        <div className="hidden md:block overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="bg-gray-50 border-b border-gray-100">
                {['Estudiante', 'Grado', 'Seccion', 'Tipo', 'Motivo', 'Fecha de ausencia', 'Estado', 'Registrado por', 'Aprobado por', ''].map(h => (
                  <th key={h || 'acciones'} className={`px-2 py-3 text-left text-xs font-medium text-gray-500 ${h ? '' : 'sticky right-0 bg-gray-50 shadow-[-8px_0_8px_-8px_rgba(0,0,0,0.12)]'}`}>{h || <span className="sr-only">Acciones</span>}</th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-50">
              {loading && !data ? (
                <tr><td colSpan={10} className="text-center py-10 text-gray-400">Cargando...</td></tr>
              ) : items.length === 0 ? (
                <tr><td colSpan={10} className="text-center py-10 text-gray-400">{hasFilters ? 'No hay excusas con esos filtros.' : 'Aun no hay excusas registradas.'}</td></tr>
              ) : items.map(ex => (
                <tr key={ex.id} className="group hover:bg-gray-50 transition-colors">
                  <td className="px-2 py-3">
                    <div className="flex items-center gap-2">
                      <StudentAvatar id={ex.student.id} firstName={ex.student.firstName} lastName={ex.student.lastName} size="sm" />
                      <div className="min-w-0">
                        <StudentLink id={ex.student.id} firstName={ex.student.firstName} lastName={ex.student.lastName} className="font-medium text-gray-900 text-sm block" />
                        <p className="text-xs text-gray-400">{ex.student.studentCode}</p>
                      </div>
                    </div>
                  </td>
                  <td className="px-2 py-3 text-gray-600">{ex.student.grade?.name}</td>
                  <td className="px-2 py-3 text-gray-600">{ex.student.grade?.section}</td>
                  <td className="px-2 py-3"><span className={`text-xs font-medium px-2.5 py-0.5 rounded-full ${typeConfig[ex.type].color}`}>{typeConfig[ex.type].label}</span></td>
                  <td className="px-2 py-3 text-gray-700 max-w-[9rem]"><p className="truncate" title={ex.reason}>{ex.reason}</p></td>
                  <td className="px-2 py-3 text-gray-500 text-xs whitespace-nowrap">{period(ex)}</td>
                  <td className="px-2 py-3"><span className={`text-xs font-medium px-2.5 py-0.5 rounded-full ${statusConfig[ex.status].color}`}>{statusConfig[ex.status].label}</span></td>
                  <td className="px-2 py-3 text-gray-500 text-xs">{ex.createdBy || '—'}{ex.source === 'FAMILY' && <span className="ml-1 text-[10px] font-medium px-1.5 py-0.5 rounded bg-[#F5C400]/20 text-gray-800">Familia</span>}</td>
                  <td className="px-2 py-3 text-gray-500 text-xs">{ex.status === 'PENDING' ? '—' : ex.approvedBy || '—'}</td>
                  <td className="px-1 py-3 sticky right-0 bg-white group-hover:bg-gray-50 shadow-[-8px_0_8px_-8px_rgba(0,0,0,0.12)]"><Actions e={ex} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {data && data.total > 0 && (
          <div className="flex items-center justify-between gap-3 px-4 py-3 border-t border-gray-100 text-sm text-gray-500">
            <span>Pagina {data.page} de {data.pages}</span>
            <div className="flex gap-2">
              <button onClick={() => set({ page: data.page - 1 })} disabled={data.page <= 1 || loading} aria-label="Pagina anterior" className="p-2 border border-gray-200 rounded-lg disabled:opacity-40 hover:bg-gray-50"><ChevronLeft size={16} /></button>
              <button onClick={() => set({ page: data.page + 1 })} disabled={data.page >= data.pages || loading} aria-label="Pagina siguiente" className="p-2 border border-gray-200 rounded-lg disabled:opacity-40 hover:bg-gray-50"><ChevronRight size={16} /></button>
            </div>
          </div>
        )}
      </div>

      {/* Nueva / modificar excusa */}
      <Modal open={formOpen} onClose={() => setFormOpen(false)} title={editing ? 'Modificar excusa' : 'Nueva excusa'} size="md">
        <div className="space-y-4">
          <div>
            <label className="block text-xs font-medium text-gray-700 mb-1">Estudiante <span className="text-red-500">*</span></label>
            {picked ? (
              <div className="flex items-center justify-between bg-yellow-50 border border-yellow-200 rounded-lg px-3 py-2">
                <div>
                  <p className="text-sm font-medium text-gray-900">{picked.firstName} {picked.lastName}</p>
                  <p className="text-xs text-gray-500">{picked.studentCode} · {picked.gradeLabel}</p>
                </div>
                {!editing && <button onClick={() => setPicked(null)} className="text-xs text-gray-500 hover:text-red-500">Cambiar</button>}
              </div>
            ) : (
              <div className="space-y-2">
                <div className="relative">
                  <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
                  <input type="search" autoFocus value={sq} onChange={e => setSq(e.target.value)} placeholder="Nombre, apellido o codigo..." className="w-full pl-8 pr-3 py-2 border border-gray-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-[#F5C400]" />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <select aria-label="Grado" value={sGrade} onChange={e => { setSGrade(e.target.value); setSSection(''); }} className={selectCls}><option value="">Todos los grados</option>{gradeNames.map(g => <option key={g}>{g}</option>)}</select>
                  <select aria-label="Seccion" value={sSection} onChange={e => setSSection(e.target.value)} className={selectCls}><option value="">Todas las secciones</option>{sectionsFor(sGrade).map(s => <option key={s}>{s}</option>)}</select>
                </div>
                {searching && <p className="text-xs text-gray-400">Buscando...</p>}
                {!searching && results.length === 0 && (sq.trim().length >= 2 || sGrade || sSection) && <p className="text-xs text-gray-400">No se encontraron estudiantes.</p>}
                {results.length > 0 && (
                  <div className="bg-white border border-gray-200 rounded-lg shadow-sm overflow-hidden">
                    {results.map(s => (
                      <button key={s.id} type="button" onClick={() => setPicked({ id: s.id, firstName: s.firstName, lastName: s.lastName, studentCode: s.studentCode, gradeLabel: `${s.grade?.name} ${s.grade?.section}` })} className="w-full text-left px-3 py-2 hover:bg-gray-50 text-sm border-b border-gray-50 last:border-0">
                        <span className="font-medium">{s.firstName} {s.lastName}</span>
                        <span className="text-gray-400 ml-2">{s.studentCode} · {s.grade?.name} {s.grade?.section}</span>
                      </button>
                    ))}
                  </div>
                )}
                {!sq && !sGrade && !sSection && <p className="text-xs text-gray-400">Escribe al menos 2 letras o elige un grado.</p>}
              </div>
            )}
          </div>

          <div>
            <label className="block text-xs font-medium text-gray-700 mb-2">Tipo de excusa <span className="text-red-500">*</span></label>
            <div className="grid grid-cols-2 gap-2">
              {EXCUSE_TYPES.map(t => (
                <button key={t.value} type="button" onClick={() => setForm(p => ({ ...p, type: t.value }))} className={`px-3 py-2.5 rounded-lg text-sm font-medium border-2 transition ${form.type === t.value ? 'border-[#F5C400] bg-yellow-50' : 'border-gray-200 hover:border-gray-300'}`}>{t.label}</button>
              ))}
            </div>
          </div>

          <div>
            <p className="block text-xs font-medium text-gray-700 mb-2">Dias de ausencia <span className="text-red-500">*</span></p>
            <div className="grid grid-cols-2 gap-2 mb-2">
              {[{ r: false, l: 'Un dia' }, { r: true, l: 'Rango de fechas' }].map(o => (
                <button key={o.l} type="button" onClick={() => setForm(p => ({ ...p, range: o.r }))} className={`px-3 py-2 rounded-lg text-sm border-2 transition ${form.range === o.r ? 'border-[#F5C400] bg-yellow-50 font-medium' : 'border-gray-200 hover:border-gray-300'}`}>{o.l}</button>
              ))}
            </div>
            <div className={`grid gap-2 ${form.range ? 'grid-cols-2' : 'grid-cols-1'}`}>
              <label className="text-xs text-gray-500">{form.range ? 'Desde' : 'Fecha'}
                <input type="date" value={form.dateFrom} onChange={e => setForm(p => ({ ...p, dateFrom: e.target.value, dateTo: p.dateTo < e.target.value ? e.target.value : p.dateTo }))} className={selectCls} />
              </label>
              {form.range && (
                <label className="text-xs text-gray-500">Hasta
                  <input type="date" value={form.dateTo} min={form.dateFrom} onChange={e => setForm(p => ({ ...p, dateTo: e.target.value }))} className={selectCls} />
                </label>
              )}
            </div>
            <p className="text-xs text-gray-400 mt-1">Solo se aplican a dias de clase; fines de semana y feriados se ignoran.</p>
          </div>

          <div>
            <label className="block text-xs font-medium text-gray-700 mb-1">Motivo <span className="text-red-500">*</span></label>
            <input type="text" maxLength={200} value={form.reason} onChange={e => setForm(p => ({ ...p, reason: e.target.value }))} placeholder="Motivo de la excusa..." className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#F5C400]" />
          </div>
          <div>
            <label className="block text-xs font-medium text-gray-700 mb-1">Descripcion adicional</label>
            <textarea value={form.description} maxLength={2000} onChange={e => setForm(p => ({ ...p, description: e.target.value }))} rows={3} placeholder="Detalles adicionales..." className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#F5C400] resize-none" />
          </div>
          {formError && <p role="alert" className="text-sm text-red-600">{formError}</p>}
        </div>
        <div className="flex justify-end gap-3 mt-6">
          <button onClick={() => setFormOpen(false)} className="px-4 py-2 text-sm text-gray-600 hover:bg-gray-100 rounded-lg transition">Cancelar</button>
          <button onClick={save} disabled={saving} className="px-4 py-2 text-sm bg-black text-white rounded-lg hover:bg-gray-800 transition disabled:opacity-40">
            {saving ? 'Guardando...' : editing ? 'Guardar cambios' : 'Registrar excusa'}
          </button>
        </div>
      </Modal>

      {/* Detalle */}
      <Modal open={!!detail} onClose={() => setDetail(null)} title="Detalle de la excusa" size="md">
        {detail && (
          <div className="space-y-4 text-sm">
            <div className="flex items-center gap-3">
              <StudentAvatar id={detail.student.id} firstName={detail.student.firstName} lastName={detail.student.lastName} />
              <div className="min-w-0 flex-1">
                <StudentLink id={detail.student.id} firstName={detail.student.firstName} lastName={detail.student.lastName} className="font-semibold text-gray-900" />
                <p className="text-xs text-gray-500">{detail.student.studentCode} · {detail.student.grade?.name} · Seccion {detail.student.grade?.section}</p>
              </div>
              <span className={`text-xs font-medium px-2.5 py-0.5 rounded-full ${statusConfig[detail.status].color}`}>{statusConfig[detail.status].label}</span>
            </div>
            <dl className="grid grid-cols-2 gap-x-4 gap-y-2">
              <div><dt className="text-xs text-gray-400">Tipo</dt><dd>{typeConfig[detail.type].label}</dd></div>
              <div><dt className="text-xs text-gray-400">Fecha de ausencia</dt><dd>{period(detail)}</dd></div>
              <div className="col-span-2"><dt className="text-xs text-gray-400">Motivo</dt><dd className="break-words">{detail.reason}</dd></div>
              {detail.description && <div className="col-span-2"><dt className="text-xs text-gray-400">Descripcion</dt><dd className="break-words whitespace-pre-wrap">{detail.description}</dd></div>}
              <div><dt className="text-xs text-gray-400">Registrado por</dt><dd>{detail.createdBy || '—'}</dd></div>
              <div><dt className="text-xs text-gray-400">{detail.status === 'REJECTED' ? 'Rechazado por' : 'Aprobado por'}</dt><dd>{detail.status === 'PENDING' ? '—' : detail.approvedBy || '—'}</dd></div>
              {detail.reviewNote && <div className="col-span-2"><dt className="text-xs text-gray-400">Nota de Coordinacion</dt><dd className="break-words">{detail.reviewNote}</dd></div>}
            </dl>

            <div>
              <p className="text-xs font-medium text-gray-700 mb-2">Historial</p>
              {detailLoading ? <p className="text-xs text-gray-400">Cargando...</p> : (detail.audits?.length ? (
                <ol className="space-y-1.5 border-l-2 border-gray-100 pl-3">
                  {detail.audits.map(a => (
                    <li key={a.id} className="text-xs text-gray-600"><span className="font-medium">{AUDIT_LABEL[a.action] || a.action}</span>{a.userName ? ` por ${a.userName}` : ''} <span className="text-gray-400">· {fmtDateTime(a.createdAt)}</span></li>
                  ))}
                </ol>
              ) : <p className="text-xs text-gray-400">Sin movimientos registrados.</p>)}
            </div>

            {(detail.status === 'PENDING' || detail.status === 'NEEDS_INFO') && canReview && (
              <div className="border-t border-gray-100 pt-4 space-y-2">
                {detail.status === 'NEEDS_INFO' && <p className="text-xs text-orange-800 bg-orange-50 rounded-lg p-2">Se pidio informacion al encargado: {detail.reviewNote}. Puedes esperar su respuesta o decidir ya.</p>}
                <label className="block text-xs font-medium text-gray-700">Nota (obligatoria al rechazar o al pedir informacion)</label>
                <textarea value={note} maxLength={500} onChange={e => setNote(e.target.value)} rows={2} className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#F5C400] resize-none" />
                {actionError && <p role="alert" className="text-sm text-red-600">{actionError}</p>}
                <div className="flex justify-end gap-2">
                  {detail.status === 'PENDING' && <button onClick={() => review('request-info')} disabled={acting} className="px-3 py-2 text-sm border border-gray-200 rounded-lg hover:bg-gray-50 disabled:opacity-40">Pedir informacion</button>}
                  <button onClick={() => review('reject')} disabled={acting} className="flex items-center gap-1.5 px-3 py-2 text-sm border border-red-200 text-red-700 rounded-lg hover:bg-red-50 disabled:opacity-40"><Ban size={14} /> Rechazar</button>
                  <button onClick={() => review('approve')} disabled={acting} className="flex items-center gap-1.5 px-3 py-2 text-sm bg-[#F5C400] text-black font-medium rounded-lg hover:brightness-95 disabled:opacity-40"><Check size={14} /> Aprobar</button>
                </div>
              </div>
            )}
            {detail.status === 'PENDING' && !canReview && <p className="text-xs text-gray-400 border-t border-gray-100 pt-3">Solo Coordinacion puede aprobar o rechazar justificaciones.</p>}
            {(canEditRow(detail) || canDeleteRow(detail)) && (
              <div className="flex justify-end gap-2 border-t border-gray-100 pt-3">
                {canDeleteRow(detail) && <button onClick={() => remove(detail)} className="px-3 py-2 text-sm text-red-600 hover:bg-red-50 rounded-lg">Eliminar</button>}
                {canEditRow(detail) && <button onClick={() => openEdit(detail)} className="px-3 py-2 text-sm border border-gray-200 rounded-lg hover:bg-gray-50">Modificar</button>}
              </div>
            )}
          </div>
        )}
      </Modal>
    </div>
  );
}
