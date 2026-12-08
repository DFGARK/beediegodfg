const prisma = require('../lib/prisma');
const { schoolDate, parseDateParam, classifyArrival } = require('../lib/time');
const { schoolRoom } = require('../lib/socket');
const { publicAttendance } = require('../lib/serializers');

// Fecha pedida (AAAA-MM-DD) o el dia actual del colegio; null si el formato no es valido.
const resolveDate = (value) => (value ? parseDateParam(value) : schoolDate());
const BAD_DATE = { error: 'Fecha invalida (usa AAAA-MM-DD)' };

const registerAttendance = async (req, res) => {
  try {
    const { rfidUid, readerId } = req.body;
    const io = req.app.get('io');

    const student = await prisma.student.findUnique({
      where: { rfidUid },
      include: { grade: true, school: true },
    });

    if (!student) {
      // Solo se avisa a la sala del colegio dueno del lector; un lector inexistente no genera eventos.
      const reader = readerId
        ? await prisma.reader.findUnique({ where: { id: readerId }, select: { schoolId: true } })
        : null;
      if (reader) {
        await prisma.readerLog.create({
          data: { event: 'UNKNOWN_UID', message: `UID desconocido: ${rfidUid}`, rfidUid, readerId },
        }).catch(() => {});
        io?.to(schoolRoom(reader.schoolId)).emit('rfid:unknown', { rfidUid, readerId });
      }
      return res.status(404).json({ error: 'Estudiante no encontrado', rfidUid });
    }

    // Dia y puntualidad se calculan en la zona horaria del colegio, no en la del servidor.
    const now = new Date();
    const today = schoolDate(now);
    const status = classifyArrival(now, student.school.entryTime, student.school.lateTime);

    const attendance = await prisma.attendance.upsert({
      where: { studentId_date: { studentId: student.id, date: today } },
      update: {},
      create: { date: today, checkInTime: now, status, studentId: student.id, readerId: readerId || null },
      include: { student: { include: { grade: true } }, reader: true },
    });

    if (readerId) {
      await prisma.reader.update({
        where: { id: readerId },
        data: { isOnline: true, lastSeen: now },
      }).catch(() => {});
    }

    io?.to(schoolRoom(student.schoolId)).emit('attendance:new', publicAttendance(attendance));
    res.json(attendance);
  } catch (err) { res.status(500).json({ error: err.message }); }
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
  } catch (err) { res.status(500).json({ error: err.message }); }
};

const getStats = async (req, res) => {
  try {
    const { date, section } = req.query;
    const targetDate = resolveDate(date);
    if (!targetDate) return res.status(400).json(BAD_DATE);

    const totalStudents = await prisma.student.count({
      where: { schoolId: req.user.schoolId, isActive: true, ...(section && { grade: { section } }) },
    });

    const attendances = await prisma.attendance.findMany({
      where: { date: targetDate, student: { schoolId: req.user.schoolId, ...(section && { grade: { section } }) } },
    });

    const present = attendances.filter(a => a.status === 'PRESENT').length;
    const late = attendances.filter(a => a.status === 'LATE').length;
    const excused = attendances.filter(a => a.status === 'EXCUSED').length;
    const recorded = attendances.length;
    const absent = Math.max(0, totalStudents - recorded);
    const rate = totalStudents > 0 ? Math.round(((present + late + excused) / totalStudents) * 100) : 0;

    res.json({ total: totalStudents, present, late, absent, excused, rate });
  } catch (err) { res.status(500).json({ error: err.message }); }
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
  } catch (err) { res.status(500).json({ error: err.message }); }
};

const getStudentHistory = async (req, res) => {
  try {
    const history = await prisma.attendance.findMany({
      where: { studentId: req.params.id },
      include: { reader: true, excuses: true },
      orderBy: { date: 'desc' },
      take: 120,
    });
    res.json(history);
  } catch (err) { res.status(500).json({ error: err.message }); }
};

const manualAttendance = async (req, res) => {
  try {
    const { studentId, status, date } = req.body;
    const io = req.app.get('io');
    const targetDate = resolveDate(date);
    if (!targetDate) return res.status(400).json(BAD_DATE);

    const attendance = await prisma.attendance.upsert({
      where: { studentId_date: { studentId, date: targetDate } },
      update: { status, isManual: true },
      create: { date: targetDate, checkInTime: new Date(), status, isManual: true, studentId },
      include: { student: { include: { grade: true } }, reader: true },
    });

    io?.to(schoolRoom(req.user.schoolId)).emit('attendance:updated', publicAttendance(attendance));
    res.json(publicAttendance(attendance));
  } catch (err) { res.status(500).json({ error: err.message }); }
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

    const result = grades.map(g => {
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
  } catch (err) { res.status(500).json({ error: err.message }); }
};

module.exports = { registerAttendance, getToday, getStats, getByDate, getStudentHistory, manualAttendance, statsByGrade };
