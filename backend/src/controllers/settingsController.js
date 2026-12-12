const bcrypt = require('bcryptjs');
const { serverError } = require('../lib/errors');
const prisma = require('../lib/prisma');

const getSchool = async (req, res) => {
  try {
    const school = await prisma.school.findUnique({ where: { id: req.user.schoolId } });
    res.json(school);
  } catch (err) { serverError(res, err); }
};

const ROLES = require('../lib/roles').ALL_ROLES;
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
  } catch (err) { serverError(res, err); }
};

const getUsers = async (req, res) => {
  try {
    const users = await prisma.user.findMany({
      where: { schoolId: req.user.schoolId },
      select: { id: true, email: true, firstName: true, lastName: true, role: true, isActive: true, createdAt: true },
      orderBy: { firstName: 'asc' },
    });
    res.json(users);
  } catch (err) { serverError(res, err); }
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
    serverError(res, err);
  }
};

// Editar un usuario del colegio: nombre, rol, activo/inactivo y restablecer contrasena.
// El administrador no puede quitarse su propio rol ni desactivarse (se quedaria fuera).
const updateUser = async (req, res) => {
  try {
    const { firstName, lastName, role, isActive, password } = req.body || {};
    const data = {};
    if (firstName !== undefined) {
      if (typeof firstName !== 'string' || !firstName.trim()) return res.status(400).json({ error: 'Nombre requerido' });
      data.firstName = firstName.trim();
    }
    if (lastName !== undefined) {
      if (typeof lastName !== 'string' || !lastName.trim()) return res.status(400).json({ error: 'Apellido requerido' });
      data.lastName = lastName.trim();
    }
    if (role !== undefined) {
      if (!ROLES.includes(role)) return res.status(400).json({ error: 'Rol invalido' });
      data.role = role;
    }
    if (isActive !== undefined) {
      if (typeof isActive !== 'boolean') return res.status(400).json({ error: 'Estado invalido' });
      data.isActive = isActive;
    }
    if (password !== undefined && password !== '') {
      if (typeof password !== 'string' || password.length < 8 || password.length > 200) {
        return res.status(400).json({ error: 'La contrasena debe tener al menos 8 caracteres' });
      }
      data.passwordHash = await bcrypt.hash(password, 10);
    }
    if (!Object.keys(data).length) return res.status(400).json({ error: 'Nada que cambiar' });
    if (req.params.id === req.user.id && ((data.role && data.role !== req.user.role) || data.isActive === false)) {
      return res.status(400).json({ error: 'No puedes cambiar tu propio rol ni desactivarte' });
    }
    const { count } = await prisma.user.updateMany({
      where: { id: req.params.id, schoolId: req.user.schoolId },
      data,
    });
    if (!count) return res.status(404).json({ error: 'Usuario no encontrado' });
    const user = await prisma.user.findUnique({
      where: { id: req.params.id },
      select: { id: true, email: true, firstName: true, lastName: true, role: true, isActive: true },
    });
    res.json(user);
  } catch (err) { serverError(res, err); }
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
  } catch (err) { serverError(res, err); }
};

module.exports = { getSchool, updateSchool, getUsers, createUser, updateUser, deleteUser };
