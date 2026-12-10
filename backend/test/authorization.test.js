const test = require('node:test');
const assert = require('node:assert');
const { recordingPrisma, stubPrisma, startApp, call } = require('./helpers');

// Datos: el estudiante st1, el grado g1, el lector r1, la excusa e1 y el usuario u2 son del colegio A.
const OWN = 'A';
const inA = (args) => (args.where.schoolId === OWN || args.where.student?.schoolId === OWN) ? { id: args.where.id } : null;
const prisma = recordingPrisma({
  'student.findFirst': (a) => (a.where.schoolId === OWN && a.where.id === 'st1' ? { id: 'st1', schoolId: OWN } : null),
  'grade.findFirst': (a) => (a.where.schoolId === OWN && a.where.id === 'g1' ? { id: 'g1', _count: { students: 0 } } : null),
  'reader.findFirst': (a) => (a.where.schoolId === OWN && a.where.id === 'r1' ? { id: 'r1' } : null),
  'student.create': (a) => ({ id: 'new', ...a.data }),
  'student.update': (a) => ({ id: a.where.id, ...a.data }),
  'attendance.findMany': [],
  'attendance.upsert': (a) => ({ id: 'att', ...a.create, student: { id: 'st1', schoolId: OWN }, reader: null }),
  'excuse.findFirst': (a) => (a.where.student?.schoolId === OWN && a.where.id === 'e1' ? { id: 'e1', status: 'PENDING', studentId: 'st1' } : null),
  'excuse.update': { id: 'e1' },
  'excuse.create': (a) => ({ id: 'ex', ...a.data, student: {} }),
  'excuseAudit.create': {},
  'user.updateMany': (a) => ({ count: a.where.schoolId === OWN && a.where.id === 'u2' ? 1 : 0 }),
  'grade.delete': { id: 'g1' },
  'reader.update': (a) => ({ id: a.where.id }),
});
stubPrisma(prisma);

const students = require('../src/routes/students');
const attendance = require('../src/routes/attendance');
const excuses = require('../src/routes/excuses');
const grades = require('../src/routes/grades');
const readers = require('../src/routes/readers');
const settings = require('../src/routes/settings');

let app;
test.before(async () => {
  app = await startApp({
    '/students': students, '/attendance': attendance, '/excuses': excuses,
    '/grades': grades, '/readers': readers, '/settings': settings,
  });
});
test.after(() => app.close());
test.beforeEach(() => { prisma.calls.length = 0; });

const as = (role, schoolId = OWN) => ({ id: 'u1', role, schoolId });
const admin = as('ADMIN');
const outsider = as('ADMIN', 'B'); // administrador de OTRO colegio

test('sin sesion: 401 en rutas protegidas', async () => {
  assert.strictEqual((await call(app.url, 'GET', '/students/st1')).status, 401);
});

test('estudiante de otro colegio: 404 en consulta, stats, historial, edicion, tarjeta y baja', async () => {
  const cases = [
    ['GET', '/students/st1'], ['GET', '/students/st1/stats'], ['GET', '/attendance/student/st1/history'],
    ['PUT', '/students/st1', { firstName: 'X' }], ['PATCH', '/students/st1/rfid', { rfidUid: 'D0CB8A5F' }], ['GET', '/students/st1/card-history'],
    ['DELETE', '/students/st1'],
  ];
  for (const [m, p, body] of cases) {
    const r = await call(app.url, m, p, { user: outsider, body });
    assert.strictEqual(r.status, 404, `${m} ${p}`);
  }
  assert.strictEqual(prisma.called('student.update').length, 0);
  assert.strictEqual(prisma.called('attendance.findMany').length, 0);
});

test('el mismo estudiante si es accesible para su propio colegio', async () => {
  assert.strictEqual((await call(app.url, 'GET', '/attendance/student/st1/history', { user: admin })).status, 200);
  assert.strictEqual((await call(app.url, 'DELETE', '/students/st1', { user: admin })).status, 200);
});

test('crear estudiante: ignora schoolId, isActive ajenos y campos no permitidos (asignacion masiva)', async () => {
  const r = await call(app.url, 'POST', '/students', {
    user: admin,
    body: { studentCode: 'E1', firstName: 'Ana', lastName: 'P', gradeId: 'g1', schoolId: 'B', id: 'robado', createdAt: '2000-01-01', passwordHash: 'x' },
  });
  assert.strictEqual(r.status, 201);
  const data = prisma.called('student.create')[0].args.data;
  assert.strictEqual(data.schoolId, 'A');
  for (const k of ['id', 'createdAt', 'passwordHash']) assert.ok(!(k in data), k);
});

test('crear estudiante en un grado de otro colegio: 400', async () => {
  const r = await call(app.url, 'POST', '/students', {
    user: outsider, body: { studentCode: 'E1', firstName: 'Ana', lastName: 'P', gradeId: 'g1' },
  });
  assert.strictEqual(r.status, 400);
  assert.strictEqual(prisma.called('student.create').length, 0);
});

test('editar estudiante: schoolId no se puede cambiar y mover a un grado ajeno falla', async () => {
  const ok = await call(app.url, 'PUT', '/students/st1', { user: admin, body: { firstName: 'Nuevo', schoolId: 'B' } });
  assert.strictEqual(ok.status, 200);
  assert.ok(!('schoolId' in prisma.called('student.update')[0].args.data));
  prisma.calls.length = 0;
  const bad = await call(app.url, 'PUT', '/students/st1', { user: admin, body: { gradeId: 'gAjeno' } });
  assert.strictEqual(bad.status, 400);
  assert.strictEqual(prisma.called('student.update').length, 0);
});

test('docente: puede consultar pero no modificar estudiantes, excusas, grados ni lectores', async () => {
  const t = as('TEACHER');
  const denied = [
    ['POST', '/students', { studentCode: 'E', firstName: 'a', lastName: 'b', gradeId: 'g1' }], ['PUT', '/students/st1', {}],
    ['DELETE', '/students/st1'], ['POST', '/excuses', { studentId: 'st1', reason: 'x' }], ['DELETE', '/excuses/e1'],
    ['POST', '/grades', { name: '1', section: 'A' }], ['DELETE', '/grades/g1'], ['POST', '/readers', { id: 'r', name: 'n' }],
    ['PUT', '/readers/r1', {}], ['DELETE', '/readers/r1'], ['GET', '/settings/users'], ['POST', '/settings/users', {}],
  ];
  for (const [m, p, body] of denied) {
    assert.strictEqual((await call(app.url, m, p, { user: t, body })).status, 403, `${m} ${p}`);
  }
  assert.strictEqual((await call(app.url, 'GET', '/students/st1', { user: t })).status, 200);
});

test('docente si puede registrar asistencia manual; estado invalido o estudiante ajeno no', async () => {
  const t = as('TEACHER');
  assert.strictEqual((await call(app.url, 'POST', '/attendance/manual', { user: t, body: { studentId: 'st1', status: 'LATE' } })).status, 200);
  assert.strictEqual((await call(app.url, 'POST', '/attendance/manual', { user: t, body: { studentId: 'st1', status: 'XX' } })).status, 400);
  assert.strictEqual((await call(app.url, 'POST', '/attendance/manual', { user: as('TEACHER', 'B'), body: { studentId: 'st1', status: 'LATE' } })).status, 404);
});

test('excusas, grados, lectores y usuarios de otro colegio: 404 y no se modifica nada', async () => {
  assert.strictEqual((await call(app.url, 'DELETE', '/excuses/e1', { user: outsider })).status, 404);
  assert.strictEqual((await call(app.url, 'DELETE', '/grades/g1', { user: outsider })).status, 404);
  assert.strictEqual((await call(app.url, 'PUT', '/readers/r1', { user: outsider, body: { name: 'x' } })).status, 404);
  assert.strictEqual((await call(app.url, 'DELETE', '/readers/r1', { user: outsider })).status, 404);
  assert.strictEqual((await call(app.url, 'DELETE', '/settings/users/u2', { user: outsider })).status, 404);
  assert.strictEqual(prisma.called('grade.delete').length, 0);
  assert.strictEqual(prisma.called('reader.update').length, 0);
});

test('excusa: estudiante ajeno 404, motivo vacio 400, tipo invalido 400, dentro del colegio 201', async () => {
  assert.strictEqual((await call(app.url, 'POST', '/excuses', { user: outsider, body: { studentId: 'st1', reason: 'x' } })).status, 404);
  assert.strictEqual((await call(app.url, 'POST', '/excuses', { user: admin, body: { studentId: 'st1', reason: ' ' } })).status, 400);
  assert.strictEqual((await call(app.url, 'POST', '/excuses', { user: admin, body: { studentId: 'st1', reason: 'x', type: 'RARO' } })).status, 400);
  assert.strictEqual((await call(app.url, 'POST', '/excuses', { user: admin, body: { studentId: 'st1', reason: 'cita medica', type: 'MEDICAL' } })).status, 201);
});

test('usuarios: valida contrasena corta y rol invalido; un admin no se desactiva a si mismo', async () => {
  const base = { email: 'a@b.com', firstName: 'A', lastName: 'B' };
  assert.strictEqual((await call(app.url, 'POST', '/settings/users', { user: admin, body: { ...base, password: 'corta' } })).status, 400);
  assert.strictEqual((await call(app.url, 'POST', '/settings/users', { user: admin, body: { ...base, password: 'larga-segura-1', role: 'ROOT' } })).status, 400);
  assert.strictEqual((await call(app.url, 'DELETE', '/settings/users/u1', { user: admin })).status, 400);
  assert.strictEqual((await call(app.url, 'DELETE', '/settings/users/u2', { user: admin })).status, 200);
});

test('grado con estudiantes no se elimina (409)', async () => {
  prisma.calls.length = 0;
  const r = recordingPrisma({ 'grade.findFirst': { id: 'g1', _count: { students: 3 } } });
  stubPrisma(r);
  delete require.cache[require.resolve('../src/controllers/gradesController')];
  const { deleteGrade } = require('../src/controllers/gradesController');
  const { fakeRes } = require('./helpers');
  const res = fakeRes();
  await deleteGrade({ params: { id: 'g1' }, user: admin }, res);
  assert.strictEqual(res.statusCode, 409);
  assert.strictEqual(r.called('grade.delete').length, 0);
});
