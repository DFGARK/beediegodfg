// Respuestas de error: el detalle tecnico (mensajes de Prisma, rutas, SQL) va solo al log del
// servidor; el cliente recibe un mensaje generico. Antes se devolvia err.message tal cual.
function serverError(res, err) {
  console.error('[error]', err && err.stack ? err.stack : err);
  return res.status(500).json({ error: 'Error interno del servidor' });
}

// Manejador global de Express (debe registrarse al final, con 4 argumentos).
// eslint-disable-next-line no-unused-vars
function errorHandler(err, req, res, next) {
  if (err && err.status === 403 && err.expose) return res.status(403).json({ error: 'Origen no permitido' });
  if (err && (err.type === 'entity.too.large')) return res.status(413).json({ error: 'La peticion es demasiado grande' });
  if (err && err.type === 'entity.parse.failed') return res.status(400).json({ error: 'JSON invalido' });
  return serverError(res, err);
}

const notFound = (req, res) => res.status(404).json({ error: 'Ruta no encontrada' });

module.exports = { serverError, errorHandler, notFound };
