const test = require('node:test');
const assert = require('node:assert');
const { publicAttendance } = require('../src/lib/serializers');

const full = {
  id: 'att1', date: new Date('2026-12-08'), checkInTime: new Date('2026-12-08T13:00:00Z'),
  status: 'PRESENT', isManual: false, studentId: 's1', readerId: 'r1',
  createdAt: 'x', updatedAt: 'y',
  student: {
    id: 's1', studentCode: 'C-001', firstName: 'Ana', lastName: 'Prueba', isActive: true, gradeId: 'g1', schoolId: 'A',
    email: 'ana@example.com', phone: '5555-0000', address: 'dato ficticio', birthDate: '2010-01-01', rfidUid: 'AA11BB22',
    grade: { id: 'g1', name: 'Primero', section: 'A', year: 2026, schoolId: 'A' },
  },
  reader: { id: 'r1', name: 'Entrada', location: 'Porteria', ipAddress: '10.0.0.5', isOnline: true },
};

test('no expone datos personales del estudiante ni datos internos del lector', () => {
  const out = publicAttendance(full);
  for (const k of ['email', 'phone', 'address', 'birthDate', 'rfidUid']) {
    assert.ok(!(k in out.student), `student.${k} no debe salir`);
  }
  assert.ok(!('ipAddress' in out.reader));
  assert.ok(!('createdAt' in out));
});

test('conserva todo lo que usan las pantallas de asistencia', () => {
  const out = publicAttendance(full);
  assert.strictEqual(out.id, 'att1');
  assert.strictEqual(out.status, 'PRESENT');
  assert.strictEqual(out.isManual, false);
  assert.strictEqual(out.checkInTime, full.checkInTime);
  assert.strictEqual(out.student.studentCode, 'C-001');
  assert.strictEqual(`${out.student.firstName} ${out.student.lastName}`, 'Ana Prueba');
  assert.strictEqual(`${out.student.grade.name} ${out.student.grade.section}`, 'Primero A');
  assert.strictEqual(out.reader.name, 'Entrada');
});

test('soporta asistencias sin lector o sin estudiante cargado', () => {
  assert.strictEqual(publicAttendance({ ...full, reader: null }).reader, null);
  assert.strictEqual(publicAttendance(null), null);
});
