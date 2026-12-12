// ATTENDVO Family — pruebas obligatorias (a nivel HTTP: rutas y middleware reales, base de datos en memoria).
const test = require('node:test');
const assert = require('node:assert');
const bcrypt = require('bcryptjs');
const ExcelJS = require('exceljs');
const { recordingPrisma, stubPrisma, startApp, call, token: staffToken } = require('./helpers');

// ---------------- Base de datos en memoria ----------------
const db = {};
let seq = 0;
const id = (p) => `${p}${++seq}`;
const iso = (d) => d.toISOString().slice(0, 10);
const day = (s) => new Date(`${s}T00:00:00Z`);
const cmp = (a, b) => (a instanceof Date ? a.getTime() : a) - (b instanceof Date ? b.getTime() : b);
function match(row, where) {
  if (!where) return true;
  return Object.entries(where).every(([k, v]) => {
    if (k === 'AND') return v.every(w => match(row, w));
    if (k === 'OR') return v.some(w => match(row, w));
    if (k === 'student' && v && typeof v === 'object') { const s = db.student.find(x => x.id === row.studentId); return s && match(s, v); }
    const x = row[k];
    if (v === null) return x == null;
    if (v instanceof Date) return x instanceof Date && x.getTime() === v.getTime();
    if (v && typeof v === 'object') {
      if ('in' in v) return v.in.includes(x);
      if ('not' in v) return v.not === null ? x != null : x !== v.not;
      return ['gte', 'lte', 'gt', 'lt'].every(op => !(op in v) || (x != null && ({ gte: cmp(x, v.gte) >= 0, lte: cmp(x, v.lte) <= 0, gt: cmp(x, v.gt) > 0, lt: cmp(x, v.lt) < 0 })[op]));
    }
    return x === v;
  });
}
const T = (name) => ({
  findMany: (a = {}) => { let r = db[name].filter(x => match(x, a.where)); if (a.take) r = r.slice(0, a.take); return r.map(x => ({ ...x, ...(name === 'student' ? { grade: db.grade.find(g => g.id === x.gradeId) } : {}) })); },
  findFirst: (a = {}) => db[name].find(x => match(x, a.where)) || null,
  findUnique: (a) => { const s = db[name].find(x => match(x, a.where)); return s ? { ...s, ...(name === 'student' ? { grade: db.grade.find(g => g.id === s.gradeId) } : {}) } : null; },
  count: (a = {}) => db[name].filter(x => match(x, a.where)).length,
  create: (a) => { const r = { id: id(name[0]), createdAt: new Date(), ...a.data }; db[name].push(r); return r; },
  update: (a) => { const r = db[name].find(x => match(x, a.where)); Object.assign(r, a.data); return r; },
  updateMany: (a) => { const rs = db[name].filter(x => match(x, a.where)); rs.forEach(r => Object.assign(r, a.data)); return { count: rs.length }; },
  createMany: (a) => { let n = 0; for (const d of a.data) { if (a.skipDuplicates && d.dedupeKey && db[name].some(x => x.dedupeKey === d.dedupeKey)) continue; db[name].push({ id: id('n'), createdAt: new Date(), readAt: null, attempts: 0, ...d }); n++; } return { count: n }; },
  upsert: (a) => {
    const w = a.where.guardianId_studentId || a.where;
    const r = db[name].find(x => match(x, w));
    if (r) { Object.assign(r, a.update); return r; }
    const n = { id: id(name[0]), createdAt: new Date(), ...a.create }; db[name].push(n); return n;
  },
  groupBy: (a) => {
    const m = new Map();
    for (const x of db[name].filter(r => match(r, a.where))) { const k = a.by.map(b => x[b]).join('|'); m.set(k, (m.get(k) || 0) + 1); }
    return [...m].map(([k, c]) => ({ ...Object.fromEntries(a.by.map((b, i) => [b, k.split('|')[i]])), _count: { _all: c } }));
  },
});
const MODELS = ['school', 'grade', 'student', 'guardian', 'guardianStudent', 'attendance', 'excuse', 'excuseAudit', 'familyNotification', 'auditLog', 'calendarException', 'pushSubscription', 'reader', 'scanEvent', 'cardLinkSession', 'user'];
const responders = {};
for (const m of MODELS) for (const [op, fn] of Object.entries(T(m))) responders[`${m}.${op}`] = fn;
// splitByRecords usa distinct: fechas con algun registro en el colegio.
responders['attendance.findMany'] = (a = {}) => {
  const rows = db.attendance.filter(x => match(x, a.where));
  if (a.distinct) { const seen = new Set(); return rows.filter(r => { const k = iso(r.date); if (seen.has(k)) return false; seen.add(k); return true; }); }
  return rows;
};
responders['calendarException.findMany'] = (a) => db.calendarException.filter(e => match(e, a.where)).map(e => ({ ...e, scopes: [] }));
// Valores por defecto que Prisma pone al crear (segun schema.prisma).
const DEFAULTS = { guardian: { isActive: true, isDemo: false, tokenVersion: 0, notifyPush: true, notifyEmail: true, notifyWhatsapp: false, passwordHash: null, whatsappConsentAt: null }, guardianStudent: { isActive: true }, excuse: { deletedAt: null } };
const baseCreate = responders['guardian.create'];
for (const m of Object.keys(DEFAULTS)) { const orig = responders[`${m}.create`]; responders[`${m}.create`] = (a) => orig({ ...a, data: { ...DEFAULTS[m], ...a.data } }); }
responders['user.findUnique'] = (a) => db.user.find(u => u.id === a.where.id) || null;
const prisma = recordingPrisma(responders);
prisma.$transaction = async (x) => (Array.isArray(x) ? Promise.all(x) : x(prisma));
stubPrisma(prisma);

const PASS = 'Clave2026';
let HASH;
const todayKey = () => require('../src/lib/time').schoolDate().toISOString().slice(0, 10);
function seed() {
  for (const m of MODELS) db[m] = [];
  db.school.push({ id: 'A', familyEnabled: true, entryTime: '07:30', lateTime: '08:00' }, { id: 'B', familyEnabled: true });
  db.grade.push({ id: 'g1', name: '11mo HS', section: 'A', year: 2026, schoolId: 'A' });
  const st = (sid, fn, ln) => ({ id: sid, schoolId: 'A', firstName: fn, lastName: ln, gradeId: 'g1', isActive: true, rfidUid: `CARD${sid}`.padEnd(8, '0').slice(0, 8), rfidBlocked: false, createdAt: day('2026-01-05'), school: { entryTime: '07:30', lateTime: '08:00' } });
  db.student.push(st('s1', 'Ana', 'Lopez'), st('s2', 'Beto', 'Lopez'), st('s3', 'Caro', 'Otra'));
  const g = (gid, email, extra = {}) => ({ id: gid, schoolId: 'A', email, passwordHash: HASH, firstName: gid.toUpperCase(), lastName: 'Fam', isActive: true, isDemo: false, tokenVersion: 0, notifyPush: true, notifyEmail: true, notifyWhatsapp: false, whatsappConsentAt: null, phone: null, ...extra });
  db.guardian.push(g('gUno', 'uno@x.com'), g('gDos', 'dos@x.com'), g('gTres', 'tres@x.com', { phone: '+50255550000', notifyWhatsapp: true, whatsappConsentAt: new Date() }));
  const link = (gid, sid) => db.guardianStudent.push({ id: id('l'), schoolId: 'A', guardianId: gid, studentId: sid, isActive: true });
  link('gUno', 's1');                  // padre con un hijo
  link('gDos', 's1'); link('gDos', 's2'); // padre con varios hijos; s1 tiene dos encargados
  link('gTres', 's3');
  db.user.push({ id: 'coord', email: 'c@x', firstName: 'Coord', role: 'COORDINATOR', schoolId: 'A', isActive: true },
    { id: 'teacher', email: 't@x', firstName: 'Profe', role: 'TEACHER', schoolId: 'A', isActive: true },
    { id: 'admin', email: 'a@x', firstName: 'Admin', role: 'ADMIN', schoolId: 'A', isActive: true },
    { id: 'secre', email: 's@x', firstName: 'Secre', role: 'SECRETARY', schoolId: 'A', isActive: true });
}
const staff = (uid) => db.user.find(u => u.id === uid);

let app;
const login = async (email) => (await call(app.url, 'POST', '/family/auth/login', { body: { email, password: PASS } })).body.token;
const fam = (tok, method, path, body) => call(app.url, method, `/family${path}`, { body, headers: { authorization: `Bearer ${tok}` } });

test.before(async () => {
  process.env.FAMILY_ENABLED = 'true';
  HASH = await bcrypt.hash(PASS, 4);
  const events = [];
  app = await startApp({
    '/family': require('../src/routes/family'),
    '/guardians': require('../src/routes/guardians'),
    '/excuses': require('../src/routes/excuses'),
  }, { to: () => ({ emit: (e, p) => events.push({ e, p }) }) });
  app.events = events;
});
test.after(() => app && app.close && app.close());
test.beforeEach(() => { seed(); process.env.FAMILY_ENABLED = 'true'; });
const settle = () => new Promise(r => setTimeout(r, 30));

test('padre con un hijo: entra y solo ve a su hijo, sin UID ni datos administrativos', async () => {
  const tok = await login('uno@x.com');
  assert.ok(tok);
  const r = await fam(tok, 'GET', '/me');
  assert.strictEqual(r.status, 200);
  assert.deepStrictEqual(r.body.children.map(c => c.id), ['s1']);
  const txt = JSON.stringify(r.body);
  for (const bad of ['rfidUid', 'CARDs1', 'passwordHash', 'tokenVersion', 'inviteTokenHash']) assert.ok(!txt.includes(bad), bad);
});

test('padre con varios hijos: ve a los dos y puede consultar cada uno', async () => {
  const tok = await login('dos@x.com');
  const r = await fam(tok, 'GET', '/me');
  assert.deepStrictEqual(r.body.children.map(c => c.id).sort(), ['s1', 's2']);
  for (const sid of ['s1', 's2']) assert.strictEqual((await fam(tok, 'GET', `/students/${sid}/today`)).status, 200);
});

test('padre intentando acceder a otro estudiante: 404 en hoy, calendario, reporte, excusas y respuestas', async () => {
  const tok = await login('uno@x.com');
  for (const p of ['/students/s3/today', '/students/s3/calendar', '/students/s3/report', '/students/s2/today', '/excuses?studentId=s3']) {
    const r = await fam(tok, 'GET', p);
    assert.strictEqual(r.status, 404, p);
  }
  const ex = await fam(tok, 'POST', '/excuses', { studentId: 's3', type: 'MEDICAL', reason: 'Cita', dateFrom: todayKey() });
  assert.strictEqual(ex.status, 404);
  db.excuse.push({ id: 'otra', studentId: 's3', status: 'NEEDS_INFO', deletedAt: null, reason: 'privado de otra familia' });
  const list = await fam(tok, 'GET', '/excuses');
  assert.ok(!JSON.stringify(list.body).includes('privado de otra familia'));
  assert.strictEqual((await fam(tok, 'POST', '/excuses/otra/respond', { message: 'hola' })).status, 404);
});

test('tokens separados: el de padre no abre el panel del personal y el del personal no abre Family', async () => {
  const tok = await login('uno@x.com');
  const r = await call(app.url, 'GET', '/excuses', { headers: { authorization: `Bearer ${tok}` } });
  assert.strictEqual(r.status, 401);
  const r2 = await call(app.url, 'GET', '/family/me', { headers: { authorization: `Bearer ${staffToken(staff('admin'))}` } });
  assert.strictEqual(r2.status, 401);
});

test('solicitud anticipada de excusa: queda PENDIENTE, aparece en tiempo real y NO toca la asistencia', async () => {
  const tok = await login('dos@x.com');
  const t = require('../src/lib/time').schoolDate();
  const tomorrow = iso(new Date(t.getTime() + 86400000));
  const before = prisma.called('attendance.update').length + prisma.called('attendance.updateMany').length + prisma.called('attendance.create').length;
  const r = await fam(tok, 'POST', '/excuses', { studentId: 's1', type: 'MEDICAL', reason: 'Cita medica', dateFrom: tomorrow });
  assert.strictEqual(r.status, 201);
  assert.strictEqual(r.body.status, 'PENDING');
  const e = db.excuse.find(x => x.id === r.body.id);
  assert.strictEqual(e.source, 'FAMILY'); assert.strictEqual(e.requestedByGuardianId, 'gDos');
  assert.strictEqual(prisma.called('attendance.update').length + prisma.called('attendance.updateMany').length + prisma.called('attendance.create').length, before);
  assert.ok(app.events.some(x => x.e === 'excuse:new' && x.p.id === e.id));
  await settle();
  // Aviso de recibido para los DOS encargados de s1.
  const inapp = db.familyNotification.filter(n => n.event === 'EXCUSE_RECEIVED' && n.channel === 'INAPP');
  assert.deepStrictEqual(inapp.map(n => n.guardianId).sort(), ['gDos', 'gUno']);
  // Duplicada: la misma solicitud otra vez -> 409
  assert.strictEqual((await fam(tok, 'POST', '/excuses', { studentId: 's1', type: 'MEDICAL', reason: 'Cita medica', dateFrom: tomorrow })).status, 409);
});

test('Coordinacion pide informacion, el padre responde y Coordinacion aprueba; un docente no puede aprobar', async () => {
  const tok = await login('uno@x.com');
  const r = await fam(tok, 'POST', '/excuses', { studentId: 's1', type: 'FAMILY', reason: 'Viaje', dateFrom: todayKey() });
  const eid = r.body.id;
  const teacher = await call(app.url, 'POST', `/excuses/${eid}/approve`, { user: staff('teacher'), body: {} });
  assert.strictEqual(teacher.status, 403);
  const secre = await call(app.url, 'POST', `/excuses/${eid}/approve`, { user: staff('secre'), body: {} });
  assert.strictEqual(secre.status, 403);
  const ask = await call(app.url, 'POST', `/excuses/${eid}/request-info`, { user: staff('coord'), body: { note: 'Adjunta detalle del viaje' } });
  assert.strictEqual(ask.status, 200);
  assert.strictEqual(db.excuse.find(x => x.id === eid).status, 'NEEDS_INFO');
  await settle();
  assert.ok(db.familyNotification.some(n => n.event === 'EXCUSE_NEEDS_INFO' && n.guardianId === 'gUno' && /detalle del viaje/.test(n.body)));
  const resp = await fam(tok, 'POST', `/excuses/${eid}/respond`, { message: 'Viajamos a Xela por un tramite' });
  assert.strictEqual(resp.status, 200);
  assert.strictEqual(db.excuse.find(x => x.id === eid).status, 'PENDING');
  const list = await fam(tok, 'GET', '/excuses');
  assert.ok(!('approvedBy' in list.body[0]), 'no se expone quien reviso');
  assert.ok(db.excuseAudit.some(a => a.excuseId === eid && a.action === 'INFO_PROVIDED'));
});

test('revocacion: desactivar al encargado corta su sesion; desvincular al hijo le quita el acceso', async () => {
  const tok = await login('dos@x.com');
  assert.strictEqual((await fam(tok, 'GET', '/students/s2/today')).status, 200);
  const un = await call(app.url, 'DELETE', '/guardians/gDos/students/s2', { user: staff('secre') });
  assert.strictEqual(un.status, 200);
  assert.strictEqual((await fam(tok, 'GET', '/students/s2/today')).status, 404);
  const off = await call(app.url, 'POST', '/guardians/gDos/status', { user: staff('admin'), body: { active: false } });
  assert.strictEqual(off.status, 200);
  const r = await fam(tok, 'GET', '/me');
  assert.strictEqual(r.status, 401); assert.strictEqual(r.body.code, 'REVOKED');
  assert.ok(db.auditLog.some(a => a.action === 'DISABLE' && a.entityId === 'gDos'));
});

test('docente no administra encargados; secretaria si; solo Admin/Direccion encienden el modulo', async () => {
  assert.strictEqual((await call(app.url, 'GET', '/guardians', { user: staff('teacher') })).status, 403);
  assert.strictEqual((await call(app.url, 'GET', '/guardians', { user: staff('secre') })).status, 200);
  assert.strictEqual((await call(app.url, 'PUT', '/guardians/module', { user: staff('secre'), body: { enabled: false } })).status, 403);
  const r = await call(app.url, 'PUT', '/guardians/module', { user: staff('admin'), body: { enabled: false } });
  assert.strictEqual(r.status, 200); assert.strictEqual(r.body.active, false);
});

test('activacion del portal: sin FAMILY_ENABLED en el servidor o con el interruptor apagado, nadie entra', async () => {
  const tok = await login('uno@x.com');
  process.env.FAMILY_ENABLED = 'false';
  assert.strictEqual((await fam(tok, 'GET', '/me')).body.code, 'FAMILY_DISABLED');
  const l = await call(app.url, 'POST', '/family/auth/login', { body: { email: 'uno@x.com', password: PASS } });
  assert.strictEqual(l.status, 403); assert.strictEqual(l.body.code, 'FAMILY_DISABLED');
  // Aunque el colegio lo encienda, el servidor manda.
  await call(app.url, 'PUT', '/guardians/module', { user: staff('admin'), body: { enabled: true } });
  assert.strictEqual((await call(app.url, 'GET', '/guardians/module', { user: staff('admin') })).body.active, false);
  process.env.FAMILY_ENABLED = 'true';
  db.school[0].familyEnabled = false;
  assert.strictEqual((await fam(tok, 'GET', '/me')).status, 403);
  db.school[0].familyEnabled = true;
  assert.strictEqual((await fam(tok, 'GET', '/me')).status, 200);
});

test('crear encargado: invitacion de un solo uso, activacion con contrasena y no permite estudiantes de otro colegio', async () => {
  const bad = await call(app.url, 'POST', '/guardians', { user: staff('secre'), body: { firstName: 'Lu', email: 'lu@x.com', studentIds: ['otroColegio'] } });
  assert.strictEqual(bad.status, 400);
  const r = await call(app.url, 'POST', '/guardians', { user: staff('secre'), body: { firstName: 'Lu', lastName: 'Paz', email: 'LU@x.com', phone: '+502 5555 1234', studentIds: ['s3'] } });
  assert.strictEqual(r.status, 201);
  assert.strictEqual(r.body.guardian.state, 'INVITED');
  const g = db.guardian.find(x => x.email === 'lu@x.com');
  assert.ok(g.inviteTokenHash && g.inviteTokenHash !== r.body.invite.token, 'solo se guarda el hash');
  assert.strictEqual((await call(app.url, 'POST', '/family/auth/activate', { body: { token: r.body.invite.token, password: 'corta' } })).status, 400);
  const act = await call(app.url, 'POST', '/family/auth/activate', { body: { token: r.body.invite.token, password: 'NuevaClave9' } });
  assert.strictEqual(act.status, 200); assert.ok(act.body.token);
  assert.strictEqual((await call(app.url, 'POST', '/family/auth/activate', { body: { token: r.body.invite.token, password: 'NuevaClave9' } })).status, 400, 'no se reutiliza');
  const me = await fam(act.body.token, 'GET', '/me');
  assert.deepStrictEqual(me.body.children.map(c => c.id), ['s3']);
});

// ---------------- Avisos ----------------
function scan(body) {
  delete require.cache[require.resolve('../src/controllers/attendanceController')];
  const { registerAttendance } = require('../src/controllers/attendanceController');
  const res = { statusCode: 200, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } };
  return registerAttendance({ body, app: { get: () => null } }, res).then(() => res);
}
test.describe('aviso de ingreso por RFID', () => {
  test.beforeEach(() => {
    // Asegura que "hoy" sea dia de clases aunque la prueba corra en fin de semana.
    const t = require('../src/lib/time').schoolDate();
    db.calendarException.push({ id: 'mk', schoolId: 'A', name: 'Recuperacion', type: 'MAKEUP', dateFrom: t, dateTo: t, countsAttendance: true, separateAttendance: false, scope: 'SCHOOL', deletedAt: null, createdAt: new Date() });
    db.reader.push({ id: 'r1', schoolId: 'A', isActive: true });
    responders['student.findFirst'] = (a) => db.student.find(s => (a.where.rfidUid && a.where.rfidUid.in ? a.where.rfidUid.in.includes(s.rfidUid) : match(s, a.where))) || null;
    responders['attendance.findUnique'] = (a) => db.attendance.find(x => x.studentId === a.where.studentId_date.studentId && iso(x.date) === iso(a.where.studentId_date.date)) || null;
    responders['attendance.create'] = (a) => { const r = { id: id('a'), ...a.data, student: db.student.find(s => s.id === a.data.studentId), reader: null }; db.attendance.push(r); return r; };
  });

  test('escaneo RFID: avisa a los dos encargados, sin hora; escanear otra vez no repite el mensaje', async () => {
    const s1 = db.student.find(s => s.id === 's1');
    const r = await scan({ rfidUid: s1.rfidUid, readerId: 'r1', eventId: 'ev1' });
    assert.ok(['attendance_registered', 'late_arrival'].includes(r.body.result), JSON.stringify(r.body));
    await settle();
    const n = db.familyNotification.filter(x => x.event === 'CHECK_IN');
    assert.deepStrictEqual([...new Set(n.map(x => x.guardianId))].sort(), ['gDos', 'gUno']);
    assert.ok(n.every(x => !/\d{1,2}:\d{2}/.test(x.body)), 'sin hora exacta');
    assert.ok(n.some(x => x.channel === 'EMAIL' && x.status === 'PENDING'));
    const before = db.familyNotification.length;
    await scan({ rfidUid: s1.rfidUid, readerId: 'r1', eventId: 'ev2' });
    await scan({ rfidUid: s1.rfidUid, readerId: 'r1', eventId: 'ev3' });
    await settle();
    assert.strictEqual(db.familyNotification.length, before, 'sin duplicados');
  });

  test('sincronizacion offline tardia: solo aviso dentro de la app y sin decir que acaba de entrar', async () => {
    const s3 = db.student.find(s => s.id === 's3');
    // Evento guardado sin conexion hace 20 min, con hora NTP confiable, que llega ahora.
    // Sin pasar a "ayer": entre las 00:00 y las 00:20 de Guatemala la prueba fallaba (ese aviso no se manda).
    const startOfDay = require('../src/lib/time').schoolDate().getTime() + 6 * 3600 * 1000; // medianoche de Guatemala (UTC-6)
    const eventTime = Math.max(Math.floor(Date.now() / 1000) - 1200, Math.floor(startOfDay / 1000) + 1);
    const r = await scan({ rfidUid: s3.rfidUid, readerId: 'r1', eventId: 'ev9', offline: true, timeQuality: 'NTP', eventTime });
    assert.ok(['attendance_registered', 'late_arrival'].includes(r.body.result), JSON.stringify(r.body));
    await settle();
    const n = db.familyNotification.filter(x => x.event === 'CHECK_IN');
    assert.ok(n.length >= 1);
    assert.ok(n.every(x => x.channel === 'INAPP'), 'no WhatsApp/correo/push');
    assert.match(n[0].body, /más tarde/);
  });
});

test('enqueue: dos encargados x canales activos; WhatsApp solo con consentimiento y telefono; duplicado ignorado', async () => {
  const notify = require('../src/lib/notify');
  const n1 = await notify.enqueue({ schoolId: 'A', studentId: 's3', event: 'CHECK_IN', key: '2026-12-10', body: 'x' });
  assert.strictEqual(n1, 4); // gTres: INAPP, PUSH, EMAIL, WHATSAPP
  assert.strictEqual(await notify.enqueue({ schoolId: 'A', studentId: 's3', event: 'CHECK_IN', key: '2026-12-10', body: 'x' }), 0);
  const n2 = await notify.enqueue({ schoolId: 'A', studentId: 's1', event: 'CHECK_IN', key: '2026-12-10', body: 'x' });
  assert.strictEqual(n2, 6); // gUno y gDos sin WhatsApp (sin consentimiento)
  db.school[0].familyEnabled = false;
  assert.strictEqual(await notify.enqueue({ schoolId: 'A', studentId: 's1', event: 'CHECK_IN', key: '2026-12-11', body: 'x' }), 0, 'modulo apagado: nada');
});

test('despachador: sin proveedor autorizado no envia nada (DISABLED); con proveedor reintenta y marca FAILED', async () => {
  const notify = require('../src/lib/notify');
  await notify.enqueue({ schoolId: 'A', studentId: 's3', event: 'CHECK_IN', key: 'k1', body: 'x' });
  delete process.env.FAMILY_NOTIFICATIONS_LIVE;
  const s = await notify.dispatch();
  assert.strictEqual(s.sent, 0);
  assert.ok(db.familyNotification.filter(n => n.channel !== 'INAPP').every(n => n.status === 'DISABLED'));
  // Proveedor simulado (no hay llamadas reales).
  const orig = { ...notify.ADAPTERS.EMAIL };
  let calls = 0;
  notify.ADAPTERS.EMAIL.configured = () => true;
  notify.ADAPTERS.EMAIL.send = async () => { calls++; throw new Error('timeout'); };
  await notify.enqueue({ schoolId: 'A', studentId: 's3', event: 'CHECK_IN', key: 'k2', body: 'x' });
  for (let i = 0; i < 3; i++) await notify.dispatch();
  const mail = db.familyNotification.find(n => n.dedupeKey.includes(':k2:') && n.channel === 'EMAIL');
  assert.strictEqual(mail.status, 'FAILED'); assert.strictEqual(mail.attempts, 3); assert.strictEqual(calls, 3);
  Object.assign(notify.ADAPTERS.EMAIL, orig);
});

test('dias no escolares y calendario incompleto: no se marcan ausencias', async () => {
  const tok = await login('uno@x.com');
  // Mes de noviembre 2026: feriado el 2, registros del colegio solo el 3 (s1) y el 4 (s2).
  db.calendarException.push({ id: 'h', schoolId: 'A', name: 'Dia de Todos los Santos', type: 'HOLIDAY', dateFrom: day('2026-11-02'), dateTo: day('2026-11-02'), countsAttendance: false, separateAttendance: false, scope: 'SCHOOL', deletedAt: null, createdAt: new Date() });
  db.attendance.push({ id: 'a1', studentId: 's1', date: day('2026-11-03'), status: 'LATE', checkInTime: new Date('2026-11-03T14:05:00Z') });
  db.attendance.push({ id: 'a2', studentId: 's2', date: day('2026-11-04'), status: 'PRESENT', checkInTime: new Date() });
  db.excuse.push({ id: 'ap', studentId: 's1', status: 'APPROVED', deletedAt: null, dateFrom: day('2026-11-05'), dateTo: day('2026-11-05') });
  const r = await fam(tok, 'GET', '/students/s1/calendar?month=2026-11');
  assert.strictEqual(r.status, 200);
  const st = Object.fromEntries(r.body.days.map(d => [d.date, d.status]));
  assert.strictEqual(st['2026-11-01'], 'NON_SCHOOL');          // domingo
  assert.strictEqual(st['2026-11-02'], 'NON_SCHOOL');          // feriado
  assert.strictEqual(r.body.days.find(d => d.date === '2026-11-02').label, 'Dia de Todos los Santos');
  assert.strictEqual(st['2026-11-03'], 'LATE');
  assert.strictEqual(st['2026-11-04'], 'ABSENT');              // hubo clases (otro estudiante registro) y no vino
  assert.strictEqual(st['2026-11-05'], 'EXCUSED');             // excusa aprobada
  assert.strictEqual(st['2026-11-06'], 'NO_DATA');             // nadie registro ese dia: no se inventa una ausencia
  assert.deepStrictEqual({ p: r.body.summary.present, l: r.body.summary.late, a: r.body.summary.absent, e: r.body.summary.excused }, { p: 0, l: 1, a: 1, e: 1 });
  assert.ok(!JSON.stringify(r.body).includes('checkInTime') && !JSON.stringify(r.body).includes('14:05'));
});

test('reporte individual en Excel: datos del hijo, porcentaje y sin horas ni UID', async () => {
  const tok = await login('uno@x.com');
  db.attendance.push({ id: 'a1', studentId: 's1', date: day('2026-11-03'), status: 'PRESENT', checkInTime: new Date('2026-11-03T13:31:00Z') });
  const res = await fetch(`${app.url}/family/students/s1/report?from=2026-11-01&to=2026-11-30`, { headers: { authorization: `Bearer ${tok}` } });
  assert.strictEqual(res.status, 200);
  assert.match(res.headers.get('content-disposition'), /ATTENDVO_Family_Lopez_Ana_2026-11-01_2026-11-30\.xlsx/);
  const wb = new ExcelJS.Workbook(); await wb.xlsx.load(Buffer.from(await res.arrayBuffer()));
  const all = wb.worksheets.map(ws => { const out = []; ws.eachRow(r => out.push(r.values.join('|'))); return out.join('\n'); }).join('\n');
  assert.match(all, /Ana Lopez/); assert.match(all, /11mo HS/); assert.match(all, /Porcentaje de asistencia\|100%/);
  assert.ok(!/13:31|07:31|CARD/.test(all), 'sin horas ni tarjeta');
});

test('preferencias: WhatsApp exige telefono registrado y consentimiento explicito', async () => {
  const tok = await login('uno@x.com');
  assert.strictEqual((await fam(tok, 'PUT', '/preferences', { whatsapp: true })).status, 400);
  db.guardian.find(g => g.id === 'gUno').phone = '+50255551111';
  const noConsent = await fam(tok, 'PUT', '/preferences', { whatsapp: true });
  assert.strictEqual(noConsent.body.code, 'CONSENT_REQUIRED');
  const ok = await fam(tok, 'PUT', '/preferences', { whatsapp: true, whatsappConsent: true, email: false });
  assert.strictEqual(ok.status, 200);
  assert.deepStrictEqual({ w: ok.body.preferences.whatsapp, c: ok.body.preferences.whatsappConsent, e: ok.body.preferences.email }, { w: true, c: true, e: false });
});

test('login: error generico, limite de intentos y cuenta sin activar no entra', async () => {
  const bad = await call(app.url, 'POST', '/family/auth/login', { body: { email: 'noexiste@x.com', password: 'x' } });
  assert.strictEqual(bad.status, 401);
  db.guardian.push({ id: 'gNew', schoolId: 'A', email: 'nuevo@x.com', passwordHash: null, isActive: true, tokenVersion: 0, firstName: 'N' });
  assert.strictEqual((await call(app.url, 'POST', '/family/auth/login', { body: { email: 'nuevo@x.com', password: 'cualquiera1' } })).status, 401);
  let last;
  for (let i = 0; i < 9; i++) last = await call(app.url, 'POST', '/family/auth/login', { body: { email: 'tres@x.com', password: 'mala' } });
  assert.strictEqual(last.status, 429);
});

test('registro masivo y manual no generan avisos de ingreso (solo la lectura RFID los genera)', () => {
  const fs = require('fs');
  const path = require('path');
  const dir = path.join(__dirname, '../src/controllers');
  const users = fs.readdirSync(dir).filter(f => /notify|familyCheckIn/.test(fs.readFileSync(path.join(dir, f), 'utf8')));
  assert.deepStrictEqual(users.sort(), ['attendanceController.js', 'excusesController.js', 'familyController.js', 'guardiansController.js']);
  const src = fs.readFileSync(path.join(dir, 'attendanceController.js'), 'utf8');
  const callers = src.split('\n').filter(l => /familyCheckIn\(/.test(l) && !/^function/.test(l.trim()));
  assert.strictEqual(callers.length, 1, 'un solo lugar: registerAttendance');
  const reg = src.slice(src.indexOf('const registerAttendance'), src.indexOf('const getToday'));
  assert.ok(reg.includes('familyCheckIn('));
});

test('panel de envios: cuenta por canal/estado y proyecta 800 estudiantes x 20 dias', async () => {
  const notify = require('../src/lib/notify');
  await notify.enqueue({ schoolId: 'A', studentId: 's1', event: 'CHECK_IN', key: 'p1', body: 'x' });
  process.env.COST_WHATSAPP_USD = '0.01';
  const r = await call(app.url, 'GET', '/guardians/notifications/stats', { user: staff('admin') });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.body.byChannel.INAPP.SENT, 2);
  assert.strictEqual(r.body.byChannel.EMAIL.PENDING, 2);
  assert.strictEqual(r.body.projection.checkInsPerChannel, 3 * 20);
  assert.strictEqual(r.body.projection.monthlyUsd.WHATSAPP, 0.6);
  assert.strictEqual(r.body.live, false);
  delete process.env.COST_WHATSAPP_USD;
  assert.strictEqual((await call(app.url, 'GET', '/guardians/notifications/stats', { user: staff('secre') })).status, 403);
});
