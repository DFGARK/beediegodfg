const test = require('node:test');
const assert = require('node:assert');
const bcrypt = require('bcryptjs');
const { recordingPrisma, stubPrisma, startApp, call } = require('./helpers');

// Cambio de contrasena propia y edicion de usuarios por el administrador.
const prisma = recordingPrisma({
  'user.updateMany': (a) => ({ count: a.where.schoolId === 'A' && ['u1', 'u2'].includes(a.where.id) ? 1 : 0 }),
  'user.update': (a) => ({ id: a.where.id }),
});
stubPrisma(prisma);
const auth = require('../src/routes/auth');
const settings = require('../src/routes/settings');

const hash = bcrypt.hashSync('actual-segura-1', 4);
const admin = { id: 'u1', role: 'ADMIN', schoolId: 'A', passwordHash: hash };
const teacher = { id: 'u2', role: 'TEACHER', schoolId: 'A', passwordHash: hash };

let app;
test.before(async () => { app = await startApp({ '/auth': auth, '/settings': settings }); });
test.after(() => app.close());

test('cambiar mi contrasena: pide la actual correcta y minimo 8 caracteres', async () => {
  const put = (body) => call(app.url, 'PUT', '/auth/password', { user: teacher, body });
  assert.strictEqual((await put({ currentPassword: 'mala-mala-1', newPassword: 'nueva-segura-1' })).status, 400);
  assert.strictEqual((await put({ currentPassword: 'actual-segura-1', newPassword: 'corta' })).status, 400);
  assert.strictEqual(prisma.called('user.update').length, 0);
  const ok = await put({ currentPassword: 'actual-segura-1', newPassword: 'nueva-segura-1' });
  assert.strictEqual(ok.status, 200);
  const upd = prisma.called('user.update').at(-1).args;
  assert.strictEqual(upd.where.id, 'u2');
  assert.ok(await bcrypt.compare('nueva-segura-1', upd.data.passwordHash));
});

test('sin sesion no se cambia la contrasena', async () => {
  assert.strictEqual((await call(app.url, 'PUT', '/auth/password', { body: { currentPassword: 'x', newPassword: 'nueva-segura-1' } })).status, 401);
});

test('admin edita rol, estado y restablece contrasena; un docente no puede', async () => {
  assert.strictEqual((await call(app.url, 'PUT', '/settings/users/u2', { user: teacher, body: { role: 'ADMIN' } })).status, 403);
  const r = await call(app.url, 'PUT', '/settings/users/u2', { user: admin, body: { role: 'COORDINATOR', isActive: true, password: 'temporal-123' } });
  assert.strictEqual(r.status, 200);
  const data = prisma.called('user.updateMany').at(-1).args.data;
  assert.strictEqual(data.role, 'COORDINATOR');
  assert.strictEqual(data.isActive, true);
  assert.ok(await bcrypt.compare('temporal-123', data.passwordHash));
});

test('editar usuario: valida datos, otro colegio 404, admin no se quita su rol ni se desactiva', async () => {
  const put = (id, body) => call(app.url, 'PUT', `/settings/users/${id}`, { user: admin, body });
  assert.strictEqual((await put('u2', { role: 'ROOT' })).status, 400);
  assert.strictEqual((await put('u2', { password: 'corta' })).status, 400);
  assert.strictEqual((await put('u2', { isActive: 'si' })).status, 400);
  assert.strictEqual((await put('u2', {})).status, 400);
  assert.strictEqual((await put('u9', { firstName: 'X' })).status, 404);
  assert.strictEqual((await put('u1', { role: 'TEACHER' })).status, 400);
  assert.strictEqual((await put('u1', { isActive: false })).status, 400);
  assert.strictEqual((await put('u1', { password: 'mi-nueva-123' })).status, 200);
});
