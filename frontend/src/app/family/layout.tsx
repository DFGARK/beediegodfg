import type { Metadata, Viewport } from 'next';
import FamilyShell from './FamilyShell';

export const metadata: Metadata = {
  title: 'ATTENDVO Family — Beehive International School',
  description: 'Portal de padres y encargados: asistencia, excusas y avisos.',
  manifest: '/family-manifest.webmanifest',
  appleWebApp: { capable: true, title: 'ATTENDVO Family', statusBarStyle: 'default' },
  icons: { icon: '/family-icon-192.png', apple: '/family-icon-192.png' },
};
export const viewport: Viewport = { themeColor: '#F5C400', width: 'device-width', initialScale: 1 };

export default function FamilyLayout({ children }: { children: React.ReactNode }) {
  return <FamilyShell>{children}</FamilyShell>;
}
