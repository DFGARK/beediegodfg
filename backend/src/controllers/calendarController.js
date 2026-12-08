const prisma = require('../lib/prisma');
const { serverError } = require('../lib/errors');
const { parseDateParam, schoolParts } = require('../lib/time');

// Feriados, vacaciones y dias sin clases del colegio. Se excluyen de reportes y de excusas.
const list = async (req, res) => {
  try {
    const year = parseInt(req.query.year, 10) || schoolParts().year;
    if (year < 2000 || year > 2100) return res.status(400).json({ error: 'Anio invalido' });
    const days = await prisma.nonSchoolDay.findMany({
      where: { schoolId: req.user.schoolId, date: { gte: new Date(Date.UTC(year, 0, 1)), lt: new Date(Date.UTC(year + 1, 0, 1)) } },
      orderBy: { date: 'asc' },
    });
    res.json(days);
  } catch (err) { serverError(res, err); }
};

const create = async (req, res) => {
  try {
    const { date, name } = req.body || {};
    const d = parseDateParam(date);
    if (!d) return res.status(400).json({ error: 'Fecha invalida (usa AAAA-MM-DD)' });
    if (typeof name !== 'string' || !name.trim() || name.length > 100) return res.status(400).json({ error: 'Nombre requerido (max 100 caracteres)' });
    const day = await prisma.nonSchoolDay.create({ data: { date: d, name: name.trim(), schoolId: req.user.schoolId } });
    res.status(201).json(day);
  } catch (err) {
    if (err.code === 'P2002') return res.status(409).json({ error: 'Ese dia ya esta registrado' });
    serverError(res, err);
  }
};

const remove = async (req, res) => {
  try {
    const { count } = await prisma.nonSchoolDay.deleteMany({ where: { id: req.params.id, schoolId: req.user.schoolId } });
    if (!count) return res.status(404).json({ error: 'Dia no encontrado' });
    res.json({ message: 'Dia eliminado' });
  } catch (err) { serverError(res, err); }
};

module.exports = { list, create, remove };
