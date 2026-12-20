export type WarmupDiversitySnapshot = {
  typeCounts: Record<string, number>;
  directionCounts: {
    zh_to_en: number;
    en_to_zh: number;
    decomposition: number;
  };
  preferredTypes: string[];
  preferredDirections: Array<'zh_to_en' | 'en_to_zh'>;
  usedOpeners: string[];
};

const EXERCISE_TYPES = [
  'chunk_substitution',
  'vocab_sentence_building',
  'pattern_drill',
  'sentence_decomposition',
] as const;

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function englishLines(item: Record<string, unknown>): string[] {
  if (item.type === 'sentence_decomposition') {
    return [String(item.fullSentence ?? '').trim()].filter(Boolean);
  }
  const direction = item.direction === 'en_to_zh' ? 'en_to_zh' : 'zh_to_en';
  const rows = item.type === 'vocab_sentence_building'
    ? (Array.isArray(item.patterns) ? item.patterns : []).flatMap((pattern) => {
        const group = asRecord(pattern);
        return Array.isArray(group.items) ? group.items : [];
      })
    : (Array.isArray(item.items) ? item.items : []);
  return rows.map((row) => {
    const entry = asRecord(row);
    return String(direction === 'en_to_zh' ? entry.en ?? '' : entry.answer ?? '').trim();
  }).filter(Boolean);
}

function openerOf(sentence: string): string {
  return sentence
    .toLowerCase()
    .replace(/[^a-z0-9'\s]/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .join(' ');
}

function leastUsed(counts: Record<string, number>, keys: readonly string[]): string[] {
  const min = Math.min(...keys.map((key) => counts[key] ?? 0));
  return keys.filter((key) => (counts[key] ?? 0) === min);
}

export function summarizeWarmupDiversity(pipeline: unknown): WarmupDiversitySnapshot {
  const typeCounts: Record<string, number> = Object.fromEntries(EXERCISE_TYPES.map((type) => [type, 0]));
  const directionCounts = { zh_to_en: 0, en_to_zh: 0, decomposition: 0 };
  const openerCounts = new Map<string, number>();

  for (const raw of Array.isArray(pipeline) ? pipeline : []) {
    const item = asRecord(raw);
    const type = String(item.type ?? '');
    if (type in typeCounts) typeCounts[type] += 1;
    if (type === 'sentence_decomposition') directionCounts.decomposition += 1;
    else if (item.direction === 'en_to_zh') directionCounts.en_to_zh += 1;
    else directionCounts.zh_to_en += 1;
    for (const line of englishLines(item)) {
      const opener = openerOf(line);
      if (opener) openerCounts.set(opener, (openerCounts.get(opener) ?? 0) + 1);
    }
  }

  return {
    typeCounts,
    directionCounts,
    preferredTypes: leastUsed(typeCounts, EXERCISE_TYPES),
    preferredDirections: leastUsed(
      { zh_to_en: directionCounts.zh_to_en, en_to_zh: directionCounts.en_to_zh },
      ['zh_to_en', 'en_to_zh'],
    ) as Array<'zh_to_en' | 'en_to_zh'>,
    usedOpeners: [...openerCounts.entries()]
      .filter(([, count]) => count >= 2)
      .sort((left, right) => right[1] - left[1])
      .map(([opener]) => opener)
      .slice(0, 12),
  };
}

export function warmupBatchLacksDiversity(pipeline: unknown): boolean {
  const groups = Array.isArray(pipeline) ? pipeline.map((item) => asRecord(item)) : [];
  if (groups.length < 3) return false;

  const types = new Set(groups.map((item) => String(item.type ?? '')).filter(Boolean));
  const directions = new Set(
    groups
      .filter((item) => item.type !== 'sentence_decomposition')
      .map((item) => (item.direction === 'en_to_zh' ? 'en_to_zh' : 'zh_to_en')),
  );
  if (types.size < 2 || directions.size < 2) return true;

  const openers = groups.flatMap((item) => englishLines(item).map(openerOf).filter(Boolean));
  const openerCounts = new Map<string, number>();
  for (const opener of openers) openerCounts.set(opener, (openerCounts.get(opener) ?? 0) + 1);
  const repeated = [...openerCounts.values()].filter((count) => count >= 3).length;
  return repeated >= 2;
}

export function buildWarmupDiversityBrief(existing: unknown, generated: unknown = []): string {
  const snapshot = summarizeWarmupDiversity([
    ...(Array.isArray(existing) ? existing : []),
    ...(Array.isArray(generated) ? generated : []),
  ]);
  return [
    '',
    '## Diversity plan for this round',
    `Existing types: chunk_substitution ${snapshot.typeCounts.chunk_substitution}, vocab_sentence_building ${snapshot.typeCounts.vocab_sentence_building}, pattern_drill ${snapshot.typeCounts.pattern_drill}, sentence_decomposition ${snapshot.typeCounts.sentence_decomposition}.`,
    `Existing directions: zh_to_en ${snapshot.directionCounts.zh_to_en}, en_to_zh ${snapshot.directionCounts.en_to_zh}, decomposition ${snapshot.directionCounts.decomposition}.`,
    `Prefer underused types this round: ${snapshot.preferredTypes.join(', ')}.`,
    `Prefer underused direction this round: ${snapshot.preferredDirections.join(', ')}.`,
    snapshot.usedOpeners.length
      ? `Already overused English openings, do not start new sentences with them: ${snapshot.usedOpeners.join(', ')}.`
      : '',
    'Each new group must use a different everyday situation and speech act.',
    'Inside one group, the two items must not share the same opening, the same object-place frame, or the same "I thought / I left / I sent" template.',
    'Do not copy teaching-model example sentences. Use those examples only as evidence of the verb form, then write a new spoken line.',
    'Mix statement, question, and short reply where the target meaning allows.',
    '',
  ].filter(Boolean).join('\n');
}
