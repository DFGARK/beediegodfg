const prisma = require('../lib/prisma');
const { serverError } = require('../lib/errors');
const { schoolParts } = require('../lib/time');
const { ownStudent, ownGrade, pick } = require('../lib/tenant');

// Campos que el formulario puede enviar. Nada mas se acepta (schoolId, id, createdAt, etc.).
const STUDENT_FIELDS = ['studentCode', 'firstName', 'lastName', 'email', 'phone', 'rfidUid', 'birthDate', 'address', 'gradeId', 'isActive'];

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
  for (const k of ['email', 'phone', 'address', 'rfidUid']) {
    if (data[k] !== undefined && data[k] !== null && typeof data[k] !== 'string') return { error: `${k} invalido` };
    if (data[k] === '') data[k] = null;
  }
  if (data.rfidUid && data.rfidUid.length > 64) return { error: 'rfidUid invalido' };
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
    const { search, gradeId, section, grade, isActive } = req.query;
    const limit = Math.min(500, Math.max(1, parseInt(req.query.limit, 10) || 0)) || undefined;
    // Cada palabra debe aparecer en nombre, apellido o codigo ("andrea lopez" encuentra "Andrea Lopez").
    const terms = String(search || '').trim().split(/\s+/).filter(Boolean).slice(0, 5);
    const gradeFilter = (grade || section) ? { grade: { ...(grade && { name: String(grade) }), ...(section && { section: String(section) }) } } : {};
    const students = await prisma.student.findMany({
      where: {
        schoolId: req.user.schoolId,
        ...(isActive !== undefined && { isActive: isActive === 'true' }),
        ...(gradeId && { gradeId }),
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
      include: { reader: true },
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
    if (!(await ownStudent(req.params.id, req.user.schoolId))) return res.status(404).json({ error: 'Estudiante no encontrado' });
    if (data.gradeId !== undefined && !(await ownGrade(data.gradeId, req.user.schoolId))) {
      return res.status(400).json({ error: 'Grado invalido' });
    }
    const student = await prisma.student.update({ where: { id: req.params.id }, data, include: { grade: true } });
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
    if (!(await ownStudent(req.params.id, req.user.schoolId))) return res.status(404).json({ error: 'Estudiante no encontrado' });
    const student = await prisma.student.update({
      where: { id: req.params.id },
      data: { rfidUid: rfidUid || null },
    });
    res.json(student);
  } catch (err) {
    if (duplicate(err)) return res.status(409).json({ error: 'Esa tarjeta ya esta asignada a otro estudiante' });
    serverError(res, err);
  }
};

const deleteStudent = async (req, res) => {
  try {
    if (!(await ownStudent(req.params.id, req.user.schoolId))) return res.status(404).json({ error: 'Estudiante no encontrado' });
    await prisma.student.update({ where: { id: req.params.id }, data: { isActive: false } });
    res.json({ message: 'Estudiante desactivado' });
  } catch (err) { serverError(res, err); }
};

module.exports = { getStudents, getStudent, getStudentStats, createStudent, updateStudent, assignRfid, deleteStudent };
