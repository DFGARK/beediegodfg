'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import api from '@/lib/axios';
import Modal from '@/components/ui/Modal';
import { Reader } from '@/types';

interface Props {
  open: boolean;
  onClose: () => void;
  onLinked: () => void;
  student: { id: string; firstName: string; lastName: string; rfidUid?: string | null };
}
interface Session {
  id: string; status: 'ACTIVE' | 'DETECTED' | 'CONFIRMED' | 'CANCELLED' | 'EXPIRED';
  detectedUid: string | null; expiresAt: string;
  availability: null | { available: boolean; holder: null | { id: string; name: string; studentCode?: string; isActive?: boolean } };
}

const errMsg = (e: unknown, fallback: string) =>
  (e as { response?: { data?: { error?: string } } })?.response?.data?.error || fallback;

// Vinculacion rapida: se elige una estacion conectada, se acerca la tarjeta y se confirma desde aqui.
export default function LinkCardModal({ open, onClose, onLinked, student }: Props) {
  const [readers, setReaders] = useState<Reader[]>([]);
  const [readerId, setReaderId] = useState('');
  const [session, setSession] = useState<Session | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [left, setLeft] = useState(0);
  const [manualUid, setManualUid] = useState('');
  const sid = useRef<string | null>(null);

  const loadReaders = useCallback(async () => {
    try {
      const { data } = await api.get<Reader[]>('/readers');
      const live = data.filter(r => r.isActive && r.connected);
      setReaders(live);
      setReaderId(prev => (prev && live.some(r => r.id === prev) ? prev : live[0]?.id || ''));
    } catch { setError('No se pudo consultar las estaciones.'); }
  }, []);

  useEffect(() => {
    if (!open) return;
    setSession(null); setError(''); setManualUid(''); sid.current = null;
    loadReaders();
  }, [open, loadReaders]);

  // Consulta la sesion mientras este activa.
  useEffect(() => {
    if (!session || !['ACTIVE', 'DETECTED'].includes(session.status)) return;
    const t = setInterval(async () => {
      try {
        const { data } = await api.get<Session>(`/readers/link-sessions/${session.id}`);
        setSession(data);
      } catch { /* se reintenta */ }
    }, 1500);
    return () => clearInterval(t);
  }, [session]);

  useEffect(() => {
    if (!session) return;
    const t = setInterval(() => setLeft(Math.max(0, Math.round((new Date(session.expiresAt).getTime() - Date.now()) / 1000))), 500);
    return () => clearInterval(t);
  }, [session]);

  const start = async () => {
    setError(''); setBusy(true);
    try {
      const { data } = await api.post<Session>(`/readers/${readerId}/link-sessions`, { studentId: student.id, ttlSeconds: 120 });
      sid.current = data.id;
      setSession({ ...data, availability: null });
    } catch (e) { setError(errMsg(e, 'No se pudo iniciar la vinculacion.')); }
    setBusy(false);
  };

  const cancel = async () => {
    if (session && ['ACTIVE', 'DETECTED'].includes(session.status)) {
      try { await api.post(`/readers/link-sessions/${session.id}/cancel`); } catch { /* ya terminada */ }
    }
    onClose();
  };

  const confirm = async (replace: boolean) => {
    if (!session) return;
    setBusy(true); setError('');
    try {
      await api.post(`/readers/link-sessions/${session.id}/confirm`, { replace });
      setSession({ ...session, status: 'CONFIRMED' });
      onLinked();
    } catch (e) { setError(errMsg(e, 'No se pudo confirmar.')); }
    setBusy(false);
  };

  // Alternativa sin estacion: escribir el UID a mano (se valida en el servidor).
  const assignManual = async () => {
    const uid = manualUid.trim().replace(/[\s:_-]/g, '').toUpperCase();
    if (!/^(?:[0-9A-F]{8}|[0-9A-F]{14}|[0-9A-F]{20})$/.test(uid)) { setError('UID invalido: hexadecimal de 8, 14 o 20 caracteres (ej. D0CB8A5F).'); return; }
    setBusy(true); setError('');
    try {
      await api.patch(`/students/${student.id}/rfid`, { rfidUid: uid });
      setSession({ id: 'manual', status: 'CONFIRMED', detectedUid: uid, expiresAt: new Date().toISOString(), availability: null });
      onLinked();
    } catch (e) { setError(errMsg(e, 'No se pudo asignar la tarjeta.')); }
    setBusy(false);
  };

  const discard = async () => {
    if (!session) return;
    try { await api.post(`/readers/link-sessions/${session.id}/discard`); } catch { /* */ }
    setSession({ ...session, status: 'ACTIVE', detectedUid: null, availability: null });
  };

  const av = session?.availability;
  const st = session?.status;
  return (
    <Modal open={open} onClose={cancel} title="Vincular tarjeta" size="md">
      <div className="space-y-4 text-sm">
        <p className="text-gray-700">
          Estudiante: <b>{student.firstName} {student.lastName}</b>
          {student.rfidUid ? <span className="block text-xs text-amber-700">Ya tiene la tarjeta {student.rfidUid}; la nueva la reemplazara.</span> : null}
        </p>

        {!session && (
          <>
            {readers.length === 0 ? (
              <p className="text-red-700 bg-red-50 border border-red-100 rounded-lg p-3 text-xs">No hay estaciones conectadas. Revisa que el lector tenga WiFi y alimentacion (se considera conectado si reporto hace menos de 45 s).</p>
            ) : (
              <div>
                <label className="block text-xs font-medium text-gray-700 mb-1">Estacion</label>
                <select value={readerId} onChange={e => setReaderId(e.target.value)} className="w-full border border-gray-200 rounded-lg px-3 py-2 bg-white">
                  {readers.map(r => <option key={r.id} value={r.id}>{r.name}{r.location ? ` — ${r.location}` : ''}</option>)}
                </select>
              </div>
            )}
            <div className="flex justify-end gap-3">
              <button onClick={onClose} className="px-4 py-2 text-gray-600 hover:bg-gray-100 rounded-lg">Cancelar</button>
              <button onClick={start} disabled={busy || !readerId} className="px-4 py-2 bg-black text-white rounded-lg disabled:opacity-50">Activar modo vinculacion</button>
            </div>
            <div className="pt-3 border-t border-gray-100">
              <label className="block text-xs font-medium text-gray-700 mb-1">O escribe el UID a mano</label>
              <div className="flex gap-2">
                <input value={manualUid} onChange={e => setManualUid(e.target.value)} placeholder="Ej. D0CB8A5F" className="flex-1 font-mono border border-gray-200 rounded-lg px-3 py-2" />
                <button onClick={assignManual} disabled={busy || !manualUid.trim()} className="px-3 py-2 border border-gray-900 rounded-lg disabled:opacity-40">Asignar</button>
              </div>
            </div>
          </>
        )}

        {session && st === 'ACTIVE' && (
          <div className="text-center py-4">
            <p className="font-semibold">Acerca la tarjeta al lector</p>
            <p className="text-xs text-gray-500 mt-1">La estacion no registra asistencias mientras tanto · expira en {left}s</p>
          </div>
        )}

        {session && st === 'DETECTED' && (
          <div className="space-y-3">
            <p className="text-center">Tarjeta detectada: <b className="font-mono">{session.detectedUid}</b></p>
            {av && av.available && !av.holder && <p className="text-green-700 bg-green-50 border border-green-100 rounded-lg p-3 text-xs">Disponible: no esta asignada a nadie.</p>}
            {av && !av.available && av.holder && (
              <p className="text-amber-800 bg-amber-50 border border-amber-100 rounded-lg p-3 text-xs">
                Ya pertenece a <b>{av.holder.name}</b>{av.holder.isActive === false ? ' (inactivo)' : ''}. Si la reasignas, se le quitara a esa persona.
              </p>
            )}
            <div className="flex justify-end gap-3">
              <button onClick={cancel} className="px-4 py-2 text-gray-600 hover:bg-gray-100 rounded-lg">Cancelar</button>
              <button onClick={discard} className="px-4 py-2 border border-gray-200 rounded-lg hover:bg-gray-50">Usar otra tarjeta</button>
              {av && !av.available
                ? <button onClick={() => confirm(true)} disabled={busy} className="px-4 py-2 bg-amber-600 text-white rounded-lg disabled:opacity-50">Reasignar a {student.firstName}</button>
                : <button onClick={() => confirm(false)} disabled={busy || !av} className="px-4 py-2 bg-black text-white rounded-lg disabled:opacity-50">Confirmar vinculacion</button>}
            </div>
          </div>
        )}

        {st === 'CONFIRMED' && (
          <div className="text-center py-4 space-y-3">
            <p className="text-green-700 font-semibold">Tarjeta vinculada correctamente</p>
            <button onClick={onClose} className="px-4 py-2 bg-black text-white rounded-lg">Listo</button>
          </div>
        )}
        {(st === 'EXPIRED' || st === 'CANCELLED') && (
          <div className="text-center py-4 space-y-3">
            <p className="text-gray-700">{st === 'EXPIRED' ? 'La sesion expiro.' : 'Sesion cancelada.'} La estacion volvio al modo normal.</p>
            <div className="flex justify-center gap-3">
              <button onClick={onClose} className="px-4 py-2 text-gray-600 hover:bg-gray-100 rounded-lg">Cerrar</button>
              <button onClick={() => { setSession(null); loadReaders(); }} className="px-4 py-2 bg-black text-white rounded-lg">Intentar de nuevo</button>
            </div>
          </div>
        )}
        {error && <p role="alert" className="text-red-700 text-xs">{error}</p>}
      </div>
    </Modal>
  );
}
