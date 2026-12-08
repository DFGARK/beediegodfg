const crypto = require('crypto');

// Compara en tiempo constante para no filtrar la clave por diferencias de tiempo.
function safeEqual(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

// Autentica a las estaciones ESP32 con el header x-api-key.
// Falla CERRADO: si API_KEY no esta configurada en el servidor, nadie pasa.
module.exports = (req, res, next) => {
  const expected = process.env.API_KEY;
  if (!expected) {
    console.error('[apiKey] API_KEY no esta configurada: se rechazan las peticiones de lectores');
    return res.status(503).json({ error: 'Servicio de lectores no configurado' });
  }
  const key = req.headers['x-api-key'];
  if (!key || !safeEqual(key, expected)) {
    return res.status(401).json({ error: 'API key invalida' });
  }
  next();
};
