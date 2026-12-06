import { Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../../common/prisma/prisma.service';
import { TtsService } from '../../tts/tts.service';
import { AdminTasksService } from '../admin-tasks.service';
import {
  LISTENING_PIPELINE_FROM_AUDIO_JOB,
  LISTENING_PIPELINE_FROM_TEXT_JOB,
} from '../admin-tasks.constants';

type JsonRecord = Record<string, any>;

@Injectable()
export class ListeningPipelineService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ttsService: TtsService,
    private readonly tasks: AdminTasksService,
  ) {}

  async runFromText(taskId: string, topicId: string, payload: {
    text: string;
    provider: string;
    model: string;
    voiceId?: string;
    params?: Record<string, unknown>;
    forceWhisperTimestamps?: boolean;
    sttProviderId?: string;
  }) {
    const started = await this.tasks.markRunning(taskId, 'loading-topic');
    if (!started) {
      const task = await this.prisma.adminTask.findUnique({ where: { id: taskId }, select: { status: true } });
      if (!task || task.status === 'canceled') return { canceled: true };
      if (task.status !== 'failed') return { skipped: true };
      await this.prisma.adminTask.update({
        where: { id: taskId },
        data: { status: 'running', currentStep: 'loading-topic', errorMessage: null, finishedAt: null },
      });
    }

    await this.tasks.setProgress(taskId, { currentStep: 'synthesizing', totalItems: 3, processedItems: 0 });
    if (await this.tasks.isCanceled(taskId)) return { canceled: true };

    const result = await this.ttsService.processListeningFromText({
      text: payload.text,
      provider: payload.provider,
      model: payload.model,
      voiceId: payload.voiceId,
      ttsParams: payload.params,
      forceWhisperTimestamps: payload.forceWhisperTimestamps,
      sttProviderId: payload.sttProviderId,
    });

    await this.tasks.setProgress(taskId, { currentStep: 'segmenting', totalItems: 3, processedItems: 1 });
    if (await this.tasks.isCanceled(taskId)) return { canceled: true };

    await this.tasks.setProgress(taskId, { currentStep: 'saving', totalItems: 3, processedItems: 2 });
    const summary = await this.saveToTopic(topicId, {
      mediaAssetId: result.assetId,
      transcript: result.transcript,
      listeningPatch: {
        defaultRate: 1,
        pauseMs: 400,
        articleText: payload.text.trim(),
      },
    });

    await this.tasks.setProgress(taskId, { currentStep: 'done', totalItems: 3, processedItems: 3, successItems: 1 });
    await this.tasks.markCompleted(taskId, {
      ...summary,
      mode: LISTENING_PIPELINE_FROM_TEXT_JOB,
      sentenceCount: result.transcript.length,
      assetId: result.assetId,
      provider: result.provider,
      model: result.model,
    });
    return summary;
  }

  async runFromAudio(taskId: string, topicId: string, payload: {
    assetId: string;
    language?: string;
    fileName?: string;
    mimeType?: string;
    sttProviderId?: string;
  }) {
    const started = await this.tasks.markRunning(taskId, 'loading-topic');
    if (!started) {
      const task = await this.prisma.adminTask.findUnique({ where: { id: taskId }, select: { status: true } });
      if (!task || task.status === 'canceled') return { canceled: true };
      if (task.status !== 'failed') return { skipped: true };
      await this.prisma.adminTask.update({
        where: { id: taskId },
        data: { status: 'running', currentStep: 'loading-topic', errorMessage: null, finishedAt: null },
      });
    }

    await this.tasks.setProgress(taskId, { currentStep: 'transcribing', totalItems: 3, processedItems: 0 });
    if (await this.tasks.isCanceled(taskId)) return { canceled: true };

    const result = await this.ttsService.processListeningFromAsset({
      assetId: payload.assetId,
      language: payload.language,
      fileName: payload.fileName,
      mimeType: payload.mimeType,
      sttProviderId: payload.sttProviderId,
    });

    await this.tasks.setProgress(taskId, { currentStep: 'segmenting', totalItems: 3, processedItems: 1 });
    if (await this.tasks.isCanceled(taskId)) return { canceled: true };

    await this.tasks.setProgress(taskId, { currentStep: 'saving', totalItems: 3, processedItems: 2 });
    const summary = await this.saveToTopic(topicId, {
      mediaAssetId: result.assetId,
      transcript: result.transcript,
      listeningPatch: {
        defaultRate: 1,
        pauseMs: 400,
      },
    });

    await this.tasks.setProgress(taskId, { currentStep: 'done', totalItems: 3, processedItems: 3, successItems: 1 });
    await this.tasks.markCompleted(taskId, {
      ...summary,
      mode: LISTENING_PIPELINE_FROM_AUDIO_JOB,
      sentenceCount: result.transcript.length,
      assetId: result.assetId,
    });
    return summary;
  }

  private async saveToTopic(topicId: string, input: {
    mediaAssetId: string;
    transcript: unknown;
    listeningPatch: JsonRecord;
  }) {
    const topic = await this.prisma.trainingTopic.findUnique({
      where: { id: topicId },
      select: { id: true, title: true, contentConfig: true },
    });
    if (!topic) throw new NotFoundException('学习话题不存在');

    const latest = await this.prisma.trainingTopic.findUnique({
      where: { id: topicId },
      select: { contentConfig: true },
    });
    if (!latest) throw new NotFoundException('学习话题不存在');

    const contentConfig = this.asRecord(latest.contentConfig);
    const listening = {
      ...this.asRecord(contentConfig.listening),
      ...input.listeningPatch,
    };

    await this.prisma.trainingTopic.update({
      where: { id: topicId },
      data: {
        mediaAssetId: input.mediaAssetId,
        transcript: input.transcript as Prisma.InputJsonValue,
        contentConfig: {
          ...contentConfig,
          listening,
        } as Prisma.InputJsonValue,
      },
    });

    return {
      topicId,
      title: topic.title,
      mediaAssetId: input.mediaAssetId,
      sentenceCount: Array.isArray(input.transcript) ? input.transcript.length : 0,
    };
  }

  private asRecord(value: unknown): JsonRecord {
    return value && typeof value === 'object' && !Array.isArray(value) ? { ...(value as JsonRecord) } : {};
  }
}
