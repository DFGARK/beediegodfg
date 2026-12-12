// Instalacion inicial de ATTENDVO (solo funciona con la base VACIA y con el codigo SETUP_TOKEN del servidor).
// Dos caminos: crear el colegio y el primer administrador, o restaurar un respaldo completo.
// Cuando ya hay un colegio o un usuario, todo esto responde 409 y queda sin efecto.
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const prisma = require('../lib/prisma');
const B = require('../lib/backup');
const { createLimiter } = require('../lib/rateLimit');
const { serverError } = require('../lib/errors');

const limiter = createLimiter({ max: 10, windowMs: 15 * 60_000 });
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

async function isEmpty() {
  const [schools, users] = await Promise.all([prisma.school.count(), prisma.user.count()]);
  return schools === 0 && users === 0;
}
function tokenOk(given) {
  const real = process.env.SETUP_TOKEN || '';
  if (real.length < 16 || typeof given !== 'string') return false;
  const a = crypto.createHash('sha256').update(given).digest();
  const b = crypto.createHash('sha256').update(real).digest();
  return crypto.timingSafeEqual(a, b);
}
// Comprueba codigo, limite de intentos y base vacia. Devuelve true si se puede seguir.
async function guard(req, res, token) {
  const ip = req.ip || 'x';
  const wait = limiter.blockedFor(ip);
  if (wait) return res.status(429).json({ error: `Demasiados intentos. Espera ${Math.ceil(wait / 60)} min.` }), false;
  if (!(process.env.SETUP_TOKEN || '').length) return res.status(403).json({ error: 'La instalacion inicial esta desactivada en este servidor (falta SETUP_TOKEN).', code: 'SETUP_DISABLED' }), false;
  if (!tokenOk(token)) { limiter.fail(ip); return res.status(403).json({ error: 'Codigo de instalacion incorrecto.', code: 'BAD_TOKEN' }), false; }
  if (!(await isEmpty())) return res.status(409).json({ error: 'ATTENDVO ya esta instalado en esta base.', code: 'ALREADY_INSTALLED' }), false;
  return true;
}

exports.status = async (req, res) => {
  try {
    res.json({ needsSetup: await isEmpty(), enabled: (process.env.SETUP_TOKEN || '').length >= 16, backupKey: (() => { try { return !!B.envKey(); } catch { return false; } })() });
  } catch (e) { serverError(res, e); }
};

exports.install = async (req, res) => {
  try {
    const b = req.body || {};
    if (!(await guard(req, res, b.token))) return;
    const schoolName = String(b.schoolName || '').trim();
    const schoolCode = String(b.schoolCode || '').trim().toLowerCase().replace(/[^a-z0-9-]/g, '');
    const firstName = String(b.firstName || '').trim();
    const lastName = String(b.lastName || '').trim() || null;
    const email = String(b.email || '').trim().toLowerCase();
    const password = b.password;
    const errors = [];
    if (schoolName.length < 3 || schoolName.length > 120) errors.push('Nombre del colegio (3 a 120 letras).');
    if (schoolCode.length < 2 || schoolCode.length > 40) errors.push('Codigo del colegio (2 a 40, solo letras, numeros y guiones).');
    if (!firstName || firstName.length > 80) errors.push('Nombre del administrador.');
    if (!EMAIL.test(email) || email.length > 254) errors.push('Correo del administrador.');
    if (typeof password !== 'string' || password.length < 10 || password.length > 200) errors.push('La contrasena debe tener al menos 10 caracteres.');
    if (errors.length) return res.status(400).json({ error: errors.join(' '), code: 'INVALID' });

    const passwordHash = await bcrypt.hash(password, 12);
    const out = await prisma.$transaction(async (tx) => {
      const school = await tx.school.create({ data: { name: schoolName, code: schoolCode } });
      const user = await tx.user.create({ data: { email, passwordHash, firstName, lastName, role: 'ADMIN', schoolId: school.id } });
      return { school: { id: school.id, name: school.name, code: school.code }, admin: { id: user.id, email: user.email } };
    });
    limiter.reset(req.ip || 'x');
    res.status(201).json(out);
  } catch (e) { serverError(res, e); }
};

// Antes de LEER el archivo (hasta 200 MB) se revisa el codigo y que la base este vacia: sin esto,
// cualquiera podia mandar cuerpos enormes sin codigo y agotar la memoria del servidor (512 MB).
exports.preRestore = async (req, res, next) => {
  try {
    if (await guard(req, res, req.get('x-setup-token'))) next();
  } catch (e) { serverError(res, e); }
};

// Cuerpo: el archivo .atbk tal cual (application/octet-stream).
// Cabeceras: x-setup-token (obligatoria) y x-backup-key (opcional, si el respaldo usa otra clave que la del servidor).
exports.restore = async (req, res) => {
  try {
    if (!(await guard(req, res, req.get('x-setup-token')))) return;
    if (!Buffer.isBuffer(req.body) || !req.body.length) return res.status(400).json({ error: 'Falta el archivo de respaldo.', code: 'NO_FILE' });
    let key;
    try { key = B.parseKey(req.get('x-backup-key')) || B.envKey(); } catch (e) { return res.status(400).json({ error: e.message, code: e.code }); }
    if (!key) return res.status(400).json({ error: 'Falta la clave del respaldo.', code: 'NO_KEY' });
    const r = await B.restoreBackup(req.body, { key });
    limiter.reset(req.ip || 'x');
    res.json(r);
  } catch (e) {
    if (e instanceof B.BackupError) return res.status(400).json({ error: e.message, code: e.code });
    serverError(res, e);
  }
};
