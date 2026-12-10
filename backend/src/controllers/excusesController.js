const prisma = require('../lib/prisma');
const { serverError } = require('../lib/errors');
const { ownStudent } = require('../lib/tenant');
const { parseDateParam, schoolDate } = require('../lib/time');
const { loadExceptions, studentCtx, schoolDaysFor, DAY_MS } = require('../lib/calendar');
const notify = require('../lib/notify');

const TYPES = ['MEDICAL', 'FAMILY', 'OFFICIAL', 'OTHER'];
const STATUSES = ['PENDING', 'APPROVED', 'REJECTED', 'NEEDS_INFO'];
const MAX_RANGE_DAYS = 60;
const MAX_PAGE_SIZE = 100;

// Solo lo necesario del estudiante: la tabla de excusas no debe arrastrar correo, telefono, etc.
const STUDENT_SELECT = {
  id: true, studentCode: true, firstName: true, lastName: true, isActive: true,
  grade: { select: { id: true, name: true, section: true } },
};

const actor = (u) => ({ userId: u.id, userName: u.firstName || u.email });
const audit = (excuseId, action, user, details) =>
  prisma.excuseAudit.create({ data: { excuseId, action, ...actor(user), details: details ?? undefined } });

// Fecha de ausencia que se muestra: la de la excusa; en las antiguas (sin rango) la de registro.
const withPeriod = (e) => ({
  ...e,
  absenceFrom: e.dateFrom || e.createdAt,
  absenceTo: e.dateTo || e.dateFrom || e.createdAt,
});

function parseList(query, schoolId) {
  const { q, grade, section, type, status, studentId, from, to } = query;
  const page = Math.max(1, parseInt(query.page, 10) || 1);
  const pageSize = Math.min(MAX_PAGE_SIZE, Math.max(1, parseInt(query.pageSize, 10) || 25));
  if (type && !TYPES.includes(type)) return { error: 'Tipo de excusa invalido' };
  if (status && !STATUSES.includes(status)) return { error: 'Estado invalido' };
  const f = from ? parseDateParam(from) : null;
  const t = to ? parseDateParam(to) : null;
  if ((from && !f) || (to && !t)) return { error: 'Fecha invalida (usa AAAA-MM-DD)' };
  if (f && t && f > t) return { error: 'El rango de fechas es invalido' };

  const student = { schoolId };
  if (grade || section) {
    student.grade = { ...(grade && { name: String(grade) }), ...(section && { section: String(section) }) };
  }
  // Cada palabra de la busqueda debe aparecer en nombre, apellido o codigo ("andrea lopez").
  const terms = String(q || '').trim().split(/\s+/).filter(Boolean).slice(0, 5);
  if (terms.length) {
    student.AND = terms.map(w => ({
      OR: [
        { firstName: { contains: w, mode: 'insensitive' } },
        { lastName: { contains: w, mode: 'insensitive' } },
        { studentCode: { contains: w, mode: 'insensitive' } },
      ],
    }));
  }

  const where = {
    deletedAt: null,
    student,
    ...(type && { type }),
    ...(status && { status }),
    ...(studentId && { studentId: String(studentId) }),
  };
  if (f || t) {
    const lo = f || new Date(Date.UTC(1970, 0, 1));
    const hi = t || new Date(Date.UTC(2100, 0, 1));
    // Hay solape si el rango de la excusa toca [lo, hi]; las antiguas (sin rango) usan createdAt.
    where.OR = [
      { dateFrom: { lte: hi }, dateTo: { gte: lo } },
      { dateFrom: null, createdAt: { gte: lo, lt: new Date(hi.getTime() + DAY_MS) } },
    ];
  }
  return { where, page, pageSize };
}

const getExcuses = async (req, res) => {
  try {
    const parsed = parseList(req.query, req.user.schoolId);
    if (parsed.error) return res.status(400).json({ error: parsed.error });
    const { where, page, pageSize } = parsed;
    const [total, rows] = await Promise.all([
      prisma.excuse.count({ where }),
      prisma.excuse.findMany({
        where,
        select: {
          id: true, reason: true, description: true, type: true, status: true, studentId: true,
          dateFrom: true, dateTo: true, createdBy: true, approvedBy: true, reviewedAt: true,
          reviewNote: true, createdAt: true, student: { select: STUDENT_SELECT },
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
    ]);
    res.json({ items: rows.map(withPeriod), total, page, pageSize, pages: Math.max(1, Math.ceil(total / pageSize)) });
  } catch (err) { serverError(res, err); }
};

const getExcuse = async (req, res) => {
  try {
    const excuse = await prisma.excuse.findFirst({
      where: { id: req.params.id, deletedAt: null, student: { schoolId: req.user.schoolId } },
      include: { student: { select: STUDENT_SELECT }, audits: { orderBy: { createdAt: 'asc' } } },
    });
    if (!excuse) return res.status(404).json({ error: 'Excusa no encontrada' });
    res.json(withPeriod(excuse));
  } catch (err) { serverError(res, err); }
};

// Valida y normaliza el cuerpo de crear/editar. Devuelve { data } o { error }.
function excuseData(body, { partial }) {
  const out = {};
  const { reason, description, type, dateFrom, dateTo } = body || {};
  if (reason !== undefined || !partial) {
    if (typeof reason !== 'string' || !reason.trim()) return { error: 'El motivo es requerido' };
    if (reason.length > 200) return { error: 'El motivo es demasiado largo' };
    out.reason = reason.trim();
  }
  if (description !== undefined) {
    if (description !== null && typeof description !== 'string') return { error: 'Descripcion invalida' };
    if (description && description.length > 2000) return { error: 'La descripcion es demasiado larga' };
    out.description = description ? description.trim() : null;
  }
  if (type !== undefined) {
    if (!TYPES.includes(type)) return { error: 'Tipo de excusa invalido' };
    out.type = type;
  }
  if (dateFrom !== undefined || dateTo !== undefined || !partial) {
    const from = dateFrom ? parseDateParam(dateFrom) : (partial ? null : schoolDate());
    if (!from) return { error: 'Fecha de inicio invalida (usa AAAA-MM-DD)' };
    const to = dateTo ? parseDateParam(dateTo) : from;
    if (!to) return { error: 'Fecha final invalida (usa AAAA-MM-DD)' };
    if (to < from) return { error: 'La fecha final no puede ser anterior a la inicial' };
    if ((to - from) / DAY_MS + 1 > MAX_RANGE_DAYS) return { error: `El rango no puede superar ${MAX_RANGE_DAYS} dias` };
    out.dateFrom = from;
    out.dateTo = to;
  }
  return { data: out };
}

const createExcuse = async (req, res) => {
  try {
    const { studentId } = req.body || {};
    if (typeof studentId !== 'string' || !(await ownStudent(studentId, req.user.schoolId))) {
      return res.status(404).json({ error: 'Estudiante no encontrado' });
    }
    const { data, error } = excuseData(req.body, { partial: false });
    if (error) return res.status(400).json({ error });
    const { userId, userName } = actor(req.user);
    const excuse = await prisma.excuse.create({
      data: { type: 'OTHER', ...data, studentId, status: 'PENDING', createdBy: userName, createdById: userId },
      include: { student: { select: STUDENT_SELECT } },
    });
    await audit(excuse.id, 'CREATED', req.user, { dateFrom: data.dateFrom.toISOString().slice(0, 10), dateTo: data.dateTo.toISOString().slice(0, 10), type: excuse.type });
    res.status(201).json(withPeriod(excuse));
  } catch (err) { serverError(res, err); }
};

// Excusa del colegio del usuario y no dada de baja, o null.
const findOwn = (id, schoolId) => prisma.excuse.findFirst({
  where: { id, deletedAt: null, student: { schoolId } },
});

const updateExcuse = async (req, res) => {
  try {
    const current = await findOwn(req.params.id, req.user.schoolId);
    if (!current) return res.status(404).json({ error: 'Excusa no encontrada' });
    if (current.status !== 'PENDING') return res.status(409).json({ error: 'Solo se pueden modificar excusas pendientes' });
    const { data, error } = excuseData(req.body, { partial: true });
    if (error) return res.status(400).json({ error });
    const excuse = await prisma.excuse.update({
      where: { id: current.id }, data,
      include: { student: { select: STUDENT_SELECT } },
    });
    await audit(current.id, 'UPDATED', req.user, { changed: Object.keys(data) });
    res.json(withPeriod(excuse));
  } catch (err) { serverError(res, err); }
};

// Al aprobar, los dias lectivos cubiertos (hasta hoy) sin registro o marcados ausente pasan a
// EXCUSADO, igual que antes. No se tocan los dias con presente/tarde ya registrados.
async function applyApproval(excuse, schoolId) {
  const from = excuse.dateFrom || schoolDate(excuse.createdAt);
  const to = excuse.dateTo || from;
  // El calendario puede cerrar el dia solo para el grado/seccion de este estudiante.
  const student = await prisma.student.findUnique({ where: { id: excuse.studentId }, select: { id: true, gradeId: true, grade: { select: { id: true, name: true } } } });
  const exceptions = await loadExceptions(schoolId, from, to);
  const days = schoolDaysFor(studentCtx(student || { id: excuse.studentId }), from, to, exceptions);
  let applied = 0;
  for (const date of days) {
    const key = { studentId_date: { studentId: excuse.studentId, date } };
    const existing = await prisma.attendance.findUnique({ where: key });
    if (!existing) {
      await prisma.attendance.create({ data: { date, status: 'EXCUSED', isManual: true, source: 'CORRECTION', studentId: excuse.studentId } });
      applied++;
    } else if (existing.status === 'ABSENT') {
      await prisma.attendance.update({ where: { id: existing.id }, data: { status: 'EXCUSED', isManual: true, source: 'CORRECTION' } });
      applied++;
    }
  }
  return applied;
}

const review = (decision) => async (req, res) => {
  try {
    const current = await findOwn(req.params.id, req.user.schoolId);
    if (!current) return res.status(404).json({ error: 'Excusa no encontrada' });
    // Una solicitud en "requiere informacion" tambien se puede decidir sin esperar la respuesta.
    if (!['PENDING', 'NEEDS_INFO'].includes(current.status)) return res.status(409).json({ error: 'La excusa ya fue revisada' });
    const note = req.body && req.body.note;
    if (note != null && (typeof note !== 'string' || note.length > 500)) return res.status(400).json({ error: 'Nota invalida' });
    if (decision === 'REJECTED' && !(note && note.trim())) return res.status(400).json({ error: 'Indica el motivo del rechazo' });

    const { userName } = actor(req.user);
    // updateMany con estado PENDING evita que dos revisiones simultaneas se pisen.
    const { count } = await prisma.excuse.updateMany({
      where: { id: current.id, status: { in: ['PENDING', 'NEEDS_INFO'] } },
      data: { status: decision, approvedBy: userName, reviewedAt: new Date(), reviewNote: note ? note.trim() : null },
    });
    if (!count) return res.status(409).json({ error: 'La excusa ya fue revisada' });

    let applied = 0;
    if (decision === 'APPROVED') applied = await applyApproval(current, req.user.schoolId);
    await audit(current.id, decision === 'APPROVED' ? 'APPROVED' : 'REJECTED', req.user, { note: note || null, attendancesUpdated: applied });
    const excuse = await prisma.excuse.findFirst({
      where: { id: current.id }, include: { student: { select: STUDENT_SELECT } },
    });
    notifyFamily(req.user.schoolId, current, decision === 'APPROVED' ? 'EXCUSE_APPROVED' : 'EXCUSE_REJECTED', note);
    res.json(withPeriod(excuse));
  } catch (err) { serverError(res, err); }
};

// Aviso a los encargados (ATTENDVO Family) cuando Coordinacion decide o pide informacion.
// No bloquea la respuesta; si el modulo esta apagado no hace nada.
const FAMILY_TEXT = {
  EXCUSE_APPROVED: (n) => `Coordinación aprobó la excusa de ${n}.`,
  EXCUSE_REJECTED: (n, note) => `Coordinación no aprobó la excusa de ${n}.${note ? ` Motivo: ${note}` : ''}`,
  EXCUSE_NEEDS_INFO: (n, note) => `Coordinación necesita más información sobre la excusa de ${n}: ${note}`,
};
function notifyFamily(schoolId, excuse, event, note) {
  setImmediate(async () => {
    try {
      const st = await prisma.student.findUnique({ where: { id: excuse.studentId }, select: { firstName: true } });
      await notify.enqueue({ schoolId, studentId: excuse.studentId, event, key: `${excuse.id}:${Date.now()}`, body: FAMILY_TEXT[event]((st && st.firstName) || 'tu hijo', note ? String(note).trim().slice(0, 300) : '') });
    } catch (e) { console.error('[family] aviso de excusa', e.message); }
  });
}

// Coordinacion pide mas informacion al encargado. La asistencia oficial no cambia.
const requestInfo = async (req, res) => {
  try {
    const current = await findOwn(req.params.id, req.user.schoolId);
    if (!current) return res.status(404).json({ error: 'Excusa no encontrada' });
    if (current.status !== 'PENDING') return res.status(409).json({ error: 'Solo se puede pedir informacion de una excusa pendiente' });
    const note = req.body && req.body.note;
    if (typeof note !== 'string' || !note.trim() || note.length > 500) return res.status(400).json({ error: 'Escribe que informacion necesitas' });
    const { userName } = actor(req.user);
    const { count } = await prisma.excuse.updateMany({
      where: { id: current.id, status: 'PENDING' },
      data: { status: 'NEEDS_INFO', approvedBy: userName, reviewedAt: new Date(), reviewNote: note.trim() },
    });
    if (!count) return res.status(409).json({ error: 'La excusa ya cambio de estado' });
    await audit(current.id, 'INFO_REQUESTED', req.user, { note: note.trim() });
    notifyFamily(req.user.schoolId, current, 'EXCUSE_NEEDS_INFO', note);
    const excuse = await prisma.excuse.findFirst({ where: { id: current.id }, include: { student: { select: STUDENT_SELECT } } });
    res.json(withPeriod(excuse));
  } catch (err) { serverError(res, err); }
};

// Baja logica: la fila y su historial se conservan. Una excusa aprobada ya modifico
// asistencias, por eso no se puede dar de baja (se necesitaria revertirlas con criterio).
const deleteExcuse = async (req, res) => {
  try {
    const current = await findOwn(req.params.id, req.user.schoolId);
    if (!current) return res.status(404).json({ error: 'Excusa no encontrada' });
    if (current.status === 'APPROVED') return res.status(409).json({ error: 'Una excusa aprobada no se puede eliminar' });
    const { userName } = actor(req.user);
    await prisma.excuse.update({ where: { id: current.id }, data: { deletedAt: new Date(), deletedBy: userName } });
    await audit(current.id, 'DELETED', req.user, { status: current.status });
    res.json({ message: 'Excusa eliminada' });
  } catch (err) { serverError(res, err); }
};

module.exports = {
  getExcuses, getExcuse, createExcuse, updateExcuse,
  approveExcuse: review('APPROVED'), rejectExcuse: review('REJECTED'), requestInfo, deleteExcuse,
  parseList,
};
