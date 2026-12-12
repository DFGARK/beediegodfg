'use client';
import { useEffect, useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight, Download } from 'lucide-react';
import familyApi, { familyDownload } from '@/lib/familyApi';
import { todayGt } from '@/lib/calendarMeta';
import { STATUS, DayStatus, MonthGrid, Legend, Stat, useCurrentChild, monthName, fmtDate } from '../ui';

interface Cal { from: string; to: string; days: { date: string; status: DayStatus; label?: string }[]; summary: { present: number; late: number; absent: number; excused: number; schoolDays: number; rate: number | null } }
const shift = (ym: string, n: number) => { const [y, m] = ym.split('-').map(Number); const d = new Date(Date.UTC(y, m - 1 + n, 1)); return d.toISOString().slice(0, 7); };

export default function FamilyHistory() {
  const child = useCurrentChild();
  // Mes de hoy en Guatemala (toISOString usaria UTC y el ultimo dia del mes desde las 6 pm saltaria al siguiente)
  const now = todayGt().slice(0, 7);
  const [month, setMonth] = useState(now);
  const [cal, setCal] = useState<Cal | null>(null);
  const [error, setError] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');

  useEffect(() => {
    if (!child) return;
    setCal(null); setError('');
    familyApi.get<Cal>(`/students/${child.id}/calendar`, { params: { month } }).then(r => setCal(r.data)).catch(() => setError('No se pudo cargar el historial.'));
  }, [child, month]);

  const past = useMemo(() => (cal ? [...cal.days].filter(d => !['FUTURE', 'NON_SCHOOL'].includes(d.status)).reverse() : []), [cal]);
  if (!child) return null;
  const dl = (params: Record<string, string>) => familyDownload(`/students/${child.id}/report`, params).catch(() => setError('No se pudo descargar el reporte.'));

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between">
        <button onClick={() => setMonth(m => shift(m, -1))} aria-label="Mes anterior" className="p-2 rounded-full bg-white border border-gray-200"><ChevronLeft size={18} /></button>
        <h1 className="text-lg font-semibold capitalize">{monthName(month)}</h1>
        <button onClick={() => setMonth(m => shift(m, 1))} disabled={month >= now} aria-label="Mes siguiente" className="p-2 rounded-full bg-white border border-gray-200 disabled:opacity-30"><ChevronRight size={18} /></button>
      </div>
      {error && <p className="text-sm text-rose-700 bg-rose-50 rounded-xl p-3">{error}</p>}
      {cal && (
        <>
          <div className="grid grid-cols-4 gap-2">
            <Stat n={cal.summary.present} label="Presentes" tone="text-emerald-700" />
            <Stat n={cal.summary.absent} label="Ausencias" tone="text-rose-700" />
            <Stat n={cal.summary.late} label="Retrasos" tone="text-amber-700" />
            <Stat n={cal.summary.excused} label="Justificadas" tone="text-sky-700" />
          </div>
          <section className="bg-white rounded-3xl border border-gray-100 p-4 space-y-3">
            <MonthGrid days={cal.days} />
            <Legend />
            <p className="text-xs text-gray-500">{cal.summary.rate == null ? 'Sin días de clase registrados en este mes.' : `Asistencia del mes: ${cal.summary.rate}% (${cal.summary.schoolDays} días de clase).`}</p>
          </section>
          <section className="bg-white rounded-3xl border border-gray-100 divide-y divide-gray-50">
            {past.length === 0 && <p className="p-4 text-sm text-gray-500">Sin días de clase en este mes.</p>}
            {past.map(d => {
              const st = STATUS[d.status];
              return (
                <div key={d.date} className="flex items-center justify-between px-4 py-3 text-sm">
                  <span>{fmtDate(d.date)}</span>
                  <span className="flex items-center gap-2 text-gray-700"><span className={`w-2 h-2 rounded-full ${st.dot}`} />{st.label}</span>
                </div>
              );
            })}
          </section>
        </>
      )}
      <section className="bg-white rounded-3xl border border-gray-100 p-4 space-y-3">
        <h2 className="font-medium">Reporte de asistencia</h2>
        <button onClick={() => dl({ month })} className="w-full flex items-center justify-center gap-2 rounded-xl bg-[#F5C400] text-black font-semibold py-3"><Download size={17} /> Descargar <span className="capitalize">{monthName(month)}</span></button>
        <div className="grid grid-cols-2 gap-2 text-sm">
          <label className="space-y-1"><span className="text-xs text-gray-500">Desde</span><input type="date" value={from} onChange={e => setFrom(e.target.value)} className="w-full rounded-xl border border-gray-200 px-3 py-2" /></label>
          <label className="space-y-1"><span className="text-xs text-gray-500">Hasta</span><input type="date" value={to} onChange={e => setTo(e.target.value)} className="w-full rounded-xl border border-gray-200 px-3 py-2" /></label>
        </div>
        <button disabled={!from || !to || to < from} onClick={() => dl({ from, to })} className="w-full rounded-xl border border-gray-200 py-2.5 text-sm font-medium disabled:opacity-40">Descargar rango de fechas</button>
      </section>
    </div>
  );
}
