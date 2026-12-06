import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { generateText } from 'ai';
import { PrismaService } from '../../../common/prisma/prisma.service';
import { LlmProviderFactory } from '../../../common/llm/llm-provider.factory';
import { AiModelService } from '../../ai-model/ai-model.service';
import { TtsService } from '../../tts/tts.service';
import { AdminTasksService } from '../admin-tasks.service';
import {
  LISTENING_PIPELINE_FROM_AUDIO_JOB,
  LISTENING_PIPELINE_FROM_TEXT_JOB,
  LISTENING_TRANSLATE_TRANSCRIPT_JOB,
} from '../admin-tasks.constants';

type JsonRecord = Record<string, any>;
type TranscriptSegment = {
  text?: string;
  translation?: string;
  startMs?: number;
  endMs?: number;
  words?: Array<{ token: string; startMs: number; endMs: number }>;
  [key: string]: unknown;
};

@Injectable()
export class ListeningPipelineService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ttsService: TtsService,
    private readonly tasks: AdminTasksService,
    private readonly aiModelService: AiModelService,
    private readonly llmFactory: LlmProviderFactory,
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

  /** 后台批量翻译听力字幕，写回 trainingTopic.transcript */
  async runTranslateTranscript(taskId: string, topicId: string, payload: {
    onlyMissing?: boolean;
    transcript?: TranscriptSegment[];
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

    const topic = await this.prisma.trainingTopic.findUnique({
      where: { id: topicId },
      select: { id: true, title: true, transcript: true },
    });
    if (!topic) throw new NotFoundException('学习话题不存在');

    const base: TranscriptSegment[] = Array.isArray(payload.transcript) && payload.transcript.length
      ? payload.transcript.map((seg) => ({ ...seg }))
      : Array.isArray(topic.transcript)
        ? (topic.transcript as TranscriptSegment[]).map((seg) => ({ ...seg }))
        : [];

    if (!base.length) throw new BadRequestException('话题还没有字幕句子');

    const onlyMissing = Boolean(payload.onlyMissing);
    const targets = base
      .map((seg, index) => ({
        index,
        text: String(seg?.text ?? '').trim(),
        hasTranslation: Boolean(String(seg?.translation ?? '').trim()),
      }))
      .filter((item) => item.text && (!onlyMissing || !item.hasTranslation));

    if (!targets.length) {
      await this.tasks.markCompleted(taskId, {
        topicId,
        title: topic.title,
        mode: LISTENING_TRANSLATE_TRANSCRIPT_JOB,
        translatedCount: 0,
        message: onlyMissing ? '所有句子已有翻译' : '没有可翻译的句子',
      });
      return { translatedCount: 0 };
    }

    const chunkSize = 12;
    const totalChunks = Math.ceil(targets.length / chunkSize);
    await this.tasks.setProgress(taskId, {
      currentStep: 'translating',
      totalItems: targets.length,
      processedItems: 0,
      successItems: 0,
    });

    let filled = 0;
    for (let offset = 0; offset < targets.length; offset += chunkSize) {
      if (await this.tasks.isCanceled(taskId)) return { canceled: true };
      const chunk = targets.slice(offset, offset + chunkSize);
      const translations = await this.translateSentences(chunk.map((item) => item.text));
      chunk.forEach((item, i) => {
        const zh = translations[i]?.trim();
        if (!zh) return;
        base[item.index] = { ...base[item.index], translation: zh };
        filled += 1;
      });

      await this.saveTranscriptOnly(topicId, base);
      await this.tasks.setProgress(taskId, {
        currentStep: `translating-${Math.floor(offset / chunkSize) + 1}/${totalChunks}`,
        totalItems: targets.length,
        processedItems: Math.min(offset + chunk.length, targets.length),
        successItems: filled,
      });
      await this.tasks.log(taskId, 'info', `已翻译 ${filled}/${targets.length} 句`, {
        step: 'translating',
        meta: { filled, total: targets.length },
      });
    }

    await this.tasks.markCompleted(taskId, {
      topicId,
      title: topic.title,
      mode: LISTENING_TRANSLATE_TRANSCRIPT_JOB,
      translatedCount: filled,
      sentenceCount: base.length,
      onlyMissing,
    });
    return { topicId, translatedCount: filled, sentenceCount: base.length };
  }

  /** 同步翻译（单句/小批量），供管理端即时接口复用 */
  async translateSentences(sentences: string[]): Promise<string[]> {
    const cleaned = sentences.map((s) => String(s ?? '').trim());
    if (!cleaned.length || cleaned.some((s) => !s)) {
      throw new BadRequestException('句子文本不能为空');
    }

    const llmConfig = await this.aiModelService.getLlmConfig();
    if (!llmConfig.apiKey) throw new BadRequestException('请先在大模型管理配置可用的 LLM');
    const model = this.llmFactory.create(llmConfig);

    const numbered = cleaned.map((text, i) => `[${i}] ${text}`).join('\n');
    const { text: translationResult } = await generateText({
      model,
      temperature: 0.2,
      maxOutputTokens: 8000,
      abortSignal: AbortSignal.timeout(230_000),
      prompt: `你是英语听力教学助手。请将下列英语听力字幕句子翻译成自然、简洁的中文。

## 要求
- 翻译口语化、准确，适合中国大学生四级听力对照
- 保持与原文一一对应，不要合并或拆分句子
- 只返回 JSON，不要 markdown，不要解释

## 句子
${numbered}

## 输出
优先返回：{"translations":["中文1","中文2",...]}
也可以直接返回字符串数组：["中文1","中文2",...]
数组长度必须为 ${cleaned.length}。`,
    });

    const translations = this.parseListeningTranslations(translationResult, cleaned.length);
    if (translations.length !== cleaned.length || translations.every((item) => !item)) {
      throw new BadRequestException(
        `AI 翻译结果无效：期望 ${cleaned.length} 条，得到 ${translations.filter(Boolean).length} 条有效翻译`,
      );
    }
    return translations;
  }

  parseListeningTranslations(raw: string, expected: number): string[] {
    const normalizeItem = (item: unknown): string => {
      if (typeof item === 'string') return item.trim();
      if (item && typeof item === 'object') {
        const record = item as Record<string, unknown>;
        const candidate = record.translation ?? record.zh ?? record.text ?? record.chinese ?? record.value;
        if (typeof candidate === 'string') return candidate.trim();
      }
      return String(item ?? '').trim();
    };

    const fromArray = (value: unknown): string[] | null => {
      if (!Array.isArray(value)) return null;
      return value.map(normalizeItem);
    };

    const cleaned = String(raw ?? '')
      .replace(/```json\s*/gi, '')
      .replace(/```\s*/g, '')
      .trim();

    const obj = this.extractJsonObject(cleaned);
    if (obj) {
      const fromObject =
        fromArray(obj.translations)
        ?? fromArray(obj.data)
        ?? fromArray(obj.items)
        ?? fromArray(obj.results);
      if (fromObject) {
        return Array.from({ length: expected }, (_, i) => fromObject[i] ?? '');
      }
    }

    const arrayStart = cleaned.indexOf('[');
    const arrayEnd = cleaned.lastIndexOf(']');
    if (arrayStart >= 0 && arrayEnd > arrayStart) {
      try {
        const parsed = JSON.parse(cleaned.slice(arrayStart, arrayEnd + 1));
        const fromBare = fromArray(parsed);
        if (fromBare) {
          return Array.from({ length: expected }, (_, i) => fromBare[i] ?? '');
        }
      } catch {
        // fall through
      }
    }

    const quoted = [...cleaned.matchAll(/"([^"\\]*(?:\\.[^"\\]*)*)"/g)].map((match) =>
      match[1].replace(/\\"/g, '"').trim(),
    );
    if (quoted.length >= expected) return quoted.slice(0, expected);
    return Array.from({ length: expected }, (_, i) => quoted[i] ?? '');
  }

  private extractJsonObject(text: string): any {
    const cleaned = text.replace(/```json\n?/gi, '').replace(/```\n?/g, '').trim();
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start < 0 || end <= start) return null;
    try {
      return JSON.parse(cleaned.slice(start, end + 1));
    } catch {
      return null;
    }
  }

  private async saveTranscriptOnly(topicId: string, transcript: TranscriptSegment[]) {
    await this.prisma.trainingTopic.update({
      where: { id: topicId },
      data: { transcript: transcript as Prisma.InputJsonValue },
    });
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
