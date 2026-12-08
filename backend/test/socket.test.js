const test = require('node:test');
const assert = require('node:assert');
const jwt = require('jsonwebtoken');
require('./helpers'); // define JWT_SECRET para las pruebas
const { authenticateSocket, schoolRoom } = require('../src/lib/socket');

function attempt(auth) {
  const socket = { handshake: { auth } };
  let error; let accepted = false;
  authenticateSocket(socket, (e) => { error = e; accepted = !e; });
  return { socket, error, accepted };
}
const sign = (payload, secret = process.env.JWT_SECRET, opts = { expiresIn: '1h' }) => jwt.sign(payload, secret, opts);

test('rechaza una conexion sin token', () => {
  assert.strictEqual(attempt({}).accepted, false);
  assert.strictEqual(attempt(undefined).accepted, false);
  assert.strictEqual(attempt({ token: '' }).accepted, false);
});

test('rechaza un token basura', () => {
  assert.strictEqual(attempt({ token: 'no.es.un.jwt' }).accepted, false);
});

test('rechaza un token firmado con otra clave', () => {
  assert.strictEqual(attempt({ token: sign({ id: 'u1', schoolId: 'A' }, 'clave-del-atacante') }).accepted, false);
});

test('rechaza un token vencido', () => {
  assert.strictEqual(attempt({ token: sign({ id: 'u1', schoolId: 'A' }, undefined, { expiresIn: -10 }) }).accepted, false);
});

test('rechaza un token sin firma (alg none)', () => {
  const unsigned = jwt.sign({ id: 'u1', schoolId: 'A' }, '', { algorithm: 'none' });
  assert.strictEqual(attempt({ token: unsigned }).accepted, false);
});

test('acepta un token valido y registra usuario y colegio', () => {
  const r = attempt({ token: sign({ id: 'u1', role: 'ADMIN', schoolId: 'A', email: 'x@y.z' }) });
  assert.strictEqual(r.accepted, true);
  assert.deepStrictEqual(r.socket.user, { id: 'u1', role: 'ADMIN', schoolId: 'A' });
});

test('cada colegio tiene una sala distinta', () => {
  assert.notStrictEqual(schoolRoom('A'), schoolRoom('B'));
  assert.strictEqual(schoolRoom('A'), 'school:A');
});
