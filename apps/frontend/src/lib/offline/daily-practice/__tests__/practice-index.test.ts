import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createFakeDb } from './fake-db'
import { sampleUnit } from './fixtures'

const state = vi.hoisted(() => ({ db: null as any }))
vi.mock('../../unified-storage', () => ({
  localDb: new Proxy({}, { get: (_target, key) => state.db[key as string] }),
}))
vi.mock('../../learning-content.repository', () => ({ learningContentRepository: {} }))

import { buildPackReadModel, writePackProjection } from '../../learning-pack-read-model'
import { enumeratePracticeCandidates, practiceIndexMetaRowId } from '../candidates'
import { getPracticeIndex, invalidatePracticeIndex, resetPracticeIndexCache } from '../practice-index'

function unitInputs(unit = sampleUnit()) {
  return {
    unitDetail: { id: unit.id, title: unit.title, contentMode: 'practice' },
    topicDetails: unit.trainingTopics.map((topic: any) => ({ topic, vocabularies: [{ id: `${topic.id}-v` }], activeChunks: [], sentencePatterns: [] })),
  }
}

const idsOf = (index: Awaited<ReturnType<typeof getPracticeIndex>>) => index!.topics.flatMap((topic) => topic.refs.map((ref) => ref.itemId))

describe('persisted practice index', () => {
  beforeEach(() => {
    state.db = createFakeDb()
    resetPracticeIndexCache()
  })

  it('writePackProjection persists index rows consistent with summary.practiceItemIds', async () => {
    const { unitDetail, topicDetails } = unitInputs()
    const projection = await writePackProjection(unitDetail, topicDetails)
    const rows = [...state.db.tables.get('downloaded_unit_details').values()]
    expect(rows.filter((row: any) => row.rowKind === 'practice_index')).toHaveLength(topicDetails.length)
    expect(rows.some((row: any) => row.rowKind === 'practice_index_meta')).toBe(true)

    const index = await getPracticeIndex('pack-1')
    expect(idsOf(index)).toEqual(projection.practiceItemIds)
    expect(index!.itemCount).toBe(projection.practiceItemIds.length)
    // 话题展示字段随索引一起持久化，真实计数不再是 0
    expect(index!.topics[0]).toMatchObject({ topicId: 'topic-a', title: '见面', vocabCount: 1, difficulty: 'A1' })
  })

  it('serves repeat reads from memory with a single primary-key read', async () => {
    const { unitDetail, topicDetails } = unitInputs()
    await writePackProjection(unitDetail, topicDetails)
    const first = await getPracticeIndex('pack-1')
    state.db.resetCalls()
    const second = await getPracticeIndex('pack-1')
    expect(second).toBe(first)
    expect(state.db.calls).toEqual({ get: 1 })
  })

  it('lazily backfills a legacy pack and runs the backfill once for concurrent callers', async () => {
    const { unitDetail, topicDetails } = unitInputs()
    const projection = buildPackReadModel(unitDetail, topicDetails)
    // 模拟旧版本写入：没有索引行
    await state.db.putMany('downloaded_unit_details', projection.rows.filter((row: any) => !String(row.rowKind).startsWith('practice_index')))
    state.db.resetCalls()

    const [a, b, c] = await Promise.all([getPracticeIndex('pack-1'), getPracticeIndex('pack-1'), getPracticeIndex('pack-1')])
    expect(idsOf(a)).toEqual(projection.practiceItemIds)
    expect(b).toBe(a)
    expect(c).toBe(a)
    expect(state.db.calls.putMany).toBe(1)
  })

  it('returns null for a pack without any projection and never writes', async () => {
    state.db.resetCalls()
    expect(await getPracticeIndex('missing')).toBeNull()
    expect(state.db.calls.putMany ?? 0).toBe(0)
    expect(state.db.calls.put ?? 0).toBe(0)
  })

  it('invalidate drops the cache and rebuilds from the rewritten pipeline row', async () => {
    const { unitDetail, topicDetails } = unitInputs()
    await writePackProjection(unitDetail, topicDetails)
    const before = await getPracticeIndex('pack-1')

    // 就地改写：给 pattern_drill 增加一道题
    const pipelineRow: any = state.db.tables.get('downloaded_unit_details').get('topic:topic-a:pipeline')
    const pipeline = pipelineRow.metadata.outputTraining.pipeline
    const drill = pipeline.find((item: any) => item.type === 'pattern_drill')
    drill.items = [...drill.items, { id: 'q-new', zh: '新题' }]
    await invalidatePracticeIndex('pack-1')
    expect(state.db.tables.get('downloaded_unit_details').has(practiceIndexMetaRowId('pack-1'))).toBe(false)

    const after = await getPracticeIndex('pack-1')
    expect(after).not.toBe(before)
    expect(idsOf(after)).toHaveLength(idsOf(before).length + 1)
    expect(idsOf(after)).toEqual(
      [...unitInputs().topicDetails.map((detail: any) => detail.topic)].flatMap((topic: any) => {
        const metadata = topic.id === 'topic-a' ? pipelineRow.metadata : topic.metadata
        return enumeratePracticeCandidates('pack-1', { id: topic.id, metadata }).map((source) => source.ref.itemId)
      }),
    )
  })

  it('detects a replaced pack through the meta stamp and does not reuse the stale cache', async () => {
    const { unitDetail, topicDetails } = unitInputs()
    await writePackProjection(unitDetail, topicDetails)
    const before = await getPracticeIndex('pack-1')

    const next = unitInputs()
    next.topicDetails[0].topic.metadata.outputTraining.pipeline.pop()
    next.topicDetails[0].topic.metadata.outputTraining.pipeline.pop()
    await writePackProjection(next.unitDetail, next.topicDetails)
    const after = await getPracticeIndex('pack-1')
    expect(after!.stamp).not.toBe(before!.stamp)
    expect(after!.itemCount).toBeLessThanOrEqual(before!.itemCount)
  })

  it('a half-written index (meta present, topic rows missing) is rebuilt instead of trusted', async () => {
    const { unitDetail, topicDetails } = unitInputs()
    const projection = await writePackProjection(unitDetail, topicDetails)
    state.db.tables.get('downloaded_unit_details').delete('topic:topic-a:practice_index')
    resetPracticeIndexCache()
    const index = await getPracticeIndex('pack-1')
    expect(idsOf(index)).toEqual(projection.practiceItemIds)
  })
})
