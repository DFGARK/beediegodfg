const prisma = require('../lib/prisma');
const { verifyGuardian, familyEnabled } = require('../lib/family');
const { serverError } = require('../lib/errors');

// Sesion de encargado (ATTENDVO Family). Revisa en la BD en cada peticion: cuenta desactivada,
// contrasena cambiada (tokenVersion) o modulo apagado cortan el acceso de inmediato.
module.exports = async (req, res, next) => {
  const token = req.headers.authorization?.split(' ')[1];
  if (!token) return res.status(401).json({ error: 'Inicia sesión', code: 'NO_SESSION' });
  let p;
  try { p = verifyGuardian(token); } catch { return res.status(401).json({ error: 'Tu sesión venció. Vuelve a entrar.', code: 'BAD_SESSION' }); }
  if (p.typ !== 'guardian') return res.status(401).json({ error: 'Sesión no válida', code: 'BAD_SESSION' });
  try {
    const g = await prisma.guardian.findUnique({
      where: { id: p.gid },
      select: { id: true, schoolId: true, email: true, firstName: true, lastName: true, isActive: true, tokenVersion: true, isDemo: true },
    });
    if (!g || !g.isActive || g.tokenVersion !== p.tv || g.schoolId !== p.sid) return res.status(401).json({ error: 'Tu acceso fue desactivado o cambió tu contraseña', code: 'REVOKED' });
    if (!(await familyEnabled(g.schoolId))) return res.status(403).json({ error: 'ATTENDVO Family no está disponible por ahora', code: 'FAMILY_DISABLED' });
    req.guardian = g;
    next();
  } catch (err) { serverError(res, err); }
};
