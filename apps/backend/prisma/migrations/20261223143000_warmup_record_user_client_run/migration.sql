-- Guided clientRunId values such as guided:<topicId>:<date> collide across users.
-- Scope uniqueness to (userId, clientRunId) so warmup records cannot be stolen.
DROP INDEX IF EXISTS "practice_warmup_record_clientRunId_key";
ALTER TABLE "practice_warmup_record" DROP CONSTRAINT IF EXISTS "practice_warmup_record_clientRunId_key";

CREATE UNIQUE INDEX "practice_warmup_record_userId_clientRunId_key"
  ON "practice_warmup_record"("userId", "clientRunId");
