import { Body, Controller, Get, Post, Req } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Request } from 'express';
import { requireAuthSession } from '../auth/session.util';
import { ClientLogService } from './client-log.service';
import { IngestClientLogsDto } from './dto/client-log.dto';

@Controller('client-logs')
export class ClientLogController {
  constructor(private readonly clientLogService: ClientLogService) {}

  @Get('config')
  async getConfig(@Req() req: Request) {
    const session = await requireAuthSession(req);
    return this.clientLogService.getConfig(session.user.id);
  }

  @Post()
  @Throttle({ default: { ttl: 60000, limit: 120 } })
  async ingest(@Req() req: Request, @Body() dto: IngestClientLogsDto) {
    const session = await requireAuthSession(req);
    return this.clientLogService.ingest(session.user.id, dto);
  }
}
