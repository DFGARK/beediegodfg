// Calendario escolar: dias lectivos entre dos fechas. Todas las fechas son "dia calendario del
// colegio" representado como medianoche UTC (igual que las columnas @db.Date de Prisma).
const prisma = require('./prisma');
const { schoolDate } = require('./time');
const { makeResolver } = require('./calendarRules');

const DAY_MS = 24 * 60 * 60 * 1000;
const iso = (d) => d.toISOString().slice(0, 10);

// Excepciones del calendario (con su alcance) que tocan el rango pedido.
async function loadExceptions(schoolId, from, to) {
  const rows = await prisma.calendarException.findMany({
    where: { schoolId, deletedAt: null, dateFrom: { lte: to }, dateTo: { gte: from } },
    include: { scopes: true },
    orderBy: { createdAt: 'asc' },
  });
  return rows || [];
}

// Contexto minimo de un estudiante para el calendario.
const studentCtx = (s) => ({ id: s.id, gradeId: s.gradeId || (s.grade && s.grade.id) || null, gradeName: s.gradeName || (s.grade && s.grade.name) || null });

/**
 * Dias lectivos de [from, to] para UN estudiante: reglas del calendario (fin de semana,
 * feriados, excepciones por grado/seccion/estudiante, dias de recuperacion) y sin fechas
 * futuras (posteriores a `today`, el dia actual del colegio).
 */
function schoolDaysFor(student, from, to, exceptions = [], today = schoolDate()) {
  const resolve = makeResolver(exceptions);
  const days = [];
  const last = to < today ? to : today;
  for (let t = from.getTime(); t <= last.getTime(); t += DAY_MS) {
    const d = new Date(t);
    if (resolve(iso(d), student).counts) days.push(d);
  }
  return days;
}

/**
 * Salvaguarda contra un calendario incompleto: un dia lectivo en el que NINGUN estudiante del
 * colegio tiene registro de asistencia no se cuenta (seria vacaciones, un dia sin clases aun no
 * cargado, o una jornada que todavia no empieza). Devuelve { kept, skipped } y el llamador debe
 * informar los dias omitidos, para que nunca se oculten en silencio.
 */
async function splitByRecords(schoolId, days) {
  if (!days.length) return { kept: [], skipped: [] };
  const rows = await prisma.attendance.findMany({
    where: { date: { gte: days[0], lte: days[days.length - 1] }, student: { schoolId } },
    select: { date: true },
    distinct: ['date'],
  });
  const withRecords = new Set((rows || []).map(r => iso(r.date)));
  return { kept: days.filter(d => withRecords.has(iso(d))), skipped: days.filter(d => !withRecords.has(iso(d))) };
}

// Dias de calendario (incluye fines de semana) entre dos fechas, ambas incluidas.
function daysBetween(from, to) {
  const out = [];
  for (let t = from.getTime(); t <= to.getTime(); t += DAY_MS) out.push(new Date(t));
  return out;
}

module.exports = { iso, loadExceptions, studentCtx, schoolDaysFor, splitByRecords, daysBetween, DAY_MS };
