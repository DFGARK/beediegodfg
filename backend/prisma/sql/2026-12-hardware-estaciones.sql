-- ATTENDVO: soporte de estaciones fisicas (ESP32 + PN532).
-- Solo AGREGA columnas y tablas. No borra ni modifica datos. Se puede ejecutar mas de una vez.
-- Aplicar en Supabase > SQL Editor ANTES de publicar el codigo. Recomendado: respaldo previo.

-- Estaciones: credencial individual (solo se guarda el hash) y estado real reportado por el heartbeat.
ALTER TABLE "Reader" ADD COLUMN IF NOT EXISTS "apiKeyHash" TEXT;
ALTER TABLE "Reader" ADD COLUMN IF NOT EXISTS "apiKeyRotatedAt" TIMESTAMP(3);
ALTER TABLE "Reader" ADD COLUMN IF NOT EXISTS "firmwareVersion" TEXT;
ALTER TABLE "Reader" ADD COLUMN IF NOT EXISTS "wifiRssi" INTEGER;
ALTER TABLE "Reader" ADD COLUMN IF NOT EXISTS "pendingEvents" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "Reader" ADD COLUMN IF NOT EXISTS "lastSyncAt" TIMESTAMP(3);
ALTER TABLE "Reader" ADD COLUMN IF NOT EXISTS "lastCardAt" TIMESTAMP(3);
ALTER TABLE "Reader" ADD COLUMN IF NOT EXISTS "lastCardUid" TEXT;
ALTER TABLE "Reader" ADD COLUMN IF NOT EXISTS "lastAttendanceAt" TIMESTAMP(3);
ALTER TABLE "Reader" ADD COLUMN IF NOT EXISTS "lastLatencyMs" INTEGER;
ALTER TABLE "Reader" ADD COLUMN IF NOT EXISTS "lastError" TEXT;
ALTER TABLE "Reader" ADD COLUMN IF NOT EXISTS "lastErrorAt" TIMESTAMP(3);
ALTER TABLE "Reader" ADD COLUMN IF NOT EXISTS "mode" TEXT NOT NULL DEFAULT 'NORMAL';

-- Estudiantes: tarjeta bloqueada y momento de asignacion (evita asociar eventos offline viejos al nuevo dueno).
ALTER TABLE "Student" ADD COLUMN IF NOT EXISTS "rfidBlocked" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Student" ADD COLUMN IF NOT EXISTS "rfidAssignedAt" TIMESTAMP(3);
-- Identificador del estudiante en Colplex (integracion futura). Opcional.
ALTER TABLE "Student" ADD COLUMN IF NOT EXISTS "colplexId" TEXT;
CREATE INDEX IF NOT EXISTS "Student_colplexId_idx" ON "Student" ("colplexId");

-- Cada evento enviado por una estacion (idempotencia: el mismo eventId no crea otro registro).
CREATE TABLE IF NOT EXISTS "ScanEvent" (
  "id" TEXT NOT NULL,
  "eventId" TEXT NOT NULL,
  "readerId" TEXT NOT NULL,
  "rfidUid" TEXT,
  "result" TEXT NOT NULL,
  "httpStatus" INTEGER NOT NULL,
  "response" JSONB,
  "studentId" TEXT,
  "attendanceId" TEXT,
  "eventTime" TIMESTAMP(3),
  "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "syncedAt" TIMESTAMP(3),
  "timeQuality" TEXT,
  "offline" BOOLEAN NOT NULL DEFAULT false,
  CONSTRAINT "ScanEvent_pkey" PRIMARY KEY ("id"));
CREATE UNIQUE INDEX IF NOT EXISTS "ScanEvent_readerId_eventId_key" ON "ScanEvent"("readerId","eventId");
CREATE INDEX IF NOT EXISTS "ScanEvent_receivedAt_idx" ON "ScanEvent"("receivedAt");
CREATE INDEX IF NOT EXISTS "ScanEvent_result_idx" ON "ScanEvent"("result");

-- Sesiones de vinculacion rapida de tarjetas.
CREATE TABLE IF NOT EXISTS "CardLinkSession" (
  "id" TEXT NOT NULL,
  "schoolId" TEXT NOT NULL,
  "readerId" TEXT NOT NULL,
  "studentId" TEXT,
  "userId" TEXT,
  "userName" TEXT,
  "mode" TEXT NOT NULL DEFAULT 'SINGLE',
  "status" TEXT NOT NULL DEFAULT 'ACTIVE',
  "detectedUid" TEXT,
  "detectedAt" TIMESTAMP(3),
  "lastLinkedName" TEXT,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "endedAt" TIMESTAMP(3),
  CONSTRAINT "CardLinkSession_pkey" PRIMARY KEY ("id"));
CREATE INDEX IF NOT EXISTS "CardLinkSession_readerId_status_idx" ON "CardLinkSession"("readerId","status");

-- Las tablas nuevas nacen con RLS activado (el backend usa el rol postgres, que la omite).
ALTER TABLE "ScanEvent" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "CardLinkSession" ENABLE ROW LEVEL SECURITY;
