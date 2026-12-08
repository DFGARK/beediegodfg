const test = require('node:test');
const assert = require('node:assert');
const jwt = require('jsonwebtoken');
const { recordingPrisma, stubPrisma, userStore } = require('./helpers');

stubPrisma(recordingPrisma());
const { authenticateSocket, schoolRoom } = require('../src/lib/socket');

async function attempt(auth) {
  const socket = { handshake: { auth } };
  let error; let accepted = false;
  await authenticateSocket(socket, (e) => { error = e; accepted = !e; });
  return { socket, error, accepted };
}
const sign = (payload, secret = process.env.JWT_SECRET, opts = { expiresIn: '1h' }) => jwt.sign(payload, secret, opts);

test('rechaza una conexion sin token', async () => {
  assert.strictEqual((await attempt({})).accepted, false);
  assert.strictEqual((await attempt(undefined)).accepted, false);
  assert.strictEqual((await attempt({ token: '' })).accepted, false);
});

test('rechaza un token basura', async () => {
  assert.strictEqual((await attempt({ token: 'no.es.un.jwt' })).accepted, false);
});

test('rechaza un token firmado con otra clave', async () => {
  assert.strictEqual((await attempt({ token: sign({ id: 'u1', schoolId: 'A' }, 'clave-del-atacante') })).accepted, false);
});

test('rechaza un token vencido', async () => {
  assert.strictEqual((await attempt({ token: sign({ id: 'u1', schoolId: 'A' }, undefined, { expiresIn: -10 }) })).accepted, false);
});

test('rechaza un token sin firma (alg none)', async () => {
  const unsigned = jwt.sign({ id: 'u1', schoolId: 'A' }, '', { algorithm: 'none' });
  assert.strictEqual((await attempt({ token: unsigned })).accepted, false);
});

test('acepta un token valido y registra usuario y colegio', async () => {
  userStore.set('u1', { id: 'u1', role: 'ADMIN', schoolId: 'A' });
  const r = await attempt({ token: sign({ id: 'u1', role: 'ADMIN', schoolId: 'A', email: 'x@y.z' }) });
  assert.strictEqual(r.accepted, true);
  assert.deepStrictEqual(r.socket.user, { id: 'u1', role: 'ADMIN', schoolId: 'A' });
});

test('cada colegio tiene una sala distinta', async () => {
  assert.notStrictEqual(schoolRoom('A'), schoolRoom('B'));
  assert.strictEqual(schoolRoom('A'), 'school:A');
});

test('rechaza a un usuario desactivado o inexistente aunque su token siga vigente', async () => {
  userStore.set('u9', { id: 'u9', role: 'ADMIN', schoolId: 'A', isActive: false });
  assert.strictEqual((await attempt({ token: sign({ id: 'u9', schoolId: 'A' }) })).accepted, false);
  assert.strictEqual((await attempt({ token: sign({ id: 'no-existe', schoolId: 'A' }) })).accepted, false);
});

test('el colegio y el rol salen de la BD, no del token', async () => {
  userStore.set('u5', { id: 'u5', role: 'TEACHER', schoolId: 'B' });
  const r = await attempt({ token: sign({ id: 'u5', role: 'ADMIN', schoolId: 'A' }) });
  assert.deepStrictEqual(r.socket.user, { id: 'u5', role: 'TEACHER', schoolId: 'B' });
});
