'use client';
import Link from 'next/link';

interface Props {
  id: string;
  firstName: string;
  lastName: string;
  className?: string;
  children?: React.ReactNode;
}

// Nombre de estudiante que abre su perfil individual (/students/[id]). Un solo componente para
// todas las tablas, asi nunca hay perfiles duplicados: siempre es la misma pagina y el mismo id.
export default function StudentLink({ id, firstName, lastName, className = '', children }: Props) {
  return (
    <Link
      href={`/students/ficha?id=${id}`}
      className={`hover:text-black hover:underline underline-offset-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#F5C400] rounded ${className}`}
      title="Ver perfil del estudiante"
    >
      {children ?? `${firstName} ${lastName}`}
    </Link>
  );
}

// Circulo con iniciales (el sistema no guarda fotografias); tambien abre el perfil.
export function StudentAvatar({ id, firstName, lastName, size = 'md' }: Omit<Props, 'className' | 'children'> & { size?: 'sm' | 'md' }) {
  const dim = size === 'sm' ? 'w-7 h-7 text-xs' : 'w-9 h-9 text-xs';
  return (
    <Link
      href={`/students/ficha?id=${id}`}
      aria-label={`Perfil de ${firstName} ${lastName}`}
      tabIndex={-1}
      className={`${dim} rounded-full bg-[#F5C400] flex items-center justify-center font-bold text-black shrink-0`}
    >
      {firstName[0]}{lastName[0]}
    </Link>
  );
}
