// Quien puede hacer que. Un solo lugar para cambiar la politica.
// Coordinacion es la unica que aprueba o rechaza excusas (decision del colegio).
module.exports = {
  EXCUSE_APPROVERS: ['COORDINATOR'],
  // Registran/editan excusas (quedan PENDIENTES hasta que Coordinacion las revise).
  EXCUSE_WRITERS: ['ADMIN', 'DIRECTOR', 'SECRETARY', 'COORDINATOR'],
  STUDENT_WRITERS: ['ADMIN', 'DIRECTOR', 'SECRETARY', 'COORDINATOR'],
  // Quitar una tarjeta a un estudiante para darsela a otro (queda auditado).
  CARD_REASSIGNERS: ['ADMIN', 'DIRECTOR', 'COORDINATOR'],
  // ATTENDVO Family: quien administra encargados y vinculos, y quien enciende el modulo.
  GUARDIAN_MANAGERS: ['ADMIN', 'DIRECTOR', 'SECRETARY'],
  FAMILY_ADMINS: ['ADMIN', 'DIRECTOR'],
  CALENDAR_MANAGERS: ['ADMIN', 'DIRECTOR', 'COORDINATOR'],
  // Registro masivo de asistencia oficial y de actividades: Coordinacion y roles expresamente autorizados.
  BULK_WRITERS: ['ADMIN', 'DIRECTOR', 'COORDINATOR'],
  ALL_ROLES: ['ADMIN', 'DIRECTOR', 'TEACHER', 'SECRETARY', 'COORDINATOR'],
};
