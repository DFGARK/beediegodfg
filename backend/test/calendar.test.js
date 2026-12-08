const test = require('node:test');
const assert = require('node:assert');
const ExcelJS = require('exceljs');
const { recordingPrisma, stubPrisma, startApp, call, token } = require('./helpers');

const D = (s) => new Date(`${s}T00:00:00Z`);
let existing = [];
const prisma = recordingPrisma({
  'calendarException.findMany': () => existing,
  'calendarException.findFirst': (a) => existing.find(e => e.id === a.where.id && e.schoolId === a.where.schoolId) || null,
  'calendarException.create': (a) => ({ id: `new${prisma.called('calendarException.create').length}`, ...a.data, scopes: a.data.scopes.create }),
  'calendarException.update': (a) => ({ id: a.where.id, ...a.data, scopes: a.data.scopes ? a.data.scopes.create : [] }),
  'grade.findMany': (a) => (a.where.id ? a.where.id.in.filter(id => id.startsWith('g')).map(id => ({ id })) : a.where.name ? a.where.name.in.filter(n => n !== 'inexistente').map(name => ({ name })) : [{ id: 'g8A', name: '8vo' }]),
  'school.findUnique': { id: 'A', name: 'Beehive International School' },
  'student.count': 40,
  'attendance.findMany': [{ status: 'ABSENT' }, { status: 'PRESENT' }, { status: 'PRESENT' }],
});
stubPrisma(prisma);
let app;
test.before(async () => { app = await startApp({ '/calendar': require('../src/routes/calendar') }); });
test.after(() => app.close());
test.beforeEach(() => { existing = []; prisma.calls.length = 0; });

const as = (role, schoolId = 'A') => ({ id: `u-${role}`, role, schoolId, email: `${role}@x.z` });
const FUT = { dateFrom: '2099-03-02', dateTo: '2099-03-06' };
const PAST = { dateFrom: '2020-03-02', dateTo: '2020-03-02' };

test('todos los roles consultan; solo ADMIN/DIRECTOR/COORDINATOR modifican', async () => {
  assert.strictEqual((await call(app.url, 'GET', '/calendar?year=2026', { user: as('TEACHER') })).status, 200);
  for (const role of ['TEACHER', 'SECRETARY']) {
    for (const [m, p] of [['POST', '/calendar'], ['POST', '/calendar/preview'], ['PUT', '/calendar/x'], ['DELETE', '/calendar/x']]) {
      assert.strictEqual((await call(app.url, m, p, { user: as(role), body: { name: 'N', type: 'HOLIDAY', ...FUT } })).status, 403, `${role} ${m} ${p}`);
    }
  }
  for (const role of ['COORDINATOR', 'ADMIN', 'DIRECTOR']) {
    assert.strictEqual((await call(app.url, 'POST', '/calendar', { user: as(role), body: { name: 'Vacaciones', type: 'VACATION', ...FUT } })).status, 201, role);
  }
});

test('valida nombre, tipo, fechas, horas, alcance y textos', async () => {
  const u = as('COORDINATOR');
  const bad = async (body) => (await call(app.url, 'POST', '/calendar', { user: u, body: { name: 'N', type: 'HOLIDAY', ...FUT, ...body } })).status;
  assert.strictEqual(await bad({ name: ' ' }), 400);
  assert.strictEqual(await bad({ type: 'INVENTADO' }), 400);
  assert.strictEqual(await bad({ dateFrom: '02/03/2099' }), 400);
  assert.strictEqual(await bad({ dateTo: '2099-03-01' }), 400);
  assert.strictEqual(await bad({ dateFrom: '2099-01-01', dateTo: '2101-01-01' }), 400);
  assert.strictEqual(await bad({ lateTime: '25:00' }), 400);
  assert.strictEqual(await bad({ startTime: '10:00', endTime: '09:00' }), 400);
  assert.strictEqual(await bad({ scope: 'GRADES' }), 400);
  assert.strictEqual(await bad({ scope: 'GRADES', gradeNames: ['inexistente'] }), 400);
  assert.strictEqual(await bad({ scope: 'SECTIONS', gradeIds: ['zzz'] }), 400);
  assert.strictEqual(await bad({ type: 'CUSTOM' }), 400);
  assert.strictEqual(await bad({ notes: 'x'.repeat(1001) }), 400);
  assert.strictEqual(await bad({ countsAttendance: 'si' }), 400);
  assert.strictEqual(await bad({ method: 'TELEPATIA' }), 400);
  assert.strictEqual(prisma.called('calendarException.create').length, 0);
});

test('crea una regla por grado con su alcance, el colegio del usuario y auditoria', async () => {
  const r = await call(app.url, 'POST', '/calendar', { user: as('COORDINATOR'), body: { name: 'Suspension 8vo', type: 'SUSPENSION', scope: 'GRADES', gradeNames: ['8vo'], reason: 'Lluvia', ...FUT } });
  assert.strictEqual(r.status, 201);
  const d = prisma.called('calendarException.create')[0].args.data;
  assert.strictEqual(d.schoolId, 'A');
  assert.strictEqual(d.countsAttendance, false);
  assert.strictEqual(d.separateAttendance, false);
  assert.deepStrictEqual(d.scopes.create, [{ gradeName: '8vo' }]);
  assert.strictEqual(prisma.called('auditLog.create')[0].args.data.action, 'CREATED');
});

test('valores por defecto: opcional no cierra el dia; obligatorio que reemplaza la jornada si', async () => {
  const u = as('COORDINATOR');
  await call(app.url, 'POST', '/calendar', { user: u, body: { name: 'Voluntariado opcional', type: 'VOLUNTEERING', mandatory: false, ...FUT } });
  await call(app.url, 'POST', '/calendar', { user: u, body: { name: 'Voluntariado', type: 'VOLUNTEERING', ...FUT } });
  const [opt, mand] = prisma.called('calendarException.create').map(c => c.args.data);
  assert.deepStrictEqual([opt.countsAttendance, opt.separateAttendance], [true, true]);
  assert.deepStrictEqual([mand.countsAttendance, mand.separateAttendance], [false, true]);
});

test('fechas sueltas se agrupan en rangos consecutivos', async () => {
  const r = await call(app.url, 'POST', '/calendar', { user: as('COORDINATOR'), body: { name: 'Puente', type: 'VACATION', dates: ['2099-03-03', '2099-03-02', '2099-03-04', '2099-03-10'] } });
  assert.strictEqual(r.status, 201);
  assert.strictEqual(r.body.count, 2);
  const ds = prisma.called('calendarException.create').map(c => [c.args.data.dateFrom.toISOString().slice(0, 10), c.args.data.dateTo.toISOString().slice(0, 10)]);
  assert.deepStrictEqual(ds, [['2099-03-02', '2099-03-04'], ['2099-03-10', '2099-03-10']]);
});

test('conflicto del mismo nivel: 409 hasta que se reconoce; una regla mas general solo avisa', async () => {
  const u = as('COORDINATOR');
  existing = [{ id: 'e1', schoolId: 'A', name: 'Feriado', type: 'HOLIDAY', scope: 'SCHOOL', scopes: [], countsAttendance: false, separateAttendance: false, dateFrom: D('2099-03-02'), dateTo: D('2099-03-06'), createdAt: new Date() }];
  const body = { name: 'Clases', type: 'NORMAL', ...FUT };
  const r = await call(app.url, 'POST', '/calendar', { user: u, body });
  assert.strictEqual(r.status, 409);
  assert.strictEqual(r.body.code, 'CONFLICT');
  assert.strictEqual(r.body.conflicts[0].id, 'e1');
  assert.strictEqual(prisma.called('calendarException.create').length, 0);
  assert.strictEqual((await call(app.url, 'POST', '/calendar', { user: u, body: { ...body, acknowledgeConflicts: true } })).status, 201);
  // de un grado: sobrescribe al feriado general, sin bloquear
  const g = await call(app.url, 'POST', '/calendar', { user: u, body: { name: 'Clases 8vo', type: 'NORMAL', scope: 'GRADES', gradeNames: ['8vo'], ...FUT } });
  assert.strictEqual(g.status, 201);
  assert.strictEqual(g.body.warnings[0].id, 'e1');
});

test('fechas pasadas: pide confirmacion con vista previa y luego guarda', async () => {
  const u = as('COORDINATOR');
  const body = { name: 'Suspension', type: 'SUSPENSION', ...PAST };
  const r = await call(app.url, 'POST', '/calendar', { user: u, body });
  assert.strictEqual(r.status, 409);
  assert.strictEqual(r.body.code, 'RETROACTIVE');
  const retro = r.body.ranges[0].retroactive;
  assert.strictEqual(retro.effect, 'EXCLUDE');
  assert.strictEqual(retro.students, 40);
  assert.deepStrictEqual(retro.existingRecords, { PRESENT: 2, LATE: 0, ABSENT: 1, EXCUSED: 0 });
  assert.strictEqual(prisma.called('calendarException.create').length, 0);
  assert.strictEqual((await call(app.url, 'POST', '/calendar', { user: u, body: { ...body, confirmRetroactive: true } })).status, 201);
  assert.strictEqual(prisma.called('attendance.delete').length + prisma.called('attendance.deleteMany').length, 0, 'nunca se borran registros');
});

test('vista previa no guarda nada', async () => {
  const r = await call(app.url, 'POST', '/calendar/preview', { user: as('COORDINATOR'), body: { name: 'Suspension', type: 'SUSPENSION', ...PAST } });
  assert.strictEqual(r.status, 200);
  assert.ok(r.body.ranges[0].retroactive);
  assert.strictEqual(prisma.called('calendarException.create').length, 0);
});

test('editar y eliminar: del colegio, con baja logica, auditoria y confirmacion retroactiva', async () => {
  const u = as('COORDINATOR');
  existing = [{ id: 'e9', schoolId: 'A', name: 'Feriado', type: 'HOLIDAY', scope: 'SCHOOL', scopes: [], countsAttendance: false, separateAttendance: false, dateFrom: D('2099-03-02'), dateTo: D('2099-03-02'), createdAt: new Date() },
    { id: 'p1', schoolId: 'A', name: 'Pasado', type: 'HOLIDAY', scope: 'SCHOOL', scopes: [], countsAttendance: false, separateAttendance: false, dateFrom: D('2020-03-02'), dateTo: D('2020-03-02'), createdAt: new Date() }];
  assert.strictEqual((await call(app.url, 'DELETE', '/calendar/e9', { user: as('ADMIN', 'B') })).status, 404);
  assert.strictEqual((await call(app.url, 'DELETE', '/calendar/e9', { user: u })).status, 200);
  const upd = prisma.called('calendarException.update')[0].args;
  assert.ok(upd.data.deletedAt instanceof Date, 'baja logica');
  assert.strictEqual(prisma.called('calendarException.delete').length + prisma.called('calendarException.deleteMany').length, 0);
  assert.strictEqual(prisma.called('auditLog.create')[0].args.data.action, 'DELETED');
  // fecha pasada: confirmar
  const r = await call(app.url, 'DELETE', '/calendar/p1', { user: u });
  assert.strictEqual(r.status, 409);
  assert.strictEqual(r.body.code, 'RETROACTIVE');
  assert.strictEqual((await call(app.url, 'DELETE', '/calendar/p1?confirmRetroactive=true', { user: u })).status, 200);
  // edicion futura
  const e = await call(app.url, 'PUT', '/calendar/e9', { user: u, body: { name: 'Feriado editado', type: 'HOLIDAY', dateFrom: '2099-03-02', dateTo: '2099-03-02' } });
  assert.strictEqual(e.status, 200);
  assert.strictEqual(prisma.called('auditLog.create').pop().args.data.action, 'UPDATED');
  assert.strictEqual((await call(app.url, 'PUT', '/calendar/zzz', { user: u, body: { name: 'N', type: 'HOLIDAY', ...FUT } })).status, 404);
});

test('days: resuelve dia por dia para un grado', async () => {
  existing = [{ id: 'e1', schoolId: 'A', name: 'Suspension 8vo', type: 'SUSPENSION', scope: 'GRADES', scopes: [{ gradeName: '8vo' }], countsAttendance: false, separateAttendance: false, dateFrom: D('2026-12-08'), dateTo: D('2026-12-08'), createdAt: new Date() }];
  prisma.calls.length = 0;
  const p = await call(app.url, 'GET', '/calendar/days?from=2026-12-07&to=2026-12-13&grade=8vo', { user: as('TEACHER') });
  assert.strictEqual(p.status, 200);
  assert.deepStrictEqual(p.body.map(d => d.counts), [true, false, true, true, true, false, false]);
  assert.strictEqual(p.body[1].name, 'Suspension 8vo');
  const q = await call(app.url, 'GET', '/calendar/days?from=2026-12-07&to=2026-12-13&grade=11mo', { user: as('TEACHER') });
  assert.strictEqual(q.body[1].counts, true);
  assert.strictEqual((await call(app.url, 'GET', '/calendar/days?from=2026-12-07&to=2030-12-13', { user: as('TEACHER') })).status, 400);
});

test('Excel del calendario: nombre ATTENDVO_Calendario_Escolar_AAAA y una fila por regla', async () => {
  existing = [{ id: 'e1', schoolId: 'A', name: 'Suspension 8vo', type: 'SUSPENSION', scope: 'GRADES', scopes: [{ gradeName: '8vo' }], countsAttendance: false, separateAttendance: false, mandatory: true, reason: 'Lluvia', dateFrom: D('2026-12-08'), dateTo: D('2026-12-09'), createdAt: new Date() },
    { id: 'e2', schoolId: 'A', name: 'Horario especial', type: 'SPECIAL_SCHEDULE', scope: 'SCHOOL', scopes: [], countsAttendance: true, separateAttendance: false, mandatory: true, lateTime: '09:00', dateFrom: D('2026-12-10'), dateTo: D('2026-12-10'), createdAt: new Date() }];
  const r = await fetch(app.url + '/calendar/export?year=2026', { headers: { authorization: `Bearer ${token(as('TEACHER'))}` } });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.headers.get('content-disposition'), 'attachment; filename="ATTENDVO_Calendario_Escolar_2026.xlsx"');
  const wb = new ExcelJS.Workbook(); await wb.xlsx.load(Buffer.from(await r.arrayBuffer()));
  const rows = []; wb.worksheets[0].eachRow(x => rows.push(x.values.slice(1)));
  const data = rows.filter(x => /^2026-/.test(String(x[0])));
  assert.deepStrictEqual(data.map(x => [x[0], x[1], x[2], x[3], x[4], x[5]]), [
    ['2026-12-08', '2026-12-09', 'Suspension 8vo', 'Suspension de clases', 'Grados: 8vo', 'No'],
    ['2026-12-10', '2026-12-10', 'Horario especial', 'Horario especial', 'Todo el colegio', 'Si'],
  ]);
  assert.strictEqual(data[1][8], '09:00');
  assert.strictEqual((await fetch(app.url + '/calendar/export?year=1800', { headers: { authorization: `Bearer ${token(as('TEACHER'))}` } })).status, 400);
});
