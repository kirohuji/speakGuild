import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { Request } from 'express';
import { PrismaService } from '../../common/prisma/prisma.service';

export type SyncEventDirection = 'push' | 'pull' | 'snapshot';

export type RecordSyncEventInput = {
  userId: string;
  direction: SyncEventDirection;
  status?: string;
  itemCount?: number;
  syncedCount?: number | null;
  failedCount?: number | null;
  skippedCount?: number | null;
  changedCount?: number | null;
  deletedCount?: number | null;
  bytesIn?: number | null;
  bytesOut?: number | null;
  durationMs?: number | null;
  complete?: boolean | null;
  types?: string[];
  ipAddress?: string | null;
  userAgent?: string | null;
  meta?: Record<string, unknown> | null;
};

export function extractClientIp(req: Request): string | undefined {
  const forwarded = req.headers?.['x-forwarded-for'];
  const forwardedValue = Array.isArray(forwarded) ? forwarded[0] : forwarded;
  if (typeof forwardedValue === 'string' && forwardedValue.trim()) {
    return forwardedValue.split(',')[0]?.trim();
  }
  const realIp = req.headers?.['x-real-ip'];
  const realIpValue = Array.isArray(realIp) ? realIp[0] : realIp;
  if (typeof realIpValue === 'string' && realIpValue.trim()) {
    return realIpValue.trim();
  }
  return req.ip || undefined;
}

export function estimateJsonBytes(payload: unknown): number | null {
  try {
    return Buffer.byteLength(JSON.stringify(payload ?? null), 'utf8');
  } catch {
    return null;
  }
}

@Injectable()
export class SyncEventService {
  private readonly logger = new Logger(SyncEventService.name);

  constructor(private readonly prisma: PrismaService) {}

  /** Fire-and-forget audit row for admin sync analysis. Never throw to callers. */
  async recordSyncEvent(input: RecordSyncEventInput): Promise<void> {
    try {
      const latestLogin = await this.prisma.userLoginLog.findFirst({
        where: { userId: input.userId },
        orderBy: { loginAt: 'desc' },
        select: {
          deviceId: true,
          platform: true,
          deviceModel: true,
          deviceName: true,
          manufacturer: true,
          operatingSystem: true,
          osVersion: true,
          nativeBuild: true,
          nativeVersion: true,
          bundleVersion: true,
        },
      });
      await this.prisma.userSyncEvent.create({
        data: {
          userId: input.userId,
          direction: input.direction,
          status: input.status || 'ok',
          itemCount: input.itemCount ?? 0,
          syncedCount: input.syncedCount ?? null,
          failedCount: input.failedCount ?? null,
          skippedCount: input.skippedCount ?? null,
          changedCount: input.changedCount ?? null,
          deletedCount: input.deletedCount ?? null,
          bytesIn: input.bytesIn ?? null,
          bytesOut: input.bytesOut ?? null,
          durationMs: input.durationMs ?? null,
          complete: input.complete ?? null,
          types: input.types ?? [],
          ipAddress: input.ipAddress || null,
          userAgent: input.userAgent || null,
          platform: latestLogin?.platform || null,
          deviceId: latestLogin?.deviceId || null,
          deviceModel: latestLogin?.deviceModel || null,
          deviceName: latestLogin?.deviceName || null,
          manufacturer: latestLogin?.manufacturer || null,
          operatingSystem: latestLogin?.operatingSystem || null,
          osVersion: latestLogin?.osVersion || null,
          nativeBuild: latestLogin?.nativeBuild || null,
          nativeVersion: latestLogin?.nativeVersion || null,
          bundleVersion: latestLogin?.bundleVersion || null,
          meta: (input.meta ?? undefined) as Prisma.InputJsonValue | undefined,
        },
      });
    } catch (error) {
      this.logger.warn(`recordSyncEvent failed: ${(error as Error)?.message || error}`);
    }
  }
}
