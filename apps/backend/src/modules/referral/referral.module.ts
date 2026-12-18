import { Module } from '@nestjs/common'
import { PrismaModule } from '../../common/prisma/prisma.module'
import { ReferralController } from './referral.controller'
import { ReferralService } from './referral.service'
import { NotificationModule } from '../notification/notification.module'
import { FileAssetsModule } from '../file-assets/file-assets.module'

@Module({
  imports: [PrismaModule, NotificationModule, FileAssetsModule],
  controllers: [ReferralController],
  providers: [ReferralService],
  exports: [ReferralService],
})
export class ReferralModule {}
