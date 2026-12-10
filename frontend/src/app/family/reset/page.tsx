'use client';
import { Suspense, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import familyApi, { familyError } from '@/lib/familyApi';
import { AuthFrame, PasswordInput, Submit } from '../AuthCard';

// Sin token: pedir el enlace por correo. Con token: crear la nueva contrasena.
function ResetForm() {
  const token = useSearchParams().get('token') || '';
  const [email, setEmail] = useState('');
  const [p1, setP1] = useState('');
  const [p2, setP2] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState('');
  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setError('');
    if (token && p1 !== p2) return setError('Las contraseñas no coinciden.');
    setBusy(true);
    try {
      const { data } = token ? await familyApi.post('/auth/reset', { token, password: p1 }) : await familyApi.post('/auth/forgot', { email });
      setDone(data.message);
    } catch (err) { setError(familyError(err, 'No se pudo completar.')); }
    setBusy(false);
  };
  return (
    <AuthFrame title={token ? 'Nueva contraseña' : 'Recuperar contraseña'} subtitle={token ? undefined : 'Te enviaremos un enlace a tu correo.'}>
      {done ? (
        <div className="space-y-4"><p className="text-sm text-gray-700">{done}</p><Link href="/family/login" className="block text-center rounded-xl bg-[#F5C400] font-semibold py-3">Ir a entrar</Link></div>
      ) : (
        <form onSubmit={submit} className="space-y-4">
          {token ? (<>
            <PasswordInput id="p1" label="Nueva contraseña" value={p1} onChange={setP1} autoComplete="new-password" />
            <PasswordInput id="p2" label="Repite la contraseña" value={p2} onChange={setP2} autoComplete="new-password" />
          </>) : (
            <div>
              <label htmlFor="email" className="block text-sm font-medium text-gray-700 mb-1">Correo electrónico</label>
              <input id="email" type="email" value={email} onChange={e => setEmail(e.target.value)} required className="w-full rounded-xl border border-gray-200 px-3.5 py-3 text-base focus:outline-none focus:ring-2 focus:ring-[#F5C400]" />
            </div>
          )}
          {error && <p role="alert" className="text-sm text-rose-700 bg-rose-50 rounded-xl px-3 py-2">{error}</p>}
          <Submit busy={busy}>{token ? 'Guardar contraseña' : 'Enviar enlace'}</Submit>
          <div className="text-center"><Link href="/family/login" className="text-sm text-gray-600 underline decoration-dotted">Volver</Link></div>
        </form>
      )}
    </AuthFrame>
  );
}
export default function Reset() { return <Suspense><ResetForm /></Suspense>; }
