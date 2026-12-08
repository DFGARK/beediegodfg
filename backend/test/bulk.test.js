const test = require('node:test');
const assert = require('node:assert');
const ExcelJS = require('exceljs');
const { recordingPrisma, stubPrisma, startApp, call, token } = require('./helpers');

// ---------- Base de datos en memoria (doble con estado) ----------
const D = (s) => new Date(`${s}T00:00:00Z`);
const iso = (d) => d.toISOString().slice(0, 10);
let db, seq;
const id = (p) => `${p}${++seq}`;
function reset() {
  seq = 0;
  db = { students: [], attendance: [], activity: [], batches: [], records: [], exceptions: [], audits: [] };
}
function addStudents(n, groups) { // groups: [{id,name,section}] repartidos en partes iguales
  for (let i = 0; i < n; i++) {
    const g = groups[i % groups.length];
    db.students.push({ id: `s${db.students.length + 1}`, studentCode: `C${String(db.students.length + 1).padStart(4, '0')}`, firstName: `N${i}`, lastName: `A${i}`, isActive: true, schoolId: 'A', gradeId: g.id, grade: g });
  }
}
const G8A = { id: 'g8A', name: '8vo', section: 'A' }, G11A = { id: 'g11A', name: '11mo', section: 'A' };

function matchStudent(s, w) {
  if (w.AND) return w.AND.every(x => matchStudent(s, x));
  if (w.schoolId && s.schoolId !== w.schoolId) return false;
  if (w.isActive !== undefined && s.isActive !== w.isActive) return false;
  if (w.grade && w.grade.name && w.grade.name.in && !w.grade.name.in.includes(s.grade.name)) return false;
  if (w.gradeId && w.gradeId.in && !w.gradeId.in.includes(s.gradeId)) return false;
  if (w.id && w.id.in && !w.id.in.includes(s.id)) return false;
  return true;
}
const sameDay = (a, b) => iso(a) === iso(b);
const pickWhere = (rows, w) => rows.filter(r => Object.entries(w).every(([k, v]) => {
  if (v && typeof v === 'object' && !(v instanceof Date)) {
    if (v.in) return v.in.includes(r[k]);
    return true;
  }
  return r[k] === v;
}));

const prisma = recordingPrisma({
  'student.findMany': (a) => db.students.filter(s => matchStudent(s, a.where)).map(s => ({ ...s })),
  'excuse.findMany': [],
  'grade.findMany': (a) => [G8A, G11A].filter(g => (a.where.name && a.where.name.in.includes(g.name)) || (a.where.id && a.where.id.in.includes(g.id))),
  'calendarException.findMany': (a) => db.exceptions.filter(e => !e.deletedAt && e.schoolId === a.where.schoolId && e.dateFrom <= a.where.dateFrom.lte && e.dateTo >= a.where.dateTo.gte),
  'calendarException.findFirst': (a) => db.exceptions.find(e => e.id === a.where.id && e.schoolId === a.where.schoolId && !e.deletedAt && (a.where.separateAttendance === undefined || e.separateAttendance === a.where.separateAttendance)) || null,
  'attendance.findMany': (a) => db.attendance.filter(r => sameDay(r.date, a.where.date) && a.where.studentId.in.includes(r.studentId)).map(r => ({ ...r, excuses: [] })),
  'attendance.createMany': (a) => {
    let count = 0;
    for (const d of a.data) {
      if (db.attendance.some(r => r.studentId === d.studentId && sameDay(r.date, d.date))) continue;
      db.attendance.push({ id: id('att'), ...d }); count++;
    }
    return { count };
  },
  'attendance.update': (a) => { const r = db.attendance.find(x => x.id === a.where.id); Object.assign(r, a.data); return r; },
  'attendance.deleteMany': (a) => { const n = db.attendance.length; db.attendance = db.attendance.filter(r => !a.where.id.in.includes(r.id)); return { count: n - db.attendance.length }; },
  'activityAttendance.findMany': (a) => db.activity.filter(r => r.exceptionId === a.where.exceptionId && sameDay(r.date, a.where.date) && a.where.studentId.in.includes(r.studentId)),
  'activityAttendance.createMany': (a) => {
    let count = 0;
    for (const d of a.data) {
      if (db.activity.some(r => r.exceptionId === d.exceptionId && r.studentId === d.studentId && sameDay(r.date, d.date))) continue;
      db.activity.push({ id: id('act'), ...d }); count++;
    }
    return { count };
  },
  'activityAttendance.update': (a) => { const r = db.activity.find(x => x.id === a.where.id); Object.assign(r, a.data); return r; },
  'activityAttendance.deleteMany': (a) => { const n = db.activity.length; db.activity = db.activity.filter(r => !a.where.id.in.includes(r.id)); return { count: n - db.activity.length }; },
  'bulkAttendanceBatch.create': (a) => { const r = { id: id('b'), status: 'DRAFT', createdAt: new Date(), ...a.data }; db.batches.push(r); return r; },
  'bulkAttendanceBatch.findFirst': (a) => {
    const b = db.batches.find(x => (!a.where.id || x.id === a.where.id) && x.schoolId === a.where.schoolId && (!a.where.idempotencyKey || x.idempotencyKey === a.where.idempotencyKey));
    return b ? { ...b, ...(a.include && a.include.exception ? { exception: db.exceptions.find(e => e.id === b.exceptionId) || null } : {}) } : null;
  },
  'bulkAttendanceBatch.findMany': (a) => db.batches.filter(b => b.schoolId === a.where.schoolId && b.date >= a.where.date.gte && b.date <= a.where.date.lte).map(b => ({ ...b, exception: db.exceptions.find(e => e.id === b.exceptionId) || null })),
  'school.findUnique': { id: 'A', name: 'Beehive International School' },
  'bulkAttendanceBatch.updateMany': (a) => {
    const rows = db.batches.filter(b => b.id === a.where.id && b.schoolId === a.where.schoolId && (!a.where.status || b.status === a.where.status));
    rows.forEach(r => Object.assign(r, a.data));
    return { count: rows.length };
  },
  'bulkAttendanceBatch.deleteMany': (a) => { const n = db.batches.length; db.batches = db.batches.filter(b => !(b.id === a.where.id && b.status === a.where.status)); return { count: n - db.batches.length }; },
  'bulkAttendanceRecord.createMany': (a) => { db.records.push(...a.data.map(d => ({ id: id('r'), ...d }))); return { count: a.data.length }; },
  'bulkAttendanceRecord.findMany': (a) => db.records.filter(r => (a.where.batchId.in ? a.where.batchId.in.includes(r.batchId) : r.batchId === a.where.batchId) && (!a.where.outcome || r.outcome === a.where.outcome)),
  'auditLog.create': (a) => { db.audits.push(a.data); return a.data; },
  'auditLog.findMany': () => db.audits,
});
stubPrisma(prisma);
let app;
test.before(async () => { app = await startApp({ '/bulk': require('../src/routes/bulkAttendance') }); });
test.after(() => app.close());
test.beforeEach(() => { reset(); prisma.calls.length = 0; });

const as = (role, schoolId = 'A') => ({ id: `u-${role}`, role, schoolId, email: `${role}@x.z` });
const COORD = as('COORDINATOR');
const DATE = '2025-03-04'; // martes pasado

async function draft(body) {
  const r = await call(app.url, 'POST', '/bulk', { user: COORD, body: { name: 'Voluntariado institucional', date: DATE, ...body } });
  assert.strictEqual(r.status, 201, JSON.stringify(r.body));
  return r.body;
}
const confirm = (bid, body = {}) => call(app.url, 'POST', `/bulk/${bid}/confirm`, { user: COORD, body: { verified: true, ...body } });
const countBy = (st) => db.attendance.filter(a => a.status === st).length;

test('solo Coordinacion/ADMIN/DIRECTOR; docentes y secretaria no', async () => {
  for (const role of ['TEACHER', 'SECRETARY']) {
    for (const [m, p] of [['GET', '/bulk'], ['POST', '/bulk'], ['POST', '/bulk/eligible'], ['GET', '/bulk/x'], ['PUT', '/bulk/x'], ['DELETE', '/bulk/x'], ['POST', '/bulk/x/preview'], ['POST', '/bulk/x/confirm'], ['POST', '/bulk/x/revert']]) {
      assert.strictEqual((await call(app.url, m, p, { user: as(role), body: m === 'GET' || m === 'DELETE' ? undefined : {} })).status, 403, `${role} ${m} ${p}`);
    }
  }
  for (const role of ['COORDINATOR', 'ADMIN', 'DIRECTOR']) assert.strictEqual((await call(app.url, 'GET', '/bulk', { user: as(role) })).status, 200, role);
});

test('crear o abrir un borrador NO guarda asistencia', async () => {
  addStudents(10, [G8A]);
  const b = await draft({ method: 'EXCEPTION', defaultStatus: 'PRESENT' });
  assert.strictEqual(b.status, 'DRAFT');
  const el = await call(app.url, 'POST', '/bulk/eligible', { user: COORD, body: { date: DATE } });
  assert.strictEqual(el.body.students.length, 10);
  await call(app.url, 'POST', `/bulk/${b.id}/preview`, { user: COORD });
  assert.strictEqual(db.attendance.length, 0);
  assert.strictEqual(prisma.called('attendance.createMany').length, 0);
});

test('validaciones: fecha futura, estados, metodo y alcance', async () => {
  addStudents(4, [G8A]);
  const bad = async (body) => (await call(app.url, 'POST', '/bulk', { user: COORD, body: { name: 'X', date: DATE, ...body } })).status;
  assert.strictEqual(await bad({ date: '2099-01-01' }), 400);
  assert.strictEqual(await bad({ date: 'hoy' }), 400);
  assert.strictEqual(await bad({ name: '' }), 400);
  assert.strictEqual(await bad({ overrides: { s1: 'FALTO' } }), 400);
  assert.strictEqual(await bad({ method: 'MAGIA' }), 400);
  assert.strictEqual(await bad({ method: 'EXCEPTION', defaultStatus: 'ABSENT' }), 400);
  assert.strictEqual(await bad({ method: 'SELECTION', defaultStatus: 'PRESENT' }), 400);
  assert.strictEqual(await bad({ scope: 'GRADES' }), 400);
  assert.strictEqual(await bad({ exceptionId: 'no-existe' }), 404);
  assert.strictEqual(db.batches.length, 0);
});

test('500 estudiantes con 3 ausentes: 497 presentes, 3 ausentes, 99.4%', async () => {
  addStudents(500, [G8A, G11A]);
  const b = await draft({ method: 'EXCEPTION', defaultStatus: 'PRESENT', overrides: { s7: 'ABSENT', s250: 'ABSENT', s499: 'ABSENT' } });
  const p = await call(app.url, 'POST', `/bulk/${b.id}/preview`, { user: COORD });
  assert.deepStrictEqual([p.body.eligible, p.body.counts.PRESENT, p.body.counts.ABSENT, p.body.rate], [500, 497, 3, 99.4]);
  const r = await confirm(b.id);
  assert.strictEqual(r.status, 200);
  assert.strictEqual(db.attendance.length, 500);
  assert.deepStrictEqual([countBy('PRESENT'), countBy('ABSENT')], [497, 3]);
  // origen masivo, SIN hora de ingreso inventada, y los ausentes siguen en la base
  assert.ok(db.attendance.every(a => a.source === 'BULK' && a.checkInTime === null && a.isManual === true && a.readerId === undefined));
  assert.strictEqual(db.records.length, 500);
  assert.strictEqual(db.batches[0].status, 'CONFIRMED');
  const audit = db.audits.find(a => a.action === 'CONFIRMED');
  assert.deepStrictEqual(audit.details.counts, { PRESENT: 497, LATE: 0, ABSENT: 3, EXCUSED: 0 });
  assert.strictEqual(audit.details.target, 'OFFICIAL');
});

test('800 estudiantes: una sola escritura masiva y rapida', async () => {
  addStudents(800, [G8A, G11A]);
  const b = await draft({ method: 'EXCEPTION', defaultStatus: 'PRESENT', overrides: { s1: 'ABSENT', s2: 'EXCUSED', s3: 'LATE' } });
  const t = Date.now();
  assert.strictEqual((await confirm(b.id)).status, 200);
  assert.ok(Date.now() - t < 3000, 'tarda demasiado con 800');
  assert.strictEqual(db.attendance.length, 800);
  assert.strictEqual(prisma.called('attendance.createMany').length, 1, 'un solo createMany, no 800 inserts');
  assert.deepStrictEqual([countBy('PRESENT'), countBy('ABSENT'), countBy('EXCUSED'), countBy('LATE')], [797, 1, 1, 1]);
});

test('confirmar exige la verificacion y es idempotente (no duplica ni cambia nada)', async () => {
  addStudents(20, [G8A]);
  const b = await draft({});
  assert.strictEqual((await call(app.url, 'POST', `/bulk/${b.id}/confirm`, { user: COORD, body: {} })).status, 400);
  assert.strictEqual((await call(app.url, 'POST', `/bulk/${b.id}/confirm`, { user: COORD, body: { verified: 'si' } })).status, 400);
  assert.strictEqual(db.attendance.length, 0);
  assert.strictEqual((await confirm(b.id)).status, 200);
  const again = await confirm(b.id);
  assert.strictEqual(again.status, 200);
  assert.strictEqual(again.body.alreadyConfirmed, true);
  assert.strictEqual(db.attendance.length, 20);
  assert.strictEqual(prisma.called('attendance.createMany').length, 1);
  assert.strictEqual(db.records.length, 20);
  // un reintento con la misma llave devuelve el mismo borrador
  const k1 = await call(app.url, 'POST', '/bulk', { user: COORD, body: { name: 'K', date: DATE, idempotencyKey: 'abc' } });
  const k2 = await call(app.url, 'POST', '/bulk', { user: COORD, body: { name: 'K', date: DATE, idempotencyKey: 'abc' } });
  assert.strictEqual(k1.body.id, k2.body.id);
  assert.strictEqual(db.batches.filter(x => x.idempotencyKey === 'abc').length, 1);
});

test('conflicto con una lectura RFID: no se pisa sin decision expresa', async () => {
  addStudents(6, [G8A]);
  const rfidAt = new Date('2025-03-04T13:10:00Z');
  db.attendance.push({ id: 'attR', date: D(DATE), status: 'PRESENT', checkInTime: rfidAt, isManual: false, source: null, studentId: 's1' });
  const b = await draft({ overrides: { s1: 'ABSENT' } });
  const first = await confirm(b.id);
  assert.strictEqual(first.status, 409);
  assert.strictEqual(first.body.code, 'CONFLICTS');
  assert.deepStrictEqual([first.body.summary.conflicts, first.body.summary.conflictSample[0].existingSource, first.body.summary.conflictSample[0].newStatus], [1, 'RFID', 'ABSENT']);
  assert.strictEqual(db.attendance.length, 1, 'nada se escribio');
  assert.strictEqual(db.batches[0].status, 'DRAFT');
  // KEEP: se respeta lo existente
  const keep = await confirm(b.id, { conflictPolicy: 'KEEP' });
  assert.strictEqual(keep.body.applied.kept, 1);
  const s1 = db.attendance.find(a => a.studentId === 's1');
  assert.deepStrictEqual([s1.status, s1.checkInTime, s1.source], ['PRESENT', rfidAt, null]);
  assert.strictEqual(db.attendance.length, 6);
  assert.strictEqual(db.records.find(r => r.studentId === 's1').outcome, 'SKIPPED_CONFLICT');
});

test('sobrescribir conserva la hora RFID, marca correccion y la reversion restaura el estado original', async () => {
  addStudents(6, [G8A]);
  const rfidAt = new Date('2025-03-04T13:10:00Z');
  db.attendance.push({ id: 'attR', date: D(DATE), status: 'PRESENT', checkInTime: rfidAt, isManual: false, source: null, studentId: 's1' });
  const b = await draft({ overrides: { s1: 'ABSENT' } });
  const ok = await confirm(b.id, { conflictPolicy: 'OVERWRITE' });
  assert.strictEqual(ok.body.applied.overwritten, 1);
  const s1 = () => db.attendance.find(a => a.studentId === 's1');
  assert.deepStrictEqual([s1().status, s1().source, s1().checkInTime], ['ABSENT', 'CORRECTION', rfidAt]);
  assert.strictEqual(db.attendance.length, 6);
  // revertir
  assert.strictEqual((await call(app.url, 'POST', `/bulk/${b.id}/revert`, { user: COORD, body: {} })).status, 400, 'exige motivo');
  const rv = await call(app.url, 'POST', `/bulk/${b.id}/revert`, { user: COORD, body: { reason: 'Se registro el grupo equivocado' } });
  assert.strictEqual(rv.status, 200);
  assert.deepStrictEqual([rv.body.restored, rv.body.removed, rv.body.skipped.length], [1, 5, 0]);
  // una fila anterior sin `source` equivale a RFID: se restaura con el origen explicito
  assert.deepStrictEqual([s1().status, s1().source, s1().isManual, s1().checkInTime], ['PRESENT', 'RFID', false, rfidAt]);
  assert.strictEqual(db.attendance.length, 1, 'se retiraron solo los registros que creo el lote');
  assert.strictEqual(db.batches[0].status, 'REVERTED');
  assert.strictEqual(db.batches[0].revertReason, 'Se registro el grupo equivocado');
  assert.ok(db.audits.some(a => a.action === 'REVERTED'));
  // idempotente y no se puede revertir un borrador
  assert.strictEqual((await call(app.url, 'POST', `/bulk/${b.id}/revert`, { user: COORD, body: { reason: 'otra vez' } })).body.alreadyReverted, true);
  const d2 = await draft({});
  assert.strictEqual((await call(app.url, 'POST', `/bulk/${d2.id}/revert`, { user: COORD, body: { reason: 'no aplica' } })).status, 409);
});

test('revertir no toca lo que se modifico despues del registro masivo', async () => {
  addStudents(4, [G8A]);
  const b = await draft({});
  await confirm(b.id);
  const edited = db.attendance.find(a => a.studentId === 's2');
  edited.status = 'EXCUSED'; edited.source = 'CORRECTION'; // alguien lo corrigio despues
  const rv = await call(app.url, 'POST', `/bulk/${b.id}/revert`, { user: COORD, body: { reason: 'Prueba de reversion' } });
  assert.deepStrictEqual([rv.body.removed, rv.body.skipped.length], [3, 1]);
  assert.strictEqual(rv.body.skipped[0].studentId, 's2');
  assert.deepStrictEqual(db.attendance.map(a => a.studentId), ['s2']);
});

test('alcance: solo el grado elegido; estudiantes inactivos no se cargan', async () => {
  addStudents(10, [G8A, G11A]);
  db.students[0].isActive = false; // s1 es de 8vo
  const b = await draft({ scope: 'GRADES', gradeNames: ['8vo'] });
  prisma.called('grade.findMany'); // (parseScope consulto grados)
  const p = await call(app.url, 'POST', `/bulk/${b.id}/preview`, { user: COORD });
  assert.strictEqual(p.body.eligible, 4); // 5 de 8vo menos el inactivo
  await confirm(b.id);
  assert.ok(db.attendance.every(a => db.students.find(s => s.id === a.studentId).grade.name === '8vo' && a.studentId !== 's1'));
});

test('el calendario excluye a quien no tiene clases ese dia (suspension de un grado)', async () => {
  addStudents(10, [G8A, G11A]);
  db.exceptions.push({ id: 'x1', schoolId: 'A', name: 'Suspension 8vo', type: 'SUSPENSION', scope: 'GRADES', scopes: [{ gradeName: '8vo' }], countsAttendance: false, separateAttendance: false, dateFrom: D(DATE), dateTo: D(DATE), createdAt: new Date() });
  const b = await draft({});
  const p = await call(app.url, 'POST', `/bulk/${b.id}/preview`, { user: COORD });
  assert.deepStrictEqual([p.body.eligible, p.body.excludedByCalendar], [5, 5]);
  await confirm(b.id);
  assert.strictEqual(db.attendance.length, 5);
  assert.ok(db.attendance.every(a => db.students.find(s => s.id === a.studentId).grade.name === '11mo'));
});

test('actividad opcional: solo participantes; no genera ausencias ni toca la asistencia oficial', async () => {
  addStudents(10, [G8A, G11A]);
  db.attendance.push({ id: 'att0', date: D(DATE), status: 'PRESENT', checkInTime: new Date(), isManual: false, source: null, studentId: 's2' });
  db.exceptions.push({ id: 'vol', schoolId: 'A', name: 'Voluntariado opcional', type: 'VOLUNTEERING', mandatory: false, scope: 'SCHOOL', scopes: [], countsAttendance: true, separateAttendance: true, dateFrom: D(DATE), dateTo: D(DATE), createdAt: new Date() });
  const b = await draft({ exceptionId: 'vol', method: 'SELECTION', defaultStatus: null, overrides: { s1: 'PRESENT', s2: 'PRESENT', s3: 'PRESENT' } });
  const r = await confirm(b.id);
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.body.summary.target, 'ACTIVITY');
  assert.deepStrictEqual(db.activity.map(a => a.studentId).sort(), ['s1', 's2', 's3']);
  assert.strictEqual(db.activity.some(a => a.status === 'ABSENT'), false, 'quien no participo no es ausente');
  assert.strictEqual(db.attendance.length, 1, 'la asistencia oficial no cambia');
  assert.strictEqual(db.attendance[0].status, 'PRESENT');
  // revertir elimina solo los de la actividad
  await call(app.url, 'POST', `/bulk/${b.id}/revert`, { user: COORD, body: { reason: 'Error de captura' } });
  assert.strictEqual(db.activity.length, 0);
  assert.strictEqual(db.attendance.length, 1);
});

test('actividad obligatoria por seleccion: quien no se marca queda ausente (en la actividad)', async () => {
  addStudents(6, [G8A]);
  db.exceptions.push({ id: 'vol', schoolId: 'A', name: 'Voluntariado', type: 'VOLUNTEERING', mandatory: true, scope: 'SCHOOL', scopes: [], countsAttendance: false, separateAttendance: true, dateFrom: D(DATE), dateTo: D(DATE), createdAt: new Date() });
  const b = await draft({ exceptionId: 'vol', method: 'SELECTION', defaultStatus: 'ABSENT', overrides: { s1: 'PRESENT', s2: 'PRESENT' } });
  await confirm(b.id);
  assert.deepStrictEqual([db.activity.filter(a => a.status === 'PRESENT').length, db.activity.filter(a => a.status === 'ABSENT').length], [2, 4]);
  assert.strictEqual(db.attendance.length, 0);
});

test('dos actividades el mismo dia llevan asistencia independiente', async () => {
  addStudents(4, [G8A]);
  for (const [i, n] of [['a1', 'Voluntariado'], ['a2', 'Torneo']]) {
    db.exceptions.push({ id: i, schoolId: 'A', name: n, type: 'SPORTS', mandatory: false, scope: 'SCHOOL', scopes: [], countsAttendance: true, separateAttendance: true, dateFrom: D(DATE), dateTo: D(DATE), createdAt: new Date() });
  }
  const b1 = await draft({ exceptionId: 'a1', method: 'SELECTION', defaultStatus: null, overrides: { s1: 'PRESENT' } });
  const b2 = await draft({ exceptionId: 'a2', method: 'SELECTION', defaultStatus: null, overrides: { s1: 'ABSENT', s2: 'PRESENT' } });
  assert.strictEqual((await confirm(b1.id)).status, 200);
  assert.strictEqual((await confirm(b2.id)).status, 200);
  assert.strictEqual(db.activity.length, 3);
  assert.strictEqual(db.activity.find(a => a.exceptionId === 'a1' && a.studentId === 's1').status, 'PRESENT');
  assert.strictEqual(db.activity.find(a => a.exceptionId === 'a2' && a.studentId === 's1').status, 'ABSENT');
});

test('la fecha debe estar dentro de la actividad; otro colegio no ve ni confirma', async () => {
  addStudents(4, [G8A]);
  db.exceptions.push({ id: 'a1', schoolId: 'A', name: 'Torneo', type: 'SPORTS', scope: 'SCHOOL', scopes: [], countsAttendance: true, separateAttendance: true, dateFrom: D('2025-04-01'), dateTo: D('2025-04-01'), createdAt: new Date() });
  assert.strictEqual((await call(app.url, 'POST', '/bulk', { user: COORD, body: { name: 'X', date: DATE, exceptionId: 'a1' } })).status, 400);
  const b = await draft({});
  const other = as('COORDINATOR', 'B');
  assert.strictEqual((await call(app.url, 'GET', `/bulk/${b.id}`, { user: other })).status, 404);
  assert.strictEqual((await call(app.url, 'POST', `/bulk/${b.id}/confirm`, { user: other, body: { verified: true } })).status, 404);
  assert.strictEqual((await call(app.url, 'POST', `/bulk/${b.id}/revert`, { user: other, body: { reason: 'abc' } })).status, 404);
  assert.strictEqual((await call(app.url, 'DELETE', `/bulk/${b.id}`, { user: other })).status, 404);
  assert.strictEqual(db.attendance.length, 0);
});

test('editar y descartar borradores; un lote confirmado ya no se edita ni descarta', async () => {
  addStudents(4, [G8A]);
  const b = await draft({});
  const u = await call(app.url, 'PUT', `/bulk/${b.id}`, { user: COORD, body: { overrides: { s1: 'ABSENT' } } });
  assert.strictEqual(u.status, 200);
  assert.deepStrictEqual(db.batches[0].overrides, { s1: 'ABSENT' });
  assert.strictEqual(db.attendance.length, 0);
  await confirm(b.id);
  assert.strictEqual((await call(app.url, 'PUT', `/bulk/${b.id}`, { user: COORD, body: { overrides: {} } })).status, 409);
  assert.strictEqual((await call(app.url, 'DELETE', `/bulk/${b.id}`, { user: COORD })).status, 409);
  const d = await draft({});
  assert.strictEqual((await call(app.url, 'DELETE', `/bulk/${d.id}`, { user: COORD })).status, 200);
  assert.ok(db.audits.some(a => a.action === 'DISCARDED'));
});

test('el registro masivo no emite avisos de ingreso ni notificaciones', async () => {
  const fs = require('fs');
  const src = fs.readFileSync(require.resolve('../src/controllers/bulkAttendanceController.js'), 'utf8');
  assert.ok(!/emit\(|socket|notif|webpush|whatsapp|nodemailer/i.test(src.replace(/\/\/.*$/gm, '')), 'no debe emitir eventos ni enviar mensajes');
});

// ---------- Excel ----------
const getFile = async (path, user = COORD) => {
  const r = await fetch(app.url + path, { headers: { authorization: `Bearer ${token(user)}` } });
  return { status: r.status, disposition: r.headers.get('content-disposition'), buf: Buffer.from(await r.arrayBuffer()), json: r.headers.get('content-type').includes('json') ? JSON.parse(Buffer.from(await r.arrayBuffer().catch(() => new ArrayBuffer(0))).toString() || 'null') : null };
};
const sheetValues = async (buf, name) => { const wb = new ExcelJS.Workbook(); await wb.xlsx.load(buf); const out = []; wb.getWorksheet(name).eachRow(r => out.push(r.values.slice(1))); return out; };

test('Excel del voluntariado: nombres de archivo del documento y filtros exactos', async () => {
  addStudents(40, [G8A, G11A]);
  db.exceptions.push({ id: 'vol', schoolId: 'A', name: 'Voluntariado institucional', type: 'VOLUNTEERING', mandatory: true, scope: 'SCHOOL', scopes: [], countsAttendance: false, separateAttendance: true, dateFrom: D(DATE), dateTo: D(DATE), createdAt: new Date() });
  const b = await draft({ exceptionId: 'vol', method: 'EXCEPTION', defaultStatus: 'PRESENT', overrides: { s1: 'ABSENT', s2: 'ABSENT', s3: 'EXCUSED' } });
  await confirm(b.id);
  const all = await getFile(`/bulk/${b.id}/export`);
  assert.strictEqual(all.status, 200);
  assert.strictEqual(all.disposition, `attachment; filename="ATTENDVO_Voluntariado_Todos_Grados_Todas_Secciones_${DATE}.xlsx"`);
  assert.strictEqual((await sheetValues(all.buf, 'Participantes')).filter(r => /^C\d{4}$/.test(String(r[1]))).length, 40);
  const aus = await getFile(`/bulk/${b.id}/export?status=ABSENT`);
  assert.match(aus.disposition, /ATTENDVO_Voluntariado_Ausentes_Todos_Grados_Todas_Secciones_2025-03-04\.xlsx/);
  const rows = (await sheetValues(aus.buf, 'Participantes')).filter(r => /^C\d{4}$/.test(String(r[1])));
  assert.strictEqual(rows.length, 2);
  assert.ok(rows.every(r => r[5] === 'Ausente'));
  const g = await getFile(`/bulk/${b.id}/export?grade=11mo&section=A`);
  assert.match(g.disposition, /ATTENDVO_Voluntariado_11mo_Seccion_A_2025-03-04\.xlsx/);
  const gr = (await sheetValues(g.buf, 'Participantes')).filter(r => /^C\d{4}$/.test(String(r[1])));
  assert.strictEqual(gr.length, 20);
  assert.ok(gr.every(r => r[3] === '11mo'));
  const sm = await sheetValues(all.buf, 'Resumen');
  assert.ok(sm.some(r => r[0] === 'Presentes' && r[1] === 37) && sm.some(r => r[0] === 'Ausentes' && r[1] === 2));
  // sin coincidencias: 422 claro; estado invalido: 400
  assert.strictEqual((await getFile(`/bulk/${b.id}/export?status=ABSENT&grade=nada`)).status, 422);
  assert.strictEqual((await getFile(`/bulk/${b.id}/export?status=XX`)).status, 400);
  assert.strictEqual((await getFile(`/bulk/${b.id}/export`, as('TEACHER'))).status, 403);
});

test('Excel de un registro oficial usa Registro_Masivo y refleja lo que realmente quedo (conflictos respetados)', async () => {
  addStudents(4, [G8A]);
  db.attendance.push({ id: 'attR', date: D(DATE), status: 'PRESENT', checkInTime: new Date(), isManual: false, source: null, studentId: 's1' });
  const b = await draft({ overrides: { s1: 'ABSENT' } });
  await confirm(b.id, { conflictPolicy: 'KEEP' });
  const f = await getFile(`/bulk/${b.id}/export`);
  assert.match(f.disposition, /ATTENDVO_Registro_Masivo_Todos_Grados_Todas_Secciones_/);
  const rows = (await sheetValues(f.buf, 'Participantes')).filter(r => /^C\d{4}$/.test(String(r[1])));
  const s1 = rows.find(r => r[1] === 'C0001');
  assert.deepStrictEqual([s1[5], s1[6]], ['Presente', 'RFID'], 'se respeto el registro RFID existente');
});

test('historial de actividades en Excel', async () => {
  addStudents(6, [G8A]);
  const b = await draft({ overrides: { s1: 'ABSENT' } });
  await confirm(b.id);
  const f = await getFile(`/bulk/export/history?from=2025-03-01&to=2025-03-31`);
  assert.strictEqual(f.status, 200);
  assert.strictEqual(f.disposition, 'attachment; filename="ATTENDVO_Historial_Actividades_2025-03-01_al_2025-03-31.xlsx"');
  const rows = await sheetValues(f.buf, 'Historial');
  assert.ok(rows.some(r => r[1] === 'Voluntariado institucional' && r[4] === 'Confirmado' && r[5] === 5 && r[6] === 1));
  assert.strictEqual((await getFile('/bulk/export/history?from=2025-04-01&to=2025-03-01')).status, 400);
});
