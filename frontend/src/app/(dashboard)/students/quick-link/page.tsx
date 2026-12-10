'use client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { ArrowLeft, ChevronLeft, ChevronRight, Pause, Play, Square, Search, ScanLine, CheckCircle2, AlertTriangle, RotateCcw, Keyboard } from 'lucide-react';
import api from '@/lib/axios';
import { Reader, Student } from '@/types';
import { useGrades } from '@/lib/useGrades';
import { useAuthStore } from '@/store/authStore';

interface Session {
  id: string; readerId: string; mode: string; userId?: string | null; userName?: string | null;
  status: 'ACTIVE' | 'DETECTED' | 'CONFIRMED' | 'CANCELLED' | 'EXPIRED';
  detectedUid: string | null; detectedAt?: string | null; expiresAt: string; lastLinkedName?: string | null;
  availability?: null | { available: boolean; holder: null | { id: string; name: string; studentCode?: string; isActive?: boolean } };
}
interface Saved {
  gradeName: string; section: string; readerId: string; scope: 'pending' | 'all'; autoConfirm: boolean;
  currentId: string | null; skipped: string[]; sessionId: string | null;
}
const KEY = 'attendvo.quicklink.v1';
const REASSIGNERS = ['ADMIN', 'DIRECTOR', 'COORDINATOR'];
const collator = new Intl.Collator('es', { sensitivity: 'base', numeric: true });
const errOf = (e: unknown) => (e as { response?: { data?: { error?: string; code?: string } } })?.response?.data || {};
const initials = (s: Student) => `${s.firstName[0] || ''}${s.lastName[0] || ''}`.toUpperCase();

// Registro rapido RFID: se elige grado, seccion y estacion; cada carnet escaneado se asigna al estudiante
// que se muestra y se avanza solo al siguiente. El progreso real vive en la base de datos; aqui se guarda
// (localStorage) solo en que estudiante iba y a quien se salto, para poder recargar la pagina.
export default function QuickLinkPage() {
  const me = useAuthStore(s => s.user);
  const { gradeNames, sectionsFor } = useGrades();
  const [cfg, setCfg] = useState<Saved>({ gradeName: '', section: '', readerId: '', scope: 'pending', autoConfirm: true, currentId: null, skipped: [], sessionId: null });
  const [restored, setRestored] = useState(false);
  const [readers, setReaders] = useState<Reader[]>([]);
  const [students, setStudents] = useState<Student[]>([]);
  const [loadingList, setLoadingList] = useState(false);
  const [session, setSession] = useState<Session | null>(null);
  const [running, setRunning] = useState(false);
  const [msg, setMsg] = useState<{ kind: 'ok' | 'warn' | 'err'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [query, setQuery] = useState('');
  const [manualUid, setManualUid] = useState('');
  const [showManual, setShowManual] = useState(false);
  const [linkedNow, setLinkedNow] = useState<Set<string>>(new Set());
  const [left, setLeft] = useState(0);
  const confirming = useRef<string | null>(null);

  // ---- restaurar / guardar ----
  useEffect(() => {
    try { const raw = localStorage.getItem(KEY); if (raw) setCfg(c => ({ ...c, ...JSON.parse(raw) })); } catch { /* */ }
    setRestored(true);
  }, []);
  useEffect(() => { if (restored) try { localStorage.setItem(KEY, JSON.stringify(cfg)); } catch { /* */ } }, [cfg, restored]);
  const patch = useCallback((p: Partial<Saved>) => setCfg(c => ({ ...c, ...p })), []);

  const loadReaders = useCallback(async () => {
    try { setReaders((await api.get<Reader[]>('/readers')).data.filter(r => r.isActive)); } catch { /* */ }
  }, []);
  useEffect(() => { loadReaders(); const t = setInterval(loadReaders, 10000); return () => clearInterval(t); }, [loadReaders]);

  // Todos los estudiantes activos del grupo (sin paginar).
  const loadStudents = useCallback(async () => {
    if (!cfg.gradeName || !cfg.section) { setStudents([]); return; }
    setLoadingList(true);
    try {
      const { data } = await api.get<Student[]>('/students', { params: { grade: cfg.gradeName, section: cfg.section, isActive: 'true' } });
      setStudents([...data].sort((a, b) => collator.compare(a.lastName, b.lastName) || collator.compare(a.firstName, b.firstName)));
    } catch { setMsg({ kind: 'err', text: 'No se pudo cargar la lista de estudiantes.' }); }
    setLoadingList(false);
  }, [cfg.gradeName, cfg.section]);
  useEffect(() => { if (restored) loadStudents(); }, [restored, loadStudents]);

  // Retomar una sesion abierta al recargar.
  useEffect(() => {
    if (!restored || !cfg.sessionId) return;
    api.get<Session>(`/readers/link-sessions/${cfg.sessionId}`).then(({ data }) => {
      setSession(data);
      setRunning(['ACTIVE', 'DETECTED'].includes(data.status));
    }).catch(() => patch({ sessionId: null }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [restored]);

  const skipped = useMemo(() => new Set(cfg.skipped), [cfg.skipped]);
  const eligible = useCallback((s: Student) => (cfg.scope === 'all' ? true : !s.rfidUid), [cfg.scope]);
  const current = useMemo(() => students.find(s => s.id === cfg.currentId) || null, [students, cfg.currentId]);

  const nextPending = useCallback((fromId: string | null, list = students, skip = skipped) => {
    const i = fromId ? list.findIndex(s => s.id === fromId) : -1;
    const ordered = [...list.slice(i + 1), ...list.slice(0, Math.max(0, i + 1))];
    return ordered.find(s => eligible(s) && !skip.has(s.id) && s.id !== fromId && (cfg.scope === 'pending' || !linkedNow.has(s.id))) || null;
  }, [students, skipped, eligible, cfg.scope, linkedNow]);

  // Al tener lista y no tener estudiante actual valido, se elige el primero pendiente.
  useEffect(() => {
    if (!students.length) return;
    if (current && (cfg.scope === 'all' || !current.rfidUid || linkedNow.has(current.id))) return;
    const first = students.find(s => eligible(s) && !skipped.has(s.id)) || null;
    patch({ currentId: first?.id || null });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [students]);

  const total = students.length;
  const assigned = students.filter(s => s.rfidUid).length;
  const pct = total ? Math.round((assigned / total) * 100) : 0;

  // ---- sesion ----
  const start = async () => {
    setBusy(true); setMsg(null);
    try {
      const { data } = await api.post<Session>(`/readers/${cfg.readerId}/link-sessions`, { mode: 'CONTINUOUS', ttlSeconds: 1800 });
      setSession({ ...data, availability: null }); setRunning(true); patch({ sessionId: data.id });
      if (!cfg.currentId) patch({ currentId: nextPending(null)?.id || null });
    } catch (e) {
      const d = errOf(e);
      setMsg({ kind: 'err', text: d.code === 'READER_OFFLINE' ? 'La estación no está conectada. Revisa WiFi y alimentación (debe haber reportado hace menos de 45 s).' : d.error || 'No se pudo iniciar.' });
    }
    setBusy(false);
  };

  const stopSession = async () => {
    if (session && ['ACTIVE', 'DETECTED'].includes(session.status)) {
      try { await api.post(`/readers/link-sessions/${session.id}/cancel`); } catch { /* ya terminada */ }
    }
  };
  const pause = async () => { setBusy(true); await stopSession(); setRunning(false); setSession(s => (s ? { ...s, status: 'CANCELLED' } : s)); setMsg({ kind: 'warn', text: 'Registro en pausa. La estación volvió al modo de asistencia.' }); setBusy(false); };
  const finish = async () => {
    if (!confirm('¿Finalizar el registro rápido? La estación volverá al modo de asistencia.')) return;
    setBusy(true); await stopSession();
    setRunning(false); setSession(null); setLinkedNow(new Set());
    patch({ sessionId: null, currentId: null, skipped: [] });
    setMsg({ kind: 'ok', text: `Sesión finalizada. ${assigned} de ${total} estudiantes del grupo tienen tarjeta.` });
    setBusy(false);
  };

  const discard = useCallback(async () => {
    if (!session) return;
    try { await api.post(`/readers/link-sessions/${session.id}/discard`); } catch { /* */ }
    setSession(s => (s ? { ...s, status: 'ACTIVE', detectedUid: null, availability: null } : s));
  }, [session]);

  const goTo = (id: string | null) => { patch({ currentId: id, skipped: cfg.skipped.filter(x => x !== id) }); setMsg(null); setManualUid(''); };
  const skip = () => {
    if (!current) return;
    const sk = new Set(skipped); sk.add(current.id);
    const n = nextPending(current.id, students, sk);
    patch({ skipped: [...sk], currentId: n?.id || null });
    if (session?.status === 'DETECTED') discard();
  };
  const prev = () => {
    if (!students.length) return;
    const i = current ? students.findIndex(s => s.id === current.id) : 0;
    goTo(students[(i - 1 + students.length) % students.length].id);
  };

  const afterLinked = useCallback((st: Student, uid: string) => {
    const list = students.map(s => (s.id === st.id ? { ...s, rfidUid: uid } : s.rfidUid === uid ? { ...s, rfidUid: undefined } : s));
    setStudents(list);
    setLinkedNow(prevSet => new Set(prevSet).add(st.id));
    const n = (() => {
      const i = list.findIndex(s => s.id === st.id);
      const ordered = [...list.slice(i + 1), ...list.slice(0, i + 1)];
      return ordered.find(s => s.id !== st.id && (cfg.scope === 'all' ? !linkedNow.has(s.id) : !s.rfidUid) && !skipped.has(s.id)) || null;
    })();
    patch({ currentId: n?.id || null });
    setMsg({ kind: 'ok', text: `Tarjeta ${uid} vinculada a ${st.firstName} ${st.lastName}.` });
    setManualUid('');
  }, [students, cfg.scope, linkedNow, skipped, patch]);

  const confirmCard = useCallback(async (replace: boolean) => {
    if (!session?.detectedUid || !current) return;
    const key = `${session.id}:${session.detectedUid}:${current.id}`;
    if (confirming.current === key) return;
    confirming.current = key;
    setBusy(true);
    try {
      await api.post(`/readers/link-sessions/${session.id}/confirm`, { studentId: current.id, replace });
      const uid = session.detectedUid;
      setSession(s => (s ? { ...s, status: 'ACTIVE', detectedUid: null, availability: null } : s));
      afterLinked(current, uid);
    } catch (e) {
      const d = errOf(e);
      setMsg({ kind: 'err', text: d.error || 'No se pudo confirmar. La tarjeta NO se asignó.' });
    }
    confirming.current = null;
    setBusy(false);
  }, [session, current, afterLinked]);

  // Consulta de la sesion cada segundo mientras esta activa.
  useEffect(() => {
    if (!running || !session) return;
    const t = setInterval(async () => {
      try {
        const { data } = await api.get<Session>(`/readers/link-sessions/${session.id}`);
        setSession(prevS => (prevS && prevS.detectedUid === data.detectedUid && prevS.status === data.status && prevS.expiresAt === data.expiresAt ? prevS : data));
        if (!['ACTIVE', 'DETECTED'].includes(data.status)) {
          setRunning(false);
          setMsg({ kind: 'warn', text: data.status === 'EXPIRED' ? 'La sesión expiró por inactividad. Presiona Continuar.' : 'La sesión se cerró (desde Lectores o por otro usuario).' });
        }
      } catch { /* sin red: se reintenta; nada se asigna sin respuesta del servidor */ }
    }, 1000);
    return () => clearInterval(t);
  }, [running, session?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!session) return;
    const t = setInterval(() => setLeft(Math.max(0, Math.round((new Date(session.expiresAt).getTime() - Date.now()) / 1000))), 1000);
    return () => clearInterval(t);
  }, [session]);

  // Que hacer con una tarjeta detectada.
  const av = session?.availability;
  const sameCard = Boolean(current && session?.detectedUid && current.rfidUid === session.detectedUid);
  const conflict = Boolean(av && !av.available && av.holder && av.holder.id !== current?.id);
  useEffect(() => {
    if (!running || session?.status !== 'DETECTED' || !session.detectedUid || !current || !av) return;
    if (sameCard) { setMsg({ kind: 'ok', text: `${current.firstName} ya tenía esa tarjeta.` }); discard(); afterLinked(current, session.detectedUid); return; }
    if (cfg.autoConfirm && av.available && !current.rfidUid) confirmCard(false);
  }, [session?.status, session?.detectedUid, av, current?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const assignManual = async () => {
    if (!current) return;
    const uid = manualUid.trim().replace(/[\s:_-]/g, '').toUpperCase();
    if (!/^(?:[0-9A-F]{8}|[0-9A-F]{14}|[0-9A-F]{20})$/.test(uid)) { setMsg({ kind: 'err', text: 'UID inválido: hexadecimal de 8, 14 o 20 caracteres (ej. D0CB8A5F).' }); return; }
    setBusy(true);
    try { await api.patch(`/students/${current.id}/rfid`, { rfidUid: uid }); afterLinked(current, uid); }
    catch (e) { setMsg({ kind: 'err', text: errOf(e).error || 'No se pudo asignar.' }); }
    setBusy(false);
  };

  const found = useMemo(() => {
    const t = query.trim().toLowerCase();
    return t ? students.filter(s => `${s.firstName} ${s.lastName} ${s.studentCode}`.toLowerCase().includes(t)).slice(0, 8) : [];
  }, [query, students]);

  const reader = readers.find(r => r.id === cfg.readerId);
  const usable = readers.filter(r => r.connected);
  const canSetup = !running && !session?.id;
  const statusOf = (s: Student) => (linkedNow.has(s.id) ? 'Vinculado ahora' : s.rfidUid ? 'Con tarjeta' : skipped.has(s.id) ? 'Saltado' : 'Pendiente');

  // ---------------- UI ----------------
  return (
    <div className="p-4 sm:p-6 space-y-5">
      <div className="flex items-start justify-between gap-3">
        <div>
          <Link href="/students" className="text-xs text-gray-400 hover:text-gray-600 flex items-center gap-1"><ArrowLeft size={12} /> Estudiantes</Link>
          <h1 className="text-xl font-medium text-gray-900">Registro rápido RFID</h1>
          <p className="text-sm text-gray-400">{cfg.gradeName && cfg.section ? `${cfg.gradeName} · Sección ${cfg.section}` : 'Elige grado, sección y estación'}{reader ? ` · ${reader.name}` : ''}</p>
        </div>
        {session && running && (
          <div className="flex gap-2">
            <button onClick={pause} disabled={busy} className="flex items-center gap-1 border border-gray-200 rounded-lg px-3 py-2 text-sm hover:bg-gray-50"><Pause size={14} /> Pausar</button>
            <button onClick={finish} disabled={busy} className="flex items-center gap-1 border border-gray-200 rounded-lg px-3 py-2 text-sm hover:bg-gray-50"><Square size={14} /> Finalizar</button>
          </div>
        )}
      </div>

      {/* Configuracion */}
      <div className="bg-white border border-gray-200 rounded-lg p-4 grid grid-cols-1 sm:grid-cols-5 gap-3 text-sm">
        <select aria-label="Grado" disabled={!canSetup} value={cfg.gradeName} onChange={e => patch({ gradeName: e.target.value, section: '', currentId: null, skipped: [] })}
          className="border border-gray-200 rounded-lg px-3 py-2 bg-white disabled:bg-gray-50">
          <option value="">Grado…</option>{gradeNames.map(g => <option key={g} value={g}>{g}</option>)}
        </select>
        <select aria-label="Sección" disabled={!canSetup || !cfg.gradeName} value={cfg.section} onChange={e => patch({ section: e.target.value, currentId: null, skipped: [] })}
          className="border border-gray-200 rounded-lg px-3 py-2 bg-white disabled:bg-gray-50">
          <option value="">Sección…</option>{sectionsFor(cfg.gradeName).map(s => <option key={s} value={s}>{s}</option>)}
        </select>
        <select aria-label="Estación" disabled={!canSetup} value={cfg.readerId} onChange={e => patch({ readerId: e.target.value })}
          className="border border-gray-200 rounded-lg px-3 py-2 bg-white disabled:bg-gray-50">
          <option value="">Estación RFID…</option>
          {readers.map(r => {
            const busyBy = r.linkSession && r.linkSession.userId !== me?.id ? r.linkSession.userName || 'otro usuario' : '';
            return <option key={r.id} value={r.id} disabled={!r.connected || !!busyBy}>{r.name}{!r.connected ? ' (sin conexión)' : busyBy ? ` (en uso por ${busyBy})` : ''}</option>;
          })}
        </select>
        <select aria-label="Estudiantes" disabled={!canSetup} value={cfg.scope} onChange={e => patch({ scope: e.target.value as 'pending' | 'all', currentId: null })}
          className="border border-gray-200 rounded-lg px-3 py-2 bg-white disabled:bg-gray-50">
          <option value="pending">Solo sin tarjeta</option>
          <option value="all">Todos los estudiantes</option>
        </select>
        {!running ? (
          <button onClick={start} disabled={busy || !cfg.readerId || !total || !usable.some(r => r.id === cfg.readerId)}
            className="flex items-center justify-center gap-2 bg-black text-white rounded-lg px-3 py-2 disabled:opacity-40">
            <Play size={14} /> {session?.id ? 'Continuar' : 'Iniciar registro'}
          </button>
        ) : (
          <div className="flex items-center justify-center gap-2 rounded-lg bg-[#F5C400]/15 text-gray-900 px-3 py-2">
            <span className="w-2 h-2 rounded-full bg-[#F5C400] animate-pulse" /> Activo · {Math.floor(left / 60)}:{String(left % 60).padStart(2, '0')}
          </div>
        )}
        <label className="sm:col-span-5 flex items-center gap-2 text-xs text-gray-600">
          <input type="checkbox" checked={cfg.autoConfirm} onChange={e => patch({ autoConfirm: e.target.checked })} />
          Confirmar automáticamente cuando la tarjeta esté libre (si ya es de otro estudiante siempre se pregunta)
        </label>
        {usable.length === 0 && <p className="sm:col-span-5 text-xs text-red-700">No hay estaciones conectadas. Enciende la estación y espera a que aparezca como conectada en Lectores.</p>}
        {running && <p className="sm:col-span-5 text-xs text-amber-800">Mientras el registro esté activo, esta estación <b>no registra asistencia</b>. Pausa o finaliza al terminar.</p>}
      </div>

      {msg && (
        <p role="status" className={`text-sm rounded-lg p-3 border ${msg.kind === 'ok' ? 'bg-green-50 border-green-100 text-green-800' : msg.kind === 'warn' ? 'bg-amber-50 border-amber-100 text-amber-800' : 'bg-red-50 border-red-100 text-red-800'}`}>{msg.text}</p>
      )}

      {total > 0 && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
          {/* Estudiante actual */}
          <div className="lg:col-span-2 space-y-4">
            <div className="bg-white border border-gray-200 rounded-lg p-4">
              <div className="flex items-center justify-between text-sm mb-2">
                <span className="text-gray-500">Progreso de vinculación</span>
                <span className="font-medium text-gray-900">{assigned}/{total}</span>
              </div>
              <div className="h-2 bg-gray-100 rounded-full overflow-hidden"><div className="h-full bg-[#F5C400] transition-all" style={{ width: `${pct}%` }} /></div>
              <div className="flex gap-4 mt-2 text-xs text-gray-500">
                <span>Total: <b className="text-gray-800">{total}</b></span>
                <span>Con tarjeta: <b className="text-gray-800">{assigned}</b></span>
                <span>Pendientes: <b className="text-gray-800">{total - assigned}</b></span>
                {linkedNow.size > 0 && <span>Hoy en esta sesión: <b className="text-gray-800">{linkedNow.size}</b></span>}
              </div>
            </div>

            {current ? (
              <div className="bg-white border border-gray-200 rounded-lg p-6">
                <div className="flex items-center gap-4">
                  <div className="w-16 h-16 rounded-full bg-gray-100 flex items-center justify-center text-lg font-medium text-gray-600 shrink-0">{initials(current)}</div>
                  <div className="min-w-0">
                    <p className="text-2xl font-medium text-gray-900 truncate">{current.firstName} {current.lastName}</p>
                    <p className="text-sm text-gray-500"><span className="font-mono">{current.studentCode}</span> · {current.grade.name} · Sección {current.grade.section}</p>
                    <p className="text-xs mt-1 text-gray-500">{current.rfidUid ? <>Tarjeta actual <span className="font-mono">{current.rfidUid}</span>{!linkedNow.has(current.id) && ' — la nueva la reemplazará'}</> : 'Sin tarjeta'}</p>
                  </div>
                </div>

                <div className="mt-6 rounded-lg border border-dashed border-gray-300 p-5 text-center">
                  {!running ? (
                    <p className="text-gray-500 text-sm">{session?.id ? 'Registro en pausa.' : 'Presiona "Iniciar registro" para activar la estación.'}</p>
                  ) : session?.status !== 'DETECTED' || !session.detectedUid ? (
                    <div className="space-y-1">
                      <ScanLine className="mx-auto text-gray-400 animate-pulse" size={28} />
                      <p className="font-medium text-gray-900">Esperando tarjeta RFID…</p>
                      <p className="text-xs text-gray-500">Acerca el carnet de {current.firstName} al lector.</p>
                    </div>
                  ) : conflict ? (
                    <div className="space-y-3">
                      <AlertTriangle className="mx-auto text-amber-500" size={26} />
                      <p className="text-gray-900">La tarjeta <span className="font-mono font-medium">{session.detectedUid}</span> ya pertenece a <b>{av?.holder?.name}</b>{av?.holder?.studentCode ? ` (${av.holder.studentCode})` : ''}.</p>
                      <div className="flex flex-wrap justify-center gap-2">
                        <button onClick={discard} className="px-3 py-2 border border-gray-200 rounded-lg text-sm hover:bg-gray-50">Usar otra tarjeta</button>
                        {REASSIGNERS.includes(me?.role || '') && (
                          <button disabled={busy} onClick={() => { if (confirm(`¿Quitar la tarjeta a ${av?.holder?.name} y asignarla a ${current.firstName} ${current.lastName}? Queda registrado en el historial.`)) confirmCard(true); }}
                            className="px-3 py-2 bg-amber-600 text-white rounded-lg text-sm hover:bg-amber-700">Reasignar (queda registrado)</button>
                        )}
                      </div>
                      {!REASSIGNERS.includes(me?.role || '') && <p className="text-xs text-gray-500">Solo Administración, Dirección o Coordinación pueden reasignar tarjetas.</p>}
                    </div>
                  ) : (
                    <div className="space-y-3">
                      <CheckCircle2 className="mx-auto text-green-600" size={26} />
                      <p className="text-gray-900">Tarjeta detectada <span className="font-mono font-medium">{session.detectedUid}</span> · disponible</p>
                      <div className="flex flex-wrap justify-center gap-2">
                        <button onClick={discard} className="px-3 py-2 border border-gray-200 rounded-lg text-sm hover:bg-gray-50 flex items-center gap-1"><RotateCcw size={13} /> Cambiar tarjeta</button>
                        <button disabled={busy} onClick={() => confirmCard(false)} className="px-4 py-2 bg-black text-white rounded-lg text-sm">
                          {busy ? 'Guardando…' : `Asignar a ${current.firstName}`}
                        </button>
                      </div>
                    </div>
                  )}
                </div>

                <div className="mt-4 flex flex-wrap items-center gap-2 text-sm">
                  <button onClick={prev} className="flex items-center gap-1 px-3 py-2 border border-gray-200 rounded-lg hover:bg-gray-50"><ChevronLeft size={14} /> Anterior</button>
                  <button onClick={skip} className="flex items-center gap-1 px-3 py-2 border border-gray-200 rounded-lg hover:bg-gray-50">Saltar <ChevronRight size={14} /></button>
                  <button onClick={() => setShowManual(v => !v)} className="ml-auto flex items-center gap-1 px-3 py-2 text-gray-500 hover:text-gray-800"><Keyboard size={14} /> UID manual</button>
                </div>
                {showManual && (
                  <div className="mt-3 flex gap-2">
                    <input value={manualUid} onChange={e => setManualUid(e.target.value)} placeholder="Ej. D0CB8A5F" className="flex-1 font-mono border border-gray-200 rounded-lg px-3 py-2 text-sm" />
                    <button onClick={assignManual} disabled={busy || !manualUid.trim()} className="px-3 py-2 bg-black text-white rounded-lg text-sm disabled:opacity-40">Asignar</button>
                  </div>
                )}
              </div>
            ) : (
              <div className="bg-white border border-gray-200 rounded-lg p-8 text-center">
                <CheckCircle2 className="mx-auto text-green-600 mb-2" size={30} />
                <p className="font-medium text-gray-900">{total - assigned === 0 ? 'Todo el grupo tiene tarjeta.' : 'No quedan estudiantes pendientes por recorrer.'}</p>
                {cfg.skipped.length > 0 && <button onClick={() => patch({ skipped: [], currentId: nextPending(null, students, new Set())?.id || null })} className="mt-3 text-sm underline">Volver a los {cfg.skipped.length} saltados</button>}
              </div>
            )}
          </div>

          {/* Lista del grupo */}
          <div className="bg-white border border-gray-200 rounded-lg overflow-hidden">
            <div className="p-3 border-b border-gray-100 relative">
              <Search size={14} className="absolute left-5 top-1/2 -translate-y-1/2 text-gray-400" />
              <input value={query} onChange={e => setQuery(e.target.value)} placeholder="Buscar estudiante…" className="w-full pl-8 pr-3 py-2 border border-gray-200 rounded-lg text-sm" />
              {found.length > 0 && (
                <ul className="absolute left-3 right-3 top-full z-10 bg-white border border-gray-200 rounded-lg shadow-lg">
                  {found.map(s => <li key={s.id}><button onClick={() => { goTo(s.id); setQuery(''); }} className="w-full text-left px-3 py-2 text-sm hover:bg-gray-50">{s.lastName}, {s.firstName} <span className="text-xs text-gray-400">{s.studentCode}</span></button></li>)}
                </ul>
              )}
            </div>
            <ul className="max-h-[60vh] overflow-auto divide-y divide-gray-50 text-sm">
              {students.map(s => {
                const st = statusOf(s);
                return (
                  <li key={s.id}>
                    <button onClick={() => goTo(s.id)} className={`w-full flex items-center justify-between gap-2 px-3 py-2 text-left hover:bg-gray-50 ${s.id === current?.id ? 'bg-[#F5C400]/15' : ''}`}>
                      <span className="truncate">{s.lastName}, {s.firstName}</span>
                      <span className={`text-[11px] shrink-0 ${st === 'Pendiente' ? 'text-gray-400' : st === 'Saltado' ? 'text-amber-600' : 'text-green-700'}`}>{st}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        </div>
      )}
      {cfg.gradeName && cfg.section && !loadingList && total === 0 && <p className="text-sm text-gray-500">Este grupo no tiene estudiantes activos.</p>}
    </div>
  );
}
