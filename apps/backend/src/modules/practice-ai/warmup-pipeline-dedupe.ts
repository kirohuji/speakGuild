import { englishTextUsesPhrase, englishTextUsesTarget, englishWordsMatch } from './english-material-match';

export type WarmupExerciseRecord = {
  english: string;
  chinese: string;
  target: string;
};

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

export function normalizeWarmupExerciseText(value: unknown): string {
  return String(value ?? '')
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/[^a-z0-9\u4e00-\u9fa5'\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function exerciseTokens(value: string): string[] {
  return normalizeWarmupExerciseText(value).match(/[a-z0-9]+|[\u4e00-\u9fa5]+/g) ?? [];
}

function jaccard(left: string[], right: string[]): number {
  const a = new Set(left);
  const b = new Set(right);
  if (!a.size || !b.size) return 0;
  let intersection = 0;
  for (const token of a) if (b.has(token)) intersection += 1;
  return intersection / Math.max(a.size, b.size);
}

function sharedPrefixLength(left: string[], right: string[]): number {
  let index = 0;
  while (index < left.length && index < right.length && left[index] === right[index]) index += 1;
  return index;
}

export function warmupGroupTarget(item: Record<string, unknown>): string {
  return String(item.chunk ?? item.pattern ?? item.vocabWord ?? item.sourceText ?? '').trim();
}

export function warmupTargetsMatch(left: string, right: string): boolean {
  const a = normalizeWarmupExerciseText(left);
  const b = normalizeWarmupExerciseText(right);
  if (!a || !b) return false;
  if (a === b) return true;
  const aWords = a.split(' ').filter(Boolean);
  const bWords = b.split(' ').filter(Boolean);
  return aWords.length === 1 && bWords.length === 1 && englishWordsMatch(aWords[0], bWords[0]);
}

export function collectWarmupExerciseRecords(pipeline: unknown): WarmupExerciseRecord[] {
  const records: WarmupExerciseRecord[] = [];
  for (const raw of Array.isArray(pipeline) ? pipeline : []) {
    const item = asRecord(raw);
    const target = warmupGroupTarget(item);
    if (item.type === 'sentence_decomposition') {
      const english = String(item.fullSentence ?? '').trim();
      const chinese = String(item.fullSentenceZh ?? '').trim();
      if (english || chinese) records.push({ english, chinese, target });
      continue;
    }
    const direction = item.direction === 'en_to_zh' ? 'en_to_zh' : 'zh_to_en';
    const rows = item.type === 'vocab_sentence_building'
      ? (Array.isArray(item.patterns) ? item.patterns : []).flatMap((pattern) => {
          const group = asRecord(pattern);
          return Array.isArray(group.items) ? group.items : [];
        })
      : (Array.isArray(item.items) ? item.items : []);
    for (const row of rows) {
      const entry = asRecord(row);
      const english = String(direction === 'en_to_zh' ? entry.en ?? '' : entry.answer ?? '').trim();
      const chinese = String(direction === 'en_to_zh' ? entry.answer ?? '' : entry.zh ?? '').trim();
      if (english || chinese) records.push({ english, chinese, target });
    }
  }
  return records;
}

export function warmupExercisesAreNearDuplicates(left: WarmupExerciseRecord, right: WarmupExerciseRecord): boolean {
  const englishLeft = normalizeWarmupExerciseText(left.english);
  const englishRight = normalizeWarmupExerciseText(right.english);
  const chineseLeft = normalizeWarmupExerciseText(left.chinese);
  const chineseRight = normalizeWarmupExerciseText(right.chinese);
  if (englishLeft && englishLeft === englishRight) return true;
  if (chineseLeft && chineseLeft === chineseRight) return true;

  const leftTokens = exerciseTokens(left.english);
  const rightTokens = exerciseTokens(right.english);
  const overlap = jaccard(leftTokens, rightTokens);
  if (overlap >= 0.72) return true;

  const sameTarget = warmupTargetsMatch(left.target, right.target);
  if (sameTarget && overlap >= 0.5) return true;
  if (sameTarget && sharedPrefixLength(leftTokens, rightTokens) >= 3 && Math.min(leftTokens.length, rightTokens.length) >= 5) {
    return true;
  }
  return false;
}

function itemRecords(item: Record<string, unknown>): WarmupExerciseRecord[] {
  return collectWarmupExerciseRecords([item]);
}

function translationRows(item: Record<string, unknown>): Array<Record<string, unknown>> {
  return (Array.isArray(item.items) ? item.items : []).map((row) => asRecord(row));
}

function keepFreshRows(
  rows: Array<Record<string, unknown>>,
  direction: string,
  target: string,
  seen: WarmupExerciseRecord[],
): Array<Record<string, unknown>> {
  const kept: Array<Record<string, unknown>> = [];
  for (const row of rows) {
    const record: WarmupExerciseRecord = {
      english: String(direction === 'en_to_zh' ? row.en ?? '' : row.answer ?? '').trim(),
      chinese: String(direction === 'en_to_zh' ? row.answer ?? '' : row.zh ?? '').trim(),
      target,
    };
    if (seen.some((existing) => warmupExercisesAreNearDuplicates(record, existing))) continue;
    kept.push(row);
    seen.push(record);
  }
  return kept;
}

export function filterGeneratedWarmupPipeline(
  generated: unknown,
  existing: unknown,
  options?: { allowRepeatedTargets?: boolean },
): { pipeline: Record<string, unknown>[]; droppedGroups: number; droppedItems: number } {
  const existingRecords = collectWarmupExerciseRecords(existing);
  const existingTargets = (Array.isArray(existing) ? existing : [])
    .map((item) => warmupGroupTarget(asRecord(item)))
    .filter(Boolean);
  const seen = [...existingRecords];
  const pipeline: Record<string, unknown>[] = [];
  let droppedGroups = 0;
  let droppedItems = 0;

  for (const raw of Array.isArray(generated) ? generated : []) {
    const item = asRecord(raw);
    const target = warmupGroupTarget(item);
    const repeatedTarget = !options?.allowRepeatedTargets
      && Boolean(target)
      && existingTargets.some((existingTarget) => warmupTargetsMatch(target, existingTarget));
    if (repeatedTarget) {
      droppedGroups += 1;
      droppedItems += itemRecords(item).length;
      continue;
    }

    if (item.type === 'sentence_decomposition') {
      const records = itemRecords(item);
      if (records.some((record) => seen.some((existingRecord) => warmupExercisesAreNearDuplicates(record, existingRecord)))) {
        droppedGroups += 1;
        droppedItems += records.length;
        continue;
      }
      seen.push(...records);
      pipeline.push(item);
      existingTargets.push(target);
      continue;
    }

    const direction = item.direction === 'en_to_zh' ? 'en_to_zh' : 'zh_to_en';
    if (item.type === 'vocab_sentence_building') {
      const nextPatterns = (Array.isArray(item.patterns) ? item.patterns : []).map((pattern) => {
        const group = asRecord(pattern);
        const rows = (Array.isArray(group.items) ? group.items : []).map((row) => asRecord(row));
        const kept = keepFreshRows(rows, direction, target, seen);
        droppedItems += rows.length - kept.length;
        return { ...group, items: kept };
      }).filter((pattern) => Array.isArray(pattern.items) && pattern.items.length >= 2);
      if (!nextPatterns.length) {
        droppedGroups += 1;
        continue;
      }
      pipeline.push({ ...item, patterns: nextPatterns });
      existingTargets.push(target);
      continue;
    }

    const rows = translationRows(item);
    const kept = keepFreshRows(rows, direction, target, seen);
    droppedItems += rows.length - kept.length;
    if (kept.length < 2) {
      droppedGroups += 1;
      droppedItems += kept.length;
      continue;
    }
    pipeline.push({ ...item, items: kept });
    existingTargets.push(target);
  }

  return { pipeline, droppedGroups, droppedItems };
}

export function warmupGroupEnglishText(item: Record<string, unknown>): string {
  if (item.type === 'sentence_decomposition') {
    const levels = Array.isArray(item.levels) ? item.levels : [];
    return [item.fullSentence, ...levels.map((level) => asRecord(level).en)].filter(Boolean).join(' ');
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
    return String(direction === 'en_to_zh' ? entry.en ?? '' : entry.answer ?? '');
  }).join(' ');
}

export function warmupPipelineCoversMaterial(
  pipeline: unknown,
  material: string,
  kind: 'vocab' | 'chunk' | 'pattern',
): boolean {
  const target = String(material ?? '').trim();
  if (!target) return false;
  return (Array.isArray(pipeline) ? pipeline : []).some((raw) => {
    const item = asRecord(raw);
    const declaredTarget = warmupGroupTarget(item);
    if (declaredTarget && warmupTargetsMatch(declaredTarget, target)) return true;
    const english = warmupGroupEnglishText(item);
    return kind === 'vocab' && !target.includes(' ')
      ? englishTextUsesTarget(english, target)
      : englishTextUsesPhrase(english, target) || englishTextUsesTarget(english, target);
  });
}

export function filterGeneratedWarmupToMissingCoverage(
  generated: unknown,
  missing: {
    vocabs?: Array<{ word?: string }>;
    chunks?: Array<{ text?: string }>;
    patterns?: Array<{ pattern?: string }>;
  },
): { pipeline: Record<string, unknown>[]; droppedGroups: number } {
  const missingMaterials = [
    ...(missing.vocabs ?? []).map((item) => ({ kind: 'vocab' as const, text: String(item.word ?? '').trim() })),
    ...(missing.chunks ?? []).map((item) => ({ kind: 'chunk' as const, text: String(item.text ?? '').trim() })),
    ...(missing.patterns ?? []).map((item) => ({ kind: 'pattern' as const, text: String(item.pattern ?? '').trim() })),
  ].filter((item) => item.text);
  if (!missingMaterials.length) {
    return { pipeline: (Array.isArray(generated) ? generated : []).map((item) => asRecord(item)), droppedGroups: 0 };
  }

  const pipeline: Record<string, unknown>[] = [];
  let droppedGroups = 0;
  for (const raw of Array.isArray(generated) ? generated : []) {
    const item = asRecord(raw);
    const declaredTarget = warmupGroupTarget(item);
    const coversMissing = missingMaterials.some((material) => (
      warmupPipelineCoversMaterial([item], material.text, material.kind)
      || (declaredTarget && warmupTargetsMatch(declaredTarget, material.text))
    ));
    if (!coversMissing) {
      droppedGroups += 1;
      continue;
    }
    pipeline.push(item);
  }
  return { pipeline, droppedGroups };
}

export function buildWarmupExistingExerciseBrief(pipeline: unknown): string {
  const groups = Array.isArray(pipeline) ? pipeline : [];
  if (!groups.length) return '';
  const records = collectWarmupExerciseRecords(groups);
  const targets = [...new Set(groups.map((item) => warmupGroupTarget(asRecord(item))).filter(Boolean))];
  return [
    '',
    '## EXISTING EXERCISES — READ THESE BEFORE WRITING ANYTHING',
    `The topic already has ${groups.length} groups and ${records.length} learner items. Inspect every line below.`,
    'Do NOT repeat any existing English sentence, Chinese prompt, scenario, collocation, or sentence frame.',
    'Do NOT create another group for a target that already has its own group.',
    'Changing only a noun, place, or adjective in an existing sentence still counts as a duplicate.',
    targets.length ? `Already practised targets: ${targets.join(' | ')}` : '',
    'Existing bilingual items:',
    ...records.map((record, index) => `${index + 1}. [${record.target || 'item'}] ${record.chinese || '—'} => ${record.english || '—'}`),
    'Write only new spoken lines that a person would actually say. Avoid textbook drills and stock frames already used above.',
    '',
  ].filter(Boolean).join('\n');
}
