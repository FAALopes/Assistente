-- Conversa completa de cada pedido (para o seguinte não repetir trabalho) e emails que o Claude preparou
ALTER TABLE "claude_requests" ADD COLUMN IF NOT EXISTS "transcript" JSONB;
ALTER TABLE "claude_requests" ADD COLUMN IF NOT EXISTS "outbox" JSONB NOT NULL DEFAULT '[]';
