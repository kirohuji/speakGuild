import { randomUUID } from 'node:crypto';
import { Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../../common/prisma/prisma.service';
import { englishTextUsesPhrase, englishTextUsesTarget } from '../../practice-ai/english-material-match';
import { filterGeneratedWarmupPipeline } from '../../practice-ai/warmup-pipeline-dedupe';
import { WarmupPipelineGenerationService } from '../../practice-ai/warmup-pipeline-generation.service';
import { AdminTasksService } from '../admin-tasks.service';

type JsonRecord = Record<string, any>;

@Injectable()
export class WarmupPipelineGenerateService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly warmupGeneration: WarmupPipelineGenerationService,
    private readonly tasks: AdminTasksService,
  ) {}

  async run(taskId: string, topicId: string, _createdById?: string) {
    const started = await this.tasks.markRunning(taskId, 'loading-topic');
    if (!started) {
      const task = await this.prisma.adminTask.findUnique({ where: { id: taskId }, select: { status: true } });
      if (!task || task.status === 'canceled') return { canceled: true };
      // BullMQ automatic retries reuse the same task after the previous attempt
      // marked it failed. Re-open it without reviving completed/canceled tasks.
      if (task.status !== 'failed') return { skipped: true };
      await this.prisma.adminTask.update({
        where: { id: taskId },
        data: { status: 'running', currentStep: 'loading-topic', errorMessage: null, finishedAt: null },
      });
    }
    await this.tasks.setProgress(taskId, { currentStep: 'loading-topic', totalItems: 3, processedItems: 0 });
    await this.tasks.setProgress(taskId, { currentStep: 'generating-warmup', totalItems: 3, processedItems: 1 });

    const summary = await this.generateAndSaveForTopic(topicId, () => this.tasks.isCanceled(taskId));
    if (!summary) return { canceled: true };

    await this.tasks.setProgress(taskId, { currentStep: 'saving-warmup', totalItems: 3, processedItems: 3 });
    await this.tasks.markCompleted(taskId, summary);

    return summary;
  }

  /**
   * 生成并保存话题知识点练习（不管理任务状态）。
   * 供单话题任务与场景批量生成复用。返回 summary 供上层记录。
   */
  async generateAndSaveForTopic(topicId: string, shouldCancel?: () => Promise<boolean>) {
    const topic = await this.prisma.trainingTopic.findUnique({
      where: { id: topicId },
      include: {
        scene: { select: { id: true, title: true } },
        topicVocabs: { orderBy: { sortOrder: 'asc' }, include: { vocab: true } },
        activeChunks: { orderBy: { sortOrder: 'asc' }, include: { chunk: true } },
        topicPatterns: { orderBy: { sortOrder: 'asc' }, include: { pattern: true } },
        topicChunkModels: {
          orderBy: { sortOrder: 'asc' },
          include: {
            chunkModel: {
              include: {
                examples: {
                  orderBy: { sortOrder: 'asc' },
                  include: { chunk: { select: { id: true, text: true } } },
                },
              },
            },
          },
        },
      },
    });
    if (!topic) throw new NotFoundException('学习话题不存在');

    const metadata = this.asRecord(topic.metadata);
    const outputTraining = this.asRecord(metadata.outputTraining);
    const currentPipeline = Array.isArray(outputTraining.pipeline) ? outputTraining.pipeline as JsonRecord[] : [];
    // Do not trust persisted materialUsage: older jobs deleted it after saving,
    // which made every subsequent run believe the whole pool was uncovered.
    // Recompute from the actual pipeline before every generation.
    const currentCounts = this.materialCounts(currentPipeline, topic);

    const result = await this.warmupGeneration.generate({
      topicId: topic.id,
      topicTitle: topic.title,
      difficulty: topic.difficulty,
      materials: {
        vocabs: topic.topicVocabs.map(({ vocab }) => ({ id: vocab.id, word: vocab.word, meaning: vocab.meaning, count: currentCounts.vocabs.get(vocab.id) ?? 0 })),
        chunks: topic.activeChunks.map(({ chunk }) => ({ id: chunk.id, text: chunk.text, meaning: chunk.meaning, count: currentCounts.chunks.get(chunk.id) ?? 0 })),
        patterns: topic.topicPatterns.map(({ pattern }) => ({ id: pattern.id, pattern: pattern.pattern, meaning: pattern.meaning ?? undefined, count: currentCounts.patterns.get(pattern.id) ?? 0 })),
        chunkModels: topic.topicChunkModels.map(({ chunkModel }) => ({
          id: chunkModel.id,
          structure: chunkModel.structure,
          meaning: chunkModel.meaning || undefined,
          notes: chunkModel.notes,
          examples: chunkModel.examples.map(({ chunk }) => ({ id: chunk.id, text: chunk.text })),
        })),
      },
      constraints: { sceneId: topic.sceneId, difficulty: topic.difficulty },
      structure: this.describeStructure(currentPipeline),
      previousPipeline: currentPipeline,
    });

    const generated = (Array.isArray(result.pipeline) ? result.pipeline : [])
      .map((item) => this.normalizeItem(item))
      .filter((item): item is JsonRecord => Boolean(item));
    const stillMissing = [
      ...topic.topicVocabs.map(({ vocab }) => currentCounts.vocabs.get(vocab.id) ?? 0),
      ...topic.activeChunks.map(({ chunk }) => currentCounts.chunks.get(chunk.id) ?? 0),
      ...topic.topicPatterns.map(({ pattern }) => currentCounts.patterns.get(pattern.id) ?? 0),
    ].some((count) => count === 0);
    if (!generated.length) {
      if (!stillMissing) {
        const actionUrl = `/admin/learning-content?sceneId=${encodeURIComponent(topic.sceneId)}&topicId=${encodeURIComponent(topic.id)}&dialog=topic&tab=warmup`;
        return {
          sceneId: topic.sceneId,
          sceneTitle: topic.scene.title,
          topicId: topic.id,
          topicTitle: topic.title,
          actionUrl,
          generatedGroups: 0,
          beforeGroups: currentPipeline.length,
          afterGroups: currentPipeline.length,
          beforeItems: this.countPracticeItems(currentPipeline),
          afterItems: this.countPracticeItems(currentPipeline),
        };
      }
      throw new Error('AI 没有生成可用题目，请稍后重试');
    }

    if (shouldCancel && (await shouldCancel())) return null;

    // Generation can take a while. Re-read metadata before writing so edits made
    // while the task was running are preserved and newly added exercises are merged.
    const latest = await this.prisma.trainingTopic.findUnique({ where: { id: topic.id }, select: { metadata: true } });
    if (!latest) throw new NotFoundException('学习话题不存在');
    const latestMetadata = this.asRecord(latest.metadata);
    const latestOutputTraining = this.asRecord(latestMetadata.outputTraining);
    const latestPipeline = Array.isArray(latestOutputTraining.pipeline) ? latestOutputTraining.pipeline as JsonRecord[] : [];
    const beforeItems = this.countPracticeItems(latestPipeline);
    const freshGenerated = filterGeneratedWarmupPipeline(generated, latestPipeline).pipeline;
    const nextPipeline = this.dedupe([...latestPipeline, ...freshGenerated]);
    const nextOutputTraining: JsonRecord = {
      ...latestOutputTraining,
      version: Number(latestOutputTraining.version ?? 1),
      enabled: latestOutputTraining.enabled !== false,
      pipeline: nextPipeline,
    };
    nextOutputTraining.materialUsage = this.materialUsage(nextPipeline, topic);

    await this.prisma.trainingTopic.update({
      where: { id: topic.id },
      data: {
        metadata: {
          ...latestMetadata,
          outputTraining: nextOutputTraining,
        } as Prisma.InputJsonValue,
      },
    });

    const actionUrl = `/admin/learning-content?sceneId=${encodeURIComponent(topic.sceneId)}&topicId=${encodeURIComponent(topic.id)}&dialog=topic&tab=warmup`;
    return {
      sceneId: topic.sceneId,
      sceneTitle: topic.scene.title,
      topicId: topic.id,
      topicTitle: topic.title,
      actionUrl,
      generatedGroups: generated.length,
      beforeGroups: latestPipeline.length,
      afterGroups: nextPipeline.length,
      beforeItems,
      afterItems: this.countPracticeItems(nextPipeline),
    };
  }

  private asRecord(value: unknown): JsonRecord {
    return value && typeof value === 'object' && !Array.isArray(value) ? value as JsonRecord : {};
  }

  private describeStructure(pipeline: JsonRecord[]) {
    let zhToEnItems = 0;
    let enToZhItems = 0;
    let patternItems = 0;
    let expansionUnits = 0;
    for (const item of pipeline) {
      if (item.type === 'chunk_substitution') {
        const count = Array.isArray(item.items) ? item.items.length : 0;
        if (item.direction === 'en_to_zh') enToZhItems += count;
        else zhToEnItems += count;
      } else if (item.type === 'pattern_drill') {
        patternItems += Array.isArray(item.items) ? item.items.length : 0;
      } else if (item.type === 'vocab_sentence_building' || item.type === 'sentence_decomposition') {
        expansionUnits += 1;
      }
    }
    return { zhToEnItems, enToZhItems, patternItems, expansionUnits, steps: pipeline.length, totalItems: this.countPracticeItems(pipeline) };
  }

  private countPracticeItems(pipeline: JsonRecord[]) {
    return pipeline.reduce((sum, item) => {
      if (item.type === 'sentence_decomposition') return sum + (Array.isArray(item.levels) ? item.levels.length : 0);
      if (item.type === 'vocab_sentence_building') {
        return sum + (Array.isArray(item.patterns) ? item.patterns : []).reduce((inner: number, pattern: any) => inner + (Array.isArray(pattern?.items) ? pattern.items.length : 0), 0);
      }
      return sum + (Array.isArray(item.items) ? item.items.length : 0);
    }, 0);
  }

  private normalizeText(value: unknown) {
    return String(value ?? '').toLowerCase().replace(/[’‘]/g, "'").replace(/\s+/g, ' ').trim();
  }

  private itemEnglishText(item: JsonRecord) {
    if (item.type === 'sentence_decomposition') return [item.fullSentence, ...(Array.isArray(item.levels) ? item.levels.map((level: any) => level?.en) : [])].join(' ');
    const english = (entry: any) => item.direction === 'en_to_zh' ? entry?.en : entry?.answer;
    if (item.type === 'vocab_sentence_building') return (Array.isArray(item.patterns) ? item.patterns : []).flatMap((pattern: any) => (pattern?.items ?? []).map(english)).join(' ');
    return (Array.isArray(item.items) ? item.items : []).map(english).join(' ');
  }

  private materialCounts(pipeline: JsonRecord[], topic: any): { vocabs: Map<string, number>; chunks: Map<string, number>; patterns: Map<string, number> } {
    const count = (target: string): number => pipeline.reduce<number>((total, item) => {
      const direct = [item.chunk, item.pattern, item.vocabWord, item.sourceText].some((value) => this.normalizeText(value) === this.normalizeText(target));
      const text = this.itemEnglishText(item);
      const used = target.trim().includes(' ')
        ? englishTextUsesPhrase(text, target)
        : englishTextUsesTarget(text, target);
      return total + (direct || used ? 1 : 0);
    }, 0);
    return {
      vocabs: new Map<string, number>(topic.topicVocabs.map(({ vocab }: any) => [vocab.id, count(vocab.word)])),
      chunks: new Map<string, number>(topic.activeChunks.map(({ chunk }: any) => [chunk.id, count(chunk.text)])),
      patterns: new Map<string, number>(topic.topicPatterns.map(({ pattern }: any) => [pattern.id, count(pattern.pattern)])),
    };
  }

  private materialUsage(pipeline: JsonRecord[], topic: any) {
    const counts = this.materialCounts(pipeline, topic);
    return {
      generatedAt: new Date().toISOString(),
      totals: {
        vocabs: topic.topicVocabs.map(({ vocab }: any) => ({ id: vocab.id, word: vocab.word, meaning: vocab.meaning, count: counts.vocabs.get(vocab.id) ?? 0 })),
        chunks: topic.activeChunks.map(({ chunk }: any) => ({ id: chunk.id, text: chunk.text, meaning: chunk.meaning, count: counts.chunks.get(chunk.id) ?? 0 })),
        patterns: topic.topicPatterns.map(({ pattern }: any) => ({ id: pattern.id, pattern: pattern.pattern, meaning: pattern.meaning, count: counts.patterns.get(pattern.id) ?? 0 })),
      },
    };
  }

  private normalizeTranslations(items: unknown, direction: 'zh_to_en' | 'en_to_zh') {
    return (Array.isArray(items) ? items : []).map((item: any) => {
      const answer = String(item?.answer ?? '').trim();
      const hint = String(item?.hint ?? '').trim();
      if (direction === 'en_to_zh') {
        const rawEn = String(item?.en ?? '').trim();
        return { en: rawEn, answer, hint };
      }
      return { zh: String(item?.zh ?? '').trim(), answer, hint };
    }).filter((item: any) => Boolean(direction === 'en_to_zh' ? item.en : item.zh) && Boolean(item.answer));
  }

  private normalizeItem(raw: unknown): JsonRecord | null {
    const item = this.asRecord(raw);
    const direction = item.direction === 'en_to_zh' ? 'en_to_zh' : 'zh_to_en';
    if (item.type === 'chunk_substitution' || item.type === 'pattern_drill') {
      const keyword = String(item.type === 'chunk_substitution' ? item.chunk ?? '' : item.pattern ?? '').trim();
      const items = this.normalizeTranslations(item.items, direction);
      if (!keyword || !items.length) return null;
      return { ...item, id: `warmup_${randomUUID()}`, direction, items, ...(item.type === 'chunk_substitution' ? { chunk: keyword, kind: item.kind === 'word' ? 'word' : 'chunk' } : { pattern: keyword }) };
    }
    if (item.type === 'vocab_sentence_building') {
      const vocabWord = String(item.vocabWord ?? '').trim();
      const patterns = (Array.isArray(item.patterns) ? item.patterns : []).map((pattern: any) => ({
        chunk: String(pattern?.chunk ?? vocabWord).trim(),
        items: this.normalizeTranslations(pattern?.items, direction),
      })).filter((pattern: any) => pattern.chunk && pattern.items.length);
      if (!vocabWord || !patterns.length) return null;
      return { ...item, id: `warmup_${randomUUID()}`, direction, vocabWord, patterns };
    }
    if (item.type === 'sentence_decomposition') {
      const fullSentence = String(item.fullSentence ?? '').trim();
      const levels = (Array.isArray(item.levels) ? item.levels : []).map((level: any, index: number) => ({
        ...level, level: index + 1, en: String(level?.en ?? '').trim(), zh: String(level?.zh ?? '').trim(),
      })).filter((level: any) => level.en && level.zh);
      if (!fullSentence || !levels.length) return null;
      return { ...item, id: `warmup_${randomUUID()}`, fullSentence, levels };
    }
    return null;
  }

  private dedupe(pipeline: JsonRecord[]) {
    const seen = new Set<string>();
    return pipeline.filter((item) => {
      const exercisePairs = item.type === 'vocab_sentence_building'
        ? (Array.isArray(item.patterns) ? item.patterns : []).flatMap((pattern: any) => pattern?.items ?? [])
        : item.type === 'sentence_decomposition'
          ? (Array.isArray(item.levels) ? item.levels : [])
          : (Array.isArray(item.items) ? item.items : []);
      const signature = JSON.stringify({
        type: item.type,
        direction: item.direction,
        keyword: item.chunk ?? item.pattern ?? item.vocabWord ?? item.fullSentence ?? '',
        // Titles, hints and generated ids vary between calls; they must not
        // allow the same bilingual exercise to bypass duplicate detection.
        content: exercisePairs.map((entry: any) => [entry.zh ?? entry.en ?? '', entry.answer ?? '']),
      }).toLowerCase().replace(/\s+/g, ' ');
      if (seen.has(signature)) return false;
      seen.add(signature);
      return true;
    });
  }
}
