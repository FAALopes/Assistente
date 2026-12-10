ALTER TABLE "rules" ADD COLUMN IF NOT EXISTS "category" TEXT;
ALTER TABLE "rule_applications" ADD COLUMN IF NOT EXISTS "auto" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "rule_applications" ADD COLUMN IF NOT EXISTS "markedRead" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "emails" ADD COLUMN IF NOT EXISTS "autoRuledAt" TIMESTAMP(3);
ALTER TABLE "app_config" ADD COLUMN IF NOT EXISTS "autoRulesOn" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "app_config" ADD COLUMN IF NOT EXISTS "autoRulesSince" TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP;
CREATE INDEX IF NOT EXISTS "rule_applications_emailId_idx" ON "rule_applications"("emailId");
CREATE INDEX IF NOT EXISTS "rule_applications_auto_idx" ON "rule_applications"("auto");
