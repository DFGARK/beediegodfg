const crypto = require('crypto');
const prisma = require('../lib/prisma');

const sha256 = (v) => crypto.createHash('sha256').update(String(v)).digest('hex');
const safeEqual = (a, b) => {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
};

// Peticiones por estacion y minuto. Tres estaciones con ~800 estudiantes quedan muy por debajo.
const windowHits = new Map();
const hit = (id) => {
  const k = `${id}:${Math.floor(Date.now() / 60_000)}`;
  const n = (windowHits.get(k) || 0) + 1;
  windowHits.set(k, n);
  if (windowHits.size > 2000) for (const key of windowHits.keys()) { if (!key.endsWith(`:${Math.floor(Date.now() / 60_000)}`)) windowHits.delete(key); }
  return n;
};

/**
 * Autenticacion de estaciones.
 *  - Credencial individual: headers x-reader-id + x-api-key; solo se guarda el hash en la BD.
 *    Rotar o desactivar la estacion la revoca al instante.
 *  - Clave global antigua (API_KEY): sigue aceptandose mientras ALLOW_LEGACY_API_KEY != 'false',
 *    para no dejar sin servicio las estaciones ya instaladas. Se apaga cuando las tres tengan clave propia.
 * Deja en req.readerAuth { readerId|null, legacy }.
 */
module.exports = async (req, res, next) => {
  try {
    const key = req.headers['x-api-key'];
    const claimed = req.headers['x-reader-id'] || req.params?.id || req.body?.readerId || null;
    if (!key) return res.status(401).json({ success: false, result: 'auth_error', code: 'AUTH_MISSING', error: 'Credencial requerida', retryable: false });

    if (claimed && typeof claimed === 'string') {
      const reader = await prisma.reader.findUnique({ where: { id: claimed }, select: { id: true, isActive: true, apiKeyHash: true } });
      if (reader && reader.apiKeyHash) {
        if (!safeEqual(sha256(key), reader.apiKeyHash)) {
          return res.status(401).json({ success: false, result: 'auth_error', code: 'AUTH_INVALID', error: 'Credencial invalida', retryable: false });
        }
        if (!reader.isActive) {
          return res.status(403).json({ success: false, result: 'reader_disabled', code: 'READER_DISABLED', error: 'Lector desactivado', retryable: false });
        }
        // El cuerpo no puede hablar por otra estacion.
        if (req.body?.readerId && req.body.readerId !== reader.id) {
          return res.status(403).json({ success: false, result: 'auth_error', code: 'READER_MISMATCH', error: 'La credencial no corresponde a esa estacion', retryable: false });
        }
        if (hit(reader.id) > Number(process.env.READER_RATE_MAX || 240)) {
          res.setHeader('Retry-After', '10');
          return res.status(429).json({ success: false, result: 'rate_limited', code: 'RATE_LIMITED', error: 'Demasiadas solicitudes', retryable: true });
        }
        req.readerAuth = { readerId: reader.id, legacy: false };
        return next();
      }
    }

    const expected = process.env.API_KEY;
    if (process.env.ALLOW_LEGACY_API_KEY !== 'false' && expected && safeEqual(key, expected)) {
      req.readerAuth = { readerId: null, legacy: true };
      return next();
    }
    if (!expected && !claimed) console.error('[readerAuth] API_KEY no esta configurada y no hay credencial por estacion');
    return res.status(401).json({ success: false, result: 'auth_error', code: 'AUTH_INVALID', error: 'Credencial invalida', retryable: false });
  } catch (err) {
    console.error('[readerAuth]', err && err.message);
    return res.status(503).json({ success: false, result: 'server_error', code: 'AUTH_UNAVAILABLE', error: 'Servicio no disponible', retryable: true });
  }
};
module.exports.sha256 = sha256;
