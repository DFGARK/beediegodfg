# ATTENDVO — Historial de cambios

## Rama `feature/excusas-reportes` (sobre `fix/auditoria-p0`) — sin merge, sin publicar

### Excusas
- Estados: Pendiente / Aprobada / Rechazada. Solo **Coordinación** aprueba o rechaza (rechazar exige motivo). Docentes solo consultan.
- Búsqueda por nombre, apellido o código; filtros simultáneos: grado, sección, tipo, estado, rango de fechas; "Limpiar filtros".
- Tabla: Estudiante, Grado, Sección, Tipo, Motivo, Fecha de ausencia, Estado, Registrado por, Aprobado por, Acciones. Paginación en servidor (máx. 100 por página).
- El nombre del estudiante abre el perfil existente `/students/[id]` (sin perfiles duplicados). Al volver se conservan filtros, búsqueda, página y posición (sessionStorage).
- "Nueva excusa": búsqueda de estudiante; un día o rango consecutivo (máx. 60 días).
- Aprobar marca EXCUSADO los días escolares hasta hoy sin registro o con ausencia.
- Borrado lógico con historial (`ExcuseAudit`); una excusa aprobada no se borra.
- Excusas anteriores quedan como Aprobadas y usan su fecha de creación.

### Calendario escolar
- Modelo `NonSchoolDay` (feriados/vacaciones por colegio). API `/api/v1/calendar`; pestaña "Calendario escolar" en Configuración.
- Los reportes excluyen fines de semana, días no escolares y fechas futuras. Además se omiten días laborables sin ningún registro en toda la escuela (se avisa en la vista previa y en el Excel como "días omitidos").

### Reportes
- Diario, Semanal, Mensual, Personalizado y Por estudiante; filtros Grado, Sección y Estado (con "todos").
- Vista previa con tabla, totales, número de estudiantes y paginación. La descarga usa el mismo código y los mismos filtros que la vista previa.
- Porcentaje = (Presente+Tarde) / (Presente+Tarde+Ausente); los excusados no cuentan.
- Descarga en 3 modalidades: solo la selección, libro con una hoja por grado/sección (+ Resumen), ZIP con un Excel por grado/sección.
- Nombres automáticos, p. ej. `ATTENDVO_Diario_11mo_HS_Seccion_A_2026-12-08.xlsx`, `ATTENDVO_Mensual_Todos_Grados_2026-12.xlsx`, `ATTENDVO_Semanal_..._2026-12-07_al_2026-12-11.xlsx`. Sin tildes ni caracteres especiales.
- Cada Excel incluye institución, grado, sección, período, estado y total de registros.
- Convención de respaldo semanal (solo función auxiliar `backupFileName`, **no hay tarea programada**): `ATTENDVO_Respaldo_Semanal_<lunes>_al_<domingo>.zip`.

### Otros
- Nombre del estudiante enlaza al perfil también en Asistencias y Dashboard (Estudiantes y búsqueda global ya enlazaban).
- Interceptor 401: limpia sesión y redirige a /login.
- Rol `COORDINATOR`; permisos verificados en el servidor.
- Dependencia nueva: `jszip`.

### Verificación y límites (honesto)
- Pruebas automáticas del backend: 101 (UTC, America/Guatemala, Asia/Tokyo), con doble de Prisma.
- `tsc --noEmit` y `next build`: correctos.
- Recorridos de interfaz (Playwright) contra el backend real con BD **simulada** (800 estudiantes): Excusas 30/30, Reportes 27/27; Excel/ZIP descargados y abiertos.
- **No** probado contra PostgreSQL real. `schema.prisma` **no validado** por Prisma (binarios bloqueados aquí): correr `prisma validate` y `prisma db push` (cambios solo aditivos) en staging antes de nada.
- Los feriados de Guatemala hay que registrarlos en Configuración > Calendario escolar.
- Hay que crear un usuario COORDINATOR; si no, nadie puede aprobar excusas.
- Los estudiantes no tienen foto en el sistema: se muestran iniciales.
