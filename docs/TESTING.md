# ATTENDVO — Pruebas

## Backend (`node:test` con doble de Prisma)
`cd backend && npm test` — 157 pruebas, ejecutadas en UTC, America/Guatemala y Asia/Tokyo (todas pasan).
Cubren: reglas de calendario, conflictos y retroactivos, reportes por estudiante, excusas, horario especial en el escaneo, registro masivo (borrador sin escritura, confirmar idempotente, conflictos KEEP/OVERWRITE, revertir, sin sockets, 500 estudiantes/3 ausentes = 497/3/99.4%, 800 en un `createMany`) y Excel.

## Validar el esquema sin motores de Prisma
```
cd backend
export DATABASE_URL=postgresql://x:y@localhost:5432/z DIRECT_URL=postgresql://x:y@localhost:5432/z \
  PRISMA_QUERY_ENGINE_LIBRARY=/bin/true PRISMA_SCHEMA_ENGINE_BINARY=/bin/true PRISMA_ENGINES_CHECKSUM_IGNORE_MISSING=1
npx prisma validate
```

## Frontend
`cd frontend && npx tsc --noEmit && npx next build`. Recorrido en navegador (Chrome, escritorio y móvil 390 px) hecho con un arnés externo al repositorio: backend real con Prisma simulado.

## Límites conocidos
- Nada se probó contra PostgreSQL real ni con el firmware real.
- El arnés visual no forma parte del repositorio.
