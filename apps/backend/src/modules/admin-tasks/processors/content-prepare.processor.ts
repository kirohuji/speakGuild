import { Processor, WorkerHost } from '@nestjs/bullmq';
import type { Job } from 'bullmq';
import { ADMIN_CONTENT_QUEUE, CONTENT_PREPARE_JOB, WARMUP_PIPELINE_GENERATE_JOB, SCENE_TOPIC_BATCH_GENERATE_JOB, FILE_ASSET_INSPECT_JOB, FILE_ASSET_CLEANUP_JOB, DICTIONARY_PRONUNCIATION_BATCH_REFRESH_JOB, DICTIONARY_AUDIO_BATCH_GENERATE_JOB, DICTIONARY_AUDIO_MIGRATE_TO_LIBRARY_JOB, VOCABULARY_EXAMPLE_AUDIO_BATCH_GENERATE_JOB, LISTENING_PIPELINE_FROM_TEXT_JOB, LISTENING_PIPELINE_FROM_AUDIO_JOB, LISTENING_TRANSLATE_TRANSCRIPT_JOB } from '../admin-tasks.constants';
import { AdminTasksService } from '../admin-tasks.service';
import { ContentPrepareService } from '../jobs/content-prepare.service';
import { WarmupPipelineGenerateService } from '../jobs/warmup-pipeline-generate.service';
import { SceneTopicBatchGenerateService } from '../jobs/scene-topic-batch-generate.service';
import { ListeningPipelineService } from '../jobs/listening-pipeline.service';
import { FileAssetMaintenanceService } from '../../file-assets/file-asset-maintenance.service';
import { DictionaryService } from '../../dictionary/dictionary.service';
import {
  VocabularyExampleAudioService,
  type VocabularyExampleAudioItem,
} from '../jobs/vocabulary-example-audio.service';

const THROTTLE_WAIT_MS = 30_000;

function isProviderRateLimited(error: unknown) {
  const value = error as any;
  return value?.status === 423 || value?.status === 429
    || value?.response?.status === 423 || value?.response?.status === 429
    || value?.cause?.status === 423 || value?.cause?.status === 429
    || /(?:^|\D)(?:423|429)(?:\D|$)/.test(String(value?.message ?? ''));
}

// lockDuration 拉长到 1h+，覆盖听力长音频 Whisper/Groq；Worker 仍会按 lockRenewTime 续租
@Processor(ADMIN_CONTENT_QUEUE, { concurrency: 5, lockDuration: 3_700_000 })
export class ContentPrepareProcessor extends WorkerHost {
  constructor(
    private readonly contentPrepareService: ContentPrepareService,
    private readonly adminTasksService: AdminTasksService,
    private readonly warmupPipelineGenerateService: WarmupPipelineGenerateService,
    private readonly sceneTopicBatchGenerateService: SceneTopicBatchGenerateService,
    private readonly listeningPipelineService: ListeningPipelineService,
    private readonly fileAssetMaintenance: FileAssetMaintenanceService,
    private readonly dictionaryService: DictionaryService,
    private readonly vocabularyExampleAudio: VocabularyExampleAudioService,
  ) {
    super();
  }

  async process(job: Job<{
    taskId: string;
    sceneId?: string;
    topicId?: string;
    createdById?: string;
    retryItems?: {
      vocabulary?: string[];
      chunk?: string[];
      pattern?: string[];
    };
    minAgeDays?: number;
    candidateIds?: string[];
    words?: string[];
    audioItems?: Array<{ word: string; type: 'uk' | 'us'; gender: 'female' | 'male' } | VocabularyExampleAudioItem>;
    text?: string;
    provider?: string;
    model?: string;
    voiceId?: string;
    params?: Record<string, unknown>;
    forceWhisperTimestamps?: boolean;
    sttProviderId?: string;
    assetId?: string;
    language?: string;
    fileName?: string;
    mimeType?: string;
  }>): Promise<unknown> {
    try {
      if (job.name === LISTENING_PIPELINE_FROM_TEXT_JOB && job.data.topicId) {
        return await this.listeningPipelineService.runFromText(job.data.taskId, job.data.topicId, {
          text: String(job.data.text ?? ''),
          provider: String(job.data.provider ?? ''),
          model: String(job.data.model ?? ''),
          voiceId: job.data.voiceId,
          params: job.data.params,
          forceWhisperTimestamps: job.data.forceWhisperTimestamps,
          sttProviderId: job.data.sttProviderId,
        });
      }
      if (job.name === LISTENING_PIPELINE_FROM_AUDIO_JOB && job.data.topicId) {
        return await this.listeningPipelineService.runFromAudio(job.data.taskId, job.data.topicId, {
          assetId: String(job.data.assetId ?? ''),
          language: job.data.language,
          fileName: job.data.fileName,
          mimeType: job.data.mimeType,
          sttProviderId: job.data.sttProviderId,
        });
      }
      if (job.name === LISTENING_TRANSLATE_TRANSCRIPT_JOB && job.data.topicId) {
        return await this.listeningPipelineService.runTranslateTranscript(job.data.taskId, job.data.topicId, {
          onlyMissing: Boolean((job.data as any).onlyMissing),
          transcript: Array.isArray((job.data as any).transcript) ? (job.data as any).transcript : undefined,
        });
      }
      if (job.name === VOCABULARY_EXAMPLE_AUDIO_BATCH_GENERATE_JOB) {
        return await this.generateVocabularyExampleAudio(
          job.data.taskId,
          (job.data.audioItems ?? []) as VocabularyExampleAudioItem[],
          job.data.createdById,
          job,
        );
      }
      if (job.name === DICTIONARY_AUDIO_BATCH_GENERATE_JOB) {
        return await this.generateDictionaryAudio(
          job.data.taskId,
          (job.data.audioItems ?? []) as Array<{ word: string; type: 'uk' | 'us'; gender: 'female' | 'male' }>,
          job,
        );
      }
      if (job.name === DICTIONARY_AUDIO_MIGRATE_TO_LIBRARY_JOB) {
        return await this.migrateDictionaryAudioToLibrary(
          job.data.taskId,
          (job.data.audioItems ?? []) as Array<{ word: string; type: 'uk' | 'us' }>,
          job,
        );
      }
      if (job.name === DICTIONARY_PRONUNCIATION_BATCH_REFRESH_JOB) {
        return await this.refreshDictionaryPronunciations(job.data.taskId, job.data.words ?? [], job);
      }
      if (job.name === FILE_ASSET_INSPECT_JOB) {
        if (!await this.adminTasksService.markRunning(job.data.taskId, 'inspect')) return null;
        const summary = await this.fileAssetMaintenance.inspectUnused(job.data.minAgeDays ?? 7);
        await this.adminTasksService.markCompleted(job.data.taskId, summary);
        return summary;
      }
      if (job.name === FILE_ASSET_CLEANUP_JOB) {
        if (!await this.adminTasksService.markRunning(job.data.taskId, 'recheck-and-clean')) return null;
        const pendingPurges = await this.fileAssetMaintenance.retryPendingPurges();
        const cleanup = await this.fileAssetMaintenance.purgeCheckedCandidates(job.data.candidateIds ?? []);
        const summary = { ...cleanup, pendingPurges };
        await this.adminTasksService.markCompleted(job.data.taskId, summary);
        return summary;
      }
      if (job.name === WARMUP_PIPELINE_GENERATE_JOB && job.data.topicId) {
        return await this.warmupPipelineGenerateService.run(job.data.taskId, job.data.topicId, job.data.createdById);
      }
      if (job.name === SCENE_TOPIC_BATCH_GENERATE_JOB && job.data.sceneId) {
        return await this.sceneTopicBatchGenerateService.run(job.data.taskId, job.data.sceneId, job.data.createdById);
      }
      if (job.name !== CONTENT_PREPARE_JOB) return null;
      return await this.contentPrepareService.run(job.data.taskId, job.data.sceneId!, {
        reportProgress: (progress) => job.updateProgress(progress),
        retryItems: job.data.retryItems,
      });
    } catch (error) {
      await this.adminTasksService.markFailed(job.data.taskId, error);
      throw error;
    }
  }

  private async refreshDictionaryPronunciations(taskId: string, words: string[], job: Job) {
    const checkpoint = await this.adminTasksService.beginOrResume(taskId, 'refresh');
    if (!checkpoint) return null;
    const startIndex = Math.min(Math.max(0, checkpoint.processedItems), words.length);
    let succeeded = checkpoint.successItems;
    let failed = checkpoint.failedItems;
    let skipped = Math.max(0, startIndex - succeeded - failed);
    const errors: Array<{ word: string; message: string }> = [];

    if (startIndex > 0) {
      await this.adminTasksService.log(
        taskId,
        'warn',
        `从持久化检查点继续执行：${startIndex}/${words.length}`,
        { step: 'resumed', meta: { startIndex, succeeded, failed, skipped } },
      );
      await job.updateProgress(Math.floor((startIndex / Math.max(1, words.length)) * 100));
    }

    for (let index = startIndex; index < words.length; index += 1) {
      const word = words[index];
      if (await this.adminTasksService.isCanceled(taskId)) return null;
      const refreshPlan = await this.dictionaryService.getPronunciationBatchRefreshPlan(word);
      if (refreshPlan.locked) {
        skipped += 1;
        await this.adminTasksService.log(taskId, 'info', `${word} 已确认锁定，跳过检查`, { step: 'refresh', meta: { word, skipped: true } });
        await this.adminTasksService.setProgress(taskId, {
          currentStep: `refresh:${word}（已锁定，跳过）`, totalItems: words.length,
          processedItems: index + 1, successItems: succeeded, failedItems: failed,
        });
        continue;
      }

      if (refreshPlan.refreshScopes.length === 0) {
        skipped += 1;
        await this.adminTasksService.log(taskId, 'info', `${word} 英式和美式音标的 AI 置信度均不低于 90%，跳过检查`, {
          step: 'refresh',
          meta: { word, skipped: true, skippedScopes: refreshPlan.skippedScopes },
        });
        await this.adminTasksService.setProgress(taskId, {
          currentStep: `refresh:${word}（英式/美式均 ≥90%，跳过）`, totalItems: words.length,
          processedItems: index + 1, successItems: succeeded, failedItems: failed,
        });
        continue;
      }

      const refreshScope = refreshPlan.refreshScopes.length === 2
        ? 'all' as const
        : refreshPlan.refreshScopes[0];

      for (;;) {
        try {
          await this.dictionaryService.refreshPronunciation(word, 'auto', refreshScope, { surfaceProviderRateLimit: true });
          succeeded += 1;
          await this.adminTasksService.log(taskId, 'info', `${word} 音标已更新`, {
            step: 'refresh',
            meta: { word, refreshScope, skippedScopes: refreshPlan.skippedScopes },
          });
          break;
        } catch (error) {
          if (!isProviderRateLimited(error)) {
            failed += 1;
            const message = error instanceof Error ? error.message : String(error);
            errors.push({ word, message });
            await this.adminTasksService.log(taskId, 'error', `${word} 更新失败：${message}`, { step: 'refresh', meta: { word } });
            break;
          }
          await this.adminTasksService.setProgress(taskId, {
            currentStep: `throttled:${word}（423/429 限流，30 秒后重试）`, totalItems: words.length,
            processedItems: index, successItems: succeeded, failedItems: failed,
          });
          await this.adminTasksService.log(taskId, 'warn', `${word} 遇到 423/429 限流，等待 30 秒后重试`, { step: 'throttled', meta: { word, retryAfterMs: THROTTLE_WAIT_MS } });
          await new Promise((resolve) => setTimeout(resolve, THROTTLE_WAIT_MS));
          if (await this.adminTasksService.isCanceled(taskId)) return null;
        }
      }
      await this.adminTasksService.setProgress(taskId, {
        currentStep: `refresh:${word} (${index + 1}/${words.length})`, totalItems: words.length,
        processedItems: index + 1, successItems: succeeded, failedItems: failed,
      });
      await job.updateProgress(Math.floor(((index + 1) / words.length) * 100));
    }

    const summary = { total: words.length, succeeded, failed, skipped, errors };
    await this.adminTasksService.markCompleted(taskId, summary);
    await this.adminTasksService.log(taskId, failed ? 'warn' : 'info', `音标批量检查完成：${succeeded} 成功，${failed} 失败`, { step: 'completed', meta: summary });
    return summary;
  }

  private async generateDictionaryAudio(
    taskId: string,
    items: Array<{ word: string; type: 'uk' | 'us'; gender: 'female' | 'male' }>,
    job: Job,
  ) {
    const checkpoint = await this.adminTasksService.beginOrResume(taskId, 'generate-audio');
    if (!checkpoint) return null;
    const startIndex = Math.min(Math.max(0, checkpoint.processedItems), items.length);
    let succeeded = checkpoint.successItems;
    let failed = checkpoint.failedItems;
    const errors: Array<{ word: string; type: 'uk' | 'us'; message: string }> = [];

    for (let index = startIndex; index < items.length; index += 1) {
      if (await this.adminTasksService.isCanceled(taskId)) return null;
      const item = items[index];
      try {
        await this.dictionaryService.generatePronunciationAudio(item.word, item.type, item.gender);
        succeeded += 1;
        await this.adminTasksService.log(taskId, 'info', `${item.word} ${item.type.toUpperCase()} 音频已生成`, {
          step: 'generate-audio', meta: item,
        });
      } catch (error) {
        failed += 1;
        const message = error instanceof Error ? error.message : String(error);
        errors.push({ word: item.word, type: item.type, message });
        await this.adminTasksService.log(taskId, 'error', `${item.word} ${item.type.toUpperCase()} 生成失败：${message}`, {
          step: 'generate-audio', meta: item,
        });
      }
      await this.adminTasksService.setProgress(taskId, {
        currentStep: `generate-audio:${item.word}:${item.type} (${index + 1}/${items.length})`,
        totalItems: items.length,
        processedItems: index + 1,
        successItems: succeeded,
        failedItems: failed,
      });
      await job.updateProgress(Math.floor(((index + 1) / Math.max(1, items.length)) * 100));
    }

    const summary = { total: items.length, succeeded, failed, errors };
    await this.adminTasksService.markCompleted(taskId, summary);
    await this.adminTasksService.log(
      taskId,
      failed ? 'warn' : 'info',
      `词典音频补全完成：${succeeded} 成功，${failed} 失败`,
      { step: 'completed', meta: summary },
    );
    return summary;
  }

  private async migrateDictionaryAudioToLibrary(
    taskId: string, items: Array<{ word: string; type: 'uk' | 'us' }>, job: Job,
  ) {
    const checkpoint = await this.adminTasksService.beginOrResume(taskId, 'migrate-audio');
    if (!checkpoint) return null;
    const startIndex = Math.min(Math.max(0, checkpoint.processedItems), items.length);
    let succeeded = checkpoint.successItems;
    let failed = checkpoint.failedItems;
    let skipped = 0;
    const errors: Array<{ word: string; type: 'uk' | 'us'; message: string }> = [];
    for (let index = startIndex; index < items.length; index += 1) {
      if (await this.adminTasksService.isCanceled(taskId)) return null;
      const item = items[index]!;
      try {
        const result = await this.dictionaryService.migratePronunciationAudio(item.word, item.type);
        if (result.migrated) {
          succeeded += 1;
          await this.adminTasksService.log(
            taskId,
            result.migratedFrom === 'generated' ? 'warn' : 'info',
            `${item.word} ${item.type.toUpperCase()} 已${result.migratedFrom === 'generated' ? '用稳定音源重新生成并' : ''}迁入资源库`,
            { step: 'migrate-audio', meta: { ...item, migratedFrom: result.migratedFrom } },
          );
        } else skipped += 1;
      } catch (error) {
        failed += 1;
        const message = error instanceof Error ? error.message : String(error);
        errors.push({ ...item, message });
        await this.adminTasksService.log(taskId, 'error', `${item.word} ${item.type.toUpperCase()} 迁入失败：${message}`, { step: 'migrate-audio', meta: item });
      }
      await this.adminTasksService.setProgress(taskId, {
        currentStep: `migrate-audio:${item.word}:${item.type} (${index + 1}/${items.length})`,
        totalItems: items.length, processedItems: index + 1, successItems: succeeded, failedItems: failed,
      });
      await job.updateProgress(Math.floor(((index + 1) / Math.max(1, items.length)) * 100));
    }
    const summary = { total: items.length, succeeded, failed, skipped, errors };
    await this.adminTasksService.markCompleted(taskId, summary);
    await this.adminTasksService.log(taskId, failed ? 'warn' : 'info', `词典音频迁入完成：${succeeded} 成功，${failed} 失败，${skipped} 跳过`, { step: 'completed', meta: summary });
    return summary;
  }

  private async generateVocabularyExampleAudio(
    taskId: string,
    items: VocabularyExampleAudioItem[],
    createdById: string | undefined,
    job: Job,
  ) {
    const checkpoint = await this.adminTasksService.beginOrResume(taskId, 'generate-example-audio');
    if (!checkpoint) return null;
    const startIndex = Math.min(Math.max(0, checkpoint.processedItems), items.length);
    let succeeded = checkpoint.successItems;
    let failed = checkpoint.failedItems;
    let skipped = 0;
    const errors: Array<{ word: string; exampleIndex: number; message: string }> = [];

    for (let index = startIndex; index < items.length; index += 1) {
      if (await this.adminTasksService.isCanceled(taskId)) return null;
      const item = items[index]!;
      try {
        const result = await this.vocabularyExampleAudio.generateAndPersist(item, createdById);
        if (result.skipped) {
          skipped += 1;
          await this.adminTasksService.log(
            taskId,
            'info',
            `${item.word} 例句#${item.exampleIndex + 1} 已有音频，跳过`,
            { step: 'generate-example-audio', meta: item },
          );
        } else {
          succeeded += 1;
          await this.adminTasksService.log(
            taskId,
            'info',
            `${item.word} 例句#${item.exampleIndex + 1} 音频已生成（${item.type}/${item.gender}）`,
            { step: 'generate-example-audio', meta: item },
          );
        }
      } catch (error) {
        failed += 1;
        const message = error instanceof Error ? error.message : String(error);
        errors.push({ word: item.word, exampleIndex: item.exampleIndex, message });
        await this.adminTasksService.log(
          taskId,
          'error',
          `${item.word} 例句#${item.exampleIndex + 1} 生成失败：${message}`,
          { step: 'generate-example-audio', meta: item },
        );
      }
      await this.adminTasksService.setProgress(taskId, {
        currentStep: `generate-example-audio:${item.word}:${item.exampleIndex + 1} (${index + 1}/${items.length})`,
        totalItems: items.length,
        processedItems: index + 1,
        successItems: succeeded,
        failedItems: failed,
      });
      await job.updateProgress(Math.floor(((index + 1) / Math.max(1, items.length)) * 100));
    }

    const summary = { total: items.length, succeeded, failed, skipped, errors };
    await this.adminTasksService.markCompleted(taskId, summary);
    await this.adminTasksService.log(
      taskId,
      failed ? 'warn' : 'info',
      `词汇例句音频补全完成：${succeeded} 成功，${skipped} 跳过，${failed} 失败`,
      { step: 'completed', meta: summary },
    );
    return summary;
  }
}
