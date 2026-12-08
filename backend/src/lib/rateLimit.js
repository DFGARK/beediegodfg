// Limitador en memoria (sin dependencias). Sirve para una sola instancia del servidor
// (Render plan basico). Si se escala a varias instancias hay que moverlo a Redis/BD.
function createLimiter({ max, windowMs }) {
  const hits = new Map(); // clave -> { count, resetAt }
  const timer = setInterval(() => {
    const now = Date.now();
    for (const [k, v] of hits) if (v.resetAt <= now) hits.delete(k);
  }, Math.min(windowMs, 60_000));
  timer.unref();

  const entry = (key) => {
    const e = hits.get(key);
    if (e && e.resetAt > Date.now()) return e;
    hits.delete(key);
    return null;
  };
  return {
    // Segundos que faltan para poder reintentar, o 0 si aun hay cupo.
    blockedFor(key) {
      const e = entry(key);
      return e && e.count >= max ? Math.ceil((e.resetAt - Date.now()) / 1000) : 0;
    },
    fail(key) {
      const e = entry(key) || { count: 0, resetAt: Date.now() + windowMs };
      e.count += 1;
      hits.set(key, e);
    },
    reset(key) { hits.delete(key); },
  };
}

module.exports = { createLimiter };
