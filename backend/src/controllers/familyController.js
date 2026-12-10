// ATTENDVO Family — API para encargados. Toda respuesta se limita a los hijos con vinculo activo.
// Nunca se devuelve: UID de tarjetas, hora exacta de ingreso, lector, datos de otros estudiantes,
// ni quien del personal reviso una excusa.
const bcrypt = require('bcryptjs');
const ExcelJS = require('exceljs');
const prisma = require('../lib/prisma');
const { serverError } = require('../lib/errors');
const { createLimiter } = require('../lib/rateLimit');
const { schoolDate, parseDateParam } = require('../lib/time');
const { loadExceptions, splitByRecords, iso, DAY_MS } = require('../lib/calendar');
const { makeResolver } = require('../lib/calendarRules');
const { safe } = require('../lib/reportNames');
const F = require('../lib/family');
const notify = require('../lib/notify');
const { schoolRoom } = require('../lib/socket');

const DUMMY_HASH = bcrypt.hashSync('relleno-no-es-una-contrasena-family', 10);
const loginLimiter = createLimiter({ max: 8, windowMs: 15 * 60 * 1000 });
const TYPES = ['MEDICAL', 'FAMILY', 'OFFICIAL', 'OTHER'];
const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

const publicGuardian = (g) => ({
  id: g.id, email: g.email, firstName: g.firstName, lastName: g.lastName, phone: g.phone, isDemo: g.isDemo,
  preferences: { push: g.notifyPush, email: g.notifyEmail, whatsapp: g.notifyWhatsapp, whatsappConsent: Boolean(g.whatsappConsentAt), phoneVerified: Boolean(g.phoneVerifiedAt) },
});

// ---------------- Acceso ----------------
// Marca del colegio para la pantalla de ingreso (solo si hay un unico colegio y el logo es liviano).
async function branding(schoolId) {
  const schools = (await prisma.school.findMany({ where: schoolId ? { id: schoolId } : {}, select: { name: true, logoUrl: true }, take: 2 })) || [];
  if (schools.length !== 1) return null;
  const { name, logoUrl } = schools[0];
  return { name, logoUrl: logoUrl && logoUrl.length < 400_000 ? logoUrl : null };
}
const status = async (req, res) => {
  try { res.json({ available: F.serverAllows(), school: await branding() }); } catch (err) { serverError(res, err); }
};

const login = async (req, res) => {
  try {
    const email = F.normEmail(req.body && req.body.email);
    const password = req.body && req.body.password;
    if (!email || typeof password !== 'string' || !password) return res.status(400).json({ error: 'Escribe tu correo y contraseña' });
    const key = `${req.ip}|${email}`;
    const wait = loginLimiter.blockedFor(key);
    if (wait) return res.status(429).json({ error: `Demasiados intentos. Espera ${Math.ceil(wait / 60)} min.`, code: 'RATE_LIMITED' });
    const g = await prisma.guardian.findUnique({ where: { email } });
    const ok = await bcrypt.compare(password, (g && g.passwordHash) || DUMMY_HASH);
    if (!g || !g.passwordHash || !ok) { loginLimiter.fail(key); return res.status(401).json({ error: 'Correo o contraseña incorrectos' }); }
    if (!g.isActive) return res.status(403).json({ error: 'Tu acceso está desactivado. Comunícate con el colegio.', code: 'DISABLED' });
    if (!(await F.familyEnabled(g.schoolId))) return res.status(403).json({ error: 'ATTENDVO Family no está disponible por ahora', code: 'FAMILY_DISABLED' });
    loginLimiter.reset(key);
    await prisma.guardian.update({ where: { id: g.id }, data: { lastLoginAt: new Date() } });
    res.json({ token: F.signGuardian(g), guardian: publicGuardian(g) });
  } catch (err) { serverError(res, err); }
};

// Primer ingreso con el enlace de invitacion que entrega el colegio.
const activate = async (req, res) => {
  try {
    const { token, password } = req.body || {};
    if (typeof token !== 'string' || token.length < 20) return res.status(400).json({ error: 'Enlace inválido' });
    if (!F.validPassword(password)) return res.status(400).json({ error: 'La contraseña debe tener al menos 8 caracteres, con letras y números' });
    const g = await prisma.guardian.findUnique({ where: { inviteTokenHash: F.sha256(token) } });
    if (!g || !g.inviteExpiresAt || new Date(g.inviteExpiresAt) < new Date()) return res.status(400).json({ error: 'El enlace venció o ya fue usado. Pide uno nuevo al colegio.', code: 'INVITE_EXPIRED' });
    if (!g.isActive) return res.status(403).json({ error: 'Tu acceso está desactivado. Comunícate con el colegio.', code: 'DISABLED' });
    if (!(await F.familyEnabled(g.schoolId))) return res.status(403).json({ error: 'ATTENDVO Family no está disponible por ahora', code: 'FAMILY_DISABLED' });
    const updated = await prisma.guardian.update({
      where: { id: g.id },
      data: { passwordHash: await bcrypt.hash(password, 10), activatedAt: new Date(), inviteTokenHash: null, inviteExpiresAt: null, tokenVersion: g.tokenVersion + 1, lastLoginAt: new Date() },
    });
    res.json({ token: F.signGuardian(updated), guardian: publicGuardian(updated) });
  } catch (err) { serverError(res, err); }
};

// Recuperar contrasena: solo se genera el enlace si hay proveedor de correo autorizado.
// La respuesta es siempre la misma para no revelar si un correo esta registrado.
const forgot = async (req, res) => {
  try {
    const email = F.normEmail(req.body && req.body.email);
    const generic = { message: 'Si el correo está registrado, recibirás un enlace para crear una nueva contraseña. Si no llega, pídelo al colegio.' };
    if (!email) return res.json(generic);
    const g = await prisma.guardian.findUnique({ where: { email } });
    if (g && g.isActive && g.passwordHash && notify.ADAPTERS.EMAIL.configured()) {
      const t = F.newToken();
      await prisma.guardian.update({ where: { id: g.id }, data: { resetTokenHash: t.hash, resetExpiresAt: new Date(Date.now() + 3600e3) } });
      const url = `${process.env.FAMILY_PUBLIC_URL || ''}/family/reset?token=${t.value}`;
      notify.ADAPTERS.EMAIL.send({ title: 'ATTENDVO Family: nueva contraseña', body: `Para crear una nueva contraseña abre: ${url} (vence en 1 hora).` }, g).catch(e => console.error('[family] correo de recuperacion', e.message));
    }
    res.json(generic);
  } catch (err) { serverError(res, err); }
};

const reset = async (req, res) => {
  try {
    const { token, password } = req.body || {};
    if (typeof token !== 'string' || token.length < 20) return res.status(400).json({ error: 'Enlace inválido' });
    if (!F.validPassword(password)) return res.status(400).json({ error: 'La contraseña debe tener al menos 8 caracteres, con letras y números' });
    const g = await prisma.guardian.findUnique({ where: { resetTokenHash: F.sha256(token) } });
    if (!g || !g.resetExpiresAt || new Date(g.resetExpiresAt) < new Date() || !g.isActive) return res.status(400).json({ error: 'El enlace venció. Pide uno nuevo.', code: 'RESET_EXPIRED' });
    await prisma.guardian.update({ where: { id: g.id }, data: { passwordHash: await bcrypt.hash(password, 10), resetTokenHash: null, resetExpiresAt: null, tokenVersion: g.tokenVersion + 1, activatedAt: g.activatedAt || new Date() } });
    res.json({ message: 'Contraseña actualizada. Ya puedes entrar.' });
  } catch (err) { serverError(res, err); }
};

const changePassword = async (req, res) => {
  try {
    const { current, password } = req.body || {};
    const g = await prisma.guardian.findUnique({ where: { id: req.guardian.id } });
    if (!g.passwordHash || !(await bcrypt.compare(String(current || ''), g.passwordHash))) return res.status(400).json({ error: 'La contraseña actual no es correcta' });
    if (!F.validPassword(password)) return res.status(400).json({ error: 'La contraseña debe tener al menos 8 caracteres, con letras y números' });
    const updated = await prisma.guardian.update({ where: { id: g.id }, data: { passwordHash: await bcrypt.hash(password, 10), tokenVersion: g.tokenVersion + 1 } });
    res.json({ token: F.signGuardian(updated) });
  } catch (err) { serverError(res, err); }
};

// ---------------- Hijos ----------------
async function myChildren(g) {
  const ids = await F.childIds(g.id, g.schoolId);
  if (!ids.length) return [];
  const rows = (await prisma.student.findMany({
    where: { id: { in: ids }, schoolId: g.schoolId, isActive: true },
    select: { id: true, firstName: true, lastName: true, gradeId: true, createdAt: true, grade: { select: { id: true, name: true, section: true } } },
    orderBy: [{ firstName: 'asc' }],
  })) || [];
  return rows;
}
const childView = (s) => ({ id: s.id, firstName: s.firstName, lastName: s.lastName, grade: s.grade ? { name: s.grade.name, section: s.grade.section } : null });

// Devuelve el estudiante si es hijo autorizado; si no, responde 404 (no revela si existe).
async function ownChild(req, res) {
  const id = req.params.id || (req.body && req.body.studentId) || req.query.studentId;
  const kids = await myChildren(req.guardian);
  const s = kids.find(k => k.id === id);
  if (!s) { res.status(404).json({ error: 'Estudiante no encontrado', code: 'NOT_YOUR_CHILD' }); return null; }
  return s;
}

const me = async (req, res) => {
  try {
    const g = await prisma.guardian.findUnique({ where: { id: req.guardian.id } });
    const kids = await myChildren(req.guardian);
    const unread = await prisma.familyNotification.count({ where: { guardianId: g.id, channel: 'INAPP', readAt: null } });
    res.json({ guardian: publicGuardian(g), children: kids.map(childView), unread: unread || 0, school: await branding(g.schoolId) });
  } catch (err) { serverError(res, err); }
};

/**
 * Estado de cada dia para un estudiante (sin horas):
 * PRESENT, LATE, ABSENT, EXCUSED, NON_SCHOOL, NOT_YET (hoy, aun sin ingreso), FUTURE, NO_DATA.
 * No marca ausencia en dias sin clases, antes de su inscripcion, ni en dias en que nadie del colegio
 * tiene registro (calendario incompleto).
 */
async function dayStatuses(student, schoolId, from, to) {
  const today = schoolDate();
  const [attendances, exceptions, excuses] = await Promise.all([
    prisma.attendance.findMany({ where: { studentId: student.id, date: { gte: from, lte: to } }, select: { date: true, status: true } }),
    loadExceptions(schoolId, from, to),
    prisma.excuse.findMany({ where: { studentId: student.id, status: 'APPROVED', deletedAt: null, dateFrom: { lte: to }, dateTo: { gte: from } }, select: { dateFrom: true, dateTo: true } }),
  ]);
  const byDay = new Map((attendances || []).map(a => [iso(a.date), a.status]));
  const resolve = makeResolver(exceptions);
  const ctx = { id: student.id, gradeId: student.gradeId || (student.grade && student.grade.id), gradeName: student.grade && student.grade.name };
  const enrolled = student.createdAt ? iso(new Date(student.createdAt)) : '0000-00-00';
  const days = [];
  const counting = [];
  for (let t = from.getTime(); t <= to.getTime(); t += DAY_MS) {
    const d = new Date(t); const key = iso(d);
    const r = resolve(key, ctx);
    days.push({ date: key, counts: r.counts, label: r.exception ? r.exception.name : null });
    if (r.counts && d <= today && !byDay.has(key)) counting.push(d);
  }
  const { skipped } = await splitByRecords(schoolId, counting.filter(d => iso(d) !== iso(today)));
  const noData = new Set(skipped.map(iso));
  const excused = (k) => (excuses || []).some(e => iso(e.dateFrom) <= k && k <= iso(e.dateTo));
  return days.map(({ date, counts, label }) => {
    let status;
    if (date > iso(today)) status = 'FUTURE';
    else if (!counts) status = 'NON_SCHOOL';
    else if (byDay.has(date)) status = byDay.get(date);
    else if (excused(date)) status = 'EXCUSED';
    else if (date === iso(today)) status = 'NOT_YET';
    else if (date < enrolled || noData.has(date)) status = 'NO_DATA';
    else status = 'ABSENT';
    return { date, status, ...(status === 'NON_SCHOOL' && label ? { label } : {}) };
  });
}

const summarize = (days) => {
  const c = { present: 0, late: 0, absent: 0, excused: 0 };
  for (const d of days) {
    if (d.status === 'PRESENT') c.present++;
    else if (d.status === 'LATE') c.late++;
    else if (d.status === 'ABSENT') c.absent++;
    else if (d.status === 'EXCUSED') c.excused++;
  }
  const schoolDays = c.present + c.late + c.absent + c.excused;
  return { ...c, schoolDays, rate: schoolDays ? Math.round(((c.present + c.late) / schoolDays) * 100) : null };
};

const parseMonth = (m) => {
  const x = /^(\d{4})-(\d{2})$/.exec(String(m || ''));
  const base = x ? new Date(Date.UTC(+x[1], +x[2] - 1, 1)) : (() => { const t = schoolDate(); return new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), 1)); })();
  const end = new Date(Date.UTC(base.getUTCFullYear(), base.getUTCMonth() + 1, 0));
  return { from: base, to: end };
};
const parseRange = (q) => {
  if (q.from || q.to) {
    const from = parseDateParam(q.from); const to = parseDateParam(q.to);
    if (!from || !to || to < from || (to - from) / DAY_MS > 366) return null;
    return { from, to };
  }
  return parseMonth(q.month);
};

const today = async (req, res) => {
  try {
    const s = await ownChild(req, res); if (!s) return;
    const t = schoolDate();
    const [day] = await dayStatuses(s, req.guardian.schoolId, t, t);
    const { from, to } = parseMonth();
    const month = summarize(await dayStatuses(s, req.guardian.schoolId, from, to));
    res.json({ student: childView(s), date: day.date, status: day.status, label: day.label || null, month });
  } catch (err) { serverError(res, err); }
};

const calendar = async (req, res) => {
  try {
    const s = await ownChild(req, res); if (!s) return;
    const r = parseRange(req.query);
    if (!r) return res.status(400).json({ error: 'Período inválido' });
    const days = await dayStatuses(s, req.guardian.schoolId, r.from, r.to);
    res.json({ student: childView(s), from: iso(r.from), to: iso(r.to), days, summary: summarize(days) });
  } catch (err) { serverError(res, err); }
};

const STATUS_ES = { PRESENT: 'Presente', LATE: 'Llegada tarde', ABSENT: 'Ausente', EXCUSED: 'Ausencia justificada', NON_SCHOOL: 'Dia no escolar', NOT_YET: 'Sin registro aun', FUTURE: '', NO_DATA: 'Sin registro aplicable' };
const report = async (req, res) => {
  try {
    const s = await ownChild(req, res); if (!s) return;
    const r = parseRange(req.query);
    if (!r) return res.status(400).json({ error: 'Período inválido' });
    const days = (await dayStatuses(s, req.guardian.schoolId, r.from, r.to)).filter(d => d.status !== 'FUTURE');
    const sum = summarize(days);
    const wb = new ExcelJS.Workbook(); wb.creator = 'ATTENDVO Family';
    const ws = wb.addWorksheet('Resumen');
    ws.getColumn(1).width = 26; ws.getColumn(2).width = 30;
    [['Estudiante', `${s.firstName} ${s.lastName}`], ['Grado', s.grade ? s.grade.name : ''], ['Seccion', s.grade ? s.grade.section : ''],
      ['Periodo', `${iso(r.from)} a ${iso(r.to)}`], ['Dias de clase', sum.schoolDays], ['Asistencias', sum.present], ['Retrasos', sum.late],
      ['Ausencias', sum.absent], ['Justificaciones', sum.excused], ['Porcentaje de asistencia', sum.rate == null ? '-' : `${sum.rate}%`]]
      .forEach(([k, v]) => { const row = ws.addRow([k, v]); row.getCell(1).font = { bold: true }; });
    const det = wb.addWorksheet('Detalle');
    det.columns = [{ header: 'Fecha', key: 'date', width: 14 }, { header: 'Estado', key: 'status', width: 26 }, { header: 'Nota', key: 'label', width: 30 }];
    det.getRow(1).font = { bold: true };
    for (const d of days) det.addRow({ date: d.date, status: STATUS_ES[d.status] || d.status, label: d.label || '' });
    res.setHeader('Content-Type', XLSX_MIME);
    res.setHeader('Content-Disposition', `attachment; filename="${safe(`ATTENDVO_Family_${s.lastName}_${s.firstName}_${iso(r.from)}_${iso(r.to)}`)}.xlsx"`);
    await wb.xlsx.write(res); res.end();
  } catch (err) { serverError(res, err); }
};

// ---------------- Excusas ----------------
const excuseView = (e, kids) => {
  const k = kids.find(x => x.id === e.studentId);
  return {
    id: e.id, studentId: e.studentId, studentName: k ? `${k.firstName} ${k.lastName}` : '', type: e.type, reason: e.reason, description: e.description,
    dateFrom: e.dateFrom ? iso(e.dateFrom) : null, dateTo: e.dateTo ? iso(e.dateTo) : null, status: e.status,
    reviewNote: e.reviewNote || null, reviewedAt: e.reviewedAt, createdAt: e.createdAt, fromFamily: e.source === 'FAMILY',
  };
};

const listExcuses = async (req, res) => {
  try {
    const kids = await myChildren(req.guardian);
    if (!kids.length) return res.json([]);
    const only = req.query.studentId;
    if (only && !kids.some(k => k.id === only)) return res.status(404).json({ error: 'Estudiante no encontrado', code: 'NOT_YOUR_CHILD' });
    const rows = (await prisma.excuse.findMany({
      where: { studentId: only ? only : { in: kids.map(k => k.id) }, deletedAt: null },
      orderBy: { createdAt: 'desc' }, take: 100,
    })) || [];
    res.json(rows.map(e => excuseView(e, kids)));
  } catch (err) { serverError(res, err); }
};

const createExcuse = async (req, res) => {
  try {
    const s = await ownChild(req, res); if (!s) return;
    const { type, reason, description, dateFrom, dateTo } = req.body || {};
    if (!TYPES.includes(type)) return res.status(400).json({ error: 'Elige el tipo de excusa' });
    if (typeof reason !== 'string' || reason.trim().length < 3 || reason.length > 200) return res.status(400).json({ error: 'Escribe el motivo (3 a 200 caracteres)' });
    if (description != null && (typeof description !== 'string' || description.length > 1000)) return res.status(400).json({ error: 'Detalle demasiado largo' });
    const from = parseDateParam(dateFrom); const to = dateTo ? parseDateParam(dateTo) : from;
    if (!from || !to || to < from) return res.status(400).json({ error: 'Revisa las fechas' });
    const t = schoolDate();
    if ((to - from) / DAY_MS + 1 > 30) return res.status(400).json({ error: 'El rango no puede superar 30 días' });
    if (from < new Date(t.getTime() - 30 * DAY_MS)) return res.status(400).json({ error: 'Solo se pueden justificar los últimos 30 días' });
    if (to > new Date(t.getTime() + 90 * DAY_MS)) return res.status(400).json({ error: 'Solo se puede pedir con hasta 90 días de anticipación' });
    const dup = await prisma.excuse.findFirst({ where: { studentId: s.id, deletedAt: null, status: { in: ['PENDING', 'NEEDS_INFO'] }, dateFrom: from, dateTo: to } });
    if (dup) return res.status(409).json({ error: 'Ya enviaste una solicitud para esas fechas; está pendiente de revisión', code: 'DUPLICATE' });
    const g = req.guardian;
    const who = `${g.firstName}${g.lastName ? ' ' + g.lastName : ''} (encargado)`;
    const excuse = await prisma.excuse.create({
      data: { studentId: s.id, type, reason: reason.trim(), description: description ? description.trim() : null, dateFrom: from, dateTo: to, status: 'PENDING', source: 'FAMILY', requestedByGuardianId: g.id, createdBy: who },
    });
    await prisma.excuseAudit.create({ data: { excuseId: excuse.id, action: 'CREATED', userName: who, details: { source: 'FAMILY', guardianId: g.id, dateFrom: iso(from), dateTo: iso(to), type } } });
    // Aparece en tiempo real en Excusas del panel. La asistencia oficial NO cambia hasta que Coordinacion apruebe.
    req.app && req.app.get && req.app.get('io')?.to(schoolRoom(g.schoolId)).emit('excuse:new', { id: excuse.id, studentId: s.id, source: 'FAMILY' });
    const dmy = (d) => iso(d).split('-').reverse().join('/');
    const range = iso(from) === iso(to) ? dmy(from) : `${dmy(from)} al ${dmy(to)}`;
    notify.enqueue({ schoolId: g.schoolId, studentId: s.id, event: 'EXCUSE_RECEIVED', key: excuse.id, body: `Recibimos la solicitud de excusa de ${s.firstName} (${range}). Coordinación la revisará.` }).catch(e => console.error('[family] aviso excusa', e.message));
    res.status(201).json(excuseView(excuse, [s]));
  } catch (err) { serverError(res, err); }
};

// Respuesta del encargado cuando Coordinacion pidio mas informacion.
const respondExcuse = async (req, res) => {
  try {
    const kids = await myChildren(req.guardian);
    const e = await prisma.excuse.findFirst({ where: { id: req.params.id, deletedAt: null, studentId: { in: kids.map(k => k.id) } } });
    if (!e) return res.status(404).json({ error: 'Solicitud no encontrada' });
    if (e.status !== 'NEEDS_INFO') return res.status(409).json({ error: 'Esta solicitud no espera información' });
    const msg = req.body && req.body.message;
    if (typeof msg !== 'string' || msg.trim().length < 2 || msg.length > 1000) return res.status(400).json({ error: 'Escribe la información solicitada' });
    const g = req.guardian;
    const who = `${g.firstName}${g.lastName ? ' ' + g.lastName : ''} (encargado)`;
    const description = `${e.description ? e.description + '\n\n' : ''}Respuesta del encargado (${iso(schoolDate())}): ${msg.trim()}`.slice(0, 2000);
    const { count } = await prisma.excuse.updateMany({ where: { id: e.id, status: 'NEEDS_INFO' }, data: { status: 'PENDING', description } });
    if (!count) return res.status(409).json({ error: 'Esta solicitud ya cambió de estado' });
    await prisma.excuseAudit.create({ data: { excuseId: e.id, action: 'INFO_PROVIDED', userName: who, details: { guardianId: g.id } } });
    req.app && req.app.get && req.app.get('io')?.to(schoolRoom(g.schoolId)).emit('excuse:new', { id: e.id, studentId: e.studentId, source: 'FAMILY' });
    res.json(excuseView({ ...e, status: 'PENDING', description }, kids));
  } catch (err) { serverError(res, err); }
};

// ---------------- Avisos y preferencias ----------------
const notifications = async (req, res) => {
  try {
    const rows = (await prisma.familyNotification.findMany({
      where: { guardianId: req.guardian.id, channel: 'INAPP' }, orderBy: { createdAt: 'desc' }, take: 100,
      select: { id: true, event: true, title: true, body: true, studentId: true, createdAt: true, readAt: true },
    })) || [];
    res.json(rows);
  } catch (err) { serverError(res, err); }
};
const markRead = async (req, res) => {
  try {
    await prisma.familyNotification.updateMany({
      where: { guardianId: req.guardian.id, channel: 'INAPP', readAt: null, ...(req.params.id ? { id: req.params.id } : {}) },
      data: { readAt: new Date() },
    });
    res.json({ ok: true });
  } catch (err) { serverError(res, err); }
};

const updatePreferences = async (req, res) => {
  try {
    const b = req.body || {};
    const g = await prisma.guardian.findUnique({ where: { id: req.guardian.id } });
    const data = {};
    if (typeof b.push === 'boolean') data.notifyPush = b.push;
    if (typeof b.email === 'boolean') data.notifyEmail = b.email;
    if (typeof b.whatsapp === 'boolean') {
      if (b.whatsapp && !g.phone) return res.status(400).json({ error: 'Para WhatsApp el colegio debe registrar tu número de teléfono' });
      if (b.whatsapp && b.whatsappConsent !== true && !g.whatsappConsentAt) return res.status(400).json({ error: 'Debes aceptar recibir mensajes por WhatsApp', code: 'CONSENT_REQUIRED' });
      data.notifyWhatsapp = b.whatsapp;
      if (b.whatsapp && !g.whatsappConsentAt) data.whatsappConsentAt = new Date();
      if (!b.whatsapp && b.revokeConsent === true) data.whatsappConsentAt = null;
    }
    const updated = await prisma.guardian.update({ where: { id: g.id }, data });
    res.json(publicGuardian(updated));
  } catch (err) { serverError(res, err); }
};

const pushConfig = (req, res) => res.json({ available: notify.ADAPTERS.PUSH.configured(), publicKey: notify.ADAPTERS.PUSH.configured() ? process.env.VAPID_PUBLIC_KEY : null });
const pushSubscribe = async (req, res) => {
  try {
    const { endpoint, keys } = req.body || {};
    if (typeof endpoint !== 'string' || !/^https:\/\//.test(endpoint) || endpoint.length > 1000 || !keys || typeof keys.p256dh !== 'string' || typeof keys.auth !== 'string') return res.status(400).json({ error: 'Suscripción inválida' });
    await prisma.pushSubscription.upsert({
      where: { endpoint },
      update: { guardianId: req.guardian.id, p256dh: keys.p256dh, auth: keys.auth, failedAt: null },
      create: { guardianId: req.guardian.id, endpoint, p256dh: keys.p256dh, auth: keys.auth, userAgent: String(req.headers['user-agent'] || '').slice(0, 200) },
    });
    res.status(201).json({ ok: true });
  } catch (err) { serverError(res, err); }
};
const pushUnsubscribe = async (req, res) => {
  try {
    await prisma.pushSubscription.deleteMany({ where: { guardianId: req.guardian.id, endpoint: String((req.body && req.body.endpoint) || '') } });
    res.json({ ok: true });
  } catch (err) { serverError(res, err); }
};

module.exports = {
  status, login, activate, forgot, reset, changePassword, me, today, calendar, report,
  listExcuses, createExcuse, respondExcuse, notifications, markRead, updatePreferences, pushConfig, pushSubscribe, pushUnsubscribe,
  _dayStatuses: dayStatuses,
};
