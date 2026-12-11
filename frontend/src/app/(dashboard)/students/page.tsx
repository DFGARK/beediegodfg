'use client';
import { useEffect, useMemo, useState, useCallback } from 'react';
import { Search, Plus, Edit2, Wifi, CreditCard, X, ChevronLeft, ChevronRight, Upload, Download, ScanLine } from 'lucide-react';
import Link from 'next/link';
import api from '@/lib/axios';
import { Student, Grade } from '@/types';
import Modal from '@/components/ui/Modal';
import { useGrades } from '@/lib/useGrades';
import { useAuthStore } from '@/store/authStore';
import LinkCardModal from './LinkCardModal';
import ImportStudentsModal from './ImportStudentsModal';
import { downloadFile } from '@/lib/download';

interface StudentFormData {
  studentCode: string;
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  rfidUid: string;
  birthDate: string;
  address: string;
  gradeId: string;
  isActive: boolean;
  colplexId: string;
}

interface UnknownUid {
  uid: string;
  count: number;
  lastSeen: string;
  readerId: string;
  readerName: string;
}

const emptyForm: StudentFormData = {
  studentCode: '', firstName: '', lastName: '', email: '', phone: '',
  rfidUid: '', birthDate: '', address: '', gradeId: '', isActive: true, colplexId: '',
};

export default function StudentsPage() {
  const [allStudents, setAllStudents] = useState<Student[]>([]);
  const [grades, setGrades] = useState<Grade[]>([]);
  const { gradeNames, sectionsFor } = useGrades();
  const role = useAuthStore(st => st.user?.role) || '';
  const [search, setSearch] = useState('');
  const [gradeName, setGradeName] = useState('');
  const [sectionFilter, setSectionFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState<'active' | 'inactive' | 'all'>('active');
  const [cardFilter, setCardFilter] = useState<'' | 'none' | 'assigned'>('');
  const [importOpen, setImportOpen] = useState(false);
  const [cardAction, setCardAction] = useState<'release' | 'block'>('release');
  const [page, setPage] = useState(1);
  const [removing, setRemoving] = useState<Student | null>(null);
  const [removeMode, setRemoveMode] = useState<'deactivate' | 'permanent'>('deactivate');
  const [preview, setPreview] = useState<{ counts: { attendances: number; excuses: number; bulkRecords: number; activityRecords: number }; rfidUid: string | null } | null>(null);
  const [confirmCode, setConfirmCode] = useState('');
  const [ackRecords, setAckRecords] = useState(false);
  const [removeError, setRemoveError] = useState('');
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<Student | null>(null);
  const [linking, setLinking] = useState(false);
  const [form, setForm] = useState<StudentFormData>(emptyForm);
  const [saving, setSaving] = useState(false);
  const [lockedRfid, setLockedRfid] = useState(false);
  const [unknownUids, setUnknownUids] = useState<UnknownUid[]>([]);

  // Se trae el listado completo del colegio una sola vez (sin filtro de estado) y se filtra en pantalla:
  // asi los conteos (total, activos, resultados) son siempre consistentes con lo que hay en la base.
  const fetchStudents = async () => {
    setLoading(true);
    try {
      const { data } = await api.get('/students');
      setAllStudents(data);
    } catch (e) { console.error(e); }
    setLoading(false);
  };

  const fetchUnknownUids = useCallback(async () => {
    try {
      const { data } = await api.get('/readers/unknown-uids');
      setUnknownUids(data);
    } catch (e) { /* silent */ }
  }, []);

  useEffect(() => {
    api.get('/grades').then(r => setGrades(r.data));
  }, []);

  useEffect(() => { fetchStudents(); }, []);

  const filtered = useMemo(() => {
    const terms = search.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return allStudents.filter(st => {
      if (statusFilter === 'active' && !st.isActive) return false;
      if (statusFilter === 'inactive' && st.isActive) return false;
      if (gradeName && st.grade.name !== gradeName) return false;
      if (sectionFilter && st.grade.section !== sectionFilter) return false;
      if (cardFilter === 'none' && st.rfidUid) return false;
      if (cardFilter === 'assigned' && !st.rfidUid) return false;
      if (!terms.length) return true;
      const hay = `${st.firstName} ${st.lastName} ${st.studentCode}`.toLowerCase();
      return terms.every(t => hay.includes(t));
    });
  }, [allStudents, search, gradeName, sectionFilter, statusFilter, cardFilter]);
  const withoutCard = useMemo(() => allStudents.filter(st => st.isActive && !st.rfidUid).length, [allStudents]);
  const totalActive = useMemo(() => allStudents.filter(st => st.isActive).length, [allStudents]);
  const PAGE_SIZE = 50;
  const pages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const students = filtered.slice((Math.min(page, pages) - 1) * PAGE_SIZE, Math.min(page, pages) * PAGE_SIZE);
  useEffect(() => { setPage(1); }, [search, gradeName, sectionFilter, statusFilter, cardFilter]);

  const canPurge = role === 'ADMIN' || role === 'DIRECTOR';
  const canWrite = ['ADMIN', 'DIRECTOR', 'SECRETARY', 'COORDINATOR'].includes(role);
  const exportList = async () => {
    const params: Record<string, string> = {};
    if (gradeName) params.grade = gradeName;
    if (sectionFilter) params.section = sectionFilter;
    if (statusFilter !== 'all') params.isActive = statusFilter === 'active' ? 'true' : 'false';
    if (cardFilter) params.card = cardFilter;
    try { await downloadFile('/students/export', params, 'ATTENDVO_Estudiantes.xlsx'); }
    catch (e) { alert(e instanceof Error ? e.message : 'No se pudo exportar.'); }
  };
  const openRemove = async (st: Student) => {
    setRemoving(st); setRemoveMode('deactivate'); setCardAction('release'); setConfirmCode(''); setAckRecords(false); setRemoveError(''); setPreview(null);
    try { setPreview((await api.get(`/students/${st.id}/delete-preview`)).data); } catch { /* solo ADMIN/DIRECTOR ven la vista previa */ }
  };
  const doRemove = async () => {
    if (!removing) return;
    setBusy(true); setRemoveError('');
    try {
      if (removeMode === 'deactivate') await api.delete(`/students/${removing.id}`, { params: cardAction === 'block' ? { cardAction: 'block' } : {} });
      else await api.delete(`/students/${removing.id}/permanent`, { data: { confirmCode, acknowledgeRecords: ackRecords } });
      setRemoving(null); setModalOpen(false); fetchStudents();
    } catch (e: unknown) {
      const err = e as { response?: { data?: { error?: string } } };
      setRemoveError(err.response?.data?.error || 'No se pudo completar la operacion.');
    }
    setBusy(false);
  };
  const releaseCard = async (st: Student) => {
    if (!confirm(`¿Liberar la tarjeta ${st.rfidUid} de ${st.firstName} ${st.lastName}? Podrá asignarse a otro estudiante.`)) return;
    try { await api.patch(`/students/${st.id}/rfid`, { rfidUid: null }); fetchStudents(); } catch { alert('No se pudo liberar la tarjeta.'); }
  };

  useEffect(() => {
    fetchUnknownUids();
    const interval = setInterval(fetchUnknownUids, 10000);
    return () => clearInterval(interval);
  }, [fetchUnknownUids]);

  const openCreate = (prefillUid?: string) => {
    setEditing(null);
    setForm({ ...emptyForm, rfidUid: prefillUid || '' });
    setLockedRfid(!!prefillUid);
    setModalOpen(true);
  };

  const openEdit = (s: Student) => {
    setEditing(s);
    setLockedRfid(false);
    setForm({
      studentCode: s.studentCode, firstName: s.firstName, lastName: s.lastName,
      email: s.email || '', phone: s.phone || '', rfidUid: s.rfidUid || '',
      birthDate: s.birthDate ? s.birthDate.split('T')[0] : '',
      address: s.address || '', gradeId: s.gradeId, isActive: s.isActive, colplexId: s.colplexId || '',
    });
    setModalOpen(true);
  };

  const handleClose = () => {
    setModalOpen(false);
    setLockedRfid(false);
  };

  const deleteUnknownUid = async (uid: string) => {
    if (!confirm(`¿Eliminar la tarjeta ${uid} de la lista?`)) return;
    try {
      await api.delete(`/readers/unknown-uids/${uid}`);
      setUnknownUids(prev => prev.filter(u => u.uid !== uid));
    } catch (e) {
      console.error(e);
      alert('Error al eliminar');
    }
  };

  const handleSave = async (thenLink = false) => {
    setSaving(true);
    try {
      let saved: Student;
      if (editing) {
        saved = (await api.put(`/students/${editing.id}`, form)).data;
      } else {
        saved = (await api.post('/students', form)).data;
      }
      if (thenLink && saved?.isActive) {
        // Guardar y vincular: el estudiante queda guardado y se abre de inmediato la vinculacion RFID.
        setEditing(saved);
        setModalOpen(false);
        setLinking(true);
        fetchStudents();
        setSaving(false);
        return;
      }
      handleClose();
      fetchStudents();
      fetchUnknownUids();
    } catch (e: unknown) {
      const err = e as { response?: { data?: { error?: string } } };
      alert(err.response?.data?.error || 'Error al guardar');
    }
    setSaving(false);
  };

  const field = (key: keyof StudentFormData) => ({
    value: form[key] as string,
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
      setForm(prev => ({ ...prev, [key]: e.target.value })),
  });

  return (
    <div className="p-4 sm:p-6 space-y-5">
      <div className="flex items-start sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-medium text-gray-900">Estudiantes</h1>
          <p className="text-sm text-gray-400">{allStudents.length} registrados · {totalActive} activos · {withoutCard > 0
            ? <button onClick={() => { setCardFilter('none'); setStatusFilter('active'); }} className="underline decoration-dotted hover:text-gray-600">{withoutCard} sin tarjeta</button>
            : '0 sin tarjeta'} · {filtered.length} en esta vista</p>
        </div>
        <div className="flex flex-wrap justify-end gap-2 shrink-0">
          {canWrite && (
            <Link href="/students/quick-link" className="flex items-center gap-2 border border-gray-200 bg-white rounded-lg px-3 py-2 text-sm hover:bg-gray-50 transition">
              <ScanLine size={15} /> <span className="hidden sm:inline">Registro rápido RFID</span><span className="sm:hidden">RFID</span>
            </Link>
          )}
          {canWrite && (
            <button onClick={() => setImportOpen(true)} className="flex items-center gap-2 border border-gray-200 bg-white rounded-lg px-3 py-2 text-sm hover:bg-gray-50 transition">
              <Upload size={15} /> <span className="hidden sm:inline">Importar</span>
            </button>
          )}
          {canWrite && (
            <button onClick={exportList} title="Exportar a Excel lo que se ve con los filtros actuales" className="flex items-center gap-2 border border-gray-200 bg-white rounded-lg px-3 py-2 text-sm hover:bg-gray-50 transition">
              <Download size={15} /> <span className="hidden sm:inline">Exportar</span>
            </button>
          )}
          <button onClick={() => openCreate()} className="flex items-center gap-2 bg-black text-white rounded-lg px-3 sm:px-4 py-2 text-sm font-medium hover:bg-gray-800 transition">
            <Plus size={15} /> <span className="sm:hidden">Nuevo</span><span className="hidden sm:inline">Nuevo estudiante</span>
          </button>
        </div>
      </div>

      {unknownUids.length > 0 && (
        <div className="border border-gray-200 rounded-lg p-4 bg-white">
          <div className="flex items-center gap-2 mb-3">
            <CreditCard size={13} className="text-gray-400" />
            <p className="text-xs font-medium text-gray-500">Tarjetas detectadas sin registrar ({unknownUids.length})</p>
          </div>
          <div className="flex flex-wrap gap-2">
            {unknownUids.map(u => (
              <div key={u.uid} className="flex flex-wrap items-center gap-2 border border-gray-200 rounded-lg px-3 py-2 text-xs bg-gray-50 max-w-full">
                <span className="font-mono text-gray-700">{u.uid}</span>
                <span className="text-gray-300">·</span>
                <span className="text-gray-400">{u.count}x</span>
                <span className="text-gray-300">·</span>
                <span className="text-gray-400">{u.readerName}</span>
                <button
                  onClick={() => openCreate(u.uid)}
                  className="ml-1 text-xs bg-black text-white rounded px-2 py-0.5 hover:bg-gray-800 transition"
                >
                  Registrar
                </button>
                <button
                  onClick={() => deleteUnknownUid(u.uid)}
                  className="ml-0.5 text-gray-300 hover:text-red-500 transition-colors"
                  title="Eliminar de la lista"
                >
                  <X size={13} />
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="flex flex-col sm:flex-row gap-3">
        <div className="flex-1 relative">
          <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
          <input
            type="text"
            placeholder="Buscar por nombre o codigo..."
            value={search}
            onChange={e => setSearch(e.target.value)}
            className="w-full pl-9 pr-3 py-2 border border-gray-200 rounded-lg text-sm focus:outline-none focus:ring-1 focus:ring-gray-300"
          />
        </div>
        <select
          aria-label="Grado"
          value={gradeName}
          onChange={e => { setGradeName(e.target.value); setSectionFilter(''); }}
          className="border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-1 focus:ring-gray-300 bg-white"
        >
          <option value="">Todos los grados</option>
          {gradeNames.map(g => <option key={g} value={g}>{g}</option>)}
        </select>
        <select
          aria-label="Sección"
          value={sectionFilter}
          onChange={e => setSectionFilter(e.target.value)}
          className="border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-1 focus:ring-gray-300 bg-white"
        >
          <option value="">Todas las secciones</option>
          {sectionsFor(gradeName).map(sec => <option key={sec} value={sec}>{sec}</option>)}
        </select>
        <select
          aria-label="Estado"
          value={statusFilter}
          onChange={e => setStatusFilter(e.target.value as 'active' | 'inactive' | 'all')}
          className="border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-1 focus:ring-gray-300 bg-white"
        >
          <option value="active">Activos</option>
          <option value="inactive">Inactivos</option>
          <option value="all">Todos</option>
        </select>
        <select
          aria-label="Tarjeta"
          value={cardFilter}
          onChange={e => setCardFilter(e.target.value as '' | 'none' | 'assigned')}
          className="border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-1 focus:ring-gray-300 bg-white"
        >
          <option value="">Con y sin tarjeta</option>
          <option value="none">Sin tarjeta</option>
          <option value="assigned">Con tarjeta</option>
        </select>
      </div>

      <div className="bg-white rounded-lg border border-gray-200 overflow-hidden">
        {/* Celular: lista en tarjetas */}
        <ul className="md:hidden divide-y divide-gray-100">
          {loading ? (
            <li className="text-center py-10 text-gray-400 text-sm">Cargando...</li>
          ) : students.length === 0 ? (
            <li className="text-center py-10 text-gray-400 text-sm">Sin estudiantes</li>
          ) : students.map(s => (
            <li key={s.id} className="flex items-center gap-3 px-4 py-3">
              <Link href={`/students/ficha?id=${s.id}`} className="flex items-center gap-3 min-w-0 flex-1">
                <div className="w-9 h-9 rounded-full bg-gray-100 flex items-center justify-center text-xs font-medium text-gray-600 shrink-0">
                  {s.firstName[0]}{s.lastName[0]}
                </div>
                <div className="min-w-0">
                  <p className="font-medium text-sm text-gray-900 truncate">{s.firstName} {s.lastName}{!s.isActive && <span className="ml-2 text-[10px] bg-gray-100 text-gray-500 rounded px-1.5 py-0.5 align-middle">Inactivo</span>}</p>
                  <p className="text-xs text-gray-400 truncate">
                    <span className="font-mono">{s.studentCode}</span> · {s.grade.name} {s.grade.section}
                  </p>
                  <p className="text-[11px] text-gray-400 truncate flex items-center gap-1">
                    {s.rfidUid
                      ? <><Wifi size={10} className="shrink-0" />{s.rfidUid}</>
                      : 'Sin RFID'}
                    {!s.isActive && s.rfidUid && <button onClick={() => releaseCard(s)} className="ml-2 underline text-amber-700">Liberar</button>}
                  </p>
                </div>
              </Link>
              <button
                onClick={() => openEdit(s)}
                aria-label="Editar estudiante"
                className="p-2 -mr-2 text-gray-400 hover:text-gray-700 transition-colors shrink-0"
              >
                <Edit2 size={16} />
              </button>
            </li>
          ))}
        </ul>

        {/* Tablet/computadora: tabla */}
        <div className="hidden md:block overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="bg-gray-50 border-b border-gray-100">
                <th className="px-4 py-3 text-left text-xs font-medium text-gray-400">Estudiante</th>
                <th className="px-4 py-3 text-left text-xs font-medium text-gray-400">Codigo</th>
                <th className="px-4 py-3 text-left text-xs font-medium text-gray-400">Grado</th>
                <th className="px-4 py-3 text-left text-xs font-medium text-gray-400">RFID</th>
                <th className="px-4 py-3 text-left text-xs font-medium text-gray-400">Contacto</th>
                <th className="px-4 py-3 text-left text-xs font-medium text-gray-400">Acciones</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-50">
              {loading ? (
                <tr><td colSpan={6} className="text-center py-10 text-gray-400">Cargando...</td></tr>
              ) : students.length === 0 ? (
                <tr><td colSpan={6} className="text-center py-10 text-gray-400">Sin estudiantes</td></tr>
              ) : students.map(s => (
                <tr key={s.id} className="hover:bg-gray-50 transition-colors">
                  <td className="px-4 py-3">
                    <div className="flex items-center gap-3">
                      <div className="w-8 h-8 rounded-full bg-gray-100 flex items-center justify-center text-xs font-medium text-gray-600 shrink-0">
                        {s.firstName[0]}{s.lastName[0]}
                      </div>
                      <Link href={`/students/ficha?id=${s.id}`} className="font-medium text-gray-900 hover:text-black hover:underline">
                        {s.firstName} {s.lastName}
                      </Link>
                      {!s.isActive && <span className="text-[10px] bg-gray-100 text-gray-500 rounded px-1.5 py-0.5">Inactivo</span>}
                    </div>
                  </td>
                  <td className="px-4 py-3 font-mono text-xs text-gray-500">{s.studentCode}</td>
                  <td className="px-4 py-3 text-gray-600">{s.grade.name} {s.grade.section}</td>
                  <td className="px-4 py-3">
                    {s.rfidUid
                      ? <span className="flex items-center gap-2 text-xs text-gray-600"><Wifi size={11} className="text-gray-400" />{s.rfidUid}{!s.isActive && <button onClick={() => releaseCard(s)} className="underline text-amber-700">Liberar tarjeta</button>}</span>
                      : <span className="text-xs text-gray-400">Sin RFID</span>}
                  </td>
                  <td className="px-4 py-3 text-xs text-gray-500">{s.email || s.phone || '—'}</td>
                  <td className="px-4 py-3">
                    <button onClick={() => openEdit(s)} className="text-gray-300 hover:text-gray-700 transition-colors">
                      <Edit2 size={14} />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {filtered.length > PAGE_SIZE && (
        <div className="flex items-center justify-between text-sm text-gray-500">
          <span>{(Math.min(page, pages) - 1) * PAGE_SIZE + 1}–{Math.min(Math.min(page, pages) * PAGE_SIZE, filtered.length)} de {filtered.length}</span>
          <div className="flex gap-1">
            <button onClick={() => setPage(p => Math.max(1, p - 1))} disabled={page <= 1} aria-label="Página anterior" className="p-2 border border-gray-200 rounded-lg disabled:opacity-40"><ChevronLeft size={16} /></button>
            <button onClick={() => setPage(p => Math.min(pages, p + 1))} disabled={page >= pages} aria-label="Página siguiente" className="p-2 border border-gray-200 rounded-lg disabled:opacity-40"><ChevronRight size={16} /></button>
          </div>
        </div>
      )}

      <Modal open={modalOpen} onClose={handleClose} title={editing ? 'Editar estudiante' : 'Nuevo estudiante'} size="lg">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          {[
            { label: 'Codigo de estudiante', key: 'studentCode', required: true },
            { label: 'Nombre', key: 'firstName', required: true },
            { label: 'Apellido', key: 'lastName', required: true },
            { label: 'Correo electronico', key: 'email', type: 'email' },
            { label: 'Telefono', key: 'phone' },
            { label: 'UID RFID', key: 'rfidUid', readOnly: lockedRfid },
            { label: 'Fecha de nacimiento', key: 'birthDate', type: 'date' },
            { label: 'Direccion', key: 'address' },
            { label: 'ID Colplex (opcional)', key: 'colplexId' },
          ].map(({ label, key, required, type, readOnly }) => (
            <div key={key} className={key === 'address' ? 'sm:col-span-2' : ''}>
              <label className="block text-xs font-medium text-gray-700 mb-1">
                {label}{required && <span className="text-red-500 ml-0.5">*</span>}
                {readOnly && <span className="ml-1 text-[10px] text-gray-400 font-normal">(tarjeta fisica)</span>}
              </label>
              <input
                type={type || 'text'}
                required={required}
                readOnly={readOnly}
                {...field(key as keyof StudentFormData)}
                className={`w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-1 focus:ring-gray-300 ${readOnly ? 'bg-gray-50 text-gray-500 cursor-default font-mono' : ''}`}
              />
            </div>
          ))}
          <div className="sm:col-span-2">
            <label className="block text-xs font-medium text-gray-700 mb-1">Grado <span className="text-red-500">*</span></label>
            <select
              value={form.gradeId}
              onChange={e => setForm(prev => ({ ...prev, gradeId: e.target.value }))}
              required
              className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-1 focus:ring-gray-300 bg-white"
            >
              <option value="">Seleccionar grado...</option>
              {grades.map(g => <option key={g.id} value={g.id}>{g.name} {g.section} · Ciclo {g.year}</option>)}
            </select>
          </div>
        </div>

        <div className="flex flex-wrap justify-end gap-3 mt-6">
          {editing && editing.isActive && (
            <button onClick={() => setLinking(true)} className="px-4 py-2 text-sm border border-gray-200 rounded-lg hover:bg-gray-50 transition">
              Vincular tarjeta
            </button>
          )}
          {editing && (
            <button onClick={() => openRemove(editing)} className="mr-auto px-4 py-2 text-sm text-red-600 hover:bg-red-50 rounded-lg transition">
              Dar de baja / eliminar
            </button>
          )}
          <button onClick={handleClose} className="px-4 py-2 text-sm text-gray-600 hover:bg-gray-100 rounded-lg transition">
            Cancelar
          </button>
          {!editing && !lockedRfid && (
            <button
              onClick={() => handleSave(true)}
              disabled={saving}
              className="px-4 py-2 text-sm border border-gray-900 text-gray-900 rounded-lg hover:bg-gray-50 transition disabled:opacity-50"
            >
              Guardar y vincular tarjeta
            </button>
          )}
          <button
            onClick={() => handleSave()}
            disabled={saving}
            className="px-4 py-2 text-sm bg-black text-white rounded-lg hover:bg-gray-800 transition disabled:opacity-50"
          >
            {saving ? 'Guardando...' : editing ? 'Guardar cambios' : 'Guardar estudiante'}
          </button>
        </div>
      </Modal>

      <Modal open={!!removing} onClose={() => setRemoving(null)} title="Dar de baja o eliminar estudiante" size="md">
        {removing && (
          <div className="space-y-4 text-sm">
            <div className="rounded-lg bg-gray-50 p-3">
              <p className="font-medium text-gray-900">{removing.firstName} {removing.lastName}</p>
              <p className="text-xs text-gray-500">{removing.studentCode} · {removing.grade.name} {removing.grade.section} · {removing.rfidUid ? `Tarjeta ${removing.rfidUid}` : 'Sin tarjeta'}</p>
            </div>
            <label className="flex items-start gap-2"><input className="mt-1" type="radio" checked={removeMode === 'deactivate'} onChange={() => setRemoveMode('deactivate')} />
              <span><strong>Desactivar</strong> (recomendado): deja de aparecer en las listas actuales y se conserva el historial y los reportes anteriores.</span></label>
            {removeMode === 'deactivate' && removing.rfidUid && (
              <div className="ml-6 rounded-lg border border-gray-200 p-3 space-y-2 text-xs">
                <p className="text-gray-500">¿Qué pasa con la tarjeta {removing.rfidUid}?</p>
                <label className="flex items-start gap-2"><input className="mt-0.5" type="radio" checked={cardAction === 'release'} onChange={() => setCardAction('release')} />
                  <span><strong>Liberarla</strong>: queda disponible para entregarla a otro estudiante.</span></label>
                <label className="flex items-start gap-2"><input className="mt-0.5" type="radio" checked={cardAction === 'block'} onChange={() => setCardAction('block')} />
                  <span><strong>Bloquearla</strong>: sigue a su nombre, el lector la rechaza y no se puede reutilizar (por ejemplo, si no la devolvió).</span></label>
              </div>
            )}
            {canPurge ? (
              <label className="flex items-start gap-2"><input className="mt-1" type="radio" checked={removeMode === 'permanent'} onChange={() => setRemoveMode('permanent')} />
                <span><strong>Eliminar permanentemente</strong> (pruebas o registros creados por error): borra el perfil y sus registros. No se puede deshacer.</span></label>
            ) : <p className="text-xs text-gray-400">La eliminación permanente solo la hacen Administración o Dirección.</p>}
            {removeMode === 'permanent' && (
              <div className="rounded-lg border border-red-200 bg-red-50 p-3 space-y-2">
                {preview ? (
                  <p className="text-red-800">Se borrarán: {preview.counts.attendances} asistencias, {preview.counts.excuses} excusas, {preview.counts.bulkRecords + preview.counts.activityRecords} registros masivos/de actividades. {preview.rfidUid ? `La tarjeta ${preview.rfidUid} quedará libre.` : ''} Los respaldos ya hechos pueden conservar estos datos.</p>
                ) : <p className="text-red-800">Cargando detalle…</p>}
                {preview && (preview.counts.attendances > 0 || preview.counts.excuses > 0) && (
                  <label className="flex items-start gap-2"><input className="mt-0.5" type="checkbox" checked={ackRecords} onChange={e => setAckRecords(e.target.checked)} /><span>Entiendo que se borrará su historial de asistencia.</span></label>
                )}
                <div><label className="block text-xs font-medium text-red-900 mb-1" htmlFor="del-code">Escribe el código del estudiante ({removing.studentCode}) para confirmar</label>
                  <input id="del-code" value={confirmCode} onChange={e => setConfirmCode(e.target.value)} className="w-full border border-red-200 rounded-lg px-3 py-2 bg-white" /></div>
              </div>
            )}
            {removeError && <p role="alert" className="text-red-700">{removeError}</p>}
            <div className="flex justify-end gap-2">
              <button onClick={() => setRemoving(null)} className="px-4 py-2 border border-gray-200 rounded-lg hover:bg-gray-50">Cancelar</button>
              <button onClick={doRemove} disabled={busy || (removeMode === 'permanent' && (confirmCode.trim() !== removing.studentCode || !!(preview && (preview.counts.attendances > 0 || preview.counts.excuses > 0) && !ackRecords)))}
                className="px-4 py-2 bg-red-600 text-white rounded-lg hover:bg-red-700 disabled:opacity-40">{busy ? 'Procesando…' : removeMode === 'permanent' ? 'Eliminar permanentemente' : 'Desactivar'}</button>
            </div>
          </div>
        )}
      </Modal>
      <ImportStudentsModal open={importOpen} onClose={() => setImportOpen(false)} onImported={fetchStudents} />
      {editing && (
        <LinkCardModal
          open={linking}
          onClose={() => setLinking(false)}
          onLinked={() => { fetchStudents(); setEditing(prev => prev); }}
          student={editing}
        />
      )}
    </div>
  );
}
