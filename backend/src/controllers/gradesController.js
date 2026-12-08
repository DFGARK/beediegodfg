const prisma = require('../lib/prisma');
const { serverError } = require('../lib/errors');

const getGrades = async (req, res) => {
  try {
    const grades = await prisma.grade.findMany({
      where: { schoolId: req.user.schoolId },
      include: { _count: { select: { students: { where: { isActive: true } } } } },
      orderBy: [{ name: 'asc' }, { section: 'asc' }],
    });
    res.json(grades);
  } catch (err) { serverError(res, err); }
};

const createGrade = async (req, res) => {
  try {
    const { name, section, year } = req.body || {};
    if (typeof name !== 'string' || !name.trim() || typeof section !== 'string' || !section.trim()) {
      return res.status(400).json({ error: 'Nombre y seccion requeridos' });
    }
    const grade = await prisma.grade.create({
      data: { name, section, year: year || 2026, schoolId: req.user.schoolId },
    });
    res.status(201).json(grade);
  } catch (err) { serverError(res, err); }
};

const deleteGrade = async (req, res) => {
  try {
    const grade = await prisma.grade.findFirst({
      where: { id: req.params.id, schoolId: req.user.schoolId },
      include: { _count: { select: { students: true } } },
    });
    if (!grade) return res.status(404).json({ error: 'Grado no encontrado' });
    // No se borran grados con estudiantes (ni se pierden sus datos): hay que reasignarlos primero.
    if (grade._count.students > 0) return res.status(409).json({ error: 'El grado tiene estudiantes asignados' });
    await prisma.grade.delete({ where: { id: grade.id } });
    res.json({ message: 'Grado eliminado' });
  } catch (err) { serverError(res, err); }
};

module.exports = { getGrades, createGrade, deleteGrade };
