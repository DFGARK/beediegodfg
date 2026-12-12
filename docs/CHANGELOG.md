# ATTENDVO — Historial de cambios

## Hora real de las lecturas sin Internet (rama fix/hora-real-sin-internet) — sin merge, sin publicar
- Firmware `attendvo_estacion` 2.1.0 y `attendvo_estacion_20x4` 2.4: si la estación arranca sin Internet, cada
  lectura guarda el segundo desde el arranque. Cuando vuelve la hora NTP (mismo arranque), se envía la hora real
  calculada con `timeQuality: "NTP_ESTIMATED"`. Al sincronizar se espera hasta 5 min a la hora NTP antes de
  mandar lecturas sin hora. Si la estación se reinició antes de tener hora, la lectura sigue en `time_review`.
- Firmware 20x4: si arrancaba sin WiFi nunca pedía la hora NTP; ahora la pide al volver la conexión.
- Servidor: acepta `NTP_ESTIMATED` con las mismas validaciones (no en el futuro, no más de 30 días).
  Si una lectura offline llega después de otra del mismo día hecha en otra estación, y fue más de 1 min antes,
  corrige hora, estado y estación (solo registros RFID automáticos, sin cambios manuales ni excusas), avisa al
  panel (`attendance:updated`) y lo deja en auditoría (`OFFLINE_TIME_CORRECTION`). Sin cambios de base de datos.
- Firmware sin compilar ni probar en hardware; servidor con pruebas (`test/attendance.offlineTime.test.js`).

## ATTENDVO 1.0: instalación nueva en Render (rama release/attendvo-1.0) — sin merge, sin publicar
- Todo en Render: `render.yaml` crea la base (Postgres 17, Basic-256mb, 5 GB, Virginia, solo red privada),
  el servidor (Starter, no se duerme) y la web (sitio estático). Guía: `docs/INSTALACION_RENDER.md`.
- Web como sitio estático (`output: export`); ficha del estudiante en `/students/ficha?id=...`.
- Respaldos: diario cifrado (AES-256-GCM) a Cloudflare R2 con 30 diarios y 12 mensuales, Respaldar ahora,
  Descargar respaldo y restauración probada. Detalle en `docs/RESPALDOS.md`.
- Instalación inicial `/setup` con `SETUP_TOKEN`: colegio + administrador, o restaurar un respaldo.
- Importador Colplex: HS = sección A, BYS = sección B; CCLL y Computación son secciones aparte en 10mo y 11mo.

## ATTENDVO Family (rama feat/hardware-estaciones) — sin merge, sin publicar, apagado
- Portal de padres en `/family` (login, activación, inicio, historial, excusas, avisos, perfil; PWA). Administración en `/settings/guardians`.
- Tablas `Guardian`, `GuardianStudent`, `PushSubscription`, `FamilyNotification`; `School.familyEnabled`; excusas `NEEDS_INFO`, `source`, `requestedByGuardianId` (`2026-12-attendvo-family.sql`).
- Doble llave: `FAMILY_ENABLED=true` en el servidor + interruptor del colegio. Notificaciones centralizadas sin envíos reales. Detalle en `docs/FAMILY.md`.

## Registro rápido de estudiantes y tarjetas (rama feat/hardware-estaciones) — sin merge, sin publicar
- Importación Excel con plantilla, vista previa, corrección/exclusión de filas y actualización explícita de existentes; exportación.
- Registro continuo por grado y sección (`/students/quick-link`), auto-avance, saltar/anterior/buscar/pausar/continuar, se retoma al recargar.
- Perfil: vincular, reemplazar, desvincular, bloquear e historial de tarjeta. Baja con tarjeta liberada o bloqueada.
- Validación de UID (hex 4/7/10 bytes), sin asignar a inactivos, reasignación solo ADMIN/DIRECTOR/COORDINATOR, bloqueo de estación por usuario.
- `Student.colplexId` (SQL aditivo). Firmware 20x4 v2.3 con pantallas de vinculación. Detalle en `docs/REGISTRO_RAPIDO.md`.

## Estaciones fisicas (rama feat/hardware-estaciones)
- Firmware nuevo en `firmware/attendvo_station/` (PN532 SPI, LCD 20x4, buzzer no bloqueante, cola offline LittleFS, NTP, heartbeat, vinculacion). Sin compilar ni probar en hardware.
- Backend: credencial individual por estacion (hash), `eventId` idempotente, respuestas `result/code/retryable`, tarjeta bloqueada, hora NTP vs servidor, sesiones de vinculacion rapida, estado conectado por heartbeat.
- SQL aditivo: `backend/prisma/sql/2026-12-hardware-estaciones.sql` (aplicar antes de publicar).
- Web: Lectores con datos reales y credenciales; boton Vincular tarjeta en el estudiante. Se elimino de la pagina de Lectores la API key global escrita en el texto.
- Docs: `firmware/README.md`, `docs/HARDWARE.md`.

## Rama `fix/rfid-estudiantes-reportes` (sobre `main`) — sin merge, sin publicar

- **Error crítico del listado de estudiantes:** `GET /students` sin `limit` aplicaba `take: 1` (`Math.max(1, 0)`), por eso aparecían 1 o 2 estudiantes. Introducido en `1225506`. Corregido con prueba de regresión.
- **Estudiantes dados de baja:** antes "eliminar" solo desactivaba y la tarjeta quedaba atada al estudiante inactivo (el lector la rechazaba con 403). Ahora desactivar **libera la tarjeta**; hay eliminación permanente (solo ADMIN/DIRECTOR, vista previa, confirmación por código, una sola transacción, auditoría) y botón "Liberar tarjeta" para los inactivos existentes.
- **Pantalla de Estudiantes:** filtros de grado, sección y estado (Activos/Inactivos/Todos), conteos (registrados, activos, en la vista) y paginación de 50.
- **Escaneo RFID:** las respuestas de error incluyen `code` (`UNKNOWN_CARD`, `INACTIVE_STUDENT`, `READER_UNREGISTERED`, `READER_DISABLED`, `INVALID_UID`) y el UID se normaliza (mayúsculas, sin `:` `-` ni espacios) al buscar y al guardar. El firmware no está en el repositorio: **no se modificó ni se pudo comprobar su manejo de errores**.
- **Reportes:** tarjetas independientes (diario, mensual, por estudiante, semanal, personalizado) con filtros de grado y sección y **nombre de archivo editable** (automático por defecto, "Restablecer", no se sobrescribe si ya lo editaste, caracteres inválidos reemplazados, extensión forzada). Vista previa, filtro por estado y descarga por hojas o ZIP pasan a "Opciones avanzadas".

## Rama `feature/calendario-masivo` (sobre `feature/excusas-reportes`) — sin merge, sin publicar

### Calendario escolar (reemplaza a `NonSchoolDay`)
- Nueva pantalla "Calendario escolar" en el menú lateral (vistas mes, semana, año y lista; filtros por grado, sección y tipo; selección de un día, varios o rango). Sale de Configuración.
- Modelo `CalendarException` + `CalendarExceptionScope`: feriado, vacaciones, suspensión, horario especial, recuperación, voluntariado, excursión, deportivo, institucional, virtual y personalizado.
- Alcance: todo el colegio, grados, secciones o estudiantes. Prioridad: estudiante > sección > grado > colegio; en empate gana la más reciente.
- Conflictos del mismo nivel con resultado distinto bloquean hasta confirmar; cambios sobre fechas pasadas piden confirmación con vista previa del efecto (código 409 `RETROACTIVE`).
- Horario especial: `lateTime` reemplaza el límite de puntualidad y la ventana de tardanza se desplaza igual.
- Borrado lógico + `AuditLog`. Lectura para todos los roles; edición solo ADMIN, DIRECTOR y COORDINATOR.
- Reportes, estadísticas del dashboard, aprobación de excusas y clasificación RFID respetan el calendario **por estudiante** (celda "-" cuando el día no cuenta para ese estudiante).
- Exportación del calendario a Excel.

### Registro masivo
- Pantalla `/attendance/bulk` (botón "Registro masivo" en Asistencias) para ADMIN, DIRECTOR y COORDINATOR.
- Métodos: por excepción (todos presentes, se marcan los ausentes) y por selección. Destino: asistencia oficial o asistencia propia de una actividad (`ActivityAttendance`).
- Borrador: no escribe asistencia. Confirmar exige la casilla de verificación, es transaccional e idempotente. Si ya existe asistencia distinta: política `KEEP` (por defecto) u `OVERWRITE` (queda como `CORRECTION`, conserva la hora RFID).
- Registros nuevos: origen `BULK`, sin hora de ingreso inventada. No envía sockets ni avisos a familias.
- Reversión con motivo obligatorio: no toca lo modificado después ni lo que tiene excusa.
- Historial, continuar borrador, descartar, Excel por lote (todos/ausentes/por grado y sección) e historial de actividades.

### Esquema (aditivo, `prisma db push`)
`CalendarException`, `CalendarExceptionScope`, `BulkAttendanceBatch`, `BulkAttendanceRecord`, `ActivityAttendance`, `AuditLog`, `Attendance.source`. `NonSchoolDay` ya no existe: **antes de `db push` en staging, respaldar** y copiar los feriados existentes si los hay.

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
