const prisma = require('../lib/prisma');
const { serverError } = require('../lib/errors');
const { schoolDate, parseDateParam, classifyArrival } = require('../lib/time');
const { schoolRoom } = require('../lib/socket');
const notify = require('../lib/notify');
const { publicAttendance } = require('../lib/serializers');
const { ownStudent } = require('../lib/tenant');
const { loadExceptions, studentCtx } = require('../lib/calendar');
const { resolveDay, makeResolver, effectiveCutoffs } = require('../lib/calendarRules');

const { uidCandidates, normalizeUid } = require('../lib/uid');
const { sourceOf } = require('../lib/source');
const { writeAudit } = require('../lib/audit');
const STATUSES = ['PRESENT', 'LATE', 'ABSENT', 'EXCUSED'];
// Datos de la estacion que se pueden mostrar (nunca el hash de su credencial).
const READER_PUBLIC = { select: { id: true, name: true, location: true } };

// Fecha pedida (AAAA-MM-DD) o el dia actual del colegio; null si el formato no es valido.
const resolveDate = (value) => (value ? parseDateParam(value) : schoolDate());
const BAD_DATE = { error: 'Fecha invalida (usa AAAA-MM-DD)' };

const FUTURE_SKEW_MS = 5 * 60 * 1000;
const MAX_OFFLINE_AGE_MS = 30 * 24 * 60 * 60 * 1000;
// Calidades de hora que la estacion puede reportar y que se aceptan como hora real del escaneo:
//  NTP            el reloj estaba sincronizado al momento de pasar la tarjeta.
//  NTP_ESTIMATED  la estacion arranco sin Internet; al recuperar la hora NTP calculo la hora de la
//                 lectura restando el tiempo transcurrido desde ella (mismo arranque, sin reinicio).
const RELIABLE_TIME = new Set(['NTP', 'NTP_ESTIMATED']);
// Una lectura guardada sin conexion que llega tarde solo corrige la hora oficial si fue claramente
// anterior (evita que unos segundos de diferencia entre relojes de estaciones cambien el registro).
const CORRECTION_MIN_MS = 60 * 1000;

// Hora del evento enviada por la estacion (ISO o epoch en segundos). null si no es usable.
const parseEventTime = (v) => {
  if (v == null) return null;
  const d = typeof v === 'number' ? new Date(v * 1000) : new Date(String(v));
  return Number.isNaN(d.getTime()) ? null : d;
};

// Aviso de ingreso para ATTENDVO Family. Solo lecturas RFID reales del dia (no registros masivos ni
// manuales, que no pasan por aqui). Un evento offline sincronizado tarde no dice "acaba de ingresar".
function familyCheckIn(student, day, at, now, offline) {
  setImmediate(() => {
    const key = day.toISOString().slice(0, 10);
    if (key !== schoolDate(now).toISOString().slice(0, 10)) return;
    const late = offline || now.getTime() - at.getTime() > 10 * 60 * 1000;
    notify.enqueue({
      schoolId: student.schoolId, studentId: student.id, event: 'CHECK_IN', key,
      onlyInApp: late,
      body: late
        ? `El ingreso de hoy de ${student.firstName} quedó registrado. La estación lo envió más tarde por falta de conexión.`
        : `Te informamos que ${student.firstName} registró correctamente su ingreso al colegio. Puedes consultar su asistencia desde ATTENDVO Family.`,
    }).catch(e => console.error('[family] aviso de ingreso', e.message));
  });
}

const registerAttendance = async (req, res) => {
  try {
    const { rfidUid, eventId, eventTime, timeQuality, offline } = req.body || {};
    // La estacion autenticada con credencial propia es la que habla, aunque el cuerpo no traiga readerId
    // (antes la lectura quedaba sin estacion: sin control de colegio ni proteccion contra reintentos).
    const readerId = (req.readerAuth && req.readerAuth.readerId) || (req.body || {}).readerId;
    const io = req.app.get('io');
    const fail = (http, code, result, error, extra = {}) =>
      res.status(http).json({ success: false, result, code, error, retryable: false, ...extra });

    if (typeof rfidUid !== 'string' || !rfidUid.trim() || rfidUid.length > 64) {
      return fail(400, 'INVALID_UID', 'invalid_event', 'rfidUid requerido');
    }
    if (readerId != null && (typeof readerId !== 'string' || readerId.length > 100)) {
      return fail(400, 'INVALID_READER', 'invalid_event', 'readerId invalido');
    }
    if (eventId != null && (typeof eventId !== 'string' || !/^[A-Za-z0-9._:-]{1,64}$/.test(eventId))) {
      return fail(400, 'INVALID_EVENT_ID', 'invalid_event', 'eventId invalido');
    }

    // Si la estacion se identifica, debe existir y estar activa. Antes un lector no registrado
    // hacia fallar el guardado con un error 500, y un lector desactivado seguia registrando.
    const reader = readerId
      ? await prisma.reader.findUnique({ where: { id: readerId }, select: { id: true, schoolId: true, isActive: true } })
      : null;
    if (readerId && (!reader || !reader.isActive)) {
      return fail(403, reader ? 'READER_DISABLED' : 'READER_UNREGISTERED', reader ? 'reader_disabled' : 'reader_unregistered', reader ? 'Lector desactivado' : 'Lector no registrado');
    }

    // Reintento del mismo evento (la respuesta se perdio en el camino): se devuelve lo ya decidido,
    // sin crear otro registro.
    if (eventId && reader) {
      const prev = await prisma.scanEvent.findUnique({ where: { readerId_eventId: { readerId, eventId } } });
      if (prev && prev.response) return res.status(prev.httpStatus).json({ ...prev.response, replayed: true });
    }

    const now = new Date();
    const uid = normalizeUid(rfidUid);

    // Hora real del evento: solo si la estacion la marca confiable (NTP o estimada con NTP) y es
    // verosimil (ni en el futuro ni de hace mas de 30 dias).
    let at = now; let quality = 'SERVER';
    const reported = parseEventTime(eventTime);
    if (reported && RELIABLE_TIME.has(timeQuality) && reported.getTime() <= now.getTime() + FUTURE_SKEW_MS && reported.getTime() >= now.getTime() - MAX_OFFLINE_AGE_MS) {
      at = reported; quality = timeQuality;
    } else if (offline) {
      quality = 'UNRELIABLE';
    }

    // Guarda la decision para poder repetirla ante un reintento y deja huella del evento.
    const finish = async (http, body, extra = {}) => {
      if (eventId && reader) {
        await prisma.scanEvent.create({
          data: {
            eventId, readerId, rfidUid: uid, result: body.result, httpStatus: http, response: body,
            eventTime: reported || null, receivedAt: now, syncedAt: offline ? now : null,
            timeQuality: quality, offline: Boolean(offline), ...extra,
          },
        }).catch((e) => { if (e.code !== 'P2002') console.error('[scanEvent]', e.message); });
      }
      if (reader) {
        await prisma.reader.update({
          where: { id: reader.id },
          data: { isOnline: true, lastSeen: now, lastCardAt: now, lastCardUid: uid, ...(body.attendanceCreated && { lastAttendanceAt: now }) },
        }).catch(() => {});
      }
      delete body.attendanceCreated;
      return res.status(http).json(body);
    };

    // Modo vinculacion: la tarjeta no registra asistencia, se entrega a la sesion de la web.
    if (reader && !offline) {
      const link = await prisma.cardLinkSession.findFirst({
        where: { readerId, status: { in: ['ACTIVE', 'DETECTED'] }, expiresAt: { gt: now } },
      });
      if (link) {
        await prisma.cardLinkSession.update({ where: { id: link.id }, data: { status: 'DETECTED', detectedUid: uid, detectedAt: now } });
        io?.to(schoolRoom(reader.schoolId)).emit('rfid:link-detected', { sessionId: link.id, readerId, uid });
        return res.json({ success: true, result: 'link_detected', uid, retryable: false });
      }
    }

    // Busca la tarjeta tal cual llego y en formato normalizado (mayusculas, sin separadores).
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
      return finish(404, { success: false, result: 'unknown_card', code: 'UNKNOWN_CARD', error: 'Estudiante no encontrado', rfidUid: uid, retryable: false });
    }

    // Un estudiante desactivado no registra asistencia aunque conserve la tarjeta.
    if (!student.isActive) {
      if (reader) {
        await prisma.readerLog.create({
          data: { event: 'INACTIVE_STUDENT', message: 'Tarjeta de estudiante inactivo', rfidUid: uid, readerId },
        }).catch(() => {});
      }
      return finish(403, { success: false, result: 'inactive_student', code: 'INACTIVE_STUDENT', error: 'Estudiante inactivo', rfidUid: uid, retryable: false });
    }

    if (student.rfidBlocked) {
      if (reader) {
        await prisma.readerLog.create({
          data: { event: 'BLOCKED_CARD', message: 'Tarjeta bloqueada', rfidUid: uid, readerId },
        }).catch(() => {});
      }
      return finish(403, { success: false, result: 'card_blocked', code: 'CARD_BLOCKED', error: 'Tarjeta bloqueada', rfidUid: uid, retryable: false });
    }

    // Evento guardado antes de que la tarjeta pasara a su dueno actual: no se le atribuye.
    if (student.rfidAssignedAt && at.getTime() < new Date(student.rfidAssignedAt).getTime()) {
      return finish(409, { success: false, result: 'card_reassigned', code: 'CARD_REASSIGNED', error: 'La tarjeta cambio de dueno despues de esta lectura', rfidUid: uid, retryable: false });
    }

    // Sin hora confiable no se inventa una hora de ingreso: queda para revision.
    const reliableTime = RELIABLE_TIME.has(quality);
    if (offline && !reliableTime) {
      return finish(200, { success: true, result: 'time_review', accepted: true, message: 'Evento pendiente de revision temporal', retryable: false }, { studentId: student.id });
    }

    // Dia y puntualidad se calculan en la zona horaria del colegio, no en la del servidor.
    const today = schoolDate(at);
    // Horario especial del calendario (por colegio, grado, seccion o estudiante) para ese dia.
    const todayRule = resolveDay(today.toISOString().slice(0, 10), studentCtx(student), await loadExceptions(student.schoolId, today, today));
    const studentName = `${student.firstName} ${student.lastName}`.trim();

    // Feriado, vacaciones, suspension o fin de semana: el registro se conserva (auditoria, como se
    // aprobo antes) pero no cuenta en estadisticas; la estacion muestra DIA NO ESCOLAR.
    const nonSchoolDay = !todayRule.counts;

    const cut = effectiveCutoffs(student.school.entryTime, student.school.lateTime, todayRule.lateTime);
    const status = classifyArrival(at, cut.entryTime, cut.lateTime);
    const key = { studentId_date: { studentId: student.id, date: today } };
    const include = { student: { include: { grade: true } }, reader: READER_PUBLIC };

    // La primera lectura del dia es la oficial: las repetidas no cambian hora ni estado.
    let attendance = await prisma.attendance.findUnique({ where: key, include });
    let duplicate = Boolean(attendance);
    if (!attendance) {
      try {
        attendance = await prisma.attendance.create({
          data: { date: today, checkInTime: at, status, source: 'RFID', studentId: student.id, readerId: reader ? reader.id : null },
          include,
        });
      } catch (err) {
        if (err.code !== 'P2002') throw err;
        // Otra estacion registro al mismo estudiante en el mismo instante: se conserva ese registro.
        attendance = await prisma.attendance.findUnique({ where: key, include });
        duplicate = true;
      }
    }

    // Lectura guardada sin conexion que llega despues de otra del mismo dia hecha en otra estacion
    // con Internet: si esta fue claramente antes, es la hora real de ingreso. Se corrige hora, estado
    // y estacion, salvo que el registro ya no sea el automatico (manual, excusa o estado cambiado).
    let corrected = false;
    if (duplicate && reliableTime && attendance.checkInTime && sourceOf(attendance) === 'RFID'
        && at.getTime() < new Date(attendance.checkInTime).getTime() - CORRECTION_MIN_MS
        && attendance.status === classifyArrival(new Date(attendance.checkInTime), cut.entryTime, cut.lateTime)) {
      const before = { checkInTime: attendance.checkInTime, status: attendance.status, readerId: attendance.readerId || null };
      // Solo si nadie cambio la hora mientras tanto (otra sincronizacion al mismo tiempo).
      const upd = await prisma.attendance.updateMany({
        where: { id: attendance.id, checkInTime: attendance.checkInTime },
        data: { checkInTime: at, status, readerId: reader ? reader.id : before.readerId },
      });
      if (upd && upd.count > 0) {
        attendance = await prisma.attendance.findUnique({ where: key, include });
        corrected = true;
        io?.to(schoolRoom(student.schoolId)).emit('attendance:updated', publicAttendance(attendance));
        writeAudit(student.schoolId, 'attendance', attendance.id, 'OFFLINE_TIME_CORRECTION',
          { id: null, firstName: 'Estacion', lastName: reader ? reader.id : '' },
          { before, after: { checkInTime: at, status, readerId: reader ? reader.id : before.readerId }, eventId: eventId || null, timeQuality: quality });
      }
    }

    // Solo la primera lectura avisa al panel; las repetidas no generan eventos.
    if (!duplicate) {
      io?.to(schoolRoom(student.schoolId)).emit('attendance:new', publicAttendance(attendance));
      // ATTENDVO Family: aviso de ingreso (sin hora). Fuera del flujo del lector: no lo retrasa ni lo rompe.
      if (!nonSchoolDay) familyCheckIn(student, today, at, now, Boolean(offline));
    }
    const result = nonSchoolDay ? 'non_school_day' : duplicate ? 'attendance_duplicate' : (attendance.status === 'LATE' ? 'late_arrival' : 'attendance_registered');
    // Respuesta minima para la estacion: lo que muestra la pantalla y nada mas. Antes se devolvia la fila
    // completa (correo, telefono, direccion y nacimiento del estudiante y el hash de la credencial del
    // lector), que ademas se guardaba en ScanEvent y no cabia en el JSON de 768 bytes del firmware 20x4.
    return finish(200, {
      id: attendance.id, date: attendance.date, checkInTime: attendance.checkInTime, status: attendance.status,
      studentId: attendance.studentId, readerId: attendance.readerId,
      student: { firstName: student.firstName, lastName: student.lastName },
      duplicate, corrected, success: true, result, studentName,
      attendanceStatus: String(attendance.status || '').toLowerCase(), retryable: false,
      attendanceCreated: !duplicate,
    }, { studentId: student.id, attendanceId: attendance.id });
  } catch (err) {
    console.error('[error]', err && err.stack ? err.stack : err);
    return res.status(500).json({ success: false, result: 'server_error', code: 'SERVER_ERROR', error: 'Error interno del servidor', retryable: true });
  }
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
      include: { student: { include: { grade: true } }, reader: READER_PUBLIC },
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
    // Ausentes: sin registro O con registro en estado AUSENTE (llegada despues de la hora limite,
    // o marcado a mano). Antes los registros AUSENTE no se contaban en ningun lado.
    const absent = Math.max(0, totalStudents - present - late - excused);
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
      include: { student: { include: { grade: true } }, reader: READER_PUBLIC },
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
      include: { reader: READER_PUBLIC, excuses: true },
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
      // Hora de ingreso solo si se marca el dia de hoy: en un dia pasado "ahora" seria una hora falsa.
      create: { date: targetDate, checkInTime: targetDate.getTime() === schoolDate().getTime() && status !== 'ABSENT' ? new Date() : null, status, isManual: true, source: 'MANUAL', studentId },
      include: { student: { include: { grade: true } }, reader: READER_PUBLIC },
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
