const jwt = require('jsonwebtoken');
const prisma = require('../lib/prisma');
const { serverError } = require('../lib/errors');

// Verifica el JWT y ademas consulta la BD: un usuario desactivado o eliminado pierde el acceso
// de inmediato (antes el token seguia valiendo hasta 7 dias) y el rol/colegio vigentes son los
// de la BD, no los que quedaron escritos en el token.
module.exports = async (req, res, next) => {
  const token = req.headers.authorization?.split(' ')[1];
  if (!token) return res.status(401).json({ error: 'Token requerido' });
  let payload;
  try {
    payload = jwt.verify(token, process.env.JWT_SECRET, { algorithms: ['HS256'] });
  } catch {
    return res.status(401).json({ error: 'Token invalido' });
  }
  try {
    const user = await prisma.user.findUnique({
      where: { id: payload.id },
      select: { id: true, email: true, firstName: true, role: true, schoolId: true, isActive: true },
    });
    if (!user || !user.isActive) return res.status(401).json({ error: 'Sesion no valida' });
    req.user = { id: user.id, email: user.email, firstName: user.firstName, role: user.role, schoolId: user.schoolId };
    next();
  } catch (err) {
    serverError(res, err);
  }
};
