'use client';
import { useEffect, useState } from 'react';
import { Wifi, WifiOff, RefreshCw, AlertCircle, ScanLine } from 'lucide-react';
import Link from 'next/link';
import api from '@/lib/axios';
import { useAuthStore } from '@/store/authStore';
import { Reader } from '@/types';

export default function ReadersPage() {
  const [readers, setReaders] = useState<Reader[]>([]);
  const [loading, setLoading] = useState(true);
  const [lastRefresh, setLastRefresh] = useState(new Date());
  const role = useAuthStore(st => st.user?.role) || '';
  const canManage = role === 'ADMIN' || role === 'DIRECTOR';
  const canLink = ['ADMIN', 'DIRECTOR', 'SECRETARY', 'COORDINATOR'].includes(role);
  // Regresa la estacion al modo de asistencia cerrando su sesion de vinculacion.
  const backToAttendance = async (r: Reader) => {
    if (!r.linkSession) return;
    if (!confirm(`¿Cerrar la vinculacion${r.linkSession.userName ? ` de ${r.linkSession.userName}` : ''} y regresar "${r.name}" al modo de asistencia?`)) return;
    try { await api.post(`/readers/link-sessions/${r.linkSession.id}/cancel`); fetchReaders(); } catch { alert('No se pudo cambiar el modo.'); }
  };
  const [newKey, setNewKey] = useState<{ readerId: string; apiKey: string } | null>(null);
  const [keyError, setKeyError] = useState('');

  const fetchReaders = async () => {
    try {
      const { data } = await api.get('/readers');
      setReaders(data);
      setLastRefresh(new Date());
    } catch (e) { console.error(e); }
    setLoading(false);
  };

  useEffect(() => {
    fetchReaders();
    const interval = setInterval(fetchReaders, 15000);
    return () => clearInterval(interval);
  }, []);

  const timeSince = (dateStr?: string) => {
    if (!dateStr) return 'Nunca';
    const diff = Date.now() - new Date(dateStr).getTime();
    const mins = Math.floor(diff / 60000);
    if (mins < 1) return 'Hace un momento';
    if (mins < 60) return `Hace ${mins} min`;
    const hrs = Math.floor(mins / 60);
    if (hrs < 24) return `Hace ${hrs}h`;
    return `Hace ${Math.floor(hrs / 24)} dias`;
  };

  // Conectado = el servidor recibio un latido reciente (campo calculado en el backend).
  const isOnline = (reader: Reader) => reader.connected ?? false;

  const rotateKey = async (reader: Reader) => {
    if (!confirm(`¿Generar una credencial nueva para ${reader.name}? La anterior dejara de funcionar y habra que cargar la nueva en el firmware.`)) return;
    setKeyError('');
    try {
      const { data } = await api.post(`/readers/${reader.id}/credential`);
      setNewKey({ readerId: reader.id, apiKey: data.apiKey });
      fetchReaders();
    } catch { setKeyError('No se pudo generar la credencial.'); }
  };

  const rssiLabel = (v?: number | null) => (v == null ? '—' : `${v} dBm (${v >= -60 ? 'buena' : v >= -75 ? 'media' : 'debil'})`);
  const last4 = (u?: string | null) => (u ? `…${u.slice(-4)}` : '—');

  return (
    <div className="p-4 sm:p-6 space-y-6">
      <div className="flex items-start sm:items-center justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-xl font-bold text-gray-900">Lectores RFID</h1>
          <p className="text-sm text-gray-500">Estado de los lectores ESP32 — auto-refresh cada 15s</p>
        </div>
        <div className="flex gap-2 shrink-0">
        {canLink && (
          <Link href="/students/quick-link" className="flex items-center gap-2 text-sm border border-gray-200 rounded-lg px-3 py-2 hover:bg-gray-50 transition">
            <ScanLine size={14} /> <span className="hidden sm:inline">Modo vinculación</span>
          </Link>
        )}
        <button
          onClick={fetchReaders}
          aria-label="Actualizar"
          className="flex items-center gap-2 text-sm text-gray-600 border border-gray-200 rounded-lg px-3 py-2 hover:bg-gray-50 transition shrink-0"
        >
          <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
          <span className="hidden sm:inline">Actualizar</span>
        </button>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4 sm:gap-6">
        {loading ? (
          [1, 2].map(i => (
            <div key={i} className="bg-white rounded-xl border border-gray-200 p-6 animate-pulse">
              <div className="h-5 bg-gray-100 rounded w-1/2 mb-4" />
              <div className="h-4 bg-gray-100 rounded w-3/4" />
            </div>
          ))
        ) : readers.length === 0 ? (
          <div className="md:col-span-2 text-center py-16 text-gray-400">
            <WifiOff size={40} className="mx-auto mb-2 opacity-50" />
            <p>Sin lectores configurados</p>
          </div>
        ) : readers.map(reader => {
          const online = isOnline(reader);
          return (
            <div key={reader.id} className="bg-white rounded-xl border border-gray-200 p-4 sm:p-6 space-y-4 sm:space-y-5">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <h2 className="font-semibold text-gray-900 text-base">{reader.name}</h2>
                  <p className="text-sm text-gray-500 mt-0.5">{reader.location || 'Sin ubicacion'}</p>
                </div>
                <div className={`flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold whitespace-nowrap shrink-0 ${
                  online ? 'bg-green-100 text-green-700' : 'bg-red-100 text-red-600'
                }`}>
                  {online
                    ? <><Wifi size={12} /> En linea</>
                    : <><WifiOff size={12} /> Sin conexion</>}
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2 sm:gap-4">
                <div className="bg-gray-50 rounded-lg p-3 min-w-0">
                  <p className="text-xs text-gray-500 mb-1">ID del lector</p>
                  <p className="text-xs font-mono text-gray-700 break-all">{reader.id}</p>
                </div>
                <div className="bg-gray-50 rounded-lg p-3">
                  <p className="text-xs text-gray-500 mb-1">IP Address</p>
                  <p className="text-xs font-mono text-gray-700">{reader.ipAddress || '—'}</p>
                </div>
                <div className="bg-gray-50 rounded-lg p-3">
                  <p className="text-xs text-gray-500 mb-1">Ultima conexion</p>
                  <p className="text-xs text-gray-700">{timeSince(reader.lastSeen)}</p>
                </div>
                <div className="bg-gray-50 rounded-lg p-3">
                  <p className="text-xs text-gray-500 mb-1">Total lecturas</p>
                  <p className="text-xs font-semibold text-gray-700">{reader._count?.attendances ?? 0}</p>
                </div>
                <div className="bg-gray-50 rounded-lg p-3">
                  <p className="text-xs text-gray-500 mb-1">Firmware</p>
                  <p className="text-xs font-mono text-gray-700">{reader.firmwareVersion || '—'}</p>
                </div>
                <div className="bg-gray-50 rounded-lg p-3">
                  <p className="text-xs text-gray-500 mb-1">Señal WiFi</p>
                  <p className="text-xs text-gray-700">{online ? rssiLabel(reader.wifiRssi) : '—'}</p>
                </div>
                <div className="bg-gray-50 rounded-lg p-3">
                  <p className="text-xs text-gray-500 mb-1">Eventos pendientes</p>
                  <p className={`text-xs font-semibold ${(reader.pendingEvents ?? 0) > 0 ? 'text-amber-700' : 'text-gray-700'}`}>{reader.pendingEvents ?? 0}</p>
                </div>
                <div className="bg-gray-50 rounded-lg p-3">
                  <p className="text-xs text-gray-500 mb-1">Tiempo de respuesta</p>
                  <p className="text-xs text-gray-700">{reader.lastLatencyMs != null ? `${reader.lastLatencyMs} ms` : '—'}</p>
                </div>
                <div className="bg-gray-50 rounded-lg p-3">
                  <p className="text-xs text-gray-500 mb-1">Ultimo registro confirmado</p>
                  <p className="text-xs text-gray-700">{timeSince(reader.lastAttendanceAt || undefined)}</p>
                </div>
                <div className="bg-gray-50 rounded-lg p-3">
                  <p className="text-xs text-gray-500 mb-1">Ultima sincronizacion</p>
                  <p className="text-xs text-gray-700">{timeSince(reader.lastSyncAt || undefined)}</p>
                </div>
                <div className="bg-gray-50 rounded-lg p-3">
                  <p className="text-xs text-gray-500 mb-1">Ultima tarjeta detectada</p>
                  <p className="text-xs font-mono text-gray-700">{last4(reader.lastCardUid)} <span className="font-sans text-gray-400">· {timeSince(reader.lastCardAt || undefined)}</span></p>
                </div>
                <div className="bg-gray-50 rounded-lg p-3">
                  <p className="text-xs text-gray-500 mb-1">Modo</p>
                  <p className="text-xs text-gray-700">{reader.linkSession ? (reader.linkSession.mode === 'CONTINUOUS' ? 'Registro rapido RFID' : 'Vinculacion de tarjeta') : 'Asistencia'}</p>
                </div>
              </div>

              {reader.linkSession && (
                <div className="flex flex-wrap items-center justify-between gap-2 bg-[#F5C400]/15 border border-[#F5C400]/40 rounded-lg px-3 py-2.5 text-xs text-gray-800">
                  <span>En modo vinculación{reader.linkSession.userName ? ` por ${reader.linkSession.userName}` : ''} · no registra asistencia · vence {new Date(reader.linkSession.expiresAt).toLocaleTimeString('es-GT', { hour: '2-digit', minute: '2-digit' })}</span>
                  {canLink && <button onClick={() => backToAttendance(reader)} className="underline font-medium">Regresar a modo asistencia</button>}
                </div>
              )}

              {reader.lastError && (
                <div className="flex items-start gap-2 bg-amber-50 border border-amber-100 rounded-lg px-3 py-2.5 text-xs text-amber-800">
                  <AlertCircle size={14} className="shrink-0 mt-0.5" />
                  <span className="break-all">Ultimo error: {reader.lastError} · {timeSince(reader.lastErrorAt || undefined)}</span>
                </div>
              )}

              {canManage && (
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className={reader.hasCredential ? 'text-green-700' : 'text-amber-700'}>
                    {reader.hasCredential ? 'Credencial propia activa' : 'Usa la clave global (sin credencial propia)'}
                  </span>
                  <button onClick={() => rotateKey(reader)} className="underline text-gray-600 hover:text-gray-900">
                    {reader.hasCredential ? 'Regenerar credencial' : 'Generar credencial'}
                  </button>
                </div>
              )}

              {!online && (
                <div className="flex items-center gap-2 bg-red-50 border border-red-100 rounded-lg px-3 py-2.5 text-xs text-red-600">
                  <AlertCircle size={14} className="shrink-0" />
                  Lector sin comunicacion. Verificar conexion WiFi y alimentacion.
                </div>
              )}

              <div className="text-xs text-gray-400 flex items-center gap-1.5">
                <div className={`w-2 h-2 rounded-full ${online ? 'bg-green-400 animate-pulse' : 'bg-gray-300'}`} />
                {online ? 'Conectado y operativo' : 'Desconectado'}
              </div>
            </div>
          );
        })}
      </div>

      {newKey && (
        <div role="alert" className="bg-amber-50 border border-amber-200 rounded-xl p-4 text-sm space-y-2">
          <p className="font-semibold text-amber-900">Credencial de {newKey.readerId} (se muestra una sola vez)</p>
          <code className="block bg-white border border-amber-200 rounded-lg p-2 text-xs break-all select-all">{newKey.apiKey}</code>
          <p className="text-xs text-amber-800">Copiala ahora a STATION_KEY en el config.h de esa estacion. No se vuelve a mostrar.</p>
          <button onClick={() => setNewKey(null)} className="text-xs underline text-amber-900">Ya la copie</button>
        </div>
      )}
      {keyError && <p role="alert" className="text-xs text-red-700">{keyError}</p>}

      <div className="bg-white rounded-xl border border-gray-200 p-5">
        <h3 className="text-sm font-semibold text-gray-900 mb-3">Configuracion de la estacion</h3>
        <p className="text-xs text-gray-600">
          Cada estacion usa su propio ID y su propia credencial (boton «Generar credencial»). Se cargan en el archivo
          <span className="font-mono"> config.h</span> del firmware (ver <span className="font-mono">firmware/README.md</span>).
          Una estacion aparece como «En linea» solo si su ultimo latido fue hace menos de 45 segundos.
        </p>
      </div>

      <p className="text-xs text-gray-400 text-right">
        Ultima actualizacion: {lastRefresh.toLocaleTimeString('es-GT')}
      </p>
    </div>
  );
}
