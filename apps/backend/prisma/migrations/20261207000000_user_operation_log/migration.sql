-- CreateTable
CREATE TABLE "user_operation_log" (
    "id" TEXT NOT NULL,
    "userId" TEXT,
    "action" TEXT NOT NULL,
    "targetType" TEXT,
    "targetId" TEXT,
    "summary" TEXT,
    "meta" JSONB,
    "ipAddress" TEXT,
    "userAgent" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "user_operation_log_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "user_operation_log_userId_createdAt_idx" ON "user_operation_log"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "user_operation_log_action_createdAt_idx" ON "user_operation_log"("action", "createdAt");

-- CreateIndex
CREATE INDEX "user_operation_log_createdAt_idx" ON "user_operation_log"("createdAt");

-- AddForeignKey
ALTER TABLE "user_operation_log" ADD CONSTRAINT "user_operation_log_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;
