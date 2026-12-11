'use client';
import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import api from '@/lib/axios';

type Mode = 'install' | 'restore';
const errorOf = (e: unknown) => (e as { response?: { data?: { error?: string } } })?.response?.data?.error || 'Ocurrió un error. Intenta de nuevo.';
const input = 'w-full border border-gray-200 rounded-lg px-3 py-2.5 text-sm focus:outline-none focus:border-gray-400 transition-colors bg-white';
const label = 'block text-xs font-medium text-gray-600 mb-1.5';

// Instalacion inicial de ATTENDVO. Solo funciona con la base vacia y el codigo de instalacion (SETUP_TOKEN)
// que se configura en el servidor. Despues de instalar, esta pantalla ya no hace nada.
export default function SetupPage() {
  const router = useRouter();
  const [state, setState] = useState<'loading' | 'ready' | 'installed' | 'disabled' | 'offline'>('loading');
  const [mode, setMode] = useState<Mode>('install');
  const [form, setForm] = useState({ token: '', schoolName: 'Beehive International School', schoolCode: 'beehive', firstName: '', lastName: '', email: '', password: '', password2: '' });
  const [file, setFile] = useState<File | null>(null);
  const [backupKey, setBackupKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState('');

  useEffect(() => {
    api.get('/setup/status')
      .then(({ data }) => setState(!data.needsSetup ? 'installed' : !data.enabled ? 'disabled' : 'ready'))
      .catch(() => setState('offline'));
  }, []);
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) => setForm(f => ({ ...f, [k]: e.target.value }));

  const install = async (e: React.FormEvent) => {
    e.preventDefault(); setError('');
    if (form.password !== form.password2) return setError('Las contraseñas no coinciden.');
    setBusy(true);
    try {
      const { password2, ...body } = form; void password2;
      await api.post('/setup/install', body);
      setDone('ATTENDVO quedó instalado. Ya puedes iniciar sesión con tu correo y contraseña.');
    } catch (err) { setError(errorOf(err)); }
    setBusy(false);
  };

  const restore = async (e: React.FormEvent) => {
    e.preventDefault(); setError('');
    if (!file) return setError('Elige el archivo de respaldo (.atbk).');
    setBusy(true);
    try {
      const { data } = await api.post('/setup/restore', await file.arrayBuffer(), {
        headers: { 'Content-Type': 'application/octet-stream', 'x-setup-token': form.token, ...(backupKey.trim() ? { 'x-backup-key': backupKey.trim() } : {}) },
        maxBodyLength: Infinity, timeout: 10 * 60_000,
      });
      const st = data?.restored?.Student ?? 0;
      setDone(`Respaldo restaurado (del ${new Date(data.meta.createdAt).toLocaleString('es-GT')}): ${st} estudiantes. Ya puedes iniciar sesión con tu usuario de siempre.`);
    } catch (err) { setError(errorOf(err)); }
    setBusy(false);
  };

  return (
    <div className="min-h-screen bg-gray-50 flex items-center justify-center px-4 py-10">
      <div className="w-full max-w-md">
        <div className="mb-6">
          <h1 className="text-xl font-medium text-gray-900">Instalación de ATTENDVO</h1>
          <p className="text-sm text-gray-400 mt-1">Configuración inicial del sistema</p>
        </div>

        {state === 'loading' && <p className="text-sm text-gray-400">Revisando el servidor…</p>}
        {state === 'offline' && <p className="text-sm text-red-500">No se pudo conectar con el servidor.</p>}
        {state === 'installed' && (
          <div className="space-y-3">
            <p className="text-sm text-gray-600">ATTENDVO ya está instalado.</p>
            <button onClick={() => router.push('/login')} className="w-full bg-black text-white rounded-lg py-2.5 text-sm font-medium">Ir a iniciar sesión</button>
          </div>
        )}
        {state === 'disabled' && <p className="text-sm text-gray-600">La instalación inicial está desactivada en el servidor. Falta configurar el código de instalación (SETUP_TOKEN).</p>}

        {state === 'ready' && done && (
          <div className="space-y-3">
            <p className="text-sm text-green-700">{done}</p>
            <button onClick={() => router.push('/login')} className="w-full bg-black text-white rounded-lg py-2.5 text-sm font-medium">Iniciar sesión</button>
          </div>
        )}

        {state === 'ready' && !done && (
          <>
            <div className="flex rounded-lg bg-gray-100 p-1 mb-5 text-sm">
              {(['install', 'restore'] as Mode[]).map(m => (
                <button key={m} type="button" onClick={() => { setMode(m); setError(''); }}
                  className={`flex-1 py-2 rounded-md font-medium ${mode === m ? 'bg-white shadow-sm text-gray-900' : 'text-gray-500'}`}>
                  {m === 'install' ? 'Instalación nueva' : 'Restaurar respaldo'}
                </button>
              ))}
            </div>

            <form onSubmit={mode === 'install' ? install : restore} className="space-y-4">
              <div>
                <label className={label}>Código de instalación</label>
                <input type="password" value={form.token} onChange={set('token')} required autoComplete="off" className={input} />
                <p className="text-[11px] text-gray-400 mt-1">Es el valor de SETUP_TOKEN configurado en el servidor.</p>
              </div>

              {mode === 'install' ? (
                <>
                  <div className="grid grid-cols-3 gap-3">
                    <div className="col-span-2"><label className={label}>Colegio</label><input value={form.schoolName} onChange={set('schoolName')} required className={input} /></div>
                    <div><label className={label}>Código</label><input value={form.schoolCode} onChange={set('schoolCode')} required className={input} /></div>
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div><label className={label}>Nombre del administrador</label><input value={form.firstName} onChange={set('firstName')} required className={input} /></div>
                    <div><label className={label}>Apellido</label><input value={form.lastName} onChange={set('lastName')} className={input} /></div>
                  </div>
                  <div><label className={label}>Correo electrónico</label><input type="email" value={form.email} onChange={set('email')} required className={input} /></div>
                  <div className="grid grid-cols-2 gap-3">
                    <div><label className={label}>Contraseña (mín. 10)</label><input type="password" value={form.password} onChange={set('password')} required minLength={10} autoComplete="new-password" className={input} /></div>
                    <div><label className={label}>Repetir contraseña</label><input type="password" value={form.password2} onChange={set('password2')} required minLength={10} autoComplete="new-password" className={input} /></div>
                  </div>
                </>
              ) : (
                <>
                  <div>
                    <label className={label}>Archivo de respaldo (.atbk)</label>
                    <input type="file" accept=".atbk,application/octet-stream" onChange={e => setFile(e.target.files?.[0] || null)} className="block w-full text-sm text-gray-600 file:mr-3 file:py-2 file:px-3 file:rounded-md file:border-0 file:bg-gray-100 file:text-sm" />
                  </div>
                  <div>
                    <label className={label}>Clave de respaldo (solo si es distinta a la del servidor)</label>
                    <input type="password" value={backupKey} onChange={e => setBackupKey(e.target.value)} autoComplete="off" className={input} />
                  </div>
                  <p className="text-xs text-gray-400">Solo se restaura sobre una instalación vacía. Si algo falla, no queda nada a medias.</p>
                </>
              )}

              {error && <p className="text-xs text-red-500">{error}</p>}
              <button type="submit" disabled={busy}
                className="w-full bg-black text-white rounded-lg py-2.5 text-sm font-medium hover:bg-gray-800 transition-colors disabled:opacity-40">
                {busy ? 'Procesando…' : mode === 'install' ? 'Instalar ATTENDVO' : 'Restaurar respaldo'}
              </button>
            </form>
          </>
        )}
      </div>
    </div>
  );
}
