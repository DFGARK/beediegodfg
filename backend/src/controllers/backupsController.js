// Respaldos desde Configuracion (solo ADMIN).
const prisma = require('../lib/prisma');
const svc = require('../lib/backupService');
const { serverError } = require('../lib/errors');

const publicRun = (r) => r && ({
  id: r.id, kind: r.kind, status: r.status, startedAt: r.startedAt, finishedAt: r.finishedAt,
  sizeBytes: r.sizeBytes, objectKey: r.objectKey, error: r.error, createdBy: r.createdBy,
  tables: r.details?.tables || null,
});
const fail = (res, e) => {
  const map = { NO_KEY: 409, NO_STORAGE: 409, BUSY: 409 };
  if (e && map[e.code]) return res.status(map[e.code]).json({ error: e.message, code: e.code });
  return serverError(res, e);
};

exports.status = async (req, res) => {
  try {
    const runs = await prisma.backupRun.findMany({ orderBy: { startedAt: 'desc' }, take: 15 });
    const lastAuto = await prisma.backupRun.findFirst({ where: { kind: 'AUTO', status: 'OK' }, orderBy: { startedAt: 'desc' } });
    res.json({ ...svc.status(), lastAuto: publicRun(lastAuto), runs: runs.map(publicRun) });
  } catch (e) { serverError(res, e); }
};

exports.runNow = async (req, res) => {
  try {
    const { run } = await svc.runBackup({ kind: 'MANUAL', user: req.user });
    res.json({ run: publicRun(run) });
  } catch (e) { fail(res, e); }
};

exports.download = async (req, res) => {
  try {
    const { run, file } = await svc.runBackup({ kind: 'DOWNLOAD', user: req.user });
    const name = `ATTENDVO_respaldo_${svc.localDay(run.startedAt)}.atbk`;
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
    res.setHeader('Cache-Control', 'no-store');
    res.send(file);
  } catch (e) { fail(res, e); }
};
