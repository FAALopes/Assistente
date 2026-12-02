-- Pedidos "Enviar para Claude" feitos sobre um email, e os ficheiros que produziram
CREATE TABLE IF NOT EXISTS "claude_requests" (
  "id" TEXT NOT NULL,
  "emailId" TEXT NOT NULL,
  "emailSubject" TEXT,
  "prompt" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'running',
  "answer" TEXT,
  "error" TEXT,
  "steps" JSONB NOT NULL DEFAULT '[]',
  "model" TEXT,
  "inputTokens" INTEGER,
  "outputTokens" INTEGER,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "finishedAt" TIMESTAMP(3),
  CONSTRAINT "claude_requests_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "claude_requests_emailId_createdAt_idx" ON "claude_requests"("emailId", "createdAt");

CREATE TABLE IF NOT EXISTS "claude_files" (
  "id" TEXT NOT NULL,
  "requestId" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "contentType" TEXT NOT NULL,
  "data" BYTEA NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "claude_files_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "claude_files_requestId_fkey" FOREIGN KEY ("requestId") REFERENCES "claude_requests"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "claude_files_requestId_idx" ON "claude_files"("requestId");
