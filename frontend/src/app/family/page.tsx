'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { FileText, Download, ChevronRight } from 'lucide-react';
import familyApi, { familyDownload } from '@/lib/familyApi';
import { useFamilyStore } from '@/store/familyStore';
import { STATUS, DayStatus, MonthGrid, Legend, Stat, useCurrentChild, monthName } from './ui';

interface Today { date: string; status: DayStatus; label: string | null; month: { present: number; late: number; absent: number; excused: number; schoolDays: number; rate: number | null } }
interface Cal { days: { date: string; status: DayStatus; label?: string }[] }

const TODAY_TEXT: Partial<Record<DayStatus, { title: string; text: string; tone: string }>> = {
  PRESENT: { title: 'Presente', text: 'Ingreso registrado correctamente.', tone: 'bg-emerald-50 border-emerald-100' },
  LATE: { title: 'Llegada tarde', text: 'Su ingreso quedó registrado como llegada tarde.', tone: 'bg-amber-50 border-amber-100' },
  ABSENT: { title: 'Ausente', text: 'Hoy no tiene ingreso registrado.', tone: 'bg-rose-50 border-rose-100' },
  EXCUSED: { title: 'Ausencia justificada', text: 'Coordinación aprobó una excusa para hoy.', tone: 'bg-sky-50 border-sky-100' },
  NOT_YET: { title: 'Aún sin registro', text: 'Todavía no registra su ingreso de hoy.', tone: 'bg-white border-[#F5C400]/50' },
  NON_SCHOOL: { title: 'Hoy no hay clases', text: 'No se toma asistencia este día.', tone: 'bg-gray-50 border-gray-100' },
  NO_DATA: { title: 'Sin registro aplicable', text: '', tone: 'bg-gray-50 border-gray-100' },
};

export default function FamilyHome() {
  const g = useFamilyStore(s => s.guardian);
  const child = useCurrentChild();
  const [today, setToday] = useState<Today | null>(null);
  const [cal, setCal] = useState<Cal | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!child) return;
    setToday(null); setCal(null); setError('');
    Promise.all([familyApi.get<Today>(`/students/${child.id}/today`), familyApi.get<Cal>(`/students/${child.id}/calendar`)])
      .then(([a, b]) => { setToday(a.data); setCal(b.data); })
      .catch(() => setError('No se pudo cargar la asistencia. Intenta de nuevo.'));
  }, [child]);

  if (!child) return <p className="text-center text-gray-500 mt-16">Aún no tienes estudiantes vinculados. Comunícate con el colegio.</p>;
  const t = today ? TODAY_TEXT[today.status] || TODAY_TEXT.NO_DATA! : null;
  const Icon = today ? STATUS[today.status].icon : null;
  const month = today?.date.slice(0, 7);

  return (
    <div className="space-y-5">
      <div>
        <p className="text-sm text-gray-500">Hola{g ? `, ${g.firstName}` : ''}</p>
        <h1 className="text-2xl font-semibold tracking-tight">{child.firstName} {child.lastName}</h1>
        <p className="text-sm text-gray-500">{child.grade ? `${child.grade.name} · Sección ${child.grade.section}` : ''}</p>
      </div>

      {error && <p className="text-sm text-rose-700 bg-rose-50 rounded-xl p-3">{error}</p>}

      <section aria-label="Asistencia de hoy" className={`rounded-3xl border p-5 ${t ? t.tone : 'bg-white border-gray-100 animate-pulse h-32'}`}>
        {today && t && Icon && (
          <div className="flex items-start gap-4">
            <span className={`w-12 h-12 rounded-2xl flex items-center justify-center ${STATUS[today.status].cell}`}><Icon size={24} /></span>
            <div>
              <p className="text-xs uppercase tracking-wide text-gray-500">Asistencia de hoy</p>
              <p className="text-2xl font-semibold">{t.title}</p>
              <p className="text-sm text-gray-600">{today.status === 'NON_SCHOOL' && today.label ? today.label : t.text}</p>
            </div>
          </div>
        )}
      </section>

      {today && (
        <section aria-label="Resumen del mes">
          <div className="flex items-baseline justify-between mb-2">
            <h2 className="font-medium">Resumen de {month ? monthName(month) : 'este mes'}</h2>
            {today.month.rate != null && <span className="text-sm text-gray-500">{today.month.rate}% asistencia</span>}
          </div>
          <div className="grid grid-cols-4 gap-2">
            <Stat n={today.month.present} label="Presentes" tone="text-emerald-700" />
            <Stat n={today.month.absent} label="Ausencias" tone="text-rose-700" />
            <Stat n={today.month.late} label="Retrasos" tone="text-amber-700" />
            <Stat n={today.month.excused} label="Justificadas" tone="text-sky-700" />
          </div>
        </section>
      )}

      {cal && (
        <section className="bg-white rounded-3xl border border-gray-100 p-4 space-y-3">
          <MonthGrid days={cal.days} compact />
          <Legend />
          <Link href="/family/history" className="flex items-center justify-end gap-1 text-sm text-gray-700">Ver historial <ChevronRight size={15} /></Link>
        </section>
      )}

      <div className="grid grid-cols-2 gap-3">
        <Link href="/family/excuses?new=1" className="flex items-center justify-center gap-2 rounded-2xl bg-[#F5C400] text-black font-semibold py-3.5"><FileText size={18} /> Solicitar excusa</Link>
        <button onClick={() => month && familyDownload(`/students/${child.id}/report`, { month }).catch(() => setError('No se pudo descargar el reporte.'))}
          className="flex items-center justify-center gap-2 rounded-2xl bg-white border border-gray-200 font-medium py-3.5"><Download size={18} /> Descargar reporte</button>
      </div>
    </div>
  );
}
