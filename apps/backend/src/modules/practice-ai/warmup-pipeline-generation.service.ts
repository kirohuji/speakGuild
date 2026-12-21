import { BadRequestException, Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { generateText } from 'ai';
import { PrismaService } from '../../common/prisma/prisma.service';
import { MaterialConstraintService } from '../content-experiences/material-constraint.service';
import { EnglishPracticeAiService } from './english-practice-ai.service';
import {
  buildWarmupPipelineUserPrompt,
  warmupPipelineSystemPrompt,
} from './prompts/warmup-pipeline.prompt';
import {
  buildWarmupGenerationContext,
  splitWarmupConstraintClaims,
  warmupMissingMaterials,
  warmupUncoveredMaterials,
  type WarmupGenerationContext,
  type WarmupGenerationDto,
  type WarmupMaterialClaim,
} from './warmup-pipeline-context';
import {
  filterGeneratedWarmupPipeline,
  filterGeneratedWarmupToMissingCoverage,
} from './warmup-pipeline-dedupe';
import { warmupBatchLacksDiversity } from './warmup-pipeline-diversity';
import { attachWarmupMaterialRefs } from './warmup-material-ref';

const WARMUP_PIPELINE_MAX_OUTPUT_TOKENS = 20_000;

@Injectable()
export class WarmupPipelineGenerationService {
  private readonly logger = new Logger(WarmupPipelineGenerationService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly practiceAi: EnglishPracticeAiService,
    private readonly materialConstraints: MaterialConstraintService,
  ) {}

  async generate(dto: WarmupGenerationDto) {
    const context = await this.buildContext(await this.hydrateDto(dto));
    if (context.exampleVariation && !context.exampleSentences.length) return { pipeline: [] };

    const hasMissing = context.missingVocabs.length + context.missingChunks.length + context.missingPatterns.length > 0;
    if (context.practiceExpand && !context.previousPipeline.length) {
      throw new BadRequestException('请先准备现有题目，再扩展练习');
    }
    if (!context.exampleVariation && !context.practiceExpand && !hasMissing) {
      this.logger.log('[warmup-generate] 现有题目已覆盖当前话题材料，无需再生成');
      return { pipeline: [] };
    }

    try {
      let pipeline = await this.generateNewGroups(context, buildWarmupPipelineUserPrompt(context));
      let uncovered = warmupUncoveredMaterials(context, pipeline);
      this.logger.log(`[warmup-generate] 首轮保留 ${pipeline.length} 组，仍缺 ${uncovered.length} 个材料`);

      if (uncovered.length && !context.practiceExpand) {
        const repaired = await this.generateNewGroups(
          context,
          buildWarmupPipelineUserPrompt(context, { repairMissing: uncovered, acceptedPipeline: pipeline }),
          pipeline,
        );
        pipeline = this.acceptGenerated(context, [...pipeline, ...repaired]);
        uncovered = warmupUncoveredMaterials(context, pipeline);
        this.logger.log(`[warmup-generate] 补漏后保留 ${pipeline.length} 组，仍缺 ${uncovered.length} 个材料`);
      }

      if (!pipeline.length && (hasMissing || context.exampleVariation || context.practiceExpand)) {
        pipeline = await this.generateNewGroups(
          context,
          `${buildWarmupPipelineUserPrompt(context)}\n\nThe previous attempt returned no usable groups. Generate fresh spoken groups. Do not reuse any existing sentence.`,
        );
      }

      if (!context.exampleVariation && pipeline.length >= 3 && warmupBatchLacksDiversity(pipeline)) {
        this.logger.log('[warmup-generate] 本轮题型、方向或句式过于单一，开始多样性重写');
        const diversified = await this.generateNewGroups(
          context,
          buildWarmupPipelineUserPrompt(context, { diversityRepair: true, acceptedPipeline: pipeline }),
        );
        const diversifiedUncovered = warmupUncoveredMaterials(context, diversified);
        if (
          diversified.length
          && diversifiedUncovered.length <= uncovered.length
          && !warmupBatchLacksDiversity(diversified)
        ) {
          pipeline = diversified;
          uncovered = diversifiedUncovered;
          this.logger.log(`[warmup-generate] 多样性重写后保留 ${pipeline.length} 组，仍缺 ${uncovered.length} 个材料`);
        } else {
          this.logger.warn('[warmup-generate] 多样性重写没有同时保住覆盖和变化，沿用上一稿');
        }
      }

      if (pipeline.length) {
        const aligned = await this.practiceAi.refineWarmupPipelineAlignment({
          pipeline,
          topicTitle: context.topicTitle,
          difficulty: context.difficulty,
        });
        pipeline = this.acceptGenerated(context, aligned);
      }

      if (!pipeline.length && hasMissing && !context.practiceExpand) {
        throw new ServiceUnavailableException('这次没有生成覆盖剩余材料的新题目，请重试');
      }
      if (!pipeline.length && context.practiceExpand) {
        throw new ServiceUnavailableException('这次没有生成可用的扩展题目，请重试');
      }
      if (uncovered.length && !context.practiceExpand) {
        this.logger.warn(`[warmup-generate] 本轮仍有 ${uncovered.length} 个材料未覆盖: ${uncovered.map((item) => item.text).join(', ')}`);
      }
      return {
        pipeline: attachWarmupMaterialRefs(pipeline, {
          vocabs: context.vocabs,
          chunks: context.chunks,
          patterns: context.patterns,
        }),
      };
    } catch (error) {
      if (error instanceof ServiceUnavailableException || error instanceof BadRequestException) throw error;
      this.logger.warn(`[warmup-generate] 失败: ${error instanceof Error ? error.message : String(error)}`);
      throw new ServiceUnavailableException(
        error instanceof Error ? error.message : '知识点练习生成失败，请稍后重试',
      );
    }
  }

  private async hydrateDto(dto: WarmupGenerationDto): Promise<WarmupGenerationDto> {
    if (!dto.topicId) return dto;
    const topic = await this.prisma.trainingTopic.findUnique({
      where: { id: dto.topicId },
      include: {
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
    if (!topic) return dto;

    const metadata = topic.metadata && typeof topic.metadata === 'object' && !Array.isArray(topic.metadata)
      ? topic.metadata as Record<string, unknown>
      : {};
    const outputTraining = metadata.outputTraining && typeof metadata.outputTraining === 'object' && !Array.isArray(metadata.outputTraining)
      ? metadata.outputTraining as Record<string, unknown>
      : {};
    const savedPipeline = Array.isArray(outputTraining.pipeline)
      ? outputTraining.pipeline as Array<Record<string, unknown>>
      : [];

    return {
      ...dto,
      topicTitle: dto.topicTitle || topic.title,
      difficulty: dto.difficulty || topic.difficulty,
      materials: {
        vocabs: dto.materials?.vocabs?.length
          ? dto.materials.vocabs
          : topic.topicVocabs.map(({ vocab }) => ({ id: vocab.id, word: vocab.word, meaning: vocab.meaning })),
        chunks: dto.materials?.chunks?.length
          ? dto.materials.chunks
          : topic.activeChunks.map(({ chunk }) => ({ id: chunk.id, text: chunk.text, meaning: chunk.meaning })),
        patterns: dto.materials?.patterns?.length
          ? dto.materials.patterns
          : topic.topicPatterns.map(({ pattern }) => ({ id: pattern.id, pattern: pattern.pattern, meaning: pattern.meaning ?? undefined })),
        chunkModels: dto.materials?.chunkModels?.length
          ? dto.materials.chunkModels
          : topic.topicChunkModels.map(({ chunkModel }) => ({
              id: chunkModel.id,
              structure: chunkModel.structure,
              meaning: chunkModel.meaning || undefined,
              notes: chunkModel.notes,
              examples: chunkModel.examples.map(({ chunk }) => ({ id: chunk.id, text: chunk.text })),
            })),
      },
      constraints: {
        ...dto.constraints,
        sceneId: dto.constraints?.sceneId || topic.sceneId,
        difficulty: dto.constraints?.difficulty || topic.difficulty,
      },
      previousPipeline: Array.isArray(dto.previousPipeline) ? dto.previousPipeline : savedPipeline,
    };
  }

  private async buildContext(dto: WarmupGenerationDto): Promise<WarmupGenerationContext> {
    let laterLearnClaims: WarmupMaterialClaim[] = [];
    let earlierClaims: WarmupMaterialClaim[] = [];
    let difficulty = dto.difficulty || dto.constraints?.difficulty || 'L2';

    if (dto.constraints?.sceneId) {
      try {
        const group = await this.materialConstraints.getGroupContext(dto.constraints.sceneId);
        laterLearnClaims = group.laterScenes
          .flatMap((scene) => scene.claims)
          .filter((claim) => claim.role === 'learn')
          .map((claim) => ({ kind: claim.kind, materialId: claim.materialId }));
        earlierClaims = group.earlierScenes
          .flatMap((scene) => scene.claims)
          .map((claim) => ({ kind: claim.kind, materialId: claim.materialId }));
        if (dto.constraints.difficulty) difficulty = dto.constraints.difficulty;
      } catch (error: any) {
        this.logger.warn(`[warmup-generate] 读取组上下文失败: ${error.message}`);
      }
    }

    const split = splitWarmupConstraintClaims({ dto, laterLearnClaims, earlierClaims });
    const forbiddenClaims = this.mergeClaims(
      split.forbiddenClaims,
      await this.resolveUntypedIds(dto.constraints?.excludedMaterialIds ?? []),
      split.poolIds,
    );
    const reviewClaims = this.mergeClaims(
      split.reviewClaims,
      await this.resolveUntypedIds(dto.constraints?.reviewMaterialIds ?? []),
      split.poolIds,
    );

    return buildWarmupGenerationContext({
      dto,
      difficulty,
      forbiddenMaterials: await this.resolveClaimTexts(forbiddenClaims),
      reviewMaterials: await this.resolveClaimTexts(reviewClaims),
      reviewClaimIds: new Set(reviewClaims.map((claim) => claim.materialId)),
    });
  }

  private mergeClaims(
    base: WarmupMaterialClaim[],
    extra: WarmupMaterialClaim[],
    poolIds: Set<string>,
  ): WarmupMaterialClaim[] {
    const merged = [...base];
    for (const claim of extra) {
      if (poolIds.has(claim.materialId)) continue;
      if (!merged.some((item) => item.materialId === claim.materialId)) merged.push(claim);
    }
    return merged;
  }

  private async resolveUntypedIds(ids: string[]): Promise<WarmupMaterialClaim[]> {
    const uniqueIds = [...new Set(ids.filter(Boolean))];
    if (!uniqueIds.length) return [];
    const [vocabs, chunks, patterns] = await Promise.all([
      this.prisma.vocabulary.findMany({ where: { id: { in: uniqueIds } }, select: { id: true } }),
      this.prisma.chunk.findMany({ where: { id: { in: uniqueIds } }, select: { id: true } }),
      this.prisma.sentencePattern.findMany({ where: { id: { in: uniqueIds } }, select: { id: true } }),
    ]);
    return [
      ...vocabs.map((item) => ({ kind: 'vocab' as const, materialId: item.id })),
      ...chunks.map((item) => ({ kind: 'chunk' as const, materialId: item.id })),
      ...patterns.map((item) => ({ kind: 'pattern' as const, materialId: item.id })),
    ];
  }

  private async resolveClaimTexts(claims: WarmupMaterialClaim[]): Promise<string[]> {
    if (!claims.length) return [];
    try {
      const texts = await this.materialConstraints.resolveMaterialTexts(claims);
      return [...texts.values()].filter(Boolean);
    } catch {
      return [];
    }
  }

  private async generateNewGroups(
    context: WarmupGenerationContext,
    prompt: string,
    alreadyAccepted: unknown[] = [],
  ) {
    const raw = await this.requestPipeline(context, prompt);
    const normalized = this.practiceAi.normalizeWarmupPipeline(raw);
    this.logger.log(`[warmup-generate] 模型返回 ${raw.length} 组，结构校验后 ${normalized.length} 组`);
    if (normalized.length < raw.length) {
      const keptTargets = new Set(normalized.map((item) => String(item?.vocabWord ?? item?.chunk ?? item?.pattern ?? item?.sourceText ?? '')));
      const dropped = raw
        .map((item) => String(item?.vocabWord ?? item?.chunk ?? item?.pattern ?? item?.sourceText ?? item?.type ?? 'unknown'))
        .filter((target) => !keptTargets.has(target))
        .slice(0, 8);
      this.logger.warn(`[warmup-generate] 结构校验丢掉 ${raw.length - normalized.length} 组${dropped.length ? `：${dropped.join(', ')}` : ''}`);
    }
    return this.acceptGenerated(context, normalized, alreadyAccepted);
  }

  private acceptGenerated(
    context: WarmupGenerationContext,
    generated: unknown[],
    alreadyAccepted: unknown[] = [],
  ) {
    const existing = [...context.previousPipeline, ...alreadyAccepted];
    const deduped = filterGeneratedWarmupPipeline(generated, existing, {
      allowRepeatedTargets: context.exampleVariation || context.practiceExpand,
    });
    const missing = warmupMissingMaterials(context);
    const hasMissing = missing.vocabs.length + missing.chunks.length + missing.patterns.length > 0;
    const useful = context.exampleVariation || context.practiceExpand || !hasMissing
      ? { pipeline: deduped.pipeline, droppedGroups: 0 }
      : filterGeneratedWarmupToMissingCoverage(deduped.pipeline, missing);
    if (deduped.droppedGroups || deduped.droppedItems || useful.droppedGroups) {
      this.logger.log(
        `[warmup-generate] 去掉重复题组 ${deduped.droppedGroups}、重复题目 ${deduped.droppedItems}、未覆盖缺口题组 ${useful.droppedGroups}，保留 ${useful.pipeline.length} 组`,
      );
    }
    return useful.pipeline;
  }

  private async requestPipeline(
    context: WarmupGenerationContext,
    prompt: string,
  ): Promise<Array<Record<string, unknown>>> {
    const runtime = await this.practiceAi.getLlmRuntime();
    const system = warmupPipelineSystemPrompt(context);
    if (this.practiceAi.prefersNativeWarmupJson(runtime.config)) {
      return this.practiceAi.generateHybridWarmupPipeline(
        runtime.config,
        system,
        prompt,
        0.4,
      );
    }
    const { text } = await generateText({
      model: runtime.provider(),
      system,
      prompt,
      temperature: 0.4,
      maxOutputTokens: WARMUP_PIPELINE_MAX_OUTPUT_TOKENS,
    });
    const parsed = JSON.parse(this.practiceAi.extractJson(text).trim()) as { pipeline?: unknown };
    if (!Array.isArray(parsed.pipeline)) throw new Error('Warmup pipeline output is missing pipeline');
    return parsed.pipeline as Array<Record<string, unknown>>;
  }
}
