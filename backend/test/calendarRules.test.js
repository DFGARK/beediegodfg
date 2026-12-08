const test = require('node:test');
const assert = require('node:assert');
const R = require('../src/lib/calendarRules');

const D = (s) => new Date(`${s}T00:00:00Z`);
let n = 0;
const ex = (o) => ({ id: `e${++n}`, name: 'x', type: 'HOLIDAY', scope: 'SCHOOL', scopes: [], countsAttendance: false, separateAttendance: false,
  createdAt: new Date(2026, 0, 1, 0, 0, n), dateFrom: D('2026-12-08'), dateTo: D('2026-12-08'), ...o });
const s8A = { id: 's1', gradeId: 'g8A', gradeName: '8vo' };
const s11A = { id: 's2', gradeId: 'g11A', gradeName: '11mo' };

test('base: lunes a viernes cuentan, sabado y domingo no', () => {
  assert.strictEqual(R.resolveDay('2026-12-07', s8A, []).counts, true); // lunes
  assert.strictEqual(R.resolveDay('2026-12-11', s8A, []).counts, true); // viernes
  assert.strictEqual(R.resolveDay('2026-12-12', s8A, []).counts, false); // sabado
  assert.strictEqual(R.resolveDay('2026-12-13', s8A, []).counts, false); // domingo
});

test('suspension de todo el colegio y vacaciones de varios dias', () => {
  const e = [ex({ type: 'SUSPENSION', dateFrom: D('2026-12-08'), dateTo: D('2026-12-08') }),
    ex({ type: 'VACATION', dateFrom: D('2026-12-14'), dateTo: D('2026-12-25') })];
  assert.strictEqual(R.resolveDay('2026-12-08', s8A, e).counts, false);
  assert.strictEqual(R.resolveDay('2026-12-09', s8A, e).counts, true);
  for (const d of ['2026-12-14', '2026-12-18', '2026-12-25']) assert.strictEqual(R.resolveDay(d, s11A, e).counts, false, d);
  assert.strictEqual(R.resolveDay('2026-12-28', s11A, e).counts, true);
});

test('suspension exclusiva de un grado no afecta a los demas', () => {
  const e = [ex({ type: 'SUSPENSION', scope: 'GRADES', scopes: [{ gradeName: '8vo' }] })];
  assert.strictEqual(R.resolveDay('2026-12-08', s8A, e).counts, false);
  assert.strictEqual(R.resolveDay('2026-12-08', s11A, e).counts, true);
});

test('seccion especifica: solo esa seccion', () => {
  const e = [ex({ type: 'EXCURSION', scope: 'SECTIONS', scopes: [{ gradeId: 'g8A' }] })];
  assert.strictEqual(R.resolveDay('2026-12-08', s8A, e).counts, false);
  assert.strictEqual(R.resolveDay('2026-12-08', { id: 's9', gradeId: 'g8B', gradeName: '8vo' }, e).counts, true);
});

test('prioridad: la regla mas especifica gana sobre la general', () => {
  const e = [ex({ type: 'HOLIDAY' }), ex({ type: 'MAKEUP', scope: 'SECTIONS', scopes: [{ gradeId: 'g11A' }], countsAttendance: true })];
  assert.strictEqual(R.resolveDay('2026-12-08', s8A, e).counts, false);
  assert.strictEqual(R.resolveDay('2026-12-08', s11A, e).counts, true);
});

test('a igual especificidad gana la creada despues', () => {
  const a = ex({ type: 'HOLIDAY', createdAt: new Date('2026-01-01') });
  const b = ex({ type: 'NORMAL', countsAttendance: true, createdAt: new Date('2026-02-01') });
  assert.strictEqual(R.resolveDay('2026-12-08', s8A, [a, b]).counts, true);
  assert.strictEqual(R.resolveDay('2026-12-08', s8A, [b, a]).counts, true);
});

test('sabado de recuperacion: cuenta solo donde se habilita', () => {
  const e = [ex({ type: 'MAKEUP', countsAttendance: true, scope: 'GRADES', scopes: [{ gradeName: '11mo' }], dateFrom: D('2026-12-12'), dateTo: D('2026-12-12') })];
  assert.strictEqual(R.resolveDay('2026-12-12', s11A, e).counts, true);
  assert.strictEqual(R.resolveDay('2026-12-12', s8A, e).counts, false);
});

test('voluntariado opcional (cuenta + asistencia propia) no altera el dia oficial', () => {
  const opt = ex({ type: 'VOLUNTEERING', mandatory: false, countsAttendance: true, separateAttendance: true });
  assert.strictEqual(R.resolveDay('2026-12-08', s8A, [opt]).counts, true); // martes: sigue siendo escolar
  const sat = ex({ type: 'VOLUNTEERING', mandatory: false, countsAttendance: true, separateAttendance: true, dateFrom: D('2026-12-12'), dateTo: D('2026-12-12') });
  assert.strictEqual(R.resolveDay('2026-12-12', s8A, [sat]).counts, false); // sabado: NO se vuelve dia escolar
  assert.strictEqual(R.activitiesOn('2026-12-08', s8A, [opt]).length, 1);
});

test('voluntariado obligatorio que reemplaza la jornada: dia no oficial, con actividad propia', () => {
  const v = ex({ type: 'VOLUNTEERING', countsAttendance: false, separateAttendance: true });
  assert.strictEqual(R.resolveDay('2026-12-08', s8A, [v]).counts, false);
  assert.strictEqual(R.activitiesOn('2026-12-08', s8A, [v]).length, 1);
});

test('actividades simultaneas no se pisan entre si', () => {
  const a = ex({ type: 'SPORTS', countsAttendance: true, separateAttendance: true });
  const b = ex({ type: 'INSTITUTIONAL', countsAttendance: true, separateAttendance: true });
  assert.strictEqual(R.activitiesOn('2026-12-08', s8A, [a, b]).length, 2);
  assert.deepStrictEqual(R.detectConflicts(a, [b]), { conflicts: [], overrides: [] });
});

test('estudiantes especificos y reglas eliminadas', () => {
  const e = [ex({ type: 'EXCURSION', scope: 'STUDENTS', scopes: [{ studentId: 's1' }] })];
  assert.strictEqual(R.resolveDay('2026-12-08', s8A, e).counts, false);
  assert.strictEqual(R.resolveDay('2026-12-08', { ...s8A, id: 'otro' }, e).counts, true);
  assert.strictEqual(R.resolveDay('2026-12-08', s8A, [{ ...e[0], deletedAt: new Date() }]).counts, true);
});

test('horario especial: hora limite por grupo y cortes efectivos', () => {
  const e = [ex({ type: 'SPECIAL_SCHEDULE', countsAttendance: true, lateTime: '09:00', scope: 'GRADES', scopes: [{ gradeName: '8vo' }] })];
  assert.strictEqual(R.resolveDay('2026-12-08', s8A, e).lateTime, '09:00');
  assert.strictEqual(R.resolveDay('2026-12-08', s11A, e).lateTime, null);
  assert.strictEqual(R.resolveDay('2026-12-08', s8A, e).counts, true);
  // entrada 07:30 / tarde 08:00 (holgura 30 min) -> limite 09:00 => tarde hasta 09:30
  assert.deepStrictEqual(R.effectiveCutoffs('07:30', '08:00', '09:00'), { entryTime: '09:00', lateTime: '09:30' });
  assert.deepStrictEqual(R.effectiveCutoffs('07:30', '08:00', null), { entryTime: '07:30', lateTime: '08:00' });
  // un horario especial convive con una regla mas especifica de otro tipo
  const withHol = [...e, ex({ type: 'SUSPENSION', scope: 'SECTIONS', scopes: [{ gradeId: 'g8A' }] })];
  assert.strictEqual(R.resolveDay('2026-12-08', s8A, withHol).counts, false);
  assert.strictEqual(R.resolveDay('2026-12-08', s8A, withHol).lateTime, '09:00');
});

test('conflictos: mismo nivel y resultado distinto bloquea; regla mas general solo se informa', () => {
  const school = ex({ type: 'HOLIDAY' });
  const grade = { ...ex({ type: 'NORMAL', countsAttendance: true, scope: 'GRADES', scopes: [{ gradeName: '8vo' }] }) };
  const r1 = R.detectConflicts(grade, [school]);
  assert.strictEqual(r1.conflicts.length, 0);
  assert.strictEqual(r1.overrides.length, 1);
  const school2 = ex({ type: 'NORMAL', countsAttendance: true });
  assert.strictEqual(R.detectConflicts(school2, [school]).conflicts.length, 1);
  // sin cruce de fechas no hay conflicto
  const later = ex({ type: 'NORMAL', countsAttendance: true, dateFrom: D('2026-12-20'), dateTo: D('2026-12-20') });
  assert.strictEqual(R.detectConflicts(later, [school]).conflicts.length, 0);
  // grados distintos no chocan
  const g8 = ex({ scope: 'GRADES', scopes: [{ gradeName: '8vo' }] });
  const g11 = ex({ type: 'NORMAL', countsAttendance: true, scope: 'GRADES', scopes: [{ gradeName: '11mo' }] });
  assert.strictEqual(R.detectConflicts(g11, [g8]).conflicts.length, 0);
});

test('makeResolver no mezcla grupos ni estudiantes', () => {
  const e = [ex({ type: 'SUSPENSION', scope: 'GRADES', scopes: [{ gradeName: '8vo' }] }), ex({ type: 'EXCURSION', scope: 'STUDENTS', scopes: [{ studentId: 's2' }] })];
  const r = R.makeResolver(e);
  assert.strictEqual(r('2026-12-08', s8A).counts, false);
  assert.strictEqual(r('2026-12-08', s11A).counts, false); // s2 esta en la excursion
  assert.strictEqual(r('2026-12-08', { id: 's3', gradeId: 'g11A', gradeName: '11mo' }).counts, true);
  assert.strictEqual(r('2026-12-08', { gradeId: 'g8A', gradeName: '8vo' }).counts, false); // consulta por grupo
});
