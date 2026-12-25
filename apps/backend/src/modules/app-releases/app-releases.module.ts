import { Module } from '@nestjs/common';
import { FileAssetsModule } from '../file-assets/file-assets.module';
import { AppReleasesAdminController } from './app-releases-admin.controller';
import { AppReleasesPublicController } from './app-releases-public.controller';
import { AppReleasesService } from './app-releases.service';

@Module({
  imports: [FileAssetsModule],
  controllers: [AppReleasesAdminController, AppReleasesPublicController],
  providers: [AppReleasesService],
})
export class AppReleasesModule {}
