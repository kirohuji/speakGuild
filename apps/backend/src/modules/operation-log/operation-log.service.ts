import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../common/prisma/prisma.service';
import type { RecordOperationLogInput } from './operation-log.types';

const RETENTION_DAYS = 180;

@Injectable()
export class OperationLogService {
  private readonly logger = new Logger(OperationLogService.name);

  constructor(private readonly prisma: PrismaService) {}

  /** Fire-and-forget write; never throws to callers. */
  record(input: RecordOperationLogInput): void {
    void this.persist(input);
  }

  async persist(input: RecordOperationLogInput): Promise<void> {
    try {
      await this.prisma.userOperationLog.create({
        data: {
          userId: input.userId || null,
          action: input.action,
          targetType: input.targetType || null,
          targetId: input.targetId || null,
          summary: input.summary || null,
          meta: (input.meta ?? undefined) as Prisma.InputJsonValue | undefined,
          ipAddress: input.ipAddress || null,
          userAgent: input.userAgent || null,
        },
      });
    } catch (error) {
      this.logger.warn(
        `Failed to record operation log action=${input.action}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  async list(params: {
    page?: number;
    pageSize?: number;
    userId?: string;
    action?: string;
    keyword?: string;
    from?: string;
    to?: string;
  }) {
    const page = Math.max(1, params.page ?? 1);
    const pageSize = Math.min(Math.max(1, params.pageSize ?? 20), 100);

    const where: Prisma.UserOperationLogWhereInput = {};

    if (params.userId) {
      where.userId = params.userId;
    }
    if (params.action) {
      where.action = params.action;
    }

    if (params.from || params.to) {
      where.createdAt = {};
      if (params.from) {
        const fromDate = new Date(params.from);
        if (Number.isFinite(fromDate.getTime())) {
          where.createdAt.gte = fromDate;
        }
      }
      if (params.to) {
        const toDate = new Date(params.to);
        if (Number.isFinite(toDate.getTime())) {
          where.createdAt.lte = toDate;
        }
      }
    }

    const keyword = params.keyword?.trim();
    if (keyword) {
      where.user = {
        OR: [
          { email: { contains: keyword, mode: 'insensitive' } },
          { name: { contains: keyword, mode: 'insensitive' } },
          { username: { contains: keyword, mode: 'insensitive' } },
        ],
      };
    }

    const [list, total] = await this.prisma.$transaction([
      this.prisma.userOperationLog.findMany({
        where,
        include: {
          user: {
            select: {
              id: true,
              email: true,
              name: true,
              username: true,
              image: true,
            },
          },
        },
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.userOperationLog.count({ where }),
    ]);

    return { list, total, page, pageSize };
  }

  @Cron('0 40 3 * * *')
  async purgeExpired(): Promise<void> {
    const cutoff = new Date(Date.now() - RETENTION_DAYS * 24 * 60 * 60 * 1000);
    try {
      const result = await this.prisma.userOperationLog.deleteMany({
        where: { createdAt: { lt: cutoff } },
      });
      if (result.count > 0) {
        this.logger.log(`Purged ${result.count} operation logs older than ${RETENTION_DAYS} days`);
      }
    } catch (error) {
      this.logger.error(
        `Failed to purge operation logs: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}
