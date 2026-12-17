-- CreateEnum
CREATE TYPE "ContentIssueStatus" AS ENUM ('pending', 'verified', 'rejected', 'fixed', 'fix_failed');

-- CreateTable
CREATE TABLE "content_issue" (
    "id" TEXT NOT NULL,
    "userId" TEXT,
    "surface" TEXT NOT NULL,
    "issueType" TEXT NOT NULL,
    "status" "ContentIssueStatus" NOT NULL DEFAULT 'pending',
    "summary" TEXT,
    "userNote" TEXT,
    "sceneId" TEXT,
    "topicId" TEXT,
    "packId" TEXT,
    "contentKind" TEXT,
    "contentId" TEXT,
    "itemPath" TEXT,
    "context" JSONB,
    "beforeSnapshot" JSONB,
    "afterSnapshot" JSONB,
    "verifyResult" JSONB,
    "errorMessage" TEXT,
    "fixedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "content_issue_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "content_issue_status_createdAt_idx" ON "content_issue"("status", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "content_issue_surface_issueType_idx" ON "content_issue"("surface", "issueType");

-- CreateIndex
CREATE INDEX "content_issue_topicId_idx" ON "content_issue"("topicId");

-- CreateIndex
CREATE INDEX "content_issue_contentKind_contentId_idx" ON "content_issue"("contentKind", "contentId");

-- CreateIndex
CREATE INDEX "content_issue_userId_createdAt_idx" ON "content_issue"("userId", "createdAt" DESC);

-- AddForeignKey
ALTER TABLE "content_issue" ADD CONSTRAINT "content_issue_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;
