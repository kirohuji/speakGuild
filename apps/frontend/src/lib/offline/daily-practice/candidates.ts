/**
 * 今日任务「候选题」的唯一枚举器。
 *
 * 之前有两套互相独立的实现：
 *   - daily-practice.repository 的 buildCandidates（运行时，每次构建计划都遍历整包）
 *   - warmup-practice-item-id 的 buildWarmupPracticeItemIds（写 summary 时用）
 * 两者对 vocab_sentence_building 的 answer 补全、legacy metadata.pipeline 的处理不一致。
 *
 * 现在所有人都从这里取题目：itemId、题型、定位坐标由 enumeratePracticeCandidates
 * 一次生成；运行时只需要「坐标 → 内容」的 locatePrompt，不再重新遍历整包。
 * itemId 会持久化到 SQLite 并上传服务端，所以算法以运行时 buildCandidates 的语义为准，
 * 由对拍测试（__tests__/candidates.test.ts）锁死。
 */
import { sentenceBuildingPrompts } from '@/features/practice/lib/warmup-reference'
import { createWarmupPracticeItemId } from '../warmup-practice-item-id'

/** 题目在话题 pipeline 里的定位坐标：不含任何内容，可以安全持久化。 */
export interface PracticeLocator {
  /** 在 outputTraining.pipeline 中的下标 */
  pipelineIndex: number
  /** 在该 pipeline 项内的题目下标（vocab_sentence_building 为 pattern 内下标） */
  promptIndex: number
  /** 仅 vocab_sentence_building 有值 */
  patternIndex?: number
}

export interface PracticeCandidateRef extends PracticeLocator {
  itemId: string
  packId: string
  type: string
  topicId: string
}

/** 枚举时携带内容引用，仅在枚举/物化期间存活，不入索引。 */
export interface PracticeCandidateSource {
  ref: PracticeCandidateRef
  item: any
  prompt: any
  pattern?: any
}

export interface PracticeTopicInput {
  id: string
  /** 话题 metadata 或 pipeline 行的 metadata，二者都含 outputTraining */
  metadata?: any
}

/** 题型是否会产出候选题 */
const PRACTICE_TYPES = new Set([
  'chunk_substitution',
  'vocab_drill',
  'vocab_sentence_building',
  'pattern_drill',
  'sentence_decomposition',
])

export function resolveTopicPipeline(metadata: any): any[] {
  const outputTraining = metadata?.outputTraining
  if (outputTraining?.enabled === false) return []
  const pipeline = outputTraining?.pipeline
  return Array.isArray(pipeline) ? pipeline : []
}

function asArray(value: unknown): any[] {
  return Array.isArray(value) ? value : []
}

interface PromptEntry {
  prompt: any
  promptIndex: number
  pattern?: any
  patternIndex?: number
}

function promptEntries(item: any): PromptEntry[] {
  switch (item?.type) {
    case 'chunk_substitution':
    case 'pattern_drill':
      return asArray(item.items).map((prompt, promptIndex) => ({ prompt, promptIndex }))
    case 'vocab_drill':
      return asArray(item.vocabs).map((prompt, promptIndex) => ({ prompt, promptIndex }))
    case 'vocab_sentence_building': {
      const entries: PromptEntry[] = []
      asArray(item.patterns).forEach((pattern, patternIndex) => {
        sentenceBuildingPrompts<any>(pattern ?? {}).forEach((prompt, promptIndex) => {
          entries.push({ prompt: { ...prompt, pattern }, promptIndex, pattern, patternIndex })
        })
      })
      return entries
    }
    case 'sentence_decomposition':
      return [{ prompt: { levels: item.levels, fullSentence: item.fullSentence }, promptIndex: 0 }]
    default:
      return []
  }
}

/** 枚举一个话题的全部候选题（顺序即练习顺序）。 */
export function enumeratePracticeCandidates(
  packId: string,
  topic: PracticeTopicInput,
): PracticeCandidateSource[] {
  const sources: PracticeCandidateSource[] = []
  resolveTopicPipeline(topic.metadata).forEach((item, pipelineIndex) => {
    const type = item?.type
    if (!type || !PRACTICE_TYPES.has(type)) return
    for (const entry of promptEntries(item)) {
      sources.push({
        item,
        prompt: entry.prompt,
        pattern: entry.pattern,
        ref: {
          itemId: createWarmupPracticeItemId({
            packId,
            topicId: topic.id,
            type,
            item,
            prompt: entry.prompt,
            pattern: entry.pattern,
          }),
          type,
          packId,
          topicId: topic.id,
          pipelineIndex,
          promptIndex: entry.promptIndex,
          ...(entry.patternIndex != null ? { patternIndex: entry.patternIndex } : {}),
        },
      })
    }
  })
  return sources
}

/** summary.practiceItemIds 等只需要 id 的调用方使用。 */
export function buildWarmupPracticeItemIds(packId: string, topics: PracticeTopicInput[]): string[] {
  return topics.flatMap((topic) => enumeratePracticeCandidates(packId, topic).map((source) => source.ref.itemId))
}

/**
 * 按坐标取回题目内容。ref.itemId 会重新计算并比对：
 * 坐标指向的内容被改写（例如 insight-content 就地改 pipeline）时返回 null，
 * 由调用方当作索引过期处理，绝不会把错位的题目当成正确题目展示。
 */
export function locatePracticePrompt(
  packId: string,
  metadata: any,
  ref: PracticeCandidateRef,
): PracticeCandidateSource | null {
  const item = resolveTopicPipeline(metadata)[ref.pipelineIndex]
  if (!item || item.type !== ref.type) return null
  let prompt: any
  let pattern: any
  if (ref.type === 'chunk_substitution' || ref.type === 'pattern_drill') {
    prompt = asArray(item.items)[ref.promptIndex]
  } else if (ref.type === 'vocab_drill') {
    prompt = asArray(item.vocabs)[ref.promptIndex]
  } else if (ref.type === 'vocab_sentence_building') {
    if (ref.patternIndex == null) return null
    pattern = asArray(item.patterns)[ref.patternIndex]
    const base = pattern ? sentenceBuildingPrompts<any>(pattern)[ref.promptIndex] : undefined
    prompt = base === undefined ? undefined : { ...base, pattern }
  } else if (ref.type === 'sentence_decomposition') {
    prompt = { levels: item.levels, fullSentence: item.fullSentence }
  }
  if (prompt === undefined) return null
  const itemId = createWarmupPracticeItemId({ packId, topicId: ref.topicId, type: ref.type, item, prompt, pattern })
  if (itemId !== ref.itemId) return null
  return { ref, item, prompt, pattern }
}

export function typeLabel(type: string, item: any) {
  if (type === 'chunk_substitution') return (item.kind ?? 'chunk') === 'word' ? '词汇替换' : '句块替换'
  if (type === 'vocab_drill') return '词汇输出'
  if (type === 'vocab_sentence_building') return '一词多句'
  if (type === 'pattern_drill') return '句型操练'
  if (type === 'sentence_decomposition') return '句子拆解'
  return '知识点练习'
}

export interface PracticeCandidateDisplay {
  label: string
  displayLabel: string
  headerContent: string
}

export function describePracticeCandidate(source: PracticeCandidateSource): PracticeCandidateDisplay {
  const { item, prompt, pattern, ref } = source
  const base = {
    label: item.title || item.chunk || item.pattern || prompt?.zh || '知识点练习',
    displayLabel: typeLabel(ref.type, item),
    headerContent: item.chunk || item.pattern || item.vocabWord || prompt?.targetWords?.join(', ') || prompt?.promptZh || item.levels?.[0]?.en || item.fullSentence || item.title || '',
  }
  if (ref.type === 'vocab_sentence_building' && pattern) {
    return {
      ...base,
      label: `${item.vocabWord || '词汇'} + ${pattern.chunk || item.vocabWord || ''}`,
      headerContent: item.vocabWord || pattern.chunk || prompt?.zh || '',
    }
  }
  return base
}

/** 构建索引行用：把话题枚举结果压缩成不含内容的定位元组。 */
export type PracticeIndexEntry = [itemId: string, type: string, pipelineIndex: number, promptIndex: number, patternIndex: number]

export function refToEntry(ref: PracticeCandidateRef): PracticeIndexEntry {
  return [ref.itemId, ref.type, ref.pipelineIndex, ref.promptIndex, ref.patternIndex ?? -1]
}

export function entryToRef(packId: string, topicId: string, entry: PracticeIndexEntry): PracticeCandidateRef {
  const [itemId, type, pipelineIndex, promptIndex, patternIndex] = entry
  return {
    itemId,
    type,
    packId,
    topicId,
    pipelineIndex,
    promptIndex,
    ...(patternIndex >= 0 ? { patternIndex } : {}),
  }
}

/** 持久化索引的版本：枚举语义/行格式变化时递增，旧行会被懒回填覆盖。 */
export const PRACTICE_INDEX_VERSION = 1

export interface PracticeIndexTopicInput extends PracticeTopicInput {
  sortOrder: number
  title?: string
  difficulty?: string
  suggestedDurationSec?: number
  vocabCount?: number
  chunkCount?: number
  patternCount?: number
}

export function practiceIndexTopicRowId(topicId: string) {
  return `topic:${topicId}:practice_index`
}

export function practiceIndexMetaRowId(unitId: string) {
  return `unit:${unitId}:practice_index_meta`
}

/** 纯函数：为一个包生成 practice_index 话题行 + practice_index_meta 行。 */
export function buildPracticeIndexRows(
  unitId: string,
  topics: PracticeIndexTopicInput[],
  // 戳 = 时间 + 随机后缀：内存缓存按它判断是否过期，同一毫秒内重建也不会撞戳。
  builtAt = `${new Date().toISOString()}#${Math.random().toString(36).slice(2, 8)}`,
): { rows: Array<Record<string, any> & { id: string }>; itemIds: string[] } {
  const rows: Array<Record<string, any> & { id: string }> = []
  const itemIds: string[] = []
  let itemCount = 0
  for (const topic of topics) {
    const entries = enumeratePracticeCandidates(unitId, topic).map((source) => refToEntry(source.ref))
    for (const entry of entries) itemIds.push(entry[0])
    itemCount += entries.length
    rows.push({
      id: practiceIndexTopicRowId(topic.id),
      unitId,
      topicId: topic.id,
      rowKind: 'practice_index',
      sortOrder: topic.sortOrder,
      indexVersion: PRACTICE_INDEX_VERSION,
      title: topic.title ?? '',
      difficulty: topic.difficulty ?? '',
      suggestedDurationSec: topic.suggestedDurationSec ?? 0,
      vocabCount: topic.vocabCount ?? 0,
      chunkCount: topic.chunkCount ?? 0,
      patternCount: topic.patternCount ?? 0,
      entries,
    })
  }
  rows.push({
    id: practiceIndexMetaRowId(unitId),
    unitId,
    rowKind: 'practice_index_meta',
    sortOrder: 0,
    indexVersion: PRACTICE_INDEX_VERSION,
    builtAt,
    topicCount: topics.length,
    itemCount,
  })
  return { rows, itemIds }
}
