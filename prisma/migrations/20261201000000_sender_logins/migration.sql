-- Site de login associado a um remetente (endereço completo ou @domínio)
CREATE TABLE IF NOT EXISTS "sender_logins" (
  "id" TEXT NOT NULL,
  "pattern" TEXT NOT NULL,
  "url" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "sender_logins_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "sender_logins_pattern_key" ON "sender_logins"("pattern");
