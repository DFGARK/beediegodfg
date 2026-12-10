'use client';
import { Suspense, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import familyApi, { familyError } from '@/lib/familyApi';
import { useFamilyStore } from '@/store/familyStore';
import { AuthFrame, PasswordInput, Submit } from '../AuthCard';

function LoginForm() {
  const router = useRouter();
  const q = useSearchParams();
  const setSession = useFamilyStore(s => s.setSession);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(q.get('revoked') ? 'Tu sesión se cerró porque el acceso cambió. Vuelve a entrar.' : '');

  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setBusy(true); setError('');
    try {
      const { data } = await familyApi.post('/auth/login', { email, password });
      setSession(data.token, data.guardian);
      router.replace('/family');
    } catch (err) { setError(familyError(err, 'No se pudo entrar. Revisa tu conexión.')); }
    setBusy(false);
  };
  return (
    <AuthFrame title="¡Bienvenido!" subtitle="Consulta la asistencia de tus hijos.">
      <form onSubmit={submit} className="space-y-4">
        <div>
          <label htmlFor="email" className="block text-sm font-medium text-gray-700 mb-1">Correo electrónico</label>
          <input id="email" type="email" inputMode="email" autoComplete="email" value={email} onChange={e => setEmail(e.target.value)} required
            className="w-full rounded-xl border border-gray-200 px-3.5 py-3 text-base focus:outline-none focus:ring-2 focus:ring-[#F5C400]" />
        </div>
        <PasswordInput id="password" label="Contraseña" value={password} onChange={setPassword} autoComplete="current-password" />
        {error && <p role="alert" className="text-sm text-rose-700 bg-rose-50 rounded-xl px-3 py-2">{error}</p>}
        <Submit busy={busy}>{busy ? 'Entrando…' : 'Entrar'}</Submit>
        <div className="text-center"><Link href="/family/reset" className="text-sm text-gray-600 underline decoration-dotted">¿Olvidaste tu contraseña?</Link></div>
      </form>
    </AuthFrame>
  );
}
export default function FamilyLogin() { return <Suspense><LoginForm /></Suspense>; }
