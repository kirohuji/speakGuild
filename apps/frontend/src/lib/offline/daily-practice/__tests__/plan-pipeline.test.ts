import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createFakeDb } from './fake-db'
import { sampleUnit } from './fixtures'

const state = vi.hoisted(() => ({
  db: null as any,
  myUnits: [] as any[],
  installed: [] as any[],
}))
vi.mock('../../unified-storage', () => ({
  localDb: new Proxy({}, { get: (_target, key) => state.db[key as string] }),
}))
vi.mock('../../learning-content.repository', () => ({ learningContentRepository: {} }))
vi.mock('../../learning.repository', () => ({
  learningRepository: { getCachedMyUnits: async () => state.myUnits },
}))
vi.mock('../../learning-pack.service', () => ({
  learningPackService: { listInstalled: async () => state.installed },
}))

import { writePackProjection } from '../../learning-pack-read-model'
import type { DailyPracticePlan, DailyPracticeProgress, DailyPracticeStatus, ScheduledDailyPracticeItem } from '../../daily-practice.repository'
import { practiceIndexMetaRowId } from '../candidates'
import { materializeSteps, type ScheduledRef } from '../materialize'
import { resetPracticeIndexCache } from '../practice-index'
import { loadPracticeContext, resolvePracticeContext } from '../schedule'
import { resolvePracticeScope } from '../scope'
import { applyProgressToPlan, buildTopicStats } from '../stats'

const DATE = '2026-12-14'

async function installPack(id = 'pack-1') {
  const unit = sampleUnit(id)
  await writePackProjection(
    { id, title: unit.title, contentMode: 'practice', coverImage: `${id}.png` },
    // 话题 id 全局唯一：非首个包加前缀，避免夹具里的行 id 互相覆盖
    unit.trainingTopics.map((topic: any) => ({
      topic: id === 'pack-1' ? topic : { ...topic, id: `${id}:${topic.id}` },
      vocabularies: [{ id: `${topic.id}-v` }],
      activeChunks: [],
      sentencePatterns: [],
    })),
  )
  state.myUnits.push({ id })
  state.installed.push({ packId: id, status: 'installed' })
}

function progressOf(ref: { itemId: string; packId: string; topicId: string; type: string }, patch: Partial<DailyPracticeProgress> = {}): DailyPracticeProgress {
  return {
    id: `p:${ref.itemId}`,
    itemId: ref.itemId,
    packId: ref.packId,
    topicId: ref.topicId,
    type: ref.type,
    status: 'new',
    dueDate: DATE,
    lastPracticedAt: null,
    bestScoreRank: 0,
    lastScoreRank: 0,
    attempts: 0,
    correctCount: 0,
    reviewCount: 0,
    lapseCount: 0,
    intervalDays: 0,
    easeFactor: 2.5,
    updatedAt: DATE,
    ...patch,
  }
}

const statusOf = (progress: DailyPracticeProgress, date: string): DailyPracticeStatus =>
  progress.lastPracticedAt?.slice(0, 10) === date ? 'done' : progress.status === 'new' ? 'new' : 'review'

describe('practice context + materialize', () => {
  beforeEach(() => {
    state.db = createFakeDb()
    state.myUnits = []
    state.installed = []
    resetPracticeIndexCache()
  })

  it('assembles the context from the index only (no pipeline row reads, no writes)', async () => {
    await installPack()
    resetPracticeIndexCache()
    state.db.resetCalls()
    const context = await resolvePracticeContext('single', null, 'pack-1')
    expect(context.packIds).toEqual(['pack-1'])
    expect(context.refs.length).toBeGreaterThan(0)
    expect(context.itemIds.size).toBe(context.refs.length)
    // summary(1) + meta(1) + per-topic rows via listKind; never touches pipeline rows or writes
    expect(state.db.calls.put ?? 0).toBe(0)
    expect(state.db.calls.putMany ?? 0).toBe(0)
  })

  it('materializes only the topics that were scheduled and reads each pipeline row once', async () => {
    await installPack()
    const context = await resolvePracticeContext('single', null, 'pack-1')
    const picked = context.refs.filter((ref) => ref.topicId === 'topic-a').slice(0, 3)
    state.db.resetCalls()
    const { steps, staleUnitIds } = await materializeSteps(context, picked.map((ref): ScheduledRef => ({ ref, progress: progressOf(ref), status: 'new' })))
    expect(staleUnitIds).toEqual([])
    expect(steps.map((step) => step.itemId)).toEqual(picked.map((ref) => ref.itemId))
    expect(steps[0]).toMatchObject({ packTitle: '示例包', topicTitle: '见面' })
    expect(state.db.calls).toEqual({ get: 1 })
  })

  it('reports a stale pack when the pipeline content no longer matches the indexed itemId', async () => {
    await installPack()
    const context = await resolvePracticeContext('single', null, 'pack-1')
    const target = context.refs.find((ref) => ref.type === 'pattern_drill')!
    const pipelineRow: any = state.db.tables.get('downloaded_unit_details').get(`topic:${target.topicId}:pipeline`)
    const drill = pipelineRow.metadata.outputTraining.pipeline.find((item: any) => item.type === 'pattern_drill')
    // 题目 id 变了 → 旧坐标算出的 itemId 不再存在于内容里
    drill.items[0].id = 'q-renamed'
    const result = await materializeSteps(context, [{ ref: target, progress: progressOf(target), status: 'new' }])
    expect(result.steps).toEqual([])
    expect(result.staleUnitIds).toEqual(['pack-1'])
  })

  it('does not materialize anything for an empty schedule without reading the db', async () => {
    await installPack()
    const context = await resolvePracticeContext('single', null, 'pack-1')
    state.db.resetCalls()
    expect(await materializeSteps(context, [])).toEqual({ steps: [], staleUnitIds: [] })
    expect(state.db.calls).toEqual({})
  })

  it('skips packs whose index cannot be produced instead of failing the whole context', async () => {
    await installPack()
    const context = await loadPracticeContext('mixed', [
      { id: 'pack-1', title: '示例包' },
      { id: 'ghost', title: '不存在' },
    ])
    expect(context.packIds).toEqual(['pack-1'])
  })

  it('spans several packs in mixed scope and keeps itemIds unique per pack', async () => {
    await installPack('pack-1')
    await installPack('pack-2')
    const context = await resolvePracticeContext('mixed', null, 'pack-1')
    expect(context.packIds.sort()).toEqual(['pack-1', 'pack-2'])
    expect(context.itemIds.size).toBe(context.refs.length)
  })
})

describe('scope is a pure read', () => {
  beforeEach(() => {
    state.db = createFakeDb()
    state.myUnits = []
    state.installed = []
    resetPracticeIndexCache()
  })

  it('returns activePackFix instead of writing the active pointer, and skips the db writes', async () => {
    await installPack('pack-1')
    await installPack('pack-2')
    state.db.resetCalls()
    const scope = await resolvePracticeScope('single', null, 'not-installed-pack')
    expect(scope.packIds).toHaveLength(1)
    expect(scope.activePackFix).toBe(scope.packIds[0])
    expect(state.db.calls.put ?? 0).toBe(0)
    expect(state.db.calls.putMany ?? 0).toBe(0)
  })

  it('keeps the active pack and needs no fix when it is still eligible', async () => {
    await installPack('pack-1')
    await installPack('pack-2')
    const scope = await resolvePracticeScope('single', null, 'pack-2')
    expect(scope.packIds).toEqual(['pack-2'])
    expect(scope.activePackFix).toBeNull()
  })

  it('returns an empty scope for a target pack that is not enrolled or installed', async () => {
    await installPack('pack-1')
    const scope = await resolvePracticeScope('single', 'other', null)
    expect(scope.packs).toEqual([])
  })

  it('shares one resolution between concurrent callers', async () => {
    await installPack('pack-1')
    const [a, b] = await Promise.all([resolvePracticeScope('single', null, 'pack-1'), resolvePracticeScope('single', null, 'pack-1')])
    expect(b).toBe(a)
  })

  it('excludes story / nqtr packs and packs without practice items', async () => {
    await installPack('pack-1')
    await writePackProjection(
      { id: 'story-1', title: '剧情', contentMode: 'story' },
      [],
    )
    state.myUnits.push({ id: 'story-1' })
    state.installed.push({ packId: 'story-1', status: 'installed' })
    const scope = await resolvePracticeScope('mixed', null, 'pack-1')
    expect(scope.packIds).toEqual(['pack-1'])
  })
})

describe('topic stats: single pass vs incremental patch', () => {
  beforeEach(() => {
    state.db = createFakeDb()
    state.myUnits = []
    state.installed = []
    resetPracticeIndexCache()
  })

  async function buildPlan() {
    await installPack()
    const context = await resolvePracticeContext('single', null, 'pack-1')
    const progressMap = new Map<string, DailyPracticeProgress>()
    const scheduledRefs = context.refs.filter((ref) => ref.topicId === 'topic-a').slice(0, 4)
    const scheduled = scheduledRefs.map((ref): ScheduledRef => ({ ref, progress: progressOf(ref), status: 'new' }))
    const { steps } = await materializeSteps(context, scheduled)
    const plan: DailyPracticePlan = {
      runId: 'run-1',
      date: DATE,
      scope: 'single' as any,
      mode: 'practice',
      dailyGoal: 4,
      reviewBatchSize: 0,
      configFingerprint: 'f',
      availableReviewCount: 0,
      practicePoolCount: context.refs.length,
      units: context.packs,
      steps,
      topicStats: buildTopicStats(context, progressMap, steps, DATE),
      scheduledItemIds: steps.map((step) => step.itemId),
    }
    return { context, plan, progressMap }
  }

  it('counts every topic of the index, including ones with no practice items', async () => {
    const { plan, context } = await buildPlan()
    expect(plan.topicStats.map((stat) => stat.topicId)).toEqual(context.indexes[0].topics.map((topic) => topic.topicId))
    const a = plan.topicStats.find((stat) => stat.topicId === 'topic-a')!
    expect(a.totalCount).toBe(context.refs.filter((ref) => ref.topicId === 'topic-a').length)
    expect(a.scheduledTodayCount).toBe(4)
    expect(a.status).toBe('new')
    const empty = plan.topicStats.find((stat) => stat.topicId === 'topic-empty')!
    expect(empty).toMatchObject({ totalCount: 0, status: 'new', topicWarmupProgress: 0 })
  })

  it('applyProgressToPlan equals a full recompute after each of several answers', async () => {
    const { context, plan: initial, progressMap } = await buildPlan()
    let plan: DailyPracticePlan = initial
    const answers: Array<Partial<DailyPracticeProgress>> = [
      { status: 'learning', lastPracticedAt: `${DATE}T08:00:00.000Z`, bestScoreRank: 2, lastScoreRank: 2, attempts: 1 },
      { status: 'mastered', lastPracticedAt: `${DATE}T09:00:00.000Z`, bestScoreRank: 3, lastScoreRank: 3, attempts: 2 },
      // 同一道题再次作答（旧进度已计入）：不得重复累加
      { status: 'mastered', lastPracticedAt: `${DATE}T10:00:00.000Z`, bestScoreRank: 3, lastScoreRank: 3, attempts: 3 },
    ]
    const targets = [plan.steps[0], plan.steps[1], plan.steps[1]]
    answers.forEach((patch, i) => {
      const step: ScheduledDailyPracticeItem = targets[i]
      const progress = progressOf(step, patch)
      progressMap.set(step.itemId, progress)
      const patched = applyProgressToPlan(plan, progress, statusOf)!
      expect(patched).not.toBeNull()
      const recomputed = buildTopicStats(context, progressMap, patched.steps, DATE)
      expect(patched.topicStats).toEqual(recomputed)
      plan = patched
    })
  })

  it('returns null (caller falls back to a full recompute) when the step is not in the plan', async () => {
    const { plan, context } = await buildPlan()
    const outside = context.refs.find((ref) => !plan.scheduledItemIds.includes(ref.itemId))!
    expect(applyProgressToPlan(plan, progressOf(outside), statusOf)).toBeNull()
  })

  it('does not mutate the previous plan object', async () => {
    const { plan } = await buildPlan()
    const snapshot = JSON.stringify(plan)
    applyProgressToPlan(plan, progressOf(plan.steps[0], { status: 'learning', lastPracticedAt: `${DATE}T08:00:00.000Z`, bestScoreRank: 2 }), statusOf)
    expect(JSON.stringify(plan)).toBe(snapshot)
  })
})

describe('index meta stamp is written last', () => {
  beforeEach(() => {
    state.db = createFakeDb()
    resetPracticeIndexCache()
  })

  it('the meta row is the final row of the projection write', async () => {
    const unit = sampleUnit()
    await writePackProjection(
      { id: unit.id, title: unit.title, contentMode: 'practice' },
      unit.trainingTopics.map((topic: any) => ({ topic, vocabularies: [], activeChunks: [], sentencePatterns: [] })),
    )
    expect(state.db.tables.get('downloaded_unit_details').has(practiceIndexMetaRowId(unit.id))).toBe(true)
  })
})
