import { Controller, Get, Param, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { pipeline } from 'node:stream/promises';
import { AppReleasesService } from './app-releases.service';

@Controller('app-releases')
export class AppReleasesPublicController {
  constructor(private readonly releases: AppReleasesService) {}

  @Get('latest')
  latest() {
    return this.releases.latest();
  }

  @Get(':platform/download')
  async download(@Param('platform') platform: string, @Req() request: Request, @Res() response: Response) {
    const track = request.method === 'GET';
    const file = await this.releases.openDownload(platform, track);
    response.status(200);
    response.setHeader('Cache-Control', 'no-store, max-age=0');
    response.setHeader('Pragma', 'no-cache');
    response.setHeader('Content-Type', file.mimeType);
    response.setHeader('Content-Disposition', file.contentDisposition);
    response.setHeader('Content-Length', String(file.size));
    try {
      await pipeline(file.stream, response);
    } catch (error) {
      file.stream.destroy();
      if (!response.headersSent) {
        response.status(502).json({ code: 502, message: '安装包下载失败', data: null });
        return;
      }
      response.destroy(error instanceof Error ? error : undefined);
      return;
    }
    if (track) await this.releases.recordCompletedDownload(file.releaseId);
  }
}
