const test = require('node:test');
const assert = require('node:assert');
const { recordingPrisma, stubPrisma, fakeRes } = require('./helpers');

const D = (s) => new Date(`${s}T00:00:00Z`);
const student = {
  id: 's1', schoolId: 'A', gradeId: 'g1', rfidUid: 'UID1', firstName: 'Ana', lastName: 'Prueba', isActive: true,
  school: { entryTime: '07:30', lateTime: '08:00' }, grade: { id: 'g1', name: 'Primero', section: 'A' },
};
const rule = (o) => ({ id: 'x1', name: 'Regla', type: 'SPECIAL_SCHEDULE', scope: 'SCHOOL', scopes: [], countsAttendance: true, separateAttendance: false, createdAt: new Date('2026-01-01'), dateFrom: D('2026-12-09'), dateTo: D('2026-12-09'), ...o });

function setup(responders) {
  const prisma = recordingPrisma({ 'student.findUnique': student, 'attendance.findUnique': null, 'attendance.create': (a) => ({ id: 'a1', ...a.data, student, reader: null }), ...responders });
  stubPrisma(prisma);
  // Los modulos que capturan prisma al cargarse se recargan con el doble de esta prueba.
  for (const m of ['../src/controllers/attendanceController', '../src/lib/calendar', '../src/lib/tenant']) delete require.cache[require.resolve(m)];
  return { prisma, c: require('../src/controllers/attendanceController') };
}
// Hora local de Guatemala (UTC-6) -> instante
const at = (t, hhmm) => t.mock.timers.enable({ apis: ['Date'], now: new Date(`2026-12-09T${String(+hhmm.slice(0, 2) + 6).padStart(2, '0')}:${hhmm.slice(3)}:00Z`) });
const scan = async (c) => { const res = fakeRes(); await c.registerAttendance({ body: { rfidUid: 'UID1' }, app: { get: () => null } }, res); return res; };

test('sin horario especial: 07:50 es TARDE', async (t) => {
  const { c } = setup({ 'calendarException.findMany': [] });
  at(t, '07:50');
  assert.strictEqual((await scan(c)).body.status, 'LATE');
});

test('horario especial del colegio (limite 09:00): 07:50 es PRESENTE; 09:20 es TARDE', async (t) => {
  const { c } = setup({ 'calendarException.findMany': [rule({ lateTime: '09:00' })] });
  at(t, '07:50');
  assert.strictEqual((await scan(c)).body.status, 'PRESENT');
  const again = setup({ 'calendarException.findMany': [rule({ lateTime: '09:00' })] });
  t.mock.timers.reset(); at(t, '09:20');
  assert.strictEqual((await scan(again.c)).body.status, 'LATE');
});

test('horario especial de otro grado no aplica a este estudiante', async (t) => {
  const { c } = setup({ 'calendarException.findMany': [rule({ lateTime: '09:00', scope: 'GRADES', scopes: [{ gradeName: 'Sexto' }] })] });
  at(t, '07:50');
  assert.strictEqual((await scan(c)).body.status, 'LATE');
});

test('lectura en dia no escolar: se conserva el registro (auditoria) pero no cuenta en estadisticas', async (t) => {
  const { prisma, c } = setup({
    'calendarException.findMany': [rule({ type: 'HOLIDAY', countsAttendance: false })],
    'student.findMany': [{ id: 's1', gradeId: 'g1', grade: { id: 'g1', name: 'Primero' } }, { id: 's2', gradeId: 'g1', grade: { id: 'g1', name: 'Primero' } }],
    'attendance.findMany': [{ studentId: 's1', status: 'PRESENT' }],
  });
  at(t, '07:20');
  assert.strictEqual((await scan(c)).statusCode, 200);
  assert.strictEqual(prisma.called('attendance.create').length, 1);
  const res = fakeRes();
  await c.getStats({ query: { date: '2026-12-09' }, user: { schoolId: 'A' } }, res);
  assert.deepStrictEqual([res.body.total, res.body.absent, res.body.present, res.body.schoolDay, res.body.note], [0, 0, 0, false, 'Regla']);
});

test('dia normal: nadie queda "ausente" por error y se informa schoolDay', async (t) => {
  const { c } = setup({
    'calendarException.findMany': [],
    'student.findMany': [{ id: 's1', gradeId: 'g1', grade: { id: 'g1', name: 'Primero' } }, { id: 's2', gradeId: 'g1', grade: { id: 'g1', name: 'Primero' } }],
    'attendance.findMany': [{ studentId: 's1', status: 'PRESENT' }],
  });
  at(t, '07:20');
  const res = fakeRes();
  await c.getStats({ query: { date: '2026-12-09' }, user: { schoolId: 'A' } }, res);
  assert.deepStrictEqual([res.body.total, res.body.present, res.body.absent, res.body.schoolDay], [2, 1, 1, true]);
});

test('manual: queda con origen MANUAL', async () => {
  const { prisma, c } = setup({ 'student.findFirst': { id: 's1' }, 'attendance.upsert': (a) => ({ id: 'a1', ...a.create, student, reader: null }) });
  const res = fakeRes();
  await c.manualAttendance({ body: { studentId: 's1', status: 'PRESENT', date: '2026-12-09' }, user: { schoolId: 'A' }, app: { get: () => null } }, res);
  assert.strictEqual(res.statusCode, 200);
  assert.strictEqual(prisma.called('attendance.upsert')[0].args.create.source, 'MANUAL');
  assert.strictEqual(prisma.called('attendance.upsert')[0].args.update.source, 'MANUAL');
});
