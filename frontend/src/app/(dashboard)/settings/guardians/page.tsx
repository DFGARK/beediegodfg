'use client';
import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { ArrowLeft, Plus, Search, Upload, Link2, Mail, Power, Pencil, Copy, X, ShieldAlert } from 'lucide-react';
import api from '@/lib/axios';
import Modal from '@/components/ui/Modal';
import { useAuthStore } from '@/store/authStore';
import { downloadFile } from '@/lib/download';
import { Student } from '@/types';

type State = 'ACTIVE' | 'INVITED' | 'INVITE_EXPIRED' | 'DISABLED';
interface G {
  id: string; email: string; firstName: string; lastName?: string | null; phone?: string | null; isDemo: boolean; state: State; lastLoginAt?: string | null;
  preferences: { push: boolean; email: boolean; whatsapp: boolean; whatsappConsent: boolean };
  students: { id: string; name: string; studentCode: string; grade: string; isActive: boolean; relationship?: string | null }[];
}
interface Mod { serverAllows: boolean; schoolEnabled: boolean; active: boolean; guardians: number }
interface Stats {
  month: string; live: boolean; byChannel: Record<string, Record<string, number>>;
  providers: Record<string, { configured: boolean; pricePerMessageUsd: number | null }>;
  projection: { students: number; schoolDays: number; checkInsPerChannel: number; allThreeChannels: number; monthlyUsd: Record<string, number | null> };
}
const STATE: Record<State, { l: string; c: string }> = {
  ACTIVE: { l: 'Activa', c: 'bg-green-100 text-green-800' }, INVITED: { l: 'Invitado', c: 'bg-yellow-100 text-yellow-800' },
  INVITE_EXPIRED: { l: 'Invitación vencida', c: 'bg-orange-100 text-orange-800' }, DISABLED: { l: 'Desactivada', c: 'bg-gray-100 text-gray-500' },
};
const err = (e: unknown, f: string) => (e as { response?: { data?: { error?: string } } })?.response?.data?.error || f;
const inputCls = 'w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-1 focus:ring-gray-300';

function StudentPicker({ onPick, exclude = [] }: { onPick: (s: Student) => void; exclude?: string[] }) {
  const [q, setQ] = useState('');
  const [res, setRes] = useState<Student[]>([]);
  useEffect(() => {
    if (q.trim().length < 2) { setRes([]); return; }
    const t = setTimeout(() => api.get<Student[]>('/students', { params: { search: q, isActive: 'true', limit: 8 } }).then(r => setRes(r.data)).catch(() => setRes([])), 250);
    return () => clearTimeout(t);
  }, [q]);
  return (
    <div className="relative">
      <input value={q} onChange={e => setQ(e.target.value)} placeholder="Buscar estudiante por nombre o código…" className={inputCls} />
      {res.length > 0 && (
        <ul className="absolute z-10 left-0 right-0 mt-1 bg-white border border-gray-200 rounded-lg shadow-lg max-h-56 overflow-auto">
          {res.filter(s => !exclude.includes(s.id)).map(s => (
            <li key={s.id}><button type="button" onClick={() => { onPick(s); setQ(''); setRes([]); }} className="w-full text-left px-3 py-2 text-sm hover:bg-gray-50">
              {s.lastName}, {s.firstName} <span className="text-xs text-gray-400">{s.studentCode} · {s.grade.name} {s.grade.section}</span></button></li>
          ))}
        </ul>
      )}
    </div>
  );
}

export default function GuardiansPage() {
  const role = useAuthStore(s => s.user?.role) || '';
  const canManage = ['ADMIN', 'DIRECTOR', 'SECRETARY'].includes(role);
  const canAdmin = ['ADMIN', 'DIRECTOR'].includes(role);
  const [mod, setMod] = useState<Mod | null>(null);
  const [stats, setStats] = useState<Stats | null>(null);
  const [list, setList] = useState<G[] | null>(null);
  const [search, setSearch] = useState('');
  const [notice, setNotice] = useState<{ ok: boolean; t: string } | null>(null);
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<G | null>(null);
  const [linking, setLinking] = useState<G | null>(null);
  const [invite, setInvite] = useState<{ g: G; token: string; kind: string; expiresAt: string } | null>(null);
  const [importing, setImporting] = useState(false);

  const load = useCallback(async () => {
    try { setList((await api.get<G[]>('/guardians', { params: search.trim() ? { search } : {} })).data); } catch (e) { setNotice({ ok: false, t: err(e, 'No se pudo cargar.') }); }
  }, [search]);
  useEffect(() => { if (!canManage) return; const t = setTimeout(load, 250); return () => clearTimeout(t); }, [load, canManage]);
  useEffect(() => {
    if (!canManage) return;
    api.get<Mod>('/guardians/module').then(r => setMod(r.data)).catch(() => {});
    if (canAdmin) api.get<Stats>('/guardians/notifications/stats').then(r => setStats(r.data)).catch(() => {});
  }, [canManage, canAdmin]);

  if (!canManage) return <div className="p-6 text-sm text-gray-500">Solo Administración, Dirección o Secretaría administran padres y encargados.</div>;

  const toggleModule = async () => {
    if (!mod) return;
    const next = !mod.schoolEnabled;
    if (next && !confirm('¿Encender ATTENDVO Family para el colegio? Los encargados con cuenta activa podrán entrar.')) return;
    try { setMod((await api.put<Mod>('/guardians/module', { enabled: next })).data); } catch (e) { setNotice({ ok: false, t: err(e, 'No se pudo cambiar.') }); }
  };
  const setActive = async (g: G, active: boolean) => {
    if (!active && !confirm(`¿Desactivar la cuenta de ${g.firstName}? Se cierran sus sesiones de inmediato.`)) return;
    try { await api.post(`/guardians/${g.id}/status`, { active }); load(); } catch (e) { setNotice({ ok: false, t: err(e, 'No se pudo cambiar.') }); }
  };
  const genInvite = async (g: G) => {
    try { const { data } = await api.post(`/guardians/${g.id}/invite`); setInvite({ g, ...data }); load(); } catch (e) { setNotice({ ok: false, t: err(e, 'No se pudo generar.') }); }
  };
  const origin = typeof window !== 'undefined' ? window.location.origin : '';

  return (
    <div className="p-4 sm:p-6 space-y-5">
      <div className="flex items-start justify-between gap-3">
        <div>
          <Link href="/settings" className="text-xs text-gray-400 hover:text-gray-600 flex items-center gap-1"><ArrowLeft size={12} /> Configuración</Link>
          <h1 className="text-xl font-medium text-gray-900">Padres y encargados</h1>
          <p className="text-sm text-gray-400">ATTENDVO Family · {mod ? `${mod.guardians} encargados registrados` : ''}</p>
        </div>
        <div className="flex gap-2 shrink-0">
          <button onClick={() => setImporting(true)} className="flex items-center gap-2 border border-gray-200 bg-white rounded-lg px-3 py-2 text-sm hover:bg-gray-50"><Upload size={15} /> <span className="hidden sm:inline">Importar</span></button>
          <button onClick={() => setCreating(true)} className="flex items-center gap-2 bg-black text-white rounded-lg px-3 py-2 text-sm"><Plus size={15} /> <span className="hidden sm:inline">Nuevo encargado</span></button>
        </div>
      </div>

      {notice && <p role="status" className={`text-sm rounded-lg p-3 border ${notice.ok ? 'bg-green-50 border-green-100 text-green-800' : 'bg-red-50 border-red-100 text-red-800'}`}>{notice.t}</p>}

      {mod && (
        <div className="bg-white border border-gray-200 rounded-lg p-4 flex flex-wrap items-center justify-between gap-3 text-sm">
          <div className="space-y-1">
            <p className="font-medium text-gray-900">Portal de padres: {mod.active ? <span className="text-green-700">encendido</span> : <span className="text-gray-500">apagado</span>}</p>
            <p className="text-xs text-gray-500">Servidor: {mod.serverAllows ? 'permitido' : 'bloqueado (falta FAMILY_ENABLED=true en el servidor)'} · Colegio: {mod.schoolEnabled ? 'encendido' : 'apagado'}</p>
            <p className="text-xs text-gray-500">Entrada para padres: <span className="font-mono">{origin}/family/login</span></p>
          </div>
          {canAdmin && <button onClick={toggleModule} className={`flex items-center gap-2 rounded-lg px-3 py-2 text-sm ${mod.schoolEnabled ? 'border border-gray-200' : 'bg-[#F5C400] text-black font-medium'}`}><Power size={14} /> {mod.schoolEnabled ? 'Apagar para el colegio' : 'Encender para el colegio'}</button>}
          {!mod.serverAllows && <p className="w-full flex items-center gap-2 text-xs text-amber-800 bg-amber-50 rounded-lg p-2"><ShieldAlert size={14} /> Aunque lo enciendas aquí, nadie podrá entrar hasta que se autorice en el servidor.</p>}
        </div>
      )}

      {stats && (
        <div className="bg-white border border-gray-200 rounded-lg p-4 text-sm space-y-3">
          <p className="font-medium text-gray-900">Notificaciones · {stats.month} {stats.live ? '' : <span className="text-xs font-normal text-amber-700">(envíos reales apagados)</span>}</p>
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="text-gray-500"><tr><th className="text-left py-1">Canal</th><th>Enviados</th><th>Pendientes</th><th>Fallidos</th><th>Sin proveedor</th><th className="text-left pl-3">Proveedor</th><th className="text-right">Costo est./mes*</th></tr></thead>
              <tbody className="divide-y divide-gray-50">
                {(['INAPP', 'PUSH', 'EMAIL', 'WHATSAPP'] as const).map(ch => (
                  <tr key={ch}>
                    <td className="py-1.5">{{ INAPP: 'En la app', PUSH: 'PWA (push)', EMAIL: 'Correo', WHATSAPP: 'WhatsApp' }[ch]}</td>
                    <td className="text-center">{stats.byChannel[ch]?.SENT ?? 0}</td><td className="text-center">{stats.byChannel[ch]?.PENDING ?? 0}</td>
                    <td className="text-center">{stats.byChannel[ch]?.FAILED ?? 0}</td><td className="text-center">{stats.byChannel[ch]?.DISABLED ?? 0}</td>
                    <td className="pl-3">{ch === 'INAPP' ? '—' : stats.providers[ch]?.configured ? 'Configurado' : 'No configurado'}</td>
                    <td className="text-right">{ch === 'INAPP' || ch === 'PUSH' ? '$0' : stats.projection.monthlyUsd[ch] == null ? 'precio sin definir' : `$${stats.projection.monthlyUsd[ch]}`}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="text-xs text-gray-500">*Proyección solo de avisos de ingreso: {stats.projection.students} estudiantes × {stats.projection.schoolDays} días = {stats.projection.checkInsPerChannel.toLocaleString('es-GT')} por canal ({stats.projection.allThreeChannels.toLocaleString('es-GT')} con los tres canales externos), con un encargado por estudiante.</p>
        </div>
      )}

      <div className="relative">
        <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
        <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Buscar por nombre, correo o teléfono…" className="w-full pl-9 pr-3 py-2 border border-gray-200 rounded-lg text-sm" />
      </div>

      <div className="bg-white rounded-lg border border-gray-200 divide-y divide-gray-100">
        {list === null && <p className="p-6 text-center text-sm text-gray-400">Cargando…</p>}
        {list && list.length === 0 && <p className="p-6 text-center text-sm text-gray-400">Sin encargados todavía.</p>}
        {list && list.map(g => (
          <div key={g.id} className="p-4 flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 space-y-1">
              <p className="text-sm font-medium text-gray-900">{g.firstName} {g.lastName || ''} <span className={`ml-1 text-[11px] px-2 py-0.5 rounded-full ${STATE[g.state].c}`}>{STATE[g.state].l}</span>{g.isDemo && <span className="ml-1 text-[11px] px-2 py-0.5 rounded-full bg-[#F5C400]/20">Demo</span>}</p>
              <p className="text-xs text-gray-500">{g.email}{g.phone ? ` · ${g.phone}` : ''}</p>
              <div className="flex flex-wrap gap-1.5">
                {g.students.length === 0 && <span className="text-xs text-amber-700">Sin estudiantes vinculados</span>}
                {g.students.map(s => <span key={s.id} className="text-[11px] bg-gray-100 text-gray-700 rounded px-2 py-0.5">{s.name} · {s.grade}{s.relationship ? ` · ${s.relationship}` : ''}</span>)}
              </div>
            </div>
            <div className="flex flex-wrap gap-1.5 text-xs">
              <button onClick={() => setEditing(g)} className="flex items-center gap-1 border border-gray-200 rounded-lg px-2.5 py-1.5 hover:bg-gray-50"><Pencil size={12} /> Editar</button>
              <button onClick={() => setLinking(g)} className="flex items-center gap-1 border border-gray-200 rounded-lg px-2.5 py-1.5 hover:bg-gray-50"><Link2 size={12} /> Estudiantes</button>
              {g.state !== 'DISABLED' && <button onClick={() => genInvite(g)} className="flex items-center gap-1 border border-gray-200 rounded-lg px-2.5 py-1.5 hover:bg-gray-50"><Mail size={12} /> {g.state === 'ACTIVE' ? 'Enlace de contraseña' : 'Invitación'}</button>}
              <button onClick={() => setActive(g, g.state === 'DISABLED')} className={`flex items-center gap-1 rounded-lg px-2.5 py-1.5 ${g.state === 'DISABLED' ? 'border border-gray-200' : 'text-red-600 hover:bg-red-50'}`}><Power size={12} /> {g.state === 'DISABLED' ? 'Activar' : 'Desactivar'}</button>
            </div>
          </div>
        ))}
      </div>

      {creating && <CreateModal onClose={() => setCreating(false)} onDone={(g, inv) => { setCreating(false); setInvite({ g, ...inv }); load(); }} />}
      {editing && <EditModal g={editing} onClose={() => setEditing(null)} onDone={() => { setEditing(null); load(); }} />}
      {linking && <LinkModal g={linking} onClose={() => { setLinking(null); load(); }} />}
      {importing && <ImportModal onClose={() => { setImporting(false); load(); }} />}
      <Modal open={!!invite} onClose={() => setInvite(null)} title={invite?.kind === 'reset' ? 'Enlace para nueva contraseña' : 'Invitación a ATTENDVO Family'} size="md">
        {invite && (() => {
          const url = `${origin}/family/${invite.kind === 'reset' ? 'reset' : 'activate'}?token=${invite.token}`;
          return (
            <div className="space-y-3 text-sm">
              <p>Entrega este enlace a <b>{invite.g.firstName} {invite.g.lastName || ''}</b> ({invite.g.email}). Vence el {new Date(invite.expiresAt).toLocaleString('es-GT')}.</p>
              <div className="flex gap-2"><input readOnly value={url} className={`${inputCls} font-mono text-xs`} onFocus={e => e.target.select()} />
                <button onClick={() => navigator.clipboard?.writeText(url)} className="flex items-center gap-1 border border-gray-200 rounded-lg px-3"><Copy size={14} /> Copiar</button></div>
              <p className="text-xs text-amber-800 bg-amber-50 rounded-lg p-2">Se muestra una sola vez. El envío automático por correo está apagado hasta que se autorice el proveedor.</p>
            </div>
          );
        })()}
      </Modal>
    </div>
  );
}

function CreateModal({ onClose, onDone }: { onClose: () => void; onDone: (g: G, inv: { token: string; kind: string; expiresAt: string }) => void }) {
  const [f, setF] = useState({ firstName: '', lastName: '', email: '', phone: '', relationship: '' });
  const [kids, setKids] = useState<Student[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true); setError('');
    try { const { data } = await api.post('/guardians', { ...f, studentIds: kids.map(k => k.id) }); onDone(data.guardian, data.invite); }
    catch (e) { setError(err(e, 'No se pudo crear.')); }
    setBusy(false);
  };
  return (
    <Modal open onClose={onClose} title="Nuevo encargado" size="md">
      <div className="space-y-3 text-sm">
        <div className="grid grid-cols-2 gap-3">
          <input placeholder="Nombre *" value={f.firstName} onChange={e => setF({ ...f, firstName: e.target.value })} className={inputCls} />
          <input placeholder="Apellidos" value={f.lastName} onChange={e => setF({ ...f, lastName: e.target.value })} className={inputCls} />
          <input placeholder="Correo *" type="email" value={f.email} onChange={e => setF({ ...f, email: e.target.value })} className={inputCls} />
          <input placeholder="Teléfono (+502…)" value={f.phone} onChange={e => setF({ ...f, phone: e.target.value })} className={inputCls} />
          <input placeholder="Parentesco (Madre, Padre, Tutor…)" value={f.relationship} onChange={e => setF({ ...f, relationship: e.target.value })} className={`${inputCls} col-span-2`} />
        </div>
        <div className="space-y-2">
          <p className="text-xs font-medium text-gray-700">Estudiantes que podrá consultar</p>
          <StudentPicker onPick={s => setKids(k => (k.some(x => x.id === s.id) ? k : [...k, s]))} exclude={kids.map(k => k.id)} />
          <div className="flex flex-wrap gap-1.5">{kids.map(k => <span key={k.id} className="flex items-center gap-1 text-xs bg-gray-100 rounded px-2 py-1">{k.firstName} {k.lastName}<button onClick={() => setKids(x => x.filter(y => y.id !== k.id))} aria-label="Quitar"><X size={12} /></button></span>)}</div>
        </div>
        {error && <p role="alert" className="text-red-700">{error}</p>}
        <div className="flex justify-end gap-2"><button onClick={onClose} className="px-4 py-2 text-gray-600">Cancelar</button><button onClick={save} disabled={busy || !f.firstName || !f.email} className="px-4 py-2 bg-black text-white rounded-lg disabled:opacity-40">Crear e invitar</button></div>
      </div>
    </Modal>
  );
}

function EditModal({ g, onClose, onDone }: { g: G; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ firstName: g.firstName, lastName: g.lastName || '', email: g.email, phone: g.phone || '', notifyPush: g.preferences.push, notifyEmail: g.preferences.email, notifyWhatsapp: g.preferences.whatsapp });
  const [error, setError] = useState('');
  const save = async () => { try { await api.put(`/guardians/${g.id}`, f); onDone(); } catch (e) { setError(err(e, 'No se pudo guardar.')); } };
  const chk = (k: 'notifyPush' | 'notifyEmail' | 'notifyWhatsapp', label: string, disabled = false) => (
    <label className={`flex items-center gap-2 ${disabled ? 'opacity-50' : ''}`}><input type="checkbox" disabled={disabled} checked={f[k]} onChange={e => setF({ ...f, [k]: e.target.checked })} /> {label}</label>
  );
  return (
    <Modal open onClose={onClose} title="Editar encargado" size="md">
      <div className="space-y-3 text-sm">
        <div className="grid grid-cols-2 gap-3">
          <input value={f.firstName} onChange={e => setF({ ...f, firstName: e.target.value })} className={inputCls} />
          <input value={f.lastName} onChange={e => setF({ ...f, lastName: e.target.value })} className={inputCls} />
          <input value={f.email} onChange={e => setF({ ...f, email: e.target.value })} className={inputCls} />
          <input value={f.phone} onChange={e => setF({ ...f, phone: e.target.value })} placeholder="+502…" className={inputCls} />
        </div>
        <div className="space-y-1.5"><p className="text-xs font-medium text-gray-700">Preferencias de comunicación</p>
          {chk('notifyPush', 'Notificaciones en el teléfono (PWA)')}{chk('notifyEmail', 'Correo electrónico')}
          {chk('notifyWhatsapp', g.preferences.whatsappConsent ? 'WhatsApp' : 'WhatsApp (el encargado debe aceptarlo desde su perfil)', !g.preferences.whatsappConsent)}
          <p className="text-xs text-gray-400">Si cambias el teléfono, se pide de nuevo el consentimiento de WhatsApp.</p></div>
        {error && <p role="alert" className="text-red-700">{error}</p>}
        <div className="flex justify-end gap-2"><button onClick={onClose} className="px-4 py-2 text-gray-600">Cancelar</button><button onClick={save} className="px-4 py-2 bg-black text-white rounded-lg">Guardar</button></div>
      </div>
    </Modal>
  );
}

function LinkModal({ g, onClose }: { g: G; onClose: () => void }) {
  const [cur, setCur] = useState(g);
  const [rel, setRel] = useState('');
  const [error, setError] = useState('');
  const add = async (s: Student) => { try { setCur((await api.post<G>(`/guardians/${g.id}/students`, { studentId: s.id, relationship: rel })).data); } catch (e) { setError(err(e, 'No se pudo vincular.')); } };
  const remove = async (sid: string, name: string) => {
    if (!confirm(`¿Quitar el acceso de ${g.firstName} a ${name}? Dejará de ver su información de inmediato.`)) return;
    try { setCur((await api.delete<G>(`/guardians/${g.id}/students/${sid}`)).data); } catch (e) { setError(err(e, 'No se pudo quitar.')); }
  };
  const ids = useMemo(() => cur.students.map(s => s.id), [cur]);
  return (
    <Modal open onClose={onClose} title={`Estudiantes de ${g.firstName}`} size="md">
      <div className="space-y-3 text-sm">
        <ul className="divide-y divide-gray-100 border border-gray-100 rounded-lg">
          {cur.students.length === 0 && <li className="p-3 text-gray-400">Sin estudiantes.</li>}
          {cur.students.map(s => <li key={s.id} className="p-3 flex justify-between gap-2"><span>{s.name} <span className="text-xs text-gray-400">{s.studentCode} · {s.grade}{s.relationship ? ` · ${s.relationship}` : ''}</span></span><button onClick={() => remove(s.id, s.name)} className="text-xs text-red-600">Quitar</button></li>)}
        </ul>
        <input value={rel} onChange={e => setRel(e.target.value)} placeholder="Parentesco para el nuevo vínculo (opcional)" className={inputCls} />
        <StudentPicker onPick={add} exclude={ids} />
        <p className="text-xs text-gray-400">Solo el colegio puede vincular estudiantes. El encargado no puede agregarlos por código ni por nombre.</p>
        {error && <p role="alert" className="text-red-700">{error}</p>}
      </div>
    </Modal>
  );
}

function ImportModal({ onClose }: { onClose: () => void }) {
  type Row = { row: number; email: string; firstName: string; lastName: string; phone: string; relationship: string; studentCode: string; status: string; errors: string[]; studentName: string | null };
  const [rows, setRows] = useState<Row[] | null>(null);
  const [sum, setSum] = useState<{ total: number; new: number; existing: number; errors: number } | null>(null);
  const [result, setResult] = useState<{ guardiansCreated: number; linksCreated: number; failed: { row: number; error: string }[] } | null>(null);
  const [error, setError] = useState('');
  const upload = async (file?: File) => {
    if (!file) return; setError('');
    const b64 = await new Promise<string>(ok => { const r = new FileReader(); r.onload = () => ok(String(r.result).split(',')[1]); r.readAsDataURL(file); });
    try { const { data } = await api.post('/guardians/import/analyze', { fileBase64: b64 }); setRows(data.rows); setSum(data.summary); } catch (e) { setError(err(e, 'No se pudo leer.')); }
  };
  const commit = async () => { try { setResult((await api.post('/guardians/import/commit', { rows: (rows || []).filter(r => r.status !== 'error') })).data); } catch (e) { setError(err(e, 'No se pudo importar.')); } };
  return (
    <Modal open onClose={onClose} title="Importar encargados" size="lg">
      <div className="space-y-3 text-sm">
        {!rows && <>
          <p className="text-gray-600">Una fila por cada hijo (Correo, Nombre, Apellidos, Teléfono, Parentesco, Código estudiante). Después genera la invitación de cada encargado.</p>
          <div className="flex gap-2">
            <button onClick={() => downloadFile('/guardians/import/template', {}, 'ATTENDVO_Plantilla_Encargados.xlsx').catch(e => setError(e.message))} className="border border-gray-200 rounded-lg px-3 py-2">Descargar plantilla</button>
            <label className="bg-black text-white rounded-lg px-3 py-2 cursor-pointer">Subir .xlsx<input type="file" accept=".xlsx" className="hidden" onChange={e => upload(e.target.files?.[0])} /></label>
          </div>
        </>}
        {rows && sum && !result && <>
          <p>{sum.total} filas · {sum.new} encargados nuevos · {sum.existing} existentes · <span className={sum.errors ? 'text-red-700' : ''}>{sum.errors} con error</span></p>
          <div className="max-h-72 overflow-auto border border-gray-100 rounded-lg">
            <table className="w-full text-xs"><tbody className="divide-y divide-gray-50">{rows.map(r => (
              <tr key={r.row}><td className="p-2 text-gray-400">{r.row}</td><td className="p-2">{r.email}</td><td className="p-2">{r.firstName} {r.lastName}</td><td className="p-2">{r.studentName || r.studentCode}</td>
                <td className="p-2">{r.status === 'error' ? <span className="text-red-700">{r.errors.join('; ')}</span> : r.status === 'new' ? 'Nuevo' : 'Existente'}</td></tr>))}</tbody></table>
          </div>
          <div className="flex justify-end"><button onClick={commit} disabled={sum.total === sum.errors} className="px-4 py-2 bg-black text-white rounded-lg disabled:opacity-40">Importar {sum.total - sum.errors} vínculos</button></div>
        </>}
        {result && <p className="text-green-800">Listo: {result.guardiansCreated} encargados creados, {result.linksCreated} vínculos. {result.failed.length ? `${result.failed.length} filas no se importaron.` : ''}</p>}
        {error && <p role="alert" className="text-red-700">{error}</p>}
      </div>
    </Modal>
  );
}
