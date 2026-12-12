const prisma = require('../lib/prisma');
const { serverError } = require('../lib/errors');
const { schoolParts } = require('../lib/time');
const { ownStudent, ownGrade, pick } = require('../lib/tenant');
const { normalizeUid, isValidUid } = require('../lib/uid');
const { writeAudit } = require('../lib/audit');

// Campos que el formulario puede enviar. Nada mas se acepta (schoolId, id, createdAt, etc.).
const STUDENT_FIELDS = ['studentCode', 'firstName', 'lastName', 'email', 'phone', 'rfidUid', 'birthDate', 'address', 'gradeId', 'isActive', 'colplexId'];

// Normaliza el cuerpo y devuelve { data } o { error }.
function studentData(body, { partial }) {
  const data = pick(body, STUDENT_FIELDS);
  for (const k of ['studentCode', 'firstName', 'lastName']) {
    if (data[k] !== undefined) {
      if (typeof data[k] !== 'string' || !data[k].trim()) return { error: `${k} invalido` };
      data[k] = data[k].trim();
    } else if (!partial) return { error: `${k} requerido` };
  }
  if (!partial && typeof data.gradeId !== 'string') return { error: 'gradeId requerido' };
  for (const k of ['email', 'phone', 'address', 'rfidUid', 'colplexId']) {
    if (data[k] !== undefined && data[k] !== null && typeof data[k] !== 'string') return { error: `${k} invalido` };
    if (data[k] === '') data[k] = null;
  }
  if (data.rfidUid) {
    data.rfidUid = normalizeUid(data.rfidUid) || null;
    if (data.rfidUid && !isValidUid(data.rfidUid)) return { error: 'UID invalido: debe ser hexadecimal de 8, 14 o 20 caracteres (ej. D0CB8A5F)' };
  }
  if (data.colplexId) { data.colplexId = data.colplexId.trim().slice(0, 64) || null; }
  // Momento en que la tarjeta pasa a este estudiante: sirve para no atribuirle lecturas offline anteriores.
  if (data.rfidUid) data.rfidAssignedAt = new Date();
  else if (data.rfidUid === null) data.rfidAssignedAt = null;
  if (data.isActive !== undefined && typeof data.isActive !== 'boolean') return { error: 'isActive invalido' };
  if (data.birthDate) {
    const d = new Date(data.birthDate);
    if (Number.isNaN(d.getTime())) return { error: 'birthDate invalida' };
    data.birthDate = d;
  } else if (data.birthDate === '') data.birthDate = null;
  return { data };
}

// Errores de Prisma conocidos que son culpa de los datos enviados, no del servidor.
const duplicate = (err) => err.code === 'P2002';

const getStudents = async (req, res) => {
  try {
    const { search, gradeId, section, grade, isActive, card } = req.query;
    // Sin `limit` se devuelve todo el listado. (Antes Math.max(1, 0) convertia "sin limite" en take: 1 y la
    // pantalla mostraba un solo estudiante.)
    const asked = parseInt(req.query.limit, 10);
    const limit = asked > 0 ? Math.min(500, asked) : undefined;
    // Cada palabra debe aparecer en nombre, apellido o codigo ("andrea lopez" encuentra "Andrea Lopez").
    const terms = String(search || '').trim().split(/\s+/).filter(Boolean).slice(0, 5);
    const gradeFilter = (grade || section) ? { grade: { ...(grade && { name: String(grade) }), ...(section && { section: String(section) }) } } : {};
    const students = await prisma.student.findMany({
      where: {
        schoolId: req.user.schoolId,
        ...(isActive !== undefined && { isActive: isActive === 'true' }),
        ...(gradeId && { gradeId }),
        ...(card === 'none' && { rfidUid: null }),
        ...(card === 'assigned' && { rfidUid: { not: null } }),
        ...gradeFilter,
        ...(terms.length && {
          AND: terms.map(w => ({
            OR: [
              { firstName: { contains: w, mode: 'insensitive' } },
              { lastName: { contains: w, mode: 'insensitive' } },
              { studentCode: { contains: w, mode: 'insensitive' } },
            ],
          })),
        }),
      },
      include: { grade: true },
      orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }],
      ...(limit && { take: limit }),
    });
    res.json(students);
  } catch (err) { serverError(res, err); }
};

const getStudent = async (req, res) => {
  try {
    const student = await prisma.student.findFirst({
      where: { id: req.params.id, schoolId: req.user.schoolId },
      include: { grade: true },
    });
    if (!student) return res.status(404).json({ error: 'Estudiante no encontrado' });
    res.json(student);
  } catch (err) { serverError(res, err); }
};

const getStudentStats = async (req, res) => {
  try {
    const { id } = req.params;
    if (!(await ownStudent(id, req.user.schoolId))) return res.status(404).json({ error: 'Estudiante no encontrado' });
    const year = parseInt(req.query.year) || schoolParts().year;
    const startOfYear = new Date(Date.UTC(year, 0, 1));
    const endOfYear = new Date(Date.UTC(year + 1, 0, 1));
    const attendances = await prisma.attendance.findMany({
      where: { studentId: id, date: { gte: startOfYear, lt: endOfYear } },
      include: { reader: { select: { id: true, name: true, location: true } } },
      orderBy: { date: 'desc' },
    });
    const present = attendances.filter(a => a.status === 'PRESENT').length;
    const late = attendances.filter(a => a.status === 'LATE').length;
    const absent = attendances.filter(a => a.status === 'ABSENT').length;
    const excused = attendances.filter(a => a.status === 'EXCUSED').length;
    const total = attendances.length;
    const rate = total > 0 ? Math.round(((present + late) / total) * 100) : 0;
    res.json({ total, present, late, absent, excused, rate, attendances });
  } catch (err) { serverError(res, err); }
};

const createStudent = async (req, res) => {
  try {
    const { data, error } = studentData(req.body || {}, { partial: false });
    if (error) return res.status(400).json({ error });
    if (!(await ownGrade(data.gradeId, req.user.schoolId))) return res.status(400).json({ error: 'Grado invalido' });
    if (!data.rfidUid) delete data.rfidUid;
    const student = await prisma.student.create({ data: { ...data, schoolId: req.user.schoolId }, include: { grade: true } });
    res.status(201).json(student);
  } catch (err) {
    if (duplicate(err)) return res.status(409).json({ error: 'Ya existe un estudiante con ese codigo o tarjeta' });
    serverError(res, err);
  }
};

const updateStudent = async (req, res) => {
  try {
    const { data, error } = studentData(req.body || {}, { partial: true });
    if (error) return res.status(400).json({ error });
    const st = await ownStudent(req.params.id, req.user.schoolId, { id: true, rfidUid: true, isActive: true });
    if (!st) return res.status(404).json({ error: 'Estudiante no encontrado' });
    if (data.gradeId !== undefined && !(await ownGrade(data.gradeId, req.user.schoolId))) {
      return res.status(400).json({ error: 'Grado invalido' });
    }
    // El formulario de edicion manda siempre la tarjeta. Si no cambio, no se toca: antes cada edicion
    // (un telefono, un apellido) movia rfidAssignedAt a "ahora" y las lecturas offline anteriores se
    // rechazaban como CARD_REASSIGNED (el estudiante quedaba ausente).
    if (data.rfidUid !== undefined && (data.rfidUid || null) === (st.rfidUid || null)) {
      delete data.rfidUid; delete data.rfidAssignedAt;
    }
    const cardChanged = data.rfidUid !== undefined;
    if (cardChanged && data.rfidUid && (data.isActive === false || (data.isActive === undefined && !st.isActive))) {
      return res.status(409).json({ error: 'No se puede asignar tarjeta a un estudiante inactivo', code: 'INACTIVE_STUDENT' });
    }
    // Una tarjeta nueva entra desbloqueada (igual que en PATCH /:id/rfid).
    if (cardChanged) data.rfidBlocked = false;
    // Desactivar desde el formulario libera la tarjeta, igual que el boton Desactivar.
    const deactivating = data.isActive === false && st.isActive;
    if (deactivating && st.rfidUid && !cardChanged) Object.assign(data, { rfidUid: null, rfidAssignedAt: null, rfidBlocked: false });
    const student = await prisma.student.update({ where: { id: st.id }, data, include: { grade: true } });
    if (cardChanged) {
      await writeAudit(req.user.schoolId, 'Student', st.id, data.rfidUid ? 'CARD_ASSIGN' : 'CARD_UNLINK', req.user, { rfidUid: data.rfidUid || null, previousCard: st.rfidUid || null, manual: true });
    }
    if (deactivating) {
      await writeAudit(req.user.schoolId, 'Student', st.id, 'DEACTIVATE', req.user, { releasedCard: (!cardChanged && st.rfidUid) || null });
      if (st.rfidUid && !cardChanged) await writeAudit(req.user.schoolId, 'Student', st.id, 'CARD_RELEASE', req.user, { rfidUid: st.rfidUid });
    }
    res.json(student);
  } catch (err) {
    if (duplicate(err)) return res.status(409).json({ error: 'Ya existe un estudiante con ese codigo o tarjeta' });
    serverError(res, err);
  }
};

const assignRfid = async (req, res) => {
  try {
    const { rfidUid } = req.body || {};
    if (rfidUid != null && (typeof rfidUid !== 'string' || rfidUid.length > 64)) return res.status(400).json({ error: 'rfidUid invalido' });
    const u = rfidUid == null ? null : (normalizeUid(rfidUid) || null);
    if (u && !isValidUid(u)) return res.status(400).json({ error: 'UID invalido: debe ser hexadecimal de 8, 14 o 20 caracteres (ej. D0CB8A5F)', code: 'INVALID_UID' });
    const st = await ownStudent(req.params.id, req.user.schoolId, { id: true, rfidUid: true, isActive: true });
    if (!st) return res.status(404).json({ error: 'Estudiante no encontrado' });
    if (u && !st.isActive) return res.status(409).json({ error: 'No se puede asignar tarjeta a un estudiante inactivo', code: 'INACTIVE_STUDENT' });
    if (u && u === st.rfidUid) return res.json(await prisma.student.findUnique({ where: { id: st.id } }));
    const student = await prisma.student.update({
      where: { id: st.id },
      data: { rfidUid: u, rfidAssignedAt: u ? new Date() : null, rfidBlocked: false },
    });
    await writeAudit(req.user.schoolId, 'Student', st.id, u ? 'CARD_ASSIGN' : 'CARD_UNLINK', req.user, { rfidUid: u, previousCard: st.rfidUid || null, manual: true });
    res.json(student);
  } catch (err) {
    if (duplicate(err)) return res.status(409).json({ error: 'Esa tarjeta ya esta asignada a otro estudiante', code: 'CARD_IN_USE' });
    serverError(res, err);
  }
};

// Historial de tarjetas del estudiante: asignaciones, reemplazos, bloqueos y tarjetas que le quitaron.
const CARD_ACTIONS = ['CARD_LINK', 'CARD_ASSIGN', 'CARD_UNLINK', 'CARD_BLOCK', 'CARD_UNBLOCK', 'CARD_RELEASE', 'IMPORT_CARD'];
const cardHistory = async (req, res) => {
  try {
    const st = await ownStudent(req.params.id, req.user.schoolId, { id: true, rfidUid: true, rfidAssignedAt: true, rfidBlocked: true });
    if (!st) return res.status(404).json({ error: 'Estudiante no encontrado' });
    const rows = (await prisma.auditLog.findMany({
      where: {
        schoolId: req.user.schoolId, entity: 'Student',
        OR: [
          { entityId: st.id, action: { in: CARD_ACTIONS } },
          { action: 'CARD_LINK', details: { path: ['takenFrom'], equals: st.id } },
        ],
      },
      orderBy: { createdAt: 'desc' },
      take: 100,
    })) || [];
    const events = rows.map(r => {
      const d = r.details || {};
      const takenFromHere = r.entityId !== st.id;
      return {
        id: r.id, at: r.createdAt, by: r.userName || null,
        action: takenFromHere ? 'CARD_TAKEN' : r.action,
        rfidUid: d.rfidUid || null, previousCard: takenFromHere ? null : (d.previousCard || null),
        readerId: d.readerId || null, manual: Boolean(d.manual),
      };
    });
    res.json({ current: { rfidUid: st.rfidUid, assignedAt: st.rfidAssignedAt, blocked: st.rfidBlocked }, events });
  } catch (err) { serverError(res, err); }
};

// Desactivar: el estudiante deja de pertenecer al colegio. Se conserva su historial y se LIBERA su
// tarjeta (antes quedaba "bloqueada" a un estudiante inactivo y el lector la rechazaba).
const deleteStudent = async (req, res) => {
  try {
    const st = await ownStudent(req.params.id, req.user.schoolId, { id: true, rfidUid: true, isActive: true });
    if (!st) return res.status(404).json({ error: 'Estudiante no encontrado' });
    // cardAction=block conserva la tarjeta asignada pero bloqueada (no se puede reutilizar ni marcar).
    const keepBlocked = req.query.cardAction === 'block' && Boolean(st.rfidUid);
    await prisma.student.update({
      where: { id: st.id },
      data: keepBlocked ? { isActive: false, rfidBlocked: true } : { isActive: false, rfidUid: null, rfidAssignedAt: null, rfidBlocked: false },
    });
    await writeAudit(req.user.schoolId, 'Student', st.id, 'DEACTIVATE', req.user, { releasedCard: keepBlocked ? null : (st.rfidUid || null), blockedCard: keepBlocked ? st.rfidUid : null });
    if (st.rfidUid) await writeAudit(req.user.schoolId, 'Student', st.id, keepBlocked ? 'CARD_BLOCK' : 'CARD_RELEASE', req.user, { rfidUid: st.rfidUid });
    res.json({ message: 'Estudiante desactivado', releasedCard: keepBlocked ? null : (st.rfidUid || null), blockedCard: keepBlocked ? st.rfidUid : null });
  } catch (err) { serverError(res, err); }
};

const countRelated = (id) => Promise.all([
  prisma.attendance.count({ where: { studentId: id } }),
  prisma.excuse.count({ where: { studentId: id } }),
  prisma.bulkAttendanceRecord.count({ where: { studentId: id } }),
  prisma.activityAttendance.count({ where: { studentId: id } }),
]);

// Vista previa de la eliminacion permanente: que se borraria exactamente.
const deletePreview = async (req, res) => {
  try {
    const st = await prisma.student.findFirst({
      where: { id: req.params.id, schoolId: req.user.schoolId },
      include: { grade: true },
    });
    if (!st) return res.status(404).json({ error: 'Estudiante no encontrado' });
    const [attendances, excuses, bulkRecords, activityRecords] = await countRelated(st.id);
    res.json({
      id: st.id, name: `${st.firstName} ${st.lastName}`, studentCode: st.studentCode,
      grade: st.grade ? `${st.grade.name} ${st.grade.section}` : null, isActive: st.isActive, rfidUid: st.rfidUid || null,
      counts: { attendances, excuses, bulkRecords, activityRecords },
    });
  } catch (err) { serverError(res, err); }
};

// Eliminar permanentemente (pruebas, errores de registro, eliminaciones autorizadas). Exige escribir el
// codigo del estudiante y se hace en UNA transaccion: o se borra todo o no se borra nada.
const deletePermanent = async (req, res) => {
  try {
    const st = await ownStudent(req.params.id, req.user.schoolId, { id: true, studentCode: true, firstName: true, lastName: true, rfidUid: true });
    if (!st) return res.status(404).json({ error: 'Estudiante no encontrado' });
    const { confirmCode, acknowledgeRecords } = req.body || {};
    if (typeof confirmCode !== 'string' || confirmCode.trim() !== st.studentCode) {
      return res.status(400).json({ error: 'Escribe el codigo del estudiante para confirmar', code: 'CONFIRM_REQUIRED' });
    }
    const [attendances, excuses, bulkRecords, activityRecords] = await countRelated(st.id);
    // Con historial de asistencia real hace falta reconocerlo de forma explicita.
    if ((attendances || excuses) && acknowledgeRecords !== true) {
      return res.status(409).json({ error: 'El estudiante tiene registros; confirma que deseas borrarlos', code: 'HAS_RECORDS', counts: { attendances, excuses, bulkRecords, activityRecords } });
    }
    await prisma.$transaction([
      prisma.excuseAudit.deleteMany({ where: { excuse: { studentId: st.id } } }),
      prisma.excuse.deleteMany({ where: { studentId: st.id } }),
      // Family: se quitan sus vinculos y avisos; las cuentas de los encargados se conservan (pueden tener otros hijos).
      prisma.guardianStudent.deleteMany({ where: { studentId: st.id } }),
      prisma.familyNotification.deleteMany({ where: { studentId: st.id } }),
      prisma.bulkAttendanceRecord.deleteMany({ where: { studentId: st.id } }),
      prisma.activityAttendance.deleteMany({ where: { studentId: st.id } }),
      prisma.attendance.deleteMany({ where: { studentId: st.id } }),
      prisma.student.delete({ where: { id: st.id } }),
    ]);
    await writeAudit(req.user.schoolId, 'Student', st.id, 'DELETE_PERMANENT', req.user, {
      studentCode: st.studentCode, name: `${st.firstName} ${st.lastName}`, releasedCard: st.rfidUid || null, counts: { attendances, excuses, bulkRecords, activityRecords },
    });
    res.json({ message: 'Estudiante eliminado permanentemente', releasedCard: st.rfidUid || null, counts: { attendances, excuses, bulkRecords, activityRecords } });
  } catch (err) { serverError(res, err); }
};

// Bloquear o desbloquear la tarjeta (tarjeta perdida o en investigacion) sin desvincularla.
const blockRfid = async (req, res) => {
  try {
    const { blocked } = req.body || {};
    if (typeof blocked !== 'boolean') return res.status(400).json({ error: 'blocked debe ser true o false' });
    const st = await ownStudent(req.params.id, req.user.schoolId, { id: true, rfidUid: true });
    if (!st) return res.status(404).json({ error: 'Estudiante no encontrado' });
    if (!st.rfidUid) return res.status(409).json({ error: 'El estudiante no tiene tarjeta asignada' });
    const student = await prisma.student.update({ where: { id: st.id }, data: { rfidBlocked: blocked } });
    await writeAudit(req.user.schoolId, 'Student', st.id, blocked ? 'CARD_BLOCK' : 'CARD_UNBLOCK', req.user, { rfidUid: st.rfidUid });
    res.json(student);
  } catch (err) { serverError(res, err); }
};

module.exports = { cardHistory, blockRfid, getStudents, getStudent, getStudentStats, createStudent, updateStudent, assignRfid, deleteStudent, deletePreview, deletePermanent };
