import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  Param,
  Patch,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { requireAuthSession } from '../auth/session.util';
import { ClientLogService } from './client-log.service';
import { ToggleClientLogDto } from './dto/client-log.dto';

const SSE_HEARTBEAT_MS = 20_000;

@Controller('admin/client-logs')
export class ClientLogAdminController {
  constructor(private readonly clientLogService: ClientLogService) {}

  private async requireAdmin(req: Request) {
    const session = await requireAuthSession(req);
    if ((session.user as { role?: string } | undefined)?.role !== 'admin') {
      throw new ForbiddenException('需要管理员权限');
    }
    return session;
  }

  @Patch('users/:id')
  async toggleUser(
    @Req() req: Request,
    @Param('id') userId: string,
    @Body() dto: ToggleClientLogDto,
  ) {
    await this.requireAdmin(req);
    return this.clientLogService.setUserEnabled(userId, dto.enabled);
  }

  @Get('stream')
  @SkipThrottle()
  async stream(
    @Req() req: Request,
    @Res() res: Response,
    @Query('userId') userId?: string,
  ) {
    await this.requireAdmin(req);
    const targetUserId = userId?.trim();
    if (!targetUserId) {
      throw new BadRequestException('缺少 userId');
    }

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    const writeSse = (event: string, data: unknown) => {
      if (res.writableEnded || res.destroyed) return;
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    const config = this.clientLogService.getConfig(targetUserId);
    writeSse('ready', { userId: targetUserId, enabled: config.enabled });

    const unsubscribe = this.clientLogService.subscribeUser(
      targetUserId,
      (event) => {
        writeSse('logs', event);
      },
    );

    const heartbeat = setInterval(() => {
      if (res.writableEnded || res.destroyed) return;
      res.write(': ping\n\n');
    }, SSE_HEARTBEAT_MS);

    let cleaned = false;
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      clearInterval(heartbeat);
      unsubscribe();
    };

    req.on('close', cleanup);
    res.on('close', cleanup);
  }
}
