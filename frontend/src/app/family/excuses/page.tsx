'use client';
import { Suspense, useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { Plus, X } from 'lucide-react';
import familyApi, { familyError } from '@/lib/familyApi';
import { useFamilyStore } from '@/store/familyStore';
import { fmtDate, useCurrentChild } from '../ui';

interface Ex { id: string; studentId: string; studentName: string; type: string; reason: string; description: string | null; dateFrom: string | null; dateTo: string | null; status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'NEEDS_INFO'; reviewNote: string | null; createdAt: string }
const TYPES = [{ v: 'MEDICAL', l: 'Médica' }, { v: 'FAMILY', l: 'Familiar' }, { v: 'OFFICIAL', l: 'Oficial' }, { v: 'OTHER', l: 'Otra' }];
const ST = {
  PENDING: { l: 'Pendiente', c: 'bg-amber-100 text-amber-900' }, APPROVED: { l: 'Aprobada', c: 'bg-emerald-100 text-emerald-900' },
  REJECTED: { l: 'Rechazada', c: 'bg-rose-100 text-rose-900' }, NEEDS_INFO: { l: 'Requiere información', c: 'bg-orange-100 text-orange-900' },
};
const iso = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
const addDays = (n: number) => iso(new Date(Date.now() + n * 86400000));

function ExcusesInner() {
  const kids = useFamilyStore(s => s.children);
  const current = useCurrentChild();
  const askNew = useSearchParams().get('new') === '1';
  const [list, setList] = useState<Ex[] | null>(null);
  const [open, setOpen] = useState(askNew);
  const [form, setForm] = useState({ studentId: '', dateFrom: addDays(1), dateTo: addDays(1), type: 'MEDICAL', reason: '', description: '' });
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; t: string } | null>(null);
  const [reply, setReply] = useState<Record<string, string>>({});

  const load = useCallback(() => familyApi.get<Ex[]>('/excuses').then(r => setList(r.data)).catch(() => setList([])), []);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { if (current) setForm(f => ({ ...f, studentId: f.studentId || current.id })); }, [current]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setBusy(true); setMsg(null);
    try {
      await familyApi.post('/excuses', { ...form, dateTo: form.dateTo || form.dateFrom });
      setMsg({ ok: true, t: 'Solicitud enviada. Coordinación la revisará; la asistencia no cambia hasta que la apruebe.' });
      setOpen(false); setForm(f => ({ ...f, reason: '', description: '' })); load();
    } catch (err) { setMsg({ ok: false, t: familyError(err, 'No se pudo enviar.') }); }
    setBusy(false);
  };
  const respond = async (id: string) => {
    try { await familyApi.post(`/excuses/${id}/respond`, { message: reply[id] || '' }); setReply(r => ({ ...r, [id]: '' })); setMsg({ ok: true, t: 'Respuesta enviada a Coordinación.' }); load(); }
    catch (err) { setMsg({ ok: false, t: familyError(err, 'No se pudo enviar.') }); }
  };
  const range = (e: Ex) => (!e.dateFrom ? '' : e.dateFrom === e.dateTo ? fmtDate(e.dateFrom) : `${fmtDate(e.dateFrom)} al ${fmtDate(e.dateTo || e.dateFrom)}`);
  const input = 'w-full rounded-xl border border-gray-200 px-3 py-2.5 text-base focus:outline-none focus:ring-2 focus:ring-[#F5C400]';

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-semibold tracking-tight">Excusas</h1>
        {!open && <button onClick={() => setOpen(true)} className="flex items-center gap-1.5 rounded-full bg-[#F5C400] px-4 py-2 font-semibold text-sm"><Plus size={16} /> Solicitar</button>}
      </div>
      {msg && <p role="status" className={`text-sm rounded-xl p-3 ${msg.ok ? 'bg-emerald-50 text-emerald-900' : 'bg-rose-50 text-rose-800'}`}>{msg.t}</p>}

      {open && (
        <form onSubmit={submit} className="bg-white rounded-3xl border border-gray-100 p-5 space-y-3">
          <div className="flex items-center justify-between"><h2 className="font-semibold">Nueva solicitud</h2><button type="button" onClick={() => setOpen(false)} aria-label="Cerrar"><X size={18} /></button></div>
          {kids.length > 1 && (
            <label className="block space-y-1"><span className="text-sm text-gray-600">Estudiante</span>
              <select value={form.studentId} onChange={e => setForm({ ...form, studentId: e.target.value })} className={input}>{kids.map(k => <option key={k.id} value={k.id}>{k.firstName} {k.lastName}</option>)}</select>
            </label>
          )}
          <div className="grid grid-cols-2 gap-3">
            <label className="space-y-1"><span className="text-sm text-gray-600">Desde</span><input type="date" required min={addDays(-30)} max={addDays(90)} value={form.dateFrom} onChange={e => setForm({ ...form, dateFrom: e.target.value, dateTo: form.dateTo < e.target.value ? e.target.value : form.dateTo })} className={input} /></label>
            <label className="space-y-1"><span className="text-sm text-gray-600">Hasta</span><input type="date" required min={form.dateFrom} max={addDays(90)} value={form.dateTo} onChange={e => setForm({ ...form, dateTo: e.target.value })} className={input} /></label>
          </div>
          <label className="block space-y-1"><span className="text-sm text-gray-600">Tipo</span>
            <select value={form.type} onChange={e => setForm({ ...form, type: e.target.value })} className={input}>{TYPES.map(t => <option key={t.v} value={t.v}>{t.l}</option>)}</select>
          </label>
          <label className="block space-y-1"><span className="text-sm text-gray-600">Motivo</span><input required minLength={3} maxLength={200} value={form.reason} onChange={e => setForm({ ...form, reason: e.target.value })} placeholder="Ej. Cita médica" className={input} /></label>
          <label className="block space-y-1"><span className="text-sm text-gray-600">Detalle (opcional)</span><textarea maxLength={1000} rows={3} value={form.description} onChange={e => setForm({ ...form, description: e.target.value })} className={input} /></label>
          <p className="text-xs text-gray-500">Puedes enviarla con anticipación. Solo Coordinación la aprueba o rechaza. No se piden documentos en esta versión.</p>
          <button disabled={busy} className="w-full rounded-xl bg-black text-white font-semibold py-3 disabled:opacity-50">{busy ? 'Enviando…' : 'Enviar solicitud'}</button>
        </form>
      )}

      <div className="space-y-3">
        {list === null && <div className="h-24 rounded-3xl bg-white border border-gray-100 animate-pulse" />}
        {list && list.length === 0 && <p className="text-sm text-gray-500 text-center py-8">Aún no hay solicitudes.</p>}
        {list && list.map(e => (
          <article key={e.id} className="bg-white rounded-3xl border border-gray-100 p-4 space-y-2">
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="font-medium">{e.reason}</p>
                <p className="text-xs text-gray-500">{kids.length > 1 ? `${e.studentName} · ` : ''}{range(e)} · {TYPES.find(t => t.v === e.type)?.l || e.type}</p>
              </div>
              <span className={`shrink-0 text-xs font-medium px-2.5 py-1 rounded-full ${ST[e.status].c}`}>{ST[e.status].l}</span>
            </div>
            {e.reviewNote && e.status !== 'PENDING' && <p className="text-sm text-gray-700 bg-gray-50 rounded-xl p-3"><span className="text-xs text-gray-500 block">Coordinación</span>{e.reviewNote}</p>}
            {e.status === 'NEEDS_INFO' && (
              <div className="space-y-2">
                <textarea rows={2} value={reply[e.id] || ''} onChange={ev => setReply(r => ({ ...r, [e.id]: ev.target.value }))} placeholder="Escribe la información solicitada" className={input} />
                <button onClick={() => respond(e.id)} disabled={!(reply[e.id] || '').trim()} className="rounded-xl bg-[#F5C400] px-4 py-2 font-semibold text-sm disabled:opacity-40">Enviar respuesta</button>
              </div>
            )}
          </article>
        ))}
      </div>
    </div>
  );
}
export default function FamilyExcuses() { return <Suspense><ExcusesInner /></Suspense>; }
