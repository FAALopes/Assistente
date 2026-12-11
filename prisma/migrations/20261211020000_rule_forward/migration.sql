ALTER TABLE "rules" ADD COLUMN IF NOT EXISTS "forwardTo" TEXT;
ALTER TABLE "rule_applications" ADD COLUMN IF NOT EXISTS "forwardedTo" TEXT;
