// Registro rapido de estudiantes y tarjetas: importacion, validaciones de tarjeta y registro continuo.
const test = require('node:test');
const assert = require('node:assert');
const ExcelJS = require('exceljs');
const { recordingPrisma, stubPrisma, fakeRes } = require('./helpers');

const user = { id: 'u1', schoolId: 'A', firstName: 'Ana', lastName: 'Admin', role: 'ADMIN', email: 'a@x' };
const secretary = { ...user, id: 'u2', role: 'SECRETARY' };

function load(mod, responders) {
  const prisma = recordingPrisma(responders);
  stubPrisma(prisma);
  for (const m of [mod, '../src/lib/tenant', '../src/lib/audit']) delete require.cache[require.resolve(m)];
  return { prisma, c: require(mod) };
}
const IMP = '../src/controllers/studentImportController';
const STU = '../src/controllers/studentsController';
const RDR = '../src/controllers/readersController';

test('isValidUid: solo hexadecimal de 4, 7 o 10 bytes ya normalizado', () => {
  const { isValidUid, normalizeUid } = require('../src/lib/uid');
  assert.ok(isValidUid('D0CB8A5F'));
  assert.ok(isValidUid(normalizeUid('04:a1:b2:c3:d4:e5:f6')));
  assert.ok(isValidUid('00000000'));            // ceros iniciales se conservan
  assert.ok(!isValidUid('ZZ'));
  assert.ok(!isValidUid('D0CB8A5'));            // largo impar
  assert.ok(!isValidUid('d0cb8a5f'));           // sin normalizar
  assert.strictEqual(normalizeUid(' d0-cb 8a:5f '), 'D0CB8A5F');
});

test('tarjeta manual: UID invalido 400, estudiante inactivo 409, y la asignacion queda auditada', async () => {
  let { c } = load(STU, { 'student.findFirst': { id: 's1', rfidUid: null, isActive: true } });
  let res = fakeRes(); await c.assignRfid({ params: { id: 's1' }, body: { rfidUid: 'HOLA' }, user }, res);
  assert.strictEqual(res.statusCode, 400); assert.strictEqual(res.body.code, 'INVALID_UID');

  ({ c } = load(STU, { 'student.findFirst': { id: 's1', rfidUid: null, isActive: false } }));
  res = fakeRes(); await c.assignRfid({ params: { id: 's1' }, body: { rfidUid: 'd0:cb:8a:5f' }, user }, res);
  assert.strictEqual(res.statusCode, 409); assert.strictEqual(res.body.code, 'INACTIVE_STUDENT');

  const ctx = load(STU, { 'student.findFirst': { id: 's1', rfidUid: 'AABBCCDD', isActive: true }, 'student.update': (a) => ({ id: 's1', ...a.data }) });
  res = fakeRes(); await ctx.c.assignRfid({ params: { id: 's1' }, body: { rfidUid: 'd0:cb:8a:5f' }, user }, res);
  assert.strictEqual(res.statusCode, 200);
  assert.strictEqual(ctx.prisma.called('student.update')[0].args.data.rfidUid, 'D0CB8A5F');
  const audit = ctx.prisma.called('auditLog.create')[0].args.data;
  assert.strictEqual(audit.action, 'CARD_ASSIGN');
  assert.strictEqual(audit.details.previousCard, 'AABBCCDD');
});

test('desactivar con cardAction=block conserva la tarjeta bloqueada; por defecto la libera', async () => {
  let ctx = load(STU, { 'student.findFirst': { id: 's1', rfidUid: 'D0CB8A5F', isActive: true } });
  let res = fakeRes(); await ctx.c.deleteStudent({ params: { id: 's1' }, query: { cardAction: 'block' }, user }, res);
  assert.deepStrictEqual(ctx.prisma.called('student.update')[0].args.data, { isActive: false, rfidBlocked: true });
  assert.strictEqual(res.body.blockedCard, 'D0CB8A5F');
  ctx = load(STU, { 'student.findFirst': { id: 's1', rfidUid: 'D0CB8A5F', isActive: true } });
  res = fakeRes(); await ctx.c.deleteStudent({ params: { id: 's1' }, query: {}, user }, res);
  assert.strictEqual(ctx.prisma.called('student.update')[0].args.data.rfidUid, null);
  assert.ok(ctx.prisma.called('auditLog.create').some(x => x.args.data.action === 'CARD_RELEASE'));
});

test('listado: filtro "sin tarjeta" y sin limite trae a todos los elegibles', async () => {
  const { prisma, c } = load(STU, { 'student.findMany': [] });
  const res = fakeRes(); await c.getStudents({ query: { card: 'none', isActive: 'true' }, user }, res);
  const args = prisma.called('student.findMany')[0].args;
  assert.strictEqual(args.where.rfidUid, null);
  assert.strictEqual(args.take, undefined);
});

test('historial de tarjetas: incluye tarjetas que le quitaron al estudiante', async () => {
  const rows = [
    { id: 'l1', entityId: 's1', action: 'CARD_LINK', userName: 'Ana', createdAt: new Date(), details: { rfidUid: 'D0CB8A5F', previousCard: 'AABBCCDD', readerId: 'r1' } },
    { id: 'l2', entityId: 's9', action: 'CARD_LINK', userName: 'Ana', createdAt: new Date(), details: { rfidUid: '11223344', takenFrom: 's1' } },
  ];
  const { c } = load(STU, { 'student.findFirst': { id: 's1', rfidUid: 'D0CB8A5F', rfidAssignedAt: null, rfidBlocked: false }, 'auditLog.findMany': rows });
  const res = fakeRes(); await c.cardHistory({ params: { id: 's1' }, user }, res);
  assert.strictEqual(res.body.events[0].action, 'CARD_LINK');
  assert.strictEqual(res.body.events[0].previousCard, 'AABBCCDD');
  assert.strictEqual(res.body.events[1].action, 'CARD_TAKEN');
  assert.strictEqual(res.body.current.rfidUid, 'D0CB8A5F');
});

const grades = [{ id: 'g1', name: '11mo HS', section: 'A', year: 2026 }, { id: 'g0', name: '11mo HS', section: 'A', year: 2025 }];

test('analizar importacion: nuevos, existentes, duplicados, grados inexistentes y tarjetas en uso', async () => {
  const existing = [{ id: 'sx', schoolId: 'A', studentCode: 'C2', firstName: 'Beto', lastName: 'Q', gradeId: 'g1', rfidUid: null, isActive: true, colplexId: null }];
  const holders = [{ id: 'sh', schoolId: 'A', studentCode: 'C9', firstName: 'Zoe', lastName: 'Z', rfidUid: 'AABBCCDD' }];
  const { c } = load(IMP, {
    'grade.findMany': grades,
    'student.findMany': (a) => (a.where.studentCode ? existing : holders),
  });
  const rows = [
    { row: 2, code: 'C1', firstName: 'Ana', lastName: 'P', grade: '11MO hs', section: 'a', year: '', colplexId: '', rfidUid: 'd0:cb:8a:5f' },
    { row: 3, code: 'C2', firstName: 'Roberto', lastName: 'Q', grade: '11mo HS', section: 'A', year: '2026', colplexId: '', rfidUid: '' },
    { row: 4, code: 'C1', firstName: 'Ana', lastName: 'P', grade: '11mo HS', section: 'A', year: '', colplexId: '', rfidUid: '' },
    { row: 5, code: 'C3', firstName: 'Caro', lastName: 'R', grade: '12vo', section: 'B', year: '', colplexId: '', rfidUid: '' },
    { row: 6, code: 'C4', firstName: 'Dani', lastName: 'S', grade: '11mo HS', section: 'A', year: '', colplexId: '', rfidUid: 'AABBCCDD' },
    { row: 7, code: 'C5', firstName: 'Eva', lastName: 'T', grade: '11mo HS', section: 'A', year: '', colplexId: '', rfidUid: 'XYZ' },
  ];
  const res = fakeRes(); await c.analyzeImport({ body: { rows }, user }, res);
  const by = Object.fromEntries(res.body.rows.map(r => [r.row, r]));
  assert.strictEqual(by[2].status, 'new'); assert.strictEqual(by[2].gradeId, 'g1'); assert.strictEqual(by[2].rfidUid, 'D0CB8A5F');
  assert.strictEqual(by[3].status, 'existing'); assert.deepStrictEqual(by[3].changes, ['nombre']);
  assert.strictEqual(by[4].status, 'duplicate');
  assert.strictEqual(by[5].status, 'error'); assert.deepStrictEqual(res.body.unknownGrades, ['12vo B']);
  assert.strictEqual(by[6].status, 'error'); assert.match(by[6].errors.join(), /Zoe Z/);
  assert.strictEqual(by[7].status, 'error'); assert.match(by[7].errors.join(), /UID invalido/);
  assert.deepStrictEqual(
    { n: res.body.summary.new, e: res.body.summary.existing, er: res.body.summary.errors, d: res.body.summary.duplicates, w: res.body.summary.withoutCard },
    { n: 1, e: 1, er: 3, d: 1, w: 1 },
  );
});

test('confirmar importacion: crea los nuevos y NO toca existentes sin confirmacion explicita', async () => {
  const existing = [{ id: 'sx', schoolId: 'A', studentCode: 'C2', firstName: 'Beto', lastName: 'Q', gradeId: 'g1', rfidUid: null, isActive: true, colplexId: null }];
  const { prisma, c } = load(IMP, {
    'grade.findMany': grades,
    'student.findMany': (a) => (a.where.rfidUid ? [] : a.where.schoolId ? [{ id: 'new1', rfidUid: 'D0CB8A5F' }] : existing),
    'student.count': 5,
  });
  const rows = [
    { row: 2, code: 'C1', firstName: 'Ana', lastName: 'P', grade: '11mo HS', section: 'A', rfidUid: 'D0CB8A5F' },
    { row: 3, code: 'C2', firstName: 'Roberto', lastName: 'Q', grade: '11mo HS', section: 'A' },
  ];
  let res = fakeRes(); await c.commitImport({ body: { rows }, user }, res);
  assert.strictEqual(res.body.created, 1); assert.strictEqual(res.body.updated, 0); assert.strictEqual(res.body.skipped, 1);
  const data = prisma.called('student.createMany')[0].args.data[0];
  assert.strictEqual(data.studentCode, 'C1'); assert.strictEqual(data.schoolId, 'A'); assert.strictEqual(data.rfidUid, 'D0CB8A5F'); assert.ok(data.rfidAssignedAt);
  assert.strictEqual(prisma.called('student.update').length, 0);
  assert.strictEqual(prisma.called('auditLog.createMany')[0].args.data[0].action, 'IMPORT_CARD');

  const ctx = load(IMP, { 'grade.findMany': grades, 'student.findMany': (a) => (a.where.studentCode ? existing : []), 'student.findUnique': { rfidUid: null }, 'student.count': 0 });
  res = fakeRes(); await ctx.c.commitImport({ body: { rows: [rows[1]], updateExisting: true }, user }, res);
  assert.strictEqual(res.body.updated, 1);
  assert.strictEqual(ctx.prisma.called('student.update')[0].args.data.firstName, 'Roberto');
});

test('confirmar importacion: el servidor revalida y no crea filas con error aunque la web las mande', async () => {
  const { prisma, c } = load(IMP, { 'grade.findMany': grades, 'student.findMany': [], 'student.count': 0 });
  const res = fakeRes();
  await c.commitImport({ body: { rows: [{ row: 2, code: 'C7', firstName: 'X', lastName: 'Y', grade: 'Inexistente', section: 'Z' }] }, user }, res);
  assert.strictEqual(res.body.created, 0); assert.strictEqual(res.body.failed.length, 1);
  assert.strictEqual(prisma.called('student.createMany').length, 0);
});

test('leer Excel real: encabezados con tildes/alias, codigos numericos y filas vacias', async () => {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Hoja');
  ws.addRow(['Código', 'Nombres', 'Apellidos', 'Grado', 'Sección', 'UID RFID']);
  ws.addRow([2024001, 'Ana', 'Pérez', '11mo HS', 'A', 'd0cb8a5f']);
  ws.addRow([]);
  ws.addRow(['C2', 'Beto', 'Q', '11mo HS', 'A', '']);
  const b64 = Buffer.from(await wb.xlsx.writeBuffer()).toString('base64');
  const { _parseWorkbook } = load(IMP, {}).c;
  const out = await _parseWorkbook(b64);
  assert.strictEqual(out.rows.length, 2);
  assert.strictEqual(out.rows[0].code, '2024001');
  assert.strictEqual(out.rows[0].lastName, 'Pérez');
  assert.strictEqual(out.rows[0].rfidUid, 'd0cb8a5f');

  const bad = new ExcelJS.Workbook(); bad.addWorksheet('x').addRow(['Nombre', 'Grado']);
  const miss = await _parseWorkbook(Buffer.from(await bad.xlsx.writeBuffer()).toString('base64'));
  assert.match(miss.error, /Faltan columnas/); assert.ok(miss.missing.includes('Codigo'));
});

const liveReader = { id: 'r1', isActive: true, lastSeen: new Date() };

test('registro continuo: otra persona usando la estacion bloquea (READER_BUSY); la misma persona la retoma', async () => {
  const busy = { id: 'ls0', userId: 'u9', userName: 'Beto Coord', status: 'ACTIVE', expiresAt: new Date(Date.now() + 60000) };
  let ctx = load(RDR, { 'reader.findFirst': liveReader, 'cardLinkSession.findFirst': busy });
  let res = fakeRes(); await ctx.c.startLink({ params: { id: 'r1' }, body: { mode: 'CONTINUOUS' }, user }, res);
  assert.strictEqual(res.statusCode, 409); assert.strictEqual(res.body.code, 'READER_BUSY'); assert.match(res.body.error, /Beto Coord/);
  assert.strictEqual(ctx.prisma.called('cardLinkSession.create').length, 0);

  ctx = load(RDR, { 'reader.findFirst': liveReader, 'cardLinkSession.findFirst': { ...busy, userId: 'u1' }, 'cardLinkSession.create': (a) => ({ id: 'ls1', ...a.data }) });
  res = fakeRes(); await ctx.c.startLink({ params: { id: 'r1' }, body: { mode: 'CONTINUOUS', ttlSeconds: 1800 }, user }, res);
  assert.strictEqual(res.statusCode, 201);
  const d = ctx.prisma.called('cardLinkSession.create')[0].args.data;
  assert.strictEqual(d.mode, 'CONTINUOUS'); assert.strictEqual(d.studentId, null);
  const ttl = (new Date(d.expiresAt) - Date.now()) / 1000;
  assert.ok(ttl > 1700 && ttl <= 1800, `ttl ${ttl}`);
});

test('vinculacion individual sigue limitada a 5 minutos', async () => {
  const ctx = load(RDR, { 'reader.findFirst': liveReader, 'student.findFirst': { id: 's1' }, 'cardLinkSession.create': (a) => ({ id: 'ls1', ...a.data }) });
  const res = fakeRes(); await ctx.c.startLink({ params: { id: 'r1' }, body: { studentId: 's1', ttlSeconds: 1800 }, user }, res);
  const ttl = (new Date(ctx.prisma.called('cardLinkSession.create')[0].args.data.expiresAt) - Date.now()) / 1000;
  assert.ok(ttl <= 300);
});

test('registro continuo: confirmar pasa la sesion a ACTIVE para la siguiente tarjeta y extiende el tiempo', async () => {
  const sess = { id: 'ls1', schoolId: 'A', readerId: 'r1', status: 'DETECTED', mode: 'CONTINUOUS', detectedUid: 'D0CB8A5F', studentId: null, expiresAt: new Date(Date.now() + 30000) };
  const ctx = load(RDR, { 'cardLinkSession.findFirst': sess, 'student.findFirst': (a) => (a.where.rfidUid ? null : { id: 's2', firstName: 'Juan', lastName: 'R', isActive: true, rfidUid: null }) });
  const res = fakeRes(); await ctx.c.confirmLink({ params: { sid: 'ls1' }, body: { studentId: 's2' }, user, app: { get: () => null } }, res);
  assert.strictEqual(res.statusCode, 200);
  const upd = ctx.prisma.called('cardLinkSession.update')[0].args.data;
  assert.strictEqual(upd.status, 'ACTIVE'); assert.strictEqual(upd.detectedUid, null); assert.strictEqual(upd.lastLinkedName, 'Juan R');
  assert.ok(new Date(upd.expiresAt) - Date.now() > 500_000);
  assert.strictEqual(ctx.prisma.called('student.update')[0].args.data.rfidUid, 'D0CB8A5F');
});

test('reasignar una tarjeta de otro estudiante: Secretaria no puede (403); Administracion si y queda auditado', async () => {
  const sess = { id: 'ls1', schoolId: 'A', readerId: 'r1', status: 'DETECTED', mode: 'CONTINUOUS', detectedUid: 'D0CB8A5F', studentId: null, expiresAt: new Date(Date.now() + 30000) };
  const st = { id: 's2', firstName: 'Juan', lastName: 'R', isActive: true, rfidUid: null };
  const holder = { id: 's1', schoolId: 'A', firstName: 'Ana', lastName: 'P' };
  const mk = () => load(RDR, { 'cardLinkSession.findFirst': sess, 'student.findFirst': (a) => (a.where.rfidUid ? holder : st) });
  let ctx = mk();
  let res = fakeRes(); await ctx.c.confirmLink({ params: { sid: 'ls1' }, body: { studentId: 's2', replace: true }, user: secretary, app: { get: () => null } }, res);
  assert.strictEqual(res.statusCode, 403); assert.strictEqual(res.body.code, 'REASSIGN_FORBIDDEN');
  assert.strictEqual(ctx.prisma.called('student.update').length, 0);
  ctx = mk();
  res = fakeRes(); await ctx.c.confirmLink({ params: { sid: 'ls1' }, body: { studentId: 's2', replace: true }, user, app: { get: () => null } }, res);
  assert.strictEqual(res.statusCode, 200);
  assert.strictEqual(ctx.prisma.called('auditLog.create')[0].args.data.details.takenFrom, 's1');
});

test('descartar tarjeta detectada deja la sesion lista para otra; sesion activa se puede consultar para retomar', async () => {
  let ctx = load(RDR, { 'cardLinkSession.findFirst': { id: 'ls1', schoolId: 'A', status: 'DETECTED', detectedUid: 'X' } });
  let res = fakeRes(); await ctx.c.discardLink({ params: { sid: 'ls1' }, user }, res);
  assert.deepStrictEqual(ctx.prisma.called('cardLinkSession.update')[0].args.data, { status: 'ACTIVE', detectedUid: null, detectedAt: null });

  ctx = load(RDR, { 'reader.findFirst': { id: 'r1' }, 'cardLinkSession.findFirst': { id: 'ls1', readerId: 'r1', mode: 'CONTINUOUS', status: 'ACTIVE', userId: 'u1', userName: 'Ana Admin', expiresAt: new Date(Date.now() + 1000) } });
  res = fakeRes(); await ctx.c.activeLink({ params: { id: 'r1' }, user }, res);
  assert.strictEqual(res.body.id, 'ls1'); assert.strictEqual(res.body.userName, 'Ana Admin');
});

test('lectores: muestran la sesion de vinculacion vigente (quien la usa) para regresar a modo asistencia', async () => {
  const ctx = load(RDR, {
    'reader.findMany': [{ id: 'r1', isActive: true, lastSeen: new Date(), apiKeyHash: null }, { id: 'r2', isActive: true, lastSeen: null, apiKeyHash: null }],
    'cardLinkSession.findMany': [{ id: 'ls1', readerId: 'r1', mode: 'CONTINUOUS', status: 'ACTIVE', userId: 'u1', userName: 'Ana Admin', expiresAt: new Date() }],
  });
  const res = fakeRes(); await ctx.c.getReaders({ user }, res);
  assert.strictEqual(res.body[0].linkSession.userName, 'Ana Admin');
  assert.strictEqual(res.body[1].linkSession, null);
});

test('importar creando grados: Admin crea el grado que falta y agrega a los estudiantes; Secretaria no puede', async () => {
  const created = [];
  const grades2 = [...grades];
  const ctx = load(IMP, {
    'grade.findMany': () => grades2,
    'grade.upsert': (a) => { const g = { id: 'gNew', ...a.create }; grades2.push(g); created.push(g); return g; },
    'student.findMany': (a) => (a.where.schoolId ? [] : []),
    'student.count': 0,
  });
  const rows = [{ row: 2, code: 'Z1', firstName: 'Ana', lastName: 'P', grade: '12vo', section: 'B' }, { row: 3, code: 'Z2', firstName: 'Beto', lastName: 'Q', grade: '12vo', section: 'B' }];
  let res = fakeRes(); await ctx.c.analyzeImport({ body: { rows, createGrades: true }, user }, res);
  assert.strictEqual(res.body.summary.new, 2); assert.strictEqual(res.body.summary.errors, 0);
  assert.ok(res.body.rows.every(r => r.newGrade));
  res = fakeRes(); await ctx.c.commitImport({ body: { rows, createGrades: true }, user }, res);
  assert.strictEqual(res.body.gradesCreated, 1);
  assert.strictEqual(created[0].name, '12vo'); assert.strictEqual(created[0].section, 'B');
  assert.strictEqual(res.body.created, 2);
  assert.strictEqual(ctx.prisma.called('student.createMany')[0].args.data[0].gradeId, 'gNew');

  const sec = load(IMP, { 'grade.findMany': grades, 'student.findMany': [] });
  res = fakeRes(); await sec.c.commitImport({ body: { rows, createGrades: true }, user: secretary }, res);
  assert.strictEqual(res.statusCode, 403);
  res = fakeRes(); await sec.c.analyzeImport({ body: { rows, createGrades: true }, user: secretary }, res);
  assert.strictEqual(res.body.summary.errors, 2, 'sin permiso, el grado inexistente sigue siendo error');
});

test('Colplex: grado + seccion juntos se separan (HS = A, BYS = B; CCLL y Computacion son secciones aparte)', () => {
  const { parseGradeText } = require('../src/lib/colplex');
  const cases = {
    'CUARTO A': ['4to Primaria', 'A'], 'SEXTO B': ['6to Primaria', 'B'],
    'SEPTIMO HIGH SCHOOL A': ['7mo', 'A'], 'SEPTIMO BYS B': ['7mo', 'B'], 'NOVENO HIGH SCHOOL A': ['9no', 'A'], 'OCTAVO BYS': ['8vo', 'B'],
    'DECIMO HS CCLL A': ['10mo', 'A CCLL'], 'DECIMO BYS CCLL': ['10mo', 'B CCLL'],
    'DECIMO HS COMPUTACION A': ['10mo', 'A Computación'], 'DECIMO BYS COMPUTACION': ['10mo', 'B Computación'],
    'UNDECIMO HS COMPU': ['11mo', 'A Computación'], 'UNDECIMO BYS CCLL': ['11mo', 'B CCLL'],
    'Décimo hs ccll': ['10mo', 'A CCLL'], 'SEPTIMO C': ['7mo', 'C'], 'PREPARATORIA A': ['PREPARATORIA', 'A'],
  };
  for (const [txt, [grade, section]] of Object.entries(cases)) assert.deepStrictEqual(parseGradeText(txt), { grade, section }, txt);
});

test('Colplex: nombres en formato normal (particulas, guiones, tildes) y respetando lo que ya viene escrito', () => {
  const { splitFullName, titleCaseName } = require('../src/lib/colplex');
  assert.deepStrictEqual(splitFullName('BARRIOS DEL VALLE, HEYSSELL VICTORIA'), { lastName: 'Barrios del Valle', firstName: 'Heyssell Victoria' });
  assert.deepStrictEqual(splitFullName('DE LEÓN ARGUETA, JOSÉ SEBASTIÁN'), { lastName: 'De León Argueta', firstName: 'José Sebastián' });
  assert.deepStrictEqual(splitFullName('TSENG, WEI-NING'), { lastName: 'Tseng', firstName: 'Wei-Ning' });
  assert.strictEqual(titleCaseName('de León Mejicanos'), 'De León Mejicanos');
  assert.strictEqual(titleCaseName('Armendáriz del Valle'), 'Armendáriz del Valle');
  assert.strictEqual(titleCaseName("O'BRIEN Y SAN JUAN"), "O'Brien y San Juan");
});

test('importar el Excel de Colplex tal cual: #, Estudiante, Grado, Usuario Colplex', async () => {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Estudiantes');
  ws.addRow(['#', 'Estudiante', 'Grado', 'Usuario Colplex']);
  ws.addRow([136, 'BARRIOS DEL VALLE, HEYSSE VICTORIA', 'CUARTO A', 'BES4408']);
  ws.addRow([290, 'TSENG, WEI-NING', 'UNDECIMO HS COMPU', 'BES4790']);
  ws.addRow([12, 'PEREZ LOPEZ, ANA', 'SEPTIMO HIGH SCHOOL A', 'BES12']);
  const b64 = Buffer.from(await wb.xlsx.writeBuffer()).toString('base64');
  const { c } = load(IMP, {});
  const out = await c._parseWorkbook(b64);
  assert.ok(!out.error, out.error);
  assert.strictEqual(out.rows.length, 3);
  assert.deepStrictEqual(
    (({ code, colplexId, lastName, firstName, grade, section }) => ({ code, colplexId, lastName, firstName, grade, section }))(out.rows[0]),
    { code: 'BES4408', colplexId: 'BES4408', lastName: 'Barrios del Valle', firstName: 'Heysse Victoria', grade: '4to Primaria', section: 'A' },
  );
  assert.strictEqual(out.rows[1].grade, '11mo'); assert.strictEqual(out.rows[1].section, 'A Computación');
  assert.strictEqual(out.rows[2].grade, '7mo'); assert.strictEqual(out.rows[2].section, 'A');

  // Y el analisis lo acepta creando los grados (Admin), sin errores.
  const ctx = load(IMP, { 'grade.findMany': [], 'student.findMany': [] });
  const res = fakeRes(); await ctx.c.analyzeImport({ body: { fileBase64: b64, createGrades: true }, user }, res);
  assert.strictEqual(res.body.summary.new, 3); assert.strictEqual(res.body.summary.errors, 0);
});
