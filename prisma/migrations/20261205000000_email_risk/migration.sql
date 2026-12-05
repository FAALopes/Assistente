ALTER TABLE "emails" ADD COLUMN IF NOT EXISTS "riskLevel" TEXT;
ALTER TABLE "emails" ADD COLUMN IF NOT EXISTS "riskReasons" JSONB;
ALTER TABLE "emails" ADD COLUMN IF NOT EXISTS "riskCheckedAt" TIMESTAMP(3);
CREATE INDEX IF NOT EXISTS "emails_riskLevel_idx" ON "emails"("riskLevel");
