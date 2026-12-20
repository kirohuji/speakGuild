import { FileAssetsModule } from '../file-assets/file-assets.module';
import { Module } from '@nestjs/common';
import { PrismaModule } from '../../common/prisma/prisma.module';
import { PracticeModule } from '../practice/practice.module';
import { AiModelModule } from '../ai-model/ai-model.module';
import { ContentExperienceModule } from '../content-experiences/content-experience.module';
import { SyncEventModule } from '../sync/sync-event.module';
import { EnglishPracticeAiController } from './english-practice-ai.controller';
import { EnglishPracticeAiService } from './english-practice-ai.service';
import { WarmupPipelineGenerationService } from './warmup-pipeline-generation.service';
import { WarmupRecordController } from './warmup-record.controller';
import { WarmupRecordService } from './warmup-record.service';
import { DailyPracticeController } from './daily-practice.controller';
import { DailyPracticeService } from './daily-practice.service';

@Module({
  imports: [FileAssetsModule, PrismaModule, PracticeModule, AiModelModule, ContentExperienceModule, SyncEventModule],
  controllers: [EnglishPracticeAiController, WarmupRecordController, DailyPracticeController],
  providers: [EnglishPracticeAiService, WarmupPipelineGenerationService, WarmupRecordService, DailyPracticeService],
  exports: [EnglishPracticeAiService, WarmupPipelineGenerationService, DailyPracticeService],
})
export class PracticeAiModule {}
