import { warmupPipelineCoversMaterial } from './warmup-pipeline-dedupe';

export type WarmupVocabMaterial = {
  id?: string;
  word?: string;
  meaning?: string;
  count?: number;
  tier?: 'core' | 'ext' | 'carry';
};

export type WarmupChunkMaterial = {
  id?: string;
  text?: string;
  meaning?: string;
  count?: number;
};

export type WarmupPatternMaterial = {
  id?: string;
  pattern?: string;
  meaning?: string;
  count?: number;
};

export type WarmupChunkModelMaterial = {
  id?: string;
  structure?: string;
  meaning?: string;
  notes?: string[];
  examples?: Array<{ id?: string; text?: string }>;
};

export type WarmupGenerationDto = {
  topicId?: string;
  topicTitle?: string;
  difficulty?: string;
  materials?: {
    vocabs?: WarmupVocabMaterial[];
    chunks?: WarmupChunkMaterial[];
    patterns?: WarmupPatternMaterial[];
    chunkModels?: WarmupChunkModelMaterial[];
  };
  structure?: {
    zhToEnItems?: number;
    enToZhItems?: number;
    patternItems?: number;
    expansionUnits?: number;
    steps?: number;
    totalItems?: number;
  };
  constraints?: {
    sceneId?: string;
    excludedMaterialIds?: string[];
    reviewMaterialIds?: string[];
    difficulty?: string;
  };
  previousPipeline?: Array<Record<string, unknown>>;
  generationMode?: 'coverage' | 'example_variation' | 'practice_expand';
  exampleSentences?: string[];
  requestedGroupCount?: number;
  expandFocus?: 'zh_to_en' | 'en_to_zh' | 'pattern_drill';
};

export type WarmupMaterialClaim = {
  kind: 'vocab' | 'chunk' | 'pattern';
  materialId: string;
};

export type WarmupGenerationContext = {
  topicTitle: string;
  difficulty: string;
  exampleVariation: boolean;
  practiceExpand: boolean;
  expandFocus?: 'zh_to_en' | 'en_to_zh' | 'pattern_drill';
  exampleSentences: string[];
  requestedGroupCount: number;
  previousPipeline: Array<Record<string, unknown>>;
  vocabs: Array<WarmupVocabMaterial & { count: number; tier: 'core' | 'ext' | 'carry' }>;
  chunks: Array<WarmupChunkMaterial & { count: number }>;
  patterns: Array<WarmupPatternMaterial & { count: number }>;
  chunkModels: WarmupChunkModelMaterial[];
  missingVocabs: Array<WarmupVocabMaterial & { count: number; tier: 'core' | 'ext' | 'carry' }>;
  missingChunks: Array<WarmupChunkMaterial & { count: number }>;
  missingPatterns: Array<WarmupPatternMaterial & { count: number }>;
  forbiddenMaterials: string[];
  reviewMaterials: string[];
  structure: {
    zhToEnItems: number;
    enToZhItems: number;
    patternItems: number;
    expansionUnits: number;
    steps: number;
    totalItems: number;
  };
};

function tierOf(value?: string): 'core' | 'ext' | 'carry' {
  return value === 'ext' || value === 'carry' ? value : 'core';
}

function currentPoolIds(dto: WarmupGenerationDto): Set<string> {
  return new Set([
    ...(dto.materials?.vocabs ?? []).map((item) => item.id ?? ''),
    ...(dto.materials?.chunks ?? []).map((item) => item.id ?? ''),
    ...(dto.materials?.patterns ?? []).map((item) => item.id ?? ''),
  ].filter(Boolean));
}

/**
 * Later-pack claims must not erase materials that already belong to THIS topic.
 * They only forbid introducing extra future knowledge that is outside the current pool.
 */
export function splitWarmupConstraintClaims(input: {
  dto: WarmupGenerationDto;
  laterLearnClaims: WarmupMaterialClaim[];
  earlierClaims: WarmupMaterialClaim[];
}) {
  const poolIds = currentPoolIds(input.dto);
  const forbiddenClaims = input.laterLearnClaims.filter((claim) => !poolIds.has(claim.materialId));
  const reviewClaims = input.earlierClaims.filter((claim) => !poolIds.has(claim.materialId));
  return { poolIds, forbiddenClaims, reviewClaims };
}

export function buildWarmupGenerationContext(input: {
  dto: WarmupGenerationDto;
  difficulty: string;
  forbiddenMaterials: string[];
  reviewMaterials: string[];
  reviewClaimIds: Set<string>;
}): WarmupGenerationContext {
  const previousPipeline = Array.isArray(input.dto.previousPipeline) ? input.dto.previousPipeline : [];
  const pool = {
    vocabs: input.dto.materials?.vocabs,
    chunks: input.dto.materials?.chunks,
    patterns: input.dto.materials?.patterns,
  };
  const vocabs = (input.dto.materials?.vocabs ?? []).map((item) => {
    const covered = warmupPipelineCoversMaterial(previousPipeline, item.word ?? '', 'vocab', { id: item.id, pool });
    const review = input.reviewClaimIds.has(item.id ?? '');
    return {
      ...item,
      tier: review ? 'carry' as const : tierOf(item.tier),
      count: covered ? 1 : 0,
    };
  });
  const chunks = (input.dto.materials?.chunks ?? []).map((item) => ({
    ...item,
    count: warmupPipelineCoversMaterial(previousPipeline, item.text ?? '', 'chunk', { id: item.id, pool }) ? 1 : 0,
  }));
  const patterns = (input.dto.materials?.patterns ?? []).map((item) => ({
    ...item,
    count: warmupPipelineCoversMaterial(previousPipeline, item.pattern ?? '', 'pattern', { id: item.id, pool }) ? 1 : 0,
  }));
  const exampleSentences = (input.dto.exampleSentences ?? []).map((item) => String(item).trim()).filter(Boolean).slice(0, 12);

  return {
    topicTitle: input.dto.topicTitle?.trim() || 'Untitled topic',
    difficulty: input.difficulty,
    exampleVariation: input.dto.generationMode === 'example_variation',
    practiceExpand: input.dto.generationMode === 'practice_expand',
    expandFocus: input.dto.generationMode === 'practice_expand' ? input.dto.expandFocus : undefined,
    exampleSentences,
    requestedGroupCount: Math.max(1, input.dto.requestedGroupCount ?? (input.dto.generationMode === 'practice_expand' ? 4 : 1)),
    previousPipeline,
    vocabs,
    chunks,
    patterns,
    chunkModels: input.dto.materials?.chunkModels ?? [],
    missingVocabs: vocabs.filter((item) => item.count === 0 && item.word),
    missingChunks: chunks.filter((item) => item.count === 0 && item.text),
    missingPatterns: patterns.filter((item) => item.count === 0 && item.pattern),
    forbiddenMaterials: input.forbiddenMaterials,
    reviewMaterials: input.reviewMaterials,
    structure: {
      zhToEnItems: input.dto.structure?.zhToEnItems ?? 0,
      enToZhItems: input.dto.structure?.enToZhItems ?? 0,
      patternItems: input.dto.structure?.patternItems ?? 0,
      expansionUnits: input.dto.structure?.expansionUnits ?? 0,
      steps: input.dto.structure?.steps ?? previousPipeline.length,
      totalItems: input.dto.structure?.totalItems ?? 0,
    },
  };
}

export function warmupMissingMaterials(context: WarmupGenerationContext) {
  return {
    vocabs: context.missingVocabs.map((item) => ({ id: item.id, word: item.word })),
    chunks: context.missingChunks.map((item) => ({ id: item.id, text: item.text })),
    patterns: context.missingPatterns.map((item) => ({ id: item.id, pattern: item.pattern })),
  };
}

export function warmupUncoveredMaterials(
  context: WarmupGenerationContext,
  generated: unknown,
) {
  const pipeline = [...context.previousPipeline, ...(Array.isArray(generated) ? generated : [])];
  const pool = { vocabs: context.vocabs, chunks: context.chunks, patterns: context.patterns };
  return [
    ...context.missingVocabs.map((item) => ({ kind: 'vocab' as const, id: item.id, text: String(item.word ?? '') })),
    ...context.missingChunks.map((item) => ({ kind: 'chunk' as const, id: item.id, text: String(item.text ?? '') })),
    ...context.missingPatterns.map((item) => ({ kind: 'pattern' as const, id: item.id, text: String(item.pattern ?? '') })),
  ].filter((item) => item.text && !warmupPipelineCoversMaterial(pipeline, item.text, item.kind, { id: item.id, pool }));
}
