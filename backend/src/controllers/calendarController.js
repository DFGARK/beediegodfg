const prisma = require('../lib/prisma');
const { serverError } = require('../lib/errors');
const { parseDateParam, schoolDate, schoolParts } = require('../lib/time');
const { parseScope, scopeStudentWhere } = require('../lib/scope');
const { writeAudit } = require('../lib/audit');
const { loadExceptions, daysBetween, iso, DAY_MS } = require('../lib/calendar');
const R = require('../lib/calendarRules');

const TYPES = Object.keys(R.TYPE_LABEL);
const METHODS = ['RFID', 'MANUAL', 'BULK', 'IMPORT'];
const MAX_RANGE = 366;
const MAX_DATES = 400;

const optText = (v, max) => (v == null || v === '' ? null : typeof v === 'string' && v.length <= max ? v.trim() : undefined);

// Convierte una lista de fechas sueltas en rangos consecutivos ("selecciones multiples").
function toRanges(dates) {
  const sorted = [...new Set(dates)].sort();
  const out = [];
  for (const d of sorted) {
    const last = out[out.length - 1];
    if (last && (parseDateParam(d) - parseDateParam(last.to)) === DAY_MS) last.to = d;
    else out.push({ from: d, to: d });
  }
  return out;
}

/**
 * Valida el cuerpo y devuelve { fields, ranges, scope } o { error }. Una peticion puede traer un
 * rango (dateFrom/dateTo, o la forma antigua `date`) o varias fechas sueltas (`dates`).
 */
async function parseBody(body, schoolId) {
  const b = body || {};
  const name = typeof b.name === 'string' ? b.name.trim() : '';
  if (!name || name.length > 100) return { error: 'Nombre requerido (max 100 caracteres)' };
  const type = b.type || 'HOLIDAY';
  if (!TYPES.includes(type)) return { error: 'Tipo de dia invalido' };
  let customType = null;
  if (type === 'CUSTOM') {
    customType = optText(b.customType, 50);
    if (!customType) return { error: 'Indica el nombre del tipo personalizado (max 50 caracteres)' };
  }

  let ranges;
  if (Array.isArray(b.dates)) {
    if (!b.dates.length || b.dates.length > MAX_DATES || b.dates.some(d => !parseDateParam(d))) return { error: 'Fechas invalidas (usa AAAA-MM-DD, maximo 400)' };
    ranges = toRanges(b.dates);
  } else {
    const from = parseDateParam(b.dateFrom || b.date);
    const to = parseDateParam(b.dateTo || b.dateFrom || b.date);
    if (!from || !to) return { error: 'Fecha invalida (usa AAAA-MM-DD)' };
    if (to < from) return { error: 'La fecha final no puede ser anterior a la inicial' };
    if ((to - from) / DAY_MS + 1 > MAX_RANGE) return { error: `El rango no puede superar ${MAX_RANGE} dias` };
    ranges = [{ from: iso(from), to: iso(to) }];
  }

  for (const k of ['startTime', 'endTime', 'lateTime']) {
    if (b[k] != null && b[k] !== '' && !R.validTime(b[k])) return { error: `Hora invalida en ${k} (usa HH:MM)` };
  }
  if (b.startTime && b.endTime && b.startTime >= b.endTime) return { error: 'La hora de inicio debe ser anterior a la de fin' };
  if (b.method != null && b.method !== '' && !METHODS.includes(b.method)) return { error: 'Metodo de registro invalido' };

  const texts = { reason: optText(b.reason, 500), notes: optText(b.notes, 1000), location: optText(b.location, 100), responsible: optText(b.responsible, 100) };
  if (Object.values(texts).some(v => v === undefined)) return { error: 'Algun texto es demasiado largo' };

  const mandatory = b.mandatory === undefined ? true : b.mandatory;
  if (typeof mandatory !== 'boolean') return { error: 'mandatory debe ser verdadero o falso' };
  for (const k of ['countsAttendance', 'separateAttendance']) {
    if (b[k] !== undefined && typeof b[k] !== 'boolean') return { error: `${k} debe ser verdadero o falso` };
  }
  const [dCounts, dSeparate] = R.TYPE_DEFAULTS[type];
  // Una actividad opcional no cambia la jornada: sigue siendo dia escolar y lleva asistencia propia.
  const optionalActivity = !mandatory && dSeparate;
  const countsAttendance = b.countsAttendance !== undefined ? b.countsAttendance : (optionalActivity ? true : dCounts);
  const separateAttendance = b.separateAttendance !== undefined ? b.separateAttendance : dSeparate;

  const sc = await parseScope(b, schoolId);
  if (sc.error) return { error: sc.error };

  return {
    fields: {
      name, type, customType, ...texts,
      startTime: b.startTime || null, endTime: b.endTime || null, lateTime: b.lateTime || null,
      mandatory, countsAttendance, separateAttendance, method: b.method || null, scope: sc.scope,
    },
    ranges, scopes: sc.scopes,
  };
}

// Estudiantes del alcance y registros de asistencia que ya existen en los dias PASADOS del rango.
async function retroactivePreview(schoolId, fields, scopes, range, today) {
  const from = parseDateParam(range.from);
  const yesterday = new Date(today.getTime() - DAY_MS);
  const to = parseDateParam(range.to) < yesterday ? parseDateParam(range.to) : yesterday;
  if (from > to || R.isOverlay(fields)) return null;
  const days = daysBetween(from, to);
  const where = scopeStudentWhere(schoolId, fields.scope, scopes);
  const [students, records] = await Promise.all([
    prisma.student.count({ where }),
    prisma.attendance.findMany({ where: { date: { gte: from, lte: to }, student: where }, select: { status: true } }),
  ]);
  const byStatus = { PRESENT: 0, LATE: 0, ABSENT: 0, EXCUSED: 0 };
  for (const r of records || []) byStatus[r.status]++;
  const total = (records || []).length;
  const excluding = !fields.countsAttendance;
  return {
    from: iso(from), to: iso(to), days: days.length, students: students || 0, existingRecords: byStatus, totalRecords: total,
    effect: excluding ? 'EXCLUDE' : 'INCLUDE',
    message: excluding
      ? `Estos dias dejaran de contar en estadisticas y reportes de los estudiantes afectados. Los ${total} registros existentes se conservan para auditoria.`
      : `Estos dias pasaran a contar como dias escolares. Los estudiantes sin registro (${Math.max(0, (students || 0) * days.length - total)} dia-estudiante) aparecerian como ausentes en los reportes.`,
  };
}

const withScopes = (rows) => rows;

// ---------- Consultas ----------
const list = async (req, res) => {
  try {
    const year = parseInt(req.query.year, 10) || schoolParts().year;
    if (year < 2000 || year > 2100) return res.status(400).json({ error: 'Anio invalido' });
    const from = req.query.from ? parseDateParam(req.query.from) : new Date(Date.UTC(year, 0, 1));
    const to = req.query.to ? parseDateParam(req.query.to) : new Date(Date.UTC(year, 11, 31));
    if (!from || !to) return res.status(400).json({ error: 'Fecha invalida (usa AAAA-MM-DD)' });
    if (req.query.type && !TYPES.includes(req.query.type)) return res.status(400).json({ error: 'Tipo de dia invalido' });
    let items = await loadExceptions(req.user.schoolId, from, to);
    if (req.query.type) items = items.filter(e => e.type === req.query.type);

    // Filtro por grado/seccion: reglas generales + las que alcanzan a ese grado o seccion.
    const { grade, section } = req.query;
    if (grade || section) {
      const grades = await prisma.grade.findMany({
        where: { schoolId: req.user.schoolId, ...(grade && { name: grade }), ...(section && { section }) },
        select: { id: true, name: true },
      });
      const ctxs = (grades || []).map(g => ({ gradeId: g.id, gradeName: g.name }));
      items = items.filter(e => e.scope === 'STUDENTS' ? false : ctxs.some(c => R.matches(e, c)));
    }
    res.json(withScopes(items).sort((a, b) => a.dateFrom - b.dateFrom || String(a.name).localeCompare(b.name)));
  } catch (err) { serverError(res, err); }
};

// Resolucion dia por dia para un grupo: lo que pinta el calendario.
const days = async (req, res) => {
  try {
    const from = parseDateParam(req.query.from), to = parseDateParam(req.query.to);
    if (!from || !to || to < from || (to - from) / DAY_MS + 1 > 400) return res.status(400).json({ error: 'Rango invalido (maximo 400 dias)' });
    let ctx = { gradeId: null, gradeName: null };
    if (req.query.gradeId) {
      const g = await prisma.grade.findFirst({ where: { id: req.query.gradeId, schoolId: req.user.schoolId }, select: { id: true, name: true } });
      if (!g) return res.status(404).json({ error: 'Grado no encontrado' });
      ctx = { gradeId: g.id, gradeName: g.name };
    } else if (req.query.grade) ctx.gradeName = String(req.query.grade);
    const exceptions = await loadExceptions(req.user.schoolId, from, to);
    const resolve = R.makeResolver(exceptions);
    res.json(daysBetween(from, to).map(d => {
      const key = iso(d);
      const r = resolve(key, ctx);
      return {
        date: key, counts: r.counts, lateTime: r.lateTime,
        type: r.exception ? r.exception.type : null, name: r.exception ? r.exception.name : null, exceptionId: r.exception ? r.exception.id : null,
        activities: R.activitiesOn(key, ctx, exceptions).map(e => ({ id: e.id, name: e.name, type: e.type, mandatory: e.mandatory })),
      };
    }));
  } catch (err) { serverError(res, err); }
};

// ---------- Escritura ----------
// Vista previa sin guardar: conflictos y efecto sobre fechas pasadas.
async function analyse(user, body, ignoreId) {
  const parsed = await parseBody(body, user.schoolId);
  if (parsed.error) return parsed;
  const today = schoolDate();
  const out = [];
  for (const range of parsed.ranges) {
    const from = parseDateParam(range.from), to = parseDateParam(range.to);
    const existing = (await loadExceptions(user.schoolId, from, to)).filter(e => e.id !== ignoreId);
    const cand = { ...parsed.fields, scopes: parsed.scopes, dateFrom: from, dateTo: to, id: ignoreId };
    const { conflicts, overrides } = R.detectConflicts(cand, existing);
    out.push({ range, conflicts, overrides, retroactive: await retroactivePreview(user.schoolId, parsed.fields, parsed.scopes, range, today) });
  }
  return { parsed, analysis: out };
}

const preview = async (req, res) => {
  try {
    const r = await analyse(req.user, req.body, req.body && req.body.id);
    if (r.error) return res.status(400).json({ error: r.error });
    res.json({ ranges: r.analysis });
  } catch (err) { serverError(res, err); }
};

const create = async (req, res) => {
  try {
    const r = await analyse(req.user, req.body);
    if (r.error) return res.status(400).json({ error: r.error });
    const { parsed, analysis } = r;
    const conflicts = analysis.flatMap(a => a.conflicts);
    if (conflicts.length && !req.body.acknowledgeConflicts) {
      return res.status(409).json({ error: 'Hay reglas del mismo nivel que se contradicen', code: 'CONFLICT', conflicts, ranges: analysis });
    }
    if (analysis.some(a => a.retroactive) && !req.body.confirmRetroactive) {
      return res.status(409).json({ error: 'Esto modifica fechas pasadas: confirma para continuar', code: 'RETROACTIVE', ranges: analysis });
    }
    const user = req.user;
    const created = [];
    for (const range of parsed.ranges) {
      const row = await prisma.calendarException.create({
        data: {
          ...parsed.fields, schoolId: user.schoolId, dateFrom: parseDateParam(range.from), dateTo: parseDateParam(range.to),
          createdBy: user.firstName || user.email, createdById: user.id,
          scopes: { create: parsed.scopes },
        },
        include: { scopes: true },
      });
      created.push(row);
      await writeAudit(user.schoolId, 'CalendarException', row.id, 'CREATED', user, { name: row.name, type: row.type, from: range.from, to: range.to, scope: row.scope, retroactive: Boolean(analysis.find(a => a.range === range && a.retroactive)) });
    }
    res.status(201).json(created.length === 1 ? { ...created[0], warnings: analysis[0].overrides } : { created, count: created.length });
  } catch (err) { serverError(res, err); }
};

const update = async (req, res) => {
  try {
    const current = await prisma.calendarException.findFirst({ where: { id: req.params.id, schoolId: req.user.schoolId, deletedAt: null }, include: { scopes: true } });
    if (!current) return res.status(404).json({ error: 'No encontrado' });
    const body = { ...req.body };
    if (Array.isArray(body.dates)) return res.status(400).json({ error: 'Al editar usa dateFrom y dateTo' });
    const r = await analyse(req.user, body, current.id);
    if (r.error) return res.status(400).json({ error: r.error });
    const { parsed, analysis } = r;
    const a = analysis[0];
    if (a.conflicts.length && !req.body.acknowledgeConflicts) {
      return res.status(409).json({ error: 'Hay reglas del mismo nivel que se contradicen', code: 'CONFLICT', conflicts: a.conflicts, ranges: analysis });
    }
    // Retroactivo: tambien si lo ya guardado afectaba fechas pasadas (cambiarlo las modifica).
    const oldRetro = await retroactivePreview(req.user.schoolId, current, current.scopes || [], { from: iso(current.dateFrom), to: iso(current.dateTo) }, schoolDate()).catch(() => null);
    if ((a.retroactive || oldRetro) && !req.body.confirmRetroactive) {
      return res.status(409).json({ error: 'Esto modifica fechas pasadas: confirma para continuar', code: 'RETROACTIVE', ranges: analysis });
    }
    const range = parsed.ranges[0];
    await prisma.calendarExceptionScope.deleteMany({ where: { exceptionId: current.id } });
    const row = await prisma.calendarException.update({
      where: { id: current.id },
      data: { ...parsed.fields, dateFrom: parseDateParam(range.from), dateTo: parseDateParam(range.to), scopes: { create: parsed.scopes } },
      include: { scopes: true },
    });
    await writeAudit(req.user.schoolId, 'CalendarException', current.id, 'UPDATED', req.user, {
      before: { name: current.name, type: current.type, from: iso(current.dateFrom), to: iso(current.dateTo), counts: current.countsAttendance },
      after: { name: row.name, type: row.type, from: range.from, to: range.to, counts: row.countsAttendance },
    });
    res.json({ ...row, warnings: a.overrides });
  } catch (err) { serverError(res, err); }
};

// Baja logica (se conserva el historial). Quitar una regla de fechas pasadas tambien es retroactivo.
const remove = async (req, res) => {
  try {
    const current = await prisma.calendarException.findFirst({
      where: { id: req.params.id, schoolId: req.user.schoolId, deletedAt: null }, include: { scopes: true },
    });
    if (!current) return res.status(404).json({ error: 'No encontrado' });
    const retro = await retroactivePreview(req.user.schoolId, current, current.scopes || [], { from: iso(current.dateFrom), to: iso(current.dateTo) }, schoolDate());
    if (retro && !(req.body && req.body.confirmRetroactive) && req.query.confirmRetroactive !== 'true') {
      return res.status(409).json({ error: 'Esto modifica fechas pasadas: confirma para continuar', code: 'RETROACTIVE', retroactive: { ...retro, effect: retro.effect === 'EXCLUDE' ? 'INCLUDE' : 'EXCLUDE' } });
    }
    await prisma.calendarException.update({ where: { id: current.id }, data: { deletedAt: new Date() } });
    await writeAudit(req.user.schoolId, 'CalendarException', current.id, 'DELETED', req.user, { name: current.name, type: current.type, from: iso(current.dateFrom), to: iso(current.dateTo) });
    res.json({ message: 'Eliminado' });
  } catch (err) { serverError(res, err); }
};

const exportCalendar = async (req, res) => {
  try {
    const year = parseInt(req.query.year, 10) || schoolParts().year;
    if (year < 2000 || year > 2100) return res.status(400).json({ error: 'Anio invalido' });
    const [school, items] = await Promise.all([
      prisma.school.findUnique({ where: { id: req.user.schoolId } }),
      loadExceptions(req.user.schoolId, new Date(Date.UTC(year, 0, 1)), new Date(Date.UTC(year, 11, 31))),
    ]);
    const X = require('../lib/activityExcel');
    const wb = X.calendarWorkbook({ school, year, items: items.sort((a, b) => a.dateFrom - b.dateFrom) });
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${X.calendarFileName(year)}"`);
    res.end(Buffer.from(await wb.xlsx.writeBuffer()));
  } catch (err) { serverError(res, err); }
};

module.exports = { exportCalendar, list, days, preview, create, update, remove, parseBody };
