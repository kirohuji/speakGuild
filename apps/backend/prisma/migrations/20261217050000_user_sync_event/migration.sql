-- CreateTable
CREATE TABLE "user_sync_event" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "direction" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'ok',
    "itemCount" INTEGER NOT NULL DEFAULT 0,
    "syncedCount" INTEGER,
    "failedCount" INTEGER,
    "skippedCount" INTEGER,
    "changedCount" INTEGER,
    "deletedCount" INTEGER,
    "bytesIn" INTEGER,
    "bytesOut" INTEGER,
    "durationMs" INTEGER,
    "complete" BOOLEAN,
    "types" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "ipAddress" TEXT,
    "userAgent" TEXT,
    "platform" TEXT,
    "deviceId" TEXT,
    "deviceModel" TEXT,
    "deviceName" TEXT,
    "manufacturer" TEXT,
    "operatingSystem" TEXT,
    "osVersion" TEXT,
    "nativeBuild" TEXT,
    "nativeVersion" TEXT,
    "bundleVersion" TEXT,
    "meta" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "user_sync_event_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "user_sync_event_userId_createdAt_idx" ON "user_sync_event"("userId", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "user_sync_event_direction_createdAt_idx" ON "user_sync_event"("direction", "createdAt" DESC);

-- AddForeignKey
ALTER TABLE "user_sync_event" ADD CONSTRAINT "user_sync_event_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;
