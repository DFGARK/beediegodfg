# ATTENDVO — Base de datos (cambios de calendario y registro masivo)

Esquema en `backend/prisma/schema.prisma`; se aplica con `prisma db push` (sin migraciones). Cambios aditivos salvo `NonSchoolDay`, que se reemplaza.

| Modelo | Para qué |
|---|---|
| `CalendarException` | Regla de calendario: nombre, tipo, rango de fechas, alcance, horarios, `mandatory`, `countsAttendance`, `separateAttendance`, borrado lógico. |
| `CalendarExceptionScope` | Grados (`gradeName`), secciones (`gradeId`) o estudiantes (`studentId`) a los que aplica. |
| `BulkAttendanceBatch` | Lote del registro masivo: estado `DRAFT/CONFIRMED/REVERTED`, método, alcance, estado por defecto, excepciones, `idempotencyKey` único por colegio, política de conflictos. |
| `BulkAttendanceRecord` | Una fila por estudiante del lote, con el valor anterior (para revertir) y el resultado `APPLIED/SKIPPED_CONFLICT/UNCHANGED`. |
| `ActivityAttendance` | Asistencia propia de una actividad; único por (actividad, estudiante, fecha). |
| `AuditLog` | Quién hizo qué sobre calendario y lotes. |
| `Attendance.source` | `RFID/MANUAL/BULK/IMPORT/CORRECTION`; nulo se interpreta como RFID (o MANUAL si `isManual`). |

## Reglas
- `countsAttendance`: si el día cuenta como día escolar oficial. `separateAttendance`: la asistencia va a la actividad, no a la oficial. Una actividad con ambas (voluntariado opcional) no altera el día oficial.
- Especificidad: estudiante (4) > sección (3) > grado (2) > colegio (1).
- Validar el esquema sin motores: ver `docs/TESTING.md`.
