'use client';
import { useEffect, useState } from 'react';
import { Eye, EyeOff, Loader2 } from 'lucide-react';
import familyApi from '@/lib/familyApi';
import { FamilyMark } from './ui';

// Marco comun de las pantallas de acceso (ingreso, activacion, nueva contrasena).
export function AuthFrame({ title, subtitle, children }: { title: string; subtitle?: string; children: React.ReactNode }) {
  const [school, setSchool] = useState<{ name: string; logoUrl: string | null } | null>(null);
  useEffect(() => { familyApi.get('/status').then(r => setSchool(r.data.school)).catch(() => {}); }, []);
  return (
    <div className="min-h-dvh flex flex-col items-center justify-center px-5 py-10">
      <div className="w-full max-w-sm">
        <div className="flex items-center justify-between mb-8">
          <FamilyMark size="lg" />
          {school?.logoUrl
            ? <img src={school.logoUrl} alt={school.name} className="w-12 h-12 object-contain rounded-xl bg-white border border-[#F5C400]/40" />
            : <span className="text-[11px] text-gray-500 text-right leading-tight">Beehive<br />International School</span>}
        </div>
        <div className="bg-white rounded-3xl shadow-[0_8px_30px_rgba(0,0,0,0.06)] border border-[#F5C400]/30 p-6">
          <h1 className="text-xl font-semibold tracking-tight">{title}</h1>
          {subtitle && <p className="text-sm text-gray-500 mt-1">{subtitle}</p>}
          <div className="mt-5">{children}</div>
        </div>
        <p className="text-center text-[11px] text-gray-400 mt-6">{school?.name || 'Beehive International School'} · Portal de padres y encargados</p>
      </div>
    </div>
  );
}

export function PasswordInput({ id, label, value, onChange, autoComplete }: { id: string; label: string; value: string; onChange: (v: string) => void; autoComplete: string }) {
  const [show, setShow] = useState(false);
  return (
    <div>
      <label htmlFor={id} className="block text-sm font-medium text-gray-700 mb-1">{label}</label>
      <div className="relative">
        <input id={id} type={show ? 'text' : 'password'} value={value} onChange={e => onChange(e.target.value)} autoComplete={autoComplete} required
          className="w-full rounded-xl border border-gray-200 px-3.5 py-3 pr-11 text-base focus:outline-none focus:ring-2 focus:ring-[#F5C400]" />
        <button type="button" onClick={() => setShow(v => !v)} aria-label={show ? 'Ocultar contraseña' : 'Mostrar contraseña'}
          className="absolute right-2 top-1/2 -translate-y-1/2 p-2 text-gray-400 hover:text-gray-700">{show ? <EyeOff size={18} /> : <Eye size={18} />}</button>
      </div>
    </div>
  );
}

export function Submit({ busy, children }: { busy: boolean; children: React.ReactNode }) {
  return (
    <button type="submit" disabled={busy} className="w-full flex items-center justify-center gap-2 rounded-xl bg-[#F5C400] text-black font-semibold py-3 hover:brightness-95 disabled:opacity-60">
      {busy && <Loader2 size={18} className="animate-spin" />}{children}
    </button>
  );
}
