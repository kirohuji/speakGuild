import { Module } from '@nestjs/common';
import { AdminController } from './admin.controller';
import { AdminService } from './admin.service';
import { AdminStatsService } from './admin-stats.service';
import { ContentAdminController } from './content-admin.controller';
import { LearningPackAdminController } from './learning-pack-admin.controller';
import { LearningPackAdminService } from './learning-pack-admin.service';
import { PackageDataController } from './package-data.controller';
import { PublicSystemConfigController, SystemConfigController } from './system-config/system-config.controller';
import { SystemConfigService } from './system-config/system-config.service';
import { ThemeManageModule } from './theme-manage/theme-manage.module';
import { DailySentenceModule } from './daily-sentence/daily-sentence.module';
import { PayModule } from '../pay/pay.module';
import { PracticeAiModule } from '../practice-ai/practice-ai.module';
import { DictionaryModule } from '../dictionary/dictionary.module';
import { TtsModule } from '../tts/tts.module';
import { FileAssetsModule } from '../file-assets/file-assets.module';
import { LearningModule } from '../learning/learning.module';
import { NotificationModule } from '../notification/notification.module';
import { AdminTasksModule } from '../admin-tasks/admin-tasks.module';
import { ContentExperienceModule } from '../content-experiences/content-experience.module';
import { AdminContentAiService } from './admin-content-ai.service';
import { AiModelModule } from '../ai-model/ai-model.module';
import { NarrativeVideoController } from './narrative-video.controller';
import { AdminFileAssetsController } from './admin-file-assets.controller';
import { ContentAccessService } from './content-access.service';
import { ContentReviewController } from './content-review.controller';
import { ContentReviewService } from './content-review.service';
import { InsightContentController } from './insight-content.controller';
import { InsightContentService } from './insight-content.service';
import { TeachingDialogueService } from './teaching-dialogue.service';
import { LearningStatisticsModule } from '../../common/learning-statistics/learning-statistics.module';

@Module({
  imports: [PayModule, PracticeAiModule, DictionaryModule, ThemeManageModule, DailySentenceModule, TtsModule, FileAssetsModule, LearningModule, NotificationModule, AdminTasksModule, AiModelModule, ContentExperienceModule, LearningStatisticsModule],
  controllers: [AdminController, ContentAdminController, SystemConfigController, PublicSystemConfigController, LearningPackAdminController, PackageDataController, NarrativeVideoController, AdminFileAssetsController, ContentReviewController, InsightContentController],
  providers: [AdminService, AdminStatsService, SystemConfigService, LearningPackAdminService, AdminContentAiService, ContentAccessService, ContentReviewService, InsightContentService, TeachingDialogueService],
  exports: [SystemConfigService, InsightContentService, AdminContentAiService],
})
export class AdminModule {}
