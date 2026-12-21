import { englishWordsMatch } from '@/features/admin/lib/english-material-match'

type WarmupExerciseRecord = {
  english: string
  chinese: string
  target: string
}

const asRecord = (value: unknown): Record<string, unknown> => (
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
)

const normalizeWarmupExerciseText = (value: unknown) => String(value ?? '')
  .toLowerCase()
  .replace(/[’‘]/g, "'")
  .replace(/[^a-z0-9\u4e00-\u9fa5'\s]/g, ' ')
  .replace(/\s+/g, ' ')
  .trim()

const exerciseTokens = (value: string) => normalizeWarmupExerciseText(value).match(/[a-z0-9]+|[\u4e00-\u9fa5]+/g) ?? []

const jaccard = (left: string[], right: string[]) => {
  const a = new Set(left)
  const b = new Set(right)
  if (!a.size || !b.size) return 0
  let intersection = 0
  for (const token of a) if (b.has(token)) intersection += 1
  return intersection / Math.max(a.size, b.size)
}

const sharedPrefixLength = (left: string[], right: string[]) => {
  let index = 0
  while (index < left.length && index < right.length && left[index] === right[index]) index += 1
  return index
}

export const warmupGroupTarget = (item: Record<string, unknown>) => (
  String(item.chunk ?? item.pattern ?? item.vocabWord ?? item.sourceText ?? '').trim()
)

const warmupTargetsMatch = (left: string, right: string) => {
  const a = normalizeWarmupExerciseText(left)
  const b = normalizeWarmupExerciseText(right)
  if (!a || !b) return false
  if (a === b) return true
  const aWords = a.split(' ').filter(Boolean)
  const bWords = b.split(' ').filter(Boolean)
  return aWords.length === 1 && bWords.length === 1 && englishWordsMatch(aWords[0], bWords[0])
}

const collectWarmupExerciseRecords = (pipeline: unknown): WarmupExerciseRecord[] => {
  const records: WarmupExerciseRecord[] = []
  for (const raw of Array.isArray(pipeline) ? pipeline : []) {
    const item = asRecord(raw)
    const target = warmupGroupTarget(item)
    if (item.type === 'sentence_decomposition') {
      const english = String(item.fullSentence ?? '').trim()
      const chinese = String(item.fullSentenceZh ?? '').trim()
      if (english || chinese) records.push({ english, chinese, target })
      continue
    }
    const direction = item.direction === 'en_to_zh' ? 'en_to_zh' : 'zh_to_en'
    const rows = item.type === 'vocab_sentence_building'
      ? (Array.isArray(item.patterns) ? item.patterns : []).flatMap((pattern) => {
          const group = asRecord(pattern)
          return Array.isArray(group.items) ? group.items : []
        })
      : (Array.isArray(item.items) ? item.items : [])
    for (const row of rows) {
      const entry = asRecord(row)
      const english = String(direction === 'en_to_zh' ? entry.en ?? '' : entry.answer ?? '').trim()
      const chinese = String(direction === 'en_to_zh' ? entry.answer ?? '' : entry.zh ?? '').trim()
      if (english || chinese) records.push({ english, chinese, target })
    }
  }
  return records
}

const warmupExercisesAreNearDuplicates = (left: WarmupExerciseRecord, right: WarmupExerciseRecord) => {
  const englishLeft = normalizeWarmupExerciseText(left.english)
  const englishRight = normalizeWarmupExerciseText(right.english)
  const chineseLeft = normalizeWarmupExerciseText(left.chinese)
  const chineseRight = normalizeWarmupExerciseText(right.chinese)
  if (englishLeft && englishLeft === englishRight) return true
  if (chineseLeft && chineseLeft === chineseRight) return true

  const leftTokens = exerciseTokens(left.english)
  const rightTokens = exerciseTokens(right.english)
  const overlap = jaccard(leftTokens, rightTokens)
  if (overlap >= 0.72) return true

  const sameTarget = warmupTargetsMatch(left.target, right.target)
  if (sameTarget && overlap >= 0.5) return true
  if (sameTarget && sharedPrefixLength(leftTokens, rightTokens) >= 3 && Math.min(leftTokens.length, rightTokens.length) >= 5) {
    return true
  }
  return false
}

const keepFreshRows = (
  rows: Array<Record<string, unknown>>,
  direction: string,
  target: string,
  seen: WarmupExerciseRecord[],
) => {
  const kept: Array<Record<string, unknown>> = []
  for (const row of rows) {
    const record: WarmupExerciseRecord = {
      english: String(direction === 'en_to_zh' ? row.en ?? '' : row.answer ?? '').trim(),
      chinese: String(direction === 'en_to_zh' ? row.answer ?? '' : row.zh ?? '').trim(),
      target,
    }
    if (seen.some((existing) => warmupExercisesAreNearDuplicates(record, existing))) continue
    kept.push(row)
    seen.push(record)
  }
  return kept
}

export function inspectWarmupGroupDuplicates(
  item: Record<string, unknown>,
  existing: unknown,
): string[] {
  const reasons: string[] = []
  const target = warmupGroupTarget(item)
  const existingItems = (Array.isArray(existing) ? existing : []).map((entry) => asRecord(entry))
  if (target && existingItems.some((entry) => warmupTargetsMatch(warmupGroupTarget(entry), target))) {
    reasons.push(`目标「${target}」已经有题组`)
  }
  const existingRecords = collectWarmupExerciseRecords(existing)
  const duplicateSentences = collectWarmupExerciseRecords([item])
    .filter((record) => existingRecords.some((existingRecord) => warmupExercisesAreNearDuplicates(record, existingRecord)))
    .map((record) => record.english || record.chinese)
    .filter(Boolean)
  if (duplicateSentences.length) {
    reasons.push(`有 ${duplicateSentences.length} 句和现有题目重复或过于相似`)
  }
  return reasons
}

export function filterGeneratedWarmupPipeline<T extends Record<string, unknown>>(
  generated: T[],
  existing: unknown,
  options?: { allowRepeatedTargets?: boolean },
): T[] {
  const existingRecords = collectWarmupExerciseRecords(existing)
  const existingTargets = (Array.isArray(existing) ? existing : [])
    .map((item) => warmupGroupTarget(asRecord(item)))
    .filter(Boolean)
  const seen = [...existingRecords]
  const pipeline: T[] = []

  for (const raw of generated) {
    const item = asRecord(raw)
    const target = warmupGroupTarget(item)
    const repeatedTarget = !options?.allowRepeatedTargets
      && Boolean(target)
      && existingTargets.some((existingTarget) => warmupTargetsMatch(target, existingTarget))
    if (repeatedTarget) continue

    if (item.type === 'sentence_decomposition') {
      const records = collectWarmupExerciseRecords([item])
      if (records.some((record) => seen.some((existingRecord) => warmupExercisesAreNearDuplicates(record, existingRecord)))) continue
      seen.push(...records)
      pipeline.push(raw)
      existingTargets.push(target)
      continue
    }

    const direction = item.direction === 'en_to_zh' ? 'en_to_zh' : 'zh_to_en'
    if (item.type === 'vocab_sentence_building') {
      const nextPatterns = (Array.isArray(item.patterns) ? item.patterns : []).map((pattern) => {
        const group = asRecord(pattern)
        const rows = (Array.isArray(group.items) ? group.items : []).map((row) => asRecord(row))
        return { ...group, items: keepFreshRows(rows, direction, target, seen) }
      }).filter((pattern) => Array.isArray(pattern.items) && pattern.items.length >= 2)
      if (!nextPatterns.length) continue
      pipeline.push({ ...raw, patterns: nextPatterns } as T)
      existingTargets.push(target)
      continue
    }

    const rows = (Array.isArray(item.items) ? item.items : []).map((row) => asRecord(row))
    const kept = keepFreshRows(rows, direction, target, seen)
    if (kept.length < 2) continue
    pipeline.push({ ...raw, items: kept } as T)
    existingTargets.push(target)
  }

  return pipeline
}

const normalizeCoverageText = (value: unknown) => String(value ?? '')
  .toLowerCase()
  .replace(/[’‘]/g, "'")
  .replace(/\s+/g, ' ')
  .trim()

const groupCoversMaterial = (
  item: Record<string, unknown>,
  material: { kind: 'vocab' | 'chunk' | 'pattern'; id?: string; text: string },
) => {
  const ref = asRecord(item.materialRef)
  const refKind = ref.kind === 'vocab' || ref.kind === 'chunk' || ref.kind === 'pattern' ? ref.kind : undefined
  const refId = String(ref.id ?? '').trim()
  if (refKind && refId) {
    if (material.id) return refKind === material.kind && refId === material.id
    return refKind === material.kind && normalizeCoverageText(ref.lemma) === normalizeCoverageText(material.text)
  }
  const materialId = String(item.materialId ?? '').trim()
  const materialKind = item.materialKind === 'vocab' || item.materialKind === 'chunk' || item.materialKind === 'pattern'
    ? item.materialKind
    : undefined
  if (materialKind && materialId) {
    if (material.id) return materialKind === material.kind && materialId === material.id
    return materialKind === material.kind && normalizeCoverageText(item.lemma ?? warmupGroupTarget(item)) === normalizeCoverageText(material.text)
  }
  const declaredTarget = warmupGroupTarget(item)
  return Boolean(declaredTarget) && normalizeCoverageText(declaredTarget) === normalizeCoverageText(material.text)
}

export function filterGeneratedWarmupToMissingCoverage<T extends Record<string, unknown>>(
  generated: T[],
  missing: {
    vocabs?: Array<{ id?: string; word?: string }>
    chunks?: Array<{ id?: string; text?: string }>
    patterns?: Array<{ id?: string; pattern?: string }>
  },
): T[] {
  const missingMaterials = [
    ...(missing.vocabs ?? []).map((item) => ({ kind: 'vocab' as const, id: item.id, text: String(item.word ?? '').trim() })),
    ...(missing.chunks ?? []).map((item) => ({ kind: 'chunk' as const, id: item.id, text: String(item.text ?? '').trim() })),
    ...(missing.patterns ?? []).map((item) => ({ kind: 'pattern' as const, id: item.id, text: String(item.pattern ?? '').trim() })),
  ].filter((item) => item.text || item.id)
  if (!missingMaterials.length) return generated
  return generated.filter((item) => missingMaterials.some((material) => groupCoversMaterial(item, material)))
}
