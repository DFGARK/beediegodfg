// Prueba real de respaldo y restauracion contra Postgres.
// Se ejecuta solo si existe TEST_PG_ADMIN_URL (por ejemplo postgresql://postgres@%2Ftmp:5433/postgres).
// Crea dos bases con la estructura de produccion, llena una con datos de todo tipo,
// hace el respaldo cifrado, lo restaura en la otra y compara fila por fila.
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Client } = require('pg');
const B = require('../src/lib/backup');

const ADMIN = process.env.TEST_PG_ADMIN_URL;
const skip = !ADMIN && 'sin TEST_PG_ADMIN_URL';
const SRC = 'attendvo_test_src', DST = 'attendvo_test_dst';
const urlFor = (db) => { const u = new URL(ADMIN); u.pathname = '/' + db; return u.toString(); };
const DDL = fs.readFileSync(path.join(__dirname, '../prisma/sql/estructura-produccion-2026-12-11.sql'), 'utf8')
  + fs.readFileSync(path.join(__dirname, '../prisma/sql/2026-12-respaldos.sql'), 'utf8');
const KEY = B.parseKey(crypto.randomBytes(32).toString('base64'));

async function freshDb(name) {
  const a = new Client({ connectionString: ADMIN }); await a.connect();
  await a.query(`DROP DATABASE IF EXISTS ${name}`); await a.query(`CREATE DATABASE ${name}`); await a.end();
  const c = new Client({ connectionString: urlFor(name) }); await c.connect();
  await c.query(DDL);
  return c;
}

async function seed(c) {
  const logo = 'data:image/png;base64,' + crypto.randomBytes(30000).toString('base64');
  await c.query(`INSERT INTO "School"(id,name,code,"logoUrl","updatedAt","familyEnabled") VALUES ('s1','Beehive International School','BEEHIVE',$1,now(),false)`, [logo]);
  await c.query(`INSERT INTO "User"(id,email,"passwordHash","firstName",role,"schoolId","updatedAt") VALUES ('u1','dfgxela@gmail.com','$2a$10$abc','Diego','ADMIN','s1',now())`);
  await c.query(`INSERT INTO "Grade"(id,name,section,year,"schoolId") VALUES ('g1','10mo','A Computación',2027,'s1'),('g2','4to Primaria','B',2027,'s1')`);
  await c.query(`INSERT INTO "Reader"(id,name,"schoolId","updatedAt","apiKeyHash",mode) VALUES ('r1','Entrada principal','s1',now(),'hash','NORMAL')`);
  for (let i = 0; i < 2500; i++) {
    await c.query(`INSERT INTO "Student"(id,"studentCode","firstName","lastName","rfidUid","gradeId","schoolId","updatedAt","colplexId","birthDate")
      VALUES ($1,$2,$3,$4,$5,$6,'s1',now(),$2,$7)`,
      [`st${i}`, `BES${i}`, i % 2 ? 'Wei-Ning' : 'José Sebastián', i % 3 ? "De León O'Brien" : 'Barrios del Valle', i % 5 ? `UID${i}` : null, i % 2 ? 'g1' : 'g2', i % 7 ? '2010-03-04 00:00:00' : null]);
  }
  await c.query(`INSERT INTO "Attendance"(id,date,"checkInTime",status,"isManual","studentId","readerId","updatedAt",source)
    SELECT 'a'||g, DATE '2027-01-11' + (g % 30), TIMESTAMP '2027-01-11 07:31:12.345' + (g||' minutes')::interval,
           (ARRAY['PRESENT','LATE','ABSENT','EXCUSED'])[1 + g % 4]::"AttendanceStatus", g % 2 = 0, 'st'||(g % 2500), CASE WHEN g % 3 = 0 THEN NULL ELSE 'r1' END, now(), 'RFID'
      FROM generate_series(1, 5000) g ON CONFLICT DO NOTHING`);
  await c.query(`INSERT INTO "Excuse"(id,reason,description,type,"studentId","attendanceId","updatedAt",status,"dateFrom","dateTo",source)
    VALUES ('e1','Cita médica — "urgente"',$1,'MEDICAL','st1','a1',now(),'NEEDS_INFO','2027-01-12','2027-01-13','FAMILY')`,
    ['Primera línea\nSegunda línea\r\n\ttabulada \\ barra']);
  await c.query(`INSERT INTO "AuditLog"(id,"schoolId",entity,"entityId",action,details) VALUES ('l1','s1','Student','st1','UPDATE',$1)`,
    [JSON.stringify({ antes: { grado: '10mo' }, despues: { grado: '11mo' }, lista: [1, 2.5, null, true], texto: 'ñandú ✓' })]);
  await c.query(`INSERT INTO "Guardian"(id,"schoolId",email,"firstName") VALUES ('gu1','s1','madre@example.com','Ana')`);
  await c.query(`INSERT INTO "GuardianStudent"(id,"schoolId","guardianId","studentId") VALUES ('gs1','s1','gu1','st1')`);
  await c.query(`INSERT INTO "FamilyNotification"(id,"schoolId","guardianId",event,channel,"dedupeKey",title,body,"costUsd") VALUES ('fn1','s1','gu1','ARRIVAL','PUSH','k1','t','b',0.0042)`);
  await c.query(`INSERT INTO "BackupRun"(id,kind,status) VALUES ('br1','AUTO','OK')`);
}

async function snapshot(c) {
  const order = await B.tablesInOrder(c);
  const out = {};
  for (const t of order) out[t] = (await c.query(`SELECT coalesce(json_agg(x ORDER BY x.id), '[]') AS j FROM "${t}" x`)).rows[0].j;
  return out;
}

let src, dst;
before(async () => { if (skip) return; src = await freshDb(SRC); dst = await freshDb(DST); await seed(src); });
after(async () => {
  if (skip) return;
  await src?.end(); await dst?.end();
  const a = new Client({ connectionString: ADMIN }); await a.connect();
  await a.query(`DROP DATABASE IF EXISTS ${SRC}`); await a.query(`DROP DATABASE IF EXISTS ${DST}`); await a.end();
});

test('respaldo cifrado y restauracion exacta en una base vacia', { skip }, async () => {
  const { file, meta } = await B.createBackup({ key: KEY, client: src });
  assert.ok(file.subarray(0, 9).equals(B.MAGIC));
  assert.ok(!file.includes(Buffer.from('Barrios del Valle')), 'el archivo no debe tener texto legible');
  assert.strictEqual(meta.tables.find(t => t.name === 'Student').count, 2500);
  assert.ok(!meta.tables.some(t => t.name === 'BackupRun'), 'el historial de respaldos no se respalda');

  const r = await B.restoreBackup(file, { key: KEY, client: dst });
  assert.strictEqual(r.restored.Student, 2500);
  const a = await snapshot(src), b = await snapshot(dst);
  delete a.BackupRun; delete b.BackupRun;
  assert.deepStrictEqual(b, a, 'las dos bases deben quedar identicas');
});

test('no restaura sobre una base con datos y no deja nada a medias', { skip }, async () => {
  const { file } = await B.createBackup({ key: KEY, client: src });
  const before = await snapshot(dst);
  await assert.rejects(B.restoreBackup(file, { key: KEY, client: dst }), (e) => e.code === 'NOT_EMPTY');
  assert.deepStrictEqual(await snapshot(dst), before);
});

test('clave equivocada o archivo alterado: se rechaza', { skip }, async () => {
  const { file } = await B.createBackup({ key: KEY, client: src });
  assert.throws(() => B.readBackup(file, B.parseKey(crypto.randomBytes(32).toString('hex'))), (e) => e.code === 'BAD_KEY_OR_CORRUPT');
  const bad = Buffer.from(file); bad[bad.length - 40] ^= 1;
  assert.throws(() => B.readBackup(bad, KEY), (e) => e.code === 'BAD_KEY_OR_CORRUPT');
  assert.throws(() => B.readBackup(Buffer.from('hola'), KEY), (e) => e.code === 'NOT_A_BACKUP');
});

test('si la restauracion falla a mitad, la base queda vacia', { skip }, async () => {
  const { file } = await B.createBackup({ key: KEY, client: src });
  const c = await freshDb('attendvo_test_broken');
  try {
    // Una restriccion extra que el respaldo no cumple: falla al insertar estudiantes, despues de School y Grade.
    await c.query(`ALTER TABLE "Student" ADD CONSTRAINT no_wei CHECK ("firstName" <> 'Wei-Ning')`);
    await assert.rejects(B.restoreBackup(file, { key: KEY, client: c }));
    const counts = Object.values(await (async () => { const o = {}; for (const t of await B.tablesInOrder(c)) o[t] = (await c.query(`SELECT count(*)::int n FROM "${t}"`)).rows[0].n; return o; })());
    assert.ok(counts.every(n => n === 0), 'no debe quedar ninguna fila');
  } finally {
    await c.end();
    const a = new Client({ connectionString: ADMIN }); await a.connect(); await a.query('DROP DATABASE IF EXISTS attendvo_test_broken'); await a.end();
  }
});
