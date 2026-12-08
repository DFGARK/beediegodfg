'use client';
import { useCallback, useEffect, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import api from '@/lib/axios';

interface NonSchoolDay { id: string; date: string; name: string }

const errText = (e: unknown, fallback: string) =>
  (e as { response?: { data?: { error?: string } } })?.response?.data?.error || fallback;

// Feriados, vacaciones y dias sin clases. Se excluyen de reportes y de las excusas aprobadas.
export default function SchoolCalendar() {
  const thisYear = new Date().getFullYear();
  const [year, setYear] = useState(thisYear);
  const [days, setDays] = useState<NonSchoolDay[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [date, setDate] = useState('');
  const [name, setName] = useState('');
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    setLoading(true); setError('');
    try { setDays((await api.get<NonSchoolDay[]>('/calendar', { params: { year } })).data); }
    catch (e) { setError(errText(e, 'No se pudo cargar el calendario.')); }
    setLoading(false);
  }, [year]);
  useEffect(() => { load(); }, [load]);

  const add = async () => {
    if (!date || !name.trim()) return setError('Indica la fecha y el nombre.');
    setSaving(true); setError('');
    try { await api.post('/calendar', { date, name: name.trim() }); setDate(''); setName(''); load(); }
    catch (e) { setError(errText(e, 'No se pudo guardar.')); }
    setSaving(false);
  };
  const remove = async (d: NonSchoolDay) => {
    if (!confirm(`Quitar "${d.name}" del calendario?`)) return;
    try { await api.delete(`/calendar/${d.id}`); load(); } catch (e) { setError(errText(e, 'No se pudo eliminar.')); }
  };

  const input = 'border border-gray-200 dark:border-gray-700 dark:bg-gray-800 dark:text-white rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#F5C400]';
  return (
    <div className="bg-white dark:bg-gray-900 rounded-xl border border-gray-200 dark:border-gray-800 p-4 sm:p-6 space-y-4">
      <div>
        <h2 className="font-semibold text-gray-900 dark:text-white">Calendario escolar</h2>
        <p className="text-sm text-gray-500">Feriados, vacaciones y dias sin clases. No cuentan como ausencias en los reportes.</p>
      </div>
      <div className="flex flex-wrap items-end gap-2">
        <label className="text-xs text-gray-500">Fecha<input type="date" value={date} onChange={e => setDate(e.target.value)} className={`${input} block`} /></label>
        <label className="text-xs text-gray-500 flex-1 min-w-[10rem]">Nombre<input value={name} maxLength={100} onChange={e => setName(e.target.value)} placeholder="Ej. Dia de la Independencia" className={`${input} block w-full`} /></label>
        <button onClick={add} disabled={saving} className="flex items-center gap-1.5 bg-black text-white rounded-lg px-3 py-2 text-sm hover:bg-gray-800 disabled:opacity-40"><Plus size={15} /> Agregar</button>
      </div>
      {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
      <div className="flex items-center gap-2 text-sm">
        <button onClick={() => setYear(y => y - 1)} className="px-2 py-1 border border-gray-200 dark:border-gray-700 rounded-lg" aria-label="Anio anterior">‹</button>
        <span className="font-medium text-gray-900 dark:text-white">{year}</span>
        <button onClick={() => setYear(y => y + 1)} className="px-2 py-1 border border-gray-200 dark:border-gray-700 rounded-lg" aria-label="Anio siguiente">›</button>
      </div>
      <ul className="divide-y divide-gray-100 dark:divide-gray-800">
        {loading ? <li className="py-6 text-center text-sm text-gray-400">Cargando...</li>
          : days.length === 0 ? <li className="py-6 text-center text-sm text-gray-400">No hay dias registrados en {year}.</li>
          : days.map(d => (
            <li key={d.id} className="flex items-center justify-between py-2.5 text-sm">
              <span><span className="text-gray-500 tabular-nums mr-3">{new Date(d.date).toLocaleDateString('es-GT', { timeZone: 'UTC', weekday: 'short', day: '2-digit', month: 'short' })}</span><span className="text-gray-900 dark:text-white">{d.name}</span></span>
              <button onClick={() => remove(d)} aria-label={`Quitar ${d.name}`} className="p-2 text-gray-300 hover:text-red-500"><Trash2 size={15} /></button>
            </li>
          ))}
      </ul>
    </div>
  );
}
