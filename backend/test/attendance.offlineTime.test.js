// Hora real de las lecturas hechas sin Internet (cola offline de la estacion).
const test = require('node:test');
const assert = require('node:assert');
const { recordingPrisma, stubPrisma, fakeRes } = require('./helpers');

const student = {
  id: 's1', schoolId: 'A', rfidUid: 'D0CB8A5F', firstName: 'Diego', lastName: 'Garcia', isActive: true,
  rfidBlocked: false, rfidAssignedAt: null,
  school: { entryTime: '07:30', lateTime: '08:00' }, grade: { id: 'g1', name: 'Primero', section: 'A' },
};
const reader = { id: 'r1', schoolId: 'A', isActive: true };
const created = (a) => ({ id: 'att1', ...a.data, student, reader: null });

// "Ahora" del servidor: martes 08-dic-2026 09:00 Guatemala (15:00 UTC), cuando vuelve Internet.
const NOW = '2026-12-08T15:00:00Z';
const epoch = (iso) => Math.floor(new Date(iso).getTime() / 1000);

function setupScan(responders, t) {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(NOW) });
  const prisma = recordingPrisma(responders);
  stubPrisma(prisma);
  delete require.cache[require.resolve('../src/controllers/attendanceController')];
  delete require.cache[require.resolve('../src/lib/audit')];
  const { registerAttendance } = require('../src/controllers/attendanceController');
  const events = [];
  const io = { to: (room) => ({ emit: (ev, payload) => events.push({ room, ev, payload }) }) };
  const run = async (body) => { const res = fakeRes(); await registerAttendance({ body, app: { get: () => io } }, res); return res; };
  return { prisma, events, run };
}
const base = { 'reader.findUnique': reader, 'student.findFirst': student, 'attendance.findUnique': null, 'attendance.create': created };

test('lectura offline con hora estimada (NTP_ESTIMATED): usa la hora de la lectura, no la de sincronizacion', async (t) => {
  const { prisma, run } = setupScan(base, t);
  // Paso la tarjeta 07:20 Guatemala; se sincroniza a las 09:00.
  const res = await run({ rfidUid: 'D0CB8A5F', readerId: 'r1', eventId: 'e1', offline: true, eventTime: epoch('2026-12-08T13:20:00Z'), timeQuality: 'NTP_ESTIMATED' });
  assert.strictEqual(res.statusCode, 200);
  const c = prisma.called('attendance.create')[0].args.data;
  assert.strictEqual(c.checkInTime.toISOString(), '2026-12-08T13:20:00.000Z');
  assert.strictEqual(c.status, 'PRESENT');
  assert.strictEqual(prisma.called('scanEvent.create')[0].args.data.timeQuality, 'NTP_ESTIMATED');
});

test('calidad de hora desconocida u hora imposible: queda en revision, no inventa hora de ingreso', async (t) => {
  for (const body of [
    { eventTime: epoch('2026-12-08T13:20:00Z'), timeQuality: 'ADIVINADA' },
    { eventTime: epoch('2026-12-08T18:00:00Z'), timeQuality: 'NTP' },       // en el futuro
    { eventTime: epoch('2026-10-01T13:00:00Z'), timeQuality: 'NTP' },       // mas de 30 dias
    { timeQuality: 'NONE' },
  ]) {
    const { prisma, run } = setupScan(base, t);
    const res = await run({ rfidUid: 'D0CB8A5F', readerId: 'r1', eventId: 'e2', offline: true, ...body });
    assert.strictEqual(res.body.result, 'time_review', JSON.stringify(body));
    assert.strictEqual(prisma.called('attendance.create').length, 0);
    t.mock.timers.reset();
  }
});

// Ya hay registro de las 07:45 (LATE) hecho en otra estacion con Internet.
const lateRow = { id: 'att1', studentId: 's1', status: 'LATE', source: 'RFID', readerId: 'r2', checkInTime: new Date('2026-12-08T13:45:00Z'), student, reader: null };

test('lectura offline anterior a la registrada: corrige hora, estado y estacion, y lo audita', async (t) => {
  let row = { ...lateRow };
  const { prisma, events, run } = setupScan({
    ...base,
    'attendance.findUnique': () => row,
    'attendance.updateMany': (a) => { row = { ...row, ...a.data }; return { count: 1 }; },
  }, t);
  const res = await run({ rfidUid: 'D0CB8A5F', readerId: 'r1', eventId: 'e3', offline: true, eventTime: epoch('2026-12-08T13:20:00Z'), timeQuality: 'NTP' });
  assert.strictEqual(res.statusCode, 200);
  assert.strictEqual(res.body.corrected, true);
  assert.strictEqual(res.body.status, 'PRESENT');
  const upd = prisma.called('attendance.updateMany')[0].args;
  assert.deepStrictEqual(upd.where, { id: 'att1', checkInTime: lateRow.checkInTime });
  assert.strictEqual(upd.data.checkInTime.toISOString(), '2026-12-08T13:20:00.000Z');
  assert.strictEqual(upd.data.status, 'PRESENT');
  assert.strictEqual(upd.data.readerId, 'r1');
  assert.strictEqual(prisma.called('attendance.create').length, 0);
  assert.ok(events.some(e => e.ev === 'attendance:updated'));
  await new Promise(r => setImmediate(r));
  const audit = prisma.called('auditLog.create')[0].args.data;
  assert.strictEqual(audit.action, 'OFFLINE_TIME_CORRECTION');
  assert.strictEqual(audit.details.before.status, 'LATE');
});

test('no corrige si el registro ya no es el automatico, si la diferencia es minima o si la hora no es confiable', async (t) => {
  const cases = [
    [{ ...lateRow, status: 'EXCUSED' }, 'NTP', '2026-12-08T13:20:00Z'],          // excusa aprobada
    [{ ...lateRow, source: 'MANUAL' }, 'NTP', '2026-12-08T13:20:00Z'],           // registro manual
    [{ ...lateRow }, 'NTP', '2026-12-08T13:44:30Z'],                              // 30 s antes: relojes
    [{ ...lateRow, status: 'LATE', checkInTime: new Date('2026-12-08T13:00:00Z') }, 'NTP', '2026-12-08T12:50:00Z'], // estado cambiado a mano (07:00 seria PRESENT)
  ];
  for (const [row, q, at] of cases) {
    const { prisma, run } = setupScan({ ...base, 'attendance.findUnique': row }, t);
    const res = await run({ rfidUid: 'D0CB8A5F', readerId: 'r1', eventId: 'e4', offline: true, eventTime: epoch(at), timeQuality: q });
    assert.strictEqual(res.statusCode, 200);
    assert.strictEqual(res.body.duplicate, true);
    assert.strictEqual(res.body.corrected, false, JSON.stringify(row));
    assert.strictEqual(prisma.called('attendance.updateMany').length, 0);
    t.mock.timers.reset();
  }
});

test('lectura offline posterior a la registrada: no cambia nada', async (t) => {
  const { prisma, run } = setupScan({ ...base, 'attendance.findUnique': { ...lateRow } }, t);
  const res = await run({ rfidUid: 'D0CB8A5F', readerId: 'r1', eventId: 'e5', offline: true, eventTime: epoch('2026-12-08T14:10:00Z'), timeQuality: 'NTP' });
  assert.strictEqual(res.body.corrected, false);
  assert.strictEqual(prisma.called('attendance.updateMany').length, 0);
});
