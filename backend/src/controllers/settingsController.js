const bcrypt = require('bcryptjs');
const prisma = require('../lib/prisma');

const getSchool = async (req, res) => {
  try {
    const school = await prisma.school.findUnique({ where: { id: req.user.schoolId } });
    res.json(school);
  } catch (err) { res.status(500).json({ error: err.message }); }
};

const ROLES = ['ADMIN', 'DIRECTOR', 'TEACHER', 'SECRETARY'];
const ALLOWED_LOGO = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/;
const MAX_LOGO_LENGTH = 3 * 1024 * 1024; // ~2 MB de imagen en base64

const updateSchool = async (req, res) => {
  try {
    const { name, address, phone, email, primaryColor, entryTime, lateTime } = req.body;
    let { logoUrl } = req.body;
    if (logoUrl === '') logoUrl = null;
    if (logoUrl) {
      if (!ALLOWED_LOGO.test(logoUrl)) {
        return res.status(400).json({ error: 'El logo debe ser una imagen PNG, JPG o WebP' });
      }
      if (logoUrl.length > MAX_LOGO_LENGTH) {
        return res.status(400).json({ error: 'El logo es demasiado grande (maximo 2 MB)' });
      }
    }
    const school = await prisma.school.update({
      where: { id: req.user.schoolId },
      data: { name, address, phone, email, logoUrl, primaryColor, entryTime, lateTime },
    });
    res.json(school);
  } catch (err) { res.status(500).json({ error: err.message }); }
};

const getUsers = async (req, res) => {
  try {
    const users = await prisma.user.findMany({
      where: { schoolId: req.user.schoolId },
      select: { id: true, email: true, firstName: true, lastName: true, role: true, isActive: true, createdAt: true },
      orderBy: { firstName: 'asc' },
    });
    res.json(users);
  } catch (err) { res.status(500).json({ error: err.message }); }
};

const createUser = async (req, res) => {
  try {
    const { email, password, firstName, lastName, role } = req.body || {};
    if (typeof email !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error: 'Correo invalido' });
    if (typeof password !== 'string' || password.length < 8) return res.status(400).json({ error: 'La contrasena debe tener al menos 8 caracteres' });
    if (typeof firstName !== 'string' || !firstName.trim() || typeof lastName !== 'string' || !lastName.trim()) {
      return res.status(400).json({ error: 'Nombre y apellido requeridos' });
    }
    if (role !== undefined && !ROLES.includes(role)) return res.status(400).json({ error: 'Rol invalido' });
    const passwordHash = await bcrypt.hash(password, 10);
    const user = await prisma.user.create({
      data: { email: email.trim().toLowerCase(), passwordHash, firstName, lastName, role: role || 'TEACHER', schoolId: req.user.schoolId },
      select: { id: true, email: true, firstName: true, lastName: true, role: true, isActive: true },
    });
    res.status(201).json(user);
  } catch (err) {
    if (err.code === 'P2002') return res.status(409).json({ error: 'Ya existe un usuario con ese correo' });
    res.status(500).json({ error: err.message });
  }
};

const deleteUser = async (req, res) => {
  try {
    if (req.params.id === req.user.id) return res.status(400).json({ error: 'No puedes desactivar tu propio usuario' });
    const { count } = await prisma.user.updateMany({
      where: { id: req.params.id, schoolId: req.user.schoolId },
      data: { isActive: false },
    });
    if (!count) return res.status(404).json({ error: 'Usuario no encontrado' });
    res.json({ message: 'Usuario desactivado' });
  } catch (err) { res.status(500).json({ error: err.message }); }
};

module.exports = { getSchool, updateSchool, getUsers, createUser, deleteUser };
