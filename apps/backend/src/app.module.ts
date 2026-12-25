import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ConfigModule } from '@nestjs/config';
import { ScheduleModule } from '@nestjs/schedule';
import { ThrottlerModule, ThrottlerGuard } from '@nestjs/throttler';
import { PrismaModule } from './common/prisma/prisma.module';
import { OperationLogModule } from './modules/operation-log/operation-log.module';
import { PracticeModule } from './modules/practice/practice.module';
import { ProfileModule } from './modules/profile/profile.module';
import { MembershipModule } from './modules/membership/membership.module';
import { TtsModule } from './modules/tts/tts.module';
import { PracticeAiModule } from './modules/practice-ai/practice-ai.module';
import { FileAssetsModule } from './modules/file-assets/file-assets.module';
import { AuthModule } from './modules/auth/auth.module';
import { AdminModule } from './modules/admin/admin.module';
import { PayModule } from './modules/pay/pay.module';
import { NotificationModule } from './modules/notification/notification.module';
import { FeedbackModule } from './modules/feedback/feedback.module';
import { ContentIssueModule } from './modules/content-issue/content-issue.module';
import { LeaderboardModule } from './modules/leaderboard/leaderboard.module';
import { ReferralModule } from './modules/referral/referral.module';
import { AchievementModule } from './modules/achievement/achievement.module';
// --- English Output Training ---
import { SceneModule } from './modules/scene/scene.module';
import { ChunkModule } from './modules/chunk/chunk.module';
import { ExpressionModule } from './modules/expression/expression.module';
import { LearningModule } from './modules/learning/learning.module';
import { PointsModule } from './modules/points/points.module';
import { AiQuotaModule } from './common/ai-quota/ai-quota.module';
import { MobileUpdatesModule } from './modules/mobile-updates/mobile-updates.module';
import { DictionaryModule } from './modules/dictionary/dictionary.module';
import { SyncModule } from './modules/sync/sync.module';
import { OpsModule } from './common/ops/ops.module';
import { LlmModule } from './common/llm/llm.module';
import { AiModelModule } from './modules/ai-model/ai-model.module';
import { HealthModule } from './modules/health/health.module';
import { ScriptCommunityModule } from './modules/script-community/script-community.module';
import { AdminTasksModule } from './modules/admin-tasks/admin-tasks.module';
import { ContentExperienceModule } from './modules/content-experiences/content-experience.module';
import { NqtrModule } from './modules/nqtr/nqtr.module';
import { ClientLogModule } from './modules/client-log/client-log.module';
import { PronunciationEvalModule } from './modules/pronunciation-eval/pronunciation-eval.module';
import { AppReleasesModule } from './modules/app-releases/app-releases.module';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    ScheduleModule.forRoot(),
    ThrottlerModule.forRoot([{
      ttl: 60000,
      limit: 100,
    }]),
    OpsModule,
    LlmModule,
    AiModelModule,
    PrismaModule,
    OperationLogModule,
    PracticeModule,
    ProfileModule,
    MembershipModule,
    TtsModule,
    PracticeAiModule,
    FileAssetsModule,
    AuthModule,
    AdminModule,
    PayModule,
    NotificationModule,
    FeedbackModule,
    ContentIssueModule,
    LeaderboardModule,
    ReferralModule,
    AchievementModule,
    // --- English Output Training ---
    SceneModule,
    ChunkModule,
    ExpressionModule,
    LearningModule,
    PointsModule,
    AiQuotaModule,
    MobileUpdatesModule,
    DictionaryModule,
    SyncModule,
    HealthModule,
    ScriptCommunityModule,
    AdminTasksModule,
    ContentExperienceModule,
    NqtrModule,
    ClientLogModule,
    PronunciationEvalModule,
    AppReleasesModule,
  ],
  providers: [
    {
      provide: APP_GUARD,
      useClass: ThrottlerGuard,
    },
  ],
})
export class AppModule {}
