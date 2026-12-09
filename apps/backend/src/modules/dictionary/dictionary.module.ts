import { Module } from '@nestjs/common';
import { PrismaModule } from '../../common/prisma/prisma.module';
import { DictionaryController } from './dictionary.controller';
import { DictionaryService } from './dictionary.service';
import { DictionaryPipelineService } from './dictionary-pipeline.service';
import { DictionaryClusteringService } from './dictionary-clustering.service';
import { DictionaryPronunciationProviderService } from './dictionary-pronunciation-provider.service';
import { AiModelModule } from '../ai-model/ai-model.module';
import { FileAssetsModule } from '../file-assets/file-assets.module';
import { DictionaryAudioService } from './dictionary-audio.service';
import { EnttsProviderModule } from '../tts/entts-provider.module';
import { TtsModule } from '../tts/tts.module';

@Module({
  imports: [PrismaModule, AiModelModule, FileAssetsModule, EnttsProviderModule, TtsModule],
  controllers: [DictionaryController],
  providers: [
    DictionaryService,
    DictionaryPipelineService,
    DictionaryClusteringService,
    DictionaryPronunciationProviderService,
    DictionaryAudioService,
  ],
  exports: [DictionaryService, DictionaryAudioService],
})
export class DictionaryModule {}
