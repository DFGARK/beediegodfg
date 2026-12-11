// Respaldos: almacenamiento externo (Cloudflare R2 o cualquier S3), horario diario y retencion.
//
// Variables de entorno:
//   BACKUP_KEY                   clave de cifrado (32 bytes en base64). Guardarla tambien FUERA de Render.
//   BACKUP_S3_ENDPOINT           p. ej. https://<cuenta>.r2.cloudflarestorage.com
//   BACKUP_S3_BUCKET             nombre del bucket
//   BACKUP_S3_ACCESS_KEY_ID / BACKUP_S3_SECRET_ACCESS_KEY
//   BACKUP_S3_REGION             'auto' para R2 (por defecto)
//   BACKUP_PREFIX                carpeta dentro del bucket (por defecto 'attendvo')
//   BACKUP_HOUR                  hora local del respaldo diario (por defecto 2 = 2:00 a.m.)
//   BACKUP_SCHEDULE=off          desactiva el respaldo automatico (por ejemplo en pruebas)

const prisma = require('./prisma');
const B = require('./backup');
const { schoolParts } = require('./time');

const KEEP = { diarios: 30, mensuales: 12, manuales: 20 };
const pad = (n) => String(n).padStart(2, '0');
const localDay = (d = new Date()) => { const p = schoolParts(d); return `${p.year}-${pad(p.month)}-${pad(p.day)}`; };
const localStamp = (d = new Date()) => { const p = schoolParts(d); return `${p.year}-${pad(p.month)}-${pad(p.day)}_${pad(p.hour)}${pad(p.minute)}${pad(p.second)}`; };
const prefix = () => (process.env.BACKUP_PREFIX || 'attendvo').replace(/^\/+|\/+$/g, '');
const backupHour = () => { const h = parseInt(process.env.BACKUP_HOUR ?? '2', 10); return h >= 0 && h <= 23 ? h : 2; };

function storageConfigured() {
  return ['BACKUP_S3_ENDPOINT', 'BACKUP_S3_BUCKET', 'BACKUP_S3_ACCESS_KEY_ID', 'BACKUP_S3_SECRET_ACCESS_KEY'].every(k => !!process.env[k]);
}
function keyConfigured() { try { return !!B.envKey(); } catch { return false; } }

let s3; // cliente S3 perezoso (para poder cambiar variables en pruebas)
function storage() {
  if (!storageConfigured()) throw new B.BackupError('NO_STORAGE', 'Falta configurar el almacenamiento externo de respaldos (BACKUP_S3_*).');
  if (!s3) {
    const { S3Client } = require('@aws-sdk/client-s3');
    s3 = new S3Client({
      region: process.env.BACKUP_S3_REGION || 'auto',
      endpoint: process.env.BACKUP_S3_ENDPOINT,
      forcePathStyle: true,
      credentials: { accessKeyId: process.env.BACKUP_S3_ACCESS_KEY_ID, secretAccessKey: process.env.BACKUP_S3_SECRET_ACCESS_KEY },
      // R2 no necesita las sumas de verificacion extra que el SDK agrega por defecto.
      requestChecksumCalculation: 'WHEN_REQUIRED',
      responseChecksumValidation: 'WHEN_REQUIRED',
    });
  }
  return s3;
}
function resetStorageClient() { s3 = undefined; }

async function put(key, body) {
  const { PutObjectCommand } = require('@aws-sdk/client-s3');
  await storage().send(new PutObjectCommand({ Bucket: process.env.BACKUP_S3_BUCKET, Key: key, Body: body, ContentType: 'application/octet-stream' }));
}
async function list(folder) {
  const { ListObjectsV2Command } = require('@aws-sdk/client-s3');
  const out = []; let token;
  do {
    const r = await storage().send(new ListObjectsV2Command({ Bucket: process.env.BACKUP_S3_BUCKET, Prefix: `${prefix()}/${folder}/`, ContinuationToken: token }));
    for (const o of r.Contents || []) out.push({ key: o.Key, size: o.Size, lastModified: o.LastModified });
    token = r.IsTruncated ? r.NextContinuationToken : undefined;
  } while (token);
  return out.sort((a, b) => (a.key < b.key ? 1 : -1)); // mas nuevo primero (los nombres llevan la fecha)
}
async function remove(key) {
  const { DeleteObjectCommand } = require('@aws-sdk/client-s3');
  await storage().send(new DeleteObjectCommand({ Bucket: process.env.BACKUP_S3_BUCKET, Key: key }));
}
async function prune(folder) {
  const items = await list(folder);
  const extra = items.slice(KEEP[folder]);
  for (const o of extra) await remove(o.key);
  return extra.length;
}

let running = null; // un respaldo a la vez en esta instancia

/**
 * Hace un respaldo. kind: 'AUTO' (diario, sube a R2), 'MANUAL' (boton "Respaldar ahora", sube a R2)
 * o 'DOWNLOAD' (solo genera el archivo para descargar). Devuelve { run, file }.
 */
async function runBackup({ kind = 'MANUAL', user } = {}) {
  if (running) throw new B.BackupError('BUSY', 'Ya se esta haciendo un respaldo. Intenta en un momento.');
  if (kind !== 'DOWNLOAD') storage(); // falla antes de empezar si no hay almacenamiento
  const run = await prisma.backupRun.create({ data: { kind, status: 'RUNNING', createdBy: user ? `${user.firstName || ''} <${user.email || ''}>`.trim() : 'sistema' } });
  running = run.id;
  try {
    const now = new Date();
    const { file, meta } = await B.createBackup();
    let objectKey = null; const uploaded = [];
    if (kind === 'AUTO') {
      objectKey = `${prefix()}/diarios/${localDay(now)}.atbk`;
      await put(objectKey, file); uploaded.push(objectKey);
      const month = localDay(now).slice(0, 7);
      const monthly = await list('mensuales');
      if (!monthly.some(o => o.key.endsWith(`/${month}.atbk`))) {
        const mk = `${prefix()}/mensuales/${month}.atbk`;
        await put(mk, file); uploaded.push(mk);
      }
      await prune('diarios'); await prune('mensuales');
    } else if (kind === 'MANUAL') {
      objectKey = `${prefix()}/manuales/${localStamp(now)}.atbk`;
      await put(objectKey, file); uploaded.push(objectKey);
      await prune('manuales');
    }
    const done = await prisma.backupRun.update({
      where: { id: run.id },
      data: { status: 'OK', finishedAt: new Date(), sizeBytes: file.length, objectKey, details: { localDay: localDay(now), keyId: meta.keyId, uploaded, tables: meta.tables } },
    });
    return { run: done, file, meta };
  } catch (e) {
    await prisma.backupRun.update({ where: { id: run.id }, data: { status: 'FAILED', finishedAt: new Date(), error: String(e.message || e).slice(0, 500) } }).catch(() => {});
    throw e;
  } finally {
    running = null;
  }
}

// ── Respaldo automatico diario ─────────────────────────────────────────
// Revisa cada 10 minutos: si ya paso la hora del respaldo (2:00 a.m. hora del colegio) y hoy no hay
// un respaldo automatico correcto, lo hace. Asi, si el servidor se reinicia a las 2:05, igual se respalda.
// Si falla, reintenta hasta 3 veces en el dia.
async function tick(now = new Date()) {
  if (running) return 'busy';
  if (schoolParts(now).hour < backupHour()) return 'early';
  const today = localDay(now);
  const recent = await prisma.backupRun.findMany({
    where: { kind: 'AUTO', startedAt: { gte: new Date(now.getTime() - 36 * 3600 * 1000) } },
    select: { status: true, startedAt: true },
  });
  const todays = recent.filter(r => localDay(r.startedAt) === today);
  if (todays.some(r => r.status === 'OK' || r.status === 'RUNNING')) return 'done';
  if (todays.filter(r => r.status === 'FAILED').length >= 3) return 'gave-up';
  await runBackup({ kind: 'AUTO' });
  return 'ran';
}

let timer;
function startBackupScheduler() {
  if (process.env.BACKUP_SCHEDULE === 'off') return false;
  if (!keyConfigured() || !storageConfigured()) {
    console.warn('[respaldos] Respaldo automatico desactivado: falta BACKUP_KEY o BACKUP_S3_*.');
    return false;
  }
  const safeTick = () => tick().catch(e => console.error('[respaldos]', e.message));
  setTimeout(safeTick, 60_000).unref();
  timer = setInterval(safeTick, 10 * 60_000);
  timer.unref();
  console.log(`[respaldos] Respaldo automatico diario a las ${pad(backupHour())}:00 (${process.env.SCHOOL_TIMEZONE || 'America/Guatemala'}).`);
  return true;
}

function status() {
  return {
    key: keyConfigured(),
    storage: storageConfigured(),
    keyId: keyConfigured() ? B.keyId(B.envKey()) : null,
    schedule: { hour: backupHour(), timezone: process.env.SCHOOL_TIMEZONE || 'America/Guatemala', enabled: keyConfigured() && storageConfigured() && process.env.BACKUP_SCHEDULE !== 'off' },
    retention: KEEP,
    running: !!running,
  };
}

module.exports = { runBackup, tick, startBackupScheduler, status, storageConfigured, keyConfigured, list, localDay, resetStorageClient, KEEP };
