CREATE TABLE IF NOT EXISTS "used_addresses" (
  "address" TEXT NOT NULL,
  "timesUsed" INTEGER NOT NULL DEFAULT 1,
  "lastUsedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "used_addresses_pkey" PRIMARY KEY ("address")
);
