// Respaldos de ATTENDVO.
//
// Formato del archivo (.atbk):
//   "ATTENDVO1" (9 bytes) + IV (12 bytes) + datos cifrados (AES-256-GCM) + etiqueta GCM (16 bytes)
//   Los datos descifrados son gzip de un NDJSON:
//     linea 1: metadatos { format, version, app, createdAt, tables: [{ name, count, columns }] }
//     linea n: { "table": "Student", "rows": [ ...filas tal como las guarda Postgres... ] }
//
// Se exporta con Postgres directamente (row_to_json) y se restaura con json_populate_recordset,
// asi cada valor vuelve con su tipo exacto (fechas, enums, json) sin depender de la version de Prisma.
// La restauracion solo se permite sobre una base vacia y va en una sola transaccion: o entra todo o nada.

const crypto = require('crypto');
const zlib = require('zlib');
const { Client } = require('pg');

const MAGIC = Buffer.from('ATTENDVO1');
const FORMAT = 'attendvo-backup';
const VERSION = 1;
const SKIP_TABLES = new Set(['_prisma_migrations', 'BackupRun']);

class BackupError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

// ── Clave ─────────────────────────────────────────────────────────────
function parseKey(raw) {
  const s = String(raw ?? '').trim();
  if (!s) return null;
  const buf = /^[0-9a-f]{64}$/i.test(s) ? Buffer.from(s, 'hex') : Buffer.from(s, 'base64');
  if (buf.length !== 32) throw new BackupError('BAD_KEY', 'La clave de respaldo debe tener 32 bytes (base64 o hex de 64 caracteres).');
  return buf;
}
const envKey = () => parseKey(process.env.BACKUP_KEY);
const newKey = () => crypto.randomBytes(32).toString('base64');
// Huella corta de la clave para saber con cual se cifro un respaldo, sin revelarla.
const keyId = (key) => crypto.createHash('sha256').update(key).digest('hex').slice(0, 8);

// ── Cifrado ───────────────────────────────────────────────────────────
function encrypt(plain, key) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  c.setAAD(MAGIC);
  const body = Buffer.concat([c.update(plain), c.final()]);
  return Buffer.concat([MAGIC, iv, body, c.getAuthTag()]);
}
function decrypt(file, key) {
  if (!Buffer.isBuffer(file) || file.length < MAGIC.length + 12 + 16 || !file.subarray(0, MAGIC.length).equals(MAGIC)) {
    throw new BackupError('NOT_A_BACKUP', 'El archivo no es un respaldo de ATTENDVO.');
  }
  const iv = file.subarray(MAGIC.length, MAGIC.length + 12);
  const tag = file.subarray(file.length - 16);
  const body = file.subarray(MAGIC.length + 12, file.length - 16);
  const d = crypto.createDecipheriv('aes-256-gcm', key, iv);
  d.setAAD(MAGIC);
  d.setAuthTag(tag);
  try { return Buffer.concat([d.update(body), d.final()]); } catch {
    throw new BackupError('BAD_KEY_OR_CORRUPT', 'No se pudo abrir el respaldo: la clave no coincide o el archivo esta danado.');
  }
}

// ── Conexion ──────────────────────────────────────────────────────────
function connect(url = process.env.BACKUP_DATABASE_URL || process.env.DATABASE_URL) {
  if (!url) throw new BackupError('NO_DATABASE', 'Falta DATABASE_URL.');
  const u = new URL(url);
  // Parametros que son de Prisma y no de Postgres.
  ['pgbouncer', 'connection_limit', 'pool_timeout', 'schema', 'sslmode', 'sslaccept'].forEach(p => u.searchParams.delete(p));
  const wantsSsl = /sslmode=(require|verify)/.test(url);
  return new Client({ connectionString: u.toString(), ssl: wantsSsl ? { rejectUnauthorized: false } : undefined, statement_timeout: 120000 });
}

// Tablas de la aplicacion ordenadas para que cada tabla venga despues de las que referencia.
async function tablesInOrder(client) {
  const { rows: tables } = await client.query(
    `SELECT c.relname AS name FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind = 'r' ORDER BY c.relname`);
  const { rows: fks } = await client.query(
    `SELECT c.relname AS child, p.relname AS parent FROM pg_constraint k
       JOIN pg_class c ON c.oid = k.conrelid JOIN pg_class p ON p.oid = k.confrelid
       JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE k.contype = 'f' AND n.nspname = 'public'`);
  const names = tables.map(t => t.name).filter(n => !SKIP_TABLES.has(n));
  const deps = new Map(names.map(n => [n, new Set()]));
  for (const { child, parent } of fks) if (deps.has(child) && deps.has(parent) && child !== parent) deps.get(child).add(parent);
  const out = []; const done = new Set();
  while (out.length < names.length) {
    const ready = names.filter(n => !done.has(n) && [...deps.get(n)].every(p => done.has(p)));
    if (!ready.length) throw new BackupError('FK_CYCLE', 'Hay referencias circulares entre tablas; no se puede ordenar el respaldo.');
    for (const n of ready) { out.push(n); done.add(n); }
  }
  return out;
}

async function columnsOf(client, table) {
  const { rows } = await client.query(
    `SELECT a.attname AS name, format_type(a.atttypid, a.atttypmod) AS type FROM pg_attribute a
      JOIN pg_class c ON c.oid = a.attrelid JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public' AND c.relname = $1 AND a.attnum > 0 AND NOT a.attisdropped ORDER BY a.attnum`, [table]);
  return rows;
}
const qi = (name) => '"' + String(name).replace(/"/g, '""') + '"';

// ── Crear ─────────────────────────────────────────────────────────────
/** Devuelve { file, meta } con el respaldo completo cifrado. Lee todo en una sola foto consistente. */
async function createBackup({ key = envKey(), client: given } = {}) {
  if (!key) throw new BackupError('NO_KEY', 'Falta configurar BACKUP_KEY en el servidor.');
  const client = given || connect();
  if (!given) await client.connect();
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const order = await tablesInOrder(client);
    const lines = []; const tables = [];
    for (const t of order) {
      const columns = await columnsOf(client, t);
      const { rows: [r] } = await client.query(`SELECT count(*)::int AS n, coalesce(json_agg(x), '[]'::json)::text AS rows FROM ${qi(t)} x`);
      tables.push({ name: t, count: r.n, columns: columns.map(c => `${c.name}:${c.type}`) });
      // json_agg separa filas con saltos de linea; dentro de un JSON valido un salto real solo puede ser espacio
      // (los de los textos van escapados como \n), asi que quitarlos no cambia ningun dato y deja una tabla por linea.
      lines.push(`{"table":${JSON.stringify(t)},"rows":${r.rows.replace(/\r?\n/g, '')}}`);
    }
    await client.query('COMMIT');
    const meta = { format: FORMAT, version: VERSION, app: 'ATTENDVO', createdAt: new Date().toISOString(), keyId: keyId(key), tables };
    const plain = zlib.gzipSync(Buffer.from([JSON.stringify(meta), ...lines].join('\n') + '\n', 'utf8'), { level: 9 });
    return { file: encrypt(plain, key), meta: { ...meta, tables: tables.map(({ name, count }) => ({ name, count })) } };
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    if (!given) await client.end().catch(() => {});
  }
}

// ── Leer ──────────────────────────────────────────────────────────────
/** Abre y valida un respaldo. Devuelve { meta, data: Map(tabla -> filas) }. */
function readBackup(file, key = envKey()) {
  if (!key) throw new BackupError('NO_KEY', 'Falta la clave de respaldo.');
  let text;
  try { text = zlib.gunzipSync(decrypt(file, key)).toString('utf8'); } catch (e) {
    if (e instanceof BackupError) throw e;
    throw new BackupError('CORRUPT', 'El respaldo esta danado.');
  }
  const lines = text.split('\n').filter(Boolean);
  const meta = JSON.parse(lines[0]);
  if (meta.format !== FORMAT) throw new BackupError('NOT_A_BACKUP', 'El archivo no es un respaldo de ATTENDVO.');
  if (meta.version > VERSION) throw new BackupError('NEWER_FORMAT', 'El respaldo es de una version mas nueva de ATTENDVO.');
  const data = new Map();
  for (const line of lines.slice(1)) { const { table, rows } = JSON.parse(line); data.set(table, rows); }
  for (const t of meta.tables) {
    const n = (data.get(t.name) || []).length;
    if (n !== t.count) throw new BackupError('CORRUPT', `El respaldo esta incompleto en ${t.name} (${n} de ${t.count}).`);
  }
  return { meta, data };
}

// ── Restaurar ─────────────────────────────────────────────────────────
async function countAll(client, order) {
  const out = {};
  for (const t of order) out[t] = (await client.query(`SELECT count(*)::int AS n FROM ${qi(t)}`)).rows[0].n;
  return out;
}

/**
 * Restaura sobre una base con la estructura de ATTENDVO ya creada y SIN datos.
 * Devuelve { restored: { tabla: filas } }. Si algo falla no queda nada a medias.
 */
async function restoreBackup(file, { key = envKey(), client: given, chunk = 2000 } = {}) {
  const { meta, data } = readBackup(file, key);
  const client = given || connect();
  if (!given) await client.connect();
  try {
    const order = await tablesInOrder(client);
    const missing = meta.tables.filter(t => !order.includes(t.name)).map(t => t.name);
    if (missing.length) throw new BackupError('SCHEMA_MISMATCH', `La base nueva no tiene estas tablas: ${missing.join(', ')}.`);
    const before = await countAll(client, order);
    const busy = Object.entries(before).filter(([, n]) => n > 0).map(([t]) => t);
    if (busy.length) throw new BackupError('NOT_EMPTY', `La base ya tiene datos (${busy.join(', ')}). Solo se restaura sobre una instalacion vacia.`);

    await client.query('BEGIN');
    const restored = {};
    for (const t of order) {
      const rows = data.get(t) || [];
      restored[t] = 0;
      if (!rows.length) continue;
      const target = new Set((await columnsOf(client, t)).map(c => c.name));
      const fromBackup = (meta.tables.find(x => x.name === t)?.columns || []).map(c => c.split(':')[0]);
      const lost = fromBackup.filter(c => !target.has(c));
      if (lost.length) throw new BackupError('SCHEMA_MISMATCH', `La tabla ${t} de la base nueva no tiene las columnas: ${lost.join(', ')}.`);
      const cols = fromBackup.map(qi).join(', ');
      for (let i = 0; i < rows.length; i += chunk) {
        const part = rows.slice(i, i + chunk);
        const r = await client.query(
          `INSERT INTO ${qi(t)} (${cols}) SELECT ${cols} FROM json_populate_recordset(NULL::${qi(t)}, $1::json)`,
          [JSON.stringify(part)]);
        restored[t] += r.rowCount;
      }
    }
    const after = await countAll(client, order);
    for (const t of meta.tables) {
      if (after[t.name] !== t.count) throw new BackupError('VERIFY_FAILED', `Despues de restaurar, ${t.name} tiene ${after[t.name]} filas y el respaldo ${t.count}.`);
    }
    await client.query('COMMIT');
    return { restored, meta: { createdAt: meta.createdAt, tables: meta.tables.map(({ name, count }) => ({ name, count })) } };
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    if (!given) await client.end().catch(() => {});
  }
}

module.exports = { createBackup, readBackup, restoreBackup, parseKey, envKey, newKey, keyId, encrypt, decrypt, connect, tablesInOrder, BackupError, MAGIC };
