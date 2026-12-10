'use client';
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { ArrowLeft, ChevronLeft, ChevronRight, ScanLine, CheckCircle2, AlertTriangle, RotateCcw, UserRound, Search, Circle } from 'lucide-react';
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

// Dibujo del lector PN532 y el carnet (estado: esperando / detectado / vinculado / conflicto).
function ReaderArt({ state }: { state: 'idle' | 'waiting' | 'detected' | 'conflict' }) {
  const card = state === 'conflict' ? '#F59E0B' : '#F5C400';
  return (
    <svg viewBox="0 0 220 100" className="w-52 h-24 mx-auto" aria-hidden>
      <rect x="6" y="10" width="104" height="80" rx="6" fill="#B23A3A" />
      <rect x="16" y="20" width="84" height="60" rx="3" fill="none" stroke="#F3C9C0" strokeWidth="2" />
      <rect x="24" y="28" width="68" height="44" rx="2" fill="none" stroke="#F3C9C0" strokeWidth="1.5" />
      <text x="58" y="55" textAnchor="middle" fontSize="11" fontWeight="700" fill="#FFF" fontFamily="system-ui, sans-serif">PN532</text>
      <g fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" className={state === 'waiting' ? 'animate-pulse text-gray-400' : state === 'detected' ? 'text-green-500' : 'text-gray-400'}>
        <path d="M122 40 q8 10 0 20" /><path d="M131 33 q14 17 0 34" />
      </g>
      <g transform={state === 'detected' || state === 'conflict' ? 'translate(-6 0)' : ''}>
        <rect x="150" y="12" width="56" height="78" rx="5" fill={card} />
        <circle cx="178" cy="36" r="10" fill="#FFF6D6" />
        <path d="M162 60 q16 -14 32 0" fill="#FFF6D6" />
        <rect x="160" y="70" width="36" height="3" rx="1.5" fill="#8A6D00" opacity=".6" />
        <rect x="160" y="77" width="26" height="3" rx="1.5" fill="#8A6D00" opacity=".6" />
      </g>
    </svg>
  );
}

// Registro rapido RFID: se elige grado, seccion y estacion; cada carnet escaneado se asigna al estudiante
// que se muestra y se avanza solo al siguiente. El progreso real vive en la base de datos; aqui se guarda
// (localStorage) solo en que estudiante iba y a quien se salto, para poder recargar la pagina.
function QuickLink() {
  const me = useAuthStore(s => s.user);
  const params = useSearchParams();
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
  const fromUrl = useRef(false);

  // ---- restaurar / guardar (y grupo que llega desde la importacion) ----
  useEffect(() => {
    let saved: Partial<Saved> = {};
    try { const raw = localStorage.getItem(KEY); if (raw) saved = JSON.parse(raw); } catch { /* */ }
    const g = params.get('grade'); const s = params.get('section');
    // El grupo que llega en la URL manda. La sesion de la estacion no depende del grupo, asi que se conserva.
    if (g && s && (g !== saved.gradeName || s !== saved.section)) { saved = { ...saved, gradeName: g, section: s, currentId: null, skipped: [] }; fromUrl.current = true; }
    setCfg(c => ({ ...c, ...saved }));
    setRestored(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => { if (restored) try { localStorage.setItem(KEY, JSON.stringify(cfg)); } catch { /* */ } }, [cfg, restored]);
  const patch = useCallback((p: Partial<Saved>) => setCfg(c => ({ ...c, ...p })), []);

  const loadReaders = useCallback(async () => {
    try {
      const list = (await api.get<Reader[]>('/readers')).data.filter(r => r.isActive);
      setReaders(list);
      // Si hay una sola estacion conectada, se elige sola.
      const live = list.filter(r => r.connected && (!r.linkSession || r.linkSession.userId === me?.id));
      setCfg(c => (c.readerId || live.length !== 1 ? c : { ...c, readerId: live[0].id }));
    } catch { /* */ }
  }, [me?.id]);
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
      const live = ['ACTIVE', 'DETECTED'].includes(data.status);
      // Grupo nuevo desde la importacion y la sesion anterior ya cerrada: se empieza desde el paso 1.
      if (!live && fromUrl.current) { patch({ sessionId: null }); return; }
      setSession(data);
      setRunning(live);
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
      setMsg({ kind: 'err', text: errOf(e).error || 'No se pudo confirmar. La tarjeta NO se asignó.' });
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
    const tick = () => setLeft(Math.max(0, Math.round((new Date(session.expiresAt).getTime() - Date.now()) / 1000)));
    tick();
    const t = setInterval(tick, 1000);
    return () => clearInterval(t);
  }, [session]);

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

  const visibleList = useMemo(() => {
    const t = query.trim().toLowerCase();
    return t ? students.filter(s => `${s.firstName} ${s.lastName} ${s.studentCode}`.toLowerCase().includes(t)) : students;
  }, [query, students]);

  const reader = readers.find(r => r.id === cfg.readerId);
  const usable = readers.filter(r => r.connected);
  const setup = !running && !session?.id;
  const statusOf = (s: Student) => (s.rfidUid ? 'Vinculado' : skipped.has(s.id) ? 'Saltado' : 'Pendiente');
  const detected = running && session?.status === 'DETECTED' && !!session.detectedUid;
  const art = !running ? 'idle' : !detected ? 'waiting' : conflict ? 'conflict' : 'detected';
  const sel = 'w-full border border-gray-200 dark:border-gray-700 dark:bg-gray-800 dark:text-white rounded-xl px-3 py-2.5 text-sm bg-white disabled:opacity-60';

  return (
    <div className="p-4 sm:p-6">
      <div className="max-w-xl mx-auto space-y-3">
        <Link href="/students" className="text-xs text-gray-400 hover:text-gray-600 flex items-center gap-1"><ArrowLeft size={12} /> Estudiantes</Link>

        <div className="bg-white dark:bg-[#2a2a2a] border border-gray-200 dark:border-gray-700 rounded-2xl p-5 space-y-4 text-gray-900 dark:text-white">
          {/* Encabezado */}
          <div className="flex items-center gap-3">
            <span className="w-12 h-12 rounded-xl bg-[#F5C400] text-black flex items-center justify-center shrink-0"><ScanLine size={24} /></span>
            <div className="min-w-0">
              <h1 className="text-xl font-semibold">Registro rápido RFID</h1>
              <p className="text-sm text-gray-500 dark:text-gray-400 truncate">Estudiantes{cfg.gradeName ? ` · ${cfg.gradeName}` : ''}{cfg.section ? ` · Sección ${cfg.section}` : ''}</p>
            </div>
          </div>

          {/* Paso 1: elegir grupo y estacion */}
          {setup && (
            <div className="space-y-3">
              <div className="grid grid-cols-2 gap-2">
                <select aria-label="Grado" value={cfg.gradeName} onChange={e => patch({ gradeName: e.target.value, section: '', currentId: null, skipped: [] })} className={sel}>
                  <option value="">Grado…</option>{gradeNames.map(g => <option key={g} value={g}>{g}</option>)}
                </select>
                <select aria-label="Sección" disabled={!cfg.gradeName} value={cfg.section} onChange={e => patch({ section: e.target.value, currentId: null, skipped: [] })} className={sel}>
                  <option value="">Sección…</option>{sectionsFor(cfg.gradeName).map(s => <option key={s} value={s}>{s}</option>)}
                </select>
                <select aria-label="Estación" value={cfg.readerId} onChange={e => patch({ readerId: e.target.value })} className={sel}>
                  <option value="">Estación RFID…</option>
                  {readers.map(r => {
                    const busyBy = r.linkSession && r.linkSession.userId !== me?.id ? r.linkSession.userName || 'otro usuario' : '';
                    return <option key={r.id} value={r.id} disabled={!r.connected || !!busyBy}>{r.name}{!r.connected ? ' (sin conexión)' : busyBy ? ` (en uso por ${busyBy})` : ''}</option>;
                  })}
                </select>
                <select aria-label="Estudiantes" value={cfg.scope} onChange={e => patch({ scope: e.target.value as 'pending' | 'all', currentId: null })} className={sel}>
                  <option value="pending">Solo sin tarjeta</option>
                  <option value="all">Todos los estudiantes</option>
                </select>
              </div>
              <label className="flex items-center gap-2 text-xs text-gray-500 dark:text-gray-400">
                <input type="checkbox" checked={cfg.autoConfirm} onChange={e => patch({ autoConfirm: e.target.checked })} />
                Confirmar automáticamente cuando la tarjeta esté libre (si ya es de otro estudiante siempre se pregunta)
              </label>
              {usable.length === 0 && <p className="text-xs text-red-600">No hay estaciones conectadas. Enciende la estación y espera a que aparezca como conectada en Lectores.</p>}
              <button onClick={start} disabled={busy || !cfg.readerId || !total || !usable.some(r => r.id === cfg.readerId)}
                className="w-full rounded-xl bg-[#F5C400] text-black font-semibold py-3 disabled:opacity-40">Iniciar registro</button>
            </div>
          )}

          {/* Progreso */}
          {total > 0 && (
            <div>
              <div className="flex items-center justify-between text-sm mb-1.5">
                <span className="text-gray-500 dark:text-gray-400">Progreso de vinculación</span>
                <span className="font-semibold">{assigned}/{total}</span>
              </div>
              <div className="h-2 bg-gray-100 dark:bg-gray-800 rounded-full overflow-hidden"><div className="h-full bg-[#F5C400] transition-all" style={{ width: `${pct}%` }} /></div>
            </div>
          )}

          {msg && (
            <p role="status" className={`text-sm rounded-xl px-3 py-2 ${msg.kind === 'ok' ? 'bg-green-50 text-green-800 dark:bg-green-900/30 dark:text-green-300' : msg.kind === 'warn' ? 'bg-amber-50 text-amber-800 dark:bg-amber-900/30 dark:text-amber-300' : 'bg-red-50 text-red-800 dark:bg-red-900/30 dark:text-red-300'}`}>{msg.text}</p>
          )}

          {/* Estudiante actual */}
          {total > 0 && !setup && (current ? (
            <div className="border border-gray-200 dark:border-gray-700 rounded-2xl p-5 text-center space-y-3">
              <div className="w-16 h-16 rounded-full bg-gray-100 dark:bg-[#1f1f1f] mx-auto flex items-center justify-center"><UserRound size={30} className="text-gray-500 dark:text-gray-200" /></div>
              <div>
                <p className="text-2xl font-semibold">{current.firstName} {current.lastName}</p>
                <p className="text-sm text-gray-500 dark:text-gray-400">{current.grade.name} · Sección {current.grade.section}</p>
                {current.rfidUid && !linkedNow.has(current.id) && <p className="text-xs text-amber-600 mt-1">Ya tiene la tarjeta <span className="font-mono">{current.rfidUid}</span>; la nueva la reemplazará</p>}
              </div>

              <ReaderArt state={art} />

              {!running ? (
                <div className="space-y-2">
                  <p className="text-sm text-gray-500 dark:text-gray-400">Registro en pausa.</p>
                  <button onClick={start} disabled={busy || !usable.some(r => r.id === cfg.readerId)} className="rounded-xl bg-[#F5C400] text-black font-semibold px-6 py-2.5 disabled:opacity-40">Continuar</button>
                </div>
              ) : !detected ? (
                <div>
                  <p className="font-semibold">Esperando tarjeta RFID…</p>
                  <p className="text-sm text-gray-500 dark:text-gray-400">Acerca el carnet al lector.</p>
                </div>
              ) : conflict ? (
                <div className="space-y-3">
                  <p className="flex items-center justify-center gap-1.5 font-semibold text-amber-600"><AlertTriangle size={16} /> Tarjeta en uso</p>
                  <p className="text-sm">La tarjeta <span className="font-mono">{session?.detectedUid}</span> ya pertenece a <b>{av?.holder?.name}</b>{av?.holder?.studentCode ? ` (${av.holder.studentCode})` : ''}.</p>
                  <div className="flex flex-wrap justify-center gap-2">
                    <button onClick={discard} className="px-4 py-2 border border-gray-200 dark:border-gray-600 rounded-xl text-sm">Usar otra tarjeta</button>
                    {REASSIGNERS.includes(me?.role || '') && (
                      <button disabled={busy} onClick={() => { if (confirm(`¿Quitar la tarjeta a ${av?.holder?.name} y asignarla a ${current.firstName} ${current.lastName}? Queda registrado en el historial.`)) confirmCard(true); }}
                        className="px-4 py-2 bg-amber-600 text-white rounded-xl text-sm">Reasignar (queda registrado)</button>
                    )}
                  </div>
                  {!REASSIGNERS.includes(me?.role || '') && <p className="text-xs text-gray-500">Solo Administración, Dirección o Coordinación pueden reasignar tarjetas.</p>}
                </div>
              ) : (
                <div className="space-y-3">
                  <p className="flex items-center justify-center gap-1.5 font-semibold text-green-600"><CheckCircle2 size={16} /> Tarjeta detectada <span className="font-mono font-normal">{session?.detectedUid}</span></p>
                  <div className="flex flex-wrap justify-center gap-2">
                    <button onClick={discard} className="px-4 py-2 border border-gray-200 dark:border-gray-600 rounded-xl text-sm flex items-center gap-1"><RotateCcw size={13} /> Cambiar tarjeta</button>
                    <button disabled={busy} onClick={() => confirmCard(false)} className="px-5 py-2 bg-[#F5C400] text-black font-semibold rounded-xl text-sm">{busy ? 'Guardando…' : `Asignar a ${current.firstName}`}</button>
                  </div>
                </div>
              )}

              <button onClick={skip} className="inline-flex items-center gap-1 text-sm font-medium hover:underline">Saltar estudiante <ChevronRight size={16} /></button>
            </div>
          ) : (
            <div className="border border-gray-200 dark:border-gray-700 rounded-2xl p-6 text-center">
              <CheckCircle2 className="mx-auto text-green-500 mb-2" size={30} />
              <p className="font-semibold">{total - assigned === 0 ? 'Todo el grupo tiene tarjeta.' : 'No quedan estudiantes pendientes por recorrer.'}</p>
              {cfg.skipped.length > 0 && <button onClick={() => patch({ skipped: [], currentId: nextPending(null, students, new Set())?.id || null })} className="mt-2 text-sm underline">Volver a los {cfg.skipped.length} saltados</button>}
            </div>
          ))}

          {/* Acciones secundarias */}
          {!setup && (
            <div className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1 text-xs text-gray-500 dark:text-gray-400">
              <button onClick={prev} className="flex items-center gap-0.5 hover:text-gray-900 dark:hover:text-white"><ChevronLeft size={13} /> Anterior</button>
              <button onClick={() => setShowManual(v => !v)} className="hover:text-gray-900 dark:hover:text-white">UID manual</button>
              {running && <button onClick={pause} disabled={busy} className="hover:text-gray-900 dark:hover:text-white">Pausar</button>}
              <button onClick={finish} disabled={busy} className="hover:text-gray-900 dark:hover:text-white">Finalizar</button>
              {running && <span>{reader?.name} · {Math.floor(left / 60)}:{String(left % 60).padStart(2, '0')}</span>}
              <label className="flex items-center gap-1"><input type="checkbox" checked={cfg.autoConfirm} onChange={e => patch({ autoConfirm: e.target.checked })} /> Confirmar automáticamente</label>
            </div>
          )}
          {!setup && showManual && current && (
            <div className="flex gap-2">
              <input value={manualUid} onChange={e => setManualUid(e.target.value)} placeholder="Ej. D0CB8A5F" className="flex-1 font-mono border border-gray-200 dark:border-gray-700 dark:bg-gray-800 rounded-xl px-3 py-2 text-sm" />
              <button onClick={assignManual} disabled={busy || !manualUid.trim()} className="px-4 py-2 bg-black dark:bg-white dark:text-black text-white rounded-xl text-sm disabled:opacity-40">Asignar</button>
            </div>
          )}
          {running && <p className="text-[11px] text-center text-amber-600">Mientras el registro esté activo, esta estación no registra asistencia.</p>}

          {/* Lista del grupo */}
          {total > 0 && (
            <div className="pt-1">
              {total > 8 && (
                <div className="relative mb-2">
                  <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
                  <input value={query} onChange={e => setQuery(e.target.value)} placeholder="Buscar estudiante…" className="w-full pl-8 pr-3 py-2 border border-gray-200 dark:border-gray-700 dark:bg-gray-800 rounded-xl text-sm" />
                </div>
              )}
              <ul className="max-h-[45vh] overflow-auto">
                {visibleList.map(s => {
                  const st = statusOf(s);
                  const on = s.id === current?.id;
                  return (
                    <li key={s.id}>
                      <button onClick={() => goTo(s.id)} className={`w-full flex items-center justify-between gap-2 px-2 py-2.5 rounded-lg text-left text-sm ${on ? 'bg-[#F5C400]/15' : 'hover:bg-gray-50 dark:hover:bg-white/5'}`}>
                        <span className="flex items-center gap-2.5 min-w-0">
                          {st === 'Vinculado' ? <CheckCircle2 size={17} className="text-green-500 shrink-0" /> : <Circle size={17} className={`shrink-0 ${st === 'Saltado' ? 'text-amber-500' : 'text-gray-300 dark:text-gray-500 fill-current'}`} />}
                          <span className="truncate">{s.firstName} {s.lastName}</span>
                        </span>
                        <span className={`text-sm shrink-0 ${st === 'Saltado' ? 'text-amber-600' : 'text-gray-500 dark:text-gray-400'}`}>{st}</span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
          {cfg.gradeName && cfg.section && !loadingList && total === 0 && <p className="text-sm text-gray-500">Este grupo no tiene estudiantes activos.</p>}
        </div>
      </div>
    </div>
  );
}

export default function QuickLinkPage() { return <Suspense><QuickLink /></Suspense>; }
