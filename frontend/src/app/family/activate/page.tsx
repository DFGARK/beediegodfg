'use client';
import { Suspense, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import familyApi, { familyError } from '@/lib/familyApi';
import { useFamilyStore } from '@/store/familyStore';
import { AuthFrame, PasswordInput, Submit } from '../AuthCard';

// Primer ingreso: el colegio entrega un enlace de invitacion (vence en 7 dias).
function ActivateForm() {
  const router = useRouter();
  const token = useSearchParams().get('token') || '';
  const setSession = useFamilyStore(s => s.setSession);
  const [p1, setP1] = useState('');
  const [p2, setP2] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(token ? '' : 'El enlace no es válido. Pide uno nuevo al colegio.');
  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setError('');
    if (p1 !== p2) return setError('Las contraseñas no coinciden.');
    setBusy(true);
    try {
      const { data } = await familyApi.post('/auth/activate', { token, password: p1 });
      setSession(data.token, data.guardian);
      router.replace('/family');
    } catch (err) { setError(familyError(err, 'No se pudo activar la cuenta.')); }
    setBusy(false);
  };
  return (
    <AuthFrame title="Activa tu cuenta" subtitle="Crea tu contraseña para entrar a ATTENDVO Family.">
      <form onSubmit={submit} className="space-y-4">
        <PasswordInput id="p1" label="Nueva contraseña" value={p1} onChange={setP1} autoComplete="new-password" />
        <PasswordInput id="p2" label="Repite la contraseña" value={p2} onChange={setP2} autoComplete="new-password" />
        <p className="text-xs text-gray-500">Mínimo 8 caracteres, con letras y números.</p>
        {error && <p role="alert" className="text-sm text-rose-700 bg-rose-50 rounded-xl px-3 py-2">{error}</p>}
        <Submit busy={busy}>Activar y entrar</Submit>
      </form>
    </AuthFrame>
  );
}
export default function Activate() { return <Suspense><ActivateForm /></Suspense>; }
