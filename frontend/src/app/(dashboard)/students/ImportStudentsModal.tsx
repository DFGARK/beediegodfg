'use client';
import { useMemo, useState } from 'react';
import { Download, Upload, AlertTriangle, CheckCircle2 } from 'lucide-react';
import api from '@/lib/axios';
import Modal from '@/components/ui/Modal';
import { downloadFile } from '@/lib/download';

type Status = 'new' | 'existing' | 'error' | 'duplicate';
interface Row {
  row: number; code: string; firstName: string; lastName: string; grade: string; section: string; year: string;
  colplexId: string; rfidUid: string; status: Status; errors: string[]; changes: string[]; gradeLabel?: string; hasCard?: boolean;
}
interface Analysis {
  rows: Row[];
  summary: { total: number; new: number; existing: number; unchanged: number; errors: number; duplicates: number; withoutCard: number };
  unknownGrades: string[];
}
interface Result { created: number; updated: number; skipped: number; cardsAssigned: number; failed: { row: number; code: string; error: string }[]; studentsWithoutCard: number }

const EDITABLE: (keyof Row)[] = ['code', 'firstName', 'lastName', 'grade', 'section', 'year', 'rfidUid'];
const COLS: { key: keyof Row; label: string; w: string }[] = [
  { key: 'code', label: 'Código', w: 'w-24' }, { key: 'firstName', label: 'Nombre', w: 'w-28' }, { key: 'lastName', label: 'Apellidos', w: 'w-32' },
  { key: 'grade', label: 'Grado', w: 'w-24' }, { key: 'section', label: 'Secc.', w: 'w-12' }, { key: 'year', label: 'Ciclo', w: 'w-14' },
  { key: 'rfidUid', label: 'UID RFID', w: 'w-24' },
];
const BADGE: Record<Status, string> = {
  new: 'bg-green-50 text-green-700', existing: 'bg-blue-50 text-blue-700', error: 'bg-red-50 text-red-700', duplicate: 'bg-amber-50 text-amber-700',
};
const LABEL: Record<Status, string> = { new: 'Nuevo', existing: 'Existente', error: 'Error', duplicate: 'Duplicado' };
const errMsg = (e: unknown, f: string) => (e as { response?: { data?: { error?: string } } })?.response?.data?.error || f;

const toBase64 = (file: File) => new Promise<string>((ok, fail) => {
  const r = new FileReader();
  r.onload = () => ok(String(r.result).split(',')[1] || '');
  r.onerror = () => fail(new Error('No se pudo leer el archivo'));
  r.readAsDataURL(file);
});

// Importacion masiva: plantilla -> subir -> vista previa (corregir / excluir) -> confirmar -> resultados.
export default function ImportStudentsModal({ open, onClose, onImported }: { open: boolean; onClose: () => void; onImported: () => void }) {
  const [analysis, setAnalysis] = useState<Analysis | null>(null);
  const [rows, setRows] = useState<Row[]>([]);
  const [excluded, setExcluded] = useState<Set<number>>(new Set());
  const [dirty, setDirty] = useState(false);
  const [updateExisting, setUpdateExisting] = useState(false);
  const [filter, setFilter] = useState<'all' | Status>('all');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [result, setResult] = useState<Result | null>(null);
  const [fileName, setFileName] = useState('');

  const reset = () => { setAnalysis(null); setRows([]); setExcluded(new Set()); setDirty(false); setUpdateExisting(false); setFilter('all'); setError(''); setResult(null); setFileName(''); };
  const close = () => { reset(); onClose(); };

  const apply = (a: Analysis) => { setAnalysis(a); setRows(a.rows); setDirty(false); };

  const upload = async (file: File | undefined) => {
    if (!file) return;
    setError(''); setResult(null); setBusy('Leyendo archivo…'); setFileName(file.name);
    try {
      if (file.size > 3 * 1024 * 1024) throw new Error('El archivo es muy grande (máx. 3 MB).');
      const fileBase64 = await toBase64(file);
      const { data } = await api.post<Analysis>('/students/import/analyze', { fileBase64 });
      apply(data); setExcluded(new Set());
    } catch (e) { setError(e instanceof Error && !('response' in (e as object)) ? e.message : errMsg(e, 'No se pudo leer el archivo.')); }
    setBusy('');
  };

  const revalidate = async () => {
    setBusy('Validando…'); setError('');
    try { apply((await api.post<Analysis>('/students/import/analyze', { rows: rows.filter(r => !excluded.has(r.row)) })).data); }
    catch (e) { setError(errMsg(e, 'No se pudo validar.')); }
    setBusy('');
  };

  const commit = async () => {
    setBusy('Importando…'); setError('');
    try {
      const send = rows.filter(r => !excluded.has(r.row) && (r.status === 'new' || r.status === 'existing'));
      const { data } = await api.post<Result>('/students/import/commit', { rows: send, updateExisting });
      setResult(data); onImported();
    } catch (e) { setError(errMsg(e, 'No se pudo importar.')); }
    setBusy('');
  };

  const edit = (row: number, key: keyof Row, value: string) => {
    setRows(prev => prev.map(r => (r.row === row ? { ...r, [key]: value } : r)));
    setDirty(true);
  };
  const toggle = (row: number) => setExcluded(prev => { const n = new Set(prev); if (n.has(row)) n.delete(row); else n.add(row); return n; });
  const excludeInvalid = () => setExcluded(new Set(rows.filter(r => r.status === 'error' || r.status === 'duplicate').map(r => r.row)));

  const visible = useMemo(() => rows.filter(r => filter === 'all' || r.status === filter), [rows, filter]);
  const ready = rows.filter(r => !excluded.has(r.row) && (r.status === 'new' || (r.status === 'existing' && updateExisting && r.changes.length)));
  const blocking = rows.filter(r => !excluded.has(r.row) && (r.status === 'error' || r.status === 'duplicate')).length;
  const s = analysis?.summary;

  return (
    <Modal open={open} onClose={close} title="Importar estudiantes desde Excel" size="xl">
      <div className="space-y-4 text-sm">
        {!analysis && !result && (
          <>
            <ol className="list-decimal pl-5 text-gray-600 space-y-1">
              <li>Descarga la plantilla (incluye los grados y secciones que existen en ATTENDVO).</li>
              <li>Llénala: Código, Nombre, Apellidos, Grado y Sección son obligatorios. El UID RFID es opcional.</li>
              <li>Súbela aquí. Verás una vista previa antes de guardar nada.</li>
            </ol>
            <div className="flex flex-wrap gap-3">
              <button onClick={() => downloadFile('/students/import/template', {}, 'ATTENDVO_Plantilla_Estudiantes.xlsx').catch(e => setError(e.message))}
                className="flex items-center gap-2 border border-gray-200 rounded-lg px-4 py-2 hover:bg-gray-50">
                <Download size={15} /> Descargar plantilla
              </button>
              <label className="flex items-center gap-2 bg-black text-white rounded-lg px-4 py-2 cursor-pointer hover:bg-gray-800">
                <Upload size={15} /> Subir archivo .xlsx
                <input type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" className="hidden"
                  onChange={e => { upload(e.target.files?.[0]); e.target.value = ''; }} />
              </label>
            </div>
          </>
        )}

        {busy && <p className="text-gray-500">{busy}</p>}
        {error && <p role="alert" className="text-red-700 bg-red-50 border border-red-100 rounded-lg p-3">{error}</p>}

        {analysis && s && !result && (
          <>
            <p className="text-xs text-gray-400">{fileName}</p>
            <div className="grid grid-cols-3 sm:grid-cols-6 gap-2 text-center">
              {[
                ['Filas', s.total, 'all'], ['Nuevos', s.new, 'new'], ['Existentes', s.existing, 'existing'],
                ['Errores', s.errors, 'error'], ['Duplicados', s.duplicates, 'duplicate'], ['Sin tarjeta', s.withoutCard, null],
              ].map(([label, n, f]) => (
                <button key={String(label)} disabled={!f} onClick={() => f && setFilter(f as 'all' | Status)}
                  className={`rounded-lg border p-2 ${filter === f ? 'border-gray-900' : 'border-gray-200'} ${f ? 'hover:bg-gray-50' : 'cursor-default'}`}>
                  <div className="text-lg font-medium text-gray-900">{n as number}</div>
                  <div className="text-[11px] text-gray-500">{label as string}</div>
                </button>
              ))}
            </div>
            {analysis.unknownGrades.length > 0 && (
              <p className="text-xs text-amber-800 bg-amber-50 border border-amber-100 rounded-lg p-2">
                Grados que no existen en ATTENDVO: <b>{analysis.unknownGrades.join(', ')}</b>. Corrige el nombre en la tabla o créalos primero en Configuración.
              </p>
            )}
            <div className="max-h-[45vh] overflow-auto border border-gray-200 rounded-lg">
              <table className="w-full text-xs">
                <thead className="bg-gray-50 sticky top-0">
                  <tr>
                    <th className="px-2 py-2 text-left">Incluir</th>
                    <th className="px-2 py-2 text-left">Fila</th>
                    {COLS.map(c => <th key={c.key} className="px-1 py-2 text-left">{c.label}</th>)}
                    <th className="px-2 py-2 text-left">Estado</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {visible.map(r => (
                    <tr key={r.row} className={excluded.has(r.row) ? 'opacity-40' : ''}>
                      <td className="px-2 py-1"><input type="checkbox" aria-label={`Incluir fila ${r.row}`} checked={!excluded.has(r.row)} onChange={() => toggle(r.row)} /></td>
                      <td className="px-2 py-1 text-gray-400">{r.row}</td>
                      {COLS.map(c => (
                        <td key={c.key} className="px-1 py-1">
                          <input value={String(r[c.key] ?? '')} onChange={e => edit(r.row, c.key, e.target.value)} disabled={!EDITABLE.includes(c.key)}
                            className={`${c.w} border border-transparent hover:border-gray-200 focus:border-gray-300 rounded px-1 py-0.5 ${c.key === 'rfidUid' || c.key === 'code' ? 'font-mono' : ''}`} />
                        </td>
                      ))}
                      <td className="px-2 py-1 min-w-[180px]">
                        <span className={`inline-block rounded px-1.5 py-0.5 text-[11px] ${BADGE[r.status]}`}>{LABEL[r.status]}</span>
                        {r.status === 'existing' && <span className="ml-1 text-[11px] text-gray-500">{r.changes.length ? `cambia: ${r.changes.join(', ')}` : 'sin cambios'}</span>}
                        {r.errors.map((er, i) => <div key={i} className="text-[11px] text-red-700">{er}</div>)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="flex flex-wrap items-center gap-3 text-xs">
              {(s.errors + s.duplicates) > 0 && <button onClick={excludeInvalid} className="underline text-gray-600">Excluir todas las filas con error</button>}
              {dirty && <button onClick={revalidate} className="px-3 py-1.5 border border-gray-900 rounded-lg">Volver a validar cambios</button>}
              {s.existing > 0 && (
                <label className="flex items-center gap-2">
                  <input type="checkbox" checked={updateExisting} onChange={e => setUpdateExisting(e.target.checked)} />
                  Actualizar los {s.existing} estudiantes existentes (por su código, sin duplicarlos)
                </label>
              )}
            </div>
            <div className="flex flex-wrap justify-between items-center gap-3">
              <button onClick={reset} className="text-gray-600 hover:underline">Subir otro archivo</button>
              <div className="flex items-center gap-3">
                {blocking > 0 && !dirty && <span className="text-xs text-amber-700 flex items-center gap-1"><AlertTriangle size={13} /> {blocking} fila(s) con error no se importarán</span>}
                <button onClick={commit} disabled={!!busy || dirty || ready.length === 0}
                  className="px-4 py-2 bg-black text-white rounded-lg disabled:opacity-40">
                  {dirty ? 'Valida los cambios primero' : `Importar ${ready.length} estudiante(s)`}
                </button>
              </div>
            </div>
          </>
        )}

        {result && (
          <div className="space-y-3">
            <p className="flex items-center gap-2 text-green-700 font-medium"><CheckCircle2 size={16} /> Importación terminada</p>
            <ul className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-center">
              {[['Creados', result.created], ['Actualizados', result.updated], ['Tarjetas asignadas', result.cardsAssigned], ['Omitidos', result.skipped]].map(([l, n]) => (
                <li key={String(l)} className="border border-gray-200 rounded-lg p-2"><div className="text-lg font-medium">{n}</div><div className="text-[11px] text-gray-500">{l}</div></li>
              ))}
            </ul>
            {result.failed.length > 0 && (
              <div className="border border-red-100 bg-red-50 rounded-lg p-3 text-xs text-red-800 max-h-40 overflow-auto">
                <p className="font-medium mb-1">No importados ({result.failed.length}):</p>
                {result.failed.map(f => <div key={`${f.row}-${f.code}`}>Fila {f.row} ({f.code || 'sin código'}): {f.error}</div>)}
              </div>
            )}
            <p className="text-gray-600">Estudiantes activos sin tarjeta en el colegio: <b>{result.studentsWithoutCard}</b>. Puedes asignarlas con <a href="/students/quick-link" className="underline">Registro rápido RFID</a>.</p>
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
