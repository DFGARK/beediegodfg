// Alcance (todo el colegio / grados / secciones / estudiantes) compartido por el calendario y el
// registro masivo.
const prisma = require('./prisma');

const SCOPES = ['SCHOOL', 'GRADES', 'SECTIONS', 'STUDENTS'];
const MAX_SCOPE_ITEMS = 1000;
const strs = (v) => Array.isArray(v) && v.every(x => typeof x === 'string' && x.length > 0 && x.length <= 100);

/**
 * Valida el alcance de un cuerpo de peticion y comprueba que todo pertenezca al colegio.
 * Devuelve { scope, scopes: [{gradeName|gradeId|studentId}] } o { error }.
 */
async function parseScope(body, schoolId) {
  const scope = body.scope || 'SCHOOL';
  if (!SCOPES.includes(scope)) return { error: 'Alcance invalido' };
  if (scope === 'SCHOOL') return { scope, scopes: [] };
  const key = { GRADES: 'gradeNames', SECTIONS: 'gradeIds', STUDENTS: 'studentIds' }[scope];
  const list = body[key];
  if (!strs(list) || !list.length) return { error: `Indica al menos un elemento en ${key}` };
  const items = [...new Set(list)];
  if (items.length > MAX_SCOPE_ITEMS) return { error: `Maximo ${MAX_SCOPE_ITEMS} elementos en el alcance` };
  if (scope === 'GRADES') {
    const found = await prisma.grade.findMany({ where: { schoolId, name: { in: items } }, select: { name: true } });
    const ok = new Set((found || []).map(g => g.name));
    if (items.some(n => !ok.has(n))) return { error: 'Algun grado no existe en este colegio' };
    return { scope, scopes: items.map(gradeName => ({ gradeName })) };
  }
  if (scope === 'SECTIONS') {
    const found = await prisma.grade.findMany({ where: { schoolId, id: { in: items } }, select: { id: true } });
    if ((found || []).length !== items.length) return { error: 'Alguna seccion no existe en este colegio' };
    return { scope, scopes: items.map(gradeId => ({ gradeId })) };
  }
  const found = await prisma.student.findMany({ where: { schoolId, id: { in: items } }, select: { id: true } });
  if ((found || []).length !== items.length) return { error: 'Algun estudiante no existe en este colegio' };
  return { scope, scopes: items.map(studentId => ({ studentId })) };
}

// Condicion de Prisma para los estudiantes ACTIVOS de un alcance.
function scopeStudentWhere(schoolId, scope, scopes) {
  const base = { schoolId, isActive: true };
  switch (scope) {
    case 'GRADES': return { ...base, grade: { name: { in: scopes.map(s => s.gradeName) } } };
    case 'SECTIONS': return { ...base, gradeId: { in: scopes.map(s => s.gradeId) } };
    case 'STUDENTS': return { ...base, id: { in: scopes.map(s => s.studentId) } };
    default: return base;
  }
}

module.exports = { parseScope, scopeStudentWhere, SCOPES };
