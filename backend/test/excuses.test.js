const test = require('node:test');
const assert = require('node:assert');
const { recordingPrisma, stubPrisma, startApp, call } = require('./helpers');

const S = (over = {}) => ({ id: 'e1', status: 'PENDING', studentId: 'st1', type: 'MEDICAL', reason: 'x', createdAt: new Date('2026-12-01T15:00:00Z'), dateFrom: new Date('2026-12-07T00:00:00Z'), dateTo: new Date('2026-12-09T00:00:00Z'), ...over });
let current = S();
let reviewCount = 1;
const attendanceByDay = new Map(); // 'AAAA-MM-DD' -> registro existente
const prisma = recordingPrisma({
  'student.findFirst': (a) => (a.where.schoolId === 'A' && a.where.id === 'st1' ? { id: 'st1' } : null),
  'excuse.count': 7,
  'excuse.findMany': [S()],
  'excuse.findFirst': (a) => (a.where.student?.schoolId === 'A' || a.where.id ? { ...current, student: { id: 'st1' } } : null),
  'excuse.create': (a) => ({ id: 'new', createdAt: new Date(), ...a.data, student: { id: 'st1' } }),
  'excuse.update': (a) => ({ ...current, ...a.data }),
  'excuse.updateMany': () => ({ count: reviewCount }),
  'excuseAudit.create': (a) => a.data,
  'calendarException.findMany': [{ id: 'cx1', name: 'Feriado de prueba', type: 'HOLIDAY', scope: 'SCHOOL', scopes: [], dateFrom: new Date('2026-12-08T00:00:00Z'), dateTo: new Date('2026-12-08T00:00:00Z'), countsAttendance: false, separateAttendance: false, createdAt: new Date('2026-01-01') }],
  'attendance.findUnique': (a) => attendanceByDay.get(a.where.studentId_date.date.toISOString().slice(0, 10)) || null,
  'attendance.create': (a) => ({ id: 'att', ...a.data }),
  'attendance.update': (a) => ({ id: a.where.id, ...a.data }),
});
stubPrisma(prisma);
const router = require('../src/routes/excuses');

let app;
test.before(async () => { app = await startApp({ '/excuses': router }); });
test.after(() => app.close());
test.beforeEach(() => { prisma.calls.length = 0; current = S(); reviewCount = 1; attendanceByDay.clear(); });

const as = (role, schoolId = 'A') => ({ id: `u-${role}`, role, schoolId, firstName: role });
const coord = as('COORDINATOR');

test('listado: filtros simultaneos llegan a la consulta y el resultado se pagina', async () => {
  const r = await call(app.url, 'GET', '/excuses?q=andrea%20lopez&grade=11mo%20HS&section=A&type=MEDICAL&status=PENDING&from=2026-12-01&to=2026-12-31&page=2&pageSize=10', { user: as('TEACHER') });
  assert.strictEqual(r.status, 200);
  assert.deepStrictEqual([r.body.total, r.body.page, r.body.pageSize, r.body.pages], [7, 2, 10, 1]);
  const { where, skip, take } = prisma.called('excuse.findMany')[0].args;
  assert.strictEqual(where.deletedAt, null);
  assert.strictEqual(where.student.schoolId, 'A');
  assert.deepStrictEqual(where.student.grade, { name: '11mo HS', section: 'A' });
  assert.strictEqual(where.student.AND.length, 2); // "andrea" y "lopez"
  assert.strictEqual(where.type, 'MEDICAL');
  assert.strictEqual(where.status, 'PENDING');
  assert.ok(where.OR, 'filtro de fechas por solape');
  assert.deepStrictEqual([skip, take], [10, 10]);
  assert.deepStrictEqual(prisma.called('excuse.count')[0].args.where, where);
});

test('listado: cada filtro funciona solo y valores invalidos dan 400', async () => {
  for (const q of ['type=MEDICAL', 'status=APPROVED', 'grade=8vo', 'section=B', 'q=ruiz', 'studentId=st1', 'from=2026-12-01']) {
    prisma.calls.length = 0;
    assert.strictEqual((await call(app.url, 'GET', `/excuses?${q}`, { user: coord })).status, 200, q);
  }
  for (const q of ['type=XX', 'status=ZZ', 'from=ayer', 'from=2026-12-10&to=2026-12-01']) {
    assert.strictEqual((await call(app.url, 'GET', `/excuses?${q}`, { user: coord })).status, 400, q);
  }
});

test('listado: pageSize se limita a 100 y no se devuelve correo ni telefono del estudiante', async () => {
  await call(app.url, 'GET', '/excuses?pageSize=5000', { user: coord });
  const args = prisma.called('excuse.findMany')[0].args;
  assert.strictEqual(args.take, 100);
  const sel = args.select.student.select;
  assert.ok(!('email' in sel) && !('phone' in sel) && !('birthDate' in sel) && !('address' in sel));
});

test('crear: queda PENDIENTE, con autor, rango de dias y auditoria', async () => {
  const r = await call(app.url, 'POST', '/excuses', { user: as('SECRETARY'), body: { studentId: 'st1', reason: 'Cita', type: 'MEDICAL', dateFrom: '2026-12-07', dateTo: '2026-12-09', status: 'APPROVED' } });
  assert.strictEqual(r.status, 201);
  const data = prisma.called('excuse.create')[0].args.data;
  assert.strictEqual(data.status, 'PENDING'); // no se puede crear ya aprobada
  assert.strictEqual(data.createdBy, 'SECRETARY');
  assert.strictEqual(data.dateFrom.toISOString(), '2026-12-07T00:00:00.000Z');
  assert.strictEqual(data.dateTo.toISOString(), '2026-12-09T00:00:00.000Z');
  assert.strictEqual(prisma.called('excuseAudit.create')[0].args.data.action, 'CREATED');
});

test('crear: un solo dia por defecto, y valida rango, motivo y estudiante', async () => {
  const mk = (b, u = coord) => call(app.url, 'POST', '/excuses', { user: u, body: { studentId: 'st1', reason: 'x', ...b } });
  assert.strictEqual((await mk({ dateFrom: '2026-12-07' })).status, 201);
  const d = prisma.called('excuse.create')[0].args.data;
  assert.strictEqual(d.dateTo.toISOString(), d.dateFrom.toISOString());
  assert.strictEqual((await mk({ dateFrom: '2026-12-10', dateTo: '2026-12-01' })).status, 400);
  assert.strictEqual((await mk({ dateFrom: '2026-01-01', dateTo: '2026-12-31' })).status, 400);
  assert.strictEqual((await mk({ dateFrom: '31/12/2026' })).status, 400);
  assert.strictEqual((await mk({ reason: '' })).status, 400);
  assert.strictEqual((await mk({}, as('COORDINATOR', 'B'))).status, 404);
});

test('docentes y roles sin permiso no crean, editan, aprueban ni eliminan', async () => {
  const t = as('TEACHER');
  for (const [m, p, b] of [['POST', '/excuses', { studentId: 'st1', reason: 'x' }], ['PUT', '/excuses/e1', {}], ['DELETE', '/excuses/e1'], ['POST', '/excuses/e1/approve'], ['POST', '/excuses/e1/reject']]) {
    assert.strictEqual((await call(app.url, m, p, { user: t, body: b })).status, 403, `${m} ${p}`);
  }
});

test('solo Coordinacion aprueba o rechaza (ni siquiera ADMIN/DIRECTOR/SECRETARY)', async () => {
  for (const role of ['ADMIN', 'DIRECTOR', 'SECRETARY', 'TEACHER']) {
    assert.strictEqual((await call(app.url, 'POST', '/excuses/e1/approve', { user: as(role) })).status, 403, role);
    assert.strictEqual((await call(app.url, 'POST', '/excuses/e1/reject', { user: as(role), body: { note: 'no' } })).status, 403, role);
  }
  assert.strictEqual(prisma.called('excuse.updateMany').length, 0);
});

test('aprobar: marca EXCUSADO solo dias lectivos, respeta feriados y asistencias ya presentes, y audita', async () => {
  // Rango lun 7 - mie 9 dic; el 8 es feriado (registrado); el 9 ya tiene PRESENT; el 7 estaba ausente.
  attendanceByDay.set('2026-12-07', { id: 'a7', status: 'ABSENT' });
  attendanceByDay.set('2026-12-09', { id: 'a9', status: 'PRESENT' });
  const r = await call(app.url, 'POST', '/excuses/e1/approve', { user: coord, body: { note: 'ok' } });
  assert.strictEqual(r.status, 200);
  const upd = prisma.called('excuse.updateMany')[0].args;
  assert.deepStrictEqual(upd.where.status, { in: ['PENDING', 'NEEDS_INFO'] }); // tambien se decide una que "requiere informacion"
  assert.strictEqual(upd.data.status, 'APPROVED');
  assert.strictEqual(upd.data.approvedBy, 'COORDINATOR');
  assert.deepStrictEqual(prisma.called('attendance.update').map(c => [c.args.where.id, c.args.data.status]), [['a7', 'EXCUSED']]);
  assert.strictEqual(prisma.called('attendance.create').length, 0); // el 8 es feriado y el 9 ya estaba presente
  const au = prisma.called('excuseAudit.create')[0].args.data;
  assert.strictEqual(au.action, 'APPROVED');
  assert.strictEqual(au.details.attendancesUpdated, 1);
});

test('aprobar un dia sin registro crea la asistencia EXCUSADA', async () => {
  current = S({ dateFrom: new Date('2026-12-07T00:00:00Z'), dateTo: new Date('2026-12-07T00:00:00Z') });
  await call(app.url, 'POST', '/excuses/e1/approve', { user: coord });
  const c = prisma.called('attendance.create');
  assert.strictEqual(c.length, 1);
  assert.strictEqual(c[0].args.data.status, 'EXCUSED');
  assert.strictEqual(c[0].args.data.date.toISOString(), '2026-12-07T00:00:00.000Z');
});

test('aprobar no toca fechas futuras', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-08T18:00:00Z') }); // hoy es 8-dic
  current = S({ dateFrom: new Date('2026-12-07T00:00:00Z'), dateTo: new Date('2026-12-11T00:00:00Z') });
  await call(app.url, 'POST', '/excuses/e1/approve', { user: coord });
  const dates = prisma.called('attendance.create').map(c => c.args.data.date.toISOString().slice(0, 10));
  assert.deepStrictEqual(dates, ['2026-12-07']); // el 8 es feriado; 9, 10 y 11 son futuros
});

test('rechazar exige motivo; una excusa ya revisada o revisada a la vez da 409', async () => {
  assert.strictEqual((await call(app.url, 'POST', '/excuses/e1/reject', { user: coord, body: {} })).status, 400);
  assert.strictEqual((await call(app.url, 'POST', '/excuses/e1/reject', { user: coord, body: { note: 'sin constancia' } })).status, 200);
  assert.strictEqual(prisma.called('excuseAudit.create').pop().args.data.action, 'REJECTED');
  assert.strictEqual(prisma.called('attendance.create').length + prisma.called('attendance.update').length, 0);
  current = S({ status: 'APPROVED' });
  assert.strictEqual((await call(app.url, 'POST', '/excuses/e1/approve', { user: coord })).status, 409);
  current = S(); reviewCount = 0; // otro coordinador se adelanto
  assert.strictEqual((await call(app.url, 'POST', '/excuses/e1/approve', { user: coord })).status, 409);
});

test('eliminar es baja logica con auditoria; nunca borra la fila ni elimina una aprobada', async () => {
  assert.strictEqual((await call(app.url, 'DELETE', '/excuses/e1', { user: as('SECRETARY') })).status, 200);
  assert.ok(prisma.called('excuse.update')[0].args.data.deletedAt instanceof Date);
  assert.strictEqual(prisma.called('excuse.delete').length + prisma.called('excuse.deleteMany').length, 0);
  assert.strictEqual(prisma.called('excuseAudit.create')[0].args.data.action, 'DELETED');
  current = S({ status: 'APPROVED' });
  assert.strictEqual((await call(app.url, 'DELETE', '/excuses/e1', { user: as('SECRETARY') })).status, 409);
});

test('editar: solo pendientes; no cambia estudiante ni estado', async () => {
  const ok = await call(app.url, 'PUT', '/excuses/e1', { user: as('SECRETARY'), body: { reason: 'Nuevo', studentId: 'otro', status: 'APPROVED', approvedBy: 'yo' } });
  assert.strictEqual(ok.status, 200);
  const data = prisma.called('excuse.update')[0].args.data;
  assert.deepStrictEqual(Object.keys(data), ['reason']);
  current = S({ status: 'REJECTED' });
  assert.strictEqual((await call(app.url, 'PUT', '/excuses/e1', { user: as('SECRETARY'), body: { reason: 'x' } })).status, 409);
});

test('excusa de otro colegio: 404 en detalle, edicion, revision y baja', async () => {
  prisma.calls.length = 0;
  const other = { ...as('COORDINATOR', 'B') };
  // findFirst del doble solo reconoce el colegio A cuando se filtra por student.schoolId
  const r = recordingPrisma({ 'excuse.findFirst': null });
  stubPrisma(r);
  for (const k of Object.keys(require.cache)) if (k.includes('excusesController') || k.includes('/routes/excuses')) delete require.cache[k];
  const app2 = await startApp({ '/excuses': require('../src/routes/excuses') });
  try {
    for (const [m, p, b] of [['GET', '/excuses/e1'], ['PUT', '/excuses/e1', { reason: 'x' }], ['POST', '/excuses/e1/approve'], ['POST', '/excuses/e1/reject', { note: 'n' }], ['DELETE', '/excuses/e1']]) {
      assert.strictEqual((await call(app2.url, m, p, { user: other, body: b })).status, 404, `${m} ${p}`);
    }
    assert.strictEqual(r.called('excuse.update').length + r.called('excuse.updateMany').length, 0);
  } finally { await app2.close(); }
});
