// Registro masivo de asistencia: borrador -> confirmacion -> (reversion). Ver docs/DATABASE.md.
//
// Reglas que este modulo garantiza:
//  - Abrir la pantalla o crear un borrador NO escribe asistencia. Solo CONFIRMAR escribe.
//  - Confirmar es una sola transaccion e idempotente (confirmar dos veces no duplica nada).
//  - Nunca inventa horas de ingreso (checkInTime queda nulo en lo que crea) ni envia avisos de
//    "ingreso" a padres: no emite eventos de socket ni notificaciones.
//  - Registro oficial vs actividad independiente: una actividad con asistencia propia escribe en
//    ActivityAttendance y NO toca la asistencia escolar oficial.
//  - No se borra ningun registro RFID original; las sobrescrituras guardan el estado anterior.
const prisma = require('../lib/prisma');
const { serverError } = require('../lib/errors');
const { parseDateParam, schoolDate } = require('../lib/time');
const { parseScope, scopeStudentWhere } = require('../lib/scope');
const { writeAudit } = require('../lib/audit');
const { loadExceptions, studentCtx, iso } = require('../lib/calendar');
const { makeResolver } = require('../lib/calendarRules');
const { sourceOf } = require('../lib/source');
const X = require('../lib/activityExcel');

const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const send = async (res, wb, filename) => {
  res.setHeader('Content-Type', XLSX_MIME);
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.end(Buffer.from(await wb.xlsx.writeBuffer()));
};

const STATUSES = ['PRESENT', 'LATE', 'ABSENT', 'EXCUSED'];
const METHODS = ['EXCEPTION', 'SELECTION'];
const MAX_OVERRIDES = 5000;
const MAX_PAGE = 100;
const POLICIES = ['KEEP', 'OVERWRITE'];

const scopeBody = (batch) => {
  const key = { GRADES: 'gradeNames', SECTIONS: 'gradeIds', STUDENTS: 'studentIds' }[batch.scope];
  if (!key) return { scope: 'SCHOOL' };
  const f = { GRADES: 'gradeName', SECTIONS: 'gradeId', STUDENTS: 'studentId' }[batch.scope];
  return { scope: batch.scope, [key]: (batch.scopeData || []).map(x => x[f]) };
};

// Actividad (excepcion de calendario) vinculada, validada para el colegio y la fecha.
async function loadActivity(schoolId, exceptionId, date) {
  if (!exceptionId) return { activity: null };
  const e = await prisma.calendarException.findFirst({ where: { id: exceptionId, schoolId, deletedAt: null }, include: { scopes: true } });
  if (!e) return { error: 'La actividad no existe', status: 404 };
  if (date < e.dateFrom || date > e.dateTo) return { error: 'La fecha no esta dentro de las fechas de la actividad' };
  return { activity: e };
}

/**
 * Plan de un lote: a quien se registra, con que estado, y que choca con registros existentes.
 * Es la misma funcion para la vista previa y para confirmar, asi lo que se ve es lo que se guarda.
 */
async function buildPlan(batch, schoolId) {
  const { activity, error, status } = await loadActivity(schoolId, batch.exceptionId, batch.date);
  if (error) return { error, status };
  const target = activity && activity.separateAttendance ? 'ACTIVITY' : 'OFFICIAL';
  const scopes = batch.scopeData || [];
  const where = scopeStudentWhere(schoolId, batch.scope, scopes);
  const finalWhere = activity && activity.scope !== 'SCHOOL'
    ? { AND: [where, scopeStudentWhere(schoolId, activity.scope, activity.scopes || [])] } : where;
  let students = await prisma.student.findMany({
    where: finalWhere,
    select: { id: true, studentCode: true, firstName: true, lastName: true, gradeId: true, grade: { select: { id: true, name: true, section: true } } },
  });
  students = students || [];

  let excludedByCalendar = [];
  if (target === 'OFFICIAL') {
    const resolve = makeResolver(await loadExceptions(schoolId, batch.date, batch.date));
    const key = iso(batch.date);
    excludedByCalendar = students.filter(s => !resolve(key, studentCtx(s)).counts);
    const ex = new Set(excludedByCalendar.map(s => s.id));
    students = students.filter(s => !ex.has(s.id));
  }
  const ids = students.map(s => s.id);
  const overrides = batch.overrides || {};
  const known = new Set(ids);
  const ignoredOverrides = Object.keys(overrides).filter(id => !known.has(id)).length;

  const existingRows = !ids.length ? [] : target === 'OFFICIAL'
    ? await prisma.attendance.findMany({ where: { date: batch.date, studentId: { in: ids } } })
    : await prisma.activityAttendance.findMany({ where: { exceptionId: batch.exceptionId, date: batch.date, studentId: { in: ids } } });
  const existing = new Map((existingRows || []).map(a => [a.studentId, a]));

  const rows = [];
  for (const s of students) {
    const st = overrides[s.id] || batch.defaultStatus;
    if (!st) continue; // sin estado: no se registra (p. ej. actividad opcional: no se penaliza a quien no participo)
    const ex = existing.get(s.id) || null;
    rows.push({ student: s, status: st, existing: ex, conflict: Boolean(ex && ex.status !== st), unchanged: Boolean(ex && ex.status === st) });
  }
  const counts = { PRESENT: 0, LATE: 0, ABSENT: 0, EXCUSED: 0 };
  for (const r of rows) counts[r.status]++;
  const conflicts = rows.filter(r => r.conflict);
  return { target, activity, rows, counts, conflicts, eligible: students.length, notRecorded: students.length - rows.length, excludedByCalendar, ignoredOverrides };
}

const summary = (plan) => {
  const total = plan.rows.length;
  const attended = plan.counts.PRESENT + plan.counts.LATE;
  return {
    target: plan.target, eligible: plan.eligible, recorded: total, notRecorded: plan.notRecorded,
    counts: plan.counts, excludedByCalendar: plan.excludedByCalendar.length, ignoredOverrides: plan.ignoredOverrides,
    // Misma convencion que los reportes: los justificados no cuentan en el porcentaje.
    rate: total - plan.counts.EXCUSED > 0 ? Math.round((attended / (total - plan.counts.EXCUSED)) * 1000) / 10 : null,
    conflicts: plan.conflicts.length,
    conflictSample: plan.conflicts.slice(0, 50).map(c => ({
      studentId: c.student.id, code: c.student.studentCode, name: `${c.student.lastName}, ${c.student.firstName}`,
      existingStatus: c.existing.status, existingSource: sourceOf(c.existing), newStatus: c.status,
    })),
  };
};

// ---------- Validacion del cuerpo ----------
async function parseBatchBody(body, schoolId, { partial = false } = {}) {
  const b = body || {};
  const out = {};
  if (!partial || b.name !== undefined) {
    const name = typeof b.name === 'string' ? b.name.trim() : '';
    if (!name || name.length > 100) return { error: 'Nombre requerido (max 100 caracteres)' };
    out.name = name;
  }
  if (!partial || b.exceptionId !== undefined) out.exceptionId = b.exceptionId || null;
  if (out.exceptionId !== null && out.exceptionId !== undefined && typeof out.exceptionId !== 'string') return { error: 'Actividad invalida' };
  if (!partial || b.date !== undefined) {
    const date = parseDateParam(b.date);
    if (!date) return { error: 'Fecha invalida (usa AAAA-MM-DD)' };
    if (date > schoolDate()) return { error: 'No se puede registrar asistencia de fechas futuras' };
    out.date = date;
  }
  if (!partial || b.method !== undefined) {
    out.method = b.method || 'EXCEPTION';
    if (!METHODS.includes(out.method)) return { error: 'Metodo invalido' };
  }
  if (!partial || b.defaultStatus !== undefined) {
    const d = b.defaultStatus === undefined ? 'PRESENT' : b.defaultStatus;
    if (d !== null && !STATUSES.includes(d)) return { error: 'Estado por defecto invalido' };
    out.defaultStatus = d;
  }
  if (!partial || b.overrides !== undefined) {
    const ov = b.overrides || {};
    if (typeof ov !== 'object' || Array.isArray(ov)) return { error: 'overrides invalido' };
    const keys = Object.keys(ov);
    if (keys.length > MAX_OVERRIDES) return { error: 'Demasiadas excepciones' };
    if (keys.some(k => !STATUSES.includes(ov[k]))) return { error: 'Estado invalido en las excepciones' };
    out.overrides = ov;
  }
  if (!partial || b.reason !== undefined) {
    if (b.reason != null && (typeof b.reason !== 'string' || b.reason.length > 500)) return { error: 'Motivo demasiado largo (max 500)' };
    out.reason = b.reason ? b.reason.trim() : null;
  }
  if (!partial || b.scope !== undefined || b.gradeNames || b.gradeIds || b.studentIds) {
    const sc = await parseScope(b, schoolId);
    if (sc.error) return { error: sc.error };
    out.scope = sc.scope;
    out.scopeData = sc.scopes;
  }
  const method = out.method, d = out.defaultStatus;
  if (method === 'EXCEPTION' && d !== undefined && d !== 'PRESENT') return { error: 'En el registro por excepcion todos parten como presentes' };
  if (method === 'SELECTION' && d !== undefined && d !== 'ABSENT' && d !== null) return { error: 'En el registro por seleccion quien no se marca queda ausente o sin registrar' };
  return { data: out };
}

// Si se indica una actividad y no un alcance, el borrador hereda el de la actividad.
async function withActivityScope(body, schoolId) {
  if (!body.exceptionId || body.scope !== undefined) return body;
  const a = await prisma.calendarException.findFirst({ where: { id: body.exceptionId, schoolId, deletedAt: null }, include: { scopes: true } });
  return a ? { ...body, ...scopeBody(a) } : body;
}

const own = (id, schoolId) => prisma.bulkAttendanceBatch.findFirst({ where: { id, schoolId } });

// ---------- Endpoints ----------
// Estudiantes elegibles (sin guardar nada), para armar el borrador en pantalla.
const eligible = async (req, res) => {
  try {
    const schoolId = req.user.schoolId;
    const body = await withActivityScope({ name: 'x', ...req.body, overrides: {}, defaultStatus: 'PRESENT', method: 'EXCEPTION' }, schoolId);
    const { data, error } = await parseBatchBody(body, schoolId);
    if (error) return res.status(400).json({ error });
    const all = await buildPlan(data, schoolId);
    if (all.error) return res.status(all.status || 400).json({ error: all.error });
    const excused = new Set();
    if (all.rows.length) {
      const ex = await prisma.excuse.findMany({
        where: { deletedAt: null, status: 'APPROVED', dateFrom: { lte: data.date }, dateTo: { gte: data.date }, studentId: { in: all.rows.map(r => r.student.id) } },
        select: { studentId: true },
      });
      (ex || []).forEach(e => excused.add(e.studentId));
    }
    res.json({
      target: all.target,
      activity: all.activity ? { id: all.activity.id, name: all.activity.name, type: all.activity.type, mandatory: all.activity.mandatory } : null,
      excludedByCalendar: all.excludedByCalendar.length,
      students: all.rows.map(r => ({
        id: r.student.id, studentCode: r.student.studentCode, firstName: r.student.firstName, lastName: r.student.lastName,
        grade: r.student.grade.name, section: r.student.grade.section,
        existing: r.existing ? { status: r.existing.status, source: sourceOf(r.existing) } : null,
        excused: excused.has(r.student.id),
      })),
    });
  } catch (err) { serverError(res, err); }
};

const createDraft = async (req, res) => {
  try {
    const schoolId = req.user.schoolId;
    const body = await withActivityScope({ ...req.body }, schoolId);
    const { data, error } = await parseBatchBody(body, schoolId);
    if (error) return res.status(400).json({ error });
    const act = await loadActivity(schoolId, data.exceptionId, data.date);
    if (act.error) return res.status(act.status || 400).json({ error: act.error });
    const key = typeof req.body.idempotencyKey === 'string' && req.body.idempotencyKey.length <= 100 ? req.body.idempotencyKey : null;
    if (key) {
      const prev = await prisma.bulkAttendanceBatch.findFirst({ where: { schoolId, idempotencyKey: key } });
      if (prev) return res.status(200).json(prev); // reintento: mismo borrador
    }
    const row = await prisma.bulkAttendanceBatch.create({
      data: { ...data, schoolId, status: 'DRAFT', idempotencyKey: key, createdBy: req.user.firstName || req.user.email, createdById: req.user.id },
    });
    await writeAudit(schoolId, 'BulkBatch', row.id, 'CREATED', req.user, { name: row.name, date: iso(row.date), method: row.method });
    res.status(201).json(row);
  } catch (err) { serverError(res, err); }
};

const updateDraft = async (req, res) => {
  try {
    const batch = await own(req.params.id, req.user.schoolId);
    if (!batch) return res.status(404).json({ error: 'Registro masivo no encontrado' });
    if (batch.status !== 'DRAFT') return res.status(409).json({ error: 'Solo se puede editar un borrador' });
    const merged = { ...scopeBody(batch), ...req.body };
    const { data, error } = await parseBatchBody({ ...merged, name: merged.name ?? batch.name, date: merged.date ?? iso(batch.date), method: merged.method ?? batch.method, defaultStatus: merged.defaultStatus === undefined ? batch.defaultStatus : merged.defaultStatus, overrides: merged.overrides ?? batch.overrides, reason: merged.reason === undefined ? batch.reason : merged.reason, exceptionId: merged.exceptionId === undefined ? batch.exceptionId : merged.exceptionId }, req.user.schoolId);
    if (error) return res.status(400).json({ error });
    const act = await loadActivity(req.user.schoolId, data.exceptionId, data.date);
    if (act.error) return res.status(act.status || 400).json({ error: act.error });
    const { count } = await prisma.bulkAttendanceBatch.updateMany({ where: { id: batch.id, schoolId: req.user.schoolId, status: 'DRAFT' }, data });
    if (!count) return res.status(409).json({ error: 'El borrador ya no se puede editar' });
    await writeAudit(req.user.schoolId, 'BulkBatch', batch.id, 'DRAFT_SAVED', req.user, { overrides: Object.keys(data.overrides || {}).length });
    res.json(await own(batch.id, req.user.schoolId));
  } catch (err) { serverError(res, err); }
};

const discardDraft = async (req, res) => {
  try {
    const batch = await own(req.params.id, req.user.schoolId);
    if (!batch) return res.status(404).json({ error: 'Registro masivo no encontrado' });
    if (batch.status !== 'DRAFT') return res.status(409).json({ error: 'Solo se puede descartar un borrador (un registro confirmado se revierte)' });
    const { count } = await prisma.bulkAttendanceBatch.deleteMany({ where: { id: batch.id, schoolId: req.user.schoolId, status: 'DRAFT' } });
    if (!count) return res.status(409).json({ error: 'El borrador ya no se puede descartar' });
    await writeAudit(req.user.schoolId, 'BulkBatch', batch.id, 'DISCARDED', req.user, { name: batch.name });
    res.json({ message: 'Borrador descartado' });
  } catch (err) { serverError(res, err); }
};

const list = async (req, res) => {
  try {
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const pageSize = Math.min(MAX_PAGE, Math.max(1, parseInt(req.query.pageSize, 10) || 20));
    const where = { schoolId: req.user.schoolId };
    if (req.query.status) {
      if (!['DRAFT', 'CONFIRMED', 'REVERTED'].includes(req.query.status)) return res.status(400).json({ error: 'Estado invalido' });
      where.status = req.query.status;
    }
    const [items, total] = await Promise.all([
      prisma.bulkAttendanceBatch.findMany({ where, orderBy: { createdAt: 'desc' }, skip: (page - 1) * pageSize, take: pageSize, include: { exception: { select: { id: true, name: true, type: true } } } }),
      prisma.bulkAttendanceBatch.count({ where }),
    ]);
    res.json({ items: items || [], total: total || 0, page, pageSize, pages: Math.max(1, Math.ceil((total || 0) / pageSize)) });
  } catch (err) { serverError(res, err); }
};

const detail = async (req, res) => {
  try {
    const batch = await prisma.bulkAttendanceBatch.findFirst({ where: { id: req.params.id, schoolId: req.user.schoolId }, include: { exception: { select: { id: true, name: true, type: true, mandatory: true, separateAttendance: true } } } });
    if (!batch) return res.status(404).json({ error: 'Registro masivo no encontrado' });
    const audits = await prisma.auditLog.findMany({ where: { schoolId: req.user.schoolId, entity: 'BulkBatch', entityId: batch.id }, orderBy: { createdAt: 'asc' } });
    let result = null;
    if (batch.status !== 'DRAFT') {
      const recs = await prisma.bulkAttendanceRecord.findMany({ where: { batchId: batch.id }, select: { newStatus: true, outcome: true } });
      const counts = { PRESENT: 0, LATE: 0, ABSENT: 0, EXCUSED: 0 }, outcomes = { APPLIED: 0, UNCHANGED: 0, SKIPPED_CONFLICT: 0 };
      for (const r of recs || []) { counts[r.newStatus]++; outcomes[r.outcome] = (outcomes[r.outcome] || 0) + 1; }
      result = { counts, outcomes, total: (recs || []).length };
    }
    res.json({ ...batch, audits: audits || [], result });
  } catch (err) { serverError(res, err); }
};

// Vista previa del borrador: que se guardaria y que choca con lo existente. No escribe.
const preview = async (req, res) => {
  try {
    const batch = await own(req.params.id, req.user.schoolId);
    if (!batch) return res.status(404).json({ error: 'Registro masivo no encontrado' });
    if (batch.status !== 'DRAFT') return res.status(409).json({ error: 'Solo los borradores tienen vista previa' });
    const plan = await buildPlan(batch, req.user.schoolId);
    if (plan.error) return res.status(plan.status || 400).json({ error: plan.error });
    res.json(summary(plan));
  } catch (err) { serverError(res, err); }
};

const confirm = async (req, res) => {
  try {
    const schoolId = req.user.schoolId;
    if (!req.body || req.body.verified !== true) return res.status(400).json({ error: 'Confirma que verificaste la asistencia del grupo' });
    const policy = req.body.conflictPolicy;
    if (policy !== undefined && !POLICIES.includes(policy)) return res.status(400).json({ error: 'Politica de conflictos invalida' });
    const batch = await own(req.params.id, schoolId);
    if (!batch) return res.status(404).json({ error: 'Registro masivo no encontrado' });
    if (batch.status === 'CONFIRMED') return res.json({ alreadyConfirmed: true, batchId: batch.id, status: 'CONFIRMED' }); // idempotente
    if (batch.status !== 'DRAFT') return res.status(409).json({ error: 'Este registro ya fue revertido' });

    const plan = await buildPlan(batch, schoolId);
    if (plan.error) return res.status(plan.status || 400).json({ error: plan.error });
    if (!plan.rows.length) return res.status(400).json({ error: 'No hay estudiantes por registrar' });
    if (plan.conflicts.length && !policy) {
      return res.status(409).json({ error: 'Ya hay asistencias registradas distintas a las del borrador', code: 'CONFLICTS', summary: summary(plan) });
    }
    const user = req.user;
    const userName = user.firstName || user.email;
    let applied = { created: 0, overwritten: 0, kept: 0, unchanged: 0 };

    const claimed = await prisma.$transaction(async (tx) => {
      // Reclamo atomico: solo una confirmacion simultanea gana.
      const { count } = await tx.bulkAttendanceBatch.updateMany({
        where: { id: batch.id, schoolId, status: 'DRAFT' },
        data: { status: 'CONFIRMED', confirmedAt: new Date(), confirmedBy: userName, conflictPolicy: policy || null },
      });
      if (!count) return false;
      const records = [];
      const toCreate = [], toOverwrite = [];
      for (const r of plan.rows) {
        const ex = r.existing;
        const rec = { batchId: batch.id, studentId: r.student.id, newStatus: r.status, hadPrevious: Boolean(ex), previousStatus: ex ? ex.status : null,
          previousCheckIn: ex ? (ex.checkInTime || null) : null, previousSource: ex ? (plan.target === 'OFFICIAL' ? sourceOf(ex) : ex.source) : null, previousManual: ex && plan.target === 'OFFICIAL' ? ex.isManual : null, outcome: 'APPLIED' };
        if (!ex) toCreate.push(r);
        else if (ex.status === r.status) rec.outcome = 'UNCHANGED';
        else if (policy === 'OVERWRITE') toOverwrite.push({ r, ex });
        else rec.outcome = 'SKIPPED_CONFLICT';
        records.push(rec);
      }
      if (plan.target === 'OFFICIAL') {
        if (toCreate.length) {
          // checkInTime queda nulo: un registro masivo no es un ingreso fisico confirmado.
          await tx.attendance.createMany({
            data: toCreate.map(r => ({ date: batch.date, status: r.status, checkInTime: null, isManual: true, source: 'BULK', studentId: r.student.id })),
            skipDuplicates: true,
          });
        }
        for (const { r, ex } of toOverwrite) {
          // La hora de ingreso original (si la hay) se conserva: es evidencia del RFID.
          await tx.attendance.update({ where: { id: ex.id }, data: { status: r.status, isManual: true, source: 'CORRECTION' } });
        }
      } else {
        if (toCreate.length) {
          await tx.activityAttendance.createMany({
            data: toCreate.map(r => ({ exceptionId: batch.exceptionId, studentId: r.student.id, date: batch.date, status: r.status, source: 'BULK', batchId: batch.id })),
            skipDuplicates: true,
          });
        }
        for (const { r, ex } of toOverwrite) {
          await tx.activityAttendance.update({ where: { id: ex.id }, data: { status: r.status, source: 'CORRECTION', batchId: batch.id } });
        }
      }
      await tx.bulkAttendanceRecord.createMany({ data: records });
      applied = {
        created: toCreate.length, overwritten: toOverwrite.length,
        kept: records.filter(x => x.outcome === 'SKIPPED_CONFLICT').length, unchanged: records.filter(x => x.outcome === 'UNCHANGED').length,
      };
      return true;
    }, { timeout: 30000, maxWait: 10000 });

    if (!claimed) {
      const now = await own(batch.id, schoolId);
      if (now && now.status === 'CONFIRMED') return res.json({ alreadyConfirmed: true, batchId: batch.id, status: 'CONFIRMED' });
      return res.status(409).json({ error: 'El borrador ya no esta disponible' });
    }
    const sum = summary(plan);
    await writeAudit(schoolId, 'BulkBatch', batch.id, 'CONFIRMED', user, {
      date: iso(batch.date), target: plan.target, method: batch.method, activity: plan.activity ? plan.activity.name : null,
      counts: plan.counts, applied, conflictPolicy: policy || null, reason: batch.reason,
    });
    res.json({ batchId: batch.id, status: 'CONFIRMED', applied, summary: sum });
  } catch (err) { serverError(res, err); }
};

const revert = async (req, res) => {
  try {
    const schoolId = req.user.schoolId;
    const reason = req.body && typeof req.body.reason === 'string' ? req.body.reason.trim() : '';
    if (reason.length < 3 || reason.length > 500) return res.status(400).json({ error: 'Indica el motivo de la reversion (3 a 500 caracteres)' });
    const batch = await own(req.params.id, schoolId);
    if (!batch) return res.status(404).json({ error: 'Registro masivo no encontrado' });
    if (batch.status === 'REVERTED') return res.json({ alreadyReverted: true, batchId: batch.id, status: 'REVERTED' });
    if (batch.status !== 'CONFIRMED') return res.status(409).json({ error: 'Solo se puede revertir un registro confirmado' });
    const official = !batch.exceptionId || !(await prisma.calendarException.findFirst({ where: { id: batch.exceptionId, schoolId, separateAttendance: true }, select: { id: true } }));
    const userName = req.user.firstName || req.user.email;
    const result = { restored: 0, removed: 0, skipped: [] };

    const claimed = await prisma.$transaction(async (tx) => {
      const { count } = await tx.bulkAttendanceBatch.updateMany({
        where: { id: batch.id, schoolId, status: 'CONFIRMED' },
        data: { status: 'REVERTED', revertedAt: new Date(), revertedBy: userName, revertReason: reason },
      });
      if (!count) return false;
      const records = (await tx.bulkAttendanceRecord.findMany({ where: { batchId: batch.id, outcome: 'APPLIED' } })) || [];
      const ids = records.map(r => r.studentId);
      const current = !ids.length ? [] : official
        ? await tx.attendance.findMany({ where: { date: batch.date, studentId: { in: ids } }, include: { excuses: { select: { id: true }, take: 1 } } })
        : await tx.activityAttendance.findMany({ where: { exceptionId: batch.exceptionId, date: batch.date, studentId: { in: ids } } });
      const byStudent = new Map((current || []).map(a => [a.studentId, a]));
      const del = [];
      for (const r of records) {
        const cur = byStudent.get(r.studentId);
        if (!cur) { result.skipped.push({ studentId: r.studentId, reason: 'el registro ya no existe' }); continue; }
        if (!r.hadPrevious) {
          // Lo creo este lote: se retira solo si nadie lo modifico despues.
          if (cur.source === 'BULK' && cur.status === r.newStatus && !(cur.excuses && cur.excuses.length)) del.push(cur.id);
          else result.skipped.push({ studentId: r.studentId, reason: 'fue modificado despues del registro masivo' });
        } else if (cur.status === r.newStatus && cur.source === 'CORRECTION') {
          const data = official
            ? { status: r.previousStatus, source: r.previousSource, isManual: r.previousManual === null ? false : r.previousManual }
            : { status: r.previousStatus, source: r.previousSource || 'BULK' };
          await (official ? tx.attendance : tx.activityAttendance).update({ where: { id: cur.id }, data });
          result.restored++;
        } else result.skipped.push({ studentId: r.studentId, reason: 'fue modificado despues del registro masivo' });
      }
      if (del.length) {
        await (official ? tx.attendance : tx.activityAttendance).deleteMany({ where: { id: { in: del } } });
        result.removed = del.length;
      }
      return true;
    }, { timeout: 30000, maxWait: 10000 });

    if (!claimed) return res.json({ alreadyReverted: true, batchId: batch.id, status: 'REVERTED' });
    await writeAudit(schoolId, 'BulkBatch', batch.id, 'REVERTED', req.user, { reason, restored: result.restored, removed: result.removed, skipped: result.skipped.length });
    res.json({ batchId: batch.id, status: 'REVERTED', ...result });
  } catch (err) { serverError(res, err); }
};

// Estado y origen que quedaron realmente para un estudiante tras confirmar el lote.
const finalOf = (rec) => {
  if (rec.outcome === 'SKIPPED_CONFLICT') return { status: rec.previousStatus, source: rec.previousSource || 'RFID' };
  return { status: rec.newStatus, source: rec.hadPrevious ? (rec.outcome === 'UNCHANGED' ? (rec.previousSource || 'RFID') : 'CORRECTION') : 'BULK' };
};

const exportBatch = async (req, res) => {
  try {
    const schoolId = req.user.schoolId;
    const { status, grade, section } = req.query;
    if (status && !STATUSES.includes(status)) return res.status(400).json({ error: 'Estado invalido' });
    const batch = await prisma.bulkAttendanceBatch.findFirst({ where: { id: req.params.id, schoolId }, include: { exception: { select: { id: true, name: true, type: true, mandatory: true, separateAttendance: true } } } });
    if (!batch) return res.status(404).json({ error: 'Registro masivo no encontrado' });
    const school = await prisma.school.findUnique({ where: { id: schoolId } });
    let all;
    if (batch.status === 'DRAFT') {
      const plan = await buildPlan(batch, schoolId);
      if (plan.error) return res.status(plan.status || 400).json({ error: plan.error });
      all = plan.rows.map(r => ({ student: r.student, status: r.status, source: 'BULK' }));
    } else {
      const recs = (await prisma.bulkAttendanceRecord.findMany({ where: { batchId: batch.id } })) || [];
      const studs = (await prisma.student.findMany({
        where: { schoolId, id: { in: recs.map(r => r.studentId) } },
        select: { id: true, studentCode: true, firstName: true, lastName: true, grade: { select: { name: true, section: true } } },
      })) || [];
      const byId = new Map(studs.map(s => [s.id, s]));
      all = recs.filter(r => byId.has(r.studentId)).map(r => ({ student: byId.get(r.studentId), ...finalOf(r) }));
    }
    const collator = new Intl.Collator('es', { numeric: true, sensitivity: 'base' });
    all.sort((a, b) => collator.compare(a.student.grade.name, b.student.grade.name) || collator.compare(a.student.grade.section, b.student.grade.section) || collator.compare(a.student.lastName, b.student.lastName));
    const rows = all.filter(r => (!status || r.status === status) && (!grade || r.student.grade.name === grade) && (!section || r.student.grade.section === section));
    if (!rows.length) return res.status(422).json({ error: 'No hay participantes con esos filtros' });
    const wb = await X.batchWorkbook({ school, batch, activity: batch.exception, rows, all, filters: { status, grade, section } });
    await send(res, wb, X.activityFileName({ type: batch.exception ? batch.exception.type : null, status, grade, section, date: iso(batch.date) }));
  } catch (err) { serverError(res, err); }
};

const exportHistory = async (req, res) => {
  try {
    const schoolId = req.user.schoolId;
    const to = req.query.to ? parseDateParam(req.query.to) : schoolDate();
    const from = req.query.from ? parseDateParam(req.query.from) : new Date(to.getTime() - 90 * 86400000);
    if (!from || !to || to < from) return res.status(400).json({ error: 'Rango de fechas invalido' });
    const school = await prisma.school.findUnique({ where: { id: schoolId } });
    const items = (await prisma.bulkAttendanceBatch.findMany({ where: { schoolId, date: { gte: from, lte: to } }, orderBy: { date: 'asc' }, include: { exception: { select: { name: true, separateAttendance: true } } } })) || [];
    const recs = items.length ? (await prisma.bulkAttendanceRecord.findMany({ where: { batchId: { in: items.map(b => b.id) } } })) || [] : [];
    const counts = new Map(items.map(b => [b.id, { PRESENT: 0, LATE: 0, ABSENT: 0, EXCUSED: 0 }]));
    for (const r of recs) counts.get(r.batchId)[finalOf(r).status]++;
    const batches = items.map(b => ({ ...b, activityName: b.exception ? b.exception.name : null, target: b.exception && b.exception.separateAttendance ? 'ACTIVITY' : 'OFFICIAL', counts: counts.get(b.id) }));
    await send(res, X.historyWorkbook({ school, from: iso(from), to: iso(to), batches }), X.historyFileName(iso(from), iso(to)));
  } catch (err) { serverError(res, err); }
};

module.exports = { exportBatch, exportHistory, eligible, createDraft, updateDraft, discardDraft, list, detail, preview, confirm, revert, buildPlan, summary };
