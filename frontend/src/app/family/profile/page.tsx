'use client';
import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { LogOut } from 'lucide-react';
import familyApi, { familyError } from '@/lib/familyApi';
import { useFamilyStore, FamilyGuardian } from '@/store/familyStore';
import { PasswordInput } from '../AuthCard';

function Toggle({ on, onChange, label, hint, disabled }: { on: boolean; onChange: (v: boolean) => void; label: string; hint?: string; disabled?: boolean }) {
  return (
    <label className={`flex items-center justify-between gap-4 py-3 ${disabled ? 'opacity-50' : ''}`}>
      <span><span className="block text-sm font-medium">{label}</span>{hint && <span className="block text-xs text-gray-500">{hint}</span>}</span>
      <button type="button" role="switch" aria-checked={on} aria-label={label} disabled={disabled} onClick={() => onChange(!on)}
        className={`relative w-12 h-7 rounded-full transition shrink-0 ${on ? 'bg-[#F5C400]' : 'bg-gray-200'}`}>
        <span className={`absolute top-1 w-5 h-5 rounded-full bg-white shadow transition ${on ? 'left-6' : 'left-1'}`} />
      </button>
    </label>
  );
}

export default function FamilyProfile() {
  const router = useRouter();
  const { guardian, logout, setSession, token } = useFamilyStore();
  const kids = useFamilyStore(s => s.children);
  const [g, setG] = useState<FamilyGuardian | null>(guardian);
  const [msg, setMsg] = useState<{ ok: boolean; t: string } | null>(null);
  const [consent, setConsent] = useState(false);
  const [push, setPush] = useState<{ available: boolean } | null>(null);
  const [pw, setPw] = useState({ current: '', next: '' });

  useEffect(() => { setG(guardian); }, [guardian]);
  useEffect(() => { familyApi.get('/push/config').then(r => setPush(r.data)).catch(() => setPush({ available: false })); }, []);

  const save = async (patch: Record<string, boolean>) => {
    setMsg(null);
    try {
      const { data } = await familyApi.put<FamilyGuardian>('/preferences', patch);
      setG(data); if (token) setSession(token, data);
      setMsg({ ok: true, t: 'Preferencias guardadas.' });
    } catch (e) { setMsg({ ok: false, t: familyError(e, 'No se pudo guardar.') }); }
  };
  const changePw = async (e: React.FormEvent) => {
    e.preventDefault(); setMsg(null);
    try {
      const { data } = await familyApi.put('/password', { current: pw.current, password: pw.next });
      if (g) setSession(data.token, g);
      setPw({ current: '', next: '' }); setMsg({ ok: true, t: 'Contraseña actualizada. Se cerró la sesión en otros dispositivos.' });
    } catch (err) { setMsg({ ok: false, t: familyError(err, 'No se pudo cambiar.') }); }
  };
  const exit = () => { logout(); router.replace('/family/login'); };
  if (!g) return null;

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">{g.firstName} {g.lastName || ''}</h1>
        <p className="text-sm text-gray-500">{g.email}{g.phone ? ` · ${g.phone}` : ''}</p>
        {g.isDemo && <p className="mt-1 inline-block text-xs bg-[#F5C400]/20 rounded-full px-2 py-0.5">Cuenta de demostración (datos ficticios)</p>}
      </div>
      {msg && <p role="status" className={`text-sm rounded-xl p-3 ${msg.ok ? 'bg-emerald-50 text-emerald-900' : 'bg-rose-50 text-rose-800'}`}>{msg.t}</p>}

      <section className="bg-white rounded-3xl border border-gray-100 p-4">
        <h2 className="font-medium mb-1">Estudiantes vinculados</h2>
        <ul className="text-sm text-gray-700 space-y-1">{kids.map(k => <li key={k.id}>{k.firstName} {k.lastName} <span className="text-gray-400">· {k.grade ? `${k.grade.name} ${k.grade.section}` : ''}</span></li>)}</ul>
        <p className="text-xs text-gray-500 mt-2">Solo el colegio puede vincular o quitar estudiantes. Para corregir tus datos comunícate con Secretaría.</p>
      </section>

      <section className="bg-white rounded-3xl border border-gray-100 px-4 divide-y divide-gray-50">
        <h2 className="font-medium pt-4 pb-2">Notificaciones</h2>
        <Toggle label="En este teléfono (PWA)" hint={push && !push.available ? 'Aún no disponible: pendiente de autorización del colegio.' : 'Avisos en tu teléfono aunque no tengas la app abierta.'} on={g.preferences.push && Boolean(push?.available)} onChange={v => save({ push: v })} disabled={push ? !push.available : true} />
        <Toggle label="Correo electrónico" hint={g.email} on={g.preferences.email} onChange={v => save({ email: v })} />
        <div>
          <Toggle label="WhatsApp" hint={g.phone ? `Al ${g.phone}` : 'El colegio debe registrar tu número.'} on={g.preferences.whatsapp}
            onChange={v => save(v ? { whatsapp: true, whatsappConsent: consent || g.preferences.whatsappConsent } : { whatsapp: false })} disabled={!g.phone || (!g.preferences.whatsapp && !g.preferences.whatsappConsent && !consent)} />
          {g.phone && !g.preferences.whatsappConsent && (
            <label className="flex items-start gap-2 pb-3 text-xs text-gray-600"><input type="checkbox" className="mt-0.5" checked={consent} onChange={e => setConsent(e.target.checked)} />
              Acepto recibir avisos de asistencia y excusas por WhatsApp de parte de Beehive International School. Puedo desactivarlo cuando quiera.</label>
          )}
        </div>
        <p className="text-xs text-gray-500 py-3">Los avisos de ingreso no incluyen la hora exacta. Siempre puedes verlos en la pestaña Avisos.</p>
      </section>

      <form onSubmit={changePw} className="bg-white rounded-3xl border border-gray-100 p-4 space-y-3">
        <h2 className="font-medium">Cambiar contraseña</h2>
        <PasswordInput id="cur" label="Contraseña actual" value={pw.current} onChange={v => setPw({ ...pw, current: v })} autoComplete="current-password" />
        <PasswordInput id="new" label="Nueva contraseña" value={pw.next} onChange={v => setPw({ ...pw, next: v })} autoComplete="new-password" />
        <button className="rounded-xl bg-black text-white px-4 py-2.5 text-sm font-semibold">Guardar</button>
      </form>

      <button onClick={exit} className="w-full flex items-center justify-center gap-2 rounded-2xl border border-gray-200 bg-white py-3 text-sm font-medium"><LogOut size={16} /> Cerrar sesión</button>
    </div>
  );
}
