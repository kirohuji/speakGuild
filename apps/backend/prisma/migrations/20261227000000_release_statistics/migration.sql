ALTER TABLE "app_release"
ADD COLUMN "downloadRequests" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN "completedDownloads" INTEGER NOT NULL DEFAULT 0;

ALTER TABLE "mobile_bundle" ADD COLUMN "offerCount" INTEGER NOT NULL DEFAULT 0;

ALTER TABLE "mobile_ota_tester" ADD COLUMN "lastReportedBundleId" TEXT;

CREATE INDEX "mobile_ota_tester_lastReportedBundleId_lastCheckAt_idx"
ON "mobile_ota_tester"("lastReportedBundleId", "lastCheckAt");
