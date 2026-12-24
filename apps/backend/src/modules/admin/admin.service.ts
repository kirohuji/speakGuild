import { UpdateMembershipDto } from './dto/update-membership.dto';
import { Injectable, NotFoundException, ForbiddenException, BadRequestException } from '@nestjs/common';
import { ExpressionType } from '@prisma/client';
import { PrismaService } from '../../common/prisma/prisma.service';
import { PaginationDto, toPageResult } from '../../common/dto/pagination.dto';
import { LearningStatisticsService } from '../../common/learning-statistics/learning-statistics.service';
import { UpdateUserRoleDto } from './dto/update-user-role.dto';
import { UpdateUserOtaTestDto } from './dto/update-user-ota-test.dto';
import {
  ListUserLearningNotebookItemsDto,
  ListUserLearningNotebooksDto,
} from './dto/list-user-learning-notebooks.dto';
import { ListUserPracticeRecordsDto } from './dto/list-user-practice-records.dto';
import { inspectPracticeRecordItems } from './practice-record-sync';
import { classifyPracticeRecordSource } from './practice-record-source';
import { NotificationGateway } from '../notification/notification.gateway';
import { RevenueCatService } from '../pay/revenuecat/revenuecat.service';
import { FileAssetsService } from '../file-assets/file-assets.service';
import { OperationLogService } from '../operation-log/operation-log.service';
import { ListUsersDto } from './dto/list-users.dto';

@Injectable()
export class AdminService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly notificationGateway: NotificationGateway,
    private readonly revenueCatService: RevenueCatService,
    private readonly learningStatistics: LearningStatisticsService,
    private readonly fileAssetsService: FileAssetsService,
    private readonly operationLogService: OperationLogService,
  ) {}

  // ─── 用户管理 ──────────────────────────────────────────────

  async listUsers(pagination: ListUsersDto) {
    const { page = 1, pageSize = 20, keyword, role, membership, verified } = pagination;
    const skip = (page - 1) * pageSize;

    const where: Record<string, unknown> = {};
    if (keyword) {
      where.OR = [
        { email: { contains: keyword, mode: 'insensitive' } },
        { name: { contains: keyword, mode: 'insensitive' } },
        { username: keyword ? { contains: keyword, mode: 'insensitive' } : undefined },
      ].filter(Boolean);
    }
    if (role) where.role = role;
    if (verified) where.emailVerified = verified === 'true';
    if (membership === 'free') where.membership = null;
    else if (membership) where.membership = { is: { status: membership } };

    const [list, total] = await this.prisma.$transaction([
      this.prisma.user.findMany({
        where,
        select: {
          id: true,
          email: true,
          name: true,
          username: true,
          image: true,
          role: true,
          emailVerified: true,
          phoneNumber: true,
          phoneNumberVerified: true,
          createdAt: true,
          updatedAt: true,
          membership: {
            select: {
              status: true,
              expiredAt: true,
              plan: { select: { name: true, level: true } },
            },
          },
          mobileOtaTester: true,
          sessions: {
            select: {
              updatedAt: true,
              ipAddress: true,
              userAgent: true,
            },
            orderBy: { updatedAt: 'desc' },
            take: 1,
          },
          _count: {
            select: {
              sessions: true,
              practiceSessions: true,
              storyRecords: true,
            },
          },
        },
        orderBy: { createdAt: 'desc' },
        skip,
        take: pageSize,
      }),
      this.prisma.user.count({ where }),
    ]);

    const onlineUserIds = new Set(this.notificationGateway.getOnlineUserIds());
    const avatarMap = await this.fileAssetsService.getCurrentAvatarUrlMap(list.map((u) => u.id));

    return toPageResult(
      list.map((user) => ({
        ...user,
        image: avatarMap.get(user.id) ?? user.image,
        online: onlineUserIds.has(user.id),
        activeSessionCount: user._count.sessions,
        practiceSessionCount: user._count.practiceSessions,
        storyRecordCount: user._count.storyRecords,
        recentSession: user.sessions[0] ?? null,
        sessions: undefined,
        _count: undefined,
      })),
      total,
      pagination,
    );
  }

  async listOnlineUsers(limitRaw?: number) {
    const limit = Math.min(Math.max(Number(limitRaw) || 50, 1), 100);
    const ids = this.notificationGateway.getOnlineUserIds();
    const total = ids.length;
    const previewIds = ids.slice(0, limit);

    if (previewIds.length === 0) {
      return { total, limit, list: [] as Array<{
        id: string;
        email: string;
        name: string;
        image: string | null;
        role: string | null;
        socketCount: number;
      }> };
    }

    const users = await this.prisma.user.findMany({
      where: { id: { in: previewIds } },
      select: {
        id: true,
        email: true,
        name: true,
        image: true,
        role: true,
      },
    });

    const avatarMap = await this.fileAssetsService.getCurrentAvatarUrlMap(users.map((u) => u.id));
    const byId = new Map(users.map((u) => [u.id, u]));
    const list = previewIds
      .map((id) => {
        const user = byId.get(id);
        if (!user) return null;
        return {
          ...user,
          image: avatarMap.get(user.id) ?? user.image,
          socketCount: this.notificationGateway.getUserPresence(id).socketCount,
        };
      })
      .filter((item): item is NonNullable<typeof item> => item != null);

    return { total, limit, list };
  }

  /** 管理员：操作日志列表（在此处补齐上传头像，避免 OperationLogModule 与 FileAssetsModule 循环依赖） */
  async listOperationLogs(params: Parameters<OperationLogService['list']>[0]) {
    const res = await this.operationLogService.list(params);
    const userIds = res.list
      .map((item) => item.user?.id)
      .filter((id): id is string => Boolean(id));
    if (userIds.length === 0) return res;
    const avatarMap = await this.fileAssetsService.getCurrentAvatarUrlMap(userIds);
    return {
      ...res,
      list: res.list.map((item) => (
        item.user
          ? {
              ...item,
              user: {
                ...item.user,
                image: avatarMap.get(item.user.id) ?? item.user.image,
              },
            }
          : item
      )),
    };
  }

  async getUserDetail(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        email: true,
        name: true,
        username: true,
        image: true,
        role: true,
        emailVerified: true,
        phoneNumber: true,
        phoneNumberVerified: true,
        createdAt: true,
        updatedAt: true,
        outputLevel: true,
        outputLevelDetail: true,
        totalXp: true,
        points: true,
        userLevel: true,
        learningGoals: true,
        membership: {
          select: {
            status: true,
            startedAt: true,
            expiredAt: true,
            autoRenew: true,
            cancelledAt: true,
            rcProductId: true,
            pendingProductId: true,
            plan: { select: { id: true, name: true, level: true } },
          },
        },
        membershipPurchases: {
          select: { id: true, kind: true, purchasedAt: true, expiresAt: true },
          orderBy: { purchasedAt: 'desc' },
          take: 5,
        },
        mobileOtaTester: true,
        sessions: {
          select: {
            id: true,
            expiresAt: true,
            createdAt: true,
            updatedAt: true,
            ipAddress: true,
            userAgent: true,
          },
          orderBy: { updatedAt: 'desc' },
          take: 10,
        },
        accounts: {
          select: {
            id: true,
            providerId: true,
            accountId: true,
            createdAt: true,
            updatedAt: true,
          },
          orderBy: { updatedAt: 'desc' },
        },
        _count: {
          select: {
            practiceSessions: true,
            storyRecords: true,
          },
        },
      },
    });

    if (!user) {
      throw new NotFoundException('用户不存在');
    }

    const avatarMap = await this.fileAssetsService.getCurrentAvatarUrlMap([user.id]);

    return {
      ...user,
      image: avatarMap.get(user.id) ?? user.image,
      presence: this.notificationGateway.getUserPresence(user.id),
    };
  }

  async getUserLearningOverview(userId: string, date?: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true },
    });
    if (!user) throw new NotFoundException('用户不存在');

    const todayKey = typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date)
      ? date
      : new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const [ty, tm, td] = todayKey.split('-').map(Number);
    const todayUtcStart = new Date(Date.UTC(ty, tm - 1, td));
    const sevenDaysAgoUtc = new Date(Date.UTC(ty, tm - 1, td - 6));
    const toDateKey = (value: unknown): string | null => {
      if (!value) return null;
      if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString().slice(0, 10);
      if (typeof value === 'string') return value.length >= 10 ? value.slice(0, 10) : null;
      return null;
    };

    const [
      sceneProgresses,
      warmupProgresses,
      attemptCount,
      practiceSessionCount,
      analyzedCount,
      storyRecordCount,
      storyPassedCount,
      storyXpAgg,
      warmupAttempts,
      practiceSessions,
      storyRecords,
      learningStats,
      rawRecentRuns,
    ] = await Promise.all([
      this.prisma.userSceneProgress.findMany({
        where: { userId },
        include: {
          scene: {
            select: {
              id: true,
              title: true,
              packageType: true,
              location: true,
              _count: { select: { trainingTopics: true, storyEpisodes: true } },
            },
          },
        },
        orderBy: { updatedAt: 'desc' },
      }),
      this.prisma.userWarmupItemProgress.findMany({
        where: { userId },
        orderBy: { updatedAt: 'desc' },
      }),
      this.prisma.userDailyPracticeAttempt.count({ where: { userId } }),
      this.prisma.practiceSession.count({ where: { userId } }),
      this.prisma.practiceSession.count({ where: { userId, status: 'analyzed' } }),
      this.prisma.storyRecord.count({ where: { userId } }),
      this.prisma.storyRecord.count({ where: { userId, passed: true } }),
      this.prisma.storyRecord.aggregate({
        where: { userId },
        _sum: { xpEarned: true },
      }),
      this.prisma.userDailyPracticeAttempt.findMany({
        where: { userId },
        orderBy: { practicedAt: 'desc' },
        take: 10,
      }),
      this.prisma.practiceSession.findMany({
        where: { userId },
        select: {
          id: true,
          sceneId: true,
          topicId: true,
          status: true,
          analysisResult: true,
          startedAt: true,
          analyzedAt: true,
        },
        orderBy: { startedAt: 'desc' },
        take: 100,
      }),
      this.prisma.storyRecord.findMany({
        where: { userId },
        select: {
          id: true,
          episodeId: true,
          passed: true,
          turnCount: true,
          xpEarned: true,
          completedAt: true,
          createdAt: true,
        },
        orderBy: { createdAt: 'desc' },
        take: 10,
      }),
      this.learningStatistics.get(userId),
      (this.prisma as any).userDailyPracticeRun.findMany({
        where: {
          userId,
          date: { gte: sevenDaysAgoUtc, lte: todayUtcStart },
          clientRunId: { not: { startsWith: 'activity:' } },
        },
        orderBy: [{ date: 'desc' }, { updatedAt: 'desc' }],
        take: 50,
        select: {
          clientRunId: true,
          date: true,
          mode: true,
          scope: true,
          packIds: true,
          scheduledItemIds: true,
          attemptedItemIds: true,
          unresolvedItemIds: true,
          submissionStatus: true,
          stats: true,
          updatedAt: true,
        },
      }),
    ]);

    const warmupByPack = new Map<string, {
      packId: string;
      total: number;
      practiced: number;
      todayPracticed: number;
      mastered: number;
      due: number;
      overdue: number;
      attempts: number;
    }>();
    for (const item of warmupProgresses) {
      const row = warmupByPack.get(item.packId) ?? {
        packId: item.packId,
        total: 0,
        practiced: 0,
        todayPracticed: 0,
        mastered: 0,
        due: 0,
        overdue: 0,
        attempts: 0,
      };
      row.total += 1;
      if ((item.attempts ?? 0) > 0) row.practiced += 1;
      if (toDateKey(item.lastPracticedAt) === todayKey) row.todayPracticed += 1;
      if (item.status === 'mastered') row.mastered += 1;
      const dueKey = toDateKey(item.dueDate);
      if (dueKey) {
        if (dueKey < todayKey) row.overdue += 1;
        else if (dueKey === todayKey) row.due += 1;
      }
      row.attempts += item.attempts ?? 0;
      warmupByPack.set(item.packId, row);
    }

    const analyzedForAvg = practiceSessions.filter((session) => session.status === 'analyzed');
    const avgPracticeScore = analyzedForAvg.length
      ? Math.round(
          analyzedForAvg.reduce(
            (sum, session) => sum + Number((session.analysisResult as any)?.overallScore ?? 0),
            0,
          ) / analyzedForAvg.length,
        )
      : null;

    const progressSceneIds = new Set(sceneProgresses.map((progress) => progress.sceneId));
    const orphanPackIds = Array.from(warmupByPack.keys()).filter((id) => !progressSceneIds.has(id));
    const runPackIds: string[] = (rawRecentRuns as any[]).flatMap((run) =>
      Array.isArray(run.packIds) ? run.packIds.filter((id: unknown): id is string => typeof id === 'string') : [],
    );
    const missingSceneIds = Array.from(new Set([...orphanPackIds, ...runPackIds])).filter((id) => !progressSceneIds.has(id));
    const orphanScenes = missingSceneIds.length
      ? await this.prisma.scene.findMany({
          where: { id: { in: missingSceneIds } },
          select: {
            id: true,
            title: true,
            packageType: true,
            location: true,
            _count: { select: { trainingTopics: true, storyEpisodes: true } },
          },
        })
      : [];
    const orphanSceneById = new Map(orphanScenes.map((scene) => [scene.id, scene]));
    const sceneTitleById = new Map<string, string>([
      ...sceneProgresses.map((progress): [string, string] => [progress.sceneId, progress.scene.title]),
      ...orphanScenes.map((scene): [string, string] => [scene.id, scene.title]),
    ]);

    const packages = [
      ...sceneProgresses.map((progress) => {
        const warmup = warmupByPack.get(progress.sceneId);
        return {
          sceneId: progress.sceneId,
          title: progress.scene.title,
          packageType: progress.scene.packageType,
          location: progress.scene.location,
          readiness: progress.readiness,
          mastery: progress.mastery,
          updatedAt: progress.updatedAt,
          topicCount: progress.scene._count.trainingTopics,
          storyCount: progress.scene._count.storyEpisodes,
          warmup: warmup ?? { total: 0, practiced: 0, todayPracticed: 0, mastered: 0, due: 0, overdue: 0, attempts: 0 },
        };
      }),
      ...orphanPackIds.map((packId) => {
        const scene = orphanSceneById.get(packId);
        const warmup = warmupByPack.get(packId)!;
        return {
          sceneId: packId,
          title: scene?.title ?? `学习包 ${packId.slice(0, 8)}`,
          packageType: scene?.packageType ?? 'unknown',
          location: scene?.location ?? '',
          readiness: 0,
          mastery: 0,
          updatedAt: null as Date | null,
          topicCount: scene?._count.trainingTopics ?? 0,
          storyCount: scene?._count.storyEpisodes ?? 0,
          warmup,
        };
      }),
    ];

    const recentRuns = (rawRecentRuns as any[]).map((run) => {
      const clientRunId = String(run.clientRunId ?? '');
      const packIds = Array.isArray(run.packIds)
        ? run.packIds.filter((id: unknown): id is string => typeof id === 'string')
        : [];
      const scheduledSet = new Set<string>(Array.isArray(run.scheduledItemIds) ? run.scheduledItemIds : []);
      const attemptedSet = new Set<string>(
        (Array.isArray(run.attemptedItemIds) ? run.attemptedItemIds : []).filter((id: string) => scheduledSet.has(id)),
      );
      const unresolvedSet = new Set<string>(
        (Array.isArray(run.unresolvedItemIds) ? run.unresolvedItemIds : []).filter((id: string) => attemptedSet.has(id)),
      );
      return {
        clientRunId,
        date: toDateKey(run.date) ?? todayKey,
        mode: run.mode === 'review' ? 'review' : 'practice',
        scope: run.scope === 'mixed' ? 'mixed' : 'single',
        packIds,
        packTitles: packIds.map((id) => sceneTitleById.get(id) ?? `学习包 ${id.slice(0, 8)}`),
        scheduledCount: scheduledSet.size,
        attemptedCount: attemptedSet.size,
        unresolvedCount: unresolvedSet.size,
        completed: scheduledSet.size > 0 && attemptedSet.size >= scheduledSet.size && unresolvedSet.size === 0,
        submissionStatus: String(run.submissionStatus ?? 'idle'),
        startedManually: (run.stats as any)?.startedManually === true,
        isGuided: clientRunId.startsWith('guided:'),
        updatedAt: run.updatedAt,
      };
    });

    const todaySummary = recentRuns.reduce(
      (acc, run) => {
        if (run.date !== todayKey || run.isGuided) return acc;
        if (run.mode === 'review') {
          acc.reviewRunCount += 1;
          acc.reviewAttempted += run.attemptedCount;
          acc.reviewScheduled += run.scheduledCount;
          acc.reviewUnresolved += run.unresolvedCount;
        } else {
          acc.practiceRunCount += 1;
          acc.practiceAttempted += run.attemptedCount;
          acc.practiceScheduled += run.scheduledCount;
          acc.practiceUnresolved += run.unresolvedCount;
        }
        return acc;
      },
      {
        date: todayKey,
        practiceRunCount: 0,
        practiceAttempted: 0,
        practiceScheduled: 0,
        practiceUnresolved: 0,
        reviewRunCount: 0,
        reviewAttempted: 0,
        reviewScheduled: 0,
        reviewUnresolved: 0,
      },
    );

    return {
      packages,
      today: todaySummary,
      recentRuns,
      warmup: {
        totalItems: warmupProgresses.length,
        masteredItems: warmupProgresses.filter((item) => item.status === 'mastered').length,
        dueItems: Array.from(warmupByPack.values()).reduce((sum, row) => sum + row.due, 0),
        overdueItems: Array.from(warmupByPack.values()).reduce((sum, row) => sum + row.overdue, 0),
        attemptCount,
        recentAttempts: warmupAttempts,
      },
      practice: {
        sessionCount: practiceSessionCount,
        analyzedCount,
        avgScore: avgPracticeScore,
        recentSessions: practiceSessions.slice(0, 10),
      },
      story: {
        recordCount: storyRecordCount,
        passedCount: storyPassedCount,
        xpEarned: storyXpAgg._sum.xpEarned ?? 0,
        recentRecords: storyRecords,
      },
      statistics: {
        activeSeconds: Number(learningStats.activeSeconds) || 0,
        activeDays: Number(learningStats.activeDays) || 0,
        currentStreakDays: Number(learningStats.currentStreakDays) || 0,
        uniqueQuestionsAnswered: Number(learningStats.uniqueQuestionsAnswered) || 0,
      },
    };
  }

  async updateUserRole(userId: string, dto: UpdateUserRoleDto, currentUserId: string) {
    if (userId === currentUserId) {
      throw new ForbiddenException('不能修改自己的角色');
    }

    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) {
      throw new NotFoundException('用户不存在');
    }

    return this.prisma.user.update({
      where: { id: userId },
      data: { role: dto.role },
      select: {
        id: true,
        email: true,
        name: true,
        role: true,
      },
    });
  }

  async getUserLoginHistory(userId: string, pagination: PaginationDto) {
    const page = pagination.page ?? 1;
    const pageSize = Math.min(pagination.pageSize ?? 10, 50);
    const where = { userId };
    const [list, total] = await this.prisma.$transaction([
      this.prisma.userLoginLog.findMany({
        where,
        select: {
          id: true,
          loginAt: true,
          expiresAt: true,
          ipAddress: true,
          userAgent: true,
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
          deviceReportedAt: true,
        },
        orderBy: { loginAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.userLoginLog.count({ where }),
    ]);

    return { list, total, page, pageSize };
  }

  async getUserSyncHistory(userId: string, pagination: PaginationDto, direction?: string) {
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { id: true } });
    if (!user) throw new NotFoundException('用户不存在');

    const page = pagination.page ?? 1;
    const pageSize = Math.min(pagination.pageSize ?? 20, 100);
    const where: { userId: string; direction?: string } = { userId };
    if (direction && ['push', 'pull', 'snapshot'].includes(direction)) {
      where.direction = direction;
    }

    const [list, total] = await this.prisma.$transaction([
      this.prisma.userSyncEvent.findMany({
        where,
        select: {
          id: true,
          direction: true,
          status: true,
          itemCount: true,
          syncedCount: true,
          failedCount: true,
          skippedCount: true,
          changedCount: true,
          deletedCount: true,
          bytesIn: true,
          bytesOut: true,
          durationMs: true,
          complete: true,
          types: true,
          ipAddress: true,
          userAgent: true,
          platform: true,
          deviceId: true,
          deviceModel: true,
          deviceName: true,
          manufacturer: true,
          operatingSystem: true,
          osVersion: true,
          nativeBuild: true,
          nativeVersion: true,
          bundleVersion: true,
          meta: true,
          createdAt: true,
        },
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.userSyncEvent.count({ where }),
    ]);

    return { list, total, page, pageSize };
  }

  async getUserPracticeRecords(userId: string, query: ListUserPracticeRecordsDto) {
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { id: true } });
    if (!user) throw new NotFoundException('用户不存在');

    if (query.source === 'writing' || query.source === 'reading' || query.source === 'dialogue') {
      return this.listUserActivityPracticeRecords(userId, query, query.source);
    }

    const page = query.page ?? 1;
    const pageSize = Math.min(query.pageSize ?? 20, 100);
    const records = await (this.prisma as any).practiceWarmupRecord.findMany({
      where: { userId },
      orderBy: [{ updatedAt: 'desc' }, { createdAt: 'desc' }],
      select: {
        id: true,
        topicId: true,
        packId: true,
        score: true,
        feedback: true,
        clientRunId: true,
        createdAt: true,
        updatedAt: true,
      },
    });

    const topicIds = [...new Set(records.map((record: any) => record.topicId).filter(Boolean))] as string[];
    const packIds = [...new Set(records.map((record: any) => record.packId).filter(Boolean))] as string[];
    const clientRunIds = [...new Set(records.map((record: any) => record.clientRunId).filter(Boolean))] as string[];
    const [topics, packs, runs] = await Promise.all([
      topicIds.length
        ? this.prisma.trainingTopic.findMany({
            where: { id: { in: topicIds } },
            select: { id: true, title: true, sceneId: true, scene: { select: { id: true, title: true } } },
          })
        : Promise.resolve([]),
      packIds.length
        ? this.prisma.scene.findMany({
            where: { id: { in: packIds } },
            select: { id: true, title: true },
          })
        : Promise.resolve([]),
      clientRunIds.length
        ? (this.prisma as any).userDailyPracticeRun.findMany({
            where: { userId, clientRunId: { in: clientRunIds } },
            select: { clientRunId: true, submissionStatus: true, date: true, mode: true, stats: true },
          })
        : Promise.resolve([]),
    ]);

    const topicMap = new Map(topics.map((topic) => [topic.id, topic]));
    const packMap = new Map(packs.map((pack) => [pack.id, pack.title]));
    const runMap = new Map<string, { clientRunId: string; submissionStatus: string; date: Date; mode: string; stats: Record<string, unknown> | null }>(
      (runs as Array<{ clientRunId: string; submissionStatus: string; date: Date; mode: string; stats: Record<string, unknown> | null }>).map((run) => [run.clientRunId, run]),
    );

    const keyword = query.keyword?.trim().toLowerCase();
    const enriched: Array<{
      id: string;
      topicId: string;
      topicTitle: string;
      packId: string | null;
      packTitle: string;
      score: number | null;
      feedback: string | null;
      clientRunId: string | null;
      createdAt: Date;
      updatedAt: Date;
      source: ReturnType<typeof classifyPracticeRecordSource>;
      runSubmissionStatus: string | null;
      runDate: Date | null;
      runMode: string | null;
      sync: ReturnType<typeof inspectPracticeRecordItems>;
      matchesContext: boolean;
    }> = [];

    const chunkSize = 100;
    for (let offset = 0; offset < records.length; offset += chunkSize) {
      const chunk = records.slice(offset, offset + chunkSize);
      const itemRows = chunk.length
        ? await (this.prisma as any).practiceWarmupRecord.findMany({
            where: { id: { in: chunk.map((record: any) => record.id) } },
            select: { id: true, items: true },
          })
        : [];
      const itemsById = new Map<string, any[]>(
        (itemRows as Array<{ id: string; items: unknown }>).map((row) => [row.id, Array.isArray(row.items) ? row.items : []]),
      );

      for (const record of chunk) {
        const items = itemsById.get(record.id) ?? [];
        const first = items[0] ?? {};
        const topic = topicMap.get(record.topicId);
        const packId = record.packId || first.packId || topic?.sceneId || null;
        const packTitle = (packId && packMap.get(packId)) || first.packTitle || topic?.scene?.title || '未归属学习包';
        const topicTitle = topic?.title || first.topicTitle || record.topicId || '未命名话题';
        const sync = inspectPracticeRecordItems(items);
        const run = record.clientRunId ? runMap.get(record.clientRunId) : null;
        const source = classifyPracticeRecordSource(record.clientRunId, run?.stats ?? null);
        const packKey = packId || `title:${packTitle}`;
        const matchesPack = !query.packId || packKey === query.packId || packId === query.packId;
        const matchesTopic = !query.topicId || record.topicId === query.topicId;
        const haystack = keyword
          ? [
              packTitle,
              topicTitle,
              record.feedback,
              ...items.flatMap((item: any) => [item.zh, item.answer, item.userAnswer, item.displayLabel, item.groupTitle]),
            ].filter(Boolean).join(' ').toLowerCase()
          : '';
        enriched.push({
          id: record.id,
          topicId: record.topicId,
          topicTitle,
          packId,
          packTitle,
          score: record.score,
          feedback: record.feedback,
          clientRunId: record.clientRunId,
          createdAt: record.createdAt,
          updatedAt: record.updatedAt,
          source,
          runSubmissionStatus: source === 'today' ? (run?.submissionStatus ?? null) : null,
          runDate: run?.date ?? null,
          runMode: source === 'today' ? (run?.mode ?? null) : null,
          sync,
          matchesContext: matchesPack && matchesTopic && (!keyword || haystack.includes(keyword)),
        });
      }
    }

    const contextFiltered = enriched.filter((record) => record.matchesContext);
    const sourceCounts = contextFiltered.reduce((acc, record) => {
      if (record.source === 'today') acc.todayCount += 1;
      else acc.topicCount += 1;
      return acc;
    }, { todayCount: 0, topicCount: 0 });

    const sourceScoped = query.source
      ? enriched.filter((record) => record.source === query.source)
      : enriched;

    const groupsMap = new Map<string, {
      packId: string | null;
      packTitle: string;
      recordCount: number;
      incompleteCount: number;
      topics: Map<string, { topicId: string; topicTitle: string; recordCount: number; incompleteCount: number }>;
    }>();
    for (const record of sourceScoped) {
      const packKey = record.packId || `title:${record.packTitle}`;
      const group = groupsMap.get(packKey) ?? {
        packId: record.packId,
        packTitle: record.packTitle,
        recordCount: 0,
        incompleteCount: 0,
        topics: new Map(),
      };
      group.recordCount += 1;
      if (record.sync.syncStatus !== 'synced') group.incompleteCount += 1;
      const topic = group.topics.get(record.topicId) ?? {
        topicId: record.topicId,
        topicTitle: record.topicTitle,
        recordCount: 0,
        incompleteCount: 0,
      };
      topic.recordCount += 1;
      if (record.sync.syncStatus !== 'synced') topic.incompleteCount += 1;
      group.topics.set(record.topicId, topic);
      groupsMap.set(packKey, group);
    }

    const filtered = sourceScoped.filter((record) => record.matchesContext);
    const pageRecords = filtered.slice((page - 1) * pageSize, page * pageSize);
    const pageIds = pageRecords.map((record) => record.id);
    const pageRows = pageIds.length
      ? await (this.prisma as any).practiceWarmupRecord.findMany({
          where: { id: { in: pageIds } },
        })
      : [];
    const pageRowMap = new Map((pageRows as Array<{ id: string; items: unknown }>).map((row) => [row.id, row]));

    const summary = filtered.reduce((acc, record) => {
      acc.recordCount += 1;
      acc.itemCount += record.sync.itemCount;
      acc.recordingCount += record.sync.recordingCount;
      acc.syncedRecordingCount += record.sync.syncedRecordingCount;
      acc.localRecordingCount += record.sync.localRecordingCount;
      acc.missingRecordingCount += record.sync.missingRecordingCount;
      if (record.sync.syncStatus !== 'synced') acc.incompleteCount += 1;
      return acc;
    }, {
      recordCount: 0,
      itemCount: 0,
      recordingCount: 0,
      syncedRecordingCount: 0,
      localRecordingCount: 0,
      missingRecordingCount: 0,
      incompleteCount: 0,
      todayCount: sourceCounts.todayCount,
      topicCount: sourceCounts.topicCount,
    });
    const activityCounts = await this.countUserActivityPracticeRecords(userId);

    return {
      groups: [...groupsMap.values()].map((group) => ({
        packId: group.packId,
        packTitle: group.packTitle,
        recordCount: group.recordCount,
        incompleteCount: group.incompleteCount,
        topics: [...group.topics.values()],
      })),
      summary: { ...summary, ...activityCounts },
      list: pageRecords.map((record) => {
        const row = pageRowMap.get(record.id);
        return {
          id: record.id,
          topicId: record.topicId,
          topicTitle: record.topicTitle,
          packId: record.packId,
          packTitle: record.packTitle,
          score: record.score,
          feedback: record.feedback,
          items: Array.isArray(row?.items) ? row.items : [],
          clientRunId: record.clientRunId,
          createdAt: record.createdAt,
          updatedAt: record.updatedAt,
          source: record.source,
          runSubmissionStatus: record.runSubmissionStatus,
          runDate: record.runDate,
          runMode: record.runMode,
          sync: record.sync,
        };
      }),
      total: filtered.length,
      page,
      pageSize,
    };
  }

  async getUserTopicSession(userId: string, sessionId: string) {
    const session = await this.prisma.topicSession.findFirst({
      where: { id: sessionId, userId },
      include: {
        topic: {
          select: {
            id: true,
            type: true,
            title: true,
            description: true,
            activityType: true,
            sceneId: true,
            promptEn: true,
            promptZh: true,
            difficulty: true,
            suggestedDurationSec: true,
            teachingMarkdown: true,
            metadata: true,
            contentConfig: true,
            scene: { select: { id: true, title: true } },
          },
        },
        submissions: { orderBy: { revision: 'desc' }, take: 1 },
      },
    });
    if (!session) throw new NotFoundException('练习记录不存在');
    return session;
  }

  async getUserPracticeSession(userId: string, sessionId: string) {
    const session = await this.prisma.practiceSession.findFirst({
      where: { id: sessionId, userId },
      include: {
        topic: { select: { id: true, title: true, sceneId: true, scene: { select: { id: true, title: true } } } },
        turns: { orderBy: { round: 'asc' } },
      },
    });
    if (!session) throw new NotFoundException('练习记录不存在');
    return session;
  }

  private async countUserActivityPracticeRecords(userId: string) {
    const [writingCount, readingCount, dialogueCount] = await Promise.all([
      this.prisma.topicSession.count({ where: { userId, topic: { activityType: 'writing' } } }),
      this.prisma.topicSession.count({ where: { userId, topic: { activityType: 'reading' } } }),
      this.prisma.practiceSession.count({ where: { userId } }),
    ]);
    return { writingCount, readingCount, dialogueCount };
  }

  private async summarizeWarmupPracticeSources(userId: string) {
    const records = await (this.prisma as any).practiceWarmupRecord.findMany({
      where: { userId },
      select: { clientRunId: true },
    });
    const clientRunIds = [...new Set(records.map((record: any) => record.clientRunId).filter(Boolean))] as string[];
    const runs = clientRunIds.length
      ? await (this.prisma as any).userDailyPracticeRun.findMany({
          where: { userId, clientRunId: { in: clientRunIds } },
          select: { clientRunId: true, stats: true },
        })
      : [];
    const runMap = new Map<string, Record<string, unknown> | null>(
      (runs as Array<{ clientRunId: string; stats: Record<string, unknown> | null }>).map((run) => [run.clientRunId, run.stats ?? null]),
    );
    return records.reduce((acc: { todayCount: number; topicCount: number }, record: { clientRunId: string | null }) => {
      const source = classifyPracticeRecordSource(record.clientRunId, record.clientRunId ? runMap.get(record.clientRunId) ?? null : null);
      if (source === 'today') acc.todayCount += 1;
      else acc.topicCount += 1;
      return acc;
    }, { todayCount: 0, topicCount: 0 });
  }

  private previewText(value: unknown): string {
    if (value == null) return '';
    if (typeof value === 'string') return value.trim();
    if (typeof value === 'number' || typeof value === 'boolean') return String(value);
    if (Array.isArray(value)) {
      for (const item of value) {
        const text = this.previewText(item);
        if (text) return text;
      }
      return '';
    }
    if (typeof value === 'object') {
      const record = value as Record<string, unknown>;
      return this.previewText(record.text ?? record.userResponse ?? record.answer ?? record.response ?? record.content ?? record.value ?? record.aText);
    }
    return '';
  }

  private previewTopicResponse(activityType: string, response: Record<string, unknown> | null | undefined) {
    if (!response) return '';
    if (activityType === 'reading') {
      const readingPreview = this.previewText(response.answers);
      if (readingPreview) return readingPreview;
    }
    return this.previewText(response.text)
      || this.previewText(response.turns)
      || this.previewText(response.answers)
      || '';
  }

  private async listUserActivityPracticeRecords(
    userId: string,
    query: ListUserPracticeRecordsDto,
    source: 'writing' | 'reading' | 'dialogue',
  ) {
    const page = query.page ?? 1;
    const pageSize = Math.min(query.pageSize ?? 20, 100);
    const keyword = query.keyword?.trim().toLowerCase();
    const [warmupCounts, activityCounts] = await Promise.all([
      this.summarizeWarmupPracticeSources(userId),
      this.countUserActivityPracticeRecords(userId),
    ]);

    const rawRecords = source === 'dialogue'
      ? await this.prisma.practiceSession.findMany({
          where: { userId },
          orderBy: [{ updatedAt: 'desc' }, { startedAt: 'desc' }],
          include: {
            topic: { select: { id: true, title: true, sceneId: true, scene: { select: { id: true, title: true } } } },
          },
        })
      : await this.prisma.topicSession.findMany({
          where: { userId, topic: { activityType: source } },
          orderBy: [{ updatedAt: 'desc' }, { startedAt: 'desc' }],
          include: {
            topic: { select: { id: true, title: true, activityType: true, sceneId: true, scene: { select: { id: true, title: true } } } },
            submissions: { orderBy: { revision: 'desc' }, take: 1, select: { response: true } },
          },
        });

    const enriched = rawRecords.map((session: any) => {
      const analysis = session.analysisResult as Record<string, unknown> | null;
      const packId = session.sceneId || session.topic?.sceneId || session.topic?.scene?.id || null;
      const packTitle = session.sceneSnapshot?.title || session.topic?.scene?.title || '未归属学习包';
      const topicTitle = session.topicSnapshot?.title || session.topic?.title || '未命名话题';
      const preview = source === 'dialogue'
        ? String(session.analysisResult?.summary ?? session.analysisError ?? `${session.turnCount ?? 0} 轮对话`)
        : this.previewTopicResponse(source, session.submissions?.[0]?.response as Record<string, unknown> | undefined)
          || this.previewText(analysis?.summary)
          || this.previewText(session.analysisError);
      const packKey = packId || `title:${packTitle}`;
      const matchesPack = !query.packId || packKey === query.packId || packId === query.packId;
      const matchesTopic = !query.topicId || session.topicId === query.topicId;
      const haystack = keyword
        ? [packTitle, topicTitle, preview, session.status, analysis?.summary].filter(Boolean).join(' ').toLowerCase()
        : '';
      return {
        id: session.id,
        topicId: session.topicId,
        topicTitle,
        packId,
        packTitle,
        score: typeof analysis?.overallScore === 'number' ? analysis.overallScore : null,
        feedback: typeof analysis?.summary === 'string' ? analysis.summary : session.analysisError ?? null,
        items: [],
        clientRunId: null,
        createdAt: session.startedAt ?? session.createdAt,
        updatedAt: session.updatedAt ?? session.analyzedAt ?? session.completedAt ?? session.startedAt,
        source,
        status: session.status,
        preview,
        runSubmissionStatus: session.status,
        runDate: null,
        runMode: null,
        sync: {
          itemCount: source === 'dialogue' ? (session.turnCount ?? 0) : 1,
          recordingCount: 0,
          syncedRecordingCount: 0,
          localRecordingCount: 0,
          missingRecordingCount: 0,
          syncStatus: 'synced' as const,
        },
        matchesContext: matchesPack && matchesTopic && (!keyword || haystack.includes(keyword)),
      };
    });

    const filtered = enriched.filter((record) => record.matchesContext);
    const groupsMap = new Map<string, {
      packId: string | null;
      packTitle: string;
      recordCount: number;
      incompleteCount: number;
      topics: Map<string, { topicId: string; topicTitle: string; recordCount: number; incompleteCount: number }>;
    }>();
    for (const record of enriched) {
      const packKey = record.packId || `title:${record.packTitle}`;
      const group = groupsMap.get(packKey) ?? {
        packId: record.packId,
        packTitle: record.packTitle,
        recordCount: 0,
        incompleteCount: 0,
        topics: new Map(),
      };
      group.recordCount += 1;
      const topic = group.topics.get(record.topicId) ?? {
        topicId: record.topicId,
        topicTitle: record.topicTitle,
        recordCount: 0,
        incompleteCount: 0,
      };
      topic.recordCount += 1;
      group.topics.set(record.topicId, topic);
      groupsMap.set(packKey, group);
    }

    const pageRecords = filtered.slice((page - 1) * pageSize, page * pageSize);
    return {
      groups: [...groupsMap.values()].map((group) => ({
        packId: group.packId,
        packTitle: group.packTitle,
        recordCount: group.recordCount,
        incompleteCount: group.incompleteCount,
        topics: [...group.topics.values()],
      })),
      summary: {
        recordCount: filtered.length,
        itemCount: filtered.reduce((sum, record) => sum + record.sync.itemCount, 0),
        recordingCount: 0,
        syncedRecordingCount: 0,
        localRecordingCount: 0,
        missingRecordingCount: 0,
        incompleteCount: 0,
        todayCount: warmupCounts.todayCount,
        topicCount: warmupCounts.topicCount,
        ...activityCounts,
      },
      list: pageRecords.map(({ matchesContext, ...record }) => record),
      total: filtered.length,
      page,
      pageSize,
    };
  }

  async getUserLearningNotebooks(userId: string, query: ListUserLearningNotebooksDto) {
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { id: true } });
    if (!user) throw new NotFoundException('用户不存在');

    const page = query.page ?? 1;
    const pageSize = Math.min(query.pageSize ?? 20, 100);
    const includeDeleted = query.includeDeleted !== false;
    const keyword = query.keyword?.trim();
    const where = {
      userId,
      ...(includeDeleted ? {} : { deletedAt: null }),
      ...(keyword ? { name: { contains: keyword, mode: 'insensitive' as const } } : {}),
    };

    const [notebooks, total] = await this.prisma.$transaction([
      this.prisma.learningNotebook.findMany({
        where,
        orderBy: [{ kind: 'asc' }, { sortOrder: 'asc' }, { createdAt: 'asc' }],
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.learningNotebook.count({ where }),
    ]);

    const notebookIds = notebooks.map((notebook) => notebook.id);
    const items = notebookIds.length
      ? await this.prisma.learningNotebookItem.findMany({
          where: {
            notebookId: { in: notebookIds },
            ...(includeDeleted ? {} : { deletedAt: null, expressionItem: { deletedAt: null } }),
          },
          select: {
            notebookId: true,
            deletedAt: true,
            expressionItem: { select: { type: true, deletedAt: true } },
          },
        })
      : [];

    const countsByNotebook = new Map<string, { total: number; word: number; chunk: number; pattern: number; deleted: number }>();
    for (const notebook of notebooks) {
      countsByNotebook.set(notebook.id, { total: 0, word: 0, chunk: 0, pattern: 0, deleted: 0 });
    }
    for (const item of items) {
      const counts = countsByNotebook.get(item.notebookId);
      if (!counts) continue;
      const deleted = Boolean(item.deletedAt || item.expressionItem.deletedAt);
      if (deleted) counts.deleted += 1;
      if (!includeDeleted && deleted) continue;
      counts.total += 1;
      if (item.expressionItem.type === 'word') counts.word += 1;
      else if (item.expressionItem.type === 'chunk') counts.chunk += 1;
      else counts.pattern += 1;
    }

    return {
      list: notebooks.map((notebook) => ({
        ...notebook,
        counts: countsByNotebook.get(notebook.id) ?? { total: 0, word: 0, chunk: 0, pattern: 0, deleted: 0 },
      })),
      total,
      page,
      pageSize,
    };
  }

  async getUserLearningNotebookItems(
    userId: string,
    notebookId: string,
    query: ListUserLearningNotebookItemsDto,
  ) {
    const notebook = await this.prisma.learningNotebook.findFirst({
      where: { id: notebookId, userId },
      select: { id: true, name: true, kind: true, deletedAt: true },
    });
    if (!notebook) throw new NotFoundException('学习本不存在');

    const page = query.page ?? 1;
    const pageSize = Math.min(query.pageSize ?? 20, 100);
    const includeDeleted = query.includeDeleted !== false;
    const keyword = query.keyword?.trim();
    const typeFilter =
      query.type === 'word' || query.type === 'chunk'
        ? { type: query.type }
        : query.type === 'pattern'
          ? { type: { notIn: [ExpressionType.word, ExpressionType.chunk] } }
          : {};

    const where = {
      notebookId,
      ...(includeDeleted ? {} : { deletedAt: null }),
      expressionItem: {
        userId,
        ...(includeDeleted ? {} : { deletedAt: null }),
        ...typeFilter,
        ...(keyword
          ? {
              OR: [
                { original: { contains: keyword, mode: 'insensitive' as const } },
                { corrected: { contains: keyword, mode: 'insensitive' as const } },
                { chunkText: { contains: keyword, mode: 'insensitive' as const } },
                { sceneName: { contains: keyword, mode: 'insensitive' as const } },
              ],
            }
          : {}),
      },
    };

    const [rows, total] = await this.prisma.$transaction([
      this.prisma.learningNotebookItem.findMany({
        where,
        include: {
          expressionItem: {
            select: {
              id: true,
              type: true,
              original: true,
              corrected: true,
              chunkText: true,
              sceneName: true,
              sourceType: true,
              sourceId: true,
              createdAt: true,
              updatedAt: true,
              deletedAt: true,
            },
          },
        },
        orderBy: { updatedAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.learningNotebookItem.count({ where }),
    ]);

    return {
      notebook,
      list: rows.map((row) => ({
        id: row.id,
        notebookId: row.notebookId,
        expressionItemId: row.expressionItemId,
        masteryStatus: row.masteryStatus,
        reviewCount: row.reviewCount,
        intervalDays: row.intervalDays,
        lastReviewedAt: row.lastReviewedAt,
        nextReviewAt: row.nextReviewAt,
        version: row.version,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
        deletedAt: row.deletedAt,
        expression: row.expressionItem,
      })),
      total,
      page,
      pageSize,
    };
  }

  async updateUserOtaTest(userId: string, dto: UpdateUserOtaTestDto) {
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { id: true } });
    if (!user) {
      throw new NotFoundException('用户不存在');
    }

    const data = {
      enabled: dto.enabled ?? false,
      channel: dto.channel || 'production',
      platform: dto.platform || null,
      targetReleaseLine: dto.targetReleaseLine?.trim() || null,
      targetVersion: dto.targetVersion?.trim() || null,
      notes: dto.notes?.trim() || null,
    };

    return this.prisma.mobileOtaTester.upsert({
      where: { userId },
      create: { userId, ...data },
      update: data,
    });
  }

  // ─── 会员管理 ──────────────────────────────────────────────

  async listMembers(pagination: PaginationDto) {
    const { page = 1, pageSize = 20, keyword } = pagination;
    const skip = (page - 1) * pageSize;

    const where: Record<string, unknown> = {};
    if (keyword) {
      where.user = {
        OR: [
          { email: { contains: keyword, mode: 'insensitive' } },
          { name: { contains: keyword, mode: 'insensitive' } },
        ],
      };
    }

    const [list, total] = await this.prisma.$transaction([
      this.prisma.userMembership.findMany({
        where,
        include: {
          user: {
            select: { id: true, email: true, name: true, username: true },
          },
          plan: { select: { id: true, name: true, level: true } },
          order: { select: { billingCycle: true, paymentMethod: true, paidAt: true, amount: true } },
        },
        orderBy: { createdAt: 'desc' },
        skip,
        take: pageSize,
      }),
      this.prisma.userMembership.count({ where }),
    ]);

    return toPageResult(list, total, pagination);
  }

  async getMemberDetail(userId: string) {
    const membership = await this.prisma.userMembership.findUnique({
      where: { userId },
      include: {
        user: {
          select: { id: true, email: true, name: true, username: true },
        },
        plan: true,
        order: { select: { billingCycle: true, paymentMethod: true, paidAt: true, amount: true } },
      },
    });

    if (!membership) {
      throw new NotFoundException('该用户暂无会员记录');
    }

    const [orders, purchases] = await Promise.all([
      this.prisma.order.findMany({
        where: { userId },
        orderBy: { createdAt: 'desc' },
        take: 20,
      }),
      this.prisma.membershipPurchase.findMany({
        where: { userId },
        orderBy: { purchasedAt: 'desc' },
        take: 20,
      }),
    ]);

    return { ...membership, orders, purchases };
  }

  async updateMembership(userId: string, dto: UpdateMembershipDto) {
    const expiredAt = new Date(dto.expiredAt);
    const now = new Date();
    if (!Number.isFinite(expiredAt.getTime()) || expiredAt <= now) {
      throw new BadRequestException('到期时间必须晚于当前时间');
    }
    return this.prisma.$transaction(async (tx) => {
      const user = await tx.user.findUnique({ where: { id: userId }, select: { id: true } });
      if (!user) throw new NotFoundException('用户不存在');
      const plan = await tx.membershipPlan.findUnique({ where: { id: dto.planId } });
      if (!plan || plan.level === 'free') throw new BadRequestException('请选择有效的会员套餐');
      const existing = await tx.userMembership.findUnique({ where: { userId } });
      const data = { planId: plan.id, expiredAt, status: 'active' as const, cancelledAt: null,
        startedAt: existing?.status === 'active' && existing.expiredAt > now ? existing.startedAt : now };
      return tx.userMembership.upsert({ where: { userId }, create: { userId, ...data }, update: data });
    });
  }

  async cancelMembership(userId: string) {
    const membership = await this.prisma.userMembership.findUnique({
      where: { userId },
    });

    if (!membership) {
      throw new NotFoundException('该用户暂无会员记录');
    }

    return this.prisma.userMembership.update({
      where: { userId },
      data: {
        status: 'cancelled',
        cancelledAt: new Date(),
      },
    });
  }

  // ─── 订单/账单管理 ──────────────────────────────────────────

  async listOrders(pagination: PaginationDto & { status?: string }) {
    const { page = 1, pageSize = 20, keyword, status } = pagination;
    const skip = (page - 1) * pageSize;

    const where: Record<string, unknown> = {};
    if (status) {
      where.status = status;
    }
    if (keyword) {
      where.OR = [
        { orderNo: { contains: keyword } },
        { user: { email: { contains: keyword, mode: 'insensitive' } } },
      ];
    }

    const [list, total] = await this.prisma.$transaction([
      this.prisma.order.findMany({
        where,
        include: {
          user: {
            select: { id: true, email: true, name: true },
          },
          plan: { select: { id: true, name: true, level: true } },
        },
        orderBy: { createdAt: 'desc' },
        skip,
        take: pageSize,
      }),
      this.prisma.order.count({ where }),
    ]);

    return toPageResult(list, total, pagination);
  }

  async getOrderStats() {
    const [total, totalAmount, paidOrders] = await this.prisma.$transaction([
      this.prisma.order.count(),
      this.prisma.order.aggregate({
        _sum: { amount: true },
        where: { status: 'paid' },
      }),
      this.prisma.order.count({ where: { status: 'paid' } }),
    ]);

    const recentOrders = await this.prisma.order.findMany({
      take: 10,
      orderBy: { createdAt: 'desc' },
      include: {
        user: { select: { id: true, email: true, name: true } },
        plan: { select: { name: true } },
      },
    });

    return {
      totalOrders: total,
      paidOrders,
      totalRevenue: totalAmount._sum.amount || 0,
      recentOrders,
    };
  }

  // ─── RevenueCat 订阅查询 ─────────────────────────────────

  async listRCSubscribers(params: { page: number; pageSize: number }) {
    const page = Math.max(1, params.page || 1);
    const pageSize = Math.min(50, Math.max(1, params.pageSize || 20));
    const where = { rcCustomerId: { not: null } };
    const [rows, total] = await Promise.all([
      this.prisma.userMembership.findMany({
        where,
        include: { user: { select: { id: true, name: true, email: true } } },
        orderBy: { updatedAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.userMembership.count({ where }),
    ]);
    const list = await Promise.all(rows.map(async (row) => {
      const detail = await this.revenueCatService.getSubscriberDetail(row.rcCustomerId || row.userId);
      const current = detail?.subscriptions.find((item) => item.givesAccess) ?? detail?.subscriptions[0] ?? null;
      return {
        userId: row.user.id,
        aliasIds: [] as string[],
        name: row.user.name,
        localEmail: row.user.email,
        email: row.user.email,
        subscription: {
          storeProductId: current?.storeProductId || row.rcProductId,
          productId: current?.productId ?? row.rcProductId,
          entitlementKeys: current?.entitlementKeys ?? [],
          status: current?.status ?? row.status,
          givesAccess: current?.givesAccess ?? row.status === 'active',
          autoRenewalStatus: current?.autoRenewalStatus ?? (row.autoRenew ? 'will_renew' : 'will_not_renew'),
          environment: current?.environment ?? null,
          currentPeriodEndsAt: current?.currentPeriodEndsAt ?? row.expiredAt.toISOString(),
          store: current?.store ?? 'app_store',
          pendingProductStoreId: current?.pendingProductStoreId ?? row.pendingProductId,
        },
      };
    }));
    return { list, total };
  }

  async getRCSubscriberDetail(userId: string) {
    const membership = await this.prisma.userMembership.findFirst({
      where: { OR: [{ userId }, { rcCustomerId: userId }] },
      include: { user: { select: { id: true, name: true, email: true } } },
    });
    const detail = await this.revenueCatService.getSubscriberDetail(membership?.rcCustomerId || userId);
    if (!detail && !membership) {
      throw new NotFoundException('RevenueCat 用户未找到或 API 未配置');
    }
    return {
      ...(detail ?? {
        userId,
        projectId: null,
        firstSeenAt: null,
        lastSeenAt: null,
        country: null,
        platform: null,
        platformVersion: null,
        appVersion: null,
        email: null,
        activeEntitlements: [],
        subscriptions: [],
      }),
      userId: membership?.user.id ?? detail?.userId ?? userId,
      name: membership?.user.name ?? null,
      localEmail: membership?.user.email ?? null,
      email: membership?.user.email ?? detail?.email ?? null,
    };
  }

  // ─── AI 用量查询 ──────────────────────────────────────────

  /** 获取单个用户的 AI 用量明细 */
  async getUserAiUsage(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, name: true, email: true, role: true },
    });
    if (!user) throw new NotFoundException('用户不存在');

    // 近 30 天每日用量
    const thirtyDaysAgo = new Date();
    thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);
    thirtyDaysAgo.setHours(0, 0, 0, 0);

    const dailyUsages = await this.prisma.aiUsageDaily.findMany({
      where: { userId, date: { gte: thirtyDaysAgo } },
      orderBy: { date: 'desc' },
    });

    // 总计
    const totals = dailyUsages.reduce(
      (acc, d) => ({
        dialogue: acc.dialogue + d.dialogue,
        summary: acc.summary + d.summary,
        tokens: acc.tokens + d.tokens,
      }),
      { dialogue: 0, summary: 0, tokens: 0 },
    );

    return {
      user,
      totals,
      dailyUsages: dailyUsages.map((d) => ({
        date: d.date.toISOString().slice(0, 10),
        dialogue: d.dialogue,
        summary: d.summary,
        tokens: d.tokens,
      })),
    };
  }

  /** 获取全局 AI 用量统计 */
  async getAiUsageStats() {
    const now = new Date();
    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const thirtyDaysAgo = new Date(todayStart.getTime() - 30 * 24 * 60 * 60 * 1000);
    const sevenDaysAgo = new Date(todayStart.getTime() - 7 * 24 * 60 * 60 * 1000);

    const [
      dailyUsages30d,
      cachedWordCount,
      totalUsers,
    ] = await Promise.all([
      this.prisma.aiUsageDaily.findMany({
        where: { date: { gte: thirtyDaysAgo } },
        orderBy: { date: 'asc' },
      }),
      this.prisma.dictionaryEntry.count(),
      this.prisma.user.count(),
    ]);

    // 按天聚合
    const dailyMap = new Map<string, { dialogue: number; summary: number; tokens: number }>();
    for (const d of dailyUsages30d) {
      const key = d.date.toISOString().slice(0, 10);
      const entry = dailyMap.get(key) || { dialogue: 0, summary: 0, tokens: 0 };
      entry.dialogue += d.dialogue;
      entry.summary += d.summary;
      entry.tokens += d.tokens;
      dailyMap.set(key, entry);
    }

    // 近 7 天 / 近 30 天 合计
    let weekDialogue = 0, weekSummary = 0, weekTokens = 0;
    let monthDialogue = 0, monthSummary = 0, monthTokens = 0;

    for (const d of dailyUsages30d) {
      monthDialogue += d.dialogue;
      monthSummary += d.summary;
      monthTokens += d.tokens;
      if (d.date >= sevenDaysAgo) {
        weekDialogue += d.dialogue;
        weekSummary += d.summary;
        weekTokens += d.tokens;
      }
    }

    // 今日用量
    const todayUsages = dailyUsages30d.filter(
      (d) => d.date.getTime() >= todayStart.getTime(),
    );
    const todayDialogue = todayUsages.reduce((s, d) => s + d.dialogue, 0);
    const todaySummary = todayUsages.reduce((s, d) => s + d.summary, 0);
    const todayTokens = todayUsages.reduce((s, d) => s + d.tokens, 0);

    // Top 用户（近 30 天）
    const topUsers = await this.prisma.aiUsageDaily.groupBy({
      by: ['userId'],
      where: { date: { gte: thirtyDaysAgo } },
      _sum: { dialogue: true, summary: true, tokens: true },
      orderBy: { _sum: { tokens: 'desc' } },
      take: 20,
    });

    // 查 top 用户的名称
    const topUserIds = topUsers.map((u) => u.userId);
    const topUserProfiles = await this.prisma.user.findMany({
      where: { id: { in: topUserIds } },
      select: { id: true, name: true, email: true },
    });
    const profileMap = new Map(topUserProfiles.map((p) => [p.id, p]));

    const topUserList = topUsers.map((u) => {
      const p = profileMap.get(u.userId);
      return {
        userId: u.userId,
        name: p?.name || 'Unknown',
        email: p?.email || '',
        dialogue: u._sum.dialogue || 0,
        summary: u._sum.summary || 0,
        tokens: u._sum.tokens || 0,
      };
    });

    // 每日趋势（近 30 天）
    const trend: Array<{ date: string; dialogue: number; summary: number; tokens: number }> = [];
    for (let i = 29; i >= 0; i--) {
      const d = new Date(todayStart.getTime() - i * 24 * 60 * 60 * 1000);
      const key = d.toISOString().slice(0, 10);
      const entry = dailyMap.get(key) || { dialogue: 0, summary: 0, tokens: 0 };
      trend.push({ date: key, ...entry });
    }

    return {
      overview: {
        todayDialogue,
        todaySummary,
        todayTokens,
        weekDialogue,
        weekSummary,
        weekTokens,
        monthDialogue,
        monthSummary,
        monthTokens,
        totalCachedWords: cachedWordCount,
        totalUsers,
      },
      trend,
      topUsers: topUserList,
    };
  }
}
