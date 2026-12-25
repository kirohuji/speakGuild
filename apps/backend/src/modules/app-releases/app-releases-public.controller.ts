import { Controller, Get, Param, Res } from '@nestjs/common';
import type { Response } from 'express';
import { AppReleasesService } from './app-releases.service';

@Controller('app-releases')
export class AppReleasesPublicController {
  constructor(private readonly releases: AppReleasesService) {}

  @Get('latest')
  latest() {
    return this.releases.latest();
  }

  @Get(':platform/download')
  async download(@Param('platform') platform: string, @Res() response: Response) {
    const asset = await this.releases.getDownload(platform);
    response.setHeader('Cache-Control', 'no-store, max-age=0');
    response.setHeader('Pragma', 'no-cache');
    return response.redirect(302, asset.url);
  }
}
