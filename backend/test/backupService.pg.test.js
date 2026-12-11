// Respaldos de punta a punta: servicio (diario, manual, descarga, retencion), horario, endpoints de
// Configuracion e instalacion inicial / restauracion. Usa Postgres real (TEST_PG_ADMIN_URL) y un S3 falso local.
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const { Client } = require('pg');
const { recordingPrisma, stubPrisma, startApp, call } = require('./helpers');

const ADMIN = process.env.TEST_PG_ADMIN_URL;
const skip = !ADMIN && 'sin TEST_PG_ADMIN_URL';
const DB = 'attendvo_test_svc', EMPTY = 'attendvo_test_empty';
const urlFor = (db) => { const u = new URL(ADMIN); u.pathname = '/' + db; return u.toString(); };
const DDL = fs.readFileSync(path.join(__dirname, '../prisma/sql/estructura-produccion-2026-12-11.sql'), 'utf8')
  + fs.readFileSync(path.join(__dirname, '../prisma/sql/2026-12-respaldos.sql'), 'utf8');

// ── S3 falso: guarda objetos en memoria (PUT, GET lista v2, DELETE) ──────
const objects = new Map();
let s3, s3url;
function fakeS3() {
  return http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    const [, bucket, ...rest] = u.pathname.split('/');
    const key = decodeURIComponent(rest.join('/'));
    if (req.method === 'PUT') {
      const chunks = []; req.on('data', c => chunks.push(c));
      req.on('end', () => { objects.set(key, Buffer.concat(chunks)); res.writeHead(200, { ETag: '"x"' }); res.end(); });
      return;
    }
    if (req.method === 'DELETE') { objects.delete(key); res.writeHead(204); return res.end(); }
    if (req.method === 'GET' && u.searchParams.get('list-type') === '2') {
      const prefix = u.searchParams.get('prefix') || '';
      const items = [...objects.keys()].filter(k => k.startsWith(prefix)).sort();
      const xml = `<?xml version="1.0" encoding="UTF-8"?><ListBucketResult><Name>${bucket}</Name><Prefix>${prefix}</Prefix><KeyCount>${items.length}</KeyCount><MaxKeys>1000</MaxKeys><IsTruncated>false</IsTruncated>`
        + items.map(k => `<Contents><Key>${k}</Key><LastModified>2027-01-01T00:00:00.000Z</LastModified><ETag>"x"</ETag><Size>${objects.get(k).length}</Size><StorageClass>STANDARD</StorageClass></Contents>`).join('')
        + '</ListBucketResult>';
      res.writeHead(200, { 'Content-Type': 'application/xml' }); return res.end(xml);
    }
    res.writeHead(400); res.end();
  });
}

// ── Prisma de prueba para BackupRun (en memoria) ─────────────────────
function runStore() {
  const runs = [];
  return {
    runs,
    responders: {
      'backupRun.create': (a) => { const r = { id: crypto.randomUUID(), startedAt: new Date(), finishedAt: null, sizeBytes: null, objectKey: null, details: null, error: null, ...a.data }; runs.push(r); return r; },
      'backupRun.update': (a) => { const r = runs.find(x => x.id === a.where.id); Object.assign(r, a.data); return { ...r }; },
      'backupRun.findMany': (a) => runs.filter(r => (!a?.where?.kind || r.kind === a.where.kind) && (!a?.where?.startedAt || r.startedAt >= a.where.startedAt.gte))
        .sort((x, y) => y.startedAt - x.startedAt).slice(0, a?.take ?? 1e9),
      'backupRun.findFirst': (a) => runs.filter(r => r.kind === a.where.kind && r.status === a.where.status).sort((x, y) => y.startedAt - x.startedAt)[0] || null,
    },
  };
}
function loadSvc(extra = {}) {
  const store = runStore();
  const prisma = recordingPrisma({ ...store.responders, ...extra });
  stubPrisma(prisma);
  for (const m of ['../src/lib/backupService', '../src/controllers/backupsController', '../src/routes/backups', '../src/controllers/setupController', '../src/routes/setup'])
    delete require.cache[require.resolve(m)];
  const svc = require('../src/lib/backupService');
  svc.resetStorageClient();
  return { svc, store, prisma };
}

let db;
const KEY = crypto.randomBytes(32).toString('base64');
before(async () => {
  if (skip) return;
  s3 = fakeS3(); await new Promise(r => s3.listen(0, r)); s3url = `http://127.0.0.1:${s3.address().port}`;
  const a = new Client({ connectionString: ADMIN }); await a.connect();
  for (const n of [DB, EMPTY]) { await a.query(`DROP DATABASE IF EXISTS ${n}`); await a.query(`CREATE DATABASE ${n}`); }
  await a.end();
  db = new Client({ connectionString: urlFor(DB) }); await db.connect(); await db.query(DDL);
  await db.query(`INSERT INTO "School"(id,name,code,"updatedAt") VALUES ('s1','Beehive','beehive',now())`);
  await db.query(`INSERT INTO "User"(id,email,"passwordHash","firstName",role,"schoolId","updatedAt") VALUES ('u1','a@x','h','Ana','ADMIN','s1',now())`);
  await db.query(`INSERT INTO "Grade"(id,name,section,year,"schoolId") VALUES ('g1','7mo','A',2027,'s1')`);
  await db.query(`INSERT INTO "Student"(id,"studentCode","firstName","lastName","gradeId","schoolId","updatedAt") VALUES ('st1','BES1','Ana','Pérez','g1','s1',now())`);
  const e = new Client({ connectionString: urlFor(EMPTY) }); await e.connect(); await e.query(DDL); await e.end();
  Object.assign(process.env, {
    DATABASE_URL: urlFor(DB), BACKUP_KEY: KEY, BACKUP_S3_ENDPOINT: s3url, BACKUP_S3_BUCKET: 'respaldos',
    BACKUP_S3_ACCESS_KEY_ID: 'id', BACKUP_S3_SECRET_ACCESS_KEY: 'secret', BACKUP_PREFIX: 'attendvo', SCHOOL_TIMEZONE: 'America/Guatemala',
  });
});
after(async () => {
  if (skip) return;
  await db?.end(); s3?.close();
  const a = new Client({ connectionString: ADMIN }); await a.connect();
  for (const n of [DB, EMPTY]) await a.query(`DROP DATABASE IF EXISTS ${n}`);
  await a.end();
});

test('respaldo automatico: sube el diario y el mensual, cifrados, y respeta la retencion de 30 dias', { skip }, async () => {
  objects.clear();
  for (let i = 1; i <= 35; i++) objects.set(`attendvo/diarios/2026-01-${String(i).padStart(2, '0')}.atbk`, Buffer.from('viejo'));
  const { svc, store } = loadSvc();
  const { run } = await svc.runBackup({ kind: 'AUTO' });
  assert.strictEqual(run.status, 'OK');
  const today = svc.localDay();
  assert.ok(objects.has(`attendvo/diarios/${today}.atbk`));
  assert.ok(objects.has(`attendvo/mensuales/${today.slice(0, 7)}.atbk`));
  const daily = [...objects.keys()].filter(k => k.startsWith('attendvo/diarios/'));
  assert.strictEqual(daily.length, 30, 'quedan solo los 30 mas recientes');
  assert.ok(!objects.has('attendvo/diarios/2026-01-01.atbk'), 'se borra el mas viejo');
  // El archivo subido abre con la clave y trae los datos.
  const { readBackup, parseKey } = require('../src/lib/backup');
  const { data } = readBackup(objects.get(`attendvo/diarios/${today}.atbk`), parseKey(KEY));
  assert.strictEqual(data.get('Student')[0].lastName, 'Pérez');
  assert.ok(!objects.get(`attendvo/diarios/${today}.atbk`).includes(Buffer.from('Pérez')));
  assert.strictEqual(store.runs[0].details.tables.find(t => t.name === 'Student').count, 1);

  // Otro automatico el mismo mes no duplica el mensual.
  const before = [...objects.keys()].filter(k => k.includes('/mensuales/')).length;
  await svc.runBackup({ kind: 'AUTO' });
  assert.strictEqual([...objects.keys()].filter(k => k.includes('/mensuales/')).length, before);
});

test('horario: antes de las 2:00 no hace nada; despues respalda una sola vez al dia y reintenta hasta 3', { skip }, async () => {
  objects.clear();
  const { svc, store } = loadSvc();
  const at = (h) => new Date(Date.UTC(2027, 0, 11, h + 6, 15)); // hora de Guatemala = UTC-6
  assert.strictEqual(await svc.tick(at(1)), 'early');
  assert.strictEqual(await svc.tick(at(2)), 'ran');
  // El respaldo quedo registrado "hoy a las 2:15" (hora de Guatemala).
  store.runs.forEach(r => { r.startedAt = at(2); });
  assert.strictEqual(await svc.tick(at(3)), 'done');
  // Tres fallos hoy: deja de intentar; uno o dos fallos: vuelve a intentar.
  store.runs.length = 0;
  for (let i = 0; i < 3; i++) store.runs.push({ id: 'f' + i, kind: 'AUTO', status: 'FAILED', startedAt: at(2) });
  assert.strictEqual(await svc.tick(at(4)), 'gave-up');
  store.runs.length = 1;
  assert.strictEqual(await svc.tick(at(4)), 'ran');
});

test('manual y descarga: el manual va a R2, la descarga no sube nada y abre con la clave', { skip }, async () => {
  objects.clear();
  const { svc } = loadSvc();
  const m = await svc.runBackup({ kind: 'MANUAL', user: { firstName: 'Diego', email: 'd@x' } });
  assert.ok(m.run.objectKey.startsWith('attendvo/manuales/'));
  assert.ok(objects.has(m.run.objectKey));
  const n = objects.size;
  const d = await svc.runBackup({ kind: 'DOWNLOAD' });
  assert.strictEqual(objects.size, n);
  assert.strictEqual(d.run.objectKey, null);
  const { readBackup, parseKey } = require('../src/lib/backup');
  assert.strictEqual(readBackup(d.file, parseKey(KEY)).data.get('School')[0].code, 'beehive');
});

test('endpoints de Configuracion: solo ADMIN, estado sin secretos, descargar y respaldar ahora', { skip }, async () => {
  objects.clear();
  loadSvc();
  const app = await startApp({ '/api/v1/backups': require('../src/routes/backups') });
  try {
    const admin = { id: 'u1', schoolId: 's1', role: 'ADMIN', firstName: 'Ana', email: 'a@x' };
    const teacher = { ...admin, id: 'u2', role: 'TEACHER' };
    let r = await call(app.url, 'GET', '/api/v1/backups', { user: teacher });
    assert.strictEqual(r.status, 403);
    r = await call(app.url, 'GET', '/api/v1/backups', { user: admin });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.body.key, true); assert.strictEqual(r.body.storage, true);
    assert.ok(!JSON.stringify(r.body).includes(KEY), 'nunca devuelve la clave');
    assert.ok(!JSON.stringify(r.body).includes('secret'), 'nunca devuelve credenciales');
    r = await call(app.url, 'POST', '/api/v1/backups/run', { user: admin });
    assert.strictEqual(r.status, 200); assert.strictEqual(r.body.run.status, 'OK');
    const res = await fetch(app.url + '/api/v1/backups/download', { headers: { authorization: `Bearer ${require('./helpers').token(admin)}` } });
    assert.strictEqual(res.status, 200);
    assert.match(res.headers.get('content-disposition'), /ATTENDVO_respaldo_\d{4}-\d{2}-\d{2}\.atbk/);
    const buf = Buffer.from(await res.arrayBuffer());
    assert.ok(buf.subarray(0, 9).equals(Buffer.from('ATTENDVO1')));
  } finally { await app.close(); }
});

test('sin almacenamiento configurado: "Respaldar ahora" avisa con 409 y la descarga igual funciona', { skip }, async () => {
  const saved = process.env.BACKUP_S3_BUCKET; delete process.env.BACKUP_S3_BUCKET;
  try {
    loadSvc();
    const app = await startApp({ '/api/v1/backups': require('../src/routes/backups') });
    try {
      const admin = { id: 'u1', schoolId: 's1', role: 'ADMIN', firstName: 'Ana', email: 'a@x' };
      let r = await call(app.url, 'POST', '/api/v1/backups/run', { user: admin });
      assert.strictEqual(r.status, 409); assert.strictEqual(r.body.code, 'NO_STORAGE');
      r = await call(app.url, 'GET', '/api/v1/backups', { user: admin });
      assert.strictEqual(r.body.storage, false); assert.strictEqual(r.body.schedule.enabled, false);
    } finally { await app.close(); }
  } finally { process.env.BACKUP_S3_BUCKET = saved; }
});

test('instalacion inicial: codigo obligatorio, base vacia, crea colegio y administrador', { skip }, async () => {
  let schools = 0, users = 0; const created = {};
  const extra = {
    'school.count': () => schools, 'user.count': () => users,
    'school.create': (a) => { schools++; created.school = a.data; return { id: 's9', ...a.data }; },
    'user.create': (a) => { users++; created.user = a.data; return { id: 'u9', ...a.data }; },
  };
  process.env.SETUP_TOKEN = 'codigo-de-instalacion-123';
  loadSvc(extra);
  const app = await startApp({ '/api/v1/setup': require('../src/routes/setup') });
  try {
    const body = { schoolName: 'Beehive International School', schoolCode: 'Beehive', firstName: 'Diego', email: 'DFGXELA@gmail.com', password: 'una-clave-larga' };
    let r = await call(app.url, 'GET', '/api/v1/setup/status');
    assert.deepStrictEqual([r.body.needsSetup, r.body.enabled], [true, true]);
    r = await call(app.url, 'POST', '/api/v1/setup/install', { body: { ...body, token: 'otro' } });
    // 403 y no 401: la web cierra la sesion ante un 401, y aqui solo es un codigo equivocado.
    assert.strictEqual(r.status, 403); assert.strictEqual(r.body.code, 'BAD_TOKEN');
    r = await call(app.url, 'POST', '/api/v1/setup/install', { body: { ...body, token: process.env.SETUP_TOKEN, password: 'corta' } });
    assert.strictEqual(r.status, 400);
    r = await call(app.url, 'POST', '/api/v1/setup/install', { body: { ...body, token: process.env.SETUP_TOKEN } });
    assert.strictEqual(r.status, 201);
    assert.strictEqual(created.school.code, 'beehive');
    assert.strictEqual(created.user.role, 'ADMIN');
    assert.strictEqual(created.user.email, 'dfgxela@gmail.com');
    assert.ok(require('bcryptjs').compareSync('una-clave-larga', created.user.passwordHash));
    // Ya instalado: no se puede repetir.
    r = await call(app.url, 'POST', '/api/v1/setup/install', { body: { ...body, token: process.env.SETUP_TOKEN } });
    assert.strictEqual(r.status, 409);
    r = await call(app.url, 'GET', '/api/v1/setup/status');
    assert.strictEqual(r.body.needsSetup, false);
  } finally { await app.close(); }
  delete process.env.SETUP_TOKEN;
  loadSvc(extra);
  const app2 = await startApp({ '/api/v1/setup': require('../src/routes/setup') });
  try {
    const r = await call(app2.url, 'POST', '/api/v1/setup/install', { body: { token: 'x' } });
    assert.strictEqual(r.status, 403); assert.strictEqual(r.body.code, 'SETUP_DISABLED');
  } finally { await app2.close(); }
});

test('restaurar desde la pantalla de instalacion: archivo + codigo, solo sobre base vacia', { skip }, async () => {
  const B = require('../src/lib/backup');
  const { file } = await B.createBackup({ key: B.parseKey(KEY), client: db });
  process.env.SETUP_TOKEN = 'codigo-de-instalacion-123';
  const savedUrl = process.env.DATABASE_URL; process.env.DATABASE_URL = urlFor(EMPTY);
  loadSvc({ 'school.count': 0, 'user.count': 0 });
  const app = await startApp({ '/api/v1/setup': require('../src/routes/setup') });
  try {
    const post = (headers, body = file) => fetch(app.url + '/api/v1/setup/restore', { method: 'POST', headers: { 'content-type': 'application/octet-stream', ...headers }, body });
    let r = await post({ 'x-setup-token': 'mal' });
    assert.strictEqual(r.status, 403);
    r = await post({ 'x-setup-token': process.env.SETUP_TOKEN, 'x-backup-key': crypto.randomBytes(32).toString('base64') });
    assert.strictEqual(r.status, 400); assert.strictEqual((await r.json()).code, 'BAD_KEY_OR_CORRUPT');
    r = await post({ 'x-setup-token': process.env.SETUP_TOKEN });
    assert.strictEqual(r.status, 200);
    const out = await r.json();
    assert.strictEqual(out.restored.Student, 1);
    const e = new Client({ connectionString: urlFor(EMPTY) }); await e.connect();
    assert.strictEqual((await e.query(`SELECT "lastName" FROM "Student"`)).rows[0].lastName, 'Pérez');
    await e.end();
  } finally { await app.close(); process.env.DATABASE_URL = savedUrl; delete process.env.SETUP_TOKEN; }
});
