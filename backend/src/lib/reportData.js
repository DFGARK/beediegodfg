// Datos de los reportes de asistencia. La vista previa y la descarga de Excel usan EXACTAMENTE
// este modulo, asi lo que se ve en pantalla coincide con lo que se exporta.
const prisma = require('./prisma');
const { schoolDate, parseDateParam, formatSchoolTime } = require('./time');
const { loadExceptions, studentCtx, splitByRecords, iso, DAY_MS } = require('./calendar');
const { makeResolver, TYPE_LABEL } = require('./calendarRules');

const STATUS_CODE = { PRESENT: 'P', LATE: 'T', ABSENT: 'A', EXCUSED: 'E' };
const STATUSES = Object.keys(STATUS_CODE);
const MAX_RANGE_DAYS = 366;
const MONTHS = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];
const TYPES = ['daily', 'weekly', 'monthly', 'range'];

const all = (v) => (v === undefined || v === null || v === '' || v === 'all' || v === 'ALL' ? null : String(v));

// Interpreta y valida los parametros comunes de los reportes. Devuelve { q } o { error }.
function parseReportQuery(query) {
  const type = query.type || 'daily';
  if (!TYPES.includes(type)) return { error: 'Tipo de reporte invalido' };
  const grade = all(query.grade);
  const section = all(query.section);
  const status = all(query.status);
  if (status && !STATUSES.includes(status)) return { error: 'Estado de asistencia invalido' };

  let from; let to;
  if (type === 'daily') {
    from = to = query.date ? parseDateParam(query.date) : schoolDate();
  } else if (type === 'weekly') {
    // Semana lunes-domingo que contiene la fecha dada (por defecto, la actual).
    const ref = query.date ? parseDateParam(query.date) : schoolDate();
    if (ref) {
      const back = (ref.getUTCDay() + 6) % 7;
      from = new Date(ref.getTime() - back * DAY_MS);
      to = new Date(from.getTime() + 6 * DAY_MS);
    }
  } else if (type === 'monthly') {
    const now = schoolDate();
    const m = parseInt(query.month ?? now.getUTCMonth() + 1, 10);
    const y = parseInt(query.year ?? now.getUTCFullYear(), 10);
    if (!(m >= 1 && m <= 12) || !(y >= 2000 && y <= 2100)) return { error: 'Mes o anio invalido' };
    from = new Date(Date.UTC(y, m - 1, 1));
    to = new Date(Date.UTC(y, m, 0));
  } else {
    from = parseDateParam(query.from);
    to = parseDateParam(query.to);
    if (from && to && to < from) return { error: 'El rango de fechas es invalido' };
    if (from && to && (to - from) / DAY_MS + 1 > MAX_RANGE_DAYS) return { error: `El rango no puede superar ${MAX_RANGE_DAYS} dias` };
  }
  if (!from || !to) return { error: 'Fecha invalida (usa AAAA-MM-DD)' };
  return { q: { type, grade, section, status, from, to } };
}

const periodText = (type, from, to) => {
  const fmt = (d) => `${String(d.getUTCDate()).padStart(2, '0')}/${String(d.getUTCMonth() + 1).padStart(2, '0')}/${d.getUTCFullYear()}`;
  if (type === 'daily') return fmt(from);
  if (type === 'monthly') return `${MONTHS[from.getUTCMonth()]} ${from.getUTCFullYear()}`;
  return `${fmt(from)} al ${fmt(to)}`;
};

const gradeWhere = (q) => (q.grade || q.section
  ? { grade: { ...(q.grade && { name: q.grade }), ...(q.section && { section: q.section }) } }
  : {});

/**
 * Carga todo lo necesario con 4 consultas (estudiantes, asistencias, excusas aprobadas, dias no
 * escolares), sin importar cuantos estudiantes haya, y arma las filas por estudiante.
 */
async function loadReport(schoolId, q) {
  const [school, exceptions, students] = await Promise.all([
    prisma.school.findUnique({ where: { id: schoolId } }),
    loadExceptions(schoolId, q.from, q.to),
    prisma.student.findMany({
      where: { schoolId, isActive: true, ...gradeWhere(q) },
      select: { id: true, studentCode: true, firstName: true, lastName: true, gradeId: true, grade: { select: { id: true, name: true, section: true } } },
    }),
  ]);
  // Dias candidatos: los que cuentan como lectivos para AL MENOS un estudiante del reporte
  // (un grado puede tener suspension propia sin afectar a los demas).
  const resolve = makeResolver(exceptions);
  const today = schoolDate();
  const last = q.to < today ? q.to : today;
  const calendarDays = [];
  for (let t = q.from.getTime(); t <= last.getTime(); t += DAY_MS) {
    const d = new Date(t);
    const key = iso(d);
    if (students.some(s => resolve(key, studentCtx(s)).counts)) calendarDays.push(d);
  }
  const { kept: days, skipped } = await splitByRecords(schoolId, calendarDays);
  const notes = calendarNotes(exceptions, q);
  const base = { school, q, days, skippedDays: skipped.map(iso), calendarNotes: notes, period: periodText(q.type, q.from, q.to) };
  if (!days.length) {
    let why;
    if (q.from > today) why = 'es una fecha futura';
    else if (calendarDays.length) why = 'no tiene ningun registro de asistencia en el colegio (la jornada aun no empieza, es un dia sin clases o no hay lecturas)';
    else why = 'no tiene dias escolares (fin de semana, feriado, vacaciones o suspension segun el calendario)';
    return { ...base, notSchoolDay: `El periodo seleccionado ${why}.`, rows: [], stats: emptyStats() };
  }
  const lo = days[0];
  const hi = days[days.length - 1];

  const ids = students.map(s => s.id);
  const [attendances, excuses] = ids.length ? await Promise.all([
    prisma.attendance.findMany({
      where: { date: { gte: lo, lte: hi }, student: { schoolId, isActive: true, ...gradeWhere(q) } },
      select: { studentId: true, date: true, status: true, checkInTime: true },
    }),
    prisma.excuse.findMany({
      where: { deletedAt: null, status: 'APPROVED', dateFrom: { lte: hi }, dateTo: { gte: lo }, student: { schoolId, isActive: true, ...gradeWhere(q) } },
      select: { studentId: true, dateFrom: true, dateTo: true },
    }),
  ]) : [[], []];

  const att = new Map();
  for (const a of attendances) att.set(`${a.studentId}|${iso(a.date)}`, a);
  const exc = new Map(); // estudiante -> lista de rangos aprobados
  for (const e of excuses) {
    if (!exc.has(e.studentId)) exc.set(e.studentId, []);
    exc.get(e.studentId).push([iso(e.dateFrom), iso(e.dateTo)]);
  }

  // Orden: grado, seccion, apellido, nombre (comparacion con acentos y numeros: "2do" < "10mo").
  const collator = new Intl.Collator('es', { numeric: true, sensitivity: 'base' });
  students.sort((a, b) =>
    collator.compare(a.grade.name, b.grade.name) || collator.compare(a.grade.section, b.grade.section) ||
    collator.compare(a.lastName, b.lastName) || collator.compare(a.firstName, b.firstName));

  const seen = new Set();
  let rows = [];
  for (const s of students) {
    if (seen.has(s.id)) continue; // nunca duplicar estudiantes
    seen.add(s.id);
    const ranges = exc.get(s.id) || [];
    const counts = { P: 0, T: 0, A: 0, E: 0 };
    let time = null;
    const ctx = studentCtx(s);
    const cells = days.map(d => {
      const key = iso(d);
      // Dia que no cuenta para este estudiante (p. ej. suspension de su grado): ni falta ni asistencia.
      if (!resolve(key, ctx).counts) return '-';
      const a = att.get(`${s.id}|${key}`);
      let code = a ? STATUS_CODE[a.status] : 'A';
      // Excusa aprobada: cubre el dia si no hubo presente/tarde registrado.
      if (code === 'A' && ranges.some(([f, t]) => key >= f && key <= t)) code = 'E';
      if (a && a.checkInTime && days.length === 1) time = formatSchoolTime(a.checkInTime);
      counts[code]++;
      return code;
    });
    const counted = counts.P + counts.T + counts.A; // los dias excusados no cuentan en el porcentaje
    rows.push({
      id: s.id, studentCode: s.studentCode, name: `${s.lastName}, ${s.firstName}`,
      grade: s.grade.name, section: s.grade.section, cells, counts, time,
      rate: counted ? Math.round(((counts.P + counts.T) / counted) * 100) : null,
    });
  }

  if (q.status) {
    const code = STATUS_CODE[q.status];
    rows = rows.filter(r => r.cells.includes(code));
  }
  return { ...base, rows, stats: statsOf(rows) };
}

// Textos para la vista previa y el Excel: que dias del periodo se saltaron por el calendario.
function calendarNotes(exceptions, q) {
  const fmt = (d) => `${d.slice(8, 10)}/${d.slice(5, 7)}`;
  return exceptions
    .filter(e => !(e.countsAttendance && e.separateAttendance) && !e.countsAttendance)
    .map(e => {
      const f = e.dateFrom.toISOString().slice(0, 10), t = e.dateTo.toISOString().slice(0, 10);
      const scope = e.scope === 'SCHOOL' ? 'todo el colegio' : e.scope === 'GRADES' ? 'grados: ' + (e.scopes || []).map(x => x.gradeName).join(', ')
        : e.scope === 'SECTIONS' ? 'secciones especificas' : 'estudiantes especificos';
      return `${f === t ? fmt(f) : `${fmt(f)} al ${fmt(t)}`}: ${e.name} (${TYPE_LABEL[e.type] || e.type}, ${scope})`;
    });
}

function emptyStats() {
  return { students: 0, present: 0, late: 0, absent: 0, excused: 0, rate: null };
}
function statsOf(rows) {
  const s = emptyStats();
  s.students = rows.length;
  for (const r of rows) { s.present += r.counts.P; s.late += r.counts.T; s.absent += r.counts.A; s.excused += r.counts.E; }
  const counted = s.present + s.late + s.absent;
  s.rate = counted ? Math.round(((s.present + s.late) / counted) * 100) : null;
  return s;
}

// Agrupa las filas por grado y seccion (para hojas y archivos separados).
function groupRows(rows) {
  const groups = new Map();
  for (const r of rows) {
    const key = `${r.grade}|${r.section}`;
    if (!groups.has(key)) groups.set(key, { grade: r.grade, section: r.section, rows: [] });
    groups.get(key).rows.push(r);
  }
  return [...groups.values()].map(g => ({ ...g, stats: statsOf(g.rows) }));
}

module.exports = { parseReportQuery, loadReport, groupRows, statsOf, periodText, STATUS_CODE, STATUSES, MONTHS, MAX_RANGE_DAYS };
