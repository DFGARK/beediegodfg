-- ATTENDVO: cambios de base de datos para excusas, calendario escolar y registro masivo.
-- Solo AGREGA (tablas, columnas, valores de enum). No borra ni modifica datos existentes.
-- Se puede ejecutar mas de una vez. Aplicar en Supabase > SQL Editor ANTES de publicar el codigo.
-- Recomendado: hacer respaldo (Database > Backups) antes.

-- ===== Enums =====
ALTER TYPE "UserRole" ADD VALUE IF NOT EXISTS 'COORDINATOR';
DO $$ BEGIN CREATE TYPE "ExcuseStatus" AS ENUM ('PENDING','APPROVED','REJECTED'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE "CalendarDayType" AS ENUM ('NORMAL','HOLIDAY','VACATION','SUSPENSION','VOLUNTEERING','EXCURSION','SPORTS','INSTITUTIONAL','VIRTUAL','SPECIAL_SCHEDULE','MAKEUP','CUSTOM'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE "CalendarScope" AS ENUM ('SCHOOL','GRADES','SECTIONS','STUDENTS'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE "AttendanceSource" AS ENUM ('RFID','MANUAL','BULK','IMPORT','CORRECTION'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE "BulkStatus" AS ENUM ('DRAFT','CONFIRMED','REVERTED'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE "BulkMethod" AS ENUM ('EXCEPTION','SELECTION'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- ===== Columnas nuevas en tablas existentes =====
ALTER TABLE "Attendance" ADD COLUMN IF NOT EXISTS "source" "AttendanceSource";
ALTER TABLE "Excuse" ADD COLUMN IF NOT EXISTS "status" "ExcuseStatus" NOT NULL DEFAULT 'APPROVED';
ALTER TABLE "Excuse" ADD COLUMN IF NOT EXISTS "dateFrom" DATE;
ALTER TABLE "Excuse" ADD COLUMN IF NOT EXISTS "dateTo" DATE;
ALTER TABLE "Excuse" ADD COLUMN IF NOT EXISTS "createdBy" TEXT;
ALTER TABLE "Excuse" ADD COLUMN IF NOT EXISTS "createdById" TEXT;
ALTER TABLE "Excuse" ADD COLUMN IF NOT EXISTS "reviewedAt" TIMESTAMP(3);
ALTER TABLE "Excuse" ADD COLUMN IF NOT EXISTS "reviewNote" TEXT;
ALTER TABLE "Excuse" ADD COLUMN IF NOT EXISTS "deletedAt" TIMESTAMP(3);
ALTER TABLE "Excuse" ADD COLUMN IF NOT EXISTS "deletedBy" TEXT;
CREATE INDEX IF NOT EXISTS "Excuse_studentId_idx" ON "Excuse"("studentId");
CREATE INDEX IF NOT EXISTS "Excuse_status_idx" ON "Excuse"("status");
CREATE INDEX IF NOT EXISTS "Excuse_dateFrom_idx" ON "Excuse"("dateFrom");

-- ===== Tablas nuevas =====
CREATE TABLE IF NOT EXISTS "ExcuseAudit" (
  "id" TEXT NOT NULL, "excuseId" TEXT NOT NULL, "action" TEXT NOT NULL, "userId" TEXT, "userName" TEXT,
  "details" JSONB, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ExcuseAudit_pkey" PRIMARY KEY ("id"));
CREATE INDEX IF NOT EXISTS "ExcuseAudit_excuseId_idx" ON "ExcuseAudit"("excuseId");

CREATE TABLE IF NOT EXISTS "CalendarException" (
  "id" TEXT NOT NULL, "schoolId" TEXT NOT NULL, "name" TEXT NOT NULL, "type" "CalendarDayType" NOT NULL, "customType" TEXT,
  "dateFrom" DATE NOT NULL, "dateTo" DATE NOT NULL, "reason" TEXT, "notes" TEXT, "startTime" TEXT, "endTime" TEXT, "lateTime" TEXT,
  "mandatory" BOOLEAN NOT NULL DEFAULT true, "countsAttendance" BOOLEAN NOT NULL DEFAULT false, "separateAttendance" BOOLEAN NOT NULL DEFAULT false,
  "method" "AttendanceSource", "scope" "CalendarScope" NOT NULL DEFAULT 'SCHOOL', "location" TEXT, "responsible" TEXT,
  "createdBy" TEXT, "createdById" TEXT, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP(3) NOT NULL, "deletedAt" TIMESTAMP(3),
  CONSTRAINT "CalendarException_pkey" PRIMARY KEY ("id"));
CREATE INDEX IF NOT EXISTS "CalendarException_schoolId_dateFrom_dateTo_idx" ON "CalendarException"("schoolId","dateFrom","dateTo");

CREATE TABLE IF NOT EXISTS "CalendarExceptionScope" (
  "id" TEXT NOT NULL, "exceptionId" TEXT NOT NULL, "gradeName" TEXT, "gradeId" TEXT, "studentId" TEXT,
  CONSTRAINT "CalendarExceptionScope_pkey" PRIMARY KEY ("id"));
CREATE INDEX IF NOT EXISTS "CalendarExceptionScope_exceptionId_idx" ON "CalendarExceptionScope"("exceptionId");

CREATE TABLE IF NOT EXISTS "AuditLog" (
  "id" TEXT NOT NULL, "schoolId" TEXT NOT NULL, "entity" TEXT NOT NULL, "entityId" TEXT NOT NULL, "action" TEXT NOT NULL,
  "userId" TEXT, "userName" TEXT, "details" JSONB, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "AuditLog_pkey" PRIMARY KEY ("id"));
CREATE INDEX IF NOT EXISTS "AuditLog_schoolId_entity_entityId_idx" ON "AuditLog"("schoolId","entity","entityId");
CREATE INDEX IF NOT EXISTS "AuditLog_createdAt_idx" ON "AuditLog"("createdAt");

CREATE TABLE IF NOT EXISTS "BulkAttendanceBatch" (
  "id" TEXT NOT NULL, "schoolId" TEXT NOT NULL, "name" TEXT NOT NULL, "date" DATE NOT NULL,
  "method" "BulkMethod" NOT NULL DEFAULT 'EXCEPTION', "scope" "CalendarScope" NOT NULL DEFAULT 'SCHOOL', "scopeData" JSONB,
  "defaultStatus" "AttendanceStatus", "overrides" JSONB, "exceptionId" TEXT, "reason" TEXT,
  "status" "BulkStatus" NOT NULL DEFAULT 'DRAFT', "idempotencyKey" TEXT, "conflictPolicy" TEXT,
  "createdBy" TEXT, "createdById" TEXT, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP(3) NOT NULL,
  "confirmedAt" TIMESTAMP(3), "confirmedBy" TEXT, "revertedAt" TIMESTAMP(3), "revertedBy" TEXT, "revertReason" TEXT,
  CONSTRAINT "BulkAttendanceBatch_pkey" PRIMARY KEY ("id"));
CREATE UNIQUE INDEX IF NOT EXISTS "BulkAttendanceBatch_schoolId_idempotencyKey_key" ON "BulkAttendanceBatch"("schoolId","idempotencyKey");
CREATE INDEX IF NOT EXISTS "BulkAttendanceBatch_schoolId_date_idx" ON "BulkAttendanceBatch"("schoolId","date");

CREATE TABLE IF NOT EXISTS "BulkAttendanceRecord" (
  "id" TEXT NOT NULL, "batchId" TEXT NOT NULL, "studentId" TEXT NOT NULL, "newStatus" "AttendanceStatus" NOT NULL,
  "hadPrevious" BOOLEAN NOT NULL DEFAULT false, "previousStatus" "AttendanceStatus", "previousCheckIn" TIMESTAMP(3),
  "previousSource" "AttendanceSource", "previousManual" BOOLEAN, "outcome" TEXT NOT NULL DEFAULT 'APPLIED',
  CONSTRAINT "BulkAttendanceRecord_pkey" PRIMARY KEY ("id"));
CREATE UNIQUE INDEX IF NOT EXISTS "BulkAttendanceRecord_batchId_studentId_key" ON "BulkAttendanceRecord"("batchId","studentId");

CREATE TABLE IF NOT EXISTS "ActivityAttendance" (
  "id" TEXT NOT NULL, "exceptionId" TEXT NOT NULL, "studentId" TEXT NOT NULL, "date" DATE NOT NULL, "status" "AttendanceStatus" NOT NULL,
  "source" "AttendanceSource" NOT NULL DEFAULT 'BULK', "batchId" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "ActivityAttendance_pkey" PRIMARY KEY ("id"));
CREATE UNIQUE INDEX IF NOT EXISTS "ActivityAttendance_exceptionId_studentId_date_key" ON "ActivityAttendance"("exceptionId","studentId","date");

-- ===== Llaves foraneas (solo si no existen) =====
DO $$ BEGIN ALTER TABLE "ExcuseAudit" ADD CONSTRAINT "ExcuseAudit_excuseId_fkey" FOREIGN KEY ("excuseId") REFERENCES "Excuse"("id") ON DELETE RESTRICT ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "CalendarException" ADD CONSTRAINT "CalendarException_schoolId_fkey" FOREIGN KEY ("schoolId") REFERENCES "School"("id") ON DELETE RESTRICT ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "CalendarExceptionScope" ADD CONSTRAINT "CalendarExceptionScope_exceptionId_fkey" FOREIGN KEY ("exceptionId") REFERENCES "CalendarException"("id") ON DELETE CASCADE ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "BulkAttendanceBatch" ADD CONSTRAINT "BulkAttendanceBatch_exceptionId_fkey" FOREIGN KEY ("exceptionId") REFERENCES "CalendarException"("id") ON DELETE SET NULL ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "BulkAttendanceRecord" ADD CONSTRAINT "BulkAttendanceRecord_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "BulkAttendanceBatch"("id") ON DELETE CASCADE ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "ActivityAttendance" ADD CONSTRAINT "ActivityAttendance_exceptionId_fkey" FOREIGN KEY ("exceptionId") REFERENCES "CalendarException"("id") ON DELETE RESTRICT ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
