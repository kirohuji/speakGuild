/**
 * Warmup target resolution for local/offline judging.
 * Turns a concrete sample chunk into the construction this subquestion trains.
 * Optional relatedChunkModels help when available; otherwise align sample ↔ expected.
 */

export type RelatedChunkModel = {
  structure: string;
  meaning?: string;
};

export type ResolvedWarmupJudgeTarget = {
  /** Original sample / pattern string from the exercise. */
  sampleTarget: string | null;
  /** Construction the model must check (may equal sampleTarget). */
  effectiveTarget: string | null;
  /** Matching chunk_models.structure values, when found. */
  relatedConstructions: string[];
  /** Why effectiveTarget was chosen — for tests / debugging payload. */
  resolution: 'unchanged' | 'chunk_model' | 'aligned' | 'reference' | 'none';
};

const DETERMINERS = new Set(['a', 'an', 'the', 'this', 'that', 'these', 'those', 'my', 'your', 'his', 'her', 'our', 'their']);

/** Pronouns / auxiliaries / prepositions — not enough to keep a construction after alignment. */
const FUNCTION_WORDS = new Set([
  ...DETERMINERS,
  'i', 'you', 'we', 'they', 'he', 'she', 'it', 'me', 'him', 'us', 'them',
  'will', 'would', 'shall', 'should', 'can', 'could', 'may', 'might', 'must',
  'to', 'for', 'of', 'in', 'on', 'at', 'from', 'with', 'by', 'as', 'and', 'or', 'but', 'not',
  'be', 'is', 'are', 'was', 'were', 'been', 'am', 'do', 'does', 'did', 'have', 'has', 'had',
  'let', 'lets',
]);

const IRREGULAR: Record<string, string> = {
  used: 'use', got: 'get', gotten: 'get', getting: 'get', took: 'take', taken: 'take', taking: 'take',
  am: 'be', is: 'be', are: 'be', was: 'be', were: 'be', been: 'be', being: 'be',
  did: 'do', does: 'do', done: 'do', has: 'have', had: 'have', having: 'have',
  went: 'go', gone: 'go', going: 'go', came: 'come', coming: 'come', made: 'make', making: 'make',
  needs: 'need', needing: 'need', puts: 'put', putting: 'put',
};

export function normalizeJudgeAnswer(value: string): string {
  return value
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/\bcan't\b/g, 'can not')
    .replace(/\bcannot\b/g, 'can not')
    .replace(/\bwon't\b/g, 'will not')
    .replace(/n't\b/g, ' not')
    .replace(/\bi'm\b/g, 'i am')
    .replace(/\b(you|we|they)'re\b/g, '$1 are')
    .replace(/\b(\w+)'ll\b/g, '$1 will')
    .replace(/\b(\w+)'ve\b/g, '$1 have')
    .replace(/\b(\w+)'d\b/g, '$1 would')
    .trim()
    .replace(/[.!?。！？]+$/u, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function answersMatchExpected(userAnswer: string, expectedAnswer?: string | null): boolean {
  const expected = (expectedAnswer ?? '').trim();
  if (!expected || !userAnswer.trim()) return false;
  return normalizeJudgeAnswer(userAnswer) === normalizeJudgeAnswer(expected);
}

export function tokenizeEnglish(text: string): string[] {
  const normalized = text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/\bcan't\b/g, 'can not')
    .replace(/\bcannot\b/g, 'can not')
    .replace(/\bwon't\b/g, 'will not')
    .replace(/n't\b/g, ' not')
    .replace(/\bi'm\b/g, 'i am')
    .replace(/\b(you|we|they)'re\b/g, '$1 are')
    .replace(/\b(\w+)'ll\b/g, '$1 will')
    .replace(/\b(\w+)'ve\b/g, '$1 have')
    .replace(/\b(\w+)'d\b/g, '$1 would');
  return normalized.match(/[a-z]+|\d+/g) ?? [];
}

export function wordRoot(word: string): string {
  const known = IRREGULAR[word];
  if (known) return known;
  if (/ies$/.test(word)) return `${word.slice(0, -3)}y`;
  if (/ing$/.test(word) && word.length > 4) {
    return word.slice(0, -3).replace(/([b-df-hj-np-tv-z])\1$/, '$1');
  }
  if (/ied$/.test(word)) return `${word.slice(0, -3)}y`;
  if (/ed$/.test(word) && word.length > 4) {
    return word.slice(0, -2).replace(/([b-df-hj-np-tv-z])\1$/, '$1');
  }
  if (/s$/.test(word) && !/(ss|us|is)$/.test(word) && word.length > 3) return word.slice(0, -1);
  return word;
}

function comparable(word: string): string {
  return wordRoot(word).replace(/e+$/, '');
}

function contentTokens(text: string): string[] {
  return tokenizeEnglish(text).filter((token) => !DETERMINERS.has(token));
}

function hasSlotMarkers(text: string): boolean {
  return /\[[^\]]+\]|_{2,}|\.{3}|…/.test(text);
}

/** Fixed lexical pieces of a chunk_model / pattern structure, in order. */
export function structureFixedTokens(structure: string): string[] {
  return structure
    .split(/(\[[^\]]+\]|_{2,}|\.{2,}|…)/)
    .filter((part) => part && !/^(\[|__|\.\.|…)/.test(part))
    .flatMap((part) => contentTokens(part));
}

/** Whether every fixed token of the structure appears (inflected OK) in the reference sentence. */
export function structureFitsReference(structure: string, reference: string): boolean {
  const fixed = structureFixedTokens(structure);
  if (!fixed.length) return false;
  const haystack = contentTokens(reference).map(comparable);
  let cursor = 0;
  for (const token of fixed) {
    const needle = comparable(token);
    let found = -1;
    for (let i = cursor; i < haystack.length; i++) {
      if (haystack[i] === needle) {
        found = i;
        break;
      }
    }
    if (found < 0) return false;
    cursor = found + 1;
  }
  return true;
}

/**
 * Align sample chunk tokens with the reference answer and emit a slotted construction
 * when the reference replaces open-class fillers from the sample.
 */
export function abstractConstructionFromAlignment(
  sampleTarget: string,
  expectedAnswer: string,
): string | null {
  const sample = contentTokens(sampleTarget);
  const expected = contentTokens(expectedAnswer);
  if (!sample.length || !expected.length) return null;

  // LCS over comparable roots keeps shared frame order.
  const n = sample.length;
  const m = expected.length;
  const dp: number[][] = Array.from({ length: n + 1 }, () => Array(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] =
        comparable(sample[i]) === comparable(expected[j])
          ? dp[i + 1][j + 1] + 1
          : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }

  const sharedSampleIndexes: number[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (comparable(sample[i]) === comparable(expected[j])) {
      sharedSampleIndexes.push(i);
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      i++;
    } else {
      j++;
    }
  }

  if (!sharedSampleIndexes.length) return null;
  // Entire sample survives in the reference (allowing inflection) → keep sample.
  if (sharedSampleIndexes.length === sample.length) return sampleTarget.trim();

  const parts: string[] = [];
  let previous = -1;
  for (const index of sharedSampleIndexes) {
    if (index > previous + 1) {
      const gap = sample.slice(previous + 1, index);
      parts.push(slotLabelForGap(gap));
    }
    parts.push(sample[index]);
    previous = index;
  }
  if (previous < sample.length - 1) {
    parts.push(slotLabelForGap(sample.slice(previous + 1)));
  }

  const rendered = parts.join(' ').replace(/\s+/g, ' ').trim();
  const fixed = structureFixedTokens(rendered);
  // Degenerate: no fixed tokens, or only pronouns/auxiliaries/prepositions left
  // (e.g. I'll get back to you ↔ reply to you must not become "i will [something] to you").
  if (!fixed.length || !fixed.some((token) => !FUNCTION_WORDS.has(token) && !FUNCTION_WORDS.has(comparable(token)))) {
    return null;
  }
  return rendered;
}

function slotLabelForGap(gap: string[]): string {
  if (!gap.length) return '[something]';
  if (gap.every((token) => token.endsWith('ing'))) return '[doing]';
  if (gap.length === 1 && /ed$|en$/.test(gap[0])) return '[past participle]';
  return '[something]';
}

export function pickBestChunkModel(
  models: RelatedChunkModel[],
  expectedAnswer?: string | null,
): RelatedChunkModel | null {
  if (!models.length) return null;
  const reference = (expectedAnswer ?? '').trim();
  if (!reference) return models[0];
  const fitting = models.filter((model) => structureFitsReference(model.structure, reference));
  return fitting[0] ?? models[0];
}

/**
 * Resolve what the cloud judge should treat as the training construction.
 * Prefer an explicit chunk_model that covers this sample; otherwise align sample ↔ expected.
 */
export function resolveWarmupJudgeTarget(input: {
  targetText?: string | null;
  expectedAnswer?: string | null;
  relatedChunkModels?: RelatedChunkModel[] | null;
  /** 题型；chunk_substitution 以参考答案为准（见下方 reference 分支）。 */
  stepType?: string | null;
}): ResolvedWarmupJudgeTarget {
  const sampleTarget = (input.targetText ?? '').trim() || null;
  const expectedAnswer = (input.expectedAnswer ?? '').trim() || null;
  const models = (input.relatedChunkModels ?? []).filter((model) => model.structure?.trim());
  const relatedConstructions = [...new Set(models.map((model) => model.structure.trim()))];

  if (!sampleTarget) {
    return {
      sampleTarget: null,
      effectiveTarget: null,
      relatedConstructions,
      resolution: 'none',
    };
  }

  if (hasSlotMarkers(sampleTarget)) {
    return {
      sampleTarget,
      effectiveTarget: sampleTarget,
      relatedConstructions,
      resolution: 'unchanged',
    };
  }

  // Prototype item: reference still carries the sample's lexical core → keep the sample.
  if (expectedAnswer && structureFitsReference(sampleTarget, expectedAnswer)) {
    return {
      sampleTarget,
      effectiveTarget: sampleTarget,
      relatedConstructions,
      resolution: 'unchanged',
    };
  }

  // Transfer item: sample fillers were swapped in the reference.
  // Prefer the authored chunk_model frame when it still fits the reference.
  const bestModel = pickBestChunkModel(models, expectedAnswer);
  if (
    bestModel &&
    (!expectedAnswer || structureFitsReference(bestModel.structure, expectedAnswer))
  ) {
    return {
      sampleTarget,
      effectiveTarget: bestModel.structure.trim(),
      relatedConstructions,
      resolution: 'chunk_model',
    };
  }

  if (expectedAnswer) {
    const aligned = abstractConstructionFromAlignment(sampleTarget, expectedAnswer);
    if (aligned) {
      return {
        sampleTarget,
        effectiveTarget: aligned,
        relatedConstructions,
        resolution: aligned === sampleTarget ? 'unchanged' : 'aligned',
      };
    }
    // 参考答案优先：参考答案既没保留样例核心，也不符合任何关联 chunk_model，
    // 说明这道题的标准答案本身不练该 chunk，不能再拿样例/模型去否决它。
    if (input.stepType === 'chunk_substitution') {
      return {
        sampleTarget,
        effectiveTarget: null,
        relatedConstructions,
        resolution: 'reference',
      };
    }
    // Expected left the sample core, but a related model still describes the family.
    if (bestModel) {
      return {
        sampleTarget,
        effectiveTarget: bestModel.structure.trim(),
        relatedConstructions,
        resolution: 'chunk_model',
      };
    }
  }

  return {
    sampleTarget,
    effectiveTarget: sampleTarget,
    relatedConstructions,
    resolution: 'unchanged',
  };
}

/** Payload fields merged into the LLM user JSON for cloud judging. */
export function buildWarmupJudgePromptPayload(
  dto: {
    stepType: string;
    direction?: 'zh_to_en' | 'en_to_zh';
    prompt: string;
    expectedAnswer?: string;
    userAnswer: string;
    targetText?: string;
    requiredWords?: string[];
    targetMeaning?: string;
  },
  resolved: ResolvedWarmupJudgeTarget,
) {
  const direction = dto.direction ?? 'zh_to_en';
  return {
    ...dto,
    direction,
    sampleTarget: resolved.sampleTarget,
    // Judge against the resolved construction; keep targetText for backward-compatible field name.
    targetText:
      direction === 'en_to_zh'
        ? dto.targetText
        : resolved.resolution === 'reference'
          ? undefined
          : resolved.effectiveTarget ?? dto.targetText,
    effectiveTarget: resolved.effectiveTarget,
    relatedConstructions: resolved.relatedConstructions,
    targetResolution: resolved.resolution,
  };
}
