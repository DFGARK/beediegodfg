-- ATTENDVO Family (portal de padres). Solo AGREGA columnas, un valor de enum y tablas.
-- No borra ni modifica datos. Se puede ejecutar mas de una vez.
-- Aplicar en Supabase > SQL Editor DESPUES de 2026-12-hardware-estaciones.sql y ANTES de publicar.
-- El modulo queda APAGADO: School.familyEnabled=false y el servidor exige FAMILY_ENABLED=true.

-- Interruptor por colegio
ALTER TABLE "School" ADD COLUMN IF NOT EXISTS "familyEnabled" BOOLEAN NOT NULL DEFAULT false;

-- Excusas: estado "requiere informacion" y origen de la solicitud
ALTER TYPE "ExcuseStatus" ADD VALUE IF NOT EXISTS 'NEEDS_INFO';
ALTER TABLE "Excuse" ADD COLUMN IF NOT EXISTS "source" TEXT NOT NULL DEFAULT 'STAFF';
ALTER TABLE "Excuse" ADD COLUMN IF NOT EXISTS "requestedByGuardianId" TEXT;

-- Encargados
CREATE TABLE IF NOT EXISTS "Guardian" (
  "id" TEXT PRIMARY KEY,
  "schoolId" TEXT NOT NULL REFERENCES "School"("id"),
  "email" TEXT NOT NULL,
  "passwordHash" TEXT,
  "firstName" TEXT NOT NULL,
  "lastName" TEXT,
  "phone" TEXT,
  "isActive" BOOLEAN NOT NULL DEFAULT true,
  "isDemo" BOOLEAN NOT NULL DEFAULT false,
  "tokenVersion" INTEGER NOT NULL DEFAULT 0,
  "inviteTokenHash" TEXT,
  "inviteExpiresAt" TIMESTAMP(3),
  "resetTokenHash" TEXT,
  "resetExpiresAt" TIMESTAMP(3),
  "activatedAt" TIMESTAMP(3),
  "lastLoginAt" TIMESTAMP(3),
  "notifyPush" BOOLEAN NOT NULL DEFAULT true,
  "notifyEmail" BOOLEAN NOT NULL DEFAULT true,
  "notifyWhatsapp" BOOLEAN NOT NULL DEFAULT false,
  "whatsappConsentAt" TIMESTAMP(3),
  "emailVerifiedAt" TIMESTAMP(3),
  "phoneVerifiedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX IF NOT EXISTS "Guardian_email_key" ON "Guardian" ("email");
CREATE UNIQUE INDEX IF NOT EXISTS "Guardian_inviteTokenHash_key" ON "Guardian" ("inviteTokenHash");
CREATE UNIQUE INDEX IF NOT EXISTS "Guardian_resetTokenHash_key" ON "Guardian" ("resetTokenHash");
CREATE INDEX IF NOT EXISTS "Guardian_schoolId_idx" ON "Guardian" ("schoolId");

CREATE TABLE IF NOT EXISTS "GuardianStudent" (
  "id" TEXT PRIMARY KEY,
  "schoolId" TEXT NOT NULL REFERENCES "School"("id"),
  "guardianId" TEXT NOT NULL REFERENCES "Guardian"("id"),
  "studentId" TEXT NOT NULL REFERENCES "Student"("id"),
  "relationship" TEXT,
  "isActive" BOOLEAN NOT NULL DEFAULT true,
  "createdBy" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX IF NOT EXISTS "GuardianStudent_guardianId_studentId_key" ON "GuardianStudent" ("guardianId", "studentId");
CREATE INDEX IF NOT EXISTS "GuardianStudent_studentId_idx" ON "GuardianStudent" ("studentId");

CREATE TABLE IF NOT EXISTS "PushSubscription" (
  "id" TEXT PRIMARY KEY,
  "guardianId" TEXT NOT NULL REFERENCES "Guardian"("id"),
  "endpoint" TEXT NOT NULL,
  "p256dh" TEXT NOT NULL,
  "auth" TEXT NOT NULL,
  "userAgent" TEXT,
  "failedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX IF NOT EXISTS "PushSubscription_endpoint_key" ON "PushSubscription" ("endpoint");
CREATE INDEX IF NOT EXISTS "PushSubscription_guardianId_idx" ON "PushSubscription" ("guardianId");

CREATE TABLE IF NOT EXISTS "FamilyNotification" (
  "id" TEXT PRIMARY KEY,
  "schoolId" TEXT NOT NULL REFERENCES "School"("id"),
  "guardianId" TEXT NOT NULL REFERENCES "Guardian"("id"),
  "studentId" TEXT,
  "event" TEXT NOT NULL,
  "channel" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'PENDING',
  "dedupeKey" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "body" TEXT NOT NULL,
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "lastError" TEXT,
  "costUsd" DOUBLE PRECISION,
  "sentAt" TIMESTAMP(3),
  "readAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX IF NOT EXISTS "FamilyNotification_dedupeKey_key" ON "FamilyNotification" ("dedupeKey");
CREATE INDEX IF NOT EXISTS "FamilyNotification_guardianId_createdAt_idx" ON "FamilyNotification" ("guardianId", "createdAt");
CREATE INDEX IF NOT EXISTS "FamilyNotification_schoolId_createdAt_idx" ON "FamilyNotification" ("schoolId", "createdAt");
CREATE INDEX IF NOT EXISTS "FamilyNotification_status_idx" ON "FamilyNotification" ("status");

-- RLS: el backend usa la conexion del servidor; nadie con la llave publica (anon) puede leer estas tablas.
ALTER TABLE "Guardian" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "GuardianStudent" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "PushSubscription" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "FamilyNotification" ENABLE ROW LEVEL SECURITY;
