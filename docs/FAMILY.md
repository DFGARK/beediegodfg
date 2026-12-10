# ATTENDVO Family — Portal de padres y encargados

Rama `feat/hardware-estaciones`. **No publicado. Apagado por defecto.**

## URLs (cuando se publique)
- Portal: `https://attendio-bay.vercel.app/family`
- Inicio de sesión: `https://attendio-bay.vercel.app/family/login`
- Activar cuenta (enlace de invitación): `/family/activate?token=…`
- Nueva contraseña: `/family/reset?token=…`
- Administración (personal): `/settings/guardians` (también desde Configuración → "Padres y encargados")

Es una app aparte del panel administrativo. Tiene su propio inicio de sesión, su sesión (otro secreto JWT) y navegación inferior en el celular. Se puede instalar en el teléfono (PWA): `public/family-manifest.webmanifest` y `public/family-sw.js`.

## Encenderlo (doble llave)
1. Aplicar en Supabase, en este orden: `2026-12-hardware-estaciones.sql` y después `2026-12-attendvo-family.sql`. Son aditivos y se pueden repetir.
2. Render: `FAMILY_ENABLED=true`. Sin esa variable, nadie entra aunque el colegio lo encienda.
3. Web: Configuración → Padres y encargados → "Encender para el colegio" (solo ADMIN o DIRECTOR).

## Cuenta de prueba
- Opción A (base de pruebas): `ALLOW_FAMILY_DEMO=true node scripts/family-demo.js --con-asistencias`. Crea un grado "DEMO Family" con dos estudiantes ficticios y el encargado `demo.family@attendvo.test`, e imprime la contraseña una sola vez. **No lo corras en la base de producción.**
- Opción B (desde la web): Padres y encargados → Nuevo encargado → eligir estudiante(s) → "Crear e invitar". Copias el enlace y lo abres para crear la contraseña.

## Vincular padres y estudiantes
Solo el colegio vincula: "Nuevo encargado", "Estudiantes" (agregar o quitar) o "Importar" (Excel, una fila por hijo). Un padre puede tener varios hijos y un estudiante varios encargados. Desactivar la cuenta o quitar el vínculo corta el acceso de inmediato. Roles: ADMIN, DIRECTOR y SECRETARY administran encargados; solo ADMIN y DIRECTOR encienden el módulo y ven el panel de envíos.

## Qué ve el padre
Asistencia de hoy (sin hora exacta), resumen del mes, calendario (presente, tarde, ausente, justificada, día no escolar, sin registro aplicable), historial, reporte Excel por mes o rango, excusas (con anticipación; Coordinación aprueba, rechaza o pide información), avisos y preferencias. Nunca recibe el UID de la tarjeta, la hora de ingreso, el lector, datos de otros estudiantes ni quién del personal revisó la excusa. Las restricciones se aplican en la API, no solo en la pantalla.

## Notificaciones
Todas pasan por `backend/src/lib/notify.js`. Cada aviso se guarda en `FamilyNotification` con `dedupeKey` único, así que escanear varias veces no repite el mensaje.

| Canal | Estado |
|---|---|
| Dentro de la app (Avisos) | Funciona |
| PWA push | Hecho, sin activar. Falta instalar `web-push`, generar llaves VAPID y autorizar |
| Correo | Adaptador listo (Resend), sin activar. Falta cuenta y dominio verificado, y autorizar |
| WhatsApp | Adaptador listo (WhatsApp Business API oficial, plantillas), sin activar. Falta cuenta de Meta, número, plantilla aprobada y autorizar. Exige consentimiento y teléfono |

Envío real solo con `FAMILY_NOTIFICATIONS_LIVE=true` más las credenciales del proveedor. Sin eso, los envíos externos quedan como "sin proveedor" (DISABLED). Los adaptadores de correo y WhatsApp **no se han probado con los servicios reales**.

Eventos:
- Ingreso por RFID, solo lectura real del día. No avisan el registro masivo, la asistencia manual ni los días sin clases.
- Si un evento offline llega más de 10 minutos tarde, solo se avisa dentro de la app y se dice que llegó tarde.
- Excusa recibida, aprobada, rechazada o con información solicitada.

Variables opcionales: `COST_WHATSAPP_USD`, `COST_EMAIL_USD`, `RESEND_API_KEY`, `FAMILY_EMAIL_FROM`, `WHATSAPP_TOKEN`, `WHATSAPP_PHONE_ID`, `WHATSAPP_TEMPLATE`, `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `FAMILY_PUBLIC_URL`.

## Cambios en la API
- Padres (`/api/v1/family`): `GET /status`, `POST /auth/login|activate|forgot|reset`, `GET /me`, `PUT /password`, `GET /students/:id/today|calendar|report`, `GET|POST /excuses`, `POST /excuses/:id/respond`, `GET /notifications`, `POST /notifications/read-all`, `POST /notifications/:id/read`, `PUT /preferences`, `GET /push/config`, `POST /push/subscribe|unsubscribe`.
- Personal (`/api/v1/guardians`): `GET|PUT /module`, `GET /notifications/stats`, `GET /import/template`, `POST /import/analyze|commit`, `GET /`, `POST /`, `PUT /:id`, `POST /:id/students`, `DELETE /:id/students/:studentId`, `POST /:id/status`, `POST /:id/invite`.
- Excusas: nuevo estado `NEEDS_INFO` y `POST /excuses/:id/request-info` (solo Coordinación). Aprobar o rechazar también funciona desde `NEEDS_INFO`.

## Pendiente
- Entorno Preview funcional: requiere un backend y una base de pruebas separados (Render y Supabase). Hoy el frontend de Preview apuntaría a la API de producción, que no tiene este código.
- Envío del enlace de recuperación por correo (sin proveedor solo funciona el enlace que genera el colegio).
- Verificación de teléfono por código, foto autorizada del estudiante, certificados médicos (versión futura), invitaciones masivas al importar.
