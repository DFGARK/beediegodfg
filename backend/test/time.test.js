const test = require('node:test');
const assert = require('node:assert');
const { schoolParts, schoolDate, parseDateParam, classifyArrival, formatSchoolTime } = require('../src/lib/time');

// 08-dic-2026 en Guatemala (UTC-6, sin horario de verano): 06:50 = 12:50Z, 07:45 = 13:45Z, 08:30 = 14:30Z
const T = {
  sixFifty: new Date('2026-12-08T12:50:00Z'),
  sevenFortyFive: new Date('2026-12-08T13:45:00Z'),
  eightThirty: new Date('2026-12-08T14:30:00Z'),
};

test('classifyArrival usa la hora de Guatemala sin importar la zona del servidor', () => {
  // El proceso de prueba corre con la zona que tenga la maquina (UTC en CI/Render).
  assert.strictEqual(classifyArrival(T.sixFifty, '07:30', '08:00'), 'PRESENT');
  assert.strictEqual(classifyArrival(T.sevenFortyFive, '07:30', '08:00'), 'LATE');
  assert.strictEqual(classifyArrival(T.eightThirty, '07:30', '08:00'), 'ABSENT');
});

test('classifyArrival respeta los limites exactos', () => {
  assert.strictEqual(classifyArrival(new Date('2026-12-08T13:30:00Z'), '07:30', '08:00'), 'PRESENT'); // 07:30:00
  assert.strictEqual(classifyArrival(new Date('2026-12-08T13:30:01Z'), '07:30', '08:00'), 'LATE');    // 07:30:01
  assert.strictEqual(classifyArrival(new Date('2026-12-08T14:00:00Z'), '07:30', '08:00'), 'LATE');    // 08:00:00
  assert.strictEqual(classifyArrival(new Date('2026-12-08T14:00:01Z'), '07:30', '08:00'), 'ABSENT');  // 08:00:01
});

test('classifyArrival usa los valores por defecto si el horario es invalido', () => {
  assert.strictEqual(classifyArrival(T.sixFifty, 'basura', null), 'PRESENT');
  assert.strictEqual(classifyArrival(T.eightThirty, undefined, undefined), 'ABSENT');
});

test('schoolDate no cambia de dia a medianoche UTC (18:00 en Guatemala)', () => {
  // 2026-12-08 23:59 en Guatemala = 2026-12-09T05:59Z -> sigue siendo el 8
  assert.strictEqual(schoolDate(new Date('2026-12-09T05:59:00Z')).toISOString(), '2026-12-08T00:00:00.000Z');
  // 2026-12-09 00:00 en Guatemala = 2026-12-09T06:00Z -> ya es el 9
  assert.strictEqual(schoolDate(new Date('2026-12-09T06:00:00Z')).toISOString(), '2026-12-09T00:00:00.000Z');
  // 18:30 UTC del 8 = 12:30 en Guatemala: sigue siendo el 8 aunque en UTC falte poco para el 9
  assert.strictEqual(schoolDate(new Date('2026-12-08T18:30:00Z')).toISOString(), '2026-12-08T00:00:00.000Z');
});

test('schoolParts devuelve hora de Guatemala con reloj de 24 horas', () => {
  const p = schoolParts(new Date('2026-12-09T06:00:00Z'));
  assert.deepStrictEqual([p.year, p.month, p.day, p.hour, p.minute], [2026, 12, 9, 0, 0]);
});

test('SCHOOL_TIMEZONE permite cambiar la zona', () => {
  process.env.SCHOOL_TIMEZONE = 'UTC';
  try {
    assert.strictEqual(classifyArrival(T.sixFifty, '07:30', '08:00'), 'ABSENT'); // 12:50 UTC
    assert.strictEqual(schoolParts(T.sixFifty).hour, 12);
  } finally { delete process.env.SCHOOL_TIMEZONE; }
});

test('parseDateParam acepta AAAA-MM-DD validas y rechaza el resto', () => {
  assert.strictEqual(parseDateParam('2026-12-08').toISOString(), '2026-12-08T00:00:00.000Z');
  for (const bad of ['', undefined, null, '2026-13-01', '2026-02-30', '08/12/2026', '2026-12-08T10:00:00Z', 'hoy']) {
    assert.strictEqual(parseDateParam(bad), null, `deberia rechazar ${bad}`);
  }
});

test('formatSchoolTime muestra hora de Guatemala', () => {
  assert.match(formatSchoolTime(T.sevenFortyFive), /^0?7:45/);
});
