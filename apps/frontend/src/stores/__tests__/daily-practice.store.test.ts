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
