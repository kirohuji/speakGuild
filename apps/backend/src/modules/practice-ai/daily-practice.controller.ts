import { Body, Controller, Get, Optional, Post, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { requireAuthSession } from '../auth/session.util';
import { DailyPracticeService } from './daily-practice.service';
import { estimateJsonBytes, extractClientIp, SyncEventService } from '../sync/sync-event.service';

@Controller('practice/daily-practice')
export class DailyPracticeController {
  constructor(
    private readonly service: DailyPracticeService,
    @Optional() private readonly syncEvents?: SyncEventService,
  ) {}

  @Post('progress')
  async progress(@Req() req: Request, @Body() body: { itemIds?: string[]; packId?: string }) {
    const session = await requireAuthSession(req);
    return this.service.getProgress(session.user.id, body.itemIds, body.packId);
  }

  /**
   * The Today screen needs an authoritative recovery read before it creates a
   * plan.  This is intentionally separate from the generic incremental sync
   * cursor: logging out clears that cursor along with local data.
   */
  @Get('run')
  async currentRun(
    @Req() req: Request,
    @Query('date') date: string,
    @Query('mode') mode?: 'practice' | 'review',
    @Query('scope') scope?: 'single' | 'mixed',
    @Query('packId') packId?: string,
  ) {
    const session = await requireAuthSession(req);
    return this.service.getCurrentRun(session.user.id, { date, mode, scope, packId });
  }

  @Post('complete')
  async complete(@Req() req: Request, @Body() body: any) {
    const session = await requireAuthSession(req);
    const started = Date.now();
    const result = await this.service.complete(session.user.id, body);
    const run = result.run as any;
    const inputRun = body?.run ?? {};
    const attemptDelta = Array.isArray(inputRun.attemptHistory) ? inputRun.attemptHistory.length : 0;
    const syncedAttempts = Array.isArray(result.syncedAttempts) ? result.syncedAttempts.length : 0;
    const scheduledCount = Array.isArray(run?.scheduledItemIds) ? run.scheduledItemIds.length : (Array.isArray(inputRun.scheduledItemIds) ? inputRun.scheduledItemIds.length : 0);
    const attemptedCount = Array.isArray(run?.attemptedItemIds) ? run.attemptedItemIds.length : 0;
    const unresolvedCount = Array.isArray(run?.unresolvedItemIds) ? run.unresolvedItemIds.length : 0;
    const runDate = run?.date instanceof Date
      ? run.date.toISOString().slice(0, 10)
      : (typeof run?.date === 'string' ? run.date.slice(0, 10) : (typeof inputRun.date === 'string' ? inputRun.date.slice(0, 10) : null));
    void this.syncEvents?.recordSyncEvent({
      userId: session.user.id,
      direction: 'push',
      status: 'ok',
      itemCount: Math.max(1, syncedAttempts || attemptDelta),
      syncedCount: Math.max(1, syncedAttempts || attemptDelta),
      failedCount: 0,
      skippedCount: 0,
      bytesIn: estimateJsonBytes(body),
      bytesOut: estimateJsonBytes(result),
      durationMs: Date.now() - started,
      types: ['daily_practice'],
      ipAddress: extractClientIp(req),
      userAgent: typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : null,
      meta: {
        source: 'daily_practice_complete',
        clientRunId: run?.clientRunId ?? inputRun.clientRunId ?? inputRun.id ?? null,
        date: runDate,
        mode: run?.mode ?? inputRun.mode ?? 'practice',
        scope: run?.scope ?? inputRun.scope ?? 'single',
        packIds: Array.isArray(run?.packIds) ? run.packIds : (Array.isArray(inputRun.packIds) ? inputRun.packIds : []),
        scheduledCount,
        attemptedCount,
        unresolvedCount,
        submissionStatus: run?.submissionStatus ?? inputRun.submissionStatus ?? null,
        startedManually: (run?.stats as any)?.startedManually === true || inputRun?.stats?.startedManually === true,
        attemptDelta,
        syncedAttempts,
        hasWarmupRecord: Boolean(body?.warmupRecord?.items?.length),
      },
    });
    return result;
  }

  @Post('activity')
  async recordActivity(@Req() req: Request, @Body() body: any) {
    const session = await requireAuthSession(req);
    return this.service.recordActivity(session.user.id, body);
  }
}
