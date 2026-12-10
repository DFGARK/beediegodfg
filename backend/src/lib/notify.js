// Notificaciones de ATTENDVO Family: una sola puerta de entrada (enqueue) y un despachador.
//  - Cada aviso se guarda en FamilyNotification (canal INAPP = bandeja dentro de la app).
//  - PUSH / EMAIL / WHATSAPP quedan en cola y los envia el despachador cada 30 s, fuera del flujo
//    del lector RFID (nunca lo bloquean).
//  - dedupeKey unico: escanear el carnet 5 veces o reintentar una peticion no repite el mensaje.
//  - Envio real: APAGADO. Requiere FAMILY_NOTIFICATIONS_LIVE=true y las credenciales del proveedor.
//    Sin eso cada envio externo queda como DISABLED ("pendiente de autorizacion").
const prisma = require('./prisma');
const { familyEnabled } = require('./family');

const CHANNELS = ['INAPP', 'PUSH', 'EMAIL', 'WHATSAPP'];
const TITLE = 'ATTENDVO Family | Beehive';
const live = () => process.env.FAMILY_NOTIFICATIONS_LIVE === 'true';
const price = (k) => { const v = Number(process.env[k]); return Number.isFinite(v) && v >= 0 ? v : null; };
const COST = { PUSH: () => 0, EMAIL: () => price('COST_EMAIL_USD'), WHATSAPP: () => price('COST_WHATSAPP_USD'), INAPP: () => 0 };

// ---- Proveedores (adaptadores). Ninguno envia si no hay autorizacion explicita. ----
const ADAPTERS = {
  EMAIL: {
    configured: () => live() && Boolean(process.env.RESEND_API_KEY && process.env.FAMILY_EMAIL_FROM),
    async send(n, g) {
      const r = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ from: process.env.FAMILY_EMAIL_FROM, to: [g.email], subject: n.title, text: `${n.body}\n\n${process.env.FAMILY_PUBLIC_URL || ''}` }),
      });
      if (!r.ok) throw new Error(`email http ${r.status}`);
    },
  },
  WHATSAPP: {
    configured: () => live() && Boolean(process.env.WHATSAPP_TOKEN && process.env.WHATSAPP_PHONE_ID && process.env.WHATSAPP_TEMPLATE),
    async send(n, g) {
      // Solo plantillas aprobadas por Meta (requisito de WhatsApp Business API para mensajes iniciados por la empresa).
      const r = await fetch(`https://graph.facebook.com/v20.0/${process.env.WHATSAPP_PHONE_ID}/messages`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${process.env.WHATSAPP_TOKEN}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          messaging_product: 'whatsapp', to: g.phone, type: 'template',
          template: { name: process.env.WHATSAPP_TEMPLATE, language: { code: 'es' }, components: [{ type: 'body', parameters: [{ type: 'text', text: n.body }] }] },
        }),
      });
      if (!r.ok) throw new Error(`whatsapp http ${r.status}`);
    },
  },
  PUSH: {
    configured: () => {
      if (!live() || !process.env.VAPID_PUBLIC_KEY || !process.env.VAPID_PRIVATE_KEY) return false;
      try { require.resolve('web-push'); return true; } catch { return false; }
    },
    async send(n, g) {
      const webpush = require('web-push');
      webpush.setVapidDetails(process.env.VAPID_SUBJECT || 'mailto:soporte@attendvo.app', process.env.VAPID_PUBLIC_KEY, process.env.VAPID_PRIVATE_KEY);
      const subs = (await prisma.pushSubscription.findMany({ where: { guardianId: g.id, failedAt: null } })) || [];
      if (!subs.length) throw Object.assign(new Error('sin dispositivos registrados'), { permanent: true });
      let ok = 0;
      for (const s of subs) {
        try { await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, JSON.stringify({ title: n.title, body: n.body, url: '/family' })); ok++; }
        catch (e) { if (e.statusCode === 404 || e.statusCode === 410) await prisma.pushSubscription.delete({ where: { id: s.id } }).catch(() => {}); }
      }
      if (!ok) throw new Error('ningun dispositivo acepto el aviso');
    },
  },
};

// Canales externos que el encargado tiene activos (la bandeja INAPP siempre se guarda).
function channelsFor(g) {
  const out = ['INAPP'];
  if (g.notifyPush) out.push('PUSH');
  if (g.notifyEmail && g.email) out.push('EMAIL');
  if (g.notifyWhatsapp && g.whatsappConsentAt && g.phone) out.push('WHATSAPP');
  return out;
}

/**
 * Crea los avisos para todos los encargados activos del estudiante.
 * opts: { schoolId, studentId, event, body, key, onlyInApp }
 * key: parte unica del evento (p. ej. "2026-12-10" o el id de la excusa). Devuelve cuantos se crearon.
 */
async function enqueue({ schoolId, studentId, event, body, key, onlyInApp = false, title = TITLE }) {
  if (!(await familyEnabled(schoolId))) return 0;
  const links = (await prisma.guardianStudent.findMany({
    where: { schoolId, studentId, isActive: true },
    select: { guardianId: true },
  })) || [];
  if (!links.length) return 0;
  const guardians = (await prisma.guardian.findMany({
    where: { id: { in: links.map(l => l.guardianId) }, schoolId, isActive: true },
    select: { id: true, email: true, phone: true, notifyPush: true, notifyEmail: true, notifyWhatsapp: true, whatsappConsentAt: true },
  })) || [];
  const now = new Date();
  const rows = [];
  for (const g of guardians) {
    for (const channel of (onlyInApp ? ['INAPP'] : channelsFor(g))) {
      rows.push({
        schoolId, guardianId: g.id, studentId, event, channel, title, body,
        dedupeKey: `${event}:${studentId}:${key}:${g.id}:${channel}`,
        status: channel === 'INAPP' ? 'SENT' : 'PENDING',
        sentAt: channel === 'INAPP' ? now : null,
      });
    }
  }
  if (!rows.length) return 0;
  const r = await prisma.familyNotification.createMany({ data: rows, skipDuplicates: true });
  return (r && r.count) || 0;
}

// Envia lo pendiente. Nunca lanza: los errores quedan en la fila.
async function dispatch({ limit = 100 } = {}) {
  const since = new Date(Date.now() - 24 * 3600e3);
  const pending = (await prisma.familyNotification.findMany({
    where: { status: 'PENDING', channel: { in: ['PUSH', 'EMAIL', 'WHATSAPP'] }, createdAt: { gte: since } },
    orderBy: { createdAt: 'asc' },
    take: limit,
  })) || [];
  const summary = { sent: 0, failed: 0, disabled: 0, retry: 0 };
  for (const n of pending) {
    const adapter = ADAPTERS[n.channel];
    if (!adapter || !adapter.configured()) {
      await prisma.familyNotification.update({ where: { id: n.id }, data: { status: 'DISABLED', lastError: 'Proveedor no configurado: envio real pendiente de autorizacion' } });
      summary.disabled++; continue;
    }
    const g = await prisma.guardian.findUnique({ where: { id: n.guardianId }, select: { id: true, email: true, phone: true, isActive: true } });
    if (!g || !g.isActive) { await prisma.familyNotification.update({ where: { id: n.id }, data: { status: 'SKIPPED', lastError: 'Encargado inactivo' } }); continue; }
    try {
      await adapter.send(n, g);
      await prisma.familyNotification.update({ where: { id: n.id }, data: { status: 'SENT', sentAt: new Date(), attempts: n.attempts + 1, costUsd: COST[n.channel]() } });
      summary.sent++;
    } catch (e) {
      const attempts = n.attempts + 1;
      const final = e.permanent || attempts >= 3;
      await prisma.familyNotification.update({ where: { id: n.id }, data: { status: final ? 'FAILED' : 'PENDING', attempts, lastError: String(e.message || e).slice(0, 200) } });
      if (final) summary.failed++; else summary.retry++;
    }
  }
  return summary;
}

let timer = null;
function startDispatcher(ms = 30_000) {
  if (timer || process.env.NODE_ENV === 'test') return;
  timer = setInterval(() => { dispatch().catch(e => console.error('[notify]', e.message)); }, ms);
  timer.unref();
}

module.exports = { enqueue, dispatch, startDispatcher, channelsFor, ADAPTERS, CHANNELS, COST, TITLE };
