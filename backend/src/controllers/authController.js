const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const prisma = require('../lib/prisma');
const { serverError } = require('../lib/errors');
const { createLimiter } = require('../lib/rateLimit');

// 10 intentos fallidos por IP+correo cada 15 minutos.
const limiter = createLimiter({ max: 10, windowMs: 15 * 60 * 1000 });
// Hash de relleno para que "usuario inexistente" tarde lo mismo que "contrasena incorrecta".
const DUMMY_HASH = bcrypt.hashSync('relleno-no-es-una-contrasena', 10);

const login = async (req, res) => {
  try {
    const { email, password } = req.body || {};
    if (typeof email !== 'string' || typeof password !== 'string' || !email || !password || email.length > 254 || password.length > 200) {
      return res.status(400).json({ error: 'Correo y contrasena requeridos' });
    }
    const key = `${req.ip}|${email.trim().toLowerCase()}`;
    const wait = limiter.blockedFor(key);
    if (wait) {
      res.setHeader('Retry-After', String(wait));
      return res.status(429).json({ error: 'Demasiados intentos. Intenta de nuevo mas tarde.' });
    }

    // Sin distinguir mayusculas: los usuarios creados antes de normalizar el correo siguen entrando.
    const user = await prisma.user.findFirst({
      where: { email: { equals: email.trim(), mode: 'insensitive' } },
      include: { school: true },
    });
    const valid = await bcrypt.compare(password, user ? user.passwordHash : DUMMY_HASH);
    if (!user || !user.isActive || !valid) {
      limiter.fail(key);
      return res.status(401).json({ error: 'Credenciales invalidas' });
    }
    limiter.reset(key);

    const token = jwt.sign(
      { id: user.id, email: user.email, role: user.role, schoolId: user.schoolId, firstName: user.firstName },
      process.env.JWT_SECRET,
      { expiresIn: process.env.JWT_EXPIRES_IN || '7d', algorithm: 'HS256' }
    );
    const { passwordHash, ...safe } = user;
    res.json({ token, user: safe });
  } catch (err) {
    serverError(res, err);
  }
};

const me = async (req, res) => {
  try {
    const user = await prisma.user.findUnique({ where: { id: req.user.id }, include: { school: true } });
    if (!user) return res.status(401).json({ error: 'Sesion no valida' });
    const { passwordHash, ...safe } = user;
    res.json(safe);
  } catch (err) {
    serverError(res, err);
  }
};

// Cambio de la propia contrasena. Pide la actual para que una sesion abierta y olvidada
// en otra computadora no baste para quedarse con la cuenta.
const changePassword = async (req, res) => {
  try {
    const { currentPassword, newPassword } = req.body || {};
    if (typeof currentPassword !== 'string' || !currentPassword || currentPassword.length > 200) {
      return res.status(400).json({ error: 'Escribe tu contrasena actual' });
    }
    if (typeof newPassword !== 'string' || newPassword.length < 8 || newPassword.length > 200) {
      return res.status(400).json({ error: 'La nueva contrasena debe tener al menos 8 caracteres' });
    }
    const key = `pw|${req.user.id}`;
    const wait = limiter.blockedFor(key);
    if (wait) {
      res.setHeader('Retry-After', String(wait));
      return res.status(429).json({ error: 'Demasiados intentos. Intenta de nuevo mas tarde.' });
    }
    const user = await prisma.user.findUnique({ where: { id: req.user.id }, select: { id: true, passwordHash: true } });
    if (!user) return res.status(401).json({ error: 'Sesion no valida' });
    if (!(await bcrypt.compare(currentPassword, user.passwordHash))) {
      limiter.fail(key);
      return res.status(400).json({ error: 'La contrasena actual no es correcta' });
    }
    limiter.reset(key);
    const passwordHash = await bcrypt.hash(newPassword, 10);
    await prisma.user.update({ where: { id: user.id }, data: { passwordHash } });
    res.json({ message: 'Contrasena actualizada' });
  } catch (err) {
    serverError(res, err);
  }
};

module.exports = { login, me, changePassword };
