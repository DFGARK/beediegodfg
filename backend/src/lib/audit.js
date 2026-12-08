const prisma = require('./prisma');

const actor = (u) => ({ userId: u.id, userName: u.firstName ? `${u.firstName}${u.lastName ? ' ' + u.lastName : ''}` : u.email });

// Historial de auditoria generico. Un fallo al auditar no deshace el cambio ya hecho, pero queda
// en el registro del servidor para no perderlo en silencio.
async function writeAudit(schoolId, entity, entityId, action, user, details) {
  try {
    await prisma.auditLog.create({ data: { schoolId, entity, entityId, action, ...actor(user), details: details ?? undefined } });
  } catch (err) {
    console.error('[audit] no se pudo registrar', entity, entityId, action, err.message);
  }
}

module.exports = { writeAudit, actor };
