const prisma = require('../lib/prisma');
const { serverError } = require('../lib/errors');
const { schoolDate, parseDateParam, classifyArrival } = require('../lib/time');
const { schoolRoom } = require('../lib/socket');
const { publicAttendance } = require('../lib/serializers');
const { ownStudent } = require('../lib/tenant');
const { loadExceptions, studentCtx } = require('../lib/calendar');
const { resolveDay, makeResolver, effectiveCutoffs } = require('../lib/calendarRules');

const { uidCandidates, normalizeUid } = require('../lib/uid');
const STATUSES = ['PRESENT', 'LATE', 'ABSENT', 'EXCUSED'];

// Fecha pedida (AAAA-MM-DD) o el dia actual del colegio; null si el formato no es valido.
const resolveDate = (value) => (value ? parseDateParam(value) : schoolDate());
const BAD_DATE = { error: 'Fecha invalida (usa AAAA-MM-DD)' };

const registerAttendance = async (req, res) => {
  try {
    const { rfidUid, readerId } = req.body || {};
    const io = req.app.get('io');

    if (typeof rfidUid !== 'string' || !rfidUid.trim() || rfidUid.length > 64) {
      return res.status(400).json({ error: 'rfidUid requerido', code: 'INVALID_UID' });
    }
    if (readerId != null && (typeof readerId !== 'string' || readerId.length > 100)) {
      return res.status(400).json({ error: 'readerId invalido', code: 'INVALID_READER' });
    }

    // Si la estacion se identifica, debe existir y estar activa. Antes un lector no registrado
    // hacia fallar el guardado con un error 500, y un lector desactivado seguia registrando.
    const reader = readerId
      ? await prisma.reader.findUnique({ where: { id: readerId }, select: { id: true, schoolId: true, isActive: true } })
      : null;
    if (readerId && (!reader || !reader.isActive)) {
      return res.status(403).json({ error: reader ? 'Lector desactivado' : 'Lector no registrado', code: reader ? 'READER_DISABLED' : 'READER_UNREGISTERED' });
    }

    // Busca la tarjeta tal cual llego y en formato normalizado (mayusculas, sin separadores).
    const uid = normalizeUid(rfidUid);
    const student = await prisma.student.findFirst({
      where: { rfidUid: { in: uidCandidates(rfidUid) } },
      include: { grade: true, school: true },
    });

    // Tarjeta desconocida (o de otro colegio distinto al del lector).
    if (!student || (reader && reader.schoolId !== student.schoolId)) {
      if (reader) {
        await prisma.readerLog.create({
          data: { event: 'UNKNOWN_UID', message: `UID desconocido: ${uid}`, rfidUid: uid, readerId },
        }).catch(() => {});
        io?.to(schoolRoom(reader.schoolId)).emit('rfid:unknown', { rfidUid, readerId });
      }
      return res.status(404).json({ error: 'Estudiante no encontrado', code: 'UNKNOWN_CARD', rfidUid: uid });
    }

    // Un estudiante desactivado no registra asistencia aunque conserve la tarjeta.
    if (!student.isActive) {
      if (reader) {
        await prisma.readerLog.create({
          data: { event: 'INACTIVE_STUDENT', message: 'Tarjeta de estudiante inactivo', rfidUid, readerId },
        }).catch(() => {});
      }
      return res.status(403).json({ error: 'Estudiante inactivo', code: 'INACTIVE_STUDENT', rfidUid: uid });
    }

    // Dia y puntualidad se calculan en la zona horaria del colegio, no en la del servidor.
    const now = new Date();
    const today = schoolDate(now);
    // Horario especial del calendario (por colegio, grado, seccion o estudiante) para hoy.
    const todayRule = resolveDay(today.toISOString().slice(0, 10), studentCtx(student), await loadExceptions(student.schoolId, today, today));
    const cut = effectiveCutoffs(student.school.entryTime, student.school.lateTime, todayRule.lateTime);
    const status = classifyArrival(now, cut.entryTime, cut.lateTime);
    const key = { studentId_date: { studentId: student.id, date: today } };
    const include = { student: { include: { grade: true } }, reader: true };

    // La primera lectura del dia es la oficial: las repetidas no cambian hora ni estado.
    let attendance = await prisma.attendance.findUnique({ where: key, include });
    let duplicate = Boolean(attendance);
    if (!attendance) {
      try {
        attendance = await prisma.attendance.create({
          data: { date: today, checkInTime: now, status, studentId: student.id, readerId: reader ? reader.id : null },
          include,
        });
      } catch (err) {
        if (err.code !== 'P2002') throw err;
        // Otra estacion registro al mismo estudiante en el mismo instante: se conserva ese registro.
        attendance = await prisma.attendance.findUnique({ where: key, include });
        duplicate = true;
      }
    }

    if (reader) {
      await prisma.reader.update({
        where: { id: reader.id },
        data: { isOnline: true, lastSeen: now },
      }).catch(() => {});
    }

    // Solo la primera lectura avisa al panel; las repetidas no generan eventos.
    if (!duplicate) {
      io?.to(schoolRoom(student.schoolId)).emit('attendance:new', publicAttendance(attendance));
    }
    // Misma forma de respuesta de siempre (el firmware no esta en el repo) mas el indicador `duplicate`.
    res.json({ ...attendance, duplicate });
  } catch (err) { serverError(res, err); }
};

const getToday = async (req, res) => {
  try {
    const { section } = req.query;
    const today = schoolDate();
    const attendances = await prisma.attendance.findMany({
      where: {
        date: today,
        student: { schoolId: req.user.schoolId, ...(section && { grade: { section } }) },
      },
      include: { student: { include: { grade: true } }, reader: true },
      orderBy: { checkInTime: 'asc' },
    });
    res.json(attendances.map(publicAttendance));
  } catch (err) { serverError(res, err); }
};

const getStats = async (req, res) => {
  try {
    const { date, section } = req.query;
    const targetDate = resolveDate(date);
    if (!targetDate) return res.status(400).json(BAD_DATE);

    // Solo cuentan los estudiantes para quienes ese dia es lectivo segun el calendario: en un
    // feriado, suspension o actividad que reemplaza la jornada nadie "falta".
    const [students, exceptions] = await Promise.all([
      prisma.student.findMany({
        where: { schoolId: req.user.schoolId, isActive: true, ...(section && { grade: { section } }) },
        select: { id: true, gradeId: true, grade: { select: { id: true, name: true } } },
      }),
      loadExceptions(req.user.schoolId, targetDate, targetDate),
    ]);
    const resolve = makeResolver(exceptions);
    const key = targetDate.toISOString().slice(0, 10);
    const counting = new Set((students || []).filter(s => resolve(key, studentCtx(s)).counts).map(s => s.id));
    const totalStudents = students ? counting.size : 0;
    const closedBy = students && students.length && !counting.size ? resolve(key, studentCtx(students[0])).exception : null;

    const allAttendances = await prisma.attendance.findMany({
      where: { date: targetDate, student: { schoolId: req.user.schoolId, ...(section && { grade: { section } }) } },
    });
    const attendances = (allAttendances || []).filter(a => !students || counting.has(a.studentId));

    const present = attendances.filter(a => a.status === 'PRESENT').length;
    const late = attendances.filter(a => a.status === 'LATE').length;
    const excused = attendances.filter(a => a.status === 'EXCUSED').length;
    const recorded = attendances.length;
    const absent = Math.max(0, totalStudents - recorded);
    const rate = totalStudents > 0 ? Math.round(((present + late + excused) / totalStudents) * 100) : 0;

    res.json({ total: totalStudents, present, late, absent, excused, rate, schoolDay: counting.size > 0 || !students || !students.length, note: closedBy ? closedBy.name : null });
  } catch (err) { serverError(res, err); }
};

const getByDate = async (req, res) => {
  try {
    const { section } = req.query;
    const targetDate = resolveDate(req.params.date);
    if (!targetDate) return res.status(400).json(BAD_DATE);
    const attendances = await prisma.attendance.findMany({
      where: {
        date: targetDate,
        student: { schoolId: req.user.schoolId, ...(section && { grade: { section } }) },
      },
      include: { student: { include: { grade: true } }, reader: true },
      orderBy: { checkInTime: 'asc' },
    });
    res.json(attendances.map(publicAttendance));
  } catch (err) { serverError(res, err); }
};

const getStudentHistory = async (req, res) => {
  try {
    if (!(await ownStudent(req.params.id, req.user.schoolId))) {
      return res.status(404).json({ error: 'Estudiante no encontrado' });
    }
    const history = await prisma.attendance.findMany({
      where: { studentId: req.params.id },
      include: { reader: true, excuses: true },
      orderBy: { date: 'desc' },
      take: 120,
    });
    res.json(history);
  } catch (err) { serverError(res, err); }
};

const manualAttendance = async (req, res) => {
  try {
    const { studentId, status, date } = req.body;
    const io = req.app.get('io');
    const targetDate = resolveDate(date);
    if (!targetDate) return res.status(400).json(BAD_DATE);
    if (!STATUSES.includes(status)) return res.status(400).json({ error: 'Estado invalido' });
    if (typeof studentId !== 'string' || !(await ownStudent(studentId, req.user.schoolId))) {
      return res.status(404).json({ error: 'Estudiante no encontrado' });
    }

    const attendance = await prisma.attendance.upsert({
      where: { studentId_date: { studentId, date: targetDate } },
      update: { status, isManual: true, source: 'MANUAL' },
      create: { date: targetDate, checkInTime: new Date(), status, isManual: true, source: 'MANUAL', studentId },
      include: { student: { include: { grade: true } }, reader: true },
    });

    io?.to(schoolRoom(req.user.schoolId)).emit('attendance:updated', publicAttendance(attendance));
    res.json(publicAttendance(attendance));
  } catch (err) { serverError(res, err); }
};

const statsByGrade = async (req, res) => {
  try {
    const targetDate = resolveDate(req.query.date);
    if (!targetDate) return res.status(400).json(BAD_DATE);

    const [grades, students, attendances] = await Promise.all([
      prisma.grade.findMany({
        where: { schoolId: req.user.schoolId },
        orderBy: { name: 'asc' },
      }),
      prisma.student.findMany({
        where: { schoolId: req.user.schoolId, isActive: true },
        select: { id: true, gradeId: true },
      }),
      prisma.attendance.findMany({
        where: { date: targetDate, student: { schoolId: req.user.schoolId } },
        select: { studentId: true, status: true },
      }),
    ]);

    const attMap = new Map(attendances.map(a => [a.studentId, a.status]));
    const studentsByGrade = new Map();
    students.forEach(s => {
      if (!studentsByGrade.has(s.gradeId)) studentsByGrade.set(s.gradeId, []);
      studentsByGrade.get(s.gradeId).push(s.id);
    });

    const resolveDayFor = makeResolver(await loadExceptions(req.user.schoolId, targetDate, targetDate));
    const dayKey = targetDate.toISOString().slice(0, 10);
    const result = grades.filter(g => resolveDayFor(dayKey, { gradeId: g.id, gradeName: g.name }).counts).map(g => {
      const ids = studentsByGrade.get(g.id) || [];
      let present = 0, late = 0, excused = 0;
      ids.forEach(id => {
        const st = attMap.get(id);
        if (st === 'PRESENT') present++;
        else if (st === 'LATE') late++;
        else if (st === 'EXCUSED') excused++;
      });
      const total = ids.length;
      const absent = Math.max(0, total - present - late - excused);
      const rate = total > 0 ? Math.round(((present + late) / total) * 100) : 0;
      return { id: g.id, name: `${g.name} ${g.section}`, total, present, late, absent, excused, rate };
    }).filter(g => g.total > 0);

    res.json(result);
  } catch (err) { serverError(res, err); }
};

module.exports = { registerAttendance, getToday, getStats, getByDate, getStudentHistory, manualAttendance, statsByGrade };
