import { OfflineModelsService } from '../offline-models/offline-models.service';
import { OFFLINE_MODEL_JOB, OFFLINE_MODEL_QUEUE } from '../offline-models/offline-model-catalog';
import { InjectQueue } from '@nestjs/bullmq';
import { BadRequestException, Injectable, Logger, NotFoundException, OnModuleInit } from '@nestjs/common';
import { AdminTaskLogLevel, AdminTaskStatus, Prisma, ScriptWorkStatus } from '@prisma/client';
import type { Queue } from 'bullmq';
import { PrismaService } from '../../common/prisma/prisma.service';
import { ADMIN_CONTENT_QUEUE, CONTENT_PREPARE_JOB, WARMUP_PIPELINE_GENERATE_JOB, SCENE_TOPIC_BATCH_GENERATE_JOB, VOCABULARY_IMPORT_QUEUE, VOCABULARY_CSV_IMPORT_JOB, VOCABULARY_MISSING_MEANING_ENRICH_JOB, VOCABULARY_DESCRIPTION_ENRICH_JOB, VOCABULARY_POLISH_JOB, VOCABULARY_MEANING_OTHER_REWRITE_JOB, VOCABULARY_MEANING_POS_REWRITE_JOB, VOCABULARY_MEANING_PRIORITY_REVIEW_JOB, VOCABULARY_LEARNER_CONTENT_REGENERATE_JOB, VOCABULARY_BILINGUAL_DEFINITION_ENRICH_JOB, VOCABULARY_DIFFICULTY_RECLASSIFY_JOB, VOCABULARY_DICTIONARY_PRONUNCIATION_SYNC_JOB, CHUNK_MISSING_MEANING_ENRICH_JOB, CHUNK_MEANING_REWRITE_JOB, PATTERN_MISSING_MEANING_ENRICH_JOB, LIBRARY_FIELD_BATCH_JOB, LIBRARY_FIELD_LABEL, SCRIPT_VIDEO_QUEUE, SCRIPT_VIDEO_RENDER_JOB, NARRATIVE_VIDEO_RENDER_JOB, FILE_ASSET_INSPECT_JOB, FILE_ASSET_CLEANUP_JOB, DICTIONARY_PRONUNCIATION_BATCH_REFRESH_JOB, DICTIONARY_AUDIO_BATCH_GENERATE_JOB, DICTIONARY_AUDIO_MIGRATE_TO_LIBRARY_JOB, VOCABULARY_EXAMPLE_AUDIO_BATCH_GENERATE_JOB, LISTENING_PIPELINE_FROM_TEXT_JOB, LISTENING_PIPELINE_FROM_AUDIO_JOB, LISTENING_TRANSLATE_TRANSCRIPT_JOB } from './admin-tasks.constants';
import { DictionaryService } from '../dictionary/dictionary.service';
import type { PronunciationAuditFilter } from '../dictionary/dto/pronunciation-audit.dto';
import {
  VocabularyExampleAudioService,
  type LibraryVocabularyListParams,
  type VocabularyExampleAudioItem,
} from './jobs/vocabulary-example-audio.service';
import {
  countChunkMatches,
  countPatternMatches,
  countVocabularyInIds,
  countVocabularyMatches,
  describeTextFilter,
  describeVocabularyFilter,
  listChunkIds,
  listPatternIds,
  listVocabularyIds,
  normalizeTextFilter,
  normalizeVocabularyFilter,
  textFilterKey,
  vocabularyFilterKey,
  type TextLibraryFilter,
  type VocabularyLibraryFilter,
} from './jobs/library-list-scope';
import {
  SCRIPT_VIDEO_ENGINE_KEY,
  SCRIPT_VIDEO_PRESET_KEY,
  SCRIPT_VIDEO_REMOTION_CONCURRENCY_KEY,
  buildScriptVideoRenderOptions,
  summarizeScriptVideoFrames,
  type ScriptVideoRenderOptions,
} from './remotion/script-video-render-options';

@Injectable()
export class AdminTasksService implements OnModuleInit {
  private readonly logger = new Logger(AdminTasksService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly offlineModels: OfflineModelsService,
    @InjectQueue(ADMIN_CONTENT_QUEUE) private readonly contentQueue: Queue,
    @InjectQueue(VOCABULARY_IMPORT_QUEUE) private readonly vocabularyImportQueue: Queue,
    @InjectQueue(SCRIPT_VIDEO_QUEUE) private readonly videoQueue: Queue,
    private readonly dictionaryService: DictionaryService,
    private readonly vocabularyExampleAudio: VocabularyExampleAudioService,
  ) {}

  async onModuleInit() {
    await this.recoverInterruptedDictionaryPronunciationTasks();
    await this.recoverInterruptedVocabularyExampleAudioTasks();
    await this.recoverInterruptedVocabularyDifficultyTasks();
  }

  /**
   * Redis normally moves an interrupted active job back to waiting. Older
   * workers, however, exited immediately because the database row was already
   * `running`, leaving the row stuck forever. Reconcile missing/finished queue
   * jobs on startup and preserve the database progress checkpoint.
   */
  private async recoverInterruptedDictionaryPronunciationTasks() {
    const tasks = await this.prisma.adminTask.findMany({
      where: {
        type: { in: [DICTIONARY_PRONUNCIATION_BATCH_REFRESH_JOB, DICTIONARY_AUDIO_BATCH_GENERATE_JOB, DICTIONARY_AUDIO_MIGRATE_TO_LIBRARY_JOB] },
        status: { in: [AdminTaskStatus.queued, AdminTaskStatus.running] },
      },
      select: { id: true, type: true, status: true, bullJobId: true, payload: true, processedItems: true, totalItems: true },
    });

    for (const task of tasks) {
      const payload = task.payload as any;
      const isAudioTask = task.type === DICTIONARY_AUDIO_BATCH_GENERATE_JOB;
      const isMigrationTask = task.type === DICTIONARY_AUDIO_MIGRATE_TO_LIBRARY_JOB;
      const words = Array.isArray(payload?.words)
        ? payload.words.filter((word: unknown): word is string => typeof word === 'string')
        : [];
      const audioItems = Array.isArray(payload?.audioItems)
        ? payload.audioItems.filter((item: unknown) => {
          const value = item as any;
          return typeof value?.word === 'string'
            && ['uk', 'us'].includes(value?.type)
            && (isMigrationTask || ['female', 'male'].includes(value?.gender));
        })
        : [];
      if ((isAudioTask || isMigrationTask) ? !audioItems.length : !words.length) continue;

      try {
        const existingJob = task.bullJobId ? await this.contentQueue.getJob(task.bullJobId) : null;
        const existingState = existingJob ? await existingJob.getState() : null;
        if (existingJob && ['active', 'waiting', 'prioritized', 'delayed', 'waiting-children'].includes(existingState)) {
          continue;
        }
        if (existingJob) await existingJob.remove().catch(() => undefined);

        const recoveryJobId = `resume-${task.id}`;
        const previousRecoveryJob = await this.contentQueue.getJob(recoveryJobId);
        if (previousRecoveryJob) {
          const state = await previousRecoveryJob.getState();
          if (['completed', 'failed'].includes(state)) await previousRecoveryJob.remove().catch(() => undefined);
        }
        const job = await this.contentQueue.add(
          isMigrationTask ? DICTIONARY_AUDIO_MIGRATE_TO_LIBRARY_JOB
            : isAudioTask ? DICTIONARY_AUDIO_BATCH_GENERATE_JOB : DICTIONARY_PRONUNCIATION_BATCH_REFRESH_JOB,
          (isAudioTask || isMigrationTask) ? { taskId: task.id, audioItems } : { taskId: task.id, words },
          { jobId: recoveryJobId },
        );
        await this.prisma.adminTask.update({
          where: { id: task.id },
          data: { bullJobId: job.id, currentStep: `resume:${task.processedItems}/${task.totalItems}` },
        });
        await this.log(
          task.id,
          'warn',
          `后端重启后已从 ${task.processedItems}/${task.totalItems} 的检查点重新入队`,
          { step: 'resumed', meta: { processedItems: task.processedItems, totalItems: task.totalItems } },
        );
      } catch (error) {
        this.logger.error(`Failed to recover admin task ${task.id}`, error instanceof Error ? error.stack : String(error));
      }
    }
  }

  private async recoverInterruptedVocabularyExampleAudioTasks() {
    const tasks = await this.prisma.adminTask.findMany({
      where: {
        type: VOCABULARY_EXAMPLE_AUDIO_BATCH_GENERATE_JOB,
        status: { in: [AdminTaskStatus.queued, AdminTaskStatus.running] },
      },
      select: { id: true, status: true, bullJobId: true, payload: true, processedItems: true, totalItems: true, createdById: true },
    });

    for (const task of tasks) {
      const payload = task.payload as any;
      const audioItems = Array.isArray(payload?.audioItems)
        ? payload.audioItems.filter((item: unknown): item is VocabularyExampleAudioItem => {
          const value = item as any;
          return typeof value?.vocabularyId === 'string'
            && typeof value?.word === 'string'
            && typeof value?.exampleIndex === 'number'
            && typeof value?.text === 'string'
            && ['uk', 'us'].includes(value?.type)
            && ['female', 'male'].includes(value?.gender);
        })
        : [];
      if (!audioItems.length) continue;

      try {
        const existingJob = task.bullJobId ? await this.contentQueue.getJob(task.bullJobId) : null;
        const existingState = existingJob ? await existingJob.getState() : null;
        if (existingJob && ['active', 'waiting', 'prioritized', 'delayed', 'waiting-children'].includes(existingState)) {
          continue;
        }
        if (existingJob) await existingJob.remove().catch(() => undefined);

        const recoveryJobId = `resume-${task.id}`;
        const previousRecoveryJob = await this.contentQueue.getJob(recoveryJobId);
        if (previousRecoveryJob) {
          const state = await previousRecoveryJob.getState();
          if (['completed', 'failed'].includes(state)) await previousRecoveryJob.remove().catch(() => undefined);
        }
        const job = await this.contentQueue.add(
          VOCABULARY_EXAMPLE_AUDIO_BATCH_GENERATE_JOB,
          { taskId: task.id, audioItems, createdById: task.createdById },
          { jobId: recoveryJobId },
        );
        await this.prisma.adminTask.update({
          where: { id: task.id },
          data: { bullJobId: job.id, currentStep: `resume:${task.processedItems}/${task.totalItems}` },
        });
        await this.log(
          task.id,
          'warn',
          `后端重启后已从 ${task.processedItems}/${task.totalItems} 的检查点重新入队`,
          { step: 'resumed', meta: { processedItems: task.processedItems, totalItems: task.totalItems } },
        );
      } catch (error) {
        this.logger.error(`Failed to recover vocab example audio task ${task.id}`, error instanceof Error ? error.stack : String(error));
      }
    }
  }

  /** 将音标审查页当前的最多 100 个词作为一个可追踪的后台刷新任务。 */
  async enqueueDictionaryPronunciationBatchRefresh(createdById: string, params?: {
    search?: string;
    page?: number;
    filter?: PronunciationAuditFilter;
  }) {
    const audit = await this.dictionaryService.pronunciationAudit(params);
    const words = audit.items.filter((item: any) => !item.locked).map((item) => item.word);
    if (!words.length) throw new BadRequestException('当前审查页的单词均已确认并锁定，无需检查');

    const task = await this.prisma.adminTask.create({
      data: {
        type: DICTIONARY_PRONUNCIATION_BATCH_REFRESH_JOB,
        title: `批量检查音标：第 ${audit.page} 页（${words.length} 个单词）`,
        targetType: 'dictionary_pronunciation_audit',
        targetId: String(audit.page),
        createdById,
        totalItems: words.length,
        payload: {
          words,
          page: audit.page,
          search: params?.search?.trim() || undefined,
          filter: params?.filter ?? 'all',
        } as Prisma.InputJsonValue,
      },
    });
    const job = await this.contentQueue.add(DICTIONARY_PRONUNCIATION_BATCH_REFRESH_JOB, { taskId: task.id, words });
    await this.prisma.adminTask.update({ where: { id: task.id }, data: { bullJobId: job.id } });
    await this.log(task.id, 'info', `已加入队列：自动更新本页 ${words.length} 个单词的 UK + US 音标`, { step: 'queued' });
    return { ...task, bullJobId: job.id };
  }

  /** Queue every missing UK/US audio asset on the selected 100-row audit page. */
  async enqueueDictionaryAudioBatch(createdById: string, params?: {
    search?: string;
    page?: number;
    filter?: PronunciationAuditFilter;
  }) {
    const audit = await this.dictionaryService.pronunciationAudit(params);
    const audioItems = audit.items.flatMap((item) => (['uk', 'us'] as const).flatMap((type) => {
      const accent = item[type];
      if (!accent.ipa || accent.hasAudio) return [];
      const hash = [...`${item.word}:${type}`]
        .reduce((total, character) => ((total * 31) + character.codePointAt(0)!) >>> 0, 0);
      return [{
        word: item.word,
        type,
        gender: hash % 2 === 0 ? 'female' as const : 'male' as const,
      }];
    }));
    if (!audioItems.length) throw new BadRequestException('当前页的英式和美式发音均已齐全');

    const task = await this.prisma.adminTask.create({
      data: {
        type: DICTIONARY_AUDIO_BATCH_GENERATE_JOB,
        title: `补全词典音频：第 ${audit.page} 页（${audioItems.length} 条）`,
        targetType: 'dictionary_pronunciation_audio',
        targetId: String(audit.page),
        createdById,
        totalItems: audioItems.length,
        payload: {
          audioItems,
          page: audit.page,
          search: params?.search?.trim() || undefined,
          filter: params?.filter ?? 'all',
        } as Prisma.InputJsonValue,
      },
    });
    const job = await this.contentQueue.add(
      DICTIONARY_AUDIO_BATCH_GENERATE_JOB,
      { taskId: task.id, audioItems },
    );
    await this.prisma.adminTask.update({ where: { id: task.id }, data: { bullJobId: job.id } });
    await this.log(task.id, 'info', `已加入队列：补全本页 ${audioItems.length} 条 UK / US 音频`, { step: 'queued' });
    return { ...task, bullJobId: job.id };
  }

  /** Queue all legacy remote dictionary pronunciation files for COS migration. */
  async enqueueDictionaryAudioLibraryMigration(createdById: string) {
    const entries = await this.prisma.dictionaryEntry.findMany({
      select: { word: true, pronunciations: true },
    });
    const audioItems = entries.flatMap((entry) => {
      const pronunciations = Array.isArray(entry.pronunciations) ? entry.pronunciations as any[] : [];
      return (['uk', 'us'] as const).flatMap((type) => {
        const variants = pronunciations.filter((item) => item?.type === type);
        const selected = variants.find((item) => item?.isPreferred) ?? variants[0];
        const url = typeof selected?.audioUrl === 'string' ? selected.audioUrl.trim() : '';
        return url && !url.startsWith('asset://') ? [{ word: entry.word, type }] : [];
      });
    });
    if (!audioItems.length) throw new BadRequestException('所有词典发音均已迁入资源库');
    const task = await this.prisma.adminTask.create({
      data: {
        type: DICTIONARY_AUDIO_MIGRATE_TO_LIBRARY_JOB,
        title: `迁入词典外部音频至资源库（${audioItems.length} 条）`,
        targetType: 'dictionary_pronunciation_audio',
        targetId: 'all',
        createdById,
        totalItems: audioItems.length,
        payload: { audioItems } as Prisma.InputJsonValue,
      },
    });
    const job = await this.contentQueue.add(DICTIONARY_AUDIO_MIGRATE_TO_LIBRARY_JOB, { taskId: task.id, audioItems });
    await this.prisma.adminTask.update({ where: { id: task.id }, data: { bullJobId: job.id } });
    await this.log(task.id, 'info', `已加入队列：将 ${audioItems.length} 条外部词典发音迁入腾讯云资源库`, { step: 'queued' });
    return { ...task, bullJobId: job.id };
  }

  async enqueueVocabularyExampleAudioBatch(createdById: string, params?: LibraryVocabularyListParams) {
    const page = await this.vocabularyExampleAudio.listPage(params);
    const audioItems = this.vocabularyExampleAudio.collectMissingItems(page.items);
    if (!audioItems.length) throw new BadRequestException('当前页例句音频均已齐全（或尚无例句）');

    const task = await this.prisma.adminTask.create({
      data: {
        type: VOCABULARY_EXAMPLE_AUDIO_BATCH_GENERATE_JOB,
        title: `补全词汇例句音频：第 ${page.page} 页（${audioItems.length} 条）`,
        targetType: 'vocabulary_example_audio',
        targetId: String(page.page),
        createdById,
        totalItems: audioItems.length,
        payload: {
          audioItems,
          page: page.page,
          pageSize: page.pageSize,
          search: params?.search?.trim() || undefined,
          matchType: params?.matchType,
          difficulty: params?.difficulty || undefined,
          pronunciationStatus: params?.pronunciationStatus || undefined,
          qualityIssue: params?.qualityIssue || undefined,
          tag: params?.tag?.trim() || undefined,
          sceneId: params?.sceneId?.trim() || undefined,
          topicId: params?.topicId?.trim() || undefined,
        } as Prisma.InputJsonValue,
      },
    });
    const job = await this.contentQueue.add(
      VOCABULARY_EXAMPLE_AUDIO_BATCH_GENERATE_JOB,
      { taskId: task.id, audioItems, createdById },
    );
    await this.prisma.adminTask.update({ where: { id: task.id }, data: { bullJobId: job.id } });
    await this.log(task.id, 'info', `已加入队列：补全本页 ${audioItems.length} 条例句音频`, { step: 'queued' });
    return { ...task, bullJobId: job.id };
  }

  async getScriptVideoRenderOptions(): Promise<ScriptVideoRenderOptions> {
    const rows = await this.prisma.systemConfig.findMany({
      where: {
        key: {
          in: [
            SCRIPT_VIDEO_ENGINE_KEY,
            SCRIPT_VIDEO_PRESET_KEY,
            SCRIPT_VIDEO_REMOTION_CONCURRENCY_KEY,
          ],
        },
      },
      select: { key: true, value: true },
    });
    const map = new Map(rows.map((row) => [row.key, row.value]));
    return buildScriptVideoRenderOptions({
      engine: map.get(SCRIPT_VIDEO_ENGINE_KEY),
      preset: map.get(SCRIPT_VIDEO_PRESET_KEY),
      remotionConcurrency: map.get(SCRIPT_VIDEO_REMOTION_CONCURRENCY_KEY),
    });
  }

  async enqueueScriptVideo(workId: string, userId: string, frames: unknown[]) {
    const work = await this.prisma.scriptWork.findFirst({
      where: { id: workId, userId },
      select: { id: true, title: true },
    });
    if (!work) throw new NotFoundException('作品不存在');
    const renderOptions = await this.getScriptVideoRenderOptions();
    const framesForQueue = frames.map((frame: any) => {
      const backgroundUrl = typeof frame?.background?.url === 'string' ? frame.background.url : undefined;
      const spriteUrl = typeof frame?.sprite?.url === 'string' ? frame.sprite.url : undefined;
      const isLocal = (url?: string) => Boolean(url && (
        url.startsWith('capacitor://')
        || url.includes('/_capacitor_file_/')
        || url.startsWith('file:')
        || url.startsWith('blob:')
      ));
      return {
        ...frame,
        background: frame?.background
          ? { ...frame.background, url: isLocal(backgroundUrl) ? undefined : backgroundUrl }
          : frame?.background,
        sprite: frame?.sprite
          ? {
              speaker: frame.sprite.speaker,
              expression: frame.sprite.expression,
              position: frame.sprite.position,
              url: isLocal(spriteUrl) ? undefined : spriteUrl,
            }
          : frame?.sprite,
      };
    });
    const framesMeta = summarizeScriptVideoFrames(framesForQueue);
    console.log('[script-video] queued render payload', {
      workId,
      renderOptions,
      ...framesMeta,
    });
    const task = await this.prisma.adminTask.create({
      data: {
        type: SCRIPT_VIDEO_RENDER_JOB,
        title: `生成剧本视频：${work.title}`,
        targetType: 'script_work',
        targetId: work.id,
        createdById: userId,
        totalItems: framesForQueue.length,
        payload: {
          workId,
          userId,
          frames: framesForQueue,
          framesMeta,
          renderOptions,
        } as Prisma.InputJsonValue,
      },
    });
    const job = await this.videoQueue.add(SCRIPT_VIDEO_RENDER_JOB, {
      taskId: task.id,
      workId,
      userId,
      frames: framesForQueue,
      renderOptions,
    });
    await this.prisma.adminTask.update({ where: { id: task.id }, data: { bullJobId: job.id } });
    await this.log(
      task.id,
      'info',
      `视频任务已入队 · 引擎=${renderOptions.engine} · 预设=${renderOptions.preset} · ${renderOptions.width}x${renderOptions.height}@${renderOptions.fps} · 帧=${framesMeta.frameCount} · 音频=${framesMeta.audioCount} · 已知时长=${framesMeta.measuredDurationCount}`,
      {
        step: 'queued',
        meta: {
          workId,
          userId,
          renderOptions,
          framesMeta,
        },
      },
    );
    return task;
  }

  async cancelScriptVideoTasks(
    workId: string,
    userId: string,
    reason = '已被新的生成任务替代',
    includeCompleted = true,
  ) {
    const tasks = await this.prisma.adminTask.findMany({
      where: {
        type: SCRIPT_VIDEO_RENDER_JOB,
        targetType: 'script_work',
        targetId: workId,
        createdById: userId,
        status: {
          in: [
            AdminTaskStatus.queued,
            AdminTaskStatus.running,
            ...(includeCompleted ? [AdminTaskStatus.completed] : []),
          ],
        },
      },
      select: { id: true, bullJobId: true },
    });

    for (const task of tasks) {
      // Persist cancellation before touching BullMQ. A worker may already have
      // picked up the job; every worker transition is guarded against this
      // persisted state, so it can no longer turn a canceled task back into
      // "running" while job removal is in flight.
      await this.prisma.adminTask.update({
        where: { id: task.id },
        data: {
          status: AdminTaskStatus.canceled,
          currentStep: 'canceled',
          errorMessage: reason,
          finishedAt: new Date(),
        },
      });
      if (task.bullJobId) {
        try {
          const job = await this.videoQueue.getJob(task.bullJobId);
          if (job) await job.remove();
        } catch {
          // Active BullMQ jobs cannot be removed. The processor checks the
          // persisted canceled state before uploading or publishing its output.
        }
      }
      await this.log(task.id, 'warn', reason, { step: 'canceled' });
    }
  }

  async enqueueNarrativeVideo(userId: string, frames: unknown[]) {
    const task = await this.prisma.adminTask.create({
      data: {
        type: NARRATIVE_VIDEO_RENDER_JOB,
        title: '生成叙事视频预览',
        targetType: 'narrative_video',
        targetId: userId,
        createdById: userId,
        totalItems: frames.length,
        payload: { userId, frames } as Prisma.InputJsonValue,
      },
    });
    const job = await this.videoQueue.add(NARRATIVE_VIDEO_RENDER_JOB, { taskId: task.id, userId, frames });
    await this.prisma.adminTask.update({ where: { id: task.id }, data: { bullJobId: job.id } });
    await this.log(task.id, 'info', '叙事视频任务已加入 Redis 队列', { step: 'queued' });
    return task;
  }

  async getNarrativeVideoTask(taskId: string) {
    const task = await this.prisma.adminTask.findUnique({
      where: { id: taskId },
      select: {
        id: true,
        status: true,
        progress: true,
        currentStep: true,
        errorMessage: true,
        summary: true,
        finishedAt: true,
      },
    });
    if (!task) throw new NotFoundException('任务不存在');
    return task;
  }

  async isCanceled(taskId: string) {
    const task = await this.prisma.adminTask.findUnique({
      where: { id: taskId },
      select: { status: true },
    });
    return task?.status === AdminTaskStatus.canceled;
  }

  async enqueueContentPrepare(sceneId: string, createdById?: string, options?: {
    retryOfTaskId?: string;
    retryItems?: {
      vocabulary?: string[];
      chunk?: string[];
      pattern?: string[];
    };
  }) {
    const scene = await this.prisma.scene.findUnique({
      where: { id: sceneId },
      select: { id: true, title: true },
    });
    if (!scene) throw new NotFoundException('学习包不存在');

    const task = await this.prisma.adminTask.create({
      data: {
        type: CONTENT_PREPARE_JOB,
        title: `准备学习包内容：${scene.title}`,
        targetType: 'scene',
        targetId: scene.id,
        createdById,
        payload: {
          sceneId: scene.id,
          retryOfTaskId: options?.retryOfTaskId,
          retryItems: options?.retryItems,
        },
      },
    });

    const job = await this.contentQueue.add(CONTENT_PREPARE_JOB, {
      taskId: task.id,
      sceneId: scene.id,
      retryItems: options?.retryItems,
    });

    await this.prisma.adminTask.update({
      where: { id: task.id },
      data: { bullJobId: job.id },
    });
    // The task center and every work/record view read ScriptWork as their
    // shared render state. Do not leave a canceled job's work in `rendering`,
    // otherwise other screens will poll forever and display a stale spinner.
    if (task.type === SCRIPT_VIDEO_RENDER_JOB && task.targetId) {
      await this.prisma.scriptWork.updateMany({
        where: { id: task.targetId, status: ScriptWorkStatus.rendering },
        data: {
          status: ScriptWorkStatus.ready,
          renderError: '视频生成已取消',
        },
      });
    }
    await this.log(task.id, 'info', '任务已加入后台队列', { step: 'queued' });

    return { ...task, bullJobId: job.id };
  }

  async enqueueWarmupPipelineGenerate(topicId: string, createdById: string) {
    const topic = await this.prisma.trainingTopic.findUnique({
      where: { id: topicId },
      select: { id: true, title: true, sceneId: true, scene: { select: { title: true } } },
    });
    if (!topic) throw new NotFoundException('学习话题不存在');

    const existing = await this.prisma.adminTask.findFirst({
      where: {
        type: WARMUP_PIPELINE_GENERATE_JOB,
        targetType: 'training_topic',
        targetId: topic.id,
        status: { in: [AdminTaskStatus.queued, AdminTaskStatus.running] },
      },
      orderBy: { createdAt: 'desc' },
    });
    if (existing) return { ...existing, reused: true };

    const task = await this.prisma.adminTask.create({
      data: {
        type: WARMUP_PIPELINE_GENERATE_JOB,
        title: `生成知识点练习：${topic.title}`,
        targetType: 'training_topic',
        targetId: topic.id,
        createdById,
        totalItems: 3,
        payload: { topicId: topic.id, sceneId: topic.sceneId, createdById } as Prisma.InputJsonValue,
      },
    });
    const job = await this.contentQueue.add(WARMUP_PIPELINE_GENERATE_JOB, {
      taskId: task.id,
      topicId: topic.id,
      sceneId: topic.sceneId,
      createdById,
    });
    await this.prisma.adminTask.update({ where: { id: task.id }, data: { bullJobId: job.id } });
    await this.log(task.id, 'info', `「${topic.scene.title} / ${topic.title}」知识点练习已加入后台队列`, { step: 'queued' });
    return { ...task, bullJobId: job.id, reused: false };
  }

  async enqueueListeningPipelineFromText(
    topicId: string,
    createdById: string,
    input: {
      text: string;
      provider: string;
      model: string;
      voiceId?: string;
      params?: Record<string, unknown>;
      forceWhisperTimestamps?: boolean;
      sttProviderId?: string;
    },
  ) {
    const topic = await this.requireListeningTopic(topicId);
    const existing = await this.findActiveListeningPipelineTask(topic.id);
    if (existing) return { ...existing, reused: true };

    const text = input.text?.trim();
    if (!text) throw new BadRequestException('请先提供英文文章');
    if (!input.provider?.trim() || !input.model?.trim()) {
      throw new BadRequestException('请先选择 TTS 供应商与模型');
    }

    const payload = {
      topicId: topic.id,
      sceneId: topic.sceneId,
      createdById,
      text,
      provider: input.provider,
      model: input.model,
      voiceId: input.voiceId,
      params: input.params ?? {},
      forceWhisperTimestamps: Boolean(input.forceWhisperTimestamps),
      sttProviderId: input.sttProviderId?.trim() || undefined,
    };

    const task = await this.prisma.adminTask.create({
      data: {
        type: LISTENING_PIPELINE_FROM_TEXT_JOB,
        title: `生成听力音频与时间轴：${topic.title}`,
        targetType: 'training_topic',
        targetId: topic.id,
        createdById,
        totalItems: 3,
        payload: payload as Prisma.InputJsonValue,
      },
    });
    const job = await this.contentQueue.add(LISTENING_PIPELINE_FROM_TEXT_JOB, {
      taskId: task.id,
      topicId: topic.id,
      createdById,
      ...payload,
    }, {
      // 覆盖本地 Whisper 最长约 1h 的 STT；避免 BullMQ 默认 lock 过早判定 stalled
      attempts: 1,
    });
    await this.prisma.adminTask.update({ where: { id: task.id }, data: { bullJobId: job.id } });
    await this.log(task.id, 'info', `「${topic.scene.title} / ${topic.title}」听力文本生成任务已加入后台队列`, { step: 'queued' });
    return { ...task, bullJobId: job.id, reused: false };
  }

  async enqueueListeningPipelineFromAudio(
    topicId: string,
    createdById: string,
    input: {
      assetId: string;
      language?: string;
      fileName?: string;
      mimeType?: string;
      sttProviderId?: string;
    },
  ) {
    const topic = await this.requireListeningTopic(topicId);
    const existing = await this.findActiveListeningPipelineTask(topic.id);
    if (existing) return { ...existing, reused: true };

    if (!input.assetId?.trim()) throw new BadRequestException('缺少音频资产');

    const payload = {
      topicId: topic.id,
      sceneId: topic.sceneId,
      createdById,
      assetId: input.assetId,
      language: input.language ?? 'en',
      fileName: input.fileName,
      mimeType: input.mimeType,
      sttProviderId: input.sttProviderId?.trim() || undefined,
    };

    const task = await this.prisma.adminTask.create({
      data: {
        type: LISTENING_PIPELINE_FROM_AUDIO_JOB,
        title: `提取听力时间轴：${topic.title}`,
        targetType: 'training_topic',
        targetId: topic.id,
        createdById,
        totalItems: 3,
        payload: payload as Prisma.InputJsonValue,
      },
    });
    const job = await this.contentQueue.add(LISTENING_PIPELINE_FROM_AUDIO_JOB, {
      taskId: task.id,
      topicId: topic.id,
      createdById,
      ...payload,
    }, {
      attempts: 1,
    });
    await this.prisma.adminTask.update({ where: { id: task.id }, data: { bullJobId: job.id } });
    await this.log(task.id, 'info', `「${topic.scene.title} / ${topic.title}」听力时间轴提取任务已加入后台队列`, { step: 'queued' });
    return { ...task, bullJobId: job.id, reused: false };
  }

  async enqueueListeningTranslateTranscript(
    topicId: string,
    createdById: string,
    input: {
      onlyMissing?: boolean;
      transcript?: Array<Record<string, unknown>>;
    },
  ) {
    const topic = await this.requireListeningTopic(topicId);
    const existing = await this.findActiveListeningTranslateTask(topic.id);
    if (existing) return { ...existing, reused: true };

    const onlyMissing = Boolean(input.onlyMissing);
    const snapshotCount = Array.isArray(input.transcript) ? input.transcript.length : 0;
    const payload = {
      topicId: topic.id,
      sceneId: topic.sceneId,
      createdById,
      onlyMissing,
      transcript: Array.isArray(input.transcript) ? input.transcript : undefined,
    };

    const task = await this.prisma.adminTask.create({
      data: {
        type: LISTENING_TRANSLATE_TRANSCRIPT_JOB,
        title: `${onlyMissing ? '补全' : '全部'}听力字幕翻译：${topic.title}`,
        targetType: 'training_topic',
        targetId: topic.id,
        createdById,
        totalItems: snapshotCount || 1,
        payload: payload as Prisma.InputJsonValue,
      },
    });
    const job = await this.contentQueue.add(LISTENING_TRANSLATE_TRANSCRIPT_JOB, {
      taskId: task.id,
      topicId: topic.id,
      createdById,
      onlyMissing,
      transcript: payload.transcript,
    }, { attempts: 1 });
    await this.prisma.adminTask.update({ where: { id: task.id }, data: { bullJobId: job.id } });
    await this.log(
      task.id,
      'info',
      `「${topic.scene.title} / ${topic.title}」听力字幕翻译任务已加入后台队列`,
      { step: 'queued' },
    );
    return { ...task, bullJobId: job.id, reused: false };
  }

  private async requireListeningTopic(topicId: string) {
    const topic = await this.prisma.trainingTopic.findUnique({
      where: { id: topicId },
      select: {
        id: true,
        title: true,
        sceneId: true,
        activityType: true,
        scene: { select: { title: true, contentMode: true } },
      },
    });
    if (!topic) throw new NotFoundException('学习话题不存在');
    if (topic.activityType !== 'listening' && topic.scene.contentMode !== 'listening') {
      throw new BadRequestException('仅听力话题支持音频与时间轴生成');
    }
    return topic;
  }

  private findActiveListeningPipelineTask(topicId: string) {
    return this.prisma.adminTask.findFirst({
      where: {
        type: { in: [LISTENING_PIPELINE_FROM_TEXT_JOB, LISTENING_PIPELINE_FROM_AUDIO_JOB] },
        targetType: 'training_topic',
        targetId: topicId,
        status: { in: [AdminTaskStatus.queued, AdminTaskStatus.running] },
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  private findActiveListeningTranslateTask(topicId: string) {
    return this.prisma.adminTask.findFirst({
      where: {
        type: LISTENING_TRANSLATE_TRANSCRIPT_JOB,
        targetType: 'training_topic',
        targetId: topicId,
        status: { in: [AdminTaskStatus.queued, AdminTaskStatus.running] },
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  /**
   * 场景批量生成：为该场景下所有话题执行「教学文档 + 知识点训练」补齐任务。
   * 每个话题两项子任务，总计 totalItems = 话题数 × 2。
   */
  async enqueueSceneTopicBatchGenerate(sceneId: string, createdById?: string) {
    const scene = await this.prisma.scene.findUnique({ where: { id: sceneId }, select: { id: true, title: true } });
    if (!scene) throw new NotFoundException('学习包不存在');

    const topicCount = await this.prisma.trainingTopic.count({ where: { sceneId } });
    if (!topicCount) throw new BadRequestException('学习包下没有训练话题');

    const existing = await this.prisma.adminTask.findFirst({
      where: {
        type: SCENE_TOPIC_BATCH_GENERATE_JOB,
        targetType: 'scene',
        targetId: scene.id,
        status: { in: [AdminTaskStatus.queued, AdminTaskStatus.running] },
      },
      orderBy: { createdAt: 'desc' },
    });
    if (existing) return { ...existing, reused: true };

    const task = await this.prisma.adminTask.create({
      data: {
        type: SCENE_TOPIC_BATCH_GENERATE_JOB,
        title: `批量生成学习包内容：${scene.title}`,
        targetType: 'scene',
        targetId: scene.id,
        createdById,
        totalItems: topicCount * 2,
        payload: { sceneId: scene.id, createdById } as Prisma.InputJsonValue,
      },
    });
    const job = await this.contentQueue.add(SCENE_TOPIC_BATCH_GENERATE_JOB, {
      taskId: task.id,
      sceneId: scene.id,
      createdById,
    });
    await this.prisma.adminTask.update({ where: { id: task.id }, data: { bullJobId: job.id } });
    await this.log(task.id, 'info', `「${scene.title}」批量生成任务已加入后台队列（${topicCount} 个话题）`, { step: 'queued' });
    return { ...task, bullJobId: job.id, reused: false };
  }

  async enqueueVocabularyCsvImport(words: string[], createdById?: string) {
    const uniqueWords = [...new Set(words.map(w => w.trim()).filter(Boolean))];
    if (uniqueWords.length === 0) {
      throw new BadRequestException('CSV 中没有有效的词汇');
    }

    const task = await this.prisma.adminTask.create({
      data: {
        type: VOCABULARY_CSV_IMPORT_JOB,
        title: `批量导入词汇（${uniqueWords.length} 个）`,
        targetType: 'vocabulary',
        createdById,
        totalItems: uniqueWords.length,
        payload: { words: uniqueWords } as Prisma.InputJsonValue,
      },
    });

    const job = await this.vocabularyImportQueue.add(VOCABULARY_CSV_IMPORT_JOB, {
      taskId: task.id,
      words: uniqueWords,
    });

    await this.prisma.adminTask.update({
      where: { id: task.id },
      data: { bullJobId: job.id },
    });

    await this.log(task.id, 'info', '词汇 CSV 导入任务已加入 Redis 队列', { step: 'queued', meta: { count: uniqueWords.length } });
    return { ...task, bullJobId: job.id };
  }

  private scopeTitle(base: string, label: string, count: number, unit: string) {
    return `${base}（${label}，${count} ${unit}）`;
  }

  private async reuseScopedTask(type: string, filterKey: string, keyOf: (raw: unknown) => string) {
    const active = await this.prisma.adminTask.findMany({
      where: { type, status: { in: [AdminTaskStatus.queued, AdminTaskStatus.running] } },
      orderBy: { createdAt: 'desc' },
    });
    return active.find((task) => keyOf((task.payload as { libraryFilter?: unknown } | null)?.libraryFilter) === filterKey) ?? null;
  }

  private async vocabularyScopeMeta(raw?: VocabularyLibraryFilter) {
    const filter = normalizeVocabularyFilter(raw);
    const [label, matchedCount] = await Promise.all([
      describeVocabularyFilter(this.prisma, filter),
      countVocabularyMatches(this.prisma, filter),
    ]);
    if (!matchedCount) throw new BadRequestException(`当前筛选没有命中词汇（${label}）`);
    return {
      filter,
      label,
      matchedCount,
      payload: { libraryFilter: filter, libraryFilterLabel: label, matchedCount },
    };
  }

  private async textScopeMeta(raw: TextLibraryFilter | undefined, kind: '句块' | '句式') {
    const filter = normalizeTextFilter(raw);
    const [label, matchedCount] = await Promise.all([
      describeTextFilter(this.prisma, filter, kind),
      kind === '句块' ? countChunkMatches(this.prisma, filter) : countPatternMatches(this.prisma, filter),
    ]);
    if (!matchedCount) throw new BadRequestException(`当前筛选没有命中${kind}（${label}）`);
    return {
      filter,
      label,
      matchedCount,
      payload: { libraryFilter: filter, libraryFilterLabel: label, matchedCount },
    };
  }

  async enqueueLibraryFieldBatch(createdById: string | undefined, input: {
    kind: 'vocabulary' | 'chunk' | 'pattern';
    mode: 'fill' | 'regenerate' | 'normalize';
    fields: string[];
    filter?: VocabularyLibraryFilter & TextLibraryFilter;
    targetIds?: string[];
  }) {
    const allowed = input.kind === 'vocabulary'
      ? ['meaning', 'description', 'examples', 'definition', 'pronunciation', 'difficulty', 'dictionary']
      : ['meaning', 'description', 'examples'];
    const fields = [...new Set(input.fields.filter((field) => allowed.includes(field)))] as Array<keyof typeof LIBRARY_FIELD_LABEL>;
    if (!fields.length) throw new BadRequestException('请至少选择一个字段');
    const scope = input.kind === 'vocabulary'
      ? await this.vocabularyScopeMeta(input.filter)
      : await this.textScopeMeta(input.filter, input.kind === 'chunk' ? '句块' : '句式');
    const screened = Boolean(scope.filter.screenMode && scope.filter.screenFields?.length);
    const targetIds = input.targetIds?.length
      ? [...new Set(input.targetIds)]
      : screened
        ? input.kind === 'chunk'
          ? await listChunkIds(this.prisma, scope.filter)
          : input.kind === 'pattern'
            ? await listPatternIds(this.prisma, scope.filter)
            : await listVocabularyIds(this.prisma, scope.filter)
        : undefined;
    if (targetIds && !targetIds.length) throw new BadRequestException('筛查结果是空的，没有可执行的记录');
    const totalItems = targetIds?.length ?? scope.matchedCount;
    const modeLabel = input.mode === 'fill' ? '补全缺失' : input.mode === 'normalize' ? '检查规范' : '重新生成';
    const fieldLabel = fields.map((field) => LIBRARY_FIELD_LABEL[field]).join('、');
    const unit = input.kind === 'vocabulary' ? '个词汇' : input.kind === 'chunk' ? '个句块' : '个句式';
    const task = await this.prisma.adminTask.create({
      data: {
        type: LIBRARY_FIELD_BATCH_JOB,
        title: `${modeLabel}：${fieldLabel}（${scope.label}，${totalItems} ${unit}）`,
        targetType: input.kind,
        createdById,
        totalItems,
        payload: {
          ...scope.payload,
          matchedCount: totalItems,
          kind: input.kind,
          mode: input.mode,
          fields,
          fieldLabels: fields.map((field) => LIBRARY_FIELD_LABEL[field]),
          ...(targetIds ? { targetIds, applyScreenedSet: true } : {}),
        } as Prisma.InputJsonValue,
      },
    });
    const job = await this.vocabularyImportQueue.add(LIBRARY_FIELD_BATCH_JOB, { taskId: task.id });
    await this.prisma.adminTask.update({ where: { id: task.id }, data: { bullJobId: job.id } });
    await this.log(task.id, 'info', targetIds
      ? `字段批量任务已加入队列：直接处理筛查结果 ${totalItems} 条，${modeLabel} ${fieldLabel}`
      : `字段批量任务已加入队列：${modeLabel} ${fieldLabel}`, { step: 'queued', meta: scope.payload });
    return task;
  }

  /** 按当前词汇筛选结果，为缺失讲解/描述或例句的记录创建 AI 富化任务。 */
  async enqueueVocabularyMissingMeaningEnrich(createdById?: string, filter?: VocabularyLibraryFilter) {
    const scope = await this.vocabularyScopeMeta(filter);
    const task = await this.prisma.adminTask.create({
      data: {
        type: VOCABULARY_MISSING_MEANING_ENRICH_JOB,
        title: this.scopeTitle('检查并 AI 富化词汇讲解/描述与例句', scope.label, scope.matchedCount, '个'),
        targetType: 'vocabulary',
        createdById,
        totalItems: scope.matchedCount,
        payload: scope.payload as Prisma.InputJsonValue,
      },
    });

    const job = await this.vocabularyImportQueue.add(VOCABULARY_MISSING_MEANING_ENRICH_JOB, { taskId: task.id });
    await this.prisma.adminTask.update({ where: { id: task.id }, data: { bullJobId: job.id } });
    await this.log(task.id, 'info', `词汇讲解/描述与例句检查已加入队列。范围：${scope.label}，命中 ${scope.matchedCount} 个（跨分页）`, {
      step: 'queued', meta: scope.payload,
    });
    return { ...task, bullJobId: job.id };
  }

  /** 只补齐当前筛选结果里缺失的词汇讲解；与单条 AI 富化共用同一提示词和生成规范。 */
  async enqueueVocabularyDescriptionEnrich(createdById?: string, filter?: VocabularyLibraryFilter) {
    const scope = await this.vocabularyScopeMeta(filter);
    const task = await this.prisma.adminTask.create({
      data: {
        type: VOCABULARY_DESCRIPTION_ENRICH_JOB,
        title: this.scopeTitle('补齐词汇讲解 / 描述', scope.label, scope.matchedCount, '个'),
        targetType: 'vocabulary',
        createdById,
        totalItems: scope.matchedCount,
        payload: { ...scope.payload, field: 'description' } as Prisma.InputJsonValue,
      },
    });
    const job = await this.vocabularyImportQueue.add(VOCABULARY_DESCRIPTION_ENRICH_JOB, { taskId: task.id });
    await this.prisma.adminTask.update({ where: { id: task.id }, data: { bullJobId: job.id } });
    await this.log(task.id, 'info', `词汇讲解 / 描述补齐已加入队列。范围：${scope.label}，命中 ${scope.matchedCount} 个（跨分页）`, {
      step: 'queued', meta: scope.payload,
    });
    return { ...task, bullJobId: job.id };
  }

  /** 按当前词汇筛选结果，为例句缺中文翻译 / 释义过长的记录创建轻量修补任务。 */
  async enqueueVocabularyPolish(createdById?: string, filter?: VocabularyLibraryFilter) {
    const scope = await this.vocabularyScopeMeta(filter);
    const task = await this.prisma.adminTask.create({
      data: {
        type: VOCABULARY_POLISH_JOB,
        title: this.scopeTitle('词汇例句翻译补全与释义精简', scope.label, scope.matchedCount, '个'),
        targetType: 'vocabulary',
        createdById,
        totalItems: scope.matchedCount,
        payload: scope.payload as Prisma.InputJsonValue,
      },
    });

    const job = await this.vocabularyImportQueue.add(VOCABULARY_POLISH_JOB, { taskId: task.id });
    await this.prisma.adminTask.update({ where: { id: task.id }, data: { bullJobId: job.id } });
    await this.log(task.id, 'info', `词汇例句翻译补全与释义精简已加入队列。范围：${scope.label}，命中 ${scope.matchedCount} 个（跨分页）`, {
      step: 'queued', meta: scope.payload,
    });
    return { ...task, bullJobId: job.id };
  }

  /** 只重写中文释义：在当前筛选结果中扫描 meaning 含 other 的词汇。 */
  async enqueueVocabularyMeaningOtherRewrite(createdById?: string, filter?: VocabularyLibraryFilter) {
    const scope = await this.vocabularyScopeMeta(filter);
    const task = await this.prisma.adminTask.create({
      data: {
        type: VOCABULARY_MEANING_OTHER_REWRITE_JOB,
        title: this.scopeTitle('重写含 other 的中文释义', scope.label, scope.matchedCount, '个'),
        targetType: 'vocabulary',
        createdById,
        totalItems: scope.matchedCount,
        payload: scope.payload as Prisma.InputJsonValue,
      },
    });

    const job = await this.vocabularyImportQueue.add(VOCABULARY_MEANING_OTHER_REWRITE_JOB, { taskId: task.id });
    await this.prisma.adminTask.update({ where: { id: task.id }, data: { bullJobId: job.id } });
    await this.log(task.id, 'info', `含 other 中文释义重写已加入队列。范围：${scope.label}，命中 ${scope.matchedCount} 个（跨分页）`, {
      step: 'queued', meta: scope.payload,
    });
    return { ...task, bullJobId: job.id };
  }

  /** 只重写中文释义：在当前筛选结果中扫描缺词性前缀的释义。 */
  async enqueueVocabularyMeaningPosRewrite(createdById?: string, filter?: VocabularyLibraryFilter) {
    const scope = await this.vocabularyScopeMeta(filter);
    const task = await this.prisma.adminTask.create({
      data: {
        type: VOCABULARY_MEANING_POS_REWRITE_JOB,
        title: this.scopeTitle('重写缺词性前缀的中文释义', scope.label, scope.matchedCount, '个'),
        targetType: 'vocabulary',
        createdById,
        totalItems: scope.matchedCount,
        payload: scope.payload as Prisma.InputJsonValue,
      },
    });

    const job = await this.vocabularyImportQueue.add(VOCABULARY_MEANING_POS_REWRITE_JOB, { taskId: task.id });
    await this.prisma.adminTask.update({ where: { id: task.id }, data: { bullJobId: job.id } });
    await this.log(task.id, 'info', `缺词性前缀中文释义重写已加入队列。范围：${scope.label}，命中 ${scope.matchedCount} 个（跨分页）`, {
      step: 'queued', meta: scope.payload,
    });
    return { ...task, bullJobId: job.id };
  }

  /** 审查当前筛选结果中的中文释义，优先保留并前置核心常用义项。 */
  async enqueueVocabularyMeaningPriorityReview(createdById?: string, filter?: VocabularyLibraryFilter) {
    const normalized = normalizeVocabularyFilter(filter);
    const active = await this.reuseScopedTask(
      VOCABULARY_MEANING_PRIORITY_REVIEW_JOB,
      vocabularyFilterKey(normalized),
      vocabularyFilterKey,
    );
    if (active) return { ...active, reused: true };

    const scope = await this.vocabularyScopeMeta(normalized);
    const task = await this.prisma.adminTask.create({
      data: {
        type: VOCABULARY_MEANING_PRIORITY_REVIEW_JOB,
        title: this.scopeTitle('审查并整理词汇中文释义', scope.label, scope.matchedCount, '个'),
        targetType: 'vocabulary',
        createdById,
        totalItems: scope.matchedCount,
        payload: { ...scope.payload, scope: 'filtered', policyVersion: 1 } as Prisma.InputJsonValue,
      },
    });

    const job = await this.vocabularyImportQueue.add(VOCABULARY_MEANING_PRIORITY_REVIEW_JOB, { taskId: task.id });
    await this.prisma.adminTask.update({ where: { id: task.id }, data: { bullJobId: job.id } });
    await this.log(task.id, 'info', `核心释义优先级检查已加入队列。范围：${scope.label}，命中 ${scope.matchedCount} 个（跨分页）`, {
      step: 'queued', meta: scope.payload,
    });
    return { ...task, bullJobId: job.id, reused: false };
  }

  /** 用当前学习标准重新生成筛选命中词汇的释义与例句；用于迁移旧的词典直灌内容。 */
  async enqueueVocabularyLearnerContentRegenerate(createdById?: string, filter?: VocabularyLibraryFilter) {
    const normalized = normalizeVocabularyFilter(filter);
    const active = await this.reuseScopedTask(
      VOCABULARY_LEARNER_CONTENT_REGENERATE_JOB,
      vocabularyFilterKey(normalized),
      vocabularyFilterKey,
    );
    if (active) return { ...active, reused: true };

    const scope = await this.vocabularyScopeMeta(normalized);
    const task = await this.prisma.adminTask.create({
      data: {
        type: VOCABULARY_LEARNER_CONTENT_REGENERATE_JOB,
        title: this.scopeTitle('按学习标准重新生成词汇内容', scope.label, scope.matchedCount, '个'),
        targetType: 'vocabulary',
        createdById,
        totalItems: scope.matchedCount,
        payload: { ...scope.payload, scope: 'filtered', policyVersion: 2 } as Prisma.InputJsonValue,
      },
    });
    const job = await this.vocabularyImportQueue.add(VOCABULARY_LEARNER_CONTENT_REGENERATE_JOB, { taskId: task.id });
    await this.prisma.adminTask.update({ where: { id: task.id }, data: { bullJobId: job.id } });
    await this.log(task.id, 'info', `${scope.matchedCount} 个词汇将重写为学习版核心释义与原创例句。范围：${scope.label}。讲解、音标/发音等字段保持不变`, {
      step: 'queued', meta: scope.payload,
    });
    return { ...task, bullJobId: job.id, reused: false };
  }

  private async recoverInterruptedVocabularyDifficultyTasks() {
    const tasks = await this.prisma.adminTask.findMany({
      where: {
        type: VOCABULARY_DIFFICULTY_RECLASSIFY_JOB,
        status: { in: [AdminTaskStatus.queued, AdminTaskStatus.running] },
      },
      select: { id: true, bullJobId: true, processedItems: true, totalItems: true },
    });

    for (const task of tasks) {
      try {
        const existingJob = task.bullJobId ? await this.vocabularyImportQueue.getJob(task.bullJobId) : null;
        const existingState = existingJob ? await existingJob.getState() : null;
        if (existingJob && ['active', 'waiting', 'prioritized', 'delayed', 'waiting-children'].includes(existingState)) {
          continue;
        }
        if (existingJob) await existingJob.remove().catch(() => undefined);

        const recoveryJobId = `resume-${task.id}`;
        const previousRecoveryJob = await this.vocabularyImportQueue.getJob(recoveryJobId);
        if (previousRecoveryJob) {
          const state = await previousRecoveryJob.getState();
          if (['completed', 'failed'].includes(state)) await previousRecoveryJob.remove().catch(() => undefined);
        }
        const job = await this.vocabularyImportQueue.add(
          VOCABULARY_DIFFICULTY_RECLASSIFY_JOB,
          { taskId: task.id },
          { jobId: recoveryJobId },
        );
        await this.prisma.adminTask.update({
          where: { id: task.id },
          data: { bullJobId: job.id, currentStep: `resume:${task.processedItems}/${task.totalItems}` },
        });
        await this.log(task.id, 'warn', `后端重启后已从 ${task.processedItems}/${task.totalItems} 的检查点重新入队`, {
          step: 'resumed', meta: { processedItems: task.processedItems, totalItems: task.totalItems },
        });
      } catch (error) {
        this.logger.error(`Failed to recover vocabulary difficulty task ${task.id}`, error instanceof Error ? error.stack : String(error));
      }
    }
  }

  async enqueueVocabularyBilingualDefinitionEnrich(createdById?: string, filter?: VocabularyLibraryFilter) {
    const normalized = normalizeVocabularyFilter(filter);
    const existing = await this.reuseScopedTask(
      VOCABULARY_BILINGUAL_DEFINITION_ENRICH_JOB,
      vocabularyFilterKey(normalized),
      vocabularyFilterKey,
    );
    if (existing) return { ...existing, reused: true };

    const scope = await this.vocabularyScopeMeta(normalized);
    const task = await this.prisma.adminTask.create({
      data: {
        type: VOCABULARY_BILINGUAL_DEFINITION_ENRICH_JOB,
        title: this.scopeTitle('词典+AI 富化未双语英文释义', scope.label, scope.matchedCount, '个'),
        targetType: 'vocabulary',
        createdById,
        totalItems: scope.matchedCount,
        payload: scope.payload as Prisma.InputJsonValue,
      },
    });
    const job = await this.vocabularyImportQueue.add(VOCABULARY_BILINGUAL_DEFINITION_ENRICH_JOB, { taskId: task.id });
    await this.prisma.adminTask.update({ where: { id: task.id }, data: { bullJobId: job.id } });
    await this.log(task.id, 'info', `未双语英文释义富化已加入队列。范围：${scope.label}，命中 ${scope.matchedCount} 个（跨分页）`, {
      step: 'queued', meta: scope.payload,
    });
    return { ...task, bullJobId: job.id, reused: false };
  }

  async enqueueVocabularyDifficultyReclassify(createdById?: string, filter?: VocabularyLibraryFilter) {
    const normalized = normalizeVocabularyFilter(filter);
    const existing = await this.reuseScopedTask(
      VOCABULARY_DIFFICULTY_RECLASSIFY_JOB,
      vocabularyFilterKey(normalized),
      vocabularyFilterKey,
    );
    if (existing) return { ...existing, reused: true };

    const scope = await this.vocabularyScopeMeta(normalized);
    const ids = await listVocabularyIds(this.prisma, scope.filter);
    const pendingCount = await countVocabularyInIds(this.prisma, ids, {
      difficulty: 'L1',
      difficultyReviewedAt: null,
    });
    if (!pendingCount) {
      throw new BadRequestException(`当前筛选命中 ${scope.matchedCount} 个词汇（${scope.label}），其中没有尚未复核的 L1`);
    }

    const task = await this.prisma.adminTask.create({
      data: {
        type: VOCABULARY_DIFFICULTY_RECLASSIFY_JOB,
        title: this.scopeTitle('词典+AI 复核未检查的 L1 词汇', scope.label, pendingCount, '个'),
        targetType: 'vocabulary',
        createdById,
        totalItems: pendingCount,
        payload: { ...scope.payload, scope: 'unreviewed-l1', scopeVersion: 1, pendingCount } as Prisma.InputJsonValue,
      },
    });
    const job = await this.vocabularyImportQueue.add(VOCABULARY_DIFFICULTY_RECLASSIFY_JOB, { taskId: task.id });
    await this.prisma.adminTask.update({ where: { id: task.id }, data: { bullJobId: job.id } });
    await this.log(task.id, 'info', `${pendingCount} 个未复核 L1 词汇已加入难度检查队列。范围：${scope.label}，筛选命中 ${scope.matchedCount} 个`, {
      step: 'queued', meta: { ...scope.payload, pendingCount },
    });
    return { ...task, bullJobId: job.id, reused: false };
  }

  async enqueueVocabularyDictionaryPronunciationSync(createdById?: string, filter?: VocabularyLibraryFilter) {
    const scope = await this.vocabularyScopeMeta(filter);
    const task = await this.prisma.adminTask.create({
      data: {
        type: VOCABULARY_DICTIONARY_PRONUNCIATION_SYNC_JOB,
        title: this.scopeTitle('同步词典音标与发音', scope.label, scope.matchedCount, '个'),
        targetType: 'vocabulary',
        createdById,
        totalItems: scope.matchedCount,
        payload: scope.payload as Prisma.InputJsonValue,
      },
    });
    const job = await this.vocabularyImportQueue.add(VOCABULARY_DICTIONARY_PRONUNCIATION_SYNC_JOB, { taskId: task.id });
    await this.prisma.adminTask.update({ where: { id: task.id }, data: { bullJobId: job.id } });
    await this.log(task.id, 'info', `词典音标与发音同步已加入队列。范围：${scope.label}，命中 ${scope.matchedCount} 个（跨分页）`, {
      step: 'queued', meta: scope.payload,
    });
    return { ...task, bullJobId: job.id };
  }

  /** 按当前句块筛选结果，为缺失中文释义、讲解/描述或例句的记录创建 AI 富化任务。 */
  async enqueueChunkMissingMeaningEnrich(createdById?: string, filter?: TextLibraryFilter) {
    const scope = await this.textScopeMeta(filter, '句块');
    const task = await this.prisma.adminTask.create({
      data: {
        type: CHUNK_MISSING_MEANING_ENRICH_JOB,
        title: this.scopeTitle('检查并 AI 富化句块中文释义、讲解与例句', scope.label, scope.matchedCount, '个'),
        targetType: 'chunk',
        createdById,
        totalItems: scope.matchedCount,
        payload: scope.payload as Prisma.InputJsonValue,
      },
    });
    const job = await this.vocabularyImportQueue.add(CHUNK_MISSING_MEANING_ENRICH_JOB, { taskId: task.id });
    await this.prisma.adminTask.update({ where: { id: task.id }, data: { bullJobId: job.id } });
    await this.log(task.id, 'info', `句块中文释义、讲解与例句检查已加入队列。范围：${scope.label}，命中 ${scope.matchedCount} 个（跨分页）`, {
      step: 'queued', meta: scope.payload,
    });
    return { ...task, bullJobId: job.id };
  }

  /** 重写当前筛选结果中的句块中文释义；严格只写 meaning。 */
  async enqueueChunkMeaningRewrite(createdById?: string, filter?: TextLibraryFilter) {
    const scope = await this.textScopeMeta(filter, '句块');
    const task = await this.prisma.adminTask.create({
      data: {
        type: CHUNK_MEANING_REWRITE_JOB,
        title: this.scopeTitle('AI 重写句块中文释义', scope.label, scope.matchedCount, '个'),
        targetType: 'chunk',
        createdById,
        totalItems: scope.matchedCount,
        payload: { ...scope.payload, fields: ['meaning'] } as Prisma.InputJsonValue,
      },
    });
    const job = await this.vocabularyImportQueue.add(CHUNK_MEANING_REWRITE_JOB, { taskId: task.id });
    await this.prisma.adminTask.update({ where: { id: task.id }, data: { bullJobId: job.id } });
    await this.log(task.id, 'info', `已将 ${scope.matchedCount} 个句块加入中文释义重写队列。范围：${scope.label}。任务只更新 meaning 字段`, {
      step: 'queued', meta: scope.payload,
    });
    return { ...task, bullJobId: job.id };
  }

  /** 按当前句式筛选结果，为缺失中文释义、讲解/描述或例句的记录创建 AI 富化任务。 */
  async enqueuePatternMissingMeaningEnrich(createdById?: string, filter?: TextLibraryFilter) {
    const scope = await this.textScopeMeta(filter, '句式');
    const task = await this.prisma.adminTask.create({
      data: {
        type: PATTERN_MISSING_MEANING_ENRICH_JOB,
        title: this.scopeTitle('检查并 AI 富化句型中文释义、讲解与例句', scope.label, scope.matchedCount, '个'),
        targetType: 'sentence_pattern',
        createdById,
        totalItems: scope.matchedCount,
        payload: scope.payload as Prisma.InputJsonValue,
      },
    });
    const job = await this.vocabularyImportQueue.add(PATTERN_MISSING_MEANING_ENRICH_JOB, { taskId: task.id });
    await this.prisma.adminTask.update({ where: { id: task.id }, data: { bullJobId: job.id } });
    await this.log(task.id, 'info', `句型中文释义、讲解与例句检查已加入队列。范围：${scope.label}，命中 ${scope.matchedCount} 个（跨分页）`, {
      step: 'queued', meta: scope.payload,
    });
    return { ...task, bullJobId: job.id };
  }

  async enqueueFileAssetInspection(createdById: string, minAgeDays = 7) {
    const safeDays = Number.isFinite(minAgeDays)
      ? Math.min(Math.max(Math.floor(minAgeDays), 1), 365)
      : 7;
    const task = await this.prisma.adminTask.create({
      data: {
        type: FILE_ASSET_INSPECT_JOB,
        title: '检查未使用的文件资源',
        targetType: 'file_asset',
        createdById,
        payload: { minAgeDays: safeDays } as Prisma.InputJsonValue,
      },
    });
    const job = await this.contentQueue.add(FILE_ASSET_INSPECT_JOB, {
      taskId: task.id,
      minAgeDays: safeDays,
    });
    await this.prisma.adminTask.update({ where: { id: task.id }, data: { bullJobId: job.id } });
    await this.log(task.id, 'info', '资源检查任务已加入队列', { step: 'queued' });
    return { ...task, bullJobId: job.id };
  }

  async enqueueFileAssetCleanup(createdById: string, inspectionTaskId: string) {
    if (typeof inspectionTaskId !== 'string' || !inspectionTaskId.trim()) {
      throw new BadRequestException('inspectionTaskId 不能为空');
    }
    const inspection = await this.prisma.adminTask.findFirst({
      where: {
        id: inspectionTaskId,
        type: FILE_ASSET_INSPECT_JOB,
        status: AdminTaskStatus.completed,
      },
    });
    const candidateIds = (inspection?.summary as any)?.candidateIds;
    if (!inspection || !Array.isArray(candidateIds)) {
      throw new BadRequestException('请先完成一次资源检查，再清理该次检查结果');
    }
    const task = await this.prisma.adminTask.create({
      data: {
        type: FILE_ASSET_CLEANUP_JOB,
        title: `清理未使用的文件资源（${candidateIds.length} 项）`,
        targetType: 'file_asset',
        targetId: inspection.id,
        createdById,
        totalItems: candidateIds.length,
        payload: { inspectionTaskId: inspection.id, candidateIds } as Prisma.InputJsonValue,
      },
    });
    const job = await this.contentQueue.add(FILE_ASSET_CLEANUP_JOB, {
      taskId: task.id,
      candidateIds,
    });
    await this.prisma.adminTask.update({ where: { id: task.id }, data: { bullJobId: job.id } });
    await this.log(task.id, 'info', '资源清理任务已加入队列；执行时会逐项重新检查引用', { step: 'queued' });
    return { ...task, bullJobId: job.id };
  }

  async list(params: {

    type?: string;
    status?: AdminTaskStatus;
    statuses?: AdminTaskStatus[];
    page?: number;
    pageSize?: number;
  }) {
    const page = Math.max(1, params.page ?? 1);
    const pageSize = Math.min(100, Math.max(1, params.pageSize ?? 20));
    const statusFilter = params.statuses?.length
      ? { status: { in: params.statuses } }
      : (params.status ? { status: params.status } : {});
    const where: Prisma.AdminTaskWhereInput = {
      ...(params.type ? { type: params.type } : {}),
      ...statusFilter,
    };
    const [items, total] = await Promise.all([
      this.prisma.adminTask.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.adminTask.count({ where }),
    ]);
    return { items, total, page, pageSize, totalPages: Math.ceil(total / pageSize) };
  }

  async get(id: string) {
    const task = await this.prisma.adminTask.findUnique({
      where: { id },
      include: {
        logs: {
          orderBy: { createdAt: 'desc' },
          take: 100,
        },
      },
    });
    if (!task) throw new NotFoundException('任务不存在');

    // 任务完成时会写入 summary.usage；取消/中断的任务缺失，
    // 从最近一条 ai-usage 日志补齐（日志为累计值）。
    const summary = (task.summary ?? {}) as Record<string, any>;
    if (!summary.usage || (!summary.usage.calls && !summary.usage.totalTokens)) {
      const latestUsage = await this.prisma.adminTaskLog.findFirst({
        where: { taskId: id, step: 'ai-usage' },
        orderBy: { createdAt: 'desc' },
        select: { meta: true },
      });
      if (latestUsage?.meta) {
        summary.usage = latestUsage.meta as Prisma.InputJsonValue;
        task.summary = summary as Prisma.JsonValue;
      }
    }
    return task;
  }

  async retry(id: string, createdById?: string) {
    const task = await this.prisma.adminTask.findUnique({ where: { id } });
    if (!task) throw new NotFoundException('任务不存在');
    if (task.type === OFFLINE_MODEL_JOB && task.targetId) {
      const version = await this.offlineModels.retry(task.targetId, createdById || task.createdById);
      return this.get(version.taskId);
    }
    if (task.type === SCRIPT_VIDEO_RENDER_JOB && task.targetId) {
      const payload = task.payload as any;
      return this.enqueueScriptVideo(task.targetId, payload?.userId || createdById, payload?.frames || []);
    }
    if (task.type === NARRATIVE_VIDEO_RENDER_JOB) {
      const payload = task.payload as any;
      return this.enqueueNarrativeVideo(payload?.userId || createdById, payload?.frames || []);
    }
    if (task.type === WARMUP_PIPELINE_GENERATE_JOB && task.targetId && createdById) {
      return this.enqueueWarmupPipelineGenerate(task.targetId, createdById);
    }
    if (task.type === SCENE_TOPIC_BATCH_GENERATE_JOB && task.targetId && createdById) {
      return this.enqueueSceneTopicBatchGenerate(task.targetId, createdById);
    }
    if (task.type === LISTENING_PIPELINE_FROM_TEXT_JOB && task.targetId && createdById) {
      const payload = (task.payload ?? {}) as {
        text?: string;
        provider?: string;
        model?: string;
        voiceId?: string;
        params?: Record<string, unknown>;
        forceWhisperTimestamps?: boolean;
        sttProviderId?: string;
      };
      return this.enqueueListeningPipelineFromText(task.targetId, createdById, {
        text: String(payload.text ?? ''),
        provider: String(payload.provider ?? ''),
        model: String(payload.model ?? ''),
        voiceId: payload.voiceId,
        params: payload.params,
        forceWhisperTimestamps: payload.forceWhisperTimestamps,
        sttProviderId: payload.sttProviderId,
      });
    }
    if (task.type === LISTENING_PIPELINE_FROM_AUDIO_JOB && task.targetId && createdById) {
      const payload = (task.payload ?? {}) as {
        assetId?: string;
        language?: string;
        fileName?: string;
        mimeType?: string;
        sttProviderId?: string;
      };
      return this.enqueueListeningPipelineFromAudio(task.targetId, createdById, {
        assetId: String(payload.assetId ?? ''),
        language: payload.language,
        fileName: payload.fileName,
        mimeType: payload.mimeType,
        sttProviderId: payload.sttProviderId,
      });
    }
    if (task.type === LISTENING_TRANSLATE_TRANSCRIPT_JOB && task.targetId && createdById) {
      const payload = (task.payload ?? {}) as {
        onlyMissing?: boolean;
        transcript?: Array<Record<string, unknown>>;
      };
      return this.enqueueListeningTranslateTranscript(task.targetId, createdById, {
        onlyMissing: payload.onlyMissing,
        transcript: payload.transcript,
      });
    }
    const libraryFilter = (task.payload as { libraryFilter?: VocabularyLibraryFilter & TextLibraryFilter } | null)?.libraryFilter;
    if (task.type === LIBRARY_FIELD_BATCH_JOB) {
      const payload = (task.payload ?? {}) as {
        kind?: 'vocabulary' | 'chunk' | 'pattern';
        mode?: 'fill' | 'regenerate' | 'normalize';
        fields?: string[];
        targetIds?: string[];
      };
      return this.enqueueLibraryFieldBatch(createdById, {
        kind: payload.kind ?? 'vocabulary',
        mode: payload.mode === 'regenerate' ? 'regenerate' : payload.mode === 'normalize' ? 'normalize' : 'fill',
        fields: payload.fields ?? [],
        filter: libraryFilter,
        targetIds: payload.targetIds,
      });
    }
    if (task.type === VOCABULARY_MISSING_MEANING_ENRICH_JOB) {
      return this.enqueueVocabularyMissingMeaningEnrich(createdById, libraryFilter);
    }
    if (task.type === VOCABULARY_DESCRIPTION_ENRICH_JOB) {
      return this.enqueueVocabularyDescriptionEnrich(createdById, libraryFilter);
    }
    if (task.type === VOCABULARY_POLISH_JOB) {
      return this.enqueueVocabularyPolish(createdById, libraryFilter);
    }
    if (task.type === VOCABULARY_MEANING_OTHER_REWRITE_JOB) {
      return this.enqueueVocabularyMeaningOtherRewrite(createdById, libraryFilter);
    }
    if (task.type === VOCABULARY_MEANING_POS_REWRITE_JOB) {
      return this.enqueueVocabularyMeaningPosRewrite(createdById, libraryFilter);
    }
    if (task.type === VOCABULARY_MEANING_PRIORITY_REVIEW_JOB) {
      return this.enqueueVocabularyMeaningPriorityReview(createdById, libraryFilter);
    }
    if (task.type === VOCABULARY_LEARNER_CONTENT_REGENERATE_JOB) {
      return this.enqueueVocabularyLearnerContentRegenerate(createdById, libraryFilter);
    }
    if (task.type === VOCABULARY_BILINGUAL_DEFINITION_ENRICH_JOB) {
      return this.enqueueVocabularyBilingualDefinitionEnrich(createdById, libraryFilter);
    }
    if (task.type === VOCABULARY_DIFFICULTY_RECLASSIFY_JOB) {
      return this.enqueueVocabularyDifficultyReclassify(createdById, libraryFilter);
    }
    if (task.type === VOCABULARY_DICTIONARY_PRONUNCIATION_SYNC_JOB) {
      return this.enqueueVocabularyDictionaryPronunciationSync(createdById, libraryFilter);
    }
    if (task.type === CHUNK_MISSING_MEANING_ENRICH_JOB) {
      return this.enqueueChunkMissingMeaningEnrich(createdById, libraryFilter);
    }
    if (task.type === CHUNK_MEANING_REWRITE_JOB) {
      return this.enqueueChunkMeaningRewrite(createdById, libraryFilter);
    }
    if (task.type === PATTERN_MISSING_MEANING_ENRICH_JOB) {
      return this.enqueuePatternMissingMeaningEnrich(createdById, libraryFilter);
    }
    if (task.type === FILE_ASSET_INSPECT_JOB && createdById) {
      return this.enqueueFileAssetInspection(createdById, Number((task.payload as any)?.minAgeDays ?? 7));
    }
    if (task.type === FILE_ASSET_CLEANUP_JOB && task.targetId && createdById) {
      return this.enqueueFileAssetCleanup(createdById, task.targetId);
    }
    if (task.type === DICTIONARY_PRONUNCIATION_BATCH_REFRESH_JOB && createdById) {
      const payload = task.payload as any;
      return this.enqueueDictionaryPronunciationBatchRefresh(createdById, {
        page: payload?.page,
        search: payload?.search,
        filter: payload?.filter,
      });
    }
    if (task.type === DICTIONARY_AUDIO_BATCH_GENERATE_JOB && createdById) {
      const payload = task.payload as any;
      return this.enqueueDictionaryAudioBatch(createdById, {
        page: payload?.page,
        search: payload?.search,
        filter: payload?.filter,
      });
    }
    if (task.type === DICTIONARY_AUDIO_MIGRATE_TO_LIBRARY_JOB && createdById) {
      return this.enqueueDictionaryAudioLibraryMigration(createdById);
    }
    if (task.type === VOCABULARY_EXAMPLE_AUDIO_BATCH_GENERATE_JOB && createdById) {
      const payload = task.payload as any;
      return this.enqueueVocabularyExampleAudioBatch(createdById, {
        page: payload?.page,
        pageSize: payload?.pageSize,
        search: payload?.search,
        matchType: payload?.matchType,
        difficulty: payload?.difficulty,
        pronunciationStatus: payload?.pronunciationStatus,
        qualityIssue: payload?.qualityIssue,
        tag: payload?.tag,
        sceneId: payload?.sceneId,
        topicId: payload?.topicId,
      });
    }
    if (task.type !== CONTENT_PREPARE_JOB || task.targetType !== 'scene' || !task.targetId) {
      throw new NotFoundException('暂不支持重试该任务');
    }
    const retryItems = this.extractRetryItems(task.summary);
    return this.enqueueContentPrepare(task.targetId, createdById, {
      retryOfTaskId: task.id,
      retryItems: retryItems.total > 0 ? retryItems.items : undefined,
    });
  }

  async cancel(id: string) {
    const task = await this.prisma.adminTask.findUnique({ where: { id } });
    if (!task) throw new NotFoundException('任务不存在');
    if (task.status !== 'queued' && task.status !== 'running') {
      throw new NotFoundException('只能取消排队中或执行中的任务');
    }

    if (task.type === OFFLINE_MODEL_JOB && task.targetId) { await this.offlineModels.cancel(task.targetId, id); return this.get(id); }

    // First make cancellation durable. An active worker may not be removable,
    // but it must never be able to overwrite this state while removal runs.
    await this.prisma.adminTask.update({
      where: { id },
      data: {
        status: AdminTaskStatus.canceled,
        currentStep: 'canceled',
        finishedAt: new Date(),
        errorMessage: '任务已被管理员取消',
      },
    });

    // 从 BullMQ 队列中移除任务
    if (task.bullJobId) {
      try {
        const queue = this.getQueueForTask(task.type);
        const job = await queue.getJob(task.bullJobId);
        if (job) {
          await job.remove();
        }
      } catch {
        // 任务可能已经不存在于队列中，忽略错误
      }
    }

    await this.log(id, 'warn', '任务已被管理员取消', { step: 'canceled' });

    return this.get(id);
  }

  async markRunning(taskId: string, currentStep = 'scan') {
    const result = await this.prisma.adminTask.updateMany({
      where: { id: taskId, status: AdminTaskStatus.queued },
      data: {
        status: AdminTaskStatus.running,
        currentStep,
        startedAt: new Date(),
        errorMessage: null,
      },
    });
    return result.count > 0;
  }

  /**
   * Claim a queued task or resume a task whose worker was interrupted.
   * The returned counters are the durable checkpoint used by resumable jobs.
   */
  async beginOrResume(taskId: string, currentStep = 'scan') {
    const task = await this.prisma.adminTask.findUnique({
      where: { id: taskId },
      select: {
        id: true,
        status: true,
        currentStep: true,
        totalItems: true,
        processedItems: true,
        successItems: true,
        failedItems: true,
        startedAt: true,
        summary: true,
      },
    });
    if (!task || (task.status !== AdminTaskStatus.queued && task.status !== AdminTaskStatus.running)) return null;

    if (task.status === AdminTaskStatus.queued) {
      const claimed = await this.prisma.adminTask.updateMany({
        where: { id: taskId, status: AdminTaskStatus.queued },
        data: {
          status: AdminTaskStatus.running,
          currentStep,
          startedAt: task.startedAt ?? new Date(),
          errorMessage: null,
        },
      });
      if (!claimed.count) return null;
    } else {
      await this.prisma.adminTask.update({
        where: { id: taskId },
        data: { currentStep, errorMessage: null },
      });
    }

    return task;
  }

  async setProgress(taskId: string, data: {
    currentStep?: string;
    totalItems?: number;
    processedItems?: number;
    successItems?: number;
    failedItems?: number;
  }) {
    const totalItems = data.totalItems ?? 0;
    const processedItems = data.processedItems ?? 0;
    const progress = totalItems > 0 ? Math.min(99, Math.floor((processedItems / totalItems) * 100)) : 0;
    await this.prisma.adminTask.updateMany({
      where: { id: taskId, status: { not: AdminTaskStatus.canceled } },
      data: {
        ...data,
        progress,
      },
    });
  }

  async saveRunningSummary(taskId: string, summary: unknown) {
    await this.prisma.adminTask.updateMany({
      where: { id: taskId, status: AdminTaskStatus.running },
      data: { summary: summary as Prisma.InputJsonValue },
    });
  }

  async markCompleted(taskId: string, summary: unknown) {
    await this.prisma.adminTask.updateMany({
      where: { id: taskId, status: { not: AdminTaskStatus.canceled } },
      data: {
        status: AdminTaskStatus.completed,
        progress: 100,
        currentStep: 'completed',
        summary: summary as Prisma.InputJsonValue,
        finishedAt: new Date(),
      },
    });
  }

  async markFailed(taskId: string, error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    await this.prisma.adminTask.updateMany({
      where: { id: taskId, status: { not: AdminTaskStatus.canceled } },
      data: {
        status: AdminTaskStatus.failed,
        errorMessage: message,
        finishedAt: new Date(),
      },
    });
    await this.log(taskId, 'error', message, { step: 'failed' });
  }

  private extractRetryItems(summary: unknown) {
    const items = {
      vocabulary: [] as string[],
      chunk: [] as string[],
      pattern: [] as string[],
    };
    const errors = (summary as any)?.errors;
    if (!Array.isArray(errors)) return { items, total: 0 };

    for (const error of errors) {
      if (!error?.id || typeof error.id !== 'string') continue;
      if (error.type === 'vocabulary') items.vocabulary.push(error.id);
      if (error.type === 'chunk') items.chunk.push(error.id);
      if (error.type === 'pattern') items.pattern.push(error.id);
    }

    return {
      items,
      total: items.vocabulary.length + items.chunk.length + items.pattern.length,
    };
  }

  async getQueuesStatus() {
    const queues = [
      { name: OFFLINE_MODEL_QUEUE, queue: this.offlineModels.taskQueue, label: '离线模型准备' },
      { name: ADMIN_CONTENT_QUEUE, queue: this.contentQueue, label: '学习包内容准备' },
      { name: VOCABULARY_IMPORT_QUEUE, queue: this.vocabularyImportQueue, label: '词汇CSV导入' },
      { name: SCRIPT_VIDEO_QUEUE, queue: this.videoQueue, label: '视频渲染' },
    ];

    const results = await Promise.all(
      queues.map(async ({ name, queue, label }) => {
        const [waiting, active, delayed, completed, failed] = await Promise.all([
          queue.getWaitingCount(),
          queue.getActiveCount(),
          queue.getDelayedCount(),
          queue.getCompletedCount(),
          queue.getFailedCount(),
        ]);
        return { name, label, waiting, active, delayed, completed, failed };
      }),
    );

    return {
      queues: results,
      totalWaiting: results.reduce((sum, q) => sum + q.waiting, 0),
      totalActive: results.reduce((sum, q) => sum + q.active, 0),
      totalDelayed: results.reduce((sum, q) => sum + q.delayed, 0),
      totalFailed: results.reduce((sum, q) => sum + q.failed, 0),
    };
  }

  async getQueueJobs(queueName: string, statuses: string[]) {
    const queueMap: Record<string, Queue> = {
      [OFFLINE_MODEL_QUEUE]: this.offlineModels.taskQueue,
      [ADMIN_CONTENT_QUEUE]: this.contentQueue,
      [VOCABULARY_IMPORT_QUEUE]: this.vocabularyImportQueue,
      [SCRIPT_VIDEO_QUEUE]: this.videoQueue,
    };
    const queue = queueMap[queueName];
    if (!queue) throw new NotFoundException(`队列 ${queueName} 不存在`);

    const jobs: Array<{
      id: string;
      name: string;
      status: string;
      progress: number;
      attemptsMade: number;
      timestamp: number;
      processedOn?: number;
      finishedOn?: number;
      failedReason?: string;
      data: any;
    }> = [];

    for (const status of statuses) {
      let fetched: Awaited<ReturnType<typeof queue.getJobs>> = [];
      switch (status) {
        case 'waiting': fetched = await queue.getJobs(['waiting']); break;
        case 'active': fetched = await queue.getJobs(['active']); break;
        case 'delayed': fetched = await queue.getJobs(['delayed']); break;
        case 'completed': fetched = await queue.getJobs(['completed'], 0, 49); break;
        case 'failed': fetched = await queue.getJobs(['failed'], 0, 49); break;
      }
      for (const job of fetched) {
        jobs.push({
          id: job.id || '',
          name: job.name,
          status,
          progress: typeof job.progress === 'number' ? job.progress : 0,
          attemptsMade: job.attemptsMade,
          timestamp: job.timestamp || 0,
          processedOn: job.processedOn,
          finishedOn: job.finishedOn,
          failedReason: (job as any).failedReason,
          data: job.data,
        });
      }
    }

    return { queueName, jobs, total: jobs.length };
  }

  async prioritizeTask(taskId: string) {
    const task = await this.prisma.adminTask.findUnique({ where: { id: taskId } });
    if (!task) throw new NotFoundException('任务不存在');
    if (task.status !== 'queued') {
      throw new BadRequestException('只能对排队中的任务进行插队操作');
    }
    if (!task.bullJobId) {
      throw new BadRequestException('该任务尚未进入队列，无法插队');
    }

    const queue = this.getQueueForTask(task.type);
    const job = await queue.getJob(task.bullJobId);
    if (!job) {
      throw new BadRequestException('任务在队列中已不存在（可能已被处理）');
    }
    const jobState = await job.getState();
    if (jobState === 'delayed') {
      await job.promote();
    } else if (jobState !== 'waiting' && jobState !== 'prioritized') {
      throw new BadRequestException(`任务当前处于 ${jobState} 状态，无法插队`);
    }

    // BullMQ's default priority is 0 (highest). `lifo` puts this waiting job
    // at the worker-facing end of the normal wait list.
    await job.changePriority({ priority: 0, lifo: true });
    await this.log(taskId, 'info', '任务已被插队到队列最前面', { step: 'prioritized' });

    return this.get(taskId);
  }

  async forceRunTask(taskId: string, userId: string) {
    const task = await this.prisma.adminTask.findUnique({ where: { id: taskId } });
    if (!task) throw new NotFoundException('任务不存在');
    if (task.type === OFFLINE_MODEL_JOB) throw new BadRequestException('请在离线模型管理中取消任务后重试，避免并行准备同一版本');

    // Allow force-run on queued (stuck) or failed tasks
    if (task.status !== 'queued' && task.status !== 'failed') {
      throw new BadRequestException('只能强制执行排队中或失败的任务');
    }

    // 1. Remove the old job from the queue if still queued
    if (task.bullJobId && task.status === 'queued') {
      try {
        const queue = this.getQueueForTask(task.type);
        const job = await queue.getJob(task.bullJobId);
        if (job) await job.remove();
      } catch {
        // job may already be gone
      }
    }

    // 2. Mark old task as canceled (it will be replaced by a new one)
    await this.prisma.adminTask.update({
      where: { id: taskId },
      data: {
        status: AdminTaskStatus.canceled,
        currentStep: 'canceled',
        finishedAt: new Date(),
        errorMessage: '已被强制执行替换',
      },
    });

    // 3. Create a new task with highest priority and enqueue it
    const payload = task.payload as any;
    const newTask = await this.prisma.adminTask.create({
      data: {
        type: task.type,
        title: `${task.title}【强制执行】`,
        targetType: task.targetType,
        targetId: task.targetId,
        createdById: userId,
        totalItems: task.totalItems,
        payload: task.payload as Prisma.InputJsonValue,
      },
    });

    const queue = this.getQueueForTask(task.type);
    try {
      const job = await queue.add(task.type, {
        taskId: newTask.id,
        sceneId: task.targetId,
        workId: task.targetId,
        userId: payload?.userId || userId,
        frames: payload?.frames || [],
        words: payload?.words || [],
        audioItems: payload?.audioItems || [],
        retryItems: payload?.retryItems,
        topicId: payload?.topicId,
        createdById: payload?.createdById || userId,
        // Prefer live admin settings on force-run; fall back to payload snapshot.
        renderOptions: payload?.renderOptions,
        text: payload?.text,
        provider: payload?.provider,
        model: payload?.model,
        voiceId: payload?.voiceId,
        params: payload?.params,
        forceWhisperTimestamps: payload?.forceWhisperTimestamps,
        assetId: payload?.assetId,
        language: payload?.language,
        fileName: payload?.fileName,
        mimeType: payload?.mimeType,
      }, {
        lifo: true,
      });

      await this.prisma.adminTask.update({
        where: { id: newTask.id },
        data: { bullJobId: job.id },
      });
    } catch (error) {
      await this.prisma.adminTask.update({
        where: { id: newTask.id },
        data: {
          status: AdminTaskStatus.failed,
          currentStep: 'enqueue_failed',
          errorMessage: error instanceof Error ? error.message : String(error),
          finishedAt: new Date(),
        },
      });
      throw error;
    }

    await this.log(newTask.id, 'info', '任务已被强制执行（新任务已插队）', { step: 'force-run' });

    return this.get(newTask.id);
  }

  private getQueueForTask(type: string): Queue {
    if (type === OFFLINE_MODEL_JOB) return this.offlineModels.taskQueue;
    if (type === SCRIPT_VIDEO_RENDER_JOB || type === NARRATIVE_VIDEO_RENDER_JOB) {
      return this.videoQueue;
    }
    if (
      type === VOCABULARY_CSV_IMPORT_JOB
      || type === VOCABULARY_MISSING_MEANING_ENRICH_JOB
      || type === VOCABULARY_DESCRIPTION_ENRICH_JOB
      || type === VOCABULARY_POLISH_JOB
      || type === VOCABULARY_MEANING_OTHER_REWRITE_JOB
      || type === VOCABULARY_MEANING_POS_REWRITE_JOB
      || type === VOCABULARY_MEANING_PRIORITY_REVIEW_JOB
      || type === VOCABULARY_LEARNER_CONTENT_REGENERATE_JOB
      || type === VOCABULARY_BILINGUAL_DEFINITION_ENRICH_JOB
      || type === VOCABULARY_DIFFICULTY_RECLASSIFY_JOB
      || type === VOCABULARY_DICTIONARY_PRONUNCIATION_SYNC_JOB
      || type === CHUNK_MISSING_MEANING_ENRICH_JOB
      || type === CHUNK_MEANING_REWRITE_JOB
      || type === PATTERN_MISSING_MEANING_ENRICH_JOB
      || type === LIBRARY_FIELD_BATCH_JOB
    ) {
      return this.vocabularyImportQueue;
    }
    return this.contentQueue;
  }

  async log(
    taskId: string,
    level: AdminTaskLogLevel | `${AdminTaskLogLevel}`,
    message: string,
    options?: { step?: string; meta?: unknown },
  ) {
    await this.prisma.adminTaskLog.create({
      data: {
        taskId,
        level: level as AdminTaskLogLevel,
        step: options?.step,
        message,
        meta: options?.meta as Prisma.InputJsonValue,
      },
    });
  }
}
