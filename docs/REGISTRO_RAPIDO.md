# ATTENDVO — Registro rápido de estudiantes y tarjetas RFID

Rama `feat/hardware-estaciones`. **No publicado.** Requiere aplicar antes en Supabase el SQL
`backend/prisma/sql/2026-12-hardware-estaciones.sql` (aditivo; agrega `Student.colplexId`).

## Rutas en la web
| Qué | Ruta |
|---|---|
| Listado (Importar, Exportar, Registro rápido, filtro "Sin tarjeta") | `/students` |
| Registro continuo por grado y sección | `/students/quick-link` (acepta `?grade=…&section=…`) |
| Tarjeta en el perfil (vincular, reemplazar, desvincular, bloquear, historial) | `/students/<id>` |
| Estación en modo vinculación / regresar a asistencia | `/readers` |

## Uso
1. **Importar:** Estudiantes → Importar → subir el Excel (sirve el de Colplex tal cual: `#, Estudiante, Grado, Usuario Colplex`;
   "APELLIDOS, NOMBRES" pasa a formato normal, regla del colegio HS = sección A y BYS = sección B:
   "SEPTIMO HIGH SCHOOL A" → 7mo · A, "SEPTIMO BYS B" → 7mo · B, "DECIMO HS CCLL A" → 10mo · A CCLL,
   "UNDECIMO BYS COMPU" → 11mo · B Computación, primaria → "4to Primaria" · A/B; el Usuario Colplex queda como código). Muestra cuántos se agregarán y en qué grado y
   sección, y las filas con problema (resumidas). Si un grado no existe, Administración o Dirección pueden
   marcar "Crearlos automáticamente". Botón "Agregar N estudiantes" y luego, por cada sección, el botón
   "Registrar tarjetas" que abre el registro continuo con ese grupo ya elegido. La revisión fila por fila
   (corregir o excluir) es opcional y está escondida. El servidor vuelve a validar todo al confirmar.
2. **Registro continuo:** Estudiantes → Registro rápido RFID → grado, sección, estación conectada,
   "Solo sin tarjeta" o "Todos" → Iniciar. Se acerca cada carnet; si la tarjeta está libre se
   asigna sola (casilla "Confirmar automáticamente") y pasa al siguiente. Si la tarjeta ya es de otro
   estudiante siempre se pregunta; reasignar solo lo pueden Administración, Dirección o Coordinación
   y queda en el historial. Saltar, Anterior, Buscar, Cambiar tarjeta, UID manual, Pausar
   (la estación vuelve a asistencia), Continuar y Finalizar. Al recargar la página se retoma.
3. **Individual:** Nuevo estudiante → "Guardar y vincular tarjeta", o en el perfil "Vincular tarjeta".
   También se puede escribir el UID a mano.

Mientras una estación está en vinculación **no registra asistencias**. Solo una persona a la vez
puede usar una estación (`READER_BUSY`). La sesión individual dura hasta 5 min; la continua hasta
30 min y cada tarjeta confirmada la extiende 10 min.

## Validaciones de tarjeta
UID hexadecimal de 4, 7 o 10 bytes (8/14/20 caracteres), en mayúsculas, sin espacios, `:` ni `-`,
conservando ceros a la izquierda (`d0:cb:8a:5f` → `D0CB8A5F`). No se asigna a estudiantes inactivos,
no se repite entre estudiantes (índice único en la base) y nada se asigna sin respuesta del servidor.
Al dar de baja se elige: liberar la tarjeta o dejarla bloqueada.

## Cambios en la API (todas con sesión del personal)
- `GET /students?card=none|assigned` — filtro por tarjeta (sin `limit` devuelve todos).
- `GET /students/import/template` — plantilla `.xlsx` con hoja de grados disponibles.
- `POST /students/import/analyze` `{ fileBase64 }` o `{ rows }` — vista previa, no escribe.
- `POST /students/import/commit` `{ rows, updateExisting, createGrades }` — revalida y aplica (`createGrades` solo ADMIN/DIRECTOR).
- `GET /students/export?grade&section&isActive&card&filename` — Excel (mismas columnas que la plantilla).
- `GET /students/:id/card-history` — historial de tarjetas.
- `PATCH /students/:id/rfid` — ahora valida el UID, rechaza inactivos y audita.
- `DELETE /students/:id?cardAction=block` — dar de baja conservando la tarjeta bloqueada.
- `GET /readers/:id/link-session` — sesión vigente (para retomar).
- `POST /readers/link-sessions/:sid/discard` — descartar la tarjeta detectada sin cerrar la sesión.
- `POST /readers/:id/link-sessions` `{ mode: 'CONTINUOUS' }` — 409 `READER_BUSY` si la usa otra persona.
- `POST /readers/link-sessions/:sid/confirm` `{ studentId, replace }` — `replace` solo ADMIN/DIRECTOR/COORDINATOR (403 `REASSIGN_FORBIDDEN`).
- `GET /readers` — cada lector incluye `linkSession` (quién la usa y cuándo vence).

## Firmware (`firmware/attendvo_estacion_20x4/`, v2.4)
v2.4: hora real de lecturas hechas sin Internet (ver «Hora» en `firmware/README.md`).

Con una sesión abierta, el heartbeat pasa de 20 s a 2 s y la pantalla muestra
"VINCULACION RFID / Acerque su carnet / Esperando..." → "TARJETA DETECTADA / UID / Confirme en la web" →
"TARJETA VINCULADA / nombre / Siguiente tarjeta". En vinculación, si no hay WiFi o servidor el escaneo
**no** se guarda en la cola offline (no se convierte en asistencia). **No compilado ni probado en hardware.**

## Pendiente
- Fotografía del estudiante (necesita almacenamiento de archivos; no hay campo todavía).
- Importar encargados (parte de ATTENDVO Family).
