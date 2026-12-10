const test = require('node:test');
const assert = require('node:assert');
const { recordingPrisma, stubPrisma, startApp, call } = require('./helpers');

const ST = { id: 'st1', schoolId: 'A', studentCode: 'E-100', firstName: 'Ana', lastName: 'Prueba', rfidUid: '40C6D81C', isActive: true, grade: { name: '8vo', section: 'HS' } };
let counts = { attendance: 0, excuse: 0 };
const prisma = recordingPrisma({
  'student.findFirst': (a) => (a.where.schoolId === 'A' && a.where.id === 'st1' ? ST : null),
  'student.findMany': [],
  'student.update': (a) => ({ id: a.where.id, ...a.data }),
  'student.delete': { id: 'st1' },
  'attendance.count': () => counts.attendance, 'excuse.count': () => counts.excuse,
  'bulkAttendanceRecord.count': 0, 'activityAttendance.count': 0,
  'excuseAudit.deleteMany': {}, 'excuse.deleteMany': {}, 'guardianStudent.deleteMany': {}, 'familyNotification.deleteMany': {}, 'bulkAttendanceRecord.deleteMany': {}, 'activityAttendance.deleteMany': {}, 'attendance.deleteMany': {},
  'auditLog.create': {},
});
stubPrisma(prisma);
const students = require('../src/routes/students');
let app;
test.before(async () => { app = await startApp({ '/students': students }); });
test.after(() => app.close());
test.beforeEach(() => { prisma.calls.length = 0; counts = { attendance: 0, excuse: 0 }; });
const as = (role) => ({ id: 'u1', role, schoolId: 'A' });

test('desactivar libera la tarjeta (rfidUid = null) y deja auditoria', async () => {
  const r = await call(app.url, 'DELETE', '/students/st1', { user: as('SECRETARY') });
  assert.strictEqual(r.status, 200); assert.strictEqual(r.body.releasedCard, '40C6D81C');
  const upd = prisma.called('student.update')[0].args.data;
  assert.deepStrictEqual(upd, { isActive: false, rfidUid: null, rfidAssignedAt: null, rfidBlocked: false });
  assert.strictEqual(prisma.called('auditLog.create')[0].args.data.action, 'DEACTIVATE');
});

test('eliminacion permanente: solo ADMIN/DIRECTOR; SECRETARY y COORDINATOR reciben 403', async () => {
  for (const role of ['SECRETARY', 'COORDINATOR', 'TEACHER']) {
    assert.strictEqual((await call(app.url, 'DELETE', '/students/st1/permanent', { user: as(role), body: { confirmCode: 'E-100' } })).status, 403, role);
  }
  assert.strictEqual(prisma.called('student.delete').length, 0);
});

test('eliminacion permanente exige escribir el codigo del estudiante', async () => {
  const r = await call(app.url, 'DELETE', '/students/st1/permanent', { user: as('ADMIN'), body: { confirmCode: 'otro' } });
  assert.strictEqual(r.status, 400); assert.strictEqual(r.body.code, 'CONFIRM_REQUIRED');
  assert.strictEqual(prisma.called('student.delete').length, 0);
});

test('con asistencias registradas pide reconocerlo (409) y no borra nada', async () => {
  counts.attendance = 7;
  const r = await call(app.url, 'DELETE', '/students/st1/permanent', { user: as('ADMIN'), body: { confirmCode: 'E-100' } });
  assert.strictEqual(r.status, 409); assert.strictEqual(r.body.code, 'HAS_RECORDS'); assert.strictEqual(r.body.counts.attendances, 7);
  assert.strictEqual(prisma.called('student.delete').length, 0);
  assert.strictEqual(prisma.called('attendance.deleteMany').length, 0);
});

test('eliminacion permanente confirmada: borra dependientes y estudiante en orden, con auditoria', async () => {
  counts.attendance = 7; counts.excuse = 1;
  const r = await call(app.url, 'DELETE', '/students/st1/permanent', { user: as('DIRECTOR'), body: { confirmCode: 'E-100', acknowledgeRecords: true } });
  assert.strictEqual(r.status, 200); assert.strictEqual(r.body.releasedCard, '40C6D81C');
  const order = prisma.calls.filter(c => /deleteMany|\.delete$/.test(`${c.model}.${c.method}`) || c.method === 'delete').map(c => `${c.model}.${c.method}`);
  assert.deepStrictEqual(order, ['excuseAudit.deleteMany', 'excuse.deleteMany', 'guardianStudent.deleteMany', 'familyNotification.deleteMany', 'bulkAttendanceRecord.deleteMany', 'activityAttendance.deleteMany', 'attendance.deleteMany', 'student.delete']);
  assert.strictEqual(prisma.called('auditLog.create')[0].args.data.action, 'DELETE_PERMANENT');
});

test('vista previa: cuenta lo que se borraria y no borra', async () => {
  counts.attendance = 3;
  const r = await call(app.url, 'GET', '/students/st1/delete-preview', { user: as('ADMIN') });
  assert.strictEqual(r.status, 200); assert.strictEqual(r.body.counts.attendances, 3); assert.strictEqual(r.body.rfidUid, '40C6D81C');
  assert.strictEqual(prisma.called('student.delete').length, 0);
});

test('estudiante de otro colegio: 404 en vista previa y eliminacion', async () => {
  const other = { id: 'u9', role: 'ADMIN', schoolId: 'B' };
  assert.strictEqual((await call(app.url, 'GET', '/students/st1/delete-preview', { user: other })).status, 404);
  assert.strictEqual((await call(app.url, 'DELETE', '/students/st1/permanent', { user: other, body: { confirmCode: 'E-100' } })).status, 404);
});

// ---- Regresion: el listado mostraba 1 solo estudiante ----
test('GET /students sin limit NO aplica take (devuelve todos); con limit se respeta y se topa en 500', async () => {
  prisma.calls.length = 0;
  await call(app.url, 'GET', '/students', { user: as('ADMIN') });
  assert.strictEqual(prisma.called('student.findMany')[0].args.take, undefined);
  await call(app.url, 'GET', '/students?limit=10', { user: as('ADMIN') });
  assert.strictEqual(prisma.called('student.findMany')[1].args.take, 10);
  await call(app.url, 'GET', '/students?limit=99999', { user: as('ADMIN') });
  assert.strictEqual(prisma.called('student.findMany')[2].args.take, 500);
  await call(app.url, 'GET', '/students?limit=abc', { user: as('ADMIN') });
  assert.strictEqual(prisma.called('student.findMany')[3].args.take, undefined);
});
