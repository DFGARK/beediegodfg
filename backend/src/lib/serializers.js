// Datos MINIMOS de una asistencia para listas y eventos en vivo.
// No incluye correo, telefono, direccion, fecha de nacimiento ni UID de tarjeta del estudiante:
// las pantallas de asistencia no los usan y son datos personales de menores de edad.
function publicAttendance(a) {
  if (!a) return a;
  const s = a.student;
  return {
    id: a.id,
    date: a.date,
    checkInTime: a.checkInTime,
    status: a.status,
    isManual: a.isManual,
    studentId: a.studentId,
    readerId: a.readerId,
    student: s && {
      id: s.id,
      studentCode: s.studentCode,
      firstName: s.firstName,
      lastName: s.lastName,
      isActive: s.isActive,
      gradeId: s.gradeId,
      schoolId: s.schoolId,
      grade: s.grade && { id: s.grade.id, name: s.grade.name, section: s.grade.section, year: s.grade.year, schoolId: s.grade.schoolId },
    },
    reader: a.reader && { id: a.reader.id, name: a.reader.name, location: a.reader.location },
  };
}

module.exports = { publicAttendance };
