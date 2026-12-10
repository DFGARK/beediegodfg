// ATTENDVO Family: interruptor, sesiones de encargados y alcance (solo sus hijos autorizados).
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const prisma = require('./prisma');

// Doble llave: el servidor debe permitirlo (FAMILY_ENABLED=true en Render) Y el colegio debe
// encenderlo en Configuracion. Sin la variable, el modulo queda apagado aunque alguien active el interruptor.
const serverAllows = () => process.env.FAMILY_ENABLED === 'true';

async function familyEnabled(schoolId) {
  if (!serverAllows()) return false;
  const s = await prisma.school.findUnique({ where: { id: schoolId }, select: { familyEnabled: true } });
  return Boolean(s && s.familyEnabled);
}

// Secreto propio para los tokens de encargados: un token de padre jamas sirve en el panel del personal.
const secret = () => `${process.env.JWT_SECRET}::attendvo-family`;
const signGuardian = (g) => jwt.sign({ gid: g.id, sid: g.schoolId, tv: g.tokenVersion || 0, typ: 'guardian' }, secret(), { algorithm: 'HS256', expiresIn: '30d' });
const verifyGuardian = (token) => jwt.verify(token, secret(), { algorithms: ['HS256'] });

// Token de un solo uso (invitacion / recuperacion): se entrega el valor, se guarda solo el hash.
const newToken = () => {
  const value = crypto.randomBytes(32).toString('base64url');
  return { value, hash: sha256(value) };
};
const sha256 = (v) => crypto.createHash('sha256').update(String(v)).digest('hex');

// Estudiantes que el encargado puede ver: vinculo activo y estudiante del mismo colegio.
async function childIds(guardianId, schoolId) {
  const links = (await prisma.guardianStudent.findMany({
    where: { guardianId, schoolId, isActive: true },
    select: { studentId: true },
  })) || [];
  return links.map(l => l.studentId);
}
async function isChild(guardianId, schoolId, studentId) {
  if (typeof studentId !== 'string') return false;
  const link = await prisma.guardianStudent.findFirst({ where: { guardianId, schoolId, studentId, isActive: true }, select: { id: true } });
  return Boolean(link);
}

const validPassword = (p) => typeof p === 'string' && p.length >= 8 && p.length <= 128 && /[A-Za-z]/.test(p) && /\d/.test(p);
const normEmail = (e) => (typeof e === 'string' ? e.trim().toLowerCase() : '');
const validEmail = (e) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(e) && e.length <= 160;

module.exports = { serverAllows, familyEnabled, signGuardian, verifyGuardian, newToken, sha256, childIds, isChild, validPassword, normEmail, validEmail };
