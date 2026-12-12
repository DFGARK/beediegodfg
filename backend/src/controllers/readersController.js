const prisma = require('../lib/prisma');
const { CARD_REASSIGNERS } = require('../lib/roles');
const { serverError } = require('../lib/errors');
const crypto = require('crypto');
const { ownReader, ownStudent } = require('../lib/tenant');
const { writeAudit } = require('../lib/audit');
const { normalizeUid, uidCandidates } = require('../lib/uid');
const { schoolRoom } = require('../lib/socket');

// Una estacion cuenta como conectada si su ultimo heartbeat (o lectura) es reciente.
// Se calcula al consultar: el campo isOnline guardado puede quedar viejo si la estacion se apaga.
const ONLINE_MS = () => Number(process.env.READER_ONLINE_SECONDS || 45) * 1000;
const view = (r) => {
  const { apiKeyHash, ...rest } = r;
  const connected = Boolean(r.isActive && r.lastSeen && Date.now() - new Date(r.lastSeen).getTime() < ONLINE_MS());
  return { ...rest, hasCredential: Boolean(apiKeyHash), connected, isOnline: connected };
};
const int = (v, min, max) => (Number.isInteger(v) && v >= min && v <= max ? v : undefined);
const text = (v, n) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, n) : undefined);

const getReaders = async (req, res) => {
  try {
    const readers = await prisma.reader.findMany({
      where: { schoolId: req.user.schoolId },
      include: { _count: { select: { attendances: true } } },
      orderBy: { name: 'asc' },
    });
    // Sesion de vinculacion vigente de cada estacion (para mostrar quien la usa y poder regresarla a asistencia).
    const live = (await prisma.cardLinkSession.findMany({
      where: { schoolId: req.user.schoolId, status: { in: ['ACTIVE', 'DETECTED'] }, expiresAt: { gt: new Date() } },
      select: { id: true, readerId: true, mode: true, status: true, userId: true, userName: true, expiresAt: true },
    })) || [];
    const byReader = new Map(live.map(x => [x.readerId, x]));
    res.json(readers.map(r => ({ ...view(r), linkSession: byReader.get(r.id) || null })));
  } catch (err) { serverError(res, err); }
};

const createReader = async (req, res) => {
  try {
    const { id, name, location, ipAddress } = req.body || {};
    if (typeof id !== 'string' || !id.trim() || id.length > 100 || typeof name !== 'string' || !name.trim()) {
      return res.status(400).json({ error: 'id y nombre requeridos' });
    }
    const reader = await prisma.reader.create({
      data: { id, name, location, ipAddress, schoolId: req.user.schoolId },
    });
    res.status(201).json(view(reader));
  } catch (err) {
    if (err.code === 'P2002') return res.status(409).json({ error: 'Ya existe un lector con ese id' });
    serverError(res, err);
  }
};

const updateReader = async (req, res) => {
  try {
    const { name, location, ipAddress, isActive } = req.body || {};
    if (!(await ownReader(req.params.id, req.user.schoolId))) return res.status(404).json({ error: 'Lector no encontrado' });
    const reader = await prisma.reader.update({
      where: { id: req.params.id },
      data: { name, location, ipAddress, ...(isActive !== undefined && { isActive }) },
    });
    // Sin el hash de la credencial (view lo quita).
    res.json(view(reader));
  } catch (err) { serverError(res, err); }
};

const deleteReader = async (req, res) => {
  try {
    if (!(await ownReader(req.params.id, req.user.schoolId))) return res.status(404).json({ error: 'Lector no encontrado' });
    await prisma.reader.update({ where: { id: req.params.id }, data: { isActive: false } });
    res.json({ message: 'Lector desactivado' });
  } catch (err) { serverError(res, err); }
};

// Latido de la estacion: estado real (no el registrado en la BD) y respuesta con la orden de vinculacion.
const heartbeat = async (req, res) => {
  try {
    const id = req.params.id;
    const b = req.body || {};
    const now = new Date();
    const reader = await prisma.reader.findUnique({ where: { id }, select: { id: true, schoolId: true, isActive: true } });
    if (!reader) return res.status(404).json({ success: false, result: 'reader_unregistered', code: 'READER_UNREGISTERED', error: 'Lector no registrado', retryable: false });
    if (!reader.isActive) return res.status(403).json({ success: false, result: 'reader_disabled', code: 'READER_DISABLED', error: 'Lector desactivado', retryable: false });

    // Sesiones vencidas se cierran aqui.
    await prisma.cardLinkSession.updateMany({
      where: { readerId: id, status: { in: ['ACTIVE', 'DETECTED'] }, expiresAt: { lte: now } },
      data: { status: 'EXPIRED', endedAt: now },
    });
    const sess = await prisma.cardLinkSession.findFirst({ where: { readerId: id }, orderBy: { createdAt: 'desc' } });
    const live = sess && ['ACTIVE', 'DETECTED'].includes(sess.status);
    const justEnded = sess && !live && sess.endedAt && now.getTime() - new Date(sess.endedAt).getTime() < 20_000;
    const linking = sess && (live || justEnded)
      ? { sessionId: sess.id, state: sess.status, mode: sess.mode, uid: sess.detectedUid || null, name: sess.lastLinkedName || null, expiresIn: Math.max(0, Math.round((new Date(sess.expiresAt) - now) / 1000)) }
      : null;

    const data = {
      isOnline: true, lastSeen: now, mode: live ? 'LINK' : 'NORMAL',
      ...(text(b.ipAddress, 64) && { ipAddress: text(b.ipAddress, 64) }),
      ...(text(b.firmwareVersion, 32) && { firmwareVersion: text(b.firmwareVersion, 32) }),
      ...(int(b.wifiRssi, -127, 0) !== undefined && { wifiRssi: int(b.wifiRssi, -127, 0) }),
      ...(int(b.pendingEvents, 0, 100000) !== undefined && { pendingEvents: int(b.pendingEvents, 0, 100000) }),
      ...(int(b.latencyMs, 0, 600000) !== undefined && { lastLatencyMs: int(b.latencyMs, 0, 600000) }),
      ...(b.synced === true && { lastSyncAt: now }),
      ...(text(b.lastError, 200) && { lastError: text(b.lastError, 200), lastErrorAt: now }),
    };
    await prisma.reader.update({ where: { id }, data });
    res.json({ success: true, result: 'heartbeat_ok', serverTime: now.toISOString(), epoch: Math.floor(now.getTime() / 1000), linking, retryable: false });
  } catch (err) {
    console.error('[heartbeat]', err && err.message);
    res.status(500).json({ success: false, result: 'server_error', code: 'SERVER_ERROR', error: 'Error interno del servidor', retryable: true });
  }
};

// ---- Credencial individual de la estacion (se muestra una sola vez; solo se guarda el hash) ----
const rotateCredential = async (req, res) => {
  try {
    if (!(await ownReader(req.params.id, req.user.schoolId))) return res.status(404).json({ error: 'Lector no encontrado' });
    const apiKey = crypto.randomBytes(32).toString('hex');
    const apiKeyHash = crypto.createHash('sha256').update(apiKey).digest('hex');
    await prisma.reader.update({ where: { id: req.params.id }, data: { apiKeyHash, apiKeyRotatedAt: new Date() } });
    await writeAudit(req.user.schoolId, 'Reader', req.params.id, 'CREDENTIAL_ROTATE', req.user, null);
    res.json({ readerId: req.params.id, apiKey, note: 'Guardala ahora: no se vuelve a mostrar. La anterior queda revocada.' });
  } catch (err) { serverError(res, err); }
};

const revokeCredential = async (req, res) => {
  try {
    if (!(await ownReader(req.params.id, req.user.schoolId))) return res.status(404).json({ error: 'Lector no encontrado' });
    await prisma.reader.update({ where: { id: req.params.id }, data: { apiKeyHash: null, isActive: false } });
    await writeAudit(req.user.schoolId, 'Reader', req.params.id, 'CREDENTIAL_REVOKE', req.user, null);
    res.json({ message: 'Credencial revocada y estacion desactivada' });
  } catch (err) { serverError(res, err); }
};

// ---- Vinculacion rapida de tarjetas ----
// Vinculacion individual: hasta 5 min. Registro continuo: hasta 30 min (cada confirmacion lo extiende).
const LINK_MAX_TTL = 300;
const LINK_MAX_TTL_CONTINUOUS = 1800;
const sessionView = (x) => ({ id: x.id, readerId: x.readerId, studentId: x.studentId, mode: x.mode, status: x.status, userId: x.userId || null, userName: x.userName || null, detectedUid: x.detectedUid, detectedAt: x.detectedAt, lastLinkedName: x.lastLinkedName, expiresAt: x.expiresAt, createdAt: x.createdAt });

const startLink = async (req, res) => {
  try {
    const { studentId, mode, ttlSeconds } = req.body || {};
    const reader = await prisma.reader.findFirst({ where: { id: req.params.id, schoolId: req.user.schoolId }, select: { id: true, isActive: true, lastSeen: true } });
    if (!reader) return res.status(404).json({ error: 'Lector no encontrado' });
    if (!reader.isActive) return res.status(409).json({ error: 'El lector esta desactivado', code: 'READER_DISABLED' });
    if (!reader.lastSeen || Date.now() - new Date(reader.lastSeen).getTime() >= ONLINE_MS()) {
      return res.status(409).json({ error: 'La estacion no esta conectada', code: 'READER_OFFLINE' });
    }
    const m = mode === 'CONTINUOUS' ? 'CONTINUOUS' : 'SINGLE';
    if (studentId != null && !(await ownStudent(studentId, req.user.schoolId))) return res.status(404).json({ error: 'Estudiante no encontrado' });
    if (m === 'SINGLE' && !studentId) return res.status(400).json({ error: 'studentId requerido' });
    const ttl = Math.min(m === 'CONTINUOUS' ? LINK_MAX_TTL_CONTINUOUS : LINK_MAX_TTL, Math.max(15, Number.isInteger(ttlSeconds) ? ttlSeconds : 120));
    const now = new Date();
    // Bloqueo de uso simultaneo: si otro usuario esta vinculando en esta estacion, no se le quita la sesion.
    const busy = await prisma.cardLinkSession.findFirst({ where: { readerId: reader.id, status: { in: ['ACTIVE', 'DETECTED'] }, expiresAt: { gt: now } } });
    if (busy && busy.userId && busy.userId !== req.user.id) {
      return res.status(409).json({ error: `La estacion esta siendo usada por ${busy.userName || 'otro usuario'}`, code: 'READER_BUSY' });
    }
    // Una sola sesion activa por estacion.
    await prisma.cardLinkSession.updateMany({ where: { readerId: reader.id, status: { in: ['ACTIVE', 'DETECTED'] } }, data: { status: 'CANCELLED', endedAt: now } });
    const sess = await prisma.cardLinkSession.create({
      data: {
        schoolId: req.user.schoolId, readerId: reader.id, studentId: studentId || null, mode: m,
        userId: req.user.id, userName: req.user.firstName ? `${req.user.firstName} ${req.user.lastName || ''}`.trim() : req.user.email,
        expiresAt: new Date(now.getTime() + ttl * 1000),
      },
    });
    res.status(201).json(sessionView(sess));
  } catch (err) { serverError(res, err); }
};

const ownSession = (id, schoolId) => prisma.cardLinkSession.findFirst({ where: { id, schoolId } });

// Estado de la sesion y disponibilidad de la tarjeta detectada.
const getLink = async (req, res) => {
  try {
    let sess = await ownSession(req.params.sid, req.user.schoolId);
    if (!sess) return res.status(404).json({ error: 'Sesion no encontrada' });
    const now = new Date();
    if (['ACTIVE', 'DETECTED'].includes(sess.status) && new Date(sess.expiresAt) <= now) {
      sess = await prisma.cardLinkSession.update({ where: { id: sess.id }, data: { status: 'EXPIRED', endedAt: now } });
    }
    let availability = null;
    if (sess.detectedUid) {
      const holder = await prisma.student.findFirst({
        where: { rfidUid: sess.detectedUid, schoolId: req.user.schoolId },
        select: { id: true, studentCode: true, firstName: true, lastName: true, isActive: true, rfidBlocked: true },
      });
      availability = holder && holder.id !== sess.studentId
        ? { available: false, holder: { id: holder.id, studentCode: holder.studentCode, name: `${holder.firstName} ${holder.lastName}`, isActive: holder.isActive, blocked: holder.rfidBlocked } }
        : { available: true, holder: holder ? { id: holder.id, name: `${holder.firstName} ${holder.lastName}` } : null };
    }
    res.json({ ...sessionView(sess), availability });
  } catch (err) { serverError(res, err); }
};

// Sesion de vinculacion vigente de una estacion (para retomar el registro si se recarga la pagina).
const activeLink = async (req, res) => {
  try {
    const reader = await prisma.reader.findFirst({ where: { id: req.params.id, schoolId: req.user.schoolId }, select: { id: true } });
    if (!reader) return res.status(404).json({ error: 'Lector no encontrado' });
    const sess = await prisma.cardLinkSession.findFirst({
      where: { readerId: reader.id, schoolId: req.user.schoolId, status: { in: ['ACTIVE', 'DETECTED'] }, expiresAt: { gt: new Date() } },
      orderBy: { createdAt: 'desc' },
    });
    res.json(sess ? sessionView(sess) : null);
  } catch (err) { serverError(res, err); }
};

// Descarta la tarjeta detectada sin cerrar la sesion continua (para escanear otra).
const discardLink = async (req, res) => {
  try {
    const sess = await ownSession(req.params.sid, req.user.schoolId);
    if (!sess) return res.status(404).json({ error: 'Sesion no encontrada' });
    if (sess.status !== 'DETECTED') return res.json({ message: 'Nada que descartar' });
    await prisma.cardLinkSession.update({ where: { id: sess.id }, data: { status: 'ACTIVE', detectedUid: null, detectedAt: null } });
    res.json({ message: 'Tarjeta descartada' });
  } catch (err) { serverError(res, err); }
};

const cancelLink = async (req, res) => {
  try {
    const sess = await ownSession(req.params.sid, req.user.schoolId);
    if (!sess) return res.status(404).json({ error: 'Sesion no encontrada' });
    if (['ACTIVE', 'DETECTED'].includes(sess.status)) {
      await prisma.cardLinkSession.update({ where: { id: sess.id }, data: { status: 'CANCELLED', endedAt: new Date() } });
    }
    res.json({ message: 'Sesion cancelada' });
  } catch (err) { serverError(res, err); }
};

const confirmLink = async (req, res) => {
  try {
    const { studentId: bodyStudent, replace } = req.body || {};
    const sess = await ownSession(req.params.sid, req.user.schoolId);
    if (!sess) return res.status(404).json({ error: 'Sesion no encontrada' });
    if (sess.status !== 'DETECTED' || !sess.detectedUid) return res.status(409).json({ error: 'Aun no hay una tarjeta detectada', code: 'NO_CARD' });
    if (new Date(sess.expiresAt) <= new Date()) return res.status(410).json({ error: 'La sesion expiro', code: 'EXPIRED' });
    const studentId = bodyStudent || sess.studentId;
    if (!studentId) return res.status(400).json({ error: 'studentId requerido' });
    const st = await ownStudent(studentId, req.user.schoolId, { id: true, firstName: true, lastName: true, isActive: true, rfidUid: true });
    if (!st) return res.status(404).json({ error: 'Estudiante no encontrado' });
    if (!st.isActive) return res.status(409).json({ error: 'El estudiante esta inactivo', code: 'INACTIVE_STUDENT' });

    const uid = sess.detectedUid;
    const holder = await prisma.student.findFirst({ where: { rfidUid: uid }, select: { id: true, schoolId: true, firstName: true, lastName: true } });
    if (holder && holder.id !== st.id && replace === true && !CARD_REASSIGNERS.includes(req.user.role)) {
      return res.status(403).json({ error: 'Solo Administracion, Direccion o Coordinacion pueden reasignar una tarjeta', code: 'REASSIGN_FORBIDDEN' });
    }
    if (holder && holder.id !== st.id && replace !== true) {
      return res.status(409).json({ error: 'Esa tarjeta ya esta asignada a otro estudiante', code: 'CARD_IN_USE', holder: { id: holder.id, name: `${holder.firstName} ${holder.lastName}` } });
    }
    const now = new Date();
    const name = `${st.firstName} ${st.lastName}`.trim();
    await prisma.$transaction(async (tx) => {
      if (holder && holder.id !== st.id) await tx.student.update({ where: { id: holder.id }, data: { rfidUid: null, rfidAssignedAt: null } });
      await tx.student.update({ where: { id: st.id }, data: { rfidUid: uid, rfidAssignedAt: now, rfidBlocked: false } });
      await tx.cardLinkSession.update({
        where: { id: sess.id },
        data: sess.mode === 'CONTINUOUS'
          ? { status: 'ACTIVE', detectedUid: null, detectedAt: null, lastLinkedName: name, expiresAt: new Date(Math.max(new Date(sess.expiresAt).getTime(), now.getTime() + 600_000)) }
          : { status: 'CONFIRMED', endedAt: now, lastLinkedName: name },
      });
    });
    await writeAudit(req.user.schoolId, 'Student', st.id, 'CARD_LINK', req.user, { rfidUid: uid, previousCard: st.rfidUid || null, takenFrom: holder && holder.id !== st.id ? holder.id : null, readerId: sess.readerId });
    req.app.get('io')?.to(schoolRoom(req.user.schoolId)).emit('rfid:linked', { studentId: st.id });
    res.json({ message: 'Tarjeta vinculada', studentId: st.id, rfidUid: uid });
  } catch (err) {
    if (err && err.code === 'P2002') return res.status(409).json({ error: 'Esa tarjeta ya esta asignada a otro estudiante', code: 'CARD_IN_USE' });
    serverError(res, err);
  }
};

// Modo registro (tarjeta maestra): la estacion reporta un UID sin registrar asistencia.
// Aparece en "UIDs desconocidos" de la web para asignarlo al estudiante.
const captureUid = async (req, res) => {
  try {
    const uid = normalizeUid(req.body && req.body.rfidUid);
    if (typeof uid !== 'string' || !uid || uid.length > 64) {
      return res.status(400).json({ success: false, result: 'invalid_event', code: 'INVALID_UID', error: 'rfidUid requerido', retryable: false });
    }
    const reader = await prisma.reader.findUnique({ where: { id: req.params.id }, select: { id: true, schoolId: true, isActive: true } });
    if (!reader) return res.status(404).json({ success: false, result: 'reader_unregistered', code: 'READER_UNREGISTERED', error: 'Lector no registrado', retryable: false });
    if (!reader.isActive) return res.status(403).json({ success: false, result: 'reader_disabled', code: 'READER_DISABLED', error: 'Lector desactivado', retryable: false });
    const holder = await prisma.student.findFirst({ where: { rfidUid: { in: uidCandidates(uid) }, schoolId: reader.schoolId }, select: { id: true } });
    if (holder) return res.json({ success: true, result: 'card_in_use', uid, retryable: false });
    await prisma.readerLog.create({ data: { event: 'UNKNOWN_UID', message: `UID capturado en modo registro: ${uid}`, rfidUid: uid, readerId: reader.id } });
    req.app.get('io')?.to(schoolRoom(reader.schoolId)).emit('rfid:unknown', { rfidUid: uid, readerId: reader.id });
    res.json({ success: true, result: 'captured', uid, retryable: false });
  } catch (err) {
    console.error('[capture]', err && err.message);
    res.status(500).json({ success: false, result: 'server_error', code: 'SERVER_ERROR', error: 'Error interno del servidor', retryable: true });
  }
};

const getUnknownUids = async (req, res) => {
  try {
    const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);

    const [logs, registeredStudents] = await Promise.all([
      prisma.readerLog.findMany({
        where: {
          event: 'UNKNOWN_UID',
          createdAt: { gte: sevenDaysAgo },
          rfidUid: { not: null },
          reader: { schoolId: req.user.schoolId },
        },
        include: { reader: { select: { id: true, name: true } } },
        orderBy: { createdAt: 'desc' },
      }),
      prisma.student.findMany({
        where: { schoolId: req.user.schoolId, rfidUid: { not: null } },
        select: { rfidUid: true },
      }),
    ]);

    const registeredUids = new Set(registeredStudents.map(s => s.rfidUid));

    const grouped = {};
    for (const log of logs) {
      if (!log.rfidUid || registeredUids.has(log.rfidUid)) continue;
      if (!grouped[log.rfidUid]) {
        grouped[log.rfidUid] = { uid: log.rfidUid, count: 0, lastSeen: log.createdAt, readerId: log.readerId, readerName: log.reader.name };
      }
      grouped[log.rfidUid].count++;
    }

    res.json(Object.values(grouped).sort((a, b) => new Date(b.lastSeen) - new Date(a.lastSeen)));
  } catch (err) { serverError(res, err); }
};

const deleteUnknownUid = async (req, res) => {
  try {
    const { uid } = req.params;
    await prisma.readerLog.deleteMany({
      where: {
        rfidUid: uid,
        event: 'UNKNOWN_UID',
        reader: { schoolId: req.user.schoolId },
      },
    });
    res.json({ message: 'Registros eliminados' });
  } catch (err) { serverError(res, err); }
};

module.exports = { getReaders, createReader, updateReader, deleteReader, heartbeat, getUnknownUids, deleteUnknownUid, captureUid, rotateCredential, revokeCredential, startLink, getLink, activeLink, discardLink, cancelLink, confirmLink };
