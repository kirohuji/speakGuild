ALTER TYPE "FileAssetGroup" ADD VALUE 'app_release';

CREATE TABLE "app_release" (
    "id" TEXT NOT NULL,
    "platform" TEXT NOT NULL,
    "version" TEXT NOT NULL,
    "versionCode" INTEGER,
    "assetId" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "releaseNotes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "app_release_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "app_release_platform_version_key" ON "app_release"("platform", "version");
CREATE UNIQUE INDEX "app_release_one_enabled_per_platform" ON "app_release"("platform") WHERE "enabled" = true;
CREATE UNIQUE INDEX "app_release_android_version_code_key" ON "app_release"("versionCode") WHERE "platform" = 'android';
CREATE INDEX "app_release_platform_enabled_idx" ON "app_release"("platform", "enabled");
CREATE INDEX "app_release_assetId_idx" ON "app_release"("assetId");

ALTER TABLE "app_release"
ADD CONSTRAINT "app_release_assetId_fkey"
FOREIGN KEY ("assetId") REFERENCES "file_asset"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
