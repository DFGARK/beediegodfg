const prisma = require('../lib/prisma');
const { ownStudent } = require('../lib/tenant');

const TYPES = ['MEDICAL', 'FAMILY', 'OFFICIAL', 'OTHER'];

const getExcuses = async (req, res) => {
  try {
    const { studentId } = req.query;
    const excuses = await prisma.excuse.findMany({
      where: {
        student: { schoolId: req.user.schoolId },
        ...(studentId && { studentId }),
      },
      include: { student: { include: { grade: true } }, attendance: true },
      orderBy: { createdAt: 'desc' },
    });
    res.json(excuses);
  } catch (err) { res.status(500).json({ error: err.message }); }
};

const createExcuse = async (req, res) => {
  try {
    const { studentId, attendanceId, reason, description, type } = req.body || {};
    if (typeof studentId !== 'string' || !(await ownStudent(studentId, req.user.schoolId))) {
      return res.status(404).json({ error: 'Estudiante no encontrado' });
    }
    if (typeof reason !== 'string' || !reason.trim()) return res.status(400).json({ error: 'El motivo es requerido' });
    if (type !== undefined && !TYPES.includes(type)) return res.status(400).json({ error: 'Tipo de excusa invalido' });
    if (attendanceId) {
      const att = await prisma.attendance.findFirst({ where: { id: attendanceId, studentId }, select: { id: true } });
      if (!att) return res.status(400).json({ error: 'La asistencia no corresponde al estudiante' });
    }
    const excuse = await prisma.excuse.create({
      data: {
        studentId,
        attendanceId: attendanceId || null,
        reason,
        description,
        type: type || 'OTHER',
        approvedBy: req.user.firstName || req.user.email,
      },
      include: { student: { include: { grade: true } }, attendance: true },
    });

    if (attendanceId) {
      await prisma.attendance.update({
        where: { id: attendanceId },
        data: { status: 'EXCUSED' },
      });
    }

    res.status(201).json(excuse);
  } catch (err) { res.status(500).json({ error: err.message }); }
};

const deleteExcuse = async (req, res) => {
  try {
    const { count } = await prisma.excuse.deleteMany({
      where: { id: req.params.id, student: { schoolId: req.user.schoolId } },
    });
    if (!count) return res.status(404).json({ error: 'Excusa no encontrada' });
    res.json({ message: 'Excusa eliminada' });
  } catch (err) { res.status(500).json({ error: err.message }); }
};

module.exports = { getExcuses, createExcuse, deleteExcuse };
