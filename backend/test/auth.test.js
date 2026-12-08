const test = require('node:test');
const assert = require('node:assert');
const bcrypt = require('bcryptjs');
const express = require('express');
const { recordingPrisma, stubPrisma, startApp, call, token, userStore } = require('./helpers');

const hash = bcrypt.hashSync('Clave-correcta-1', 4);
const dbUser = { id: 'u1', email: 'Admin@Beehive.edu.gt', passwordHash: hash, firstName: 'Ad', role: 'ADMIN', schoolId: 'A', isActive: true, school: { id: 'A' } };
let findFirst = (a) => (a.where.email.equals.toLowerCase() === 'admin@beehive.edu.gt' ? dbUser : null);
const prisma = recordingPrisma({
  'user.findFirst': (a) => findFirst(a),
  'student.findMany': () => { throw new Error('PrismaClientKnownRequestError: relation "Student" does not exist at C:\\srv\\db.js:42'); },
});
stubPrisma(prisma);

const authRoutes = require('../src/routes/auth');
const students = require('../src/routes/students');
const { errorHandler, notFound } = require('../src/lib/errors');

let app;
test.before(async () => {
  // Misma forma que server.js: trust proxy para que req.ip sea el cliente real.
  app = await startApp({ '/auth': authRoutes, '/students': students });
});
test.after(() => app.close());

const login = (email, password, ip) => call(app.url, 'POST', '/auth/login', { body: { email, password }, headers: ip ? { 'x-forwarded-for': ip } : {} });

test('login correcto (sin distinguir mayusculas) devuelve token y no expone passwordHash', async () => {
  const r = await login('  admin@beehive.edu.gt ', 'Clave-correcta-1');
  assert.strictEqual(r.status, 200);
  assert.ok(r.body.token);
  assert.ok(!('passwordHash' in r.body.user));
});

test('contrasena incorrecta y usuario inexistente dan el mismo mensaje 401', async () => {
  const a = await login('admin@beehive.edu.gt', 'mala');
  const b = await login('nadie@beehive.edu.gt', 'mala');
  assert.strictEqual(a.status, 401);
  assert.deepStrictEqual(a.body, b.body);
});

test('usuario desactivado no puede iniciar sesion', async () => {
  const old = findFirst;
  findFirst = () => ({ ...dbUser, isActive: false });
  assert.strictEqual((await login('admin@beehive.edu.gt', 'Clave-correcta-1')).status, 401);
  findFirst = old;
});

test('entradas que no son texto: 400 (antes podian provocar errores 500)', async () => {
  for (const body of [{}, { email: 'a' }, { email: { $ne: 1 }, password: 'x' }, { email: 'a@b.c', password: 123 }]) {
    const r = await call(app.url, 'POST', '/auth/login', { body });
    assert.strictEqual(r.status, 400, JSON.stringify(body));
  }
});

test('tras 10 intentos fallidos se bloquea con 429 y Retry-After; otro correo no se ve afectado', async () => {
  const email = 'bloqueado@beehive.edu.gt';
  for (let i = 0; i < 10; i++) assert.strictEqual((await login(email, 'mala')).status, 401, `intento ${i + 1}`);
  const res = await fetch(app.url + '/auth/login', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password: 'mala' }),
  });
  assert.strictEqual(res.status, 429);
  assert.ok(Number(res.headers.get('retry-after')) > 0);
  // Ni siquiera la contrasena correcta pasa mientras dura el bloqueo.
  assert.strictEqual((await login(email, 'Clave-correcta-1')).status, 429);
  // Otro correo desde la misma IP sigue pudiendo entrar.
  assert.strictEqual((await login('admin@beehive.edu.gt', 'Clave-correcta-1')).status, 200);
});

test('el limite cuenta por IP+correo y se reinicia al acertar', async () => {
  const { createLimiter } = require('../src/lib/rateLimit');
  const l = createLimiter({ max: 3, windowMs: 60_000 });
  for (let i = 0; i < 3; i++) l.fail('k');
  assert.ok(l.blockedFor('k') > 0);
  assert.strictEqual(l.blockedFor('otro'), 0);
  l.reset('k');
  assert.strictEqual(l.blockedFor('k'), 0);
});

test('la ventana del limite vence', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 0 });
  const { createLimiter } = require('../src/lib/rateLimit');
  const l = createLimiter({ max: 1, windowMs: 1000 });
  l.fail('k');
  assert.ok(l.blockedFor('k') > 0);
  t.mock.timers.tick(1500);
  assert.strictEqual(l.blockedFor('k'), 0);
});

test('un token vigente de un usuario desactivado o borrado ya no sirve (HTTP)', async () => {
  const u = { id: 'ux', role: 'ADMIN', schoolId: 'A' };
  assert.strictEqual((await call(app.url, 'GET', '/auth/me', { user: u })).status, 200);
  const t = token(u);
  userStore.set('ux', { ...u, isActive: false }); // el administrador lo desactiva
  const r = await fetch(app.url + '/auth/me', { headers: { authorization: `Bearer ${t}` } });
  assert.strictEqual(r.status, 401);
  userStore.delete('ux'); // o lo elimina
  assert.strictEqual((await fetch(app.url + '/auth/me', { headers: { authorization: `Bearer ${t}` } })).status, 401);
});

test('el rol sale de la BD: un token de ADMIN de alguien degradado a TEACHER ya no escribe', async () => {
  const t = token({ id: 'uy', role: 'ADMIN', schoolId: 'A' });
  userStore.set('uy', { id: 'uy', role: 'TEACHER', schoolId: 'A', isActive: true });
  const r = await fetch(app.url + '/students', {
    method: 'POST', headers: { authorization: `Bearer ${t}`, 'content-type': 'application/json' },
    body: JSON.stringify({ studentCode: 'E', firstName: 'a', lastName: 'b', gradeId: 'g' }),
  });
  assert.strictEqual(r.status, 403);
});

test('un fallo interno no filtra el mensaje de Prisma ni rutas del servidor', async () => {
  const origError = console.error; const logged = [];
  console.error = (...a) => logged.push(a.join(' '));
  try {
    const r = await call(app.url, 'GET', '/students', { user: { id: 'u2', role: 'ADMIN', schoolId: 'A' } });
    assert.strictEqual(r.status, 500);
    assert.deepStrictEqual(r.body, { error: 'Error interno del servidor' });
    assert.ok(logged.some(l => l.includes('does not exist')), 'el detalle queda en el log del servidor');
  } finally { console.error = origError; }
});

test('errorHandler: JSON roto 400, cuerpo grande 413, origen CORS 403, otro 500 generico', async () => {
  const a = express();
  a.use(express.json({ limit: '10b' }));
  a.post('/x', (req, res) => res.json({ ok: 1 }));
  a.get('/cors', (req, res, next) => { const e = new Error('Origen no permitido por CORS: x'); e.status = 403; e.expose = true; next(e); });
  a.get('/boom', (req, res, next) => next(new Error('secreto interno')));
  a.use(notFound);
  a.use(errorHandler);
  const s = a.listen(0); await new Promise(r => s.once('listening', r));
  const base = `http://127.0.0.1:${s.address().port}`;
  const post = (body) => fetch(base + '/x', { method: 'POST', headers: { 'content-type': 'application/json' }, body });
  const origError = console.error; console.error = () => {};
  try {
    assert.strictEqual((await post('{roto')).status, 400);
    assert.strictEqual((await post(JSON.stringify({ a: 'x'.repeat(50) }))).status, 413);
    assert.strictEqual((await fetch(base + '/cors')).status, 403);
    const boom = await fetch(base + '/boom');
    assert.strictEqual(boom.status, 500);
    assert.ok(!JSON.stringify(await boom.json()).includes('secreto'));
    assert.strictEqual((await fetch(base + '/no-existe')).status, 404);
  } finally { console.error = origError; s.close(); }
});
