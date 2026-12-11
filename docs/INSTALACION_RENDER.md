# ATTENDVO 1.0: instalación nueva en Render

Todo corre en Render. Supabase y Vercel quedan como estaban hasta comprobar que la instalación nueva funciona
y que sus respaldos se pueden restaurar. **No se borran antes.**

## Qué se contrata

| Servicio | Plan | Costo/mes |
|---|---|---|
| `attendvo-api` (servidor, API, estaciones, Socket.IO, avisos de Family, respaldos) | Web Service Starter, 0.5 CPU / 512 MB, Virginia | $7.00 |
| `attendvo-db` (Postgres 17) | Basic-256mb, 0.1 CPU / 256 MB, Virginia, sin acceso público | $6.00 |
| Almacenamiento de la base | 5 GB | $1.50 |
| `attendvo-web` (la web) | Static Site, CDN global | $0 |
| Respaldos externos | Cloudflare R2 (hasta 10 GB gratis) | $0 |
| Dominio (`attendvo.com`) | Cloudflare Registrar, precio de costo | ~$10 al año |

Plan del workspace de Render: **Hobby ($0)**. Incluye 2 dominios propios, 5 GB de tráfico al mes,
500 minutos de compilación y recuperación de la base hasta 3 días atrás.
Extras solo si se pasa: $0.15 por GB de tráfico adicional, $0.25 al mes por dominio adicional.

## Orden

1. **Cloudflare** (cuenta, dominio y R2)
   - Comprar el dominio, por ejemplo `attendvo.com`.
   - R2 → crear el bucket `attendvo-respaldos` (ubicación: Eastern North America).
   - R2 → *Manage API tokens* → crear un token con permiso **Object Read & Write**, solo para ese bucket.
     Anotar el *Access Key ID*, el *Secret Access Key* y el endpoint `https://<ID de cuenta>.r2.cloudflarestorage.com`.
2. **Render: crear el Blueprint** desde este repositorio. Usa `render.yaml` de la rama `main`.
   - Render pide las 4 variables `BACKUP_S3_*` del paso 1.
   - `JWT_SECRET`, `SETUP_TOKEN` y `BACKUP_KEY` las genera Render.
3. **Guardar la `BACKUP_KEY`** (Render → `attendvo-api` → Environment) **fuera de Render**, en un gestor de
   contraseñas o en papel guardado en un lugar seguro. Sin esa clave los respaldos no se pueden abrir.
4. **Instalación inicial:** abrir la web → `/setup` → *Instalación nueva*.
   - Código de instalación: el `SETUP_TOKEN` de Render.
   - Se crean el colegio y el administrador; la contraseña la escribe el administrador.
5. **Dominio:**
   - En Render → `attendvo-web` → Custom Domains → `beehive.attendvo.com`.
   - En Render → `attendvo-api` → `api.attendvo.com`.
   - En Cloudflare se agregan los CNAME que Render indique.
   - Después se cambian estas variables y se vuelve a desplegar:
     - `NEXT_PUBLIC_API_URL=https://api.attendvo.com/api/v1` (en `attendvo-web`)
     - `NEXT_PUBLIC_SOCKET_URL=https://api.attendvo.com` (en `attendvo-web`)
     - `FRONTEND_URL=https://beehive.attendvo.com` (en `attendvo-api`)
     - `FAMILY_PUBLIC_URL=https://beehive.attendvo.com` (en `attendvo-api`)
6. **Respaldos:** Configuración → Respaldos.
   - *Respaldar ahora* tiene que salir bien.
   - *Descargar respaldo* baja el archivo `.atbk`.
   - Simulacro: restaurarlo en una base vacía (ver `docs/RESPALDOS.md`).
7. **Estudiantes:** Estudiantes → Importar → el Excel de Colplex, marcando "crear grados que falten".
8. **Estaciones:** Lectores → crear cada estación → copiar su credencial a `config.h`.
   - En `config.h` va también la dirección nueva del servidor (`https://api.attendvo.com`).
   - Con eso se vinculan los carnets en Registro rápido RFID.
9. Cuando todo esté probado (y con la aprobación de Diego), se apagan el servicio viejo de Render, Vercel y Supabase.

## Cómo se crea la base

`preDeployCommand: npx prisma db push --skip-generate` crea las tablas según `backend/prisma/schema.prisma`.
Ese esquema se comparó con la base de producción del 11-dic-2026
(`backend/prisma/sql/estructura-produccion-2026-12-11.sql`): son las mismas 21 tablas, con las mismas columnas y enums.
La única tabla nueva es `BackupRun`, el historial de respaldos.
Si algún día un cambio de esquema fuera a borrar datos, el despliegue se detiene en vez de aplicarlo.

## Qué no depende de Supabase

- El sistema no usa Supabase Auth, Storage ni Realtime.
  - El login es propio, con la tabla `User`.
  - El tiempo real va con Socket.IO del servidor.
- No se guardan archivos en el disco del servidor.
  - Reportes y Excel se generan en el momento.
  - El logo del colegio vive dentro de la base.
  - Reiniciar o redeplegar no pierde nada.
