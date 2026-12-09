'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, Download, FileSpreadsheet, Search, User, CalendarRange, CalendarDays, RotateCcw } from 'lucide-react';
import api from '@/lib/axios';
import { Student } from '@/types';
import { useGrades } from '@/lib/useGrades';
import { downloadFile } from '@/lib/download';
import AdvancedReports from './AdvancedReports';

// ---------- Nombre automatico (mismo criterio que el servidor: sin tildes ni simbolos) ----------
const safe = (t: string) => t.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^A-Za-z0-9._-]+/g, '_').replace(/_+/g, '_').replace(/^_|_$/g, '');
const scope = (g: string, s: string) => g && s ? `${safe(g)}_Seccion_${safe(s)}` : g ? `${safe(g)}_Todas_Secciones` : s ? `Todos_Grados_Seccion_${safe(s)}` : 'Todos_Grados';
const todayStr = () => new Date().toLocaleDateString('en-CA');
const addDays = (iso: string, n: number) => { const d = new Date(`${iso}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const weekRange = (iso: string) => { const back = (new Date(`${iso}T00:00:00Z`).getUTCDay() + 6) % 7; const from = addDays(iso, -back); return [from, addDays(from, 6)]; };
const INVALID = /[\\/:*?"<>|]/g;
const errMsg = (e: unknown) => (e instanceof Error ? e.message : 'No se pudo generar el reporte. Intenta de nuevo.');

const field = 'w-full border border-gray-200 rounded-lg px-3 py-2.5 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-[#F5C400]';
const lbl = 'block text-xs font-medium text-gray-700 mb-1';

// Nombre del archivo: muestra el automatico; si el usuario lo edita se respeta hasta que lo restablezca.
function FileName({ auto, custom, setCustom }: { auto: string; custom: string | null; setCustom: (v: string | null) => void }) {
  const shown = custom ?? auto;
  const cleaned = shown.replace(INVALID, '');
  return (
    <div>
      <div className="flex items-center justify-between">
        <label className={lbl} htmlFor={`fn-${auto}`}>Nombre del archivo</label>
        {custom !== null && (
          <button type="button" onClick={() => setCustom(null)} className="mb-1 flex items-center gap-1 text-[11px] text-gray-500 hover:text-black">
            <RotateCcw size={11} /> Restablecer
          </button>
        )}
      </div>
      <input id={`fn-${auto}`} value={shown} maxLength={130} onChange={e => setCustom(e.target.value === auto ? null : e.target.value)} className={`${field} font-mono text-xs`} />
      {custom !== null && <p className="text-[11px] text-gray-400 mt-1">Nombre personalizado: no cambia aunque modifiques los filtros.</p>}
      {shown !== cleaned && <p className="text-[11px] text-amber-700 mt-1">Los caracteres \ / : * ? &quot; &lt; &gt; | se reemplazarán por «_» al descargar.</p>}
    </div>
  );
}

interface CardProps { icon: React.ReactNode; tint: string; title: string; desc: string; hint: string; children: React.ReactNode; auto: string; onDownload: (fileName: string) => Promise<void>; disabled?: boolean }
function ReportCard({ icon, tint, title, desc, hint, children, auto, onDownload, disabled }: CardProps) {
  const [custom, setCustom] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const go = async () => {
    setBusy(true); setError('');
    try {
      // Si el usuario no tocó nada, no se envía nombre: el servidor usa el automático (mismo resultado).
      await onDownload(custom ?? auto);
    } catch (e) { setError(errMsg(e)); }
    setBusy(false);
  };
  return (
    <div className="bg-white rounded-xl border border-gray-200 p-6 space-y-4">
      <div className="flex items-center gap-3">
        <div className={`w-11 h-11 ${tint} rounded-xl flex items-center justify-center`}>{icon}</div>
        <div><h2 className="font-semibold text-gray-900">{title}</h2><p className="text-xs text-gray-500">{desc}</p></div>
      </div>
      {children}
      <FileName auto={auto} custom={custom} setCustom={setCustom} />
      <div className="bg-gray-50 rounded-lg p-3 text-xs text-gray-500">{hint}</div>
      {error && <p role="alert" className="text-xs text-red-700 bg-red-50 border border-red-100 rounded-lg px-3 py-2">{error}</p>}
      <button onClick={go} disabled={busy || disabled} className="w-full flex items-center justify-center gap-2 bg-[#F5C400] text-black font-bold rounded-lg py-2.5 text-sm hover:bg-yellow-400 transition disabled:opacity-40">
        <Download size={16} />{busy ? 'Generando...' : 'Descargar Excel'}
      </button>
    </div>
  );
}

export default function ReportsPage() {
  const { gradeNames, sectionsFor } = useGrades();
  const [showAdvanced, setShowAdvanced] = useState(false);

  // Filtros de grado y seccion para los reportes generales
  const [grade, setGrade] = useState('');
  const [section, setSection] = useState('');
  const [date, setDate] = useState(todayStr());
  const [month, setMonth] = useState(todayStr().slice(0, 7));
  const [wDate, setWDate] = useState(todayStr());
  const [rFrom, setRFrom] = useState(`${todayStr().slice(0, 4)}-01-01`);
  const [rTo, setRTo] = useState(todayStr());

  const gs = (
    <div className="grid grid-cols-2 gap-3">
      <div><label className={lbl}>Grado</label>
        <select aria-label="Grado" value={grade} onChange={e => { setGrade(e.target.value); setSection(''); }} className={field}><option value="">Todos los grados</option>{gradeNames.map(n => <option key={n}>{n}</option>)}</select></div>
      <div><label className={lbl}>Sección</label>
        <select aria-label="Sección" value={section} onChange={e => setSection(e.target.value)} className={field}><option value="">Todas las secciones</option>{sectionsFor(grade).map(n => <option key={n}>{n}</option>)}</select></div>
    </div>
  );
  const common = { ...(grade && { grade }), ...(section && { section }) };
  const [wFrom, wTo] = weekRange(wDate);
  const get = (params: Record<string, string>) => async (fileName: string) => { await downloadFile('/reports/export', { ...params, ...common, mode: 'selection', fileName }); };

  // ---------- Reporte por estudiante ----------
  const [q, setQ] = useState('');
  const [found, setFound] = useState<Student[]>([]);
  const [picked, setPicked] = useState<Student | null>(null);
  const [open, setOpen] = useState(false);
  const [sFrom, setSFrom] = useState(`${todayStr().slice(0, 4)}-01-01`);
  const [sTo, setSTo] = useState(todayStr());
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const h = (e: MouseEvent) => { if (box.current && !box.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', h); return () => document.removeEventListener('mousedown', h);
  }, []);
  useEffect(() => {
    if (picked || q.trim().length < 2) { setFound([]); return; }
    const t = setTimeout(async () => {
      try { const { data } = await api.get<Student[]>('/students', { params: { search: q.trim(), isActive: 'true', limit: 7 } }); setFound(data); setOpen(true); } catch { setFound([]); }
    }, 250);
    return () => clearTimeout(t);
  }, [q, picked]);
  const studentAuto = useMemo(() => picked
    ? `ATTENDVO_Estudiante_${safe(`${picked.studentCode}_${picked.lastName}_${picked.firstName}`)}_${sFrom}_al_${sTo}.xlsx`
    : `ATTENDVO_Estudiante_${sFrom}_al_${sTo}.xlsx`, [picked, sFrom, sTo]);

  return (
    <div className="p-4 sm:p-6 space-y-6">
      <div>
        <h1 className="text-xl font-bold text-gray-900">Reportes</h1>
        <p className="text-sm text-gray-500">Exportar asistencias en formato Excel</p>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        <ReportCard icon={<FileSpreadsheet size={22} className="text-green-600" />} tint="bg-green-50" title="Reporte Diario" desc="Asistencias de un día específico"
          auto={`ATTENDVO_Diario_${scope(grade, section)}_${date}.xlsx`} onDownload={get({ type: 'daily', date })}
          hint="Incluye: nombre, código, grado, sección, estado y hora de entrada.">
          <div><label className={lbl}>Fecha del reporte</label><input type="date" value={date} onChange={e => setDate(e.target.value)} className={field} /></div>
          {gs}
        </ReportCard>

        <ReportCard icon={<FileSpreadsheet size={22} className="text-blue-600" />} tint="bg-blue-50" title="Reporte Mensual" desc="Asistencias de un mes completo"
          auto={`ATTENDVO_Mensual_${scope(grade, section)}_${month}.xlsx`} onDownload={get({ type: 'monthly', year: month.split('-')[0], month: String(parseInt(month.split('-')[1], 10)) })}
          hint="Incluye: columnas por día escolar, totales P/T/A y tasa %. Respeta el calendario escolar.">
          <div><label className={lbl}>Mes del reporte</label><input type="month" value={month} onChange={e => setMonth(e.target.value)} className={field} /></div>
          {gs}
        </ReportCard>

        <ReportCard icon={<User size={22} className="text-purple-600" />} tint="bg-purple-50" title="Reporte por Estudiante" desc="Historial individual de asistencia"
          auto={studentAuto} disabled={!picked}
          onDownload={async (fileName) => { if (picked) await downloadFile(`/reports/student/${picked.id}`, { from: sFrom, to: sTo, fileName }); }}
          hint="Incluye: fecha, estado, hora de entrada, lector o tipo de registro.">
          <div ref={box} className="relative">
            <label className={lbl}>Estudiante</label>
            <Search size={14} className="absolute left-3 top-[34px] text-gray-400 pointer-events-none" />
            <input type="text" placeholder="Buscar por nombre o código..." value={q} onChange={e => { setQ(e.target.value); setPicked(null); }} onFocus={() => found.length && setOpen(true)} className={`${field} pl-8`} />
            {open && found.length > 0 && (
              <ul className="absolute z-10 w-full mt-1 bg-white border border-gray-200 rounded-lg shadow-lg max-h-48 overflow-y-auto">
                {found.map(st => (
                  <li key={st.id} onMouseDown={() => { setPicked(st); setQ(`${st.firstName} ${st.lastName}`); setOpen(false); }} className="px-3 py-2 hover:bg-gray-50 cursor-pointer text-sm">
                    <p className="font-medium text-gray-900 truncate">{st.firstName} {st.lastName}</p>
                    <p className="text-xs text-gray-400">{st.studentCode} · {st.grade.name} {st.grade.section}</p>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div><label className={lbl}>Desde</label><input type="date" value={sFrom} onChange={e => setSFrom(e.target.value)} className={field} /></div>
            <div><label className={lbl}>Hasta</label><input type="date" value={sTo} onChange={e => setSTo(e.target.value)} className={field} /></div>
          </div>
        </ReportCard>

        <ReportCard icon={<CalendarDays size={22} className="text-amber-600" />} tint="bg-amber-50" title="Reporte Semanal" desc="Asistencias de una semana (lunes a domingo)"
          auto={`ATTENDVO_Semanal_${scope(grade, section)}_${wFrom}_al_${wTo}.xlsx`} onDownload={get({ type: 'weekly', date: wDate })}
          hint={`Semana del ${wFrom.split('-').reverse().join('/')} al ${wTo.split('-').reverse().join('/')}.`}>
          <div><label className={lbl}>Una fecha de la semana</label><input type="date" value={wDate} onChange={e => setWDate(e.target.value)} className={field} /></div>
          {gs}
        </ReportCard>

        <ReportCard icon={<CalendarRange size={22} className="text-rose-600" />} tint="bg-rose-50" title="Reporte Personalizado" desc="Asistencias de un rango de fechas"
          auto={`ATTENDVO_Personalizado_${scope(grade, section)}_${rFrom}_al_${rTo}.xlsx`} onDownload={get({ type: 'range', from: rFrom, to: rTo })}
          hint="Rango máximo según la configuración del servidor. Los días sin clases no se cuentan.">
          <div className="grid grid-cols-2 gap-3">
            <div><label className={lbl}>Desde</label><input type="date" value={rFrom} onChange={e => setRFrom(e.target.value)} className={field} /></div>
            <div><label className={lbl}>Hasta</label><input type="date" value={rTo} onChange={e => setRTo(e.target.value)} className={field} /></div>
          </div>
          {gs}
        </ReportCard>
      </div>

      <div className="border border-gray-200 rounded-xl bg-white">
        <button onClick={() => setShowAdvanced(v => !v)} aria-expanded={showAdvanced} className="w-full flex items-center justify-between px-5 py-4 text-left">
          <span><span className="block font-semibold text-gray-900 text-sm">Opciones avanzadas</span><span className="block text-xs text-gray-500">Vista previa en pantalla, filtro por estado y descarga por hojas o en ZIP</span></span>
          <ChevronDown size={18} className={`text-gray-400 transition-transform ${showAdvanced ? 'rotate-180' : ''}`} />
        </button>
        {showAdvanced && <div className="border-t border-gray-100 p-4 sm:p-5"><AdvancedReports /></div>}
      </div>
    </div>
  );
}
