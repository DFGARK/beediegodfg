'use client';
import { useEffect, useState } from 'react';
import { Download, UploadCloud, ShieldCheck, ShieldAlert, Loader2, RefreshCw } from 'lucide-react';
import api from '@/lib/axios';
import { downloadFile } from '@/lib/download';

type Run = {
  id: string; kind: 'AUTO' | 'MANUAL' | 'DOWNLOAD'; status: 'RUNNING' | 'OK' | 'FAILED';
  startedAt: string; finishedAt: string | null; sizeBytes: number | null; objectKey: string | null;
  error: string | null; createdBy: string | null; tables: { name: string; count: number }[] | null;
};
type Status = {
  key: boolean; storage: boolean; keyId: string | null; running: boolean;
  schedule: { hour: number; timezone: string; enabled: boolean };
  retention: { diarios: number; mensuales: number; manuales: number };
  lastAuto: Run | null; runs: Run[];
};

const KIND: Record<Run['kind'], string> = { AUTO: 'Automático', MANUAL: 'Respaldar ahora', DOWNLOAD: 'Descarga' };
const fmtDate = (s: string) => new Date(s).toLocaleString('es-GT', { dateStyle: 'medium', timeStyle: 'short' });
const fmtSize = (n: number | null) => (n == null ? '—' : n < 1024 * 1024 ? `${(n / 1024).toFixed(0)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);
const students = (r: Run | null) => r?.tables?.find(t => t.name === 'Student')?.count;
const errorOf = (e: unknown) => (e as { response?: { data?: { error?: string } } })?.response?.data?.error || (e instanceof Error ? e.message : 'Ocurrió un error.');

export default function BackupsPanel() {
  const [st, setSt] = useState<Status | null>(null);
  const [busy, setBusy] = useState<'run' | 'download' | null>(null);
  const [msg, setMsg] = useState<{ type: 'ok' | 'error'; text: string } | null>(null);

  const load = async () => {
    try { setSt((await api.get('/backups')).data); } catch (e) { setMsg({ type: 'error', text: errorOf(e) }); }
  };
  useEffect(() => { load(); }, []);

  const runNow = async () => {
    setBusy('run'); setMsg(null);
    try {
      const { data } = await api.post('/backups/run');
      setMsg({ type: 'ok', text: `Respaldo guardado en el almacenamiento externo (${fmtSize(data.run.sizeBytes)}).` });
    } catch (e) { setMsg({ type: 'error', text: errorOf(e) }); }
    setBusy(null); load();
  };
  const download = async () => {
    setBusy('download'); setMsg(null);
    try {
      const name = await downloadFile('/backups/download', {}, 'ATTENDVO_respaldo.atbk');
      setMsg({ type: 'ok', text: `Se descargó ${name}. Guárdalo en un lugar seguro: contiene datos de los estudiantes (cifrados).` });
    } catch (e) { setMsg({ type: 'error', text: errorOf(e) }); }
    setBusy(null); load();
  };

  if (!st) return <div className="p-12 text-center text-gray-400"><Loader2 className="w-5 h-5 animate-spin inline" /></div>;
  const ready = st.key && st.storage;
  const lastAutoAge = st.lastAuto ? (Date.now() - new Date(st.lastAuto.startedAt).getTime()) / 3600_000 : null;
  const stale = st.schedule.enabled && (lastAutoAge == null || lastAutoAge > 30);

  return (
    <div className="space-y-4 max-w-3xl">
      <div className="bg-white dark:bg-gray-900 rounded-lg border border-gray-200 dark:border-gray-800 p-4 sm:p-6 space-y-4">
        <div className="flex items-start gap-3">
          {ready && !stale
            ? <ShieldCheck className="w-6 h-6 text-green-600 shrink-0" />
            : <ShieldAlert className="w-6 h-6 text-amber-500 shrink-0" />}
          <div className="min-w-0">
            <h2 className="text-base font-semibold text-gray-900 dark:text-white">Respaldos</h2>
            {ready ? (
              <p className="text-sm text-gray-500 dark:text-gray-400">
                Respaldo automático todos los días a las {String(st.schedule.hour).padStart(2, '0')}:00, cifrado y guardado fuera del servidor.
                Se conservan {st.retention.diarios} diarios y {st.retention.mensuales} mensuales.
              </p>
            ) : (
              <p className="text-sm text-amber-700 dark:text-amber-400">
                {!st.key ? 'Falta configurar la clave de respaldo (BACKUP_KEY) en el servidor. ' : ''}
                {!st.storage ? 'Falta configurar el almacenamiento externo (BACKUP_S3_*). El respaldo automático está apagado.' : ''}
              </p>
            )}
          </div>
        </div>

        <div className="grid sm:grid-cols-3 gap-3 text-sm">
          <div className="rounded-md bg-gray-50 dark:bg-gray-800/60 p-3">
            <div className="text-xs text-gray-400">Último respaldo automático</div>
            <div className={`font-medium ${stale ? 'text-amber-600' : 'text-gray-900 dark:text-white'}`}>{st.lastAuto ? fmtDate(st.lastAuto.startedAt) : 'Todavía ninguno'}</div>
          </div>
          <div className="rounded-md bg-gray-50 dark:bg-gray-800/60 p-3">
            <div className="text-xs text-gray-400">Estudiantes en ese respaldo</div>
            <div className="font-medium text-gray-900 dark:text-white">{students(st.lastAuto) ?? '—'}</div>
          </div>
          <div className="rounded-md bg-gray-50 dark:bg-gray-800/60 p-3">
            <div className="text-xs text-gray-400">Clave en uso</div>
            <div className="font-mono text-gray-900 dark:text-white">{st.keyId ?? '—'}</div>
          </div>
        </div>

        <div className="flex flex-wrap gap-2">
          <button onClick={runNow} disabled={!ready || !!busy || st.running}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-md bg-gray-900 text-white text-sm font-medium disabled:opacity-40 hover:bg-black dark:bg-white dark:text-gray-900">
            {busy === 'run' ? <Loader2 className="w-4 h-4 animate-spin" /> : <UploadCloud className="w-4 h-4" />} Respaldar ahora
          </button>
          <button onClick={download} disabled={!st.key || !!busy || st.running}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-md border border-gray-300 dark:border-gray-700 text-sm font-medium text-gray-700 dark:text-gray-200 disabled:opacity-40 hover:bg-gray-50 dark:hover:bg-gray-800">
            {busy === 'download' ? <Loader2 className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />} Descargar respaldo
          </button>
          <button onClick={load} className="inline-flex items-center gap-1 px-3 py-2 text-sm text-gray-400 hover:text-gray-600" aria-label="Actualizar">
            <RefreshCw className="w-4 h-4" />
          </button>
        </div>
        {msg && <p className={`text-sm ${msg.type === 'ok' ? 'text-green-700 dark:text-green-400' : 'text-red-600'}`}>{msg.text}</p>}
        <p className="text-xs text-gray-400">
          El archivo descargado (.atbk) está cifrado: para restaurarlo se necesita la clave de respaldo, que debe guardarse fuera de ATTENDVO
          (gestor de contraseñas o en papel, en un lugar seguro). Sin esa clave no se puede abrir.
        </p>
      </div>

      <div className="bg-white dark:bg-gray-900 rounded-lg border border-gray-200 dark:border-gray-800 overflow-hidden">
        <div className="px-4 py-3 text-sm font-medium text-gray-900 dark:text-white border-b border-gray-100 dark:border-gray-800">Historial</div>
        {st.runs.length === 0 ? (
          <p className="p-6 text-sm text-gray-400 text-center">Todavía no hay respaldos.</p>
        ) : (
          <ul className="divide-y divide-gray-100 dark:divide-gray-800">
            {st.runs.map(r => (
              <li key={r.id} className="px-4 py-2.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
                <span className={`inline-block w-2 h-2 rounded-full ${r.status === 'OK' ? 'bg-green-500' : r.status === 'FAILED' ? 'bg-red-500' : 'bg-amber-400'}`} />
                <span className="text-gray-900 dark:text-white w-40">{fmtDate(r.startedAt)}</span>
                <span className="text-gray-500 w-32">{KIND[r.kind]}</span>
                <span className="text-gray-500 w-16">{fmtSize(r.sizeBytes)}</span>
                {r.status === 'FAILED' && <span className="text-red-600 text-xs basis-full sm:basis-auto">{r.error}</span>}
                {r.createdBy && r.kind !== 'AUTO' && <span className="text-xs text-gray-400 truncate">{r.createdBy}</span>}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
