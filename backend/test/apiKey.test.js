const test = require('node:test');
const assert = require('node:assert');
const { fakeRes } = require('./helpers');
const apiKey = require('../src/middleware/apiKey');

function run(headers) {
  const res = fakeRes();
  let passed = false;
  apiKey({ headers }, res, () => { passed = true; });
  return { passed, res };
}

test('sin API_KEY configurada rechaza aunque no se envie header (fail-closed)', () => {
  delete process.env.API_KEY;
  const { passed, res } = run({});
  assert.strictEqual(passed, false);
  assert.strictEqual(res.statusCode, 503);
});

test('sin API_KEY configurada rechaza aunque se envie un header', () => {
  delete process.env.API_KEY;
  const { passed } = run({ 'x-api-key': 'cualquiera' });
  assert.strictEqual(passed, false);
});

test('con API_KEY configurada rechaza peticion sin header', () => {
  process.env.API_KEY = 'clave-correcta';
  const { passed, res } = run({});
  assert.strictEqual(passed, false);
  assert.strictEqual(res.statusCode, 401);
});

test('con API_KEY configurada rechaza clave incorrecta', () => {
  process.env.API_KEY = 'clave-correcta';
  const { passed, res } = run({ 'x-api-key': 'clave-incorrecta' });
  assert.strictEqual(passed, false);
  assert.strictEqual(res.statusCode, 401);
});

test('con API_KEY configurada acepta la clave correcta', () => {
  process.env.API_KEY = 'clave-correcta';
  const { passed } = run({ 'x-api-key': 'clave-correcta' });
  assert.strictEqual(passed, true);
});
