'use client';
import { useMemo, useState } from 'react';
import Link from 'next/link';
import { Download, Upload, AlertTriangle, CheckCircle2, ChevronDown, ScanLine, FileSpreadsheet } from 'lucide-react';
import api from '@/lib/axios';
import Modal from '@/components/ui/Modal';
import { downloadFile } from '@/lib/download';
import { useAuthStore } from '@/store/authStore';

type Status = 'new' | 'existing' | 'error' | 'duplicate';
interface Row {
  row: number; code: string; firstName: string; lastName: string; grade: string; section: string; year: string;
  colplexId: string; rfidUid: string; status: Status; errors: string[]; changes: string[]; gradeLabel?: string; hasCard?: boolean; newGrade?: boolean;
}
interface Analysis {
  rows: Row[];
  summary: { total: number; new: number; existing: number; unchanged: number; errors: number; duplicates: number; withoutCard: number };
  unknownGrades: string[];
}
interface Result { created: number; updated: number; skipped: number; cardsAssigned: number; gradesCreated?: number; failed: { row: number; code: string; error: string }[]; studentsWithoutCard: number }

const EDITABLE: (keyof Row)[] = ['code', 'firstName', 'lastName', 'grade', 'section', 'year', 'rfidUid'];
const COLS: { key: keyof Row; label: string; w: string }[] = [
  { key: 'code', label: 'Código', w: 'w-24' }, { key: 'firstName', label: 'Nombre', w: 'w-28' }, { key: 'lastName', label: 'Apellidos', w: 'w-32' },
  { key: 'grade', label: 'Grado', w: 'w-24' }, { key: 'section', label: 'Secc.', w: 'w-12' }, { key: 'year', label: 'Ciclo', w: 'w-14' },
  { key: 'rfidUid', label: 'UID RFID', w: 'w-24' },
];
const BADGE: Record<Status, string> = { new: 'bg-green-50 text-green-700', existing: 'bg-blue-50 text-blue-700', error: 'bg-red-50 text-red-700', duplicate: 'bg-amber-50 text-amber-700' };
const LABEL: Record<Status, string> = { new: 'Nuevo', existing: 'Ya existe', error: 'Error', duplicate: 'Repetido' };
const errMsg = (e: unknown, f: string) => (e as { response?: { data?: { error?: string } } })?.response?.data?.error || f;
const toBase64 = (file: File) => new Promise<string>((ok, fail) => {
  const r = new FileReader();
  r.onload = () => ok(String(r.result).split(',')[1] || '');
  r.onerror = () => fail(new Error('No se pudo leer el archivo'));
  r.readAsDataURL(file);
});
const groupKey = (r: Row) => `${r.grade.trim()}|${r.section.trim()}`;

// Importar estudiantes: subir el Excel -> ver cuantos se agregan y en que grados -> Agregar ->
// ir a registrar las tarjetas de cada seccion. La revision fila por fila es opcional.
export default function ImportStudentsModal({ open, onClose, onImported }: { open: boolean; onClose: () => void; onImported: () => void }) {
  const role = useAuthStore(s => s.user?.role) || '';
  const canCreateGrades = role === 'ADMIN' || role === 'DIRECTOR';
  const [analysis, setAnalysis] = useState<Analysis | null>(null);
  const [rows, setRows] = useState<Row[]>([]);
  const [excluded, setExcluded] = useState<Set<number>>(new Set());
  const [dirty, setDirty] = useState(false);
  const [updateExisting, setUpdateExisting] = useState(false);
  const [createGrades, setCreateGrades] = useState(false);
  const [showRows, setShowRows] = useState(false);
  const [showProblems, setShowProblems] = useState(false);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [result, setResult] = useState<Result | null>(null);
  const [imported, setImported] = useState<{ grade: string; section: string; count: number }[]>([]);
  const [fileName, setFileName] = useState('');

  const reset = () => { setAnalysis(null); setRows([]); setExcluded(new Set()); setDirty(false); setUpdateExisting(false); setCreateGrades(false); setShowRows(false); setShowProblems(false); setError(''); setResult(null); setImported([]); setFileName(''); };
  const close = () => { reset(); onClose(); };
  const apply = (a: Analysis) => { setAnalysis(a); setRows(a.rows); setDirty(false); };

  const analyze = async (body: Record<string, unknown>, label: string) => {
    setBusy(label); setError('');
    try { apply((await api.post<Analysis>('/students/import/analyze', body)).data); }
    catch (e) { setError(errMsg(e, 'No se pudo leer el archivo.')); }
    setBusy('');
  };
  const upload = async (file: File | undefined) => {
    if (!file) return;
    setResult(null); setFileName(file.name); setExcluded(new Set());
    if (file.size > 3 * 1024 * 1024) { setError('El archivo es muy grande (máx. 3 MB).'); return; }
    const fileBase64 = await toBase64(file).catch(() => '');
    if (!fileBase64) { setError('No se pudo leer el archivo.'); return; }
    await analyze({ fileBase64, createGrades }, 'Leyendo el Excel…');
  };
  const current = () => rows.filter(r => !excluded.has(r.row));
  const toggleCreate = async (v: boolean) => { setCreateGrades(v); await analyze({ rows: current(), createGrades: v }, 'Revisando…'); };

  const ok = (r: Row) => !excluded.has(r.row) && (r.status === 'new' || (r.status === 'existing' && updateExisting && r.changes.length > 0));
  const ready = rows.filter(ok);
  const problems = rows.filter(r => !excluded.has(r.row) && (r.status === 'error' || r.status === 'duplicate'));
  const groups = useMemo(() => {
    const m = new Map<string, { grade: string; section: string; count: number; newGrade: boolean }>();
    for (const r of ready) {
      const k = groupKey(r);
      const g = m.get(k) || { grade: r.grade.trim(), section: r.section.trim(), count: 0, newGrade: Boolean(r.newGrade) };
      g.count++; m.set(k, g);
    }
    return [...m.values()].sort((a, b) => a.grade.localeCompare(b.grade, 'es', { numeric: true }) || a.section.localeCompare(b.section));
  }, [ready]);
  const existingCount = rows.filter(r => !excluded.has(r.row) && r.status === 'existing').length;
  const newCount = rows.filter(r => !excluded.has(r.row) && r.status === 'new').length;

  const commit = async () => {
    setBusy('Agregando estudiantes…'); setError('');
    try {
      const send = rows.filter(ok);
      const { data } = await api.post<Result>('/students/import/commit', { rows: send, updateExisting, createGrades });
      setResult(data); setImported(groups.map(g => ({ grade: g.grade, section: g.section, count: g.count }))); onImported();
    } catch (e) { setError(errMsg(e, 'No se pudo importar.')); }
    setBusy('');
  };
  const edit = (row: number, key: keyof Row, value: string) => { setRows(prev => prev.map(r => (r.row === row ? { ...r, [key]: value } : r))); setDirty(true); };
  const toggle = (row: number) => setExcluded(prev => { const n = new Set(prev); if (n.has(row)) n.delete(row); else n.add(row); return n; });

  return (
    <Modal open={open} onClose={close} title="Importar estudiantes desde Excel" size={showRows ? 'xl' : 'lg'}>
      <div className="space-y-4 text-sm">
        {!analysis && !result && (
          <>
            <p className="text-gray-600">Sube el Excel con los estudiantes. Se agregan por grado y sección y después les das su tarjeta con <b>Registro rápido RFID</b>.</p>
            <label className="flex flex-col items-center justify-center gap-2 border-2 border-dashed border-gray-200 rounded-xl py-10 cursor-pointer hover:border-gray-400 hover:bg-gray-50 transition">
              <FileSpreadsheet size={30} className="text-gray-400" />
              <span className="font-medium text-gray-900">Subir Excel (.xlsx)</span>
              <span className="text-xs text-gray-500 text-center px-4">Sirve el Excel que exporta Colplex tal cual, o la plantilla de ATTENDVO</span>
              <input type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" className="hidden" onChange={e => { upload(e.target.files?.[0]); e.target.value = ''; }} />
            </label>
            <button onClick={() => downloadFile('/students/import/template', {}, 'ATTENDVO_Plantilla_Estudiantes.xlsx').catch(e => setError(e.message))}
              className="flex items-center gap-2 text-gray-600 hover:text-gray-900"><Download size={15} /> Descargar plantilla de ejemplo</button>
          </>
        )}

        {busy && <p className="text-gray-500">{busy}</p>}
        {error && <p role="alert" className="text-red-700 bg-red-50 border border-red-100 rounded-lg p-3">{error}</p>}

        {analysis && !result && (
          <>
            <div className="rounded-xl bg-gray-50 p-4">
              <p className="text-xs text-gray-400">{fileName}</p>
              <p className="text-lg font-medium text-gray-900">Se agregarán {newCount} estudiantes</p>
              {groups.length > 0 && (
                <div className="flex flex-wrap gap-2 mt-2">
                  {groups.map(g => (
                    <span key={`${g.grade}|${g.section}`} className="text-xs bg-white border border-gray-200 rounded-full px-3 py-1">
                      {g.grade} · Sección {g.section} <b className="ml-1">{g.count}</b>{g.newGrade && <span className="ml-1 text-amber-700">(grado nuevo)</span>}
                    </span>
                  ))}
                </div>
              )}
            </div>

            {analysis.unknownGrades.length > 0 && !createGrades && (
              <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900 space-y-2">
                <p>Estos grados no existen en ATTENDVO: <b>{analysis.unknownGrades.join(', ')}</b>.</p>
                {canCreateGrades
                  ? <label className="flex items-center gap-2 font-medium"><input type="checkbox" checked={createGrades} onChange={e => toggleCreate(e.target.checked)} /> Crearlos automáticamente al importar</label>
                  : <p>Pide a Administración que los cree, o corrige el nombre en el Excel.</p>}
              </div>
            )}
            {createGrades && <label className="flex items-center gap-2 text-xs text-gray-600"><input type="checkbox" checked onChange={() => toggleCreate(false)} /> Se crearán los grados que faltan</label>}

            {existingCount > 0 && (
              <label className="flex items-center gap-2 text-xs text-gray-600">
                <input type="checkbox" checked={updateExisting} onChange={e => setUpdateExisting(e.target.checked)} />
                {existingCount} ya existen (mismo código): actualizar sus datos sin duplicarlos
              </label>
            )}

            {problems.length > 0 && (
              <div className="rounded-xl border border-red-100 p-3 text-xs">
                <button onClick={() => setShowProblems(v => !v)} className="flex items-center gap-1.5 text-red-700 font-medium">
                  <AlertTriangle size={14} /> {problems.length} fila(s) no se agregarán <ChevronDown size={14} className={showProblems ? 'rotate-180' : ''} />
                </button>
                {showProblems && <ul className="mt-2 space-y-1 text-gray-700 max-h-40 overflow-auto">{problems.map(r => <li key={r.row}>Fila {r.row} ({r.code || 'sin código'}): {r.errors.join('; ')}</li>)}</ul>}
              </div>
            )}

            <button onClick={() => setShowRows(v => !v)} className="flex items-center gap-1 text-xs text-gray-500 hover:text-gray-800">
              <ChevronDown size={14} className={showRows ? 'rotate-180' : ''} /> {showRows ? 'Ocultar' : 'Revisar o corregir'} fila por fila
            </button>
            {showRows && (
              <>
                <div className="max-h-[40vh] overflow-auto border border-gray-200 rounded-lg">
                  <table className="w-full text-xs">
                    <thead className="bg-gray-50 sticky top-0">
                      <tr><th className="px-2 py-2 text-left">Incluir</th><th className="px-2 py-2 text-left">Fila</th>{COLS.map(c => <th key={c.key} className="px-1 py-2 text-left">{c.label}</th>)}<th className="px-2 py-2 text-left">Estado</th></tr>
                    </thead>
                    <tbody className="divide-y divide-gray-100">
                      {rows.map(r => (
                        <tr key={r.row} className={excluded.has(r.row) ? 'opacity-40' : ''}>
                          <td className="px-2 py-1"><input type="checkbox" aria-label={`Incluir fila ${r.row}`} checked={!excluded.has(r.row)} onChange={() => toggle(r.row)} /></td>
                          <td className="px-2 py-1 text-gray-400">{r.row}</td>
                          {COLS.map(c => (
                            <td key={c.key} className="px-1 py-1">
                              <input value={String(r[c.key] ?? '')} onChange={e => edit(r.row, c.key, e.target.value)} disabled={!EDITABLE.includes(c.key)}
                                className={`${c.w} border border-transparent hover:border-gray-200 focus:border-gray-300 rounded px-1 py-0.5 ${c.key === 'rfidUid' || c.key === 'code' ? 'font-mono' : ''}`} />
                            </td>
                          ))}
                          <td className="px-2 py-1 min-w-[160px]">
                            <span className={`inline-block rounded px-1.5 py-0.5 text-[11px] ${BADGE[r.status]}`}>{LABEL[r.status]}</span>
                            {r.status === 'existing' && <span className="ml-1 text-[11px] text-gray-500">{r.changes.length ? `cambia: ${r.changes.join(', ')}` : 'sin cambios'}</span>}
                            {r.errors.map((er, i) => <div key={i} className="text-[11px] text-red-700">{er}</div>)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {dirty && <button onClick={() => analyze({ rows: current(), createGrades }, 'Validando…')} className="px-3 py-1.5 border border-gray-900 rounded-lg text-xs">Volver a validar cambios</button>}
              </>
            )}

            <div className="flex flex-wrap justify-between items-center gap-3 pt-1">
              <button onClick={reset} className="text-gray-600 hover:underline">Subir otro archivo</button>
              <button onClick={commit} disabled={!!busy || dirty || ready.length === 0} className="flex items-center gap-2 px-5 py-2.5 bg-black text-white rounded-lg disabled:opacity-40">
                <Upload size={15} /> {dirty ? 'Valida los cambios primero' : `Agregar ${ready.length} estudiante(s)`}
              </button>
            </div>
          </>
        )}

        {result && (
          <div className="space-y-4">
            <div className="rounded-xl bg-green-50 p-4">
              <p className="flex items-center gap-2 text-green-800 font-medium"><CheckCircle2 size={18} /> {result.created} estudiantes agregados{result.updated ? `, ${result.updated} actualizados` : ''}{result.gradesCreated ? ` · ${result.gradesCreated} grado(s) creado(s)` : ''}</p>
              {result.cardsAssigned > 0 && <p className="text-xs text-green-800 mt-1">{result.cardsAssigned} ya traían su tarjeta en el Excel.</p>}
            </div>
            {imported.length > 0 && (
              <div className="space-y-2">
                <p className="font-medium text-gray-900">Ahora asigna las tarjetas por sección:</p>
                <ul className="divide-y divide-gray-100 border border-gray-200 rounded-xl">
                  {imported.map(g => (
                    <li key={`${g.grade}|${g.section}`} className="flex items-center justify-between gap-3 px-4 py-3">
                      <span>{g.grade} · Sección {g.section} <span className="text-xs text-gray-400">({g.count})</span></span>
                      <Link href={`/students/quick-link?grade=${encodeURIComponent(g.grade)}&section=${encodeURIComponent(g.section)}`} onClick={close}
                        className="flex items-center gap-1.5 text-xs bg-[#F5C400] text-black font-medium rounded-lg px-3 py-1.5"><ScanLine size={13} /> Registrar tarjetas</Link>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {result.failed.length > 0 && (
              <div className="border border-red-100 bg-red-50 rounded-lg p-3 text-xs text-red-800 max-h-32 overflow-auto">
                <p className="font-medium mb-1">No agregados ({result.failed.length}):</p>
                {result.failed.map(f => <div key={`${f.row}-${f.code}`}>Fila {f.row} ({f.code || 'sin código'}): {f.error}</div>)}
              </div>
            )}
            <div className="flex justify-end gap-3">
              <button onClick={reset} className="px-4 py-2 border border-gray-200 rounded-lg">Importar otro archivo</button>
              <button onClick={close} className="px-4 py-2 bg-black text-white rounded-lg">Listo</button>
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
}
