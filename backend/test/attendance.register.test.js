const test = require('node:test');
const assert = require('node:assert');
const { recordingPrisma, stubPrisma, fakeRes } = require('./helpers');

const baseStudent = {
  id: 's1', schoolId: 'A', rfidUid: 'UID1', firstName: 'Ana', lastName: 'Prueba', isActive: true,
  email: 'ana@example.com', birthDate: '2010-01-01',
  school: { entryTime: '07:30', lateTime: '08:00' }, grade: { id: 'g1', name: 'Primero', section: 'A' },
};
const activeReader = { id: 'r1', schoolId: 'A', isActive: true };

// Cada prueba arma su propio doble de Prisma y de Socket.IO.
function setup(responders) {
  const prisma = recordingPrisma(responders);
  stubPrisma(prisma);
  // Fuerza recargar el controlador con el doble de esta prueba.
  delete require.cache[require.resolve('../src/controllers/attendanceController')];
  const { registerAttendance } = require('../src/controllers/attendanceController');
  const events = [];
  const io = { to: (room) => ({ emit: (ev, payload) => events.push({ room, ev, payload }) }) };
  const run = async (body) => {
    const res = fakeRes();
    await registerAttendance({ body, app: { get: () => io } }, res);
    return res;
  };
  return { prisma, events, run };
}

const created = (a) => ({ id: 'att1', ...a.data, student: baseStudent, reader: null });

test('primera lectura: crea la asistencia, avisa solo a la sala del colegio y no duplica', async () => {
  const { prisma, events, run } = setup({
    'reader.findUnique': activeReader, 'student.findFirst': baseStudent,
    'attendance.findUnique': null, 'attendance.create': created,
  });
  const res = await run({ rfidUid: 'UID1', readerId: 'r1' });
  assert.strictEqual(res.statusCode, 200);
  assert.strictEqual(res.body.duplicate, false);
  assert.strictEqual(prisma.called('attendance.create').length, 1);
  assert.strictEqual(prisma.called('attendance.create')[0].args.data.readerId, 'r1');
  assert.strictEqual(events.length, 1);
  assert.strictEqual(events[0].room, 'school:A');
  assert.strictEqual(events[0].ev, 'attendance:new');
  assert.ok(!('email' in events[0].payload.student) && !('birthDate' in events[0].payload.student));
});

test('lectura repetida: no crea, no cambia la hora oficial y no emite evento', async () => {
  const existing = { id: 'att1', status: 'PRESENT', checkInTime: new Date('2026-12-08T12:50:00Z'), studentId: 's1', student: baseStudent };
  const { prisma, events, run } = setup({
    'reader.findUnique': activeReader, 'student.findFirst': baseStudent, 'attendance.findUnique': existing,
  });
  const res = await run({ rfidUid: 'UID1', readerId: 'r1' });
  assert.strictEqual(res.statusCode, 200);
  assert.strictEqual(res.body.duplicate, true);
  assert.strictEqual(res.body.checkInTime, existing.checkInTime);
  assert.strictEqual(prisma.called('attendance.create').length, 0);
  assert.strictEqual(events.length, 0);
});

test('dos estaciones a la vez: el choque de unicidad (P2002) se resuelve sin error ni evento doble', async () => {
  const existing = { id: 'att1', status: 'PRESENT', studentId: 's1', student: baseStudent };
  let lookups = 0;
  const { events, run } = setup({
    'reader.findUnique': activeReader, 'student.findFirst': baseStudent,
    'attendance.findUnique': () => (++lookups === 1 ? null : existing),
    'attendance.create': () => { const e = new Error('unique'); e.code = 'P2002'; throw e; },
  });
  const res = await run({ rfidUid: 'UID1', readerId: 'r1' });
  assert.strictEqual(res.statusCode, 200);
  assert.strictEqual(res.body.duplicate, true);
  assert.strictEqual(events.length, 0);
});

test('estudiante inactivo: 403, no registra asistencia y deja constancia en el log del lector', async () => {
  const { prisma, events, run } = setup({
    'reader.findUnique': activeReader, 'student.findFirst': { ...baseStudent, isActive: false },
  });
  const res = await run({ rfidUid: 'UID1', readerId: 'r1' });
  assert.strictEqual(res.statusCode, 403);
  assert.strictEqual(prisma.called('attendance.create').length, 0);
  assert.strictEqual(prisma.called('readerLog.create')[0].args.data.event, 'INACTIVE_STUDENT');
  assert.strictEqual(events.length, 0);
});

test('lector no registrado: 403 y no toca la asistencia (antes era un error 500)', async () => {
  const { prisma, run } = setup({ 'reader.findUnique': null, 'student.findFirst': baseStudent });
  const res = await run({ rfidUid: 'UID1', readerId: 'fantasma' });
  assert.strictEqual(res.statusCode, 403);
  assert.strictEqual(prisma.called('attendance.create').length, 0);
});

test('lector desactivado: 403', async () => {
  const { prisma, run } = setup({ 'reader.findUnique': { ...activeReader, isActive: false }, 'student.findFirst': baseStudent });
  const res = await run({ rfidUid: 'UID1', readerId: 'r1' });
  assert.strictEqual(res.statusCode, 403);
  assert.strictEqual(prisma.called('attendance.create').length, 0);
});

test('rfidUid ausente o invalido: 400 en lugar de 500', async () => {
  const { run } = setup({});
  for (const body of [{}, { rfidUid: '' }, { rfidUid: 123 }, { rfidUid: 'x'.repeat(65) }, undefined]) {
    assert.strictEqual((await run(body)).statusCode, 400, JSON.stringify(body));
  }
  assert.strictEqual((await run({ rfidUid: 'UID1', readerId: { a: 1 } })).statusCode, 400);
});

test('tarjeta desconocida con lector valido: 404, log y aviso a la sala del colegio del lector', async () => {
  const { prisma, events, run } = setup({ 'reader.findUnique': activeReader, 'student.findFirst': null });
  const res = await run({ rfidUid: 'DESCONOCIDA', readerId: 'r1' });
  assert.strictEqual(res.statusCode, 404);
  assert.strictEqual(prisma.called('readerLog.create')[0].args.data.event, 'UNKNOWN_UID');
  assert.deepStrictEqual(events.map(e => [e.room, e.ev]), [['school:A', 'rfid:unknown']]);
});

test('tarjeta de un colegio distinto al del lector se trata como desconocida', async () => {
  const { prisma, run } = setup({
    'reader.findUnique': { ...activeReader, schoolId: 'B' }, 'student.findFirst': baseStudent,
  });
  const res = await run({ rfidUid: 'UID1', readerId: 'r1' });
  assert.strictEqual(res.statusCode, 404);
  assert.strictEqual(prisma.called('attendance.create').length, 0);
});

test('sin readerId (firmware antiguo) sigue funcionando y guarda readerId null', async () => {
  const { prisma, run } = setup({
    'student.findFirst': baseStudent, 'attendance.findUnique': null, 'attendance.create': created,
  });
  const res = await run({ rfidUid: 'UID1' });
  assert.strictEqual(res.statusCode, 200);
  assert.strictEqual(prisma.called('attendance.create')[0].args.data.readerId, null);
});

// ---- Causa del "Sin conexion, guardado en local": el lector recibia errores distintos y no podia diferenciarlos ----
test('respuestas con codigo: tarjeta desconocida, estudiante inactivo y lector rechazado se distinguen', async () => {
  const unknown = setup({ 'reader.findUnique': activeReader, 'student.findFirst': null });
  const r1 = await unknown.run({ rfidUid: 'ABCD1234', readerId: 'r1' });
  assert.strictEqual(r1.statusCode, 404); assert.strictEqual(r1.body.code, 'UNKNOWN_CARD');
  const inactive = setup({ 'reader.findUnique': activeReader, 'student.findFirst': { ...baseStudent, isActive: false } });
  const r2 = await inactive.run({ rfidUid: 'UID1', readerId: 'r1' });
  assert.strictEqual(r2.statusCode, 403); assert.strictEqual(r2.body.code, 'INACTIVE_STUDENT');
  const noReader = setup({ 'reader.findUnique': null, 'student.findFirst': baseStudent });
  assert.strictEqual((await noReader.run({ rfidUid: 'UID1', readerId: 'x' })).body.code, 'READER_UNREGISTERED');
  const off = setup({ 'reader.findUnique': { ...activeReader, isActive: false }, 'student.findFirst': baseStudent });
  assert.strictEqual((await off.run({ rfidUid: 'UID1', readerId: 'r1' })).body.code, 'READER_DISABLED');
});

test('el UID se busca normalizado: "40:c6:d8:1c" encuentra la tarjeta guardada como 40C6D81C', async () => {
  const { prisma, run } = setup({ 'reader.findUnique': activeReader, 'student.findFirst': null });
  const res = await run({ rfidUid: ' 40:c6:d8:1c ', readerId: 'r1' });
  assert.strictEqual(res.statusCode, 404);
  const where = prisma.called('student.findFirst')[0].args.where;
  assert.deepStrictEqual(where.rfidUid.in.sort(), [' 40:c6:d8:1c ', '40C6D81C'].sort());
  assert.strictEqual(res.body.rfidUid, '40C6D81C');
});
