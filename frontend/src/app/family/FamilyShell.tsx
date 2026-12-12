'use client';
import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { Home, CalendarDays, FileText, Bell, UserRound } from 'lucide-react';
import familyApi from '@/lib/familyApi';
import { useFamilyStore, FamilyChild, FamilyGuardian } from '@/store/familyStore';
import { FamilyMark, SchoolBadge } from './ui';

const PUBLIC = ['/family/login', '/family/activate', '/family/reset'];
const NAV = [
  { href: '/family', label: 'Inicio', icon: Home },
  { href: '/family/history', label: 'Historial', icon: CalendarDays },
  { href: '/family/excuses', label: 'Excusas', icon: FileText },
  { href: '/family/notifications', label: 'Avisos', icon: Bell },
  { href: '/family/profile', label: 'Perfil', icon: UserRound },
];

// Contenedor de ATTENDVO Family: experiencia de app para telefono (navegacion inferior), separada del panel.
export default function FamilyShell({ children }: { children: React.ReactNode }) {
  const path = usePathname() || '/family';
  const router = useRouter();
  const { token, setMe, unread } = useFamilyStore();
  const kids = useFamilyStore(s => s.children);
  const childId = useFamilyStore(s => s.childId);
  const setChild = useFamilyStore(s => s.setChild);
  const [ready, setReady] = useState(false);
  const [school, setSchool] = useState<{ name: string; logoUrl: string | null } | null>(null);
  const [blocked, setBlocked] = useState('');
  const isPublic = PUBLIC.some(p => path.startsWith(p));

  // zustand/persist restaura del almacenamiento en el primer render del cliente.
  useEffect(() => { setReady(true); }, []);

  const refresh = useCallback(async () => {
    try {
      const { data } = await familyApi.get<{ guardian: FamilyGuardian; children: FamilyChild[]; unread: number; school: { name: string; logoUrl: string | null } | null }>('/me');
      setMe(data.guardian, data.children, data.unread); setSchool(data.school); setBlocked('');
    } catch (e) {
      const d = (e as { response?: { status?: number; data?: { code?: string; error?: string } } })?.response;
      if (d?.status === 403 && d.data?.code === 'FAMILY_DISABLED') setBlocked(d.data.error || 'ATTENDVO Family no está disponible por ahora.');
    }
  }, [setMe]);

  useEffect(() => {
    if (!ready || isPublic) return;
    if (!token) { router.replace('/family/login'); return; }
    refresh();
    const t = setInterval(refresh, 60_000);
    return () => clearInterval(t);
  }, [ready, isPublic, token, refresh, router]);

  // Si el portal estaba apagado, se vuelve a comprobar al cambiar de pantalla.
  useEffect(() => { if (blocked) refresh(); }, [path]); // eslint-disable-line react-hooks/exhaustive-deps

  // Service worker (PWA: instalacion y avisos push cuando se autoricen).
  useEffect(() => {
    if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) navigator.serviceWorker.register('/family-sw.js', { scope: '/family' }).catch(() => {});
  }, []);

  if (isPublic) return <div className="min-h-dvh bg-[#FFFBEA] text-gray-900">{children}</div>;
  if (!ready || !token) return <div className="min-h-dvh bg-[#FFFBEA]" />;

  const clean = path.replace(/\/+$/, '') || '/'; // con trailingSlash puede llegar "/family/"
  const active = (href: string) => (href === '/family' ? clean === '/family' : clean === href || clean.startsWith(href + '/'));
  return (
    <div className="min-h-dvh bg-[#FAFAF7] text-gray-900">
      <header className="sticky top-0 z-20 bg-white/90 backdrop-blur border-b border-gray-100">
        <div className="max-w-3xl mx-auto px-4 h-14 flex items-center justify-between gap-3">
          <FamilyMark />
          <nav className="hidden md:flex items-center gap-1">
            {NAV.map(n => (
              <Link key={n.href} href={n.href} className={`relative px-3 py-1.5 rounded-full text-sm ${active(n.href) ? 'bg-[#F5C400] text-black font-medium' : 'text-gray-600 hover:bg-gray-100'}`}>
                {n.label}{n.href === '/family/notifications' && unread > 0 && <span className="ml-1 text-[10px] bg-black text-white rounded-full px-1.5">{unread}</span>}
              </Link>
            ))}
          </nav>
          <SchoolBadge school={school} />
        </div>
        {kids.length > 1 && (
          <div className="max-w-3xl mx-auto px-4 pb-2 flex gap-2 overflow-x-auto" role="tablist" aria-label="Elegir hijo">
            {kids.map(k => (
              <button key={k.id} role="tab" aria-selected={k.id === childId} onClick={() => setChild(k.id)}
                className={`shrink-0 px-3 py-1 rounded-full text-sm border ${k.id === childId ? 'bg-black text-white border-black' : 'bg-white border-gray-200 text-gray-700'}`}>
                {k.firstName}
              </button>
            ))}
          </div>
        )}
      </header>

      <main className="max-w-3xl mx-auto px-4 pt-4 pb-28 md:pb-10">
        {blocked ? (
          <div className="mt-10 text-center space-y-2">
            <p className="text-lg font-medium">ATTENDVO Family no está disponible</p>
            <p className="text-sm text-gray-500">{blocked} Comunícate con el colegio.</p>
            <button onClick={refresh} className="mt-3 rounded-full border border-gray-200 bg-white px-4 py-2 text-sm">Reintentar</button>
          </div>
        ) : children}
      </main>

      <nav className="md:hidden fixed bottom-0 inset-x-0 z-20 bg-white border-t border-gray-100 pb-[env(safe-area-inset-bottom)]" aria-label="Navegacion principal">
        <ul className="grid grid-cols-5">
          {NAV.map(n => {
            const Icon = n.icon;
            const on = active(n.href);
            return (
              <li key={n.href}>
                <Link href={n.href} aria-current={on ? 'page' : undefined} className="relative flex flex-col items-center gap-0.5 py-2.5 text-[11px]">
                  <span className={`flex items-center justify-center w-12 h-7 rounded-full transition ${on ? 'bg-[#F5C400] text-black' : 'text-gray-500'}`}><Icon size={19} strokeWidth={on ? 2.4 : 1.8} /></span>
                  <span className={on ? 'text-black font-medium' : 'text-gray-500'}>{n.label}</span>
                  {n.href === '/family/notifications' && unread > 0 && <span className="absolute top-1.5 right-[22%] min-w-4 h-4 px-1 rounded-full bg-black text-white text-[10px] leading-4 text-center">{unread > 9 ? '9+' : unread}</span>}
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>
    </div>
  );
}
