import { CalendarDayType } from '@/types';

export const TYPE_LABEL: Record<CalendarDayType, string> = {
  NORMAL: 'Día escolar normal', HOLIDAY: 'Feriado', VACATION: 'Vacaciones', SUSPENSION: 'Suspensión de clases',
  VOLUNTEERING: 'Voluntariado', EXCURSION: 'Excursión', SPORTS: 'Actividad deportiva', INSTITUTIONAL: 'Actividad institucional',
  VIRTUAL: 'Clases virtuales', SPECIAL_SCHEDULE: 'Horario especial', MAKEUP: 'Día de recuperación', CUSTOM: 'Personalizado',
};
export const TYPES = Object.keys(TYPE_LABEL) as CalendarDayType[];

// [cuenta para la asistencia oficial, lleva asistencia propia]: igual que en el servidor.
export const TYPE_DEFAULTS: Record<CalendarDayType, [boolean, boolean]> = {
  NORMAL: [true, false], MAKEUP: [true, false], SPECIAL_SCHEDULE: [true, false], VIRTUAL: [true, false],
  HOLIDAY: [false, false], VACATION: [false, false], SUSPENSION: [false, false],
  VOLUNTEERING: [false, true], EXCURSION: [false, true], SPORTS: [false, true], INSTITUTIONAL: [false, true], CUSTOM: [false, true],
};

// Clases estáticas (Tailwind las necesita completas). El amarillo queda para la selección y "hoy".
export const TYPE_STYLE: Record<CalendarDayType, { cell: string; dot: string }> = {
  NORMAL: { cell: 'bg-green-50 text-green-800', dot: 'bg-green-500' },
  HOLIDAY: { cell: 'bg-gray-200 text-gray-700', dot: 'bg-gray-500' },
  VACATION: { cell: 'bg-gray-200 text-gray-700', dot: 'bg-gray-500' },
  SUSPENSION: { cell: 'bg-red-100 text-red-800', dot: 'bg-red-500' },
  VOLUNTEERING: { cell: 'bg-blue-100 text-blue-800', dot: 'bg-blue-500' },
  EXCURSION: { cell: 'bg-indigo-100 text-indigo-800', dot: 'bg-indigo-500' },
  SPORTS: { cell: 'bg-teal-100 text-teal-800', dot: 'bg-teal-500' },
  INSTITUTIONAL: { cell: 'bg-purple-100 text-purple-800', dot: 'bg-purple-500' },
  VIRTUAL: { cell: 'bg-sky-100 text-sky-800', dot: 'bg-sky-500' },
  SPECIAL_SCHEDULE: { cell: 'bg-amber-100 text-amber-800', dot: 'bg-amber-500' },
  MAKEUP: { cell: 'bg-emerald-100 text-emerald-800', dot: 'bg-emerald-500' },
  CUSTOM: { cell: 'bg-pink-100 text-pink-800', dot: 'bg-pink-500' },
};

export const MONTHS = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];
export const WEEKDAYS = ['Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb', 'Dom'];

// Fechas como texto AAAA-MM-DD (día calendario del colegio), calculadas en UTC para no correrse de día.
const DAY = 86400000;
export const parseDay = (s: string) => new Date(`${s}T00:00:00Z`);
export const isoDay = (d: Date) => d.toISOString().slice(0, 10);
export const addDays = (s: string, n: number) => isoDay(new Date(parseDay(s).getTime() + n * DAY));
export const mondayOf = (s: string) => addDays(s, -((parseDay(s).getUTCDay() + 6) % 7));
export const todayGt = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Guatemala' });
export const daysBetween = (a: string, b: string) => Math.round((parseDay(b).getTime() - parseDay(a).getTime()) / DAY);
export const rangeDays = (a: string, b: string) => Array.from({ length: Math.max(0, daysBetween(a, b)) + 1 }, (_, i) => addDays(a, i));
export const fmtDay = (s: string) => `${s.slice(8, 10)}/${s.slice(5, 7)}/${s.slice(0, 4)}`;
export const longDay = (s: string) => {
  const d = parseDay(s);
  return `${WEEKDAYS[(d.getUTCDay() + 6) % 7]} ${d.getUTCDate()} de ${MONTHS[d.getUTCMonth()].toLowerCase()} de ${d.getUTCFullYear()}`;
};
// 6 semanas (42 días) que cubren el mes de `s`.
export const monthGrid = (s: string) => rangeDays(mondayOf(`${s.slice(0, 7)}-01`), addDays(mondayOf(`${s.slice(0, 7)}-01`), 41));
export const MANAGERS = ['ADMIN', 'DIRECTOR', 'COORDINATOR'];
