// Calendario escolar: dias lectivos entre dos fechas. Todas las fechas son "dia calendario del
// colegio" representado como medianoche UTC (igual que las columnas @db.Date de Prisma).
const prisma = require('./prisma');
const { schoolDate } = require('./time');

const DAY_MS = 24 * 60 * 60 * 1000;
const iso = (d) => d.toISOString().slice(0, 10);

// Mapa 'AAAA-MM-DD' -> nombre del dia no escolar, para el rango pedido.
async function nonSchoolDays(schoolId, from, to) {
  const rows = await prisma.nonSchoolDay.findMany({
    where: { schoolId, date: { gte: from, lte: to } },
    select: { date: true, name: true },
  });
  return new Map((rows || []).map(r => [iso(r.date), r.name]));
}

/**
 * Dias lectivos de [from, to]: lunes a viernes, sin feriados/vacaciones registrados y sin
 * fechas futuras (posteriores a `today`, el dia actual del colegio).
 */
function schoolDaysBetween(from, to, closed = new Map(), today = schoolDate()) {
  const days = [];
  const last = to < today ? to : today;
  for (let t = from.getTime(); t <= last.getTime(); t += DAY_MS) {
    const d = new Date(t);
    const wd = d.getUTCDay();
    if (wd >= 1 && wd <= 5 && !closed.has(iso(d))) days.push(d);
  }
  return days;
}

// Dias de calendario (incluye fines de semana) entre dos fechas, ambas incluidas.
function daysBetween(from, to) {
  const out = [];
  for (let t = from.getTime(); t <= to.getTime(); t += DAY_MS) out.push(new Date(t));
  return out;
}

module.exports = { iso, nonSchoolDays, schoolDaysBetween, daysBetween, DAY_MS };
