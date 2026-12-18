import { beforeEach, describe, expect, it, vi } from 'vitest'

const repo = vi.hoisted(() => ({
  getActivePracticePackId: vi.fn(),
  getActiveRunId: vi.fn(),
  getRunFacts: vi.fn(),
  buildTodayPlan: vi.fn(),
  refreshPlanProgress: vi.fn(),
}))

vi.mock('@/lib/offline/daily-practice.repository', () => ({ dailyPracticeRepository: repo }))
vi.mock('@/lib/native/learning-reminder', () => ({ refreshLearningBadgeFromTodayRun: vi.fn() }))
vi.mock('@/lib/offline/sync-outbox', () => ({ syncOutbox: { listPending: vi.fn(async () => []) } }))
vi.mock('@/stores/offline-sync.store', async () => {
  const { create } = await import('zustand')
  return {
    useOfflineSyncStore: create(() => ({ lastSyncedAt: null as string | null, lastPulledDailyPracticeRunIds: [] as string[] })),
  }
})

import { localDateKey } from '@/lib/date/calendar-date'
import { useOfflineSyncStore } from '@/stores/offline-sync.store'
import { useDailyPracticeStore } from '../daily-practice.store'
import { useTodayPracticeStore } from '../today-practice.store'

function plan(mode: 'practice' | 'review', scheduledItemIds: string[]) {
  return {
    runId: `run-${mode}`,
    mode,
    date: localDateKey(),
    scheduledItemIds,
    steps: [],
    units: [],
    topicStats: [],
  } as any
}

const plans: Record<string, any> = {}

beforeEach(() => {
  useDailyPracticeStore.getState().reset()
  useOfflineSyncStore.setState({ lastSyncedAt: null, lastPulledDailyPracticeRunIds: [] })
  plans.practice = plan('practice', ['a', 'b'])
  plans.review = plan('review', ['a', 'b'])
  repo.getActivePracticePackId.mockReset().mockResolvedValue('pack-1')
  repo.getActiveRunId.mockReset().mockImplementation(async (mode: string) => `run-${mode}`)
  repo.getRunFacts.mockReset().mockResolvedValue(null)
  repo.refreshPlanProgress.mockReset().mockImplementation(async (value: any) => value)
  repo.buildTodayPlan.mockReset().mockImplementation(async (_pack: unknown, _date: unknown, mode: string) => plans[mode])
})

describe('today plan mode switching', () => {
  it('switches synchronously between cached modes and keeps each side\'s progress', async () => {
    const store = useDailyPracticeStore.getState()
    await store.loadToday(null, null, 'practice')
    useTodayPracticeStore.getState().dispatch({ type: 'INITIAL_RECALL_ATTEMPT', stepId: 'a', outcome: 'correct', assistance: 'none' })
    await useDailyPracticeStore.getState().loadToday(null, null, 'review')
    expect(useTodayPracticeStore.getState().runId).toBe('run-review')
    expect(useTodayPracticeStore.getState().attemptedIds.size).toBe(0)
    repo.buildTodayPlan.mockClear()

    // No await: the target mode must be applied in the same tick.
    const hit = useDailyPracticeStore.getState().activateCachedPlan(null, null, 'practice')
    expect(hit).toBe(plans.practice)
    expect(useDailyPracticeStore.getState().plan).toBe(plans.practice)
    expect(useDailyPracticeStore.getState().loading).toBe(false)
    expect(useTodayPracticeStore.getState().runId).toBe('run-practice')
    expect(useTodayPracticeStore.getState().attemptedIds.has('a')).toBe(true)

    const back = useDailyPracticeStore.getState().activateCachedPlan(null, null, 'review')
    expect(back).toBe(plans.review)
    expect(useTodayPracticeStore.getState().attemptedIds.size).toBe(0)
    expect(repo.buildTodayPlan).not.toHaveBeenCalled()
    // Let the background validation settle; it must not rebuild an unchanged plan.
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(repo.buildTodayPlan).not.toHaveBeenCalled()
  })

  it('misses when the mode was never loaded or a new plan is forced', async () => {
    await useDailyPracticeStore.getState().loadToday(null, null, 'practice')
    expect(useDailyPracticeStore.getState().activateCachedPlan(null, null, 'review')).toBeNull()
    await useDailyPracticeStore.getState().loadToday(null, null, 'review')
    expect(useDailyPracticeStore.getState().activateCachedPlan(null, null, 'practice', true)).toBeNull()
  })

  it('reuses an empty queue only until the next sync lands', async () => {
    plans.review = plan('review', [])
    await useDailyPracticeStore.getState().loadToday(null, null, 'review')
    await useDailyPracticeStore.getState().loadToday(null, null, 'practice')
    expect(useDailyPracticeStore.getState().activateCachedPlan(null, null, 'review')).toBe(plans.review)

    await useDailyPracticeStore.getState().loadToday(null, null, 'practice')
    useOfflineSyncStore.setState({ lastSyncedAt: new Date().toISOString() })
    expect(useDailyPracticeStore.getState().activateCachedPlan(null, null, 'review')).toBeNull()
  })

  it('drops the cache and rebuilds when the active run moved on after a pull', async () => {
    await useDailyPracticeStore.getState().loadToday(null, null, 'practice')
    await useDailyPracticeStore.getState().loadToday(null, null, 'review')
    repo.getActiveRunId.mockImplementation(async (mode: string) => (mode === 'practice' ? 'run-remote' : `run-${mode}`))
    repo.buildTodayPlan.mockClear()
    expect(useDailyPracticeStore.getState().activateCachedPlan(null, null, 'practice')).toBe(plans.practice)
    await vi.waitFor(() => expect(repo.buildTodayPlan).toHaveBeenCalledTimes(1))
    expect(useDailyPracticeStore.getState().reloadEpoch).toBe(1)
  })
})

describe('idle prewarm of the other mode', () => {
  it('fills the cache without touching the active plan or state machine, then activates synchronously', async () => {
    await useDailyPracticeStore.getState().loadToday(null, null, 'practice')
    repo.buildTodayPlan.mockClear()

    await useDailyPracticeStore.getState().prewarmMode(null, null, 'review')
    expect(useDailyPracticeStore.getState().plan).toBe(plans.practice)
    expect(useTodayPracticeStore.getState().runId).toBe('run-practice')

    repo.buildTodayPlan.mockClear()
    const hit = useDailyPracticeStore.getState().activateCachedPlan(null, null, 'review')
    expect(hit).toBe(plans.review)
    expect(useTodayPracticeStore.getState().runId).toBe('run-review')
    expect(repo.buildTodayPlan).not.toHaveBeenCalled()
  })

  it('does not prewarm twice and loadToday waits for an in-flight prewarm instead of building again', async () => {
    await useDailyPracticeStore.getState().loadToday(null, null, 'practice')
    repo.buildTodayPlan.mockClear()
    // 真实仓库里 buildTodayPlan 已经落盘了 run，所以能读到（尚未作答的）facts
    repo.getRunFacts.mockImplementation(async (runId: string) => (runId === 'run-review'
      ? {
          id: 'run-review', mode: 'review', scheduledItemIds: ['a', 'b'], attemptedItemIds: [], unresolvedItemIds: [],
          srsAppliedItemIds: [], initialRecallResults: {}, continuationResults: {}, remediationResults: {}, attemptHistory: [],
          submissionStatus: 'idle', roundKind: 'main', sessionStepIds: [], currentStepId: null,
        }
      : null))
    const first = useDailyPracticeStore.getState().prewarmMode(null, null, 'review')
    const second = useDailyPracticeStore.getState().prewarmMode(null, null, 'review')
    const load = useDailyPracticeStore.getState().loadToday(null, null, 'review')
    await Promise.all([first, second, load])
    expect(repo.buildTodayPlan).toHaveBeenCalledTimes(1)
    expect(useDailyPracticeStore.getState().plan).toBe(plans.review)
  })

  it('discards a prewarm that finished after a sync landed', async () => {
    await useDailyPracticeStore.getState().loadToday(null, null, 'practice')
    repo.buildTodayPlan.mockImplementationOnce(async (_pack: unknown, _date: unknown, mode: string) => {
      useOfflineSyncStore.setState({ lastSyncedAt: new Date().toISOString() })
      return plans[mode]
    })
    await useDailyPracticeStore.getState().prewarmMode(null, null, 'review')
    expect(useDailyPracticeStore.getState().plansByMode['review::pack-1']).toBeUndefined()
    expect(useDailyPracticeStore.getState().activateCachedPlan(null, null, 'review')).toBeNull()
  })

  it('discards a prewarm that finished after the cache was invalidated', async () => {
    await useDailyPracticeStore.getState().loadToday(null, null, 'practice')
    let release!: () => void
    repo.buildTodayPlan.mockImplementationOnce(async (_pack: unknown, _date: unknown, mode: string) => {
      await new Promise<void>((resolve) => { release = resolve })
      return plans[mode]
    })
    const pending = useDailyPracticeStore.getState().prewarmMode(null, null, 'review')
    await vi.waitFor(() => expect(release).toBeTypeOf('function'))
    useDailyPracticeStore.getState().invalidatePlans()
    release()
    await pending
    expect(Object.keys(useDailyPracticeStore.getState().plansByMode)).toEqual([])
  })

  it('skips a run that already has answers (its warmup session must be restored from storage)', async () => {
    await useDailyPracticeStore.getState().loadToday(null, null, 'practice')
    repo.getRunFacts.mockResolvedValueOnce({
      id: 'run-review', mode: 'review', scheduledItemIds: ['a', 'b'], attemptedItemIds: ['a'], unresolvedItemIds: [],
      srsAppliedItemIds: [], initialRecallResults: {}, continuationResults: {}, remediationResults: {}, attemptHistory: [],
      submissionStatus: 'dirty', roundKind: 'main', sessionStepIds: [], currentStepId: null,
    })
    await useDailyPracticeStore.getState().prewarmMode(null, null, 'review')
    expect(useDailyPracticeStore.getState().activateCachedPlan(null, null, 'review')).toBeNull()
  })

  it('swallows build failures', async () => {
    await useDailyPracticeStore.getState().loadToday(null, null, 'practice')
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    repo.buildTodayPlan.mockRejectedValueOnce(new Error('boom'))
    await expect(useDailyPracticeStore.getState().prewarmMode(null, null, 'review')).resolves.toBeUndefined()
    warn.mockRestore()
  })

  it('discards a prewarm that finished after soft cache invalidation', async () => {
    await useDailyPracticeStore.getState().loadToday(null, null, 'practice')
    let release!: () => void
    repo.buildTodayPlan.mockImplementationOnce(async (_pack: unknown, _date: unknown, mode: string) => {
      await new Promise<void>((resolve) => { release = resolve })
      return plans[mode]
    })
    const pending = useDailyPracticeStore.getState().prewarmMode(null, null, 'review')
    await vi.waitFor(() => expect(release).toBeTypeOf('function'))
    useDailyPracticeStore.getState().invalidatePlanCaches()
    release()
    await pending
    expect(Object.keys(useDailyPracticeStore.getState().plansByMode)).toEqual([])
    expect(useDailyPracticeStore.getState().plan).toBe(plans.practice)
  })
})

describe('plan cache invalidation', () => {
  it('soft invalidation keeps the visible plan and machine, clears mode caches', async () => {
    const store = useDailyPracticeStore.getState()
    await store.loadToday(null, null, 'practice')
    useTodayPracticeStore.getState().dispatch({ type: 'INITIAL_RECALL_ATTEMPT', stepId: 'a', outcome: 'correct', assistance: 'none' })
    expect(Object.keys(useDailyPracticeStore.getState().plansByMode).length).toBeGreaterThan(0)

    useDailyPracticeStore.getState().invalidatePlanCaches()

    expect(useDailyPracticeStore.getState().plan).toBe(plans.practice)
    expect(Object.keys(useDailyPracticeStore.getState().plansByMode)).toEqual([])
    expect(useTodayPracticeStore.getState().runId).toBe('run-practice')
    expect(useTodayPracticeStore.getState().attemptedIds.has('a')).toBe(true)
  })

  it('soft invalidation then loadToday rebuilds from repository', async () => {
    await useDailyPracticeStore.getState().loadToday(null, null, 'practice')
    useDailyPracticeStore.getState().invalidatePlanCaches()
    repo.buildTodayPlan.mockClear()
    const rebuilt = plan('practice', ['a', 'b', 'c'])
    plans.practice = rebuilt
    repo.buildTodayPlan.mockImplementationOnce(async () => rebuilt)

    await useDailyPracticeStore.getState().loadToday(null, null, 'practice')

    expect(repo.buildTodayPlan).toHaveBeenCalled()
    expect(useDailyPracticeStore.getState().plan).toBe(rebuilt)
    expect(useDailyPracticeStore.getState().plan?.scheduledItemIds).toEqual(['a', 'b', 'c'])
  })

  it('hard invalidation clears plan, caches, and resets the machine', async () => {
    await useDailyPracticeStore.getState().loadToday(null, null, 'practice')
    useTodayPracticeStore.getState().dispatch({ type: 'INITIAL_RECALL_ATTEMPT', stepId: 'a', outcome: 'correct', assistance: 'none' })

    useDailyPracticeStore.getState().invalidatePlans()

    expect(useDailyPracticeStore.getState().plan).toBeNull()
    expect(Object.keys(useDailyPracticeStore.getState().plansByMode)).toEqual([])
    expect(useTodayPracticeStore.getState().runId).toBeNull()
    expect(useTodayPracticeStore.getState().attemptedIds.size).toBe(0)
  })

  it('preserves the previous non-empty plan when forceNew builds an empty 0/0 plan', async () => {
    await useDailyPracticeStore.getState().loadToday(null, null, 'practice')
    const initial = useDailyPracticeStore.getState().plan!
    const emptyNext = { ...plan('practice', []), runId: 'empty-run', practicePoolCount: 0 }
    repo.buildTodayPlan.mockImplementationOnce(async () => emptyNext)

    const result = await useDailyPracticeStore.getState().loadToday(null, null, 'practice', true)

    expect(result?.runId).toBe(initial.runId)
    expect(useDailyPracticeStore.getState().plan?.runId).toBe(initial.runId)
    expect(useDailyPracticeStore.getState().plan?.scheduledItemIds).toEqual(initial.scheduledItemIds)
    expect(useDailyPracticeStore.getState().plan?.practicePoolCount).toBe(0)
    expect(useDailyPracticeStore.getState().loading).toBe(false)
  })

  it('replaces the plan when forceNew builds a non-empty next set', async () => {
    await useDailyPracticeStore.getState().loadToday(null, null, 'practice')
    const nextSet = { ...plan('practice', ['d', 'e']), runId: 'next-run' }
    repo.buildTodayPlan.mockImplementationOnce(async () => nextSet)

    const result = await useDailyPracticeStore.getState().loadToday(null, null, 'practice', true)

    expect(result?.runId).toBe('next-run')
    expect(useDailyPracticeStore.getState().plan?.runId).toBe('next-run')
    expect(useDailyPracticeStore.getState().plan?.scheduledItemIds).toEqual(['d', 'e'])
  })
})
