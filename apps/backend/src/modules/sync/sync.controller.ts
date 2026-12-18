import { BadRequestException, Body, Controller, Get, Header, Post, Query, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { SyncService } from './sync.service';
import { estimateJsonBytes, extractClientIp } from './sync-event.service';
import { requireAuthSession } from '../auth/session.util';

@Controller('sync')
export class SyncController {
  constructor(private readonly syncService: SyncService) {}

  /** 批量推送客户端离线变更 */
  @Post('push')
  async push(@Req() req: Request, @Body() body: { items: any[] }) {
    const session = await requireAuthSession(req);
    const items = body.items ?? [];
    const started = Date.now();
    const result = await this.syncService.push(session.user.id, items);
    const syncedCount = result.results.filter((row) => row.status === 'synced').length;
    const failedCount = result.results.filter((row) => row.status === 'failed').length;
    const skippedCount = result.results.filter((row) => row.status === 'skipped').length;
    const byType: Record<string, { synced: number; failed: number; skipped: number }> = {};
    const failures: Array<{ entityType: string; entityId: string; error: string }> = [];
    for (let i = 0; i < items.length; i += 1) {
      const entityType = String(items[i]?.entityType || 'unknown');
      const row = result.results[i];
      if (!row) continue;
      const bucket = byType[entityType] ?? (byType[entityType] = { synced: 0, failed: 0, skipped: 0 });
      if (row.status === 'synced') bucket.synced += 1;
      else if (row.status === 'failed') {
        bucket.failed += 1;
        if (failures.length < 10) {
          failures.push({
            entityType,
            entityId: String(items[i]?.entityId || ''),
            error: String(row.error || 'Unknown error').slice(0, 200),
          });
        }
      } else {
        bucket.skipped += 1;
      }
    }
    const entityTypes = [...new Set(items.map((item) => String(item?.entityType || '')).filter(Boolean))];
    void this.syncService.recordSyncEvent({
      userId: session.user.id,
      direction: 'push',
      status: failedCount > 0 ? (syncedCount > 0 ? 'partial' : 'failed') : 'ok',
      itemCount: items.length,
      syncedCount,
      failedCount,
      skippedCount,
      bytesIn: estimateJsonBytes(body),
      bytesOut: estimateJsonBytes(result),
      durationMs: Date.now() - started,
      types: entityTypes,
      ipAddress: extractClientIp(req),
      userAgent: typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : null,
      meta: {
        entityTypes,
        byType,
        ...(failures.length > 0 ? { failures } : {}),
      },
    });
    return result;
  }

  /** 增量拉取用户数据（按类型独立 cursor；types 可选，限制只拉指定类型） */
  @Get('pull')
  async pull(
    @Req() req: Request,
    @Query('cursors') cursorsJson?: string,
    @Query('types') typesJson?: string,
    @Query('compact') compact?: string,
  ) {
    const session = await requireAuthSession(req);
    let cursors: Record<string, string>;
    let types: string[] | undefined;
    try {
      cursors = cursorsJson ? JSON.parse(cursorsJson) : {};
      types = typesJson ? JSON.parse(typesJson) : undefined;
      if (!cursors || Array.isArray(cursors) || typeof cursors !== 'object') throw new Error();
      if (types !== undefined && (!Array.isArray(types) || types.some(type => typeof type !== 'string'))) throw new Error();
      for (const value of Object.values(cursors)) {
        if (value == null) continue;
        if (typeof value !== 'string' || !value || !Number.isFinite(Date.parse(value.split('|')[0]))) throw new Error();
      }
    } catch {
      throw new BadRequestException('同步游标或类型格式无效');
    }
    const started = Date.now();
    const result = await this.syncService.pull(session.user.id, cursors, types, compact === 'true');
    const { changedCount, deletedCount } = this.syncService.countPullRows(result);
    const { changedByType, deletedByType, dailyPracticeRunIds } = this.syncService.summarizePullPayload(result);
    const hasMore = Object.values(result.hasMore || {}).some(Boolean);
    void this.syncService.recordSyncEvent({
      userId: session.user.id,
      direction: 'pull',
      status: 'ok',
      itemCount: changedCount + deletedCount,
      changedCount,
      deletedCount,
      bytesIn: estimateJsonBytes({ cursors, types, compact }),
      bytesOut: estimateJsonBytes(result),
      durationMs: Date.now() - started,
      complete: !hasMore,
      types: types ?? [],
      ipAddress: extractClientIp(req),
      userAgent: typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : null,
      meta: {
        compact: compact === 'true',
        hasMore,
        changedByType,
        deletedByType,
        ...(dailyPracticeRunIds.length > 0 ? { dailyPracticeRunIds } : {}),
      },
    });
    return result;
  }

  /** Cold-start zip snapshot of compact user pull pages */
  @Get('pull/snapshot')
  @Header('Content-Type', 'application/zip')
  async pullSnapshot(@Req() req: Request, @Res() res: Response) {
    const session = await requireAuthSession(req);
    const started = Date.now();
    const { buffer, complete, bytes, changedCount, deletedCount, changedByType, deletedByType, dailyPracticeRunIds, pages } =
      await this.syncService.buildPullSnapshotZip(session.user.id);
    void this.syncService.recordSyncEvent({
      userId: session.user.id,
      direction: 'snapshot',
      status: complete ? 'ok' : 'partial',
      itemCount: changedCount + deletedCount,
      changedCount,
      deletedCount,
      bytesOut: bytes,
      durationMs: Date.now() - started,
      complete,
      ipAddress: extractClientIp(req),
      userAgent: typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : null,
      meta: {
        zipBytes: bytes,
        pages,
        changedByType,
        deletedByType,
        ...(dailyPracticeRunIds.length > 0 ? { dailyPracticeRunIds } : {}),
      },
    });
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', 'attachment; filename="sync-snapshot.zip"');
    res.setHeader('X-Sync-Snapshot-Complete', complete ? '1' : '0');
    res.send(buffer);
  }

  /** 公共内容增量 manifest */
  @Get('content/manifest')
  async contentManifest(@Query('since') since?: string) {
    return this.syncService.getContentManifest(since ?? null);
  }
}
