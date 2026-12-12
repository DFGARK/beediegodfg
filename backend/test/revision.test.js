// Pruebas de la revision de diciembre 2026: respuesta minima a la estacion, estacion tomada de la
// credencial, conteo de ausentes, edicion de estudiante sin mover la tarjeta y restauracion sin codigo.
const test = require('node:test');
const assert = require('node:assert');
const { recordingPrisma, stubPrisma, fakeRes, startApp, call } = require('./helpers');

const baseStudent = {
  id: 's1', schoolId: 'A', rfidUid: 'UID1', firstName: 'Ana', lastName: 'Prueba', isActive: true,
  email: 'ana@example.com', phone: '5555', address: 'Zona 1', birthDate: '2010-01-01',
  school: { entryTime: '07:30', lateTime: '08:00' }, grade: { id: 'g1', name: 'Primero', section: 'A' },
};
// Recarga el modulo y los que guardan una referencia a Prisma, para que usen el doble de esta prueba.
const reload = (mod) => {
  for (const m of ['../src/lib/tenant', '../src/lib/audit', '../src/lib/calendar', mod]) delete require.cache[require.resolve(m)];
  return require(mod);
};

function register(responders, req) {
  const prisma = recordingPrisma(responders);
  stubPrisma(prisma);
  const { registerAttendance } = reload('../src/controllers/attendanceController');
  const res = fakeRes();
  return registerAttendance({ app: { get: () => null }, ...req }, res).then(() => ({ res, prisma }));
}

test('la estacion recibe solo lo que muestra: sin datos personales ni hash de credencial', async () => {
  const { res } = await register({
    'reader.findUnique': { id: 'r1', schoolId: 'A', isActive: true }, 'student.findFirst': baseStudent, 'attendance.findUnique': null,
    'attendance.create': (a) => ({ id: 'att1', ...a.data, student: baseStudent, reader: { id: 'r1', name: 'Entrada', apiKeyHash: 'abc' } }),
  }, { body: { rfidUid: 'UID1', readerId: 'r1' } });
  assert.strictEqual(res.statusCode, 200);
  const json = JSON.stringify(res.body);
  for (const leak of ['ana@example.com', '5555', 'Zona 1', '2010-01-01', 'apiKeyHash']) assert.ok(!json.includes(leak), `no debe incluir ${leak}`);
  assert.strictEqual(res.body.studentName, 'Ana Prueba');
  assert.strictEqual(res.body.student.firstName, 'Ana');
  assert.ok(['PRESENT', 'LATE', 'ABSENT'].includes(res.body.status));
  assert.ok(json.length < 700, `respuesta corta para el firmware (${json.length} bytes)`);
});

test('estacion con credencial propia sin readerId en el cuerpo: se usa la de la credencial', async () => {
  const { prisma } = await register({
    'reader.findUnique': { id: 'r1', schoolId: 'A', isActive: true }, 'student.findFirst': baseStudent, 'attendance.findUnique': null,
    'attendance.create': (a) => ({ id: 'att1', ...a.data, student: baseStudent, reader: null }),
  }, { body: { rfidUid: 'UID1', eventId: 'e1' }, readerAuth: { readerId: 'r1', legacy: false } });
  assert.strictEqual(prisma.called('attendance.create')[0].args.data.readerId, 'r1');
  assert.strictEqual(prisma.called('scanEvent.create').length, 1, 'queda registrado para reintentos');
});

test('estadisticas: un registro AUSENTE cuenta como ausente', async () => {
  const prisma = recordingPrisma({
    'student.findMany': [1, 2, 3, 4].map(i => ({ id: `s${i}`, gradeId: 'g1', grade: { id: 'g1', name: 'Primero' } })),
    'calendarException.findMany': [],
    'attendance.findMany': [
      { studentId: 's1', status: 'PRESENT' }, { studentId: 's2', status: 'LATE' }, { studentId: 's3', status: 'ABSENT' },
    ],
  });
  stubPrisma(prisma);
  const { getStats } = reload('../src/controllers/attendanceController');
  const res = fakeRes();
  await getStats({ query: { date: '2026-12-09' }, user: { schoolId: 'A' } }, res); // miercoles
  assert.strictEqual(res.body.total, 4);
  assert.strictEqual(res.body.absent, 2, JSON.stringify(res.body));
  assert.strictEqual(res.body.present + res.body.late + res.body.excused + res.body.absent, res.body.total);
});

test('editar un estudiante con la misma tarjeta no cambia la fecha de asignacion', async () => {
  const prisma = recordingPrisma({
    'student.findFirst': { id: 's1', rfidUid: 'D0CB8A5F', isActive: true },
    'grade.findFirst': { id: 'g1' },
    'student.update': (a) => ({ id: 's1', ...a.data }),
  });
  stubPrisma(prisma);
  const { updateStudent } = reload('../src/controllers/studentsController');
  const res = fakeRes();
  await updateStudent({ params: { id: 's1' }, user: { id: 'u', schoolId: 'A' }, body: { firstName: 'Ana', rfidUid: 'd0:cb:8a:5f', gradeId: 'g1' } }, res);
  assert.strictEqual(res.statusCode, 200);
  const data = prisma.called('student.update')[0].args.data;
  assert.ok(!('rfidAssignedAt' in data) && !('rfidUid' in data), JSON.stringify(data));
});

test('editar con tarjeta nueva: la desbloquea y lo deja en la auditoria', async () => {
  const prisma = recordingPrisma({
    'student.findFirst': { id: 's1', rfidUid: 'D0CB8A5F', isActive: true },
    'student.update': (a) => ({ id: 's1', ...a.data }),
  });
  stubPrisma(prisma);
  const { updateStudent } = reload('../src/controllers/studentsController');
  const res = fakeRes();
  await updateStudent({ params: { id: 's1' }, user: { id: 'u', schoolId: 'A' }, body: { rfidUid: 'AABBCCDD' } }, res);
  const data = prisma.called('student.update')[0].args.data;
  assert.strictEqual(data.rfidUid, 'AABBCCDD');
  assert.strictEqual(data.rfidBlocked, false);
  assert.ok(data.rfidAssignedAt instanceof Date);
  assert.strictEqual(prisma.called('auditLog.create')[0].args.data.action, 'CARD_ASSIGN');
});

test('desactivar desde el formulario libera la tarjeta', async () => {
  const prisma = recordingPrisma({
    'student.findFirst': { id: 's1', rfidUid: 'D0CB8A5F', isActive: true },
    'student.update': (a) => ({ id: 's1', ...a.data }),
  });
  stubPrisma(prisma);
  const { updateStudent } = reload('../src/controllers/studentsController');
  const res = fakeRes();
  await updateStudent({ params: { id: 's1' }, user: { id: 'u', schoolId: 'A' }, body: { isActive: false, rfidUid: 'D0CB8A5F' } }, res);
  const data = prisma.called('student.update')[0].args.data;
  assert.strictEqual(data.isActive, false);
  assert.strictEqual(data.rfidUid, null);
});

test('restaurar sin codigo: se rechaza antes de leer el archivo', async () => {
  process.env.SETUP_TOKEN = 'codigo-de-instalacion-largo';
  const prisma = recordingPrisma({ 'school.count': 0, 'user.count': 0 });
  stubPrisma(prisma);
  reload('../src/controllers/setupController');
  const router = reload('../src/routes/setup');
  const app = await startApp({ '/setup': router });
  try {
    const big = Buffer.alloc(2 * 1024 * 1024, 1);
    const r = await fetch(`${app.url}/setup/restore`, { method: 'POST', headers: { 'content-type': 'application/octet-stream', 'x-setup-token': 'malo' }, body: big });
    assert.strictEqual(r.status, 403);
  } finally { await app.close(); delete process.env.SETUP_TOKEN; }
});

test('importar: encuentra los encabezados aunque el Excel traiga un titulo arriba', async () => {
  stubPrisma(recordingPrisma({}));
  const ExcelJS = require('exceljs');
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Hoja1');
  ws.addRow(['Beehive International School']);
  ws.addRow(['Informacion de estudiantes']);
  ws.addRow(['#', 'Estudiante', 'Grado', 'Usuario Colplex']);
  ws.addRow([1, 'LOPEZ GARCIA, ANDREA', 'SEPTIMO HIGH SCHOOL A', 'BES0001']);
  const b64 = Buffer.from(await wb.xlsx.writeBuffer()).toString('base64');
  const { _parseWorkbook } = reload('../src/controllers/studentImportController');
  const out = await _parseWorkbook(b64);
  assert.ok(!out.error, out.error);
  assert.strictEqual(out.rows.length, 1);
  assert.strictEqual(out.rows[0].code, 'BES0001');
  assert.strictEqual(out.rows[0].firstName, 'Andrea');
});
