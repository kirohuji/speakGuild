import {
  PronunciationScoreResult,
  PronunciationWordResult,
  TencentSoeResult,
  TencentSoeWord,
} from './pronunciation-eval.types';

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

function scoreToProb(score: number | undefined): number {
  if (score == null || score < 0) return 0;
  return clamp01(score / 100);
}

function displayWord(word: TencentSoeWord): string {
  const reference = word.ReferenceWord?.trim();
  if (reference) return reference.replace(/_\d+$/, '');
  return (word.Word ?? '').trim();
}

function mapWord(word: TencentSoeWord): PronunciationWordResult | null {
  if (word.MatchTag === 1) return null;
  const text = displayWord(word);
  if (!text || text === '*') return null;
  const omitted = word.MatchTag === 2;
  return {
    text,
    prob: omitted ? 0 : scoreToProb(word.PronAccuracy),
    start: Math.max(0, Number(word.MemBeginTime ?? 0) / 1000),
    end: Math.max(0, Number(word.MemEndTime ?? 0) / 1000),
    omitted,
  };
}

export function mapTencentSoeResult(raw: TencentSoeResult): PronunciationScoreResult {
  const words = (raw.Words ?? [])
    .map(mapWord)
    .filter((word): word is PronunciationWordResult => word != null);

  const suggested = raw.SuggestedScore;
  const accuracy = raw.PronAccuracy;
  const sentenceScore = suggested != null && suggested >= 0 ? suggested : accuracy;

  return {
    prob: scoreToProb(sentenceScore),
    words,
  };
}

export function parseTencentSoeResult(payload: unknown): TencentSoeResult | null {
  if (!payload) return null;
  if (typeof payload === 'object') return payload as TencentSoeResult;
  if (typeof payload !== 'string') return null;
  const trimmed = payload.trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed) as TencentSoeResult;
  } catch {
    return null;
  }
}
