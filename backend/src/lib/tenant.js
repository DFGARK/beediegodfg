const prisma = require('./prisma');

// Comprobaciones de pertenencia al colegio del usuario. Un id de otro colegio se trata como
// inexistente (devuelve null), para que no se pueda leer ni modificar datos ajenos ni saber que existen.
const ownStudent = (id, schoolId, select = { id: true }) =>
  prisma.student.findFirst({ where: { id, schoolId }, select });
const ownGrade = (id, schoolId) => prisma.grade.findFirst({ where: { id, schoolId }, select: { id: true } });
const ownReader = (id, schoolId) => prisma.reader.findFirst({ where: { id, schoolId }, select: { id: true } });

// Elige solo los campos permitidos de un objeto (evita asignacion masiva desde req.body).
function pick(obj, keys) {
  const out = {};
  for (const k of keys) if (obj && obj[k] !== undefined) out[k] = obj[k];
  return out;
}

module.exports = { ownStudent, ownGrade, ownReader, pick };
