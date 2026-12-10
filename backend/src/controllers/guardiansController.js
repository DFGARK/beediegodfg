// Padres y encargados — administracion desde ATTENDVO (personal del colegio).
// Solo el colegio crea vinculos encargado <-> estudiante. Todo cambio queda en AuditLog.
const ExcelJS = require('exceljs');
const prisma = require('../lib/prisma');
const { serverError } = require('../lib/errors');
const { writeAudit } = require('../lib/audit');
const F = require('../lib/family');
const notify = require('../lib/notify');

const INVITE_DAYS = 7;
const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const text = (v, n) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, n) : null);
const phoneOk = (p) => /^\+?[0-9]{8,15}$/.test(p);
const normPhone = (p) => (typeof p === 'string' ? p.replace(/[\s()-]/g, '') : '');

const accountState = (g) => (!g.isActive ? 'DISABLED' : g.passwordHash ? 'ACTIVE' : (g.inviteExpiresAt && new Date(g.inviteExpiresAt) > new Date() ? 'INVITED' : 'INVITE_EXPIRED'));
const view = (g, links = [], students = new Map()) => ({
  id: g.id, email: g.email, firstName: g.firstName, lastName: g.lastName, phone: g.phone, isDemo: g.isDemo,
  state: accountState(g), lastLoginAt: g.lastLoginAt, createdAt: g.createdAt,
  preferences: { push: g.notifyPush, email: g.notifyEmail, whatsapp: g.notifyWhatsapp, whatsappConsent: Boolean(g.whatsappConsentAt) },
  students: links.filter(l => l.guardianId === g.id && l.isActive).map(l => {
    const s = students.get(l.studentId);
    return s ? { id: s.id, name: `${s.firstName} ${s.lastName}`, studentCode: s.studentCode, grade: s.grade ? `${s.grade.name} ${s.grade.section}` : '', isActive: s.isActive, relationship: l.relationship } : null;
  }).filter(Boolean),
});

async function loadViews(schoolId, guardians) {
  const ids = guardians.map(g => g.id);
  const links = ids.length ? ((await prisma.guardianStudent.findMany({ where: { schoolId, guardianId: { in: ids } } })) || []) : [];
  const sids = [...new Set(links.map(l => l.studentId))];
  const studs = sids.length ? ((await prisma.student.findMany({ where: { id: { in: sids }, schoolId }, select: { id: true, firstName: true, lastName: true, studentCode: true, isActive: true, grade: { select: { name: true, section: true } } } })) || []) : [];
  const map = new Map(studs.map(s => [s.id, s]));
  return guardians.map(g => view(g, links, map));
}

const ownGuardian = (id, schoolId) => prisma.guardian.findFirst({ where: { id, schoolId } });

const list = async (req, res) => {
  try {
    const terms = String(req.query.search || '').trim().split(/\s+/).filter(Boolean).slice(0, 4);
    let where = { schoolId: req.user.schoolId };
    if (req.query.studentId) {
      const links = (await prisma.guardianStudent.findMany({ where: { schoolId: req.user.schoolId, studentId: String(req.query.studentId), isActive: true }, select: { guardianId: true } })) || [];
      where.id = { in: links.map(l => l.guardianId) };
    }
    if (terms.length) where.AND = terms.map(w => ({ OR: [{ firstName: { contains: w, mode: 'insensitive' } }, { lastName: { contains: w, mode: 'insensitive' } }, { email: { contains: w, mode: 'insensitive' } }, { phone: { contains: w } }] }));
    const rows = (await prisma.guardian.findMany({ where, orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }], take: 500 })) || [];
    res.json(await loadViews(req.user.schoolId, rows));
  } catch (err) { serverError(res, err); }
};

// Estudiantes activos del colegio validos para vincular.
async function validStudents(ids, schoolId) {
  if (!Array.isArray(ids) || !ids.length) return [];
  const uniq = [...new Set(ids.filter(x => typeof x === 'string'))].slice(0, 20);
  return (await prisma.student.findMany({ where: { id: { in: uniq }, schoolId, isActive: true }, select: { id: true } })) || [];
}

const create = async (req, res) => {
  try {
    const b = req.body || {};
    const email = F.normEmail(b.email);
    const firstName = text(b.firstName, 80);
    if (!firstName) return res.status(400).json({ error: 'Escribe el nombre' });
    if (!F.validEmail(email)) return res.status(400).json({ error: 'Correo invalido' });
    const phone = b.phone ? normPhone(b.phone) : null;
    if (phone && !phoneOk(phone)) return res.status(400).json({ error: 'Telefono invalido (usa +502 y 8 digitos)' });
    const studs = await validStudents(b.studentIds, req.user.schoolId);
    if (Array.isArray(b.studentIds) && b.studentIds.length && studs.length !== new Set(b.studentIds).size) return res.status(400).json({ error: 'Algun estudiante no existe o esta inactivo' });
    if (await prisma.guardian.findUnique({ where: { email } })) return res.status(409).json({ error: 'Ya existe un encargado con ese correo', code: 'EMAIL_IN_USE' });
    const t = F.newToken();
    const g = await prisma.guardian.create({
      data: { schoolId: req.user.schoolId, email, firstName, lastName: text(b.lastName, 80), phone, inviteTokenHash: t.hash, inviteExpiresAt: new Date(Date.now() + INVITE_DAYS * 86400e3) },
    });
    const who = req.user.firstName || req.user.email;
    for (const s of studs) {
      await prisma.guardianStudent.create({ data: { schoolId: req.user.schoolId, guardianId: g.id, studentId: s.id, relationship: text(b.relationship, 40), createdBy: who } });
    }
    await writeAudit(req.user.schoolId, 'Guardian', g.id, 'CREATE', req.user, { email, students: studs.map(s => s.id) });
    const [v] = await loadViews(req.user.schoolId, [g]);
    res.status(201).json({ guardian: v, invite: { token: t.value, expiresAt: g.inviteExpiresAt, kind: 'activate' } });
  } catch (err) {
    if (err && err.code === 'P2002') return res.status(409).json({ error: 'Ya existe un encargado con ese correo', code: 'EMAIL_IN_USE' });
    serverError(res, err);
  }
};

const update = async (req, res) => {
  try {
    const g = await ownGuardian(req.params.id, req.user.schoolId);
    if (!g) return res.status(404).json({ error: 'Encargado no encontrado' });
    const b = req.body || {};
    const data = {};
    if (b.firstName !== undefined) { const v = text(b.firstName, 80); if (!v) return res.status(400).json({ error: 'Escribe el nombre' }); data.firstName = v; }
    if (b.lastName !== undefined) data.lastName = text(b.lastName, 80);
    if (b.email !== undefined) {
      const e = F.normEmail(b.email); if (!F.validEmail(e)) return res.status(400).json({ error: 'Correo invalido' });
      if (e !== g.email) { data.email = e; data.emailVerifiedAt = null; }
    }
    if (b.phone !== undefined) {
      const p = b.phone ? normPhone(b.phone) : null;
      if (p && !phoneOk(p)) return res.status(400).json({ error: 'Telefono invalido (usa +502 y 8 digitos)' });
      // El consentimiento de WhatsApp es por numero: si cambia, hay que pedirlo de nuevo.
      if (p !== g.phone) Object.assign(data, { phone: p, phoneVerifiedAt: null, whatsappConsentAt: null, notifyWhatsapp: false });
    }
    if (typeof b.notifyPush === 'boolean') data.notifyPush = b.notifyPush;
    if (typeof b.notifyEmail === 'boolean') data.notifyEmail = b.notifyEmail;
    if (typeof b.notifyWhatsapp === 'boolean') {
      if (b.notifyWhatsapp && !g.whatsappConsentAt) return res.status(400).json({ error: 'WhatsApp necesita el consentimiento del propio encargado (lo da desde su perfil en ATTENDVO Family)', code: 'CONSENT_REQUIRED' });
      data.notifyWhatsapp = b.notifyWhatsapp;
    }
    const u = await prisma.guardian.update({ where: { id: g.id }, data });
    await writeAudit(req.user.schoolId, 'Guardian', g.id, 'UPDATE', req.user, { fields: Object.keys(data) });
    const [v] = await loadViews(req.user.schoolId, [u]);
    res.json(v);
  } catch (err) {
    if (err && err.code === 'P2002') return res.status(409).json({ error: 'Ya existe un encargado con ese correo', code: 'EMAIL_IN_USE' });
    serverError(res, err);
  }
};

const link = async (req, res) => {
  try {
    const g = await ownGuardian(req.params.id, req.user.schoolId);
    if (!g) return res.status(404).json({ error: 'Encargado no encontrado' });
    const [s] = await validStudents([req.body && req.body.studentId], req.user.schoolId);
    if (!s) return res.status(400).json({ error: 'Estudiante no encontrado o inactivo' });
    const relationship = text(req.body.relationship, 40);
    await prisma.guardianStudent.upsert({
      where: { guardianId_studentId: { guardianId: g.id, studentId: s.id } },
      update: { isActive: true, relationship },
      create: { schoolId: req.user.schoolId, guardianId: g.id, studentId: s.id, relationship, createdBy: req.user.firstName || req.user.email },
    });
    await writeAudit(req.user.schoolId, 'Guardian', g.id, 'LINK_STUDENT', req.user, { studentId: s.id });
    const [v] = await loadViews(req.user.schoolId, [g]);
    res.json(v);
  } catch (err) { serverError(res, err); }
};

const unlink = async (req, res) => {
  try {
    const g = await ownGuardian(req.params.id, req.user.schoolId);
    if (!g) return res.status(404).json({ error: 'Encargado no encontrado' });
    await prisma.guardianStudent.updateMany({ where: { guardianId: g.id, studentId: req.params.studentId, schoolId: req.user.schoolId }, data: { isActive: false } });
    await writeAudit(req.user.schoolId, 'Guardian', g.id, 'UNLINK_STUDENT', req.user, { studentId: req.params.studentId });
    const [v] = await loadViews(req.user.schoolId, [g]);
    res.json(v);
  } catch (err) { serverError(res, err); }
};

// Desactivar corta las sesiones abiertas de inmediato (tokenVersion).
const setActive = async (req, res) => {
  try {
    const g = await ownGuardian(req.params.id, req.user.schoolId);
    if (!g) return res.status(404).json({ error: 'Encargado no encontrado' });
    const active = req.body && req.body.active;
    if (typeof active !== 'boolean') return res.status(400).json({ error: 'active debe ser true o false' });
    const u = await prisma.guardian.update({ where: { id: g.id }, data: active ? { isActive: true } : { isActive: false, tokenVersion: g.tokenVersion + 1 } });
    await writeAudit(req.user.schoolId, 'Guardian', g.id, active ? 'ENABLE' : 'DISABLE', req.user, null);
    const [v] = await loadViews(req.user.schoolId, [u]);
    res.json(v);
  } catch (err) { serverError(res, err); }
};

// Nueva invitacion (si aun no activo su cuenta) o enlace para crear nueva contrasena.
const invite = async (req, res) => {
  try {
    const g = await ownGuardian(req.params.id, req.user.schoolId);
    if (!g) return res.status(404).json({ error: 'Encargado no encontrado' });
    if (!g.isActive) return res.status(409).json({ error: 'La cuenta esta desactivada' });
    const t = F.newToken();
    if (g.passwordHash) {
      const expiresAt = new Date(Date.now() + 24 * 3600e3);
      await prisma.guardian.update({ where: { id: g.id }, data: { resetTokenHash: t.hash, resetExpiresAt: expiresAt } });
      await writeAudit(req.user.schoolId, 'Guardian', g.id, 'RESET_LINK', req.user, null);
      return res.json({ token: t.value, expiresAt, kind: 'reset' });
    }
    const expiresAt = new Date(Date.now() + INVITE_DAYS * 86400e3);
    await prisma.guardian.update({ where: { id: g.id }, data: { inviteTokenHash: t.hash, inviteExpiresAt: expiresAt } });
    await writeAudit(req.user.schoolId, 'Guardian', g.id, 'INVITE', req.user, null);
    res.json({ token: t.value, expiresAt, kind: 'activate' });
  } catch (err) { serverError(res, err); }
};

// ---------------- Importar encargados (una fila = un vinculo) ----------------
const ALIASES = {
  email: ['correo', 'correo electronico', 'email', 'e-mail'], firstName: ['nombre', 'nombres'], lastName: ['apellido', 'apellidos'],
  phone: ['telefono', 'celular', 'whatsapp'], relationship: ['parentesco', 'relacion'], studentCode: ['codigo estudiante', 'codigo del estudiante', 'codigo', 'carnet'],
};
const norm = (v) => String(v ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
const cellText = (v) => (v == null ? '' : typeof v === 'object' ? String(v.text ?? (v.richText ? v.richText.map(t => t.text).join('') : v.result ?? '')) : String(v)).trim();

async function readRows(b) {
  if (Array.isArray(b.rows)) return { rows: b.rows.slice(0, 3000).map((r, i) => ({ row: r.row || i + 2, ...Object.fromEntries(Object.keys(ALIASES).map(k => [k, String(r[k] ?? '').trim()])) })) };
  const wb = new ExcelJS.Workbook();
  try { await wb.xlsx.load(Buffer.from(String(b.fileBase64 || ''), 'base64')); } catch { return { error: 'No se pudo leer el archivo .xlsx' }; }
  const ws = wb.worksheets[0]; if (!ws) return { error: 'El archivo no tiene hojas' };
  const col = {};
  ws.getRow(1).eachCell((c, n) => { const h = norm(cellText(c.value)); for (const [f, names] of Object.entries(ALIASES)) if (!col[f] && names.includes(h)) col[f] = n; });
  const missing = ['email', 'firstName', 'studentCode'].filter(f => !col[f]);
  if (missing.length) return { error: `Faltan columnas: ${missing.map(m => ({ email: 'Correo', firstName: 'Nombre', studentCode: 'Codigo estudiante' })[m]).join(', ')}` };
  const rows = [];
  for (let r = 2; r <= ws.rowCount && rows.length < 3000; r++) {
    const o = { row: r };
    for (const f of Object.keys(ALIASES)) o[f] = col[f] ? cellText(ws.getRow(r).getCell(col[f]).value) : '';
    if (Object.keys(ALIASES).some(f => o[f])) rows.push(o);
  }
  return { rows };
}

async function analyzeRows(rows, schoolId) {
  const emails = [...new Set(rows.map(r => F.normEmail(r.email)).filter(Boolean))];
  const codes = [...new Set(rows.map(r => r.studentCode).filter(Boolean))];
  const existing = emails.length ? ((await prisma.guardian.findMany({ where: { email: { in: emails } }, select: { id: true, email: true, schoolId: true } })) || []) : [];
  const studs = codes.length ? ((await prisma.student.findMany({ where: { schoolId, studentCode: { in: codes } }, select: { id: true, studentCode: true, isActive: true, firstName: true, lastName: true } })) || []) : [];
  const gBy = new Map(existing.map(g => [g.email, g]));
  const sBy = new Map(studs.map(s => [s.studentCode, s]));
  const seen = new Set();
  return rows.map(r => {
    const errors = [];
    const email = F.normEmail(r.email);
    if (!F.validEmail(email)) errors.push('Correo invalido');
    if (!r.firstName) errors.push('Falta el nombre');
    const phone = r.phone ? normPhone(r.phone) : '';
    if (phone && !phoneOk(phone)) errors.push('Telefono invalido');
    const s = sBy.get(r.studentCode);
    if (!r.studentCode) errors.push('Falta el codigo del estudiante');
    else if (!s) errors.push(`No existe el estudiante ${r.studentCode}`);
    else if (!s.isActive) errors.push('Estudiante inactivo');
    const g = gBy.get(email);
    if (g && g.schoolId !== schoolId) errors.push('Ese correo pertenece a otro colegio');
    const pair = `${email}|${r.studentCode}`;
    if (seen.has(pair)) errors.push('Vinculo repetido en el archivo'); else seen.add(pair);
    return { ...r, email, phone, status: errors.length ? 'error' : g ? 'existing' : 'new', errors, studentId: s ? s.id : null, studentName: s ? `${s.firstName} ${s.lastName}` : null };
  });
}

const importAnalyze = async (req, res) => {
  try {
    const parsed = await readRows(req.body || {});
    if (parsed.error) return res.status(400).json({ error: parsed.error });
    const rows = await analyzeRows(parsed.rows, req.user.schoolId);
    res.json({ rows, summary: { total: rows.length, new: rows.filter(r => r.status === 'new').length, existing: rows.filter(r => r.status === 'existing').length, errors: rows.filter(r => r.status === 'error').length } });
  } catch (err) { serverError(res, err); }
};

const importCommit = async (req, res) => {
  try {
    const parsed = await readRows({ rows: (req.body || {}).rows });
    if (parsed.error) return res.status(400).json({ error: parsed.error });
    const rows = await analyzeRows(parsed.rows, req.user.schoolId);
    const out = { guardiansCreated: 0, linksCreated: 0, failed: [] };
    const who = req.user.firstName || req.user.email;
    const ids = new Map();
    for (const r of rows) {
      if (r.status === 'error') { out.failed.push({ row: r.row, error: r.errors.join('; ') }); continue; }
      try {
        let gid = ids.get(r.email);
        if (!gid) {
          const ex = await prisma.guardian.findUnique({ where: { email: r.email } });
          if (ex) gid = ex.id;
          else {
            const g = await prisma.guardian.create({ data: { schoolId: req.user.schoolId, email: r.email, firstName: r.firstName, lastName: r.lastName || null, phone: r.phone || null } });
            gid = g.id; out.guardiansCreated++;
          }
          ids.set(r.email, gid);
        }
        await prisma.guardianStudent.upsert({
          where: { guardianId_studentId: { guardianId: gid, studentId: r.studentId } },
          update: { isActive: true, relationship: r.relationship || null },
          create: { schoolId: req.user.schoolId, guardianId: gid, studentId: r.studentId, relationship: r.relationship || null, createdBy: who },
        });
        out.linksCreated++;
      } catch (e) { out.failed.push({ row: r.row, error: 'No se pudo guardar' }); }
    }
    await writeAudit(req.user.schoolId, 'Guardian', 'import', 'IMPORT', req.user, { guardiansCreated: out.guardiansCreated, linksCreated: out.linksCreated, failed: out.failed.length });
    res.json(out);
  } catch (err) { serverError(res, err); }
};

const importTemplate = async (req, res) => {
  try {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Encargados');
    ws.columns = [['Correo', 30], ['Nombre', 18], ['Apellidos', 22], ['Telefono', 16], ['Parentesco', 14], ['Codigo estudiante', 18]].map(([header, width]) => ({ header, width }));
    ws.getRow(1).font = { bold: true };
    ws.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF5C400' } };
    ws.addRow(['madre.ejemplo@correo.com', 'Lucia', 'Lopez', '+50255550000', 'Madre', 'EJEMPLO-001']);
    ws.addRow(['madre.ejemplo@correo.com', 'Lucia', 'Lopez', '+50255550000', 'Madre', 'EJEMPLO-002']);
    wb.addWorksheet('Instrucciones').addRow(['Una fila por cada hijo. Si un encargado tiene dos hijos, repite su correo en dos filas. Despues genera la invitacion de cada encargado desde ATTENDVO.']);
    res.setHeader('Content-Type', XLSX_MIME);
    res.setHeader('Content-Disposition', 'attachment; filename="ATTENDVO_Plantilla_Encargados.xlsx"');
    await wb.xlsx.write(res); res.end();
  } catch (err) { serverError(res, err); }
};

// ---------------- Modulo y notificaciones ----------------
const moduleStatus = async (req, res) => {
  try {
    const s = await prisma.school.findUnique({ where: { id: req.user.schoolId }, select: { familyEnabled: true } });
    const guardians = await prisma.guardian.count({ where: { schoolId: req.user.schoolId } });
    res.json({ serverAllows: F.serverAllows(), schoolEnabled: Boolean(s && s.familyEnabled), active: F.serverAllows() && Boolean(s && s.familyEnabled), guardians: guardians || 0 });
  } catch (err) { serverError(res, err); }
};
const setModule = async (req, res) => {
  try {
    const enabled = req.body && req.body.enabled;
    if (typeof enabled !== 'boolean') return res.status(400).json({ error: 'enabled debe ser true o false' });
    await prisma.school.update({ where: { id: req.user.schoolId }, data: { familyEnabled: enabled } });
    await writeAudit(req.user.schoolId, 'School', req.user.schoolId, enabled ? 'FAMILY_ON' : 'FAMILY_OFF', req.user, { serverAllows: F.serverAllows() });
    return moduleStatus(req, res);
  } catch (err) { serverError(res, err); }
};

// Panel de envios: este mes por canal y estado, costo estimado y proyeccion.
const stats = async (req, res) => {
  try {
    const now = new Date();
    const from = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    const rows = (await prisma.familyNotification.groupBy({ by: ['channel', 'status'], where: { schoolId: req.user.schoolId, createdAt: { gte: from } }, _count: { _all: true } })) || [];
    const by = {};
    for (const ch of notify.CHANNELS) by[ch] = { SENT: 0, PENDING: 0, FAILED: 0, DISABLED: 0, SKIPPED: 0 };
    for (const r of rows) if (by[r.channel]) by[r.channel][r.status] = r._count._all;
    const guardians = (await prisma.guardian.count({ where: { schoolId: req.user.schoolId, isActive: true } })) || 0;
    const students = (await prisma.student.count({ where: { schoolId: req.user.schoolId, isActive: true } })) || 0;
    const price = { EMAIL: notify.COST.EMAIL(), WHATSAPP: notify.COST.WHATSAPP(), PUSH: 0 };
    const estimate = (ch) => (price[ch] == null ? null : Math.round(by[ch].SENT * price[ch] * 100) / 100);
    // Proyeccion pedida: estudiantes x 20 dias x 1 encargado, solo avisos de ingreso.
    const projected = students * 20;
    res.json({
      month: from.toISOString().slice(0, 7), byChannel: by,
      providers: Object.fromEntries(['PUSH', 'EMAIL', 'WHATSAPP'].map(ch => [ch, { configured: notify.ADAPTERS[ch].configured(), pricePerMessageUsd: price[ch] }])),
      live: process.env.FAMILY_NOTIFICATIONS_LIVE === 'true',
      costThisMonthUsd: { EMAIL: estimate('EMAIL'), WHATSAPP: estimate('WHATSAPP'), PUSH: 0 },
      projection: { students, guardians, schoolDays: 20, checkInsPerChannel: projected, allThreeChannels: projected * 3,
        monthlyUsd: { EMAIL: price.EMAIL == null ? null : Math.round(projected * price.EMAIL * 100) / 100, WHATSAPP: price.WHATSAPP == null ? null : Math.round(projected * price.WHATSAPP * 100) / 100, PUSH: 0 } },
    });
  } catch (err) { serverError(res, err); }
};

module.exports = { list, create, update, link, unlink, setActive, invite, importAnalyze, importCommit, importTemplate, moduleStatus, setModule, stats, _analyzeRows: analyzeRows };
