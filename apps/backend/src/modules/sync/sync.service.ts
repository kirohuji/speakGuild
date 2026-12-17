import { applyNotebookMutation } from './notebook-sync';
import { Injectable, Logger, Optional } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import AdmZip = require('adm-zip');
import { PrismaService } from '../../common/prisma/prisma.service';
import { hasContentText, keepRicher, looksLikeContentSnapshot, mergeContentSnapshots } from '../../common/content-snapshot';
import { PointsService } from '../points/points.service';
import { ContentExperienceService } from '../content-experiences/content-experience.service';
import { DailyPracticeService } from '../practice-ai/daily-practice.service';

interface OutboxItem {
  id?: string;
  entityType: string;
  entityId: string;
  operation: string;
  payload: any;
  clientMutationId?: string;
}

export type SyncEventDirection = 'push' | 'pull' | 'snapshot'

export type RecordSyncEventInput = {
  userId: string
  direction: SyncEventDirection
  status?: string
  itemCount?: number
  syncedCount?: number | null
  failedCount?: number | null
  skippedCount?: number | null
  changedCount?: number | null
  deletedCount?: number | null
  bytesIn?: number | null
  bytesOut?: number | null
  durationMs?: number | null
  complete?: boolean | null
  types?: string[]
  ipAddress?: string | null
  userAgent?: string | null
  meta?: Record<string, unknown> | null
}

@Injectable()
export class SyncService {
  private readonly logger = new Logger(SyncService.name)

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly pointsService?: PointsService,
    @Optional() private readonly contentExperiences?: ContentExperienceService,
    @Optional() private readonly dailyPractice?: DailyPracticeService,
  ) {}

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
      })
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
      })
    } catch (error) {
      this.logger.warn(`recordSyncEvent failed: ${(error as Error)?.message || error}`)
    }
  }

  countPullRows(payload: { changed?: Record<string, unknown>; deleted?: Record<string, unknown> }): {
    changedCount: number
    deletedCount: number
  } {
    const countMap = (map?: Record<string, unknown>): number =>
      Object.values(map ?? {}).reduce<number>((sum, value) => sum + (Array.isArray(value) ? value.length : 0), 0)
    return {
      changedCount: countMap(payload.changed),
      deletedCount: countMap(payload.deleted),
    }
  }

  private expressionSourceFields(payload: any, existingSnapshot?: unknown) {
    const incoming = payload?.sourceSnapshot;
    return {
      ...(payload?.sourceType !== undefined ? { sourceType: payload.sourceType || null } : {}),
      ...(payload?.sourceId !== undefined ? { sourceId: payload.sourceId || null } : {}),
      ...(incoming && typeof incoming === 'object'
        ? { sourceSnapshot: mergeContentSnapshots(existingSnapshot, incoming) as Prisma.InputJsonValue }
        : {}),
    };
  }

  private wordMeaning(payload: any) {
    const snapshot = payload?.sourceSnapshot;
    const snapshotMeaning = snapshot && typeof snapshot === 'object' ? snapshot.meaning : undefined;
    const value = payload?.meaning ?? payload?.chunkText ?? snapshotMeaning;
    return hasContentText(value) ? value.trim() : '';
  }

  // ══════════════════════════════════════════════════
  // PUSH: 批量处理客户端离线变更
  // ══════════════════════════════════════════════════

  async push(userId: string, items: OutboxItem[]) {
    const results: {
      clientMutationId?: string;
      status: 'synced' | 'failed' | 'skipped';
      error?: string;
      remoteId?: string;
      remoteItem?: any;
    }[] = [];

    for (const item of items) {
      try {
        const result = await this.pushItem(userId, item);
        results.push({
          clientMutationId: item.clientMutationId,
          status: result.handled ? 'synced' : 'skipped',
          remoteId: result.remoteId,
          remoteItem: result.remoteItem,
        });
      } catch (error: any) {
        results.push({
          clientMutationId: item.clientMutationId,
          status: 'failed',
          error: error?.message ?? 'Unknown error',
        });
      }
    }

    return { results };
  }

  private async pushItem(
    userId: string,
    item: OutboxItem,
  ): Promise<{ handled: boolean; remoteId?: string; remoteItem?: any }> {
    const { entityType, entityId, operation, payload } = item;

    if (entityType === 'notebook' || entityType === 'notebook_item') {
      return this.prisma.$transaction(tx => applyNotebookMutation(tx, userId, item), {
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
      });
    }

    // ---- 学习单元 ----
    if (entityType === 'my_unit') {
      if (operation === 'create') {
        const scene = await this.prisma.scene.findUnique({
          where: { id: entityId },
          select: { id: true },
        });
        if (!scene) {
          return { handled: true };
        }

        await this.prisma.userSceneProgress.upsert({
          where: { userId_sceneId: { userId, sceneId: entityId } },
          create: {
            userId,
            sceneId: entityId,
            vocabLearned: 0,
            chunkMastered: 0,
            completedPracticeCount: 0,
            completedScriptCount: 0,
            readiness: 0,
            mastery: 0,
          },
          update: {},
        });
        return { handled: true };
      }
      if (operation === 'delete') {
        await this.prisma.userSceneProgress.deleteMany({
          where: { userId, sceneId: entityId },
        });
        return { handled: true };
      }
      if (operation === 'complete') {
        await this.prisma.userSceneProgress.upsert({
          where: { userId_sceneId: { userId, sceneId: entityId } },
          create: { userId, sceneId: entityId, readiness: 100, mastery: 100 },
          update: { readiness: 100, mastery: 100 },
        });
        return { handled: true };
      }
    }

    // ---- 生词本 ----
    if (entityType === 'word_entry') {
      const word = payload?.word ?? entityId;

      if (operation === 'create') {
        const existing = await this.prisma.expressionItem.findFirst({
          where: { userId, type: 'word', original: word },
          select: { id: true, sourceSnapshot: true },
        });
        const meaning = this.wordMeaning(payload);
        const created = existing
          ? await this.prisma.expressionItem.update({
              where: { id: existing.id },
              data: {
                deletedAt: null,
                ...(meaning ? { chunkText: meaning } : {}),
                ...this.expressionSourceFields(payload, existing.sourceSnapshot),
              },
            })
          : await this.prisma.expressionItem.create({
              data: { userId, type: 'word', original: word, chunkText: meaning, ...this.expressionSourceFields(payload) },
            });
        await this.setExpressionNotebooks(userId, created.id, payload?.notebookIds);
        return { handled: true, remoteId: created.id, remoteItem: created };
      }
      throw new Error(`Unsupported word_entry operation: ${operation}`);
    }

    // ---- 句块 ----
    if (entityType === 'chunk_entry') {
      const text = payload?.chunkText ?? payload?.original ?? entityId;

      if (operation === 'create') {
        const existing = await this.prisma.expressionItem.findFirst({
          where: { userId, type: 'chunk', chunkText: text },
          select: { id: true, sourceSnapshot: true },
        });
        const created = existing
          ? await this.prisma.expressionItem.update({
              where: { id: existing.id },
              data: {
                deletedAt: null,
                ...(hasContentText(payload?.original) ? { original: payload.original } : {}),
                sceneName: payload?.sceneName,
                ...this.expressionSourceFields(payload, existing.sourceSnapshot),
              },
            })
          : await this.prisma.expressionItem.create({
              data: {
                userId,
                type: 'chunk',
                original: payload?.original ?? '',
                chunkText: text,
                sceneName: payload?.sceneName,
                ...this.expressionSourceFields(payload),
              },
            });
        await this.setExpressionNotebooks(userId, created.id, payload?.notebookIds);
        return { handled: true, remoteId: created.id, remoteItem: created };
      }
      throw new Error(`Unsupported chunk_entry operation: ${operation}`);
    }

    // ---- 句型 ----
    if (entityType === 'pattern_entry') {
      const pattern = payload?.pattern ?? entityId;

      if (operation === 'create') {
        const existing = await this.prisma.expressionItem.findFirst({
          where: { userId, type: 'scene_phrase', chunkText: pattern },
          select: { id: true, sourceSnapshot: true },
        });
        const created = existing
          ? await this.prisma.expressionItem.update({
              where: { id: existing.id },
              data: {
                deletedAt: null,
                ...(hasContentText(payload?.meaning) ? { original: payload.meaning } : {}),
                ...(hasContentText(payload?.example) ? { corrected: payload.example } : {}),
                sceneName: payload?.sceneName,
                ...this.expressionSourceFields(payload, existing.sourceSnapshot),
              },
            })
          : await this.prisma.expressionItem.create({
              data: {
                userId,
                type: 'scene_phrase',
                original: payload?.meaning ?? '',
                chunkText: pattern,
                corrected: payload?.example ?? pattern,
                sceneName: payload?.sceneName,
                ...this.expressionSourceFields(payload),
              },
            });
        await this.setExpressionNotebooks(userId, created.id, payload?.notebookIds);
        return { handled: true, remoteId: created.id, remoteItem: created };
      }
      throw new Error(`Unsupported pattern_entry operation: ${operation}`);
    }

    // ---- 练习会话 ----
    if (entityType === 'practice_session') {
      if (operation === 'create') {
        const topicId = payload?.topicId ?? entityId;
        const topic = await this.prisma.trainingTopic.findUnique({
          where: { id: topicId },
          include: {
            scene: true,
            activeChunks: { include: { chunk: true } },
            topicVocabs: { include: { vocab: true } },
            topicPatterns: { include: { pattern: true } },
          },
        });
        if (!topic) return { handled: false };

        const created = await this.prisma.practiceSession.create({
          data: {
            userId,
            topicId: topic.id,
            sceneId: topic.sceneId,
            status: 'active',
            topicSnapshot: {
              id: topic.id,
              title: topic.title,
              description: topic.description,
              difficulty: topic.difficulty,
              suggestedDurationSec: topic.suggestedDurationSec,
            },
            sceneSnapshot: {
              id: topic.scene.id,
              title: topic.scene.title,
              location: topic.scene.location,
            },
            objectivesSnapshot: [],
            chunksSnapshot: topic.activeChunks.map((tc) => ({
              id: tc.chunk.id,
              text: tc.chunk.text,
              meaning: tc.chunk.meaning,
            })),
            vocabSnapshot: topic.topicVocabs.map((tv) => ({
              id: tv.vocab.id,
              word: tv.vocab.word,
              meaning: tv.vocab.meaning,
            })),
            sentencePatternsSnapshot: topic.topicPatterns.map((tp) => ({
              id: tp.pattern.id,
              pattern: tp.pattern.pattern,
              meaning: tp.pattern.meaning,
            })),
            turnCount: 0,
          },
          select: { id: true },
        });
        return { handled: true, remoteId: created.id };
      }
      if (operation === 'update' && payload?.status === 'completed') {
        await this.prisma.practiceSession.updateMany({
          where: { id: entityId, userId },
          data: {
            status: 'completed',
            completedAt: new Date(),
          },
        });
        return { handled: true };
      }
    }

    // ---- 练习轮次 ----
    if (entityType === 'practice_turn') {
      if (operation === 'create') {
        const data = (payload?.data ?? payload) as any;
        const sessionId = data?.sessionId ?? payload?.sessionId;
        if (!sessionId) return { handled: false };

        // 检查 session 是否存在
        const session = await this.prisma.practiceSession.findFirst({
          where: { id: sessionId, userId },
          select: { id: true },
        });
        if (!session) return { handled: false };

        const lastTurn = await this.prisma.practiceTurn.findFirst({
          where: { sessionId },
          orderBy: { round: 'desc' },
          select: { round: true },
        });
        const nextRound = (lastTurn?.round ?? 0) + 1;

        const created = await this.prisma.practiceTurn.create({
          data: {
            sessionId,
            round: data?.round ?? nextRound,
            npcText: data?.npcText ?? '',
            userText: data?.userText ?? '',
            userAudioUrl: data?.userAudioUrl,
            inputNodeId: data?.inputNodeId,
            tags: data?.tags ?? [],
            judgement: data?.judgement ?? null,
            objectivesCompleted: data?.objectivesCompleted ?? [],
            chunksUsed: data?.chunksUsed ?? [],
          },
          select: { id: true },
        });

        await this.prisma.practiceSession.update({
          where: { id: sessionId },
          data: { turnCount: { increment: 1 } },
        });

        return { handled: true, remoteId: created.id };
      }
    }

    // warmup_records 已统一走 daily-practice/complete（前端不再通过 /sync/push 推送）。
    // 旧的 bare push handler 已删除，避免与 complete 路径重复创建 practiceWarmupRecord。

    // ---- 阅读/写作提交（TopicSession + TrainingTopicSubmission） ----
    if (entityType === 'topic_submission') {
      if (operation === 'create') {
        const data = payload as any;
        const sessionId = data?.sessionId;
        if (!sessionId) return { handled: false };

        // verify session belongs to user
        const session = await this.prisma.topicSession.findFirst({
          where: { id: sessionId, userId },
          select: { id: true, topicId: true },
        });
        if (!session) return { handled: false };

        const created = await (this.prisma as any).trainingTopicSubmission.create({
          data: {
            userId,
            topicId: session.topicId,
            sessionId,
            revision: data?.revision ?? 1,
            status: data?.status ?? 'submitted',
            response: data?.response ?? {},
          },
          select: { id: true },
        });
        return { handled: true, remoteId: created.id };
      }
    }

    if (entityType === 'topic_session') {
      if (operation === 'create') {
        const data = payload as any;
        const topic = await this.prisma.trainingTopic.findUnique({
          where: { id: data?.topicId ?? entityId },
          select: { id: true, sceneId: true },
        });
        if (!topic) return { handled: false };

        const created = await this.prisma.topicSession.create({
          data: {
            userId,
            topicId: topic.id,
            sceneId: topic.sceneId,
            status: data?.status ?? 'active',
            startedAt: data?.startedAt ? new Date(data.startedAt) : undefined,
            completedAt: data?.completedAt ? new Date(data.completedAt) : undefined,
          },
          select: { id: true },
        });
        return { handled: true, remoteId: created.id };
      }
      if (operation === 'complete') {
        await this.prisma.topicSession.updateMany({
          where: { id: entityId, userId },
          data: { status: 'completed', completedAt: new Date() },
        });
        return { handled: true };
      }
    }

    // ---- 签到 ----
    if (entityType === 'check_in') {
      if (!this.pointsService) return { handled: false };
      const timeZone = payload?.timeZone || 'UTC';
      const result = await this.pointsService.checkIn(userId, timeZone, {
        ownerId: payload?.ownerId,
        date: payload?.date,
        occurredAt: payload?.occurredAt,
        timeZone: payload?.timeZone,
        clientMutationId: item.clientMutationId,
      });
      return { handled: true, remoteItem: result };
    }

    // ---- 小说阅读进度 ----
    if (entityType === 'novel_progress' && operation === 'update') {
      if (!this.contentExperiences) return { handled: false };
      const progress = await this.contentExperiences.saveNovelProgress(userId, entityId, {
        locator: payload?.locator ?? {},
        percentage: Number(payload?.percentage ?? 0),
      });
      return { handled: true, remoteId: progress.id, remoteItem: progress };
    }

    // ---- 学习时长活动 ----
    if (entityType === 'learning_activity') {
      if (!this.dailyPractice) return { handled: false };
      const result = await this.dailyPractice.recordActivity(userId, payload ?? {});
      if ((result as any)?.accepted === false) {
        throw new Error('学习时长未被接受');
      }
      return { handled: true, remoteItem: result };
    }

    // recording 暂不处理（走客户端单个上传 API）
    return { handled: false };
  }

  private async setExpressionNotebooks(
    userId: string,
    expressionItemId: string,
    requestedNotebookIds: unknown,
  ) {
    if (!Array.isArray(requestedNotebookIds)) {
      throw new Error('notebookIds is required for expression sync');
    }
    let notebookIds = [...new Set(requestedNotebookIds.map(String))];
    if (notebookIds.length === 0) {
      let uncategorized = await this.prisma.learningNotebook.findFirst({
        where: { userId, kind: 'uncategorized', deletedAt: null },
      });
      if (!uncategorized) {
        uncategorized = await this.prisma.learningNotebook.create({
          data: {
            userId,
            name: '未分类',
            kind: 'uncategorized',
            color: 'slate',
            sortOrder: -1,
          },
        });
      }
      notebookIds = [uncategorized.id];
    }
    const owned = await this.prisma.learningNotebook.count({
      where: { id: { in: notebookIds }, userId, deletedAt: null },
    });
    if (owned !== notebookIds.length) throw new Error('Invalid notebookIds');
    await Promise.all(notebookIds.map((notebookId) => this.prisma.learningNotebookItem.upsert({
      where: { notebookId_expressionItemId: { notebookId, expressionItemId } },
      create: { notebookId, expressionItemId },
      update: { deletedAt: null, version: { increment: 1 } },
    })));
  }

  // ══════════════════════════════════════════════════
  // PULL: 增量拉取用户数据（分页，每种类型每页最多 100 条）
  // ══════════════════════════════════════════════════

  private static readonly PULL_PAGE_SIZE = 100;

  async pull(userId: string, cursors: Record<string, string>, types?: string[], compact = false) {
    // types 为空 = 拉取全部类型；否则只拉取指定的类型（如生词本/今日任务各自的同步按钮）
    const want = (t: string) => !types || types.length === 0 || types.includes(t);
    const [expressionTime, expressionId = ''] = (cursors.expressionItems ?? '').split('|');
    const sinceExpression = expressionTime ? new Date(expressionTime) : new Date(0);
    const [sceneProgressesTime, sceneProgressesId = ''] = (cursors.sceneProgresses ?? '').split('|');
    const sinceSceneProgress = sceneProgressesTime ? new Date(sceneProgressesTime) : new Date(0);
    const [chunkProgressesTime, chunkProgressesId = ''] = (cursors.chunkProgresses ?? '').split('|');
    const sinceChunkProgress = chunkProgressesTime ? new Date(chunkProgressesTime) : new Date(0);
    const [practiceSessionsTime, practiceSessionsId = ''] = (cursors.practiceSessions ?? '').split('|');
    const sincePracticeSession = practiceSessionsTime ? new Date(practiceSessionsTime) : new Date(0);
    const [practiceWarmupRecordsTime, practiceWarmupRecordsId = ''] = (cursors.practiceWarmupRecords ?? '').split('|');
    const sinceWarmupRecord = practiceWarmupRecordsTime ? new Date(practiceWarmupRecordsTime) : new Date(0);
    const [runTime, runId = ''] = (cursors.dailyPracticeRuns ?? '').split('|');
    const sinceDailyPracticeRun = runTime ? new Date(runTime) : new Date(0);
    const [topicSessionsTime, topicSessionsId = ''] = (cursors.topicSessions ?? '').split('|');
    const sinceTopicSession = topicSessionsTime ? new Date(topicSessionsTime) : new Date(0);
    const [deletedExpressionTime, deletedExpressionId = ''] = (cursors.deletedExpressionItems ?? '').split('|');
    const sinceDeletedExpression = deletedExpressionTime ? new Date(deletedExpressionTime) : new Date(0);
    const [notebookTime, notebookId = ''] = (cursors.learningNotebooks ?? '').split('|');
    const sinceNotebook = notebookTime ? new Date(notebookTime) : new Date(0);
    const [notebookItemTime, notebookItemId = ''] = (cursors.learningNotebookItems ?? '').split('|');
    const sinceNotebookItem = notebookItemTime ? new Date(notebookItemTime) : new Date(0);
    const [deletedNotebookTime, deletedNotebookId = ''] = (cursors.deletedLearningNotebooks ?? '').split('|');
    const sinceDeletedNotebook = deletedNotebookTime ? new Date(deletedNotebookTime) : new Date(0);
    const [deletedNotebookItemTime, deletedNotebookItemId = ''] = (cursors.deletedLearningNotebookItems ?? '').split('|');
    const sinceDeletedNotebookItem = deletedNotebookItemTime ? new Date(deletedNotebookItemTime) : new Date(0);

    const [
      expressionItems,
      sceneProgresses,
      chunkProgresses,
      practiceSessions,
      practiceWarmupRecords,
      dailyPracticeRuns,
      topicSessions,
      learningNotebooks,
      learningNotebookItems,
    ] = await Promise.all([
      want('expressionItems') ? this.prisma.expressionItem.findMany({
        where: { userId, OR: [{ updatedAt: { gt: sinceExpression } }, { updatedAt: sinceExpression, id: { gt: expressionId } }], deletedAt: null },
        orderBy: [{ updatedAt: 'asc' }, { id: 'asc' }],
        take: SyncService.PULL_PAGE_SIZE,
      }) : Promise.resolve([]),
      want('sceneProgresses') ? this.prisma.userSceneProgress.findMany({
        where: { userId, OR: [{ updatedAt: { gt: sinceSceneProgress } }, { updatedAt: sinceSceneProgress, id: { gt: sceneProgressesId } }] },
        orderBy: [{ updatedAt: 'asc' }, { id: 'asc' }],
        take: SyncService.PULL_PAGE_SIZE,
      }) : Promise.resolve([]),
      want('chunkProgresses') ? this.prisma.userChunkProgress.findMany({
        where: { userId, OR: [{ updatedAt: { gt: sinceChunkProgress } }, { updatedAt: sinceChunkProgress, id: { gt: chunkProgressesId } }] },
        orderBy: [{ updatedAt: 'asc' }, { id: 'asc' }],
        take: SyncService.PULL_PAGE_SIZE,
      }) : Promise.resolve([]),
      want('practiceSessions') ? this.prisma.practiceSession.findMany({
        where: { userId, OR: [{ updatedAt: { gt: sincePracticeSession } }, { updatedAt: sincePracticeSession, id: { gt: practiceSessionsId } }], status: 'analyzed' },
        orderBy: [{ updatedAt: 'asc' }, { id: 'asc' }],
        take: SyncService.PULL_PAGE_SIZE,
        select: {
          id: true,
          topicId: true,
          sceneId: true,
          inkScriptId: true,
          status: true,
          turnCount: true,
          topicSnapshot: true,
          sceneSnapshot: true,
          analysisResult: true,
          analysisRaw: !compact,
          analysisError: true,
          startedAt: true,
          completedAt: true,
          analyzedAt: true,
          updatedAt: true,
        },
      }) : Promise.resolve([]),
      want('practiceWarmupRecords') ? (this.prisma as any).practiceWarmupRecord.findMany({
        where: { userId, OR: [{ updatedAt: { gt: sinceWarmupRecord } }, { updatedAt: sinceWarmupRecord, id: { gt: practiceWarmupRecordsId } }] },
        orderBy: [{ updatedAt: 'asc' }, { id: 'asc' }],
        take: SyncService.PULL_PAGE_SIZE,
        select: {
          id: true,
          // 供前端把记录落回与 run 一致的本地 key（today-warmup:<clientRunId>），
          // 否则恢复后读不到完整作答，会用空占位快照覆盖服务端记录。
          clientRunId: true,
          topicId: true,
          // 归属学习包：练习记录能溯源到学习包。
          packId: true,
          score: true,
          feedback: true,
          items: true,
          createdAt: true,
          updatedAt: true,
        },
      }) : Promise.resolve([]),
      want('dailyPracticeRuns') ? (this.prisma as any).userDailyPracticeRun.findMany({
        where: { userId, OR: [{ updatedAt: { gt: sinceDailyPracticeRun } }, { updatedAt: sinceDailyPracticeRun, id: { gt: runId } }] },
        orderBy: [{ updatedAt: 'asc' }, { id: 'asc' }],
        take: SyncService.PULL_PAGE_SIZE,
        select: {
          id: true,
          clientRunId: true,
          date: true,
          mode: true,
          scope: true,
          packIds: true,
          scheduledItemIds: true,
          completedItemIds: true,
          attemptedItemIds: true,
          unresolvedItemIds: true,
          srsAppliedItemIds: true,
          initialRecallResults: true,
          continuationResults: true,
          remediationResults: true,
          attemptHistory: true,
          submissionStatus: true,
          stats: true,
          createdAt: true,
          updatedAt: true,
        },
      }) : Promise.resolve([]),
      want('topicSessions') ? this.prisma.topicSession.findMany({
        where: { userId, OR: [{ updatedAt: { gt: sinceTopicSession } }, { updatedAt: sinceTopicSession, id: { gt: topicSessionsId } }], status: 'analyzed' },
        orderBy: [{ updatedAt: 'asc' }, { id: 'asc' }],
        take: SyncService.PULL_PAGE_SIZE,
        select: {
          id: true,
          topicId: true,
          sceneId: true,
          status: true,
          analysisResult: true,
          analysisRaw: !compact,
          analysisError: true,
          startedAt: true,
          completedAt: true,
          analyzedAt: true,
          updatedAt: true,
          submissions: {
            select: { id: true, revision: true, status: true, response: true },
          },
        },
      }) : Promise.resolve([]),
      want('learningNotebooks') ? this.prisma.learningNotebook.findMany({
        where: { userId, OR: [{ updatedAt: { gt: sinceNotebook } }, { updatedAt: sinceNotebook, id: { gt: notebookId } }], deletedAt: null },
        orderBy: [{ updatedAt: 'asc' }, { id: 'asc' }],
        take: SyncService.PULL_PAGE_SIZE,
      }) : Promise.resolve([]),
      want('learningNotebookItems') ? this.prisma.learningNotebookItem.findMany({
        where: {
          notebook: { userId, deletedAt: null },
          expressionItem: { userId, deletedAt: null },
          OR: [{ updatedAt: { gt: sinceNotebookItem } }, { updatedAt: sinceNotebookItem, id: { gt: notebookItemId } }],
          deletedAt: null,
        },
        orderBy: [{ updatedAt: 'asc' }, { id: 'asc' }],
        take: SyncService.PULL_PAGE_SIZE,
        include: { expressionItem: true },
      }) : Promise.resolve([]),
    ]);

    // PracticeTurn 没有直接 userId，通过 session 关联
    // const practiceTurns = await this.prisma.practiceTurn.findMany({
    //   where: { session: { userId }, createdAt: { gt: since } },
    //   orderBy: { createdAt: 'asc' },
    //   take: SyncService.PULL_PAGE_SIZE,
    // });

    const deletedExpressionItems = want('expressionItems')
      ? await this.prisma.expressionItem.findMany({
          where: { userId, OR: [{ deletedAt: { gt: sinceDeletedExpression } }, { deletedAt: sinceDeletedExpression, id: { gt: deletedExpressionId } }] },
          orderBy: [{ deletedAt: 'asc' }, { id: 'asc' }],
          take: SyncService.PULL_PAGE_SIZE,
          select: { id: true, deletedAt: true },
        })
      : [];
    const deletedLearningNotebooks = want('learningNotebooks')
      ? await this.prisma.learningNotebook.findMany({
          where: { userId, OR: [{ deletedAt: { gt: sinceDeletedNotebook } }, { deletedAt: sinceDeletedNotebook, id: { gt: deletedNotebookId } }] },
          orderBy: [{ deletedAt: 'asc' }, { id: 'asc' }],
          take: SyncService.PULL_PAGE_SIZE,
          select: { id: true, deletedAt: true, updatedAt: true, version: true },
        })
      : [];
    const deletedLearningNotebookItems = want('learningNotebookItems')
      ? await this.prisma.learningNotebookItem.findMany({
          where: { notebook: { userId }, OR: [{ deletedAt: { gt: sinceDeletedNotebookItem } }, { deletedAt: sinceDeletedNotebookItem, id: { gt: deletedNotebookItemId } }] },
          orderBy: [{ deletedAt: 'asc' }, { id: 'asc' }],
          take: SyncService.PULL_PAGE_SIZE,
          select: { id: true, deletedAt: true, updatedAt: true, version: true },
        })
      : [];

    // 未参与本次拉取的类型保持原 cursor 不变，避免跳过其增量。
    const nextCursors = {
      expressionItems: want('expressionItems') ? ((expressionItems.length ? `${expressionItems.at(-1).updatedAt.toISOString()}|${expressionItems.at(-1).id}` : null) ?? cursors.expressionItems ?? null) : (cursors.expressionItems ?? null),
      sceneProgresses: want('sceneProgresses') ? ((sceneProgresses.length ? `${sceneProgresses.at(-1).updatedAt.toISOString()}|${sceneProgresses.at(-1).id}` : null) ?? cursors.sceneProgresses ?? null) : (cursors.sceneProgresses ?? null),
      chunkProgresses: want('chunkProgresses') ? ((chunkProgresses.length ? `${chunkProgresses.at(-1).updatedAt.toISOString()}|${chunkProgresses.at(-1).id}` : null) ?? cursors.chunkProgresses ?? null) : (cursors.chunkProgresses ?? null),
      practiceSessions: want('practiceSessions') ? ((practiceSessions.length ? `${practiceSessions.at(-1).updatedAt.toISOString()}|${practiceSessions.at(-1).id}` : null) ?? cursors.practiceSessions ?? null) : (cursors.practiceSessions ?? null),
      practiceWarmupRecords: want('practiceWarmupRecords') ? ((practiceWarmupRecords.length ? `${practiceWarmupRecords.at(-1).updatedAt.toISOString()}|${practiceWarmupRecords.at(-1).id}` : null) ?? cursors.practiceWarmupRecords ?? null) : (cursors.practiceWarmupRecords ?? null),
      dailyPracticeRuns: want('dailyPracticeRuns') ? (dailyPracticeRuns.length ? `${dailyPracticeRuns.at(-1).updatedAt.toISOString()}|${dailyPracticeRuns.at(-1).id}` : cursors.dailyPracticeRuns ?? null) : (cursors.dailyPracticeRuns ?? null),
      topicSessions: want('topicSessions') ? ((topicSessions.length ? `${topicSessions.at(-1).updatedAt.toISOString()}|${topicSessions.at(-1).id}` : null) ?? cursors.topicSessions ?? null) : (cursors.topicSessions ?? null),
      deletedExpressionItems: want('expressionItems') ? ((deletedExpressionItems.length ? `${deletedExpressionItems.at(-1).deletedAt.toISOString()}|${deletedExpressionItems.at(-1).id}` : null) ?? cursors.deletedExpressionItems ?? null) : (cursors.deletedExpressionItems ?? null),
      learningNotebooks: want('learningNotebooks') ? ((learningNotebooks.length ? `${learningNotebooks.at(-1).updatedAt.toISOString()}|${learningNotebooks.at(-1).id}` : null) ?? cursors.learningNotebooks ?? null) : (cursors.learningNotebooks ?? null),
      learningNotebookItems: want('learningNotebookItems') ? ((learningNotebookItems.length ? `${learningNotebookItems.at(-1).updatedAt.toISOString()}|${learningNotebookItems.at(-1).id}` : null) ?? cursors.learningNotebookItems ?? null) : (cursors.learningNotebookItems ?? null),
      deletedLearningNotebooks: want('learningNotebooks') ? ((deletedLearningNotebooks.length ? `${deletedLearningNotebooks.at(-1).deletedAt.toISOString()}|${deletedLearningNotebooks.at(-1).id}` : null) ?? cursors.deletedLearningNotebooks ?? null) : (cursors.deletedLearningNotebooks ?? null),
      deletedLearningNotebookItems: want('learningNotebookItems') ? ((deletedLearningNotebookItems.length ? `${deletedLearningNotebookItems.at(-1).deletedAt.toISOString()}|${deletedLearningNotebookItems.at(-1).id}` : null) ?? cursors.deletedLearningNotebookItems ?? null) : (cursors.deletedLearningNotebookItems ?? null),
    };

    // 每种类型独立 hasMore；未参与的类型不触发分页
    const hasMore = {
      expressionItems: want('expressionItems') && expressionItems.length >= SyncService.PULL_PAGE_SIZE,
      sceneProgresses: want('sceneProgresses') && sceneProgresses.length >= SyncService.PULL_PAGE_SIZE,
      chunkProgresses: want('chunkProgresses') && chunkProgresses.length >= SyncService.PULL_PAGE_SIZE,
      practiceSessions: want('practiceSessions') && practiceSessions.length >= SyncService.PULL_PAGE_SIZE,
      practiceWarmupRecords: want('practiceWarmupRecords') && practiceWarmupRecords.length >= SyncService.PULL_PAGE_SIZE,
      dailyPracticeRuns: want('dailyPracticeRuns') && dailyPracticeRuns.length >= SyncService.PULL_PAGE_SIZE,
      topicSessions: want('topicSessions') && topicSessions.length >= SyncService.PULL_PAGE_SIZE,
      deletedExpressionItems: want('expressionItems') && deletedExpressionItems.length >= SyncService.PULL_PAGE_SIZE,
      learningNotebooks: want('learningNotebooks') && learningNotebooks.length >= SyncService.PULL_PAGE_SIZE,
      learningNotebookItems: want('learningNotebookItems') && learningNotebookItems.length >= SyncService.PULL_PAGE_SIZE,
      deletedLearningNotebooks: want('learningNotebooks') && deletedLearningNotebooks.length >= SyncService.PULL_PAGE_SIZE,
      deletedLearningNotebookItems: want('learningNotebookItems') && deletedLearningNotebookItems.length >= SyncService.PULL_PAGE_SIZE,
    };

    // Notebook dependencies must travel with their page even in a scoped pull.
    const expressions = new Map(expressionItems.map(item => [item.id, item]));
    if (compact) for (const item of learningNotebookItems) {
      if (item.expressionItem) expressions.set(item.expressionItem.id, item.expressionItem);
    }
    const enrichedExpressionItems = await this.enrichExpressionItems([...expressions.values()]);
    const enrichedNotebookItems = compact
      ? learningNotebookItems.map(({ expressionItem, ...item }) => item)
      : await this.enrichNotebookExpressionItems(learningNotebookItems);

    return {
      userId,
      cursors: nextCursors,
      hasMore,
      changed: {
        expressionItems: compact ? expressionItems.map(item => ({ id: item.id })) : enrichedExpressionItems,
        ...(compact ? { expressions: enrichedExpressionItems.map(item => {
          const { vocabulary, contentData, ...expression } = item as typeof item & { vocabulary?: unknown; contentData?: unknown };
          // Pack teaching snapshot last: examples must not be overwritten by global Vocabulary.
          return { ...expression, sourceSnapshot: mergeContentSnapshots(vocabulary ?? contentData, expression.sourceSnapshot) };
        }) } : {}),
        sceneProgresses: want('sceneProgresses') ? sceneProgresses : [],
        chunkProgresses: want('chunkProgresses') ? chunkProgresses : [],
        practiceSessions: compact ? practiceSessions.map(({ analysisResult, ...item }) => ({
          ...item,
          // History lists need only a summary; full review uses the existing detail API/cache.
          analysisResult: analysisResult && typeof analysisResult === 'object' ? {
            overallScore: (analysisResult as any).overallScore,
            summary: (analysisResult as any).summary,
          } : null,
          summaryOnly: true,
        })) : practiceSessions,
        practiceWarmupRecords: want('practiceWarmupRecords') ? practiceWarmupRecords : [],
        dailyPracticeRuns: want('dailyPracticeRuns') ? dailyPracticeRuns : [],
        topicSessions: want('topicSessions') ? topicSessions : [],
        learningNotebooks: want('learningNotebooks') ? learningNotebooks : [],
        learningNotebookItems: enrichedNotebookItems,
        // practiceTurns,
      },
      deleted: {
        expressionItems: want('expressionItems') ? deletedExpressionItems.map((item) => item.id) : [],
        sceneProgresses: [] as string[],
        chunkProgresses: [] as string[],
        learningNotebooks: want('learningNotebooks') ? deletedLearningNotebooks.map((item) => ({
          id: item.id,
          deletedAt: item.deletedAt?.toISOString?.() ?? item.deletedAt,
          updatedAt: item.updatedAt?.toISOString?.() ?? item.updatedAt,
          version: item.version,
        })) : [],
        learningNotebookItems: want('learningNotebookItems') ? deletedLearningNotebookItems.map((item) => ({
          id: item.id,
          deletedAt: item.deletedAt?.toISOString?.() ?? item.deletedAt,
          updatedAt: item.updatedAt?.toISOString?.() ?? item.updatedAt,
          version: item.version,
        })) : [],
      },
    };
  }

  private async enrichExpressionItems<T extends { id: string; type: string; original: string | null; chunkText: string | null; sourceSnapshot: unknown }>(items: T[]) {
    if (items.length === 0) return items;
    const words = [...new Set(items.filter((item) => item.type === 'word' && item.original?.trim()).map((item) => item.original!.trim()))];
    const chunkTexts = [...new Set(items.filter((item) => item.type === 'chunk' && item.chunkText?.trim()).map((item) => item.chunkText!.trim()))];
    const patterns = [...new Set(items.filter((item) => item.type === 'scene_phrase' && item.chunkText?.trim()).map((item) => item.chunkText!.trim()))];
    const [vocabularies, chunks, sentencePatterns] = await Promise.all([
      words.length
        ? this.prisma.vocabulary.findMany({ where: { OR: words.map((word) => ({ word: { equals: word, mode: 'insensitive' as const } })) } })
        : [],
      chunkTexts.length
        ? this.prisma.chunk.findMany({
            where: { OR: chunkTexts.map((text) => ({ text: { equals: text, mode: 'insensitive' as const } })) },
            include: { examples: true },
          })
        : [],
      patterns.length
        ? this.prisma.sentencePattern.findMany({ where: { OR: patterns.map((pattern) => ({ pattern: { equals: pattern, mode: 'insensitive' as const } })) } })
        : [],
    ]);
    const vocabularyByWord = new Map<string, (typeof vocabularies)[number]>();
    for (const vocab of vocabularies) vocabularyByWord.set(vocab.word.toLowerCase(), keepRicher(vocabularyByWord.get(vocab.word.toLowerCase()), vocab));
    const chunkByText = new Map<string, (typeof chunks)[number]>();
    for (const chunk of chunks) chunkByText.set(chunk.text.toLowerCase(), keepRicher(chunkByText.get(chunk.text.toLowerCase()), chunk));
    const patternByText = new Map<string, (typeof sentencePatterns)[number]>();
    for (const pattern of sentencePatterns) patternByText.set(pattern.pattern.toLowerCase(), keepRicher(patternByText.get(pattern.pattern.toLowerCase()), pattern));

    return items.map((item) => {
      const saved = looksLikeContentSnapshot(item.sourceSnapshot) ? item.sourceSnapshot : null;
      if (item.type === 'word' && item.original) {
        return { ...item, vocabulary: mergeContentSnapshots(vocabularyByWord.get(item.original.trim().toLowerCase()) ?? null, saved) };
      }
      if (item.type === 'chunk' && item.chunkText) {
        return { ...item, contentData: mergeContentSnapshots(chunkByText.get(item.chunkText.trim().toLowerCase()) ?? null, saved) };
      }
      if (item.type === 'scene_phrase' && item.chunkText) {
        return { ...item, contentData: mergeContentSnapshots(patternByText.get(item.chunkText.trim().toLowerCase()) ?? null, saved) };
      }
      return item;
    });
  }

  private async enrichNotebookExpressionItems<T extends { expressionItem: { id: string; type: string; original: string | null; chunkText: string | null; sourceSnapshot: unknown } | null }>(items: T[]) {
    const expressions = items.map((item) => item.expressionItem).filter((item): item is NonNullable<T['expressionItem']> => Boolean(item));
    const enriched = await this.enrichExpressionItems(expressions);
    const byId = new Map(enriched.map((item) => [item.id, item]));
    return items.map((item) => item.expressionItem
      ? { ...item, expressionItem: byId.get(item.expressionItem.id) ?? item.expressionItem }
      : item);
  }

  /**
   * Cold-start bulk pull: aggregate compact pages into one zip (`payload.json`).
   * Falls back to incomplete=true when uncompressed JSON would exceed the size cap
   * so the client can resume with normal cursor pull.
   */
  async buildPullSnapshotZip(userId: string): Promise<{
    buffer: Buffer
    complete: boolean
    bytes: number
    changedCount: number
    deletedCount: number
    pages: number
  }> {
    const MAX_UNCOMPRESSED_BYTES = 8 * 1024 * 1024;
    const MAX_PAGES = 40;
    let cursors: Record<string, string> = {};
    let pages = 0;
    let complete = false;
    const changed: Record<string, any[]> = {};
    const deleted: Record<string, any[]> = {};
    let finalCursors: Record<string, string | null> = {};
    let finalHasMore: Record<string, boolean> = {};

    const mergeArrays = (target: Record<string, any[]>, source: Record<string, any[] | undefined>) => {
      for (const [key, rows] of Object.entries(source ?? {})) {
        if (!Array.isArray(rows) || rows.length === 0) continue;
        if (!target[key]) target[key] = [];
        target[key].push(...rows);
      }
    };

    while (pages < MAX_PAGES) {
      pages += 1;
      const page = await this.pull(userId, cursors, undefined, true);
      const nextChanged: Record<string, any[]> = { ...changed };
      for (const key of Object.keys(nextChanged)) nextChanged[key] = [...(nextChanged[key] ?? [])];
      const nextDeleted: Record<string, any[]> = { ...deleted };
      for (const key of Object.keys(nextDeleted)) nextDeleted[key] = [...(nextDeleted[key] ?? [])];
      mergeArrays(nextChanged, page.changed as any);
      mergeArrays(nextDeleted, page.deleted as any);
      const probe = Buffer.byteLength(JSON.stringify({ changed: nextChanged, deleted: nextDeleted, cursors: page.cursors }), 'utf8');
      if (probe > MAX_UNCOMPRESSED_BYTES && pages > 1) {
        complete = false;
        break;
      }
      Object.assign(changed, nextChanged);
      Object.assign(deleted, nextDeleted);
      finalCursors = page.cursors;
      finalHasMore = page.hasMore;
      const anyMore = Object.values(page.hasMore).some(Boolean);
      if (!anyMore) {
        complete = true;
        break;
      }
      if (probe > MAX_UNCOMPRESSED_BYTES) {
        complete = false;
        break;
      }
      cursors = Object.fromEntries(
        Object.entries(page.cursors).filter((entry): entry is [string, string] => typeof entry[1] === 'string' && entry[1].length > 0),
      );
    }

    const payload = {
      userId,
      complete,
      cursors: finalCursors,
      hasMore: finalHasMore,
      changed,
      deleted,
    };
    const zip = new AdmZip();
    zip.addFile('payload.json', Buffer.from(JSON.stringify(payload), 'utf8'));
    const buffer = zip.toBuffer();
    const { changedCount, deletedCount } = this.countPullRows({ changed, deleted });
    return {
      buffer,
      complete,
      bytes: buffer.length,
      changedCount,
      deletedCount,
      pages,
    };
  }

  // ══════════════════════════════════════════════════
  // CONTENT MANIFEST: 公共内容增量
  // ══════════════════════════════════════════════════

  async getContentManifest(since: string | null) {
    const sinceDate = since ? new Date(since) : new Date(0);
    const version = Date.now();

    // 各模型时间戳情况不同：
    // - Chunk/ChunkExample/DictionaryEntry/SentencePattern/Vocabulary 有 updatedAt → 用 updatedAt
    // - Scene/TrainingTopic/StoryEpisode 只有 createdAt → 用 createdAt
    const [
      dictionaries,
      vocabularies,
      chunks,
      chunkExamples,
      sentencePatterns,
      scenes,
      topics,
      storyEpisodes,
    ] = await Promise.all([
      this.prisma.dictionaryEntry.findMany({
        where: { updatedAt: { gt: sinceDate } },
        select: { word: true, updatedAt: true },
        orderBy: { updatedAt: 'asc' },
      }),
      // Vocabulary 有 updatedAt，按时间戳增量
      this.prisma.vocabulary.findMany({
        where: { updatedAt: { gt: sinceDate } },
        select: { id: true, updatedAt: true },
        orderBy: { updatedAt: 'asc' },
      }),
      this.prisma.chunk.findMany({
        where: { updatedAt: { gt: sinceDate } },
        select: { id: true, updatedAt: true },
        orderBy: { updatedAt: 'asc' },
      }),
      // ChunkExample 变更 → 合并到父 Chunk，前端按 chunkId 交叉比对
      this.prisma.chunkExample.findMany({
        where: { updatedAt: { gt: sinceDate } },
        select: { id: true, chunkId: true, updatedAt: true },
        orderBy: { updatedAt: 'asc' },
      }),
      this.prisma.sentencePattern.findMany({
        where: { updatedAt: { gt: sinceDate } },
        select: { id: true, updatedAt: true },
        orderBy: { updatedAt: 'asc' },
      }),
      this.prisma.scene.findMany({
        where: { createdAt: { gt: sinceDate } },
        select: { id: true, createdAt: true },
        orderBy: { createdAt: 'asc' },
      }),
      this.prisma.trainingTopic.findMany({
        where: { createdAt: { gt: sinceDate } },
        select: { id: true, createdAt: true },
        orderBy: { createdAt: 'asc' },
      }),
      this.prisma.storyEpisode.findMany({
        where: { createdAt: { gt: sinceDate } },
        select: { id: true, createdAt: true },
        orderBy: { createdAt: 'asc' },
      }),
    ]);

    // ChunkExample 变更合并到父 Chunk：前端按 chunkId 交叉比对，
    // ChunkExample ID 不在 pack manifest 中，所以映射为父 chunkId
    if (chunkExamples.length > 0) {
      const chunkTsMap = new Map(chunks.map((c) => [c.id, c.updatedAt.getTime()]));
      for (const ce of chunkExamples) {
        const ceTs = ce.updatedAt.getTime();
        const existing = chunkTsMap.get(ce.chunkId);
        if (existing === undefined || ceTs > existing) {
          chunkTsMap.set(ce.chunkId, ceTs);
        }
      }
      // Rebuild chunks array from map, preserving only entries not already in chunks
      const origIds = new Set(chunks.map((c) => c.id));
      for (const [id, ts] of chunkTsMap) {
        if (!origIds.has(id)) {
          chunks.push({ id, updatedAt: new Date(ts) } as any);
        }
      }
    }

    // 统一输出格式：{ id, updatedAt }
    return {
      version,
      generatedAt: new Date().toISOString(),
      changed: {
        dictionaries: dictionaries.map((d) => ({ id: d.word, updatedAt: d.updatedAt.toISOString() })),
        vocabularies: vocabularies.map((v) => ({ id: v.id, updatedAt: v.updatedAt.toISOString() })),
        chunks: chunks.map((c) => ({ id: c.id, updatedAt: c.updatedAt.toISOString() })),
        sentencePatterns: sentencePatterns.map((s) => ({ id: s.id, updatedAt: s.updatedAt.toISOString() })),
        scenes: scenes.map((s) => ({ id: s.id, updatedAt: s.createdAt.toISOString() })),
        topics: topics.map((t) => ({ id: t.id, updatedAt: t.createdAt.toISOString() })),
        storyEpisodes: storyEpisodes.map((e) => ({ id: e.id, updatedAt: e.createdAt.toISOString() })),
      },
      deleted: {
        dictionaries: [] as string[],
        vocabularies: [] as string[],
        chunks: [] as string[],
        sentencePatterns: [] as string[],
        scenes: [] as string[],
        topics: [] as string[],
        storyEpisodes: [] as string[],
      },
    };
  }
}
