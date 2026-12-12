CREATE TABLE IF NOT EXISTS "topics" (
  "id" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "color" TEXT,
  "archived" BOOLEAN NOT NULL DEFAULT false,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "topics_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "email_topics" (
  "emailId" TEXT NOT NULL,
  "topicId" TEXT NOT NULL,
  "auto" BOOLEAN NOT NULL DEFAULT false,
  "removedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "email_topics_pkey" PRIMARY KEY ("emailId", "topicId"),
  CONSTRAINT "email_topics_emailId_fkey" FOREIGN KEY ("emailId") REFERENCES "emails"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "email_topics_topicId_fkey" FOREIGN KEY ("topicId") REFERENCES "topics"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "email_topics_topicId_idx" ON "email_topics"("topicId");
