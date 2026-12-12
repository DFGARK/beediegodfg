# ATTENDVO — Auditoría técnica

Fecha: 2026-12-08 · Rama: `fix/auditoria-p0` · Base: `main` (1b5cb9c)

## Cómo leer este documento

- **Reproducido**: ejecuté el código real del repositorio y vi el fallo.
- **Probado**: hay una prueba automática que falla con el código anterior y pasa con el nuevo.
- **Solo leído**: lo deduje leyendo el código; no lo ejecuté.
- **No verificable aquí**: depende de algo que no está en el repositorio o a lo que no tuve acceso.

Limitación importante: en el entorno de trabajo no se pudo ejecutar `prisma generate` ni conectarse a una base de datos real (descarga de binarios bloqueada). **Todo el código que toca Prisma se probó contra un doble de pruebas, no contra PostgreSQL.** Antes de publicar hay que probarlo contra una BD de staging.

Prioridades: **P0** seguridad o datos erróneos en producción · **P1** funcionalidad rota o riesgo alto · **P2** mejora importante · **P3** pulido.

## Resumen del estado

| Estado | Cantidad |
|---|---|
| Problemas corregidos en esta rama (P0 y P1, con pruebas) | 7 |
| P0/P1 pendientes que requieren decisión o acceso (A–F) | 6 |
| Pruebas automáticas | 63 (todas pasan con TZ=UTC y TZ=America/Guatemala) |
| Frontend | `tsc --noEmit` sin errores; `next build` no ejecutado |

## Corregido en esta rama

| # | Prio | Problema | Evidencia | Commit |
|---|---|---|---|---|
| 1 | P0 | Si `API_KEY` no está definida, el middleware dejaba pasar a cualquiera (`undefined !== undefined` es falso). Cualquiera podía registrar asistencias. | Reproducido y probado | 12cfab5 |
| 2 | P0 | El servidor de Render corre en UTC: el día y la puntualidad se calculaban con la hora UTC. Con la hora de Guatemala (UTC-6), 06:50, 07:45 y 08:30 quedaban **todas como ausente**; las lecturas de la tarde caían en el día siguiente. | Reproducido y probado | 7ca97d7 |
| 3 | P0 | El websocket aceptaba a cualquiera sin sesión y emitía a todos los eventos con nombre, fecha de nacimiento, dirección, teléfono y UID de tarjeta de cada estudiante. | Reproducido (cliente sin token recibió datos) y probado | e52130a |
| 4 | P1 | Estudiante desactivado seguía registrando; lector no registrado causaba error 500; lector desactivado seguía registrando; lecturas simultáneas de dos estaciones podían chocar con la restricción de unicidad; cada lectura repetida volvía a avisar al panel. | Probado (doble de Prisma) | c68ea73 |
| 5 | P0 | Cualquier usuario autenticado podía leer/editar/desactivar estudiantes, excusas, grados, lectores y usuarios **de otro colegio** conociendo el id (IDOR). Cualquier rol, incluido docente, podía modificar datos. Crear/editar estudiante aceptaba todo `req.body` (asignación masiva). | Probado: 10 de 12 pruebas fallan con el código anterior | bea45b8 |
| 6 | P0 | Los 37 `catch` devolvían `err.message` (mensajes de Prisma, tablas, rutas). | Probado | 4d571b3 |
| 7 | P0 | Token JWT válido 7 días aunque el usuario fuera desactivado o degradado; login sin límite de intentos; cuerpos de hasta 10 MB; sin `trust proxy`; errores de CORS/JSON respondían 500. | Probado | 4d571b3 |

Cambio de comportamiento a tener en cuenta: los **docentes pasan a solo lectura** en estudiantes, excusas, grados y lectores (conservan asistencia manual). Es la lectura más conservadora de "los docentes no aprueban excusas, solo Coordinación"; ver decisiones pendientes.

## Pendiente — requiere tu decisión o acceso

| # | Prio | Problema | Estado |
|---|---|---|---|
| A | P0 | `seed.js` crea el admin `admin@beehive.edu.gt` con contraseña `Admin2026!`, **y el repositorio es público**. Si no se cambió en producción, cualquiera puede entrar. | Solo leído. **Cambiar la contraseña ya** (y revisar si el usuario existe en la BD de producción). No lo modifiqué para no tocar datos. |
| B | P0 | Repositorio público: `.env.example` con una `API_KEY` de ejemplo predecible. Si producción usa un valor parecido, es adivinable. | Solo leído. Rotar la clave en Render y en el firmware. |
| C | P1 | El firmware del ESP32 **no está en el repositorio**. `/attendance/register` responde con la fila completa del estudiante (cumpleaños, dirección, teléfono, correo) al lector. No pude cambiarlo sin romper el firmware. | Pendiente: necesito el código del ESP32. |
| D | P1 | Modo sin conexión: la estación no puede enviar la hora real de la lectura; el servidor sella la hora de llegada de la sincronización como entrada (y con la regla de ausente puede marcar tarde/ausente por error). | Resuelto en la rama `fix/hora-real-sin-internet`: la estación manda `eventTime` + `timeQuality` (`NTP` o `NTP_ESTIMATED`), el servidor valida y usa esa hora, y corrige un registro posterior si la lectura offline fue antes. Sin hora calculable (reinicio sin Internet) queda en `time_review`. Firmware sin probar en hardware. |
| E | P1 | Regla de negocio actual: escanear **después** de `lateTime` = AUSENTE. Se mantuvo sin cambios. | Decisión del colegio (¿llegada muy tarde es tardanza o ausencia?). |
| F | P1 | El rol COORDINADOR no existe (solo ADMIN, DIRECTOR, TEACHER, SECRETARY). Hoy la aprobación de excusas la tienen ADMIN/DIRECTOR/SECRETARY. | Decisión + migración de enum. |

## Pendiente — sin decisión previa

| # | Prio | Problema | Evidencia |
|---|---|---|---|
| G | P1 | Las estadísticas cuentan "pendiente" como ausente. | Solo leído |
| H | P1 | El reporte mensual de Excel marca "A" los días sin registro, incluyendo días futuros y feriados. | Solo leído |
| I | P1 | No existe el modelo docente–grupo: un docente ve todo el colegio. | Solo leído |
| J | P2 | Limitador de intentos en memoria: válido para una instancia; con varias instancias hay que usar Redis/BD. | Diseño |
| K | P2 | JWT en `localStorage` (zustand persist): expuesto a XSS. Migrar a cookie httpOnly requiere cambios de CORS/CSRF. | Solo leído |
| L | P2 | Sin RLS en Supabase ni plan de respaldos de 3 niveles. | No verificable aquí |
| M | P2 | Falta `helmet`/cabeceras de seguridad, logs estructurados y auditoría de cambios. | Solo leído |
| N | P2 | Los campos `date` usan `@db.Date` mapeado desde medianoche UTC: correcto pero frágil; conviene un test contra PostgreSQL real. | Diseño |
| O | P3 | Historial: 3 commits previos de `main` están firmados como "Claude" (21f0832, 0159d62, 54843e5); no se reescribió el historial. | Informativo |

## No iniciado (según el plan maestro)

Portal de familias (debe quedar **deshabilitado en producción** hasta tu autorización), notificaciones (Web Push, correo, WhatsApp), exportación a Colplex (sin inventar el formato), respaldos de 3 niveles, RLS de Supabase, matriz de navegación frontend completa.

## Calendario y registro masivo: pendiente / limitaciones

- No implementado: importación desde Excel, "grupos personalizados", mostrar el calendario en ATTENDVO Family, exportación Colplex (requiere plantilla oficial), avisos a familias por actividades, políticas RLS y permisos docente–grupo.
- La interfaz de reglas por **estudiante** existe en el calendario; en el registro masivo el alcance por estudiante lo soporta la API pero no la pantalla.
- Sin probar contra PostgreSQL real: falta correr `prisma db push` en staging y repetir el flujo (calendario, masivo, revertir).
- Dos reglas por defecto a confirmar con el colegio: política de conflictos `KEEP`, y que una actividad opcional no penalice a quien no participa.

## Qué verificar antes de publicar (no lo publiqué)

1. Render: `API_KEY` **definida** y no predecible; `JWT_SECRET` ≥ 16 caracteres (el servidor ahora **no arranca** sin él); `SCHOOL_TIMEZONE` es opcional (por defecto America/Guatemala).
2. Probar contra una BD de staging (no solo el doble): registro de asistencia, reporte diario/mensual, creación y edición de estudiantes.
3. Probar el firmware real contra la respuesta nueva (`duplicate` es un campo añadido; el resto no cambió) y con lectores que envían `readerId` registrado y activo.
4. Cambiar la contraseña del admin (pendiente A) y rotar `API_KEY` (pendiente B).
