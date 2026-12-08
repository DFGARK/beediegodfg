const test = require('node:test');
const assert = require('node:assert');
const { recordingPrisma, stubPrisma, fakeRes } = require('./helpers');

const student = {
  id: 's1', schoolId: 'A', rfidUid: 'UID1', firstName: 'Ana', lastName: 'Prueba',
  school: { entryTime: '07:30', lateTime: '08:00' }, grade: { name: 'Primero', section: 'A' },
};
const prisma = recordingPrisma({
  'student.findUnique': student,
  'attendance.upsert': (args) => ({ id: 'att1', ...args.create }),
});
stubPrisma(prisma);
const { registerAttendance } = require('../src/controllers/attendanceController');

// Simula un escaneo en el instante `iso` (UTC) y devuelve lo que se intento guardar.
async function scanAt(iso, t) {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(iso) });
  prisma.calls.length = 0;
  const res = fakeRes();
  await registerAttendance({ body: { rfidUid: 'UID1' }, app: { get: () => null } }, res);
  return prisma.called('attendance.upsert')[0].args.create;
}

// 08-dic-2026 en Guatemala = UTC-6
test('06:50 hora Guatemala se registra PRESENT con la fecha del dia', async (t) => {
  const c = await scanAt('2026-12-08T12:50:00Z', t);
  assert.strictEqual(c.status, 'PRESENT');
  assert.strictEqual(c.date.toISOString(), '2026-12-08T00:00:00.000Z');
});

test('07:45 hora Guatemala se registra LATE', async (t) => {
  const c = await scanAt('2026-12-08T13:45:00Z', t);
  assert.strictEqual(c.status, 'LATE');
});

test('08:30 hora Guatemala conserva la regla actual (ABSENT) y la fecha correcta', async (t) => {
  const c = await scanAt('2026-12-08T14:30:00Z', t);
  assert.strictEqual(c.status, 'ABSENT');
  assert.strictEqual(c.date.toISOString(), '2026-12-08T00:00:00.000Z');
});

test('un escaneo a las 19:30 hora Guatemala (ya es 9-dic en UTC) sigue siendo del 8-dic', async (t) => {
  const c = await scanAt('2026-12-09T01:30:00Z', t);
  assert.strictEqual(c.date.toISOString(), '2026-12-08T00:00:00.000Z');
});
