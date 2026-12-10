'use client';
import { useState } from 'react';
import { CreditCard, Lock, Unlock, Link2, Unlink, History } from 'lucide-react';
import api from '@/lib/axios';
import { Student } from '@/types';
import LinkCardModal from './LinkCardModal';

interface HistoryEvent { id: string; at: string; by: string | null; action: string; rfidUid: string | null; previousCard: string | null; readerId: string | null; manual: boolean }
const ACTION: Record<string, string> = {
  CARD_LINK: 'Vinculada con lector', CARD_ASSIGN: 'Asignada manualmente', CARD_UNLINK: 'Desvinculada', CARD_BLOCK: 'Bloqueada',
  CARD_UNBLOCK: 'Desbloqueada', CARD_RELEASE: 'Liberada al dar de baja', IMPORT_CARD: 'Asignada por importación', CARD_TAKEN: 'Reasignada a otro estudiante',
};
const errMsg = (e: unknown, f: string) => (e as { response?: { data?: { error?: string } } })?.response?.data?.error || f;

// Tarjeta RFID del estudiante: vincular, reemplazar, desvincular, bloquear e historial.
export default function StudentCardPanel({ student, onChanged }: { student: Student; onChanged: () => void }) {
  const [linking, setLinking] = useState(false);
  const [history, setHistory] = useState<HistoryEvent[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true); setError('');
    try { await fn(); onChanged(); if (history) await loadHistory(); } catch (e) { setError(errMsg(e, 'No se pudo completar.')); }
    setBusy(false);
  };
  const loadHistory = async () => {
    try { setHistory((await api.get<{ events: HistoryEvent[] }>(`/students/${student.id}/card-history`)).data.events); }
    catch (e) { setError(errMsg(e, 'No se pudo cargar el historial.')); }
  };
  const unlink = () => {
    if (!confirm(`¿Desvincular la tarjeta ${student.rfidUid} de ${student.firstName}? Quedará libre para otro estudiante.`)) return;
    run(() => api.patch(`/students/${student.id}/rfid`, { rfidUid: null }));
  };
  const block = (blocked: boolean) => {
    if (blocked && !confirm(`¿Bloquear la tarjeta ${student.rfidUid}? El lector la rechazará (por ejemplo, si se perdió).`)) return;
    run(() => api.patch(`/students/${student.id}/rfid-block`, { blocked }));
  };

  const btn = 'inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-gray-200 text-sm text-gray-700 hover:bg-gray-50 transition disabled:opacity-40';
  return (
    <div className="bg-white rounded-xl border border-gray-200 p-4 sm:p-5">
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-gray-100 flex items-center justify-center"><CreditCard size={18} className="text-gray-500" /></div>
          <div>
            <p className="text-xs text-gray-400">Tarjeta RFID</p>
            {student.rfidUid ? (
              <p className="text-sm text-gray-900">
                <span className="font-mono">{student.rfidUid}</span>
                <span className={`ml-2 inline-flex px-2 py-0.5 rounded-full text-[11px] font-semibold ${student.rfidBlocked ? 'bg-red-100 text-red-700' : 'bg-green-100 text-green-800'}`}>{student.rfidBlocked ? 'Bloqueada' : 'Activa'}</span>
                {student.rfidAssignedAt && <span className="ml-2 text-xs text-gray-400">desde {new Date(student.rfidAssignedAt).toLocaleDateString('es-GT')}</span>}
              </p>
            ) : <p className="text-sm text-gray-500">Sin tarjeta</p>}
          </div>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          {student.isActive && <button disabled={busy} onClick={() => setLinking(true)} className={btn}><Link2 size={14} /> {student.rfidUid ? 'Reemplazar tarjeta' : 'Vincular tarjeta'}</button>}
          {student.rfidUid && <button disabled={busy} onClick={unlink} className={btn}><Unlink size={14} /> Desvincular</button>}
          {student.rfidUid && (student.rfidBlocked
            ? <button disabled={busy} onClick={() => block(false)} className={btn}><Unlock size={14} /> Desbloquear</button>
            : <button disabled={busy} onClick={() => block(true)} className={`${btn} text-red-600 border-red-200 hover:bg-red-50`}><Lock size={14} /> Bloquear</button>)}
          <button disabled={busy} onClick={() => (history ? setHistory(null) : loadHistory())} className={btn}><History size={14} /> {history ? 'Ocultar historial' : 'Historial de tarjeta'}</button>
        </div>
      </div>
      {error && <p role="alert" className="mt-3 text-sm text-red-700">{error}</p>}
      {history && (
        <ul className="mt-4 pt-4 border-t border-gray-100 space-y-2 text-sm">
          {history.length === 0 && <li className="text-gray-400">Sin movimientos de tarjeta registrados.</li>}
          {history.map(h => (
            <li key={h.id} className="flex flex-wrap gap-x-3 text-gray-700">
              <span className="text-xs text-gray-400 w-36 shrink-0">{new Date(h.at).toLocaleString('es-GT')}</span>
              <span>{ACTION[h.action] || h.action}</span>
              {h.rfidUid && <span className="font-mono text-xs">{h.rfidUid}</span>}
              {h.previousCard && <span className="text-xs text-gray-400">(antes {h.previousCard})</span>}
              {h.by && <span className="text-xs text-gray-400">· {h.by}</span>}
            </li>
          ))}
        </ul>
      )}
      <LinkCardModal open={linking} onClose={() => setLinking(false)} onLinked={() => { setLinking(false); onChanged(); }} student={student} />
    </div>
  );
}
