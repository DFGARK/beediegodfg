const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const { recordingPrisma, stubPrisma, fakeRes } = require('./helpers');

const student = {
  id: 's1', schoolId: 'A', rfidUid: 'D0CB8A5F', firstName: 'Diego', lastName: 'Garcia', isActive: true,
  rfidBlocked: false, rfidAssignedAt: null,
  school: { entryTime: '07:30', lateTime: '08:00' }, grade: { id: 'g1', name: 'Primero', section: 'A' },
};
const reader = { id: 'r1', schoolId: 'A', isActive: true };
const created = (a) => ({ id: 'att1', ...a.data, student, reader: null });

function setupScan(responders) {
  const prisma = recordingPrisma(responders);
  stubPrisma(prisma);
  delete require.cache[require.resolve('../src/controllers/attendanceController')];
  const { registerAttendance } = require('../src/controllers/attendanceController');
  const events = [];
  const io = { to: (room) => ({ emit: (ev, payload) => events.push({ room, ev, payload }) }) };
  const run = async (body) => { const res = fakeRes(); await registerAttendance({ body, app: { get: () => io } }, res); return res; };
  return { prisma, events, run };
}
const base = { 'reader.findUnique': reader, 'student.findFirst': student, 'attendance.findUnique': null, 'attendance.create': created };

test('respuesta estructurada: success, result, studentName, eventId guardado', async () => {
  const { prisma, run } = setupScan(base);
  const res = await run({ rfidUid: 'd0:cb:8a:5f', readerId: 'r1', eventId: 'r1-100-1' });
  assert.strictEqual(res.statusCode, 200);
  assert.strictEqual(res.body.success, true);
  assert.ok(['attendance_registered', 'late_arrival', 'non_school_day'].includes(res.body.result));
  assert.strictEqual(res.body.studentName, 'Diego Garcia');
  assert.strictEqual(prisma.called('attendance.create')[0].args.data.source, 'RFID');
  const ev = prisma.called('scanEvent.create')[0].args.data;
  assert.strictEqual(ev.eventId, 'r1-100-1');
  assert.strictEqual(ev.rfidUid, 'D0CB8A5F');
});

test('reintento del mismo eventId devuelve lo ya decidido y NO crea otra asistencia ni evento', async () => {
  const prev = { httpStatus: 200, response: { success: true, result: 'attendance_registered', id: 'att1' } };
  const { prisma, run } = setupScan({ ...base, 'scanEvent.findUnique': prev });
  const res = await run({ rfidUid: 'D0CB8A5F', readerId: 'r1', eventId: 'r1-100-1' });
  assert.strictEqual(res.statusCode, 200);
  assert.strictEqual(res.body.replayed, true);
  assert.strictEqual(prisma.called('attendance.create').length, 0);
  assert.strictEqual(prisma.called('scanEvent.create').length, 0);
});

test('eventId con caracteres invalidos se rechaza como evento invalido', async () => {
  const { run } = setupScan(base);
  const res = await run({ rfidUid: 'D0CB8A5F', readerId: 'r1', eventId: 'a b;c' });
  assert.strictEqual(res.statusCode, 400);
  assert.strictEqual(res.body.code, 'INVALID_EVENT_ID');
  assert.strictEqual(res.body.retryable, false);
});

test('tarjeta bloqueada: 403 CARD_BLOCKED, no es error de conexion y no registra asistencia', async () => {
  const { prisma, run } = setupScan({ ...base, 'student.findFirst': { ...student, rfidBlocked: true } });
  const res = await run({ rfidUid: 'D0CB8A5F', readerId: 'r1', eventId: 'e2' });
  assert.strictEqual(res.statusCode, 403);
  assert.strictEqual(res.body.code, 'CARD_BLOCKED');
  assert.strictEqual(res.body.result, 'card_blocked');
  assert.strictEqual(res.body.retryable, false);
  assert.strictEqual(prisma.called('attendance.create').length, 0);
});

test('tarjeta desconocida e inactiva: resultados distintos y no reintentables', async () => {
  const a = await setupScan({ ...base, 'student.findFirst': null }).run({ rfidUid: 'AABBCCDD', readerId: 'r1' });
  assert.strictEqual(a.body.result, 'unknown_card'); assert.strictEqual(a.statusCode, 404); assert.strictEqual(a.body.retryable, false);
  const b = await setupScan({ ...base, 'student.findFirst': { ...student, isActive: false } }).run({ rfidUid: 'D0CB8A5F', readerId: 'r1' });
  assert.strictEqual(b.body.result, 'inactive_student'); assert.strictEqual(b.statusCode, 403);
});

test('error interno es reintentable (retryable:true) para que el firmware reintente sin perder el evento', async () => {
  const { run } = setupScan({ ...base, 'student.findFirst': () => { throw new Error('bd caida'); } });
  const res = await run({ rfidUid: 'D0CB8A5F', readerId: 'r1', eventId: 'e3' });
  assert.strictEqual(res.statusCode, 500);
  assert.strictEqual(res.body.retryable, true);
  assert.strictEqual(res.body.result, 'server_error');
});

test('modo vinculacion: la tarjeta va a la sesion y NO genera asistencia', async () => {
  const sess = { id: 'ls1', readerId: 'r1', status: 'ACTIVE' };
  const { prisma, events, run } = setupScan({ ...base, 'cardLinkSession.findFirst': sess });
  const res = await run({ rfidUid: 'd0cb8a5f', readerId: 'r1' });
  assert.strictEqual(res.body.result, 'link_detected');
  assert.strictEqual(res.body.uid, 'D0CB8A5F');
  assert.strictEqual(prisma.called('attendance.create').length, 0);
  const upd = prisma.called('cardLinkSession.update')[0].args;
  assert.strictEqual(upd.data.status, 'DETECTED');
  assert.strictEqual(upd.data.detectedUid, 'D0CB8A5F');
  assert.ok(events.some(e => e.ev === 'rfid:link-detected'));
});

test('evento offline con hora NTP usa la hora del evento; sin hora confiable queda en revision', async () => {
  const t = new Date(Date.now() - 3600_000).toISOString();
  const ok = setupScan(base);
  const r1 = await ok.run({ rfidUid: 'D0CB8A5F', readerId: 'r1', eventId: 'o1', offline: true, eventTime: t, timeQuality: 'NTP' });
  assert.strictEqual(r1.statusCode, 200);
  if (ok.prisma.called('attendance.create').length) {
    assert.strictEqual(new Date(ok.prisma.called('attendance.create')[0].args.data.checkInTime).toISOString(), t);
  }
  const bad = setupScan(base);
  const r2 = await bad.run({ rfidUid: 'D0CB8A5F', readerId: 'r1', eventId: 'o2', offline: true, timeQuality: 'UNSYNCED' });
  assert.strictEqual(r2.body.result, 'time_review');
  assert.strictEqual(r2.body.accepted, true);
  assert.strictEqual(bad.prisma.called('attendance.create').length, 0);
});

test('evento offline anterior a la reasignacion de la tarjeta no se atribuye al nuevo dueno', async () => {
  const st = { ...student, rfidAssignedAt: new Date() };
  const { prisma, run } = setupScan({ ...base, 'student.findFirst': st });
  const old = new Date(Date.now() - 86400_000).toISOString();
  const res = await run({ rfidUid: 'D0CB8A5F', readerId: 'r1', eventId: 'o3', offline: true, eventTime: old, timeQuality: 'NTP' });
  assert.strictEqual(res.statusCode, 409);
  assert.strictEqual(res.body.result, 'card_reassigned');
  assert.strictEqual(prisma.called('attendance.create').length, 0);
});

// ---- autenticacion de estaciones ----
function auth(responders, headers, body, params) {
  const prisma = recordingPrisma(responders);
  stubPrisma(prisma);
  delete require.cache[require.resolve('../src/middleware/readerAuth')];
  const mw = require('../src/middleware/readerAuth');
  const res = fakeRes();
  let passed = false; const req = { headers, body: body || {}, params: params || {} };
  return mw(req, res, () => { passed = true; }).then(() => ({ passed, res, req }));
}
const hashOf = (k) => crypto.createHash('sha256').update(k).digest('hex');

test('credencial individual valida pasa; invalida, de otra estacion o revocada se rechaza', async () => {
  process.env.API_KEY = 'global';
  const r = { id: 'r1', isActive: true, apiKeyHash: hashOf('clave-r1') };
  const ok = await auth({ 'reader.findUnique': r }, { 'x-api-key': 'clave-r1', 'x-reader-id': 'r1' }, { readerId: 'r1' });
  assert.strictEqual(ok.passed, true); assert.strictEqual(ok.req.readerAuth.legacy, false);
  const bad = await auth({ 'reader.findUnique': r }, { 'x-api-key': 'otra', 'x-reader-id': 'r1' }, { readerId: 'r1' });
  assert.strictEqual(bad.passed, false); assert.strictEqual(bad.res.statusCode, 401);
  // la clave global ya no sirve para una estacion con credencial propia
  const glob = await auth({ 'reader.findUnique': r }, { 'x-api-key': 'global', 'x-reader-id': 'r1' }, { readerId: 'r1' });
  assert.strictEqual(glob.passed, false);
  const mism = await auth({ 'reader.findUnique': r }, { 'x-api-key': 'clave-r1', 'x-reader-id': 'r1' }, { readerId: 'r2' });
  assert.strictEqual(mism.res.statusCode, 403); assert.strictEqual(mism.res.body.code, 'READER_MISMATCH');
  const off = await auth({ 'reader.findUnique': { ...r, isActive: false } }, { 'x-api-key': 'clave-r1', 'x-reader-id': 'r1' }, {});
  assert.strictEqual(off.res.statusCode, 403); assert.strictEqual(off.res.body.code, 'READER_DISABLED');
});

test('clave global antigua sigue funcionando para estaciones sin credencial, y se puede apagar', async () => {
  process.env.API_KEY = 'global';
  const legacy = await auth({ 'reader.findUnique': { id: 'r9', isActive: true, apiKeyHash: null } }, { 'x-api-key': 'global' }, { readerId: 'r9' });
  assert.strictEqual(legacy.passed, true); assert.strictEqual(legacy.req.readerAuth.legacy, true);
  process.env.ALLOW_LEGACY_API_KEY = 'false';
  const off = await auth({ 'reader.findUnique': null }, { 'x-api-key': 'global' }, {});
  assert.strictEqual(off.passed, false);
  delete process.env.ALLOW_LEGACY_API_KEY;
  const none = await auth({}, {}, {});
  assert.strictEqual(none.res.statusCode, 401);
});

// ---- heartbeat y vinculacion ----
function readersCtl(responders) {
  const prisma = recordingPrisma(responders);
  stubPrisma(prisma);
  for (const m of ['../src/controllers/readersController', '../src/lib/tenant', '../src/lib/audit']) delete require.cache[require.resolve(m)];
  return { prisma, c: require('../src/controllers/readersController') };
}
const user = { id: 'u1', schoolId: 'A', firstName: 'Ana', lastName: 'Admin', role: 'ADMIN' };

test('heartbeat guarda estado real y responde con la orden de vinculacion y la hora del servidor', async () => {
  const sess = { id: 'ls1', status: 'ACTIVE', mode: 'SINGLE', detectedUid: null, expiresAt: new Date(Date.now() + 60000), endedAt: null };
  const { prisma, c } = readersCtl({ 'reader.findUnique': reader, 'cardLinkSession.findFirst': sess });
  const res = fakeRes();
  await c.heartbeat({ params: { id: 'r1' }, body: { firmwareVersion: '1.0.0', wifiRssi: -61, pendingEvents: 3, latencyMs: 240, synced: true } }, res);
  assert.strictEqual(res.body.linking.state, 'ACTIVE');
  assert.ok(res.body.epoch > 1_700_000_000);
  const d = prisma.called('reader.update')[0].args.data;
  assert.strictEqual(d.mode, 'LINK'); assert.strictEqual(d.wifiRssi, -61); assert.strictEqual(d.pendingEvents, 3); assert.ok(d.lastSyncAt);
});

test('getReaders: conectado solo si el heartbeat es reciente; nunca expone el hash', async () => {
  const now = Date.now();
  const rows = [
    { id: 'a', isActive: true, lastSeen: new Date(now - 10_000), isOnline: false, apiKeyHash: 'x' },
    { id: 'b', isActive: true, lastSeen: new Date(now - 600_000), isOnline: true, apiKeyHash: null },
  ];
  const { c } = readersCtl({ 'reader.findMany': rows });
  const res = fakeRes(); await c.getReaders({ user }, res);
  assert.strictEqual(res.body[0].connected, true); assert.strictEqual(res.body[0].hasCredential, true);
  assert.strictEqual(res.body[1].connected, false); assert.strictEqual(res.body[1].isOnline, false);
  assert.ok(!('apiKeyHash' in res.body[0]));
});

test('vincular: exige estacion conectada; confirmar no permite tarjeta de otro estudiante sin replace', async () => {
  const off = readersCtl({ 'reader.findFirst': { id: 'r1', isActive: true, lastSeen: new Date(Date.now() - 999_000) }, 'student.findFirst': { id: 's1' } });
  let res = fakeRes(); await off.c.startLink({ params: { id: 'r1' }, body: { studentId: 's1' }, user }, res);
  assert.strictEqual(res.statusCode, 409); assert.strictEqual(res.body.code, 'READER_OFFLINE');

  const sess = { id: 'ls1', schoolId: 'A', readerId: 'r1', status: 'DETECTED', mode: 'SINGLE', detectedUid: 'D0CB8A5F', studentId: 's1', expiresAt: new Date(Date.now() + 60000) };
  const st = { id: 's1', firstName: 'Ana', lastName: 'P', isActive: true, rfidUid: null };
  const other = { id: 's2', schoolId: 'A', firstName: 'Beto', lastName: 'Q' };
  const ctx = readersCtl({ 'cardLinkSession.findFirst': sess, 'student.findFirst': (a) => (a.where.rfidUid ? other : st) });
  res = fakeRes(); await ctx.c.confirmLink({ params: { sid: 'ls1' }, body: {}, user, app: { get: () => null } }, res);
  assert.strictEqual(res.statusCode, 409); assert.strictEqual(res.body.code, 'CARD_IN_USE');
  assert.strictEqual(ctx.prisma.called('student.update').length, 0);

  res = fakeRes(); await ctx.c.confirmLink({ params: { sid: 'ls1' }, body: { replace: true }, user, app: { get: () => null } }, res);
  assert.strictEqual(res.statusCode, 200);
  const ups = ctx.prisma.called('student.update').map(c => c.args);
  assert.deepStrictEqual(ups[0].data, { rfidUid: null, rfidAssignedAt: null });
  assert.strictEqual(ups[1].data.rfidUid, 'D0CB8A5F');
  assert.strictEqual(ups[1].data.rfidBlocked, false);
  assert.strictEqual(ctx.prisma.called('cardLinkSession.update')[0].args.data.status, 'CONFIRMED');
});

test('confirmar sin tarjeta detectada o con sesion vencida falla', async () => {
  const mk = (s) => readersCtl({ 'cardLinkSession.findFirst': s });
  let res = fakeRes(); await mk({ id: 'x', status: 'ACTIVE', detectedUid: null }).c.confirmLink({ params: { sid: 'x' }, body: { studentId: 's1' }, user }, res);
  assert.strictEqual(res.body.code, 'NO_CARD');
  res = fakeRes(); await mk({ id: 'x', status: 'DETECTED', detectedUid: 'AA', expiresAt: new Date(Date.now() - 1000) }).c.confirmLink({ params: { sid: 'x' }, body: { studentId: 's1' }, user }, res);
  assert.strictEqual(res.statusCode, 410);
});

test('rotar credencial devuelve la clave una vez y guarda solo su hash', async () => {
  const { prisma, c } = readersCtl({ 'reader.findFirst': { id: 'r1' } });
  const res = fakeRes(); await c.rotateCredential({ params: { id: 'r1' }, user }, res);
  assert.match(res.body.apiKey, /^[0-9a-f]{64}$/);
  const saved = prisma.called('reader.update')[0].args.data.apiKeyHash;
  assert.strictEqual(saved, hashOf(res.body.apiKey));
  assert.notStrictEqual(saved, res.body.apiKey);
});

test('modo registro (tarjeta maestra): UID nuevo queda en desconocidos; tarjeta ya asignada no', async () => {
  const fresh = readersCtl({ 'reader.findUnique': reader, 'student.findFirst': null });
  let res = fakeRes(); await fresh.c.captureUid({ params: { id: 'r1' }, body: { rfidUid: 'aa:bb:cc:dd' }, app: { get: () => null } }, res);
  assert.strictEqual(res.body.result, 'captured'); assert.strictEqual(res.body.uid, 'AABBCCDD');
  const log = fresh.prisma.called('readerLog.create')[0].args.data;
  assert.strictEqual(log.event, 'UNKNOWN_UID'); assert.strictEqual(log.rfidUid, 'AABBCCDD');
  assert.strictEqual(fresh.prisma.called('attendance.create').length, 0);
  const used = readersCtl({ 'reader.findUnique': reader, 'student.findFirst': { id: 's1' } });
  res = fakeRes(); await used.c.captureUid({ params: { id: 'r1' }, body: { rfidUid: 'D0CB8A5F' }, app: { get: () => null } }, res);
  assert.strictEqual(res.body.result, 'card_in_use');
  assert.strictEqual(used.prisma.called('readerLog.create').length, 0);
});
