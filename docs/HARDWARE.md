# Estaciones físicas ATTENDVO (backend)

Cambios del backend para las estaciones ESP32. Firmware: `firmware/README.md`.

## Autenticación
- Cada estación: headers `x-reader-id` + `x-api-key`. En la BD solo se guarda el **hash** (`Reader.apiKeyHash`).
- Generar / regenerar: `POST /readers/:id/credential` (ADMIN, DIRECTOR). Revocar: `DELETE /readers/:id/credential` (también desactiva la estación).
- La clave global antigua (`API_KEY`) sigue valiendo para estaciones **sin** credencial propia. Una estación con credencial propia ya no acepta la global.
  Cuando las 3 tengan credencial: `ALLOW_LEGACY_API_KEY=false` en Render.
- Límite: `READER_RATE_MAX` solicitudes/minuto por estación (240 por defecto).

## `POST /attendance/register`
Cuerpo: `rfidUid, readerId, eventId?, eventTime? (epoch s o ISO), timeQuality? ('NTP'|'UNSYNCED'), offline?`.
Respuesta: los campos de la asistencia (como antes) más `success`, `result`, `studentName`, `attendanceStatus`, `duplicate`, `retryable`.
Errores: `success:false`, `result`, `code`, `retryable`.

| result | HTTP | Reintentar |
|---|---|---|
| attendance_registered / late_arrival / attendance_duplicate / non_school_day | 200 | no |
| time_review (evento offline sin hora confiable; no crea asistencia) | 200 | no |
| link_detected (estación en modo vinculación; no crea asistencia) | 200 | no |
| unknown_card | 404 | no |
| card_blocked / inactive_student / reader_disabled | 403 | no |
| card_reassigned (lectura offline anterior al cambio de dueño de la tarjeta) | 409 | no |
| invalid_event | 400 | no |
| server_error | 500 | **sí** |
| auth_error | 401 | no (revisar credencial) |
| rate_limited | 429 | sí |

Idempotencia: `(readerId, eventId)` único en `ScanEvent`. Repetir el mismo `eventId` devuelve la respuesta ya decidida (`replayed:true`) sin crear otro registro.
Día no escolar: se conserva el registro (como se aprobó antes) pero no cuenta en estadísticas; la estación muestra «DIA NO ESCOLAR».

## Heartbeat — `POST /readers/:id/heartbeat`
Envía `firmwareVersion, wifiRssi, pendingEvents, latencyMs, synced, lastError, ipAddress`. Responde `serverTime, epoch, linking`.
«Conectado» = último latido hace menos de `READER_ONLINE_SECONDS` (45). Se calcula al consultar; el campo `isOnline` guardado ya no se usa como verdad.

## Vinculación rápida
1. `POST /readers/:id/link-sessions {studentId, mode?: 'SINGLE'|'CONTINUOUS', ttlSeconds?}` (exige estación conectada; una sesión activa por estación).
2. La estación la recibe en el heartbeat; la siguiente tarjeta va a la sesión (no genera asistencia): `GET /readers/link-sessions/:sid` → `detectedUid` y disponibilidad.
3. `POST /readers/link-sessions/:sid/confirm {replace?}`; `POST .../cancel`. Una tarjeta ya asignada exige `replace:true` (se le quita al otro estudiante, con auditoría).
4. Expira sola (máx. 300 s) y la estación vuelve al modo normal.
Bloquear tarjeta: `PATCH /students/:id/rfid-block {blocked}`.

## Migración
`backend/prisma/sql/2026-12-hardware-estaciones.sql` (aditiva, idempotente): columnas en `Reader` y `Student`, tablas `ScanEvent` y `CardLinkSession` (RLS activado).
Aplicar en Supabase **antes** de publicar el código.

## Modo registro (tarjeta maestra) — `POST /readers/:id/capture`
La estación en modo registro manda `{rfidUid}`; el servidor **no** registra asistencia: guarda el UID en «UIDs desconocidos» (`result: captured`) o responde `card_in_use` si ya tiene dueño. Se asigna desde la web.
Firmware de una sola pieza con portal WiFi en el celular: `firmware/attendvo_estacion/attendvo_estacion.ino`.
