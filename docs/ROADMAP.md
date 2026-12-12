# ATTENDVO — Hoja de ruta

Estados: No iniciado · En desarrollo · Implementado sin probar · Probado · Bloqueado · Listo para producción.
No hay porcentajes de avance: no se pueden medir con honestidad sin una BD de pruebas.

| Fase | Contenido | Estado |
|---|---|---|
| 0 | Auditoría (AUDIT.md) | Probado (lectura + pruebas con doble de Prisma) |
| 1 | Seguridad crítica: API key, websocket, tenant, roles, errores, sesión | Probado con doble de Prisma; **sin probar contra PostgreSQL** |
| 2 | Registro de asistencia (zona horaria, duplicados, inactivos) | Probado con doble de Prisma |
| 3 | Pruebas contra BD de staging + `next build` | No iniciado — **bloqueado**: sin acceso a Prisma engines ni a BD aquí |
| 4 | Contraseña del admin y rotación de API_KEY | Pendiente de Diego |
| 5 | Roles: COORDINADOR + excusas (flujo pendiente/aprobada/rechazada, auditoría). Falta modelo docente–grupo | Excusas y rol: probado con doble de Prisma y recorrido de interfaz con BD simulada; docente–grupo: No iniciado |
| 6 | Reportes (diario/semanal/mensual/rango/estudiante, feriados y días futuros excluidos, 3 modalidades de descarga, nombres automáticos) | Probado con doble de Prisma y recorrido de interfaz con BD simulada; **sin probar contra PostgreSQL** |
| 6b | Calendario escolar por alcance + registro masivo/actividades (backend y pantallas) | Probado con doble de Prisma (157 pruebas, 3 zonas horarias) y recorrido de interfaz con BD simulada; **sin probar contra PostgreSQL** |
| 7 | Modo sin conexión con hora real (`eventTime` + `timeQuality`) y firmware | Implementado sin probar en hardware (servidor probado con doble de Prisma). Falta: pantalla para revisar lecturas en `time_review` |
| 8 | Cookies httpOnly, cabeceras de seguridad, limitador compartido | No iniciado |
| 9 | Respaldos de 3 niveles y RLS de Supabase | No iniciado |
| 10 | Portal de familias (deshabilitado en producción hasta autorización) | No iniciado |
| 11 | Notificaciones: Web Push, correo, WhatsApp | No iniciado |
| 12 | Exportación Colplex (sin inventar formato; requiere muestra del formato real) | No iniciado — requiere muestra |

## Flujo de ramas

`main` (producción) ← `develop` ← `feature/*`, `fix/*`; `hotfix/*` desde `main`. Nada se publica ni se hace merge a `main` sin autorización de Diego.

## Costos a considerar para el año de operación (decisión de Diego, no se contrata nada sin autorización)

Supabase (plan con respaldos diarios), Render (plan que no se duerma), Vercel. Los precios cambian: confirmarlos en cada sitio antes de decidir.
