'use client';
import { CheckCircle2, Clock3, XCircle, ShieldCheck, CalendarOff, Hourglass, Minus } from 'lucide-react';
import { useFamilyStore } from '@/store/familyStore';

// Piezas visuales compartidas de ATTENDVO Family.
export function FamilyMark({ size = 'sm' }: { size?: 'sm' | 'lg' }) {
  const big = size === 'lg';
  return (
    <div className="flex items-center gap-2">
      <span className={`${big ? 'w-11 h-11 text-xl rounded-2xl' : 'w-8 h-8 text-sm rounded-xl'} bg-[#F5C400] text-black font-black flex items-center justify-center`} aria-hidden>A</span>
      <span className="leading-tight">
        <span className={`block font-semibold tracking-tight ${big ? 'text-xl' : 'text-sm'}`}>ATTENDVO</span>
        <span className={`block text-gray-500 ${big ? 'text-sm' : 'text-[11px] -mt-0.5'}`}>Family</span>
      </span>
    </div>
  );
}

export function SchoolBadge({ school }: { school: { name: string; logoUrl: string | null } | null }) {
  if (!school) return <span className="text-xs text-gray-400 truncate max-w-[40%] text-right">Beehive International School</span>;
  return (
    <span className="flex items-center gap-2 min-w-0">
      <span className="hidden sm:block text-xs text-gray-500 truncate max-w-[12rem] text-right">{school.name}</span>
      {school.logoUrl
        ? <img src={school.logoUrl} alt={school.name} className="w-8 h-8 object-contain rounded-lg border border-gray-100 bg-white" />
        : <span className="w-8 h-8 rounded-lg bg-gray-100 text-[10px] font-semibold text-gray-600 flex items-center justify-center" aria-label={school.name}>BIS</span>}
    </span>
  );
}

export type DayStatus = 'PRESENT' | 'LATE' | 'ABSENT' | 'EXCUSED' | 'NON_SCHOOL' | 'NOT_YET' | 'FUTURE' | 'NO_DATA';
export const STATUS: Record<DayStatus, { label: string; short: string; cell: string; dot: string; icon: typeof CheckCircle2 }> = {
  PRESENT: { label: 'Presente', short: 'Presente', cell: 'bg-emerald-100 text-emerald-900', dot: 'bg-emerald-500', icon: CheckCircle2 },
  LATE: { label: 'Llegada tarde', short: 'Tarde', cell: 'bg-amber-100 text-amber-900', dot: 'bg-amber-500', icon: Clock3 },
  ABSENT: { label: 'Ausente', short: 'Ausente', cell: 'bg-rose-100 text-rose-900', dot: 'bg-rose-500', icon: XCircle },
  EXCUSED: { label: 'Ausencia justificada', short: 'Justificada', cell: 'bg-sky-100 text-sky-900', dot: 'bg-sky-500', icon: ShieldCheck },
  NON_SCHOOL: { label: 'Día no escolar', short: 'Sin clases', cell: 'bg-gray-100 text-gray-400', dot: 'bg-gray-300', icon: CalendarOff },
  NOT_YET: { label: 'Aún sin registro hoy', short: 'Hoy', cell: 'bg-white text-gray-900 ring-2 ring-[#F5C400]', dot: 'bg-[#F5C400]', icon: Hourglass },
  FUTURE: { label: '', short: '', cell: 'bg-white text-gray-300', dot: 'bg-transparent', icon: Minus },
  NO_DATA: { label: 'Sin registro aplicable', short: 'Sin registro', cell: 'bg-white text-gray-400 border border-dashed border-gray-200', dot: 'bg-gray-200', icon: Minus },
};
export const LEGEND: DayStatus[] = ['PRESENT', 'LATE', 'ABSENT', 'EXCUSED', 'NON_SCHOOL', 'NO_DATA'];

export function useCurrentChild() {
  const kids = useFamilyStore(s => s.children);
  const id = useFamilyStore(s => s.childId);
  return kids.find(k => k.id === id) || kids[0] || null;
}

const MONTHS = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
export const monthName = (ym: string) => { const [y, m] = ym.split('-').map(Number); return `${MONTHS[m - 1]} ${y}`; };
export const fmtDate = (d: string) => { const [y, m, dd] = d.split('-').map(Number); return `${dd} de ${MONTHS[m - 1]}${y !== new Date().getFullYear() ? ` de ${y}` : ''}`; };

// Calendario mensual (lunes primero). days: [{date:'AAAA-MM-DD', status}]
export function MonthGrid({ days, compact = false }: { days: { date: string; status: DayStatus; label?: string }[]; compact?: boolean }) {
  if (!days.length) return null;
  const first = new Date(`${days[0].date}T00:00:00Z`).getUTCDay();
  const lead = (first + 6) % 7;
  return (
    <div>
      <div className="grid grid-cols-7 gap-1 text-center text-[11px] text-gray-400 mb-1">{['L', 'M', 'M', 'J', 'V', 'S', 'D'].map((d, i) => <span key={i}>{d}</span>)}</div>
      <div className="grid grid-cols-7 gap-1">
        {Array.from({ length: lead }).map((_, i) => <span key={`x${i}`} />)}
        {days.map(d => {
          const st = STATUS[d.status] || STATUS.NO_DATA;
          const n = Number(d.date.slice(8));
          return (
            <span key={d.date} title={`${fmtDate(d.date)}${st.label ? ` · ${st.label}` : ''}${d.label ? ` (${d.label})` : ''}`}
              className={`${compact ? 'h-8 text-xs' : 'h-10 sm:h-12 text-sm'} rounded-lg flex items-center justify-center font-medium ${st.cell}`}>
              {n}
            </span>
          );
        })}
      </div>
    </div>
  );
}

export function Legend() {
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-gray-500">
      {LEGEND.map(k => <li key={k} className="flex items-center gap-1.5"><span className={`w-2.5 h-2.5 rounded-full ${STATUS[k].dot}`} />{STATUS[k].label}</li>)}
    </ul>
  );
}

export function Stat({ n, label, tone }: { n: number | string; label: string; tone: string }) {
  return (
    <div className="bg-white rounded-2xl border border-gray-100 p-3 text-center">
      <p className={`text-2xl font-semibold ${tone}`}>{n}</p>
      <p className="text-[11px] text-gray-500 mt-0.5">{label}</p>
    </div>
  );
}
