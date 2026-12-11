-- ATTENDVO 1.0: historial de respaldos. En la instalacion nueva lo crea `prisma db push`;
-- este archivo es solo para aplicarlo a mano en una base existente si hiciera falta.
CREATE TABLE IF NOT EXISTS "BackupRun" (
  "id" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'RUNNING',
  "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "finishedAt" TIMESTAMP(3),
  "sizeBytes" INTEGER,
  "objectKey" TEXT,
  "details" JSONB,
  "error" TEXT,
  "createdBy" TEXT,
  CONSTRAINT "BackupRun_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "BackupRun_startedAt_idx" ON "BackupRun"("startedAt");
