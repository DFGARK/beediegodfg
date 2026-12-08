const test = require('node:test');
const assert = require('node:assert');
const { recordingPrisma, stubPrisma, startApp, call } = require('./helpers');

const prisma = recordingPrisma({
  'nonSchoolDay.findMany': [{ id: 'n1', date: new Date('2026-12-08T00:00:00Z'), name: 'Feriado' }],
  'nonSchoolDay.create': (a) => ({ id: 'n2', ...a.data }),
  'nonSchoolDay.deleteMany': (a) => ({ count: a.where.schoolId === 'A' && a.where.id === 'n1' ? 1 : 0 }),
});
stubPrisma(prisma);
let app;
test.before(async () => { app = await startApp({ '/calendar': require('../src/routes/calendar') }); });
test.after(() => app.close());

const as = (role, schoolId = 'A') => ({ id: `u-${role}`, role, schoolId });

test('todos los roles consultan; solo ADMIN/DIRECTOR/COORDINATOR modifican', async () => {
  assert.strictEqual((await call(app.url, 'GET', '/calendar?year=2026', { user: as('TEACHER') })).status, 200);
  for (const role of ['TEACHER', 'SECRETARY']) {
    assert.strictEqual((await call(app.url, 'POST', '/calendar', { user: as(role), body: { date: '2026-12-25', name: 'Navidad' } })).status, 403, role);
    assert.strictEqual((await call(app.url, 'DELETE', '/calendar/n1', { user: as(role) })).status, 403, role);
  }
  assert.strictEqual((await call(app.url, 'POST', '/calendar', { user: as('COORDINATOR'), body: { date: '2026-12-25', name: 'Navidad' } })).status, 201);
});

test('valida fecha y nombre; el borrado esta limitado al colegio', async () => {
  const u = as('ADMIN');
  assert.strictEqual((await call(app.url, 'POST', '/calendar', { user: u, body: { date: '25/12/2026', name: 'x' } })).status, 400);
  assert.strictEqual((await call(app.url, 'POST', '/calendar', { user: u, body: { date: '2026-12-25', name: ' ' } })).status, 400);
  assert.strictEqual((await call(app.url, 'GET', '/calendar?year=1800', { user: u })).status, 400);
  assert.strictEqual((await call(app.url, 'DELETE', '/calendar/n1', { user: as('ADMIN', 'B') })).status, 404);
  assert.strictEqual((await call(app.url, 'DELETE', '/calendar/n1', { user: u })).status, 200);
  assert.strictEqual(prisma.called('nonSchoolDay.create')[0].args.data.schoolId, 'A');
});
