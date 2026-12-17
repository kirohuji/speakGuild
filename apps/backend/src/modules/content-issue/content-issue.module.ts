import { Module } from '@nestjs/common'
import { PrismaModule } from '../../common/prisma/prisma.module'
import { AdminModule } from '../admin/admin.module'
import { DictionaryModule } from '../dictionary/dictionary.module'
import { TtsModule } from '../tts/tts.module'
import { FileAssetsModule } from '../file-assets/file-assets.module'
import { ContentIssueController } from './content-issue.controller'
import { ContentIssueService } from './content-issue.service'

@Module({
  imports: [PrismaModule, AdminModule, DictionaryModule, TtsModule, FileAssetsModule],
  controllers: [ContentIssueController],
  providers: [ContentIssueService],
  exports: [ContentIssueService],
})
export class ContentIssueModule {}
