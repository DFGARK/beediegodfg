// Fechas y horas del colegio.
// El servidor puede correr en UTC (Render usa UTC por defecto) pero la jornada escolar
// es en Guatemala. Todo calculo de "hoy" y de puntualidad pasa por aqui, de modo que el
// resultado NO dependa de la zona horaria del servidor.
// Zona configurable con la variable de entorno SCHOOL_TIMEZONE (por defecto America/Guatemala).

const DEFAULT_TZ = 'America/Guatemala';
const zone = () => process.env.SCHOOL_TIMEZONE || DEFAULT_TZ;

const formatters = new Map();
function formatter(tz) {
  if (!formatters.has(tz)) {
    formatters.set(tz, new Intl.DateTimeFormat('en-CA', {
      timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
    }));
  }
  return formatters.get(tz);
}

/** Componentes de fecha y hora de un instante, vistos en la zona del colegio. */
function schoolParts(date = new Date()) {
  const p = {};
  for (const { type, value } of formatter(zone()).formatToParts(date)) p[type] = value;
  return { year: +p.year, month: +p.month, day: +p.day, hour: +p.hour, minute: +p.minute, second: +p.second };
}

/** Dia calendario del colegio como medianoche UTC: asi lo guarda Prisma en columnas @db.Date. */
function schoolDate(date = new Date()) {
  const { year, month, day } = schoolParts(date);
  return new Date(Date.UTC(year, month - 1, day));
}

/** 'AAAA-MM-DD' -> Date (medianoche UTC), o null si no es una fecha valida. */
function parseDateParam(value) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value ?? ''));
  if (!m) return null;
  const [y, mo, d] = [+m[1], +m[2], +m[3]];
  const date = new Date(Date.UTC(y, mo - 1, d));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== mo - 1 || date.getUTCDate() !== d) return null;
  return date;
}

/** 'HH:MM' -> segundos desde medianoche; si no es valida usa `fallback` ([h, m]). */
function parseClock(value, fallback) {
  const m = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(String(value ?? '').trim());
  const [h, mi] = m ? [+m[1], +m[2]] : fallback;
  return h * 3600 + mi * 60;
}

/**
 * Clasifica una llegada segun los horarios del colegio (misma regla que antes):
 * hasta entryTime = PRESENT; hasta lateTime = LATE; despues = ABSENT.
 * (La politica de "despues de lateTime" queda pendiente de definir con el colegio.)
 */
function classifyArrival(at, entryTime, lateTime) {
  const { hour, minute, second } = schoolParts(at);
  const secs = hour * 3600 + minute * 60 + second;
  if (secs <= parseClock(entryTime, [7, 30])) return 'PRESENT';
  if (secs <= parseClock(lateTime, [8, 0])) return 'LATE';
  return 'ABSENT';
}

/** Hora (HH:MM) de un instante en la zona del colegio, para reportes. */
function formatSchoolTime(date) {
  return new Date(date).toLocaleTimeString('es-GT', { hour: '2-digit', minute: '2-digit', timeZone: zone() });
}

/** Fecha de una columna @db.Date (medianoche UTC) para mostrar sin correrse de dia. */
function formatDateOnly(date) {
  return new Date(date).toLocaleDateString('es-GT', { timeZone: 'UTC' });
}

module.exports = {
  schoolParts, schoolDate, parseDateParam, parseClock, classifyArrival,
  formatSchoolTime, formatDateOnly, schoolTimeZone: zone,
};
