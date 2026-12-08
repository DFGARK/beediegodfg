// Reglas puras del calendario escolar (sin base de datos, faciles de probar).
//
// Un "dia" para un estudiante es escolar (cuenta para la asistencia OFICIAL) segun:
//   1. base: lunes a viernes cuentan; sabado y domingo no.
//   2. excepciones del calendario que cubren la fecha y alcanzan al estudiante. Gana la mas
//      especifica (estudiante > seccion > grado > todo el colegio); a igual especificidad, la
//      creada despues. El resultado es el campo `countsAttendance` de la ganadora.
//   3. Las actividades "superpuestas" (cuentan Y llevan asistencia independiente, p. ej. un
//      voluntariado opcional) NO cambian el dia oficial: se ignoran aqui.
const { parseClock } = require('./time');

const SPECIFICITY = { SCHOOL: 1, GRADES: 2, SECTIONS: 3, STUDENTS: 4 };

const TYPE_LABEL = {
  NORMAL: 'Dia escolar normal', HOLIDAY: 'Feriado', VACATION: 'Vacaciones', SUSPENSION: 'Suspension de clases',
  VOLUNTEERING: 'Voluntariado', EXCURSION: 'Excursion', SPORTS: 'Actividad deportiva',
  INSTITUTIONAL: 'Actividad institucional', VIRTUAL: 'Clases virtuales', SPECIAL_SCHEDULE: 'Horario especial',
  MAKEUP: 'Dia de recuperacion', CUSTOM: 'Personalizado',
};

// Valores por defecto de cada tipo: [countsAttendance, separateAttendance].
const TYPE_DEFAULTS = {
  NORMAL: [true, false], MAKEUP: [true, false], SPECIAL_SCHEDULE: [true, false], VIRTUAL: [true, false],
  HOLIDAY: [false, false], VACATION: [false, false], SUSPENSION: [false, false],
  VOLUNTEERING: [false, true], EXCURSION: [false, true], SPORTS: [false, true],
  INSTITUTIONAL: [false, true], CUSTOM: [false, true],
};

const iso = (d) => d.toISOString().slice(0, 10);
const isoOf = (d) => (typeof d === 'string' ? d : iso(d));

// Actividad que no altera el dia oficial (la jornada sigue y ademas hay asistencia propia).
const isOverlay = (e) => e.countsAttendance && e.separateAttendance;

function matches(e, student) {
  const scopes = e.scopes || [];
  switch (e.scope) {
    case 'SCHOOL': return true;
    case 'GRADES': return !!student.gradeName && scopes.some(s => s.gradeName === student.gradeName);
    case 'SECTIONS': return !!student.gradeId && scopes.some(s => s.gradeId === student.gradeId);
    case 'STUDENTS': return !!student.id && scopes.some(s => s.studentId === student.id);
    default: return false;
  }
}

const covers = (e, key) => isoOf(e.dateFrom) <= key && key <= isoOf(e.dateTo);
const byPriority = (a, b) =>
  (SPECIFICITY[b.scope] - SPECIFICITY[a.scope]) ||
  (new Date(b.createdAt || 0) - new Date(a.createdAt || 0)) ||
  String(b.id).localeCompare(String(a.id));

/**
 * Resuelve una fecha ('AAAA-MM-DD') para un estudiante {id, gradeId, gradeName}.
 * Devuelve { counts, exception, lateTime }.
 */
function resolveDay(key, student, exceptions) {
  const wd = new Date(`${key}T00:00:00Z`).getUTCDay();
  const base = wd >= 1 && wd <= 5;
  const cands = (exceptions || []).filter(e => !e.deletedAt && !isOverlay(e) && covers(e, key) && matches(e, student)).sort(byPriority);
  const win = cands[0] || null;
  const lateSrc = cands.find(e => e.lateTime);
  return {
    counts: win ? !!win.countsAttendance : base,
    exception: win,
    lateTime: lateSrc ? lateSrc.lateTime : null,
  };
}

/**
 * Resolutor con memoria: si no hay reglas por estudiante en juego, el resultado depende solo
 * del grupo (gradeId), asi 800 estudiantes x 31 dias no repite trabajo.
 */
function makeResolver(exceptions) {
  const live = (exceptions || []).filter(e => !e.deletedAt);
  const perStudent = live.some(e => e.scope === 'STUDENTS');
  const memo = new Map();
  return (key, student) => {
    const k = `${key}|${perStudent ? (student.id || `g:${student.gradeId}`) : student.gradeId}`;
    let r = memo.get(k);
    if (!r) { r = resolveDay(key, student, live); memo.set(k, r); }
    return r;
  };
}

// Actividades independientes (o con asistencia propia) de una fecha para un estudiante.
function activitiesOn(key, student, exceptions) {
  return (exceptions || []).filter(e => !e.deletedAt && e.separateAttendance && covers(e, key) && matches(e, student));
}

// Dos alcances pueden alcanzar al mismo estudiante? Conservador para SECTIONS/GRADES entre si.
function scopesIntersect(a, b) {
  if (a.scope === 'SCHOOL' || b.scope === 'SCHOOL') return true;
  const A = a.scopes || [], B = b.scopes || [];
  if (a.scope === b.scope) {
    const key = { GRADES: 'gradeName', SECTIONS: 'gradeId', STUDENTS: 'studentId' }[a.scope];
    return A.some(x => B.some(y => x[key] && x[key] === y[key]));
  }
  return true; // grado vs seccion vs estudiante: no se sabe sin consultar; se avisa como posible
}

const rangesOverlap = (a, b) => isoOf(a.dateFrom) <= isoOf(b.dateTo) && isoOf(b.dateFrom) <= isoOf(a.dateTo);

/**
 * Compara una excepcion nueva (o editada) con las existentes.
 *  - conflicts: misma especificidad, fechas y alcance que se cruzan y resultado distinto (bloquea
 *    salvo confirmacion expresa, porque el orden de creacion decidiria en silencio).
 *  - overrides: reglas mas generales que esta pasa a sobrescribir (solo informativo).
 */
function detectConflicts(candidate, existing) {
  const conflicts = [], overrides = [];
  if (isOverlay(candidate)) return { conflicts, overrides };
  for (const e of existing) {
    if (e.deletedAt || e.id === candidate.id || isOverlay(e) || !rangesOverlap(candidate, e)) continue;
    if (!scopesIntersect(candidate, e)) continue;
    const brief = { id: e.id, name: e.name, type: e.type, dateFrom: isoOf(e.dateFrom), dateTo: isoOf(e.dateTo), scope: e.scope };
    if (e.scope === candidate.scope) {
      const differs = e.countsAttendance !== candidate.countsAttendance || (e.lateTime || null) !== (candidate.lateTime || null);
      if (differs) conflicts.push(brief);
    } else if (SPECIFICITY[e.scope] < SPECIFICITY[candidate.scope]) overrides.push(brief);
  }
  return { conflicts, overrides };
}

// Hora limite efectiva ("HH:MM") para un estudiante en una fecha; cae a la del colegio.
function lateTimeFor(key, student, exceptions, schoolLateTime) {
  return resolveDay(key, student, exceptions).lateTime || schoolLateTime;
}

// Horarios efectivos de un dia. La "hora limite de llegada" del horario especial reemplaza a la
// hora de entrada puntual y desplaza igual el limite de tardanza (se conserva la misma holgura).
function effectiveCutoffs(entryTime, lateTime, override) {
  if (!override) return { entryTime, lateTime };
  const e = parseClock(entryTime, [7, 30]), l = parseClock(lateTime, [8, 0]), o = parseClock(override, [7, 30]);
  const nl = Math.min(o + Math.max(0, l - e), 23 * 3600 + 59 * 60);
  const hm = (secs) => `${String(Math.floor(secs / 3600)).padStart(2, '0')}:${String(Math.floor((secs % 3600) / 60)).padStart(2, '0')}`;
  return { entryTime: override, lateTime: hm(nl) };
}

const validTime = (t) => typeof t === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(t);

module.exports = {
  SPECIFICITY, TYPE_LABEL, TYPE_DEFAULTS, iso, isOverlay, matches, covers, resolveDay, makeResolver,
  activitiesOn, detectConflicts, lateTimeFor, effectiveCutoffs, validTime, rangesOverlap,
};
