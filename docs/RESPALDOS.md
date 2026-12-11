# Respaldos de ATTENDVO

## Qué se respalda

Toda la base, tabla por tabla: colegio, usuarios, grados, estudiantes y tarjetas, asistencias, excusas, calendario,
estaciones, Family e historial. Queda fuera solo `BackupRun` (el propio historial de respaldos).

Formato del archivo `.atbk`:
- Datos de Postgres en JSON, comprimidos con gzip.
- Cifrados con **AES-256-GCM** usando la `BACKUP_KEY`.
- Sin la clave el archivo no se puede leer. Si alguien lo altera, no se abre.

## Cuándo y dónde

| Tipo | Cuándo | Dónde | Se conservan |
|---|---|---|---|
| Automático | Todos los días a las 2:00 a.m. (hora de Guatemala) | Cloudflare R2 `attendvo/beehive/diarios/AAAA-MM-DD.atbk` | 30 |
| Mensual | El primer respaldo automático de cada mes | `.../mensuales/AAAA-MM.atbk` | 12 |
| Respaldar ahora | Botón en Configuración → Respaldos | `.../manuales/...` | 20 |
| Descargar respaldo | Botón en Configuración → Respaldos | La computadora de quien lo descarga | — |

Detalles del automático:
- Si el servidor se reinicia después de las 2:00, el respaldo se hace al volver.
- Si falla, reintenta hasta 3 veces en el día.
- Configuración → Respaldos muestra el último respaldo, cuántos estudiantes trae y el historial.

Además, Render guarda la recuperación de la base hasta 3 días atrás (*point-in-time recovery*).

## La clave (`BACKUP_KEY`)

- La genera Render al crear el Blueprint.
- **Hay que copiarla y guardarla fuera de Render**, en un gestor de contraseñas o en papel en un lugar seguro.
- En Configuración → Respaldos aparece su huella ("Clave en uso", 8 caracteres) para saber cuál se usa, sin mostrarla.
- Si se cambia la clave, los respaldos anteriores siguen necesitando la clave vieja. Guardar las dos.

## Restaurar

Siempre sobre una **instalación vacía**. Va en una sola transacción: si algo falla, no queda nada a medias.

**Desde la web (lo más simple):**
1. Base nueva y vacía en Render.
2. Abrir `/setup` → *Restaurar respaldo*.
3. Código de instalación (`SETUP_TOKEN`) y el archivo `.atbk`.
4. Si el respaldo usa otra clave, escribirla.

**Desde la línea de comandos** (Render → `attendvo-api` → Shell, o una computadora con acceso a la base):

```bash
npm run respaldo -- revisar ATTENDVO_respaldo_2027-01-15.atbk    # comprueba que abre y muestra cuántas filas trae
npm run respaldo -- restaurar ATTENDVO_respaldo_2027-01-15.atbk  # restaura en la base de DATABASE_URL (vacía)
npm run respaldo -- crear respaldo.atbk                          # respaldo manual de la base actual
npm run respaldo -- nueva-clave                                  # genera una clave nueva
```

La clave se toma de `BACKUP_KEY`, o se pasa con `--clave=...`.

## Simulacro (hacerlo antes de usar ATTENDVO oficialmente, y una vez por semestre)

1. Configuración → Respaldos → *Descargar respaldo*.
2. Crear una base Postgres vacía de prueba.
   - Debe tener la estructura de ATTENDVO, con `prisma db push` o `backend/prisma/sql/estructura-produccion-2026-12-11.sql`.
3. Restaurar el archivo ahí y comparar el número de estudiantes y asistencias.
4. Borrar la base de prueba.

## Pruebas automáticas

`TEST_PG_ADMIN_URL=postgresql://... npm test` corre las pruebas con Postgres real. Verifican:
- La restauración deja la base idéntica, fila por fila: 2,500 estudiantes, 5,000 asistencias, textos con tildes,
  saltos de línea, JSON y enums.
- Rechaza una clave equivocada, un archivo alterado y una base con datos.
- Si la restauración falla a mitad, la base queda vacía.
- La retención y el horario del respaldo automático funcionan.
- Los endpoints solo responden a ADMIN.
- La instalación inicial funciona.
