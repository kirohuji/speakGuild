/**
 * 包级「练习索引」读取层。
 *
 * 索引只随包内容变化（安装/更新/回滚/就地改写 pipeline），与答题、同步、日期、偏好无关，
 * 所以可以持久化在 downloaded_unit_details：
 *   - practice_index      每个话题一行：题目定位元组 + 话题展示字段
 *   - practice_index_meta 每个包一行：indexVersion / builtAt（缓存戳）/ 计数
 * 新安装的包在 writePackProjection 时一并写入；旧包在第一次读取时单飞懒回填。
 * 读取走「元数据行 → 戳一致则复用内存缓存」，命中时只有 1 次主键读取，没有 JSON 解析。
 */
import { localDb } from '../unified-storage'
import { listKind } from '../learning-pack-read-model'
import {
  buildPracticeIndexRows,
  entryToRef,
  practiceIndexMetaRowId,
  PRACTICE_INDEX_VERSION,
  type PracticeCandidateRef,
} from './candidates'
import { bumpPracticeIndexGeneration, practiceIndexGeneration } from './practice-index-state'

export interface PracticeIndexTopic {
  topicId: string
  title: string
  difficulty: string
  suggestedDurationSec: number
  vocabCount: number
  chunkCount: number
  patternCount: number
  refs: PracticeCandidateRef[]
}

export interface PackPracticeIndex {
  unitId: string
  /** meta.builtAt：缓存戳 */
  stamp: string
  itemCount: number
  topics: PracticeIndexTopic[]
  /** 全包候选题，按练习顺序展平 */
  refs: PracticeCandidateRef[]
  refsById: Map<string, PracticeCandidateRef>
}

const MAX_CACHED_PACKS = 6
const cache = new Map<string, PackPracticeIndex>()
const loading = new Map<string, Promise<PackPracticeIndex | null>>()
const backfilling = new Map<string, Promise<boolean>>()

function touch(unitId: string, index: PackPracticeIndex) {
  cache.delete(unitId)
  cache.set(unitId, index)
  while (cache.size > MAX_CACHED_PACKS) cache.delete(cache.keys().next().value as string)
}

async function readMeta(unitId: string) {
  const meta = await localDb.get<any>('downloaded_unit_details', practiceIndexMetaRowId(unitId))
  if (meta?.rowKind !== 'practice_index_meta' || meta.indexVersion !== PRACTICE_INDEX_VERSION || !meta.builtAt) return null
  return meta as { builtAt: string; topicCount: number; itemCount: number }
}

/** 旧包没有索引行：从 card + pipeline 行重建。并发调用共用同一个 Promise。 */
export function ensurePracticeIndex(unitId: string): Promise<boolean> {
  const running = backfilling.get(unitId)
  if (running) return running
  const task = rebuildPracticeIndex(unitId).finally(() => backfilling.delete(unitId))
  backfilling.set(unitId, task)
  return task
}

async function rebuildPracticeIndex(unitId: string): Promise<boolean> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const generation = practiceIndexGeneration(unitId)
    const [cards, pipelines] = await Promise.all([listKind(unitId, 'card'), listKind(unitId, 'pipeline')])
    if (cards.length === 0) return false
    const metadataByTopic = new Map<string, any>(pipelines.map((row) => [row.topicId, row.metadata ?? {}]))
    const built = buildPracticeIndexRows(unitId, cards.map((card, index) => ({
      id: card.topicId,
      metadata: metadataByTopic.get(card.topicId) ?? {},
      sortOrder: card.sortOrder ?? index,
      title: card.title ?? '',
      difficulty: card.difficulty ?? '',
      suggestedDurationSec: card.suggestedDurationSec ?? 0,
      vocabCount: card.vocabCount ?? 0,
      chunkCount: card.chunkCount ?? 0,
      patternCount: card.patternCount ?? 0,
    })))
    // 读取期间包被整体改写或就地改写：这份结果是旧内容，丢弃重来。
    if (practiceIndexGeneration(unitId) !== generation) continue
    const keep = new Set(built.rows.map((row) => row.id))
    const stale = (await listKind(unitId, 'practice_index')).filter((row) => !keep.has(row.id))
    for (const row of stale) await localDb.delete('downloaded_unit_details', row.id)
    if (practiceIndexGeneration(unitId) !== generation) continue
    // 元数据行排在最后：中途失败时没有 meta，下次读取会重新回填。
    await localDb.putMany('downloaded_unit_details', built.rows)
    if (practiceIndexGeneration(unitId) !== generation) continue
    cache.delete(unitId)
    return true
  }
  return false
}

async function loadIndex(unitId: string, meta: { builtAt: string; topicCount: number; itemCount: number }) {
  const rows = await listKind(unitId, 'practice_index')
  if (rows.length !== meta.topicCount) return null
  const refsById = new Map<string, PracticeCandidateRef>()
  const allRefs: PracticeCandidateRef[] = []
  const topics: PracticeIndexTopic[] = rows.map((row) => {
    const refs = (Array.isArray(row.entries) ? row.entries : []).map((entry: any) => entryToRef(unitId, row.topicId, entry))
    for (const ref of refs) {
      refsById.set(ref.itemId, ref)
      allRefs.push(ref)
    }
    return {
      topicId: row.topicId,
      title: row.title ?? '',
      difficulty: row.difficulty ?? '',
      suggestedDurationSec: row.suggestedDurationSec ?? 0,
      vocabCount: row.vocabCount ?? 0,
      chunkCount: row.chunkCount ?? 0,
      patternCount: row.patternCount ?? 0,
      refs,
    }
  })
  return { unitId, stamp: meta.builtAt, itemCount: meta.itemCount, topics, refs: allRefs, refsById } satisfies PackPracticeIndex
}

/**
 * 取一个包的练习索引。包不存在/没有投影时返回 null（调用方当作该包不可练习）。
 * 此函数对 SQLite 只读：回填只写索引行，不改动任何其它行。
 */
export async function getPracticeIndex(unitId: string): Promise<PackPracticeIndex | null> {
  let meta = await readMeta(unitId)
  if (!meta) {
    if (!(await ensurePracticeIndex(unitId))) {
      cache.delete(unitId)
      return null
    }
    meta = await readMeta(unitId)
    if (!meta) return null
  }
  const cached = cache.get(unitId)
  if (cached && cached.stamp === meta.builtAt) {
    touch(unitId, cached)
    return cached
  }
  const key = `${unitId}@${meta.builtAt}`
  const inflight = loading.get(key)
  if (inflight) return inflight
  const task = (async () => {
    let index = await loadIndex(unitId, meta!)
    if (!index) {
      // 行数与 meta 不符（半写入）：强制重建一次。
      await localDb.delete('downloaded_unit_details', practiceIndexMetaRowId(unitId))
      if (!(await ensurePracticeIndex(unitId))) return null
      const fresh = await readMeta(unitId)
      index = fresh ? await loadIndex(unitId, fresh) : null
    }
    if (index) touch(unitId, index)
    return index
  })().finally(() => loading.delete(key))
  loading.set(key, task)
  return task
}

/** 包内容被改写后调用：作废内存缓存并删掉 meta 行，下次读取时懒回填。 */
export async function invalidatePracticeIndex(unitIds: string | string[]) {
  const ids = [...new Set(Array.isArray(unitIds) ? unitIds : [unitIds])].filter(Boolean)
  for (const unitId of ids) {
    bumpPracticeIndexGeneration(unitId)
    cache.delete(unitId)
    await localDb.delete('downloaded_unit_details', practiceIndexMetaRowId(unitId)).catch(() => {})
  }
}

/** 仅测试使用：清空内存状态。 */
export function resetPracticeIndexCache() {
  cache.clear()
  loading.clear()
  backfilling.clear()
}
