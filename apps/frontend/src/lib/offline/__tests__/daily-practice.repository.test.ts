import { describe, expect, it } from 'vitest'
import {
  compareReviewDebt,
  deriveTodayAttemptedPracticeIds,
  deriveTodayScheduledPracticeIds,
  isDailyPracticeRunCompleted,
  isTodayTaskRunId,
  pickPracticeBatchForContext,
  selectBestDailyPracticeRun,
  selectPracticeBatch,
  selectReviewBatch,
  type PracticeRunForPlanning,
} from '../daily-practice.planner'

function storedRun(overrides: Partial<PracticeRunForPlanning>): PracticeRunForPlanning {
  return {
    id: 'run', date: '2026-08-20', mode: 'practice', scope: 'single', packIdsKey: 'pack', scheduledItemIds: [],
    ...overrides,
  }
}

describe('daily practice V2.5.1 planning helpers', () => {
  it('excludes the union of every matching Practice run scheduled today', () => {
    const runs = [
      storedRun({ id: 'p1', scheduledItemIds: ['a'] }),
      storedRun({ id: 'p2', scheduledItemIds: ['b'] }),
      storedRun({ id: 'review', mode: 'review', scheduledItemIds: ['c'] }),
      storedRun({ id: 'old', date: '2026-08-19', scheduledItemIds: ['d'] }),
    ]
    expect([...deriveTodayScheduledPracticeIds(runs, '2026-08-20', 'single', ['pack'])].sort()).toEqual(['a', 'b'])
  })

  it('orders Review debt by due date, lapse count, then stable item id', () => {
    const candidate = (itemId: string) => ({ itemId })
    const progress = (dueDate: string, lapseCount: number) => ({ dueDate, lapseCount })
    const debt = [
      { candidate: candidate('c'), progress: progress('2026-08-18', 1) },
      { candidate: candidate('b'), progress: progress('2026-08-18', 3) },
      { candidate: candidate('a'), progress: progress('2026-08-18', 3) },
      { candidate: candidate('oldest'), progress: progress('2026-08-17', 0) },
    ].sort(compareReviewDebt)
    expect(debt.map((item) => item.candidate.itemId)).toEqual(['oldest', 'a', 'b', 'c'])
    expect(selectReviewBatch(debt, 2).map((item) => item.candidate.itemId)).toEqual(['oldest', 'a'])
    expect(selectReviewBatch(debt.slice(2), 2).map((item) => item.candidate.itemId)).toEqual(['b', 'c'])
  })

  it('excludes unresolved items from the same-day next group but carries them tomorrow', () => {
    const sameDay = selectPracticeBatch({
      carryoverUnresolved: ['a'], carryoverUnattempted: [], fresh: ['b', 'c'],
      todayScheduledIds: new Set(['a']), goal: 2, getId: (id) => id,
    })
    const nextDay = selectPracticeBatch({
      carryoverUnresolved: ['a'], carryoverUnattempted: [], fresh: ['b', 'c'],
      todayScheduledIds: new Set(), goal: 2, getId: (id) => id,
    })
    expect(sameDay).toEqual(['b', 'c'])
    expect(nextDay).toEqual(['a', 'b'])
  })

  it('prefers the daily-run fork with more attempts, then the freshest write', () => {
    expect(selectBestDailyPracticeRun([])).toBeNull()
    const empty = storedRun({
      id: 'desktop', mode: 'review', scheduledItemIds: ['a', 'b'], attemptedItemIds: [], updatedAt: '2026-08-20T12:00:00.000Z',
    })
    const phone = storedRun({
      id: 'phone', mode: 'review', scheduledItemIds: ['a', 'b'], attemptedItemIds: ['a'], updatedAt: '2026-08-20T11:00:00.000Z',
    })
    expect(selectBestDailyPracticeRun([empty, phone])?.id).toBe('phone')

    const older = storedRun({
      id: 'older', mode: 'review', scheduledItemIds: ['a'], attemptedItemIds: ['a'], updatedAt: '2026-08-20T10:00:00.000Z',
    })
    const newer = storedRun({
      id: 'newer', mode: 'review', scheduledItemIds: ['a'], attemptedItemIds: ['a'], updatedAt: '2026-08-20T12:00:00.000Z',
    })
    expect(selectBestDailyPracticeRun([older, newer])?.id).toBe('newer')
  })

  it('prefers an active disjoint next set over a completed earlier set even with clock skew', () => {
    const first = storedRun({
      id: 'set-1',
      scheduledItemIds: Array.from({ length: 20 }, (_, i) => `a${i}`),
      attemptedItemIds: Array.from({ length: 20 }, (_, i) => `a${i}`),
      updatedAt: '2026-08-20T12:00:00.000Z',
    })
    const second = storedRun({
      id: 'set-2',
      scheduledItemIds: Array.from({ length: 20 }, (_, i) => `b${i}`),
      attemptedItemIds: ['b0', 'b1', 'b2'],
      updatedAt: '2026-08-20T10:00:00.000Z',
    })
    expect(selectBestDailyPracticeRun([first, second])?.id).toBe('set-2')
    expect(selectBestDailyPracticeRun([second, first])?.id).toBe('set-2')
  })

  it('keeps a manually started empty next set over a completed earlier set', () => {
    const first = storedRun({
      id: 'set-1',
      scheduledItemIds: ['a1', 'a2'],
      attemptedItemIds: ['a1', 'a2'],
      updatedAt: '2026-08-20T09:30:00.000Z',
    })
    const manualEmpty = storedRun({
      id: 'set-2',
      scheduledItemIds: ['b1', 'b2'],
      attemptedItemIds: [],
      stats: { startedManually: true },
      updatedAt: '2026-08-20T09:31:00.000Z',
    })
    expect(selectBestDailyPracticeRun([first, manualEmpty])?.id).toBe('set-2')
  })

  it('prefers a completed remote set over an unrelated auto-created empty offline fork', () => {
    const completed = storedRun({
      id: 'phone-done',
      scheduledItemIds: ['a1', 'a2'],
      attemptedItemIds: ['a1', 'a2'],
      updatedAt: '2026-08-20T09:30:00.000Z',
    })
    const disjointAutoEmpty = storedRun({
      id: 'desktop-random-empty',
      scheduledItemIds: ['b1', 'b2'],
      attemptedItemIds: [],
      updatedAt: '2026-08-20T12:00:00.000Z',
    })
    const overlappingAutoEmpty = storedRun({
      id: 'desktop-same-empty',
      scheduledItemIds: ['a1', 'a2'],
      attemptedItemIds: [],
      updatedAt: '2026-08-20T12:00:00.000Z',
    })
    expect(selectBestDailyPracticeRun([completed, disjointAutoEmpty])?.id).toBe('phone-done')
    expect(selectBestDailyPracticeRun([completed, overlappingAutoEmpty])?.id).toBe('phone-done')
  })

  it('prefers the most recently completed set even when it has fewer items', () => {
    const first = storedRun({
      id: 'set-1',
      scheduledItemIds: Array.from({ length: 20 }, (_, i) => `a${i}`),
      attemptedItemIds: Array.from({ length: 20 }, (_, i) => `a${i}`),
      updatedAt: '2026-08-20T09:30:00.000Z',
    })
    const second = storedRun({
      id: 'set-2',
      scheduledItemIds: Array.from({ length: 10 }, (_, i) => `b${i}`),
      attemptedItemIds: Array.from({ length: 10 }, (_, i) => `b${i}`),
      updatedAt: '2026-08-20T11:00:00.000Z',
    })
    expect(selectBestDailyPracticeRun([first, second])?.id).toBe('set-2')
  })

  it('does not treat a run with unresolved items or out-of-schedule attempts as completed', () => {
    const withMistake = storedRun({
      id: 'mistake',
      scheduledItemIds: ['a1', 'a2'],
      attemptedItemIds: ['a1', 'a2'],
      unresolvedItemIds: ['a2'],
      submissionStatus: 'synced',
    })
    const withExtraAttemptId = storedRun({
      id: 'extra-id',
      scheduledItemIds: ['a1', 'a2'],
      attemptedItemIds: ['a1', 'stale'],
    })
    const resolved = storedRun({
      id: 'resolved',
      scheduledItemIds: ['a1', 'a2'],
      attemptedItemIds: ['a1', 'a2'],
      unresolvedItemIds: [],
    })
    expect(isDailyPracticeRunCompleted(withMistake)).toBe(false)
    expect(isDailyPracticeRunCompleted(withExtraAttemptId)).toBe(false)
    expect(isDailyPracticeRunCompleted(resolved)).toBe(true)
    expect(selectBestDailyPracticeRun([withMistake, resolved])?.id).toBe('resolved')
  })

  it('prevents an empty auto-created fork from bridging two disjoint sets', () => {
    const first = storedRun({
      id: 'set-1',
      scheduledItemIds: Array.from({ length: 10 }, (_, i) => `q${i + 1}`),
      attemptedItemIds: Array.from({ length: 10 }, (_, i) => `q${i + 1}`),
      updatedAt: '2026-08-20T09:00:00.000Z',
    })
    const emptyBridge = storedRun({
      id: 'offline-bridge',
      scheduledItemIds: Array.from({ length: 11 }, (_, i) => `q${i + 5}`),
      attemptedItemIds: [],
      updatedAt: '2026-08-20T09:30:00.000Z',
    })
    const second = storedRun({
      id: 'set-2',
      scheduledItemIds: Array.from({ length: 10 }, (_, i) => `q${i + 11}`),
      attemptedItemIds: ['q11', 'q12', 'q13'],
      stats: { startedManually: true },
      updatedAt: '2026-08-20T10:00:00.000Z',
    })
    const permutations = [
      [first, emptyBridge, second],
      [first, second, emptyBridge],
      [emptyBridge, first, second],
      [emptyBridge, second, first],
      [second, first, emptyBridge],
      [second, emptyBridge, first],
    ]
    for (const order of permutations) {
      expect(selectBestDailyPracticeRun(order)?.id).toBe('set-2')
    }
  })

  it('excludes guided, activity, and metadata rows from today-task run selection', () => {
    expect(isTodayTaskRunId('today_run_1')).toBe(true)
    expect(isTodayTaskRunId('guided:topic:2026-08-20')).toBe(false)
    expect(isTodayTaskRunId('activity:2026-08-20:timer')).toBe(false)
    expect(isTodayTaskRunId('daily-active:2026-08-20:practice:single:pack')).toBe(false)
    expect(isTodayTaskRunId('daily:active-pack')).toBe(false)
    expect(isTodayTaskRunId('')).toBe(false)
    expect(isTodayTaskRunId(null)).toBe(false)

    const completed = storedRun({
      id: 'today_run_1',
      scheduledItemIds: ['a1'],
      attemptedItemIds: ['a1'],
      updatedAt: '2026-08-20T09:00:00.000Z',
    })
    const guided = storedRun({
      id: 'guided:topic:2026-08-20',
      scheduledItemIds: ['g1', 'g2'],
      attemptedItemIds: ['g1'],
      updatedAt: '2026-08-20T12:00:00.000Z',
    })
    expect(selectBestDailyPracticeRun([completed, guided])?.id).toBe('today_run_1')
    expect(selectBestDailyPracticeRun([guided])).toBeNull()
  })

  it('ignores non-today-task runs when deriving scheduled and attempted ids', () => {
    const runs = [
      storedRun({ id: 'today_run_1', scheduledItemIds: ['a', 'b'], attemptedItemIds: ['a'] }),
      { ...storedRun({ id: 'today_run_2', scheduledItemIds: ['c'] }), srsAppliedItemIds: ['c'] },
      storedRun({ id: 'guided:topic:2026-08-20', scheduledItemIds: ['g1'], attemptedItemIds: ['g1'] }),
      storedRun({ id: 'activity:2026-08-20:timer', scheduledItemIds: ['act1'], attemptedItemIds: ['act1'] }),
    ]
    expect([...deriveTodayScheduledPracticeIds(runs, '2026-08-20', 'single', ['pack'])].sort()).toEqual(['a', 'b', 'c'])
    expect([...deriveTodayAttemptedPracticeIds(runs, '2026-08-20', 'single', ['pack'])].sort()).toEqual(['a', 'c'])
  })

  it('advances to the next topic when the first topic has no unscheduled new items left', () => {
    const pool = [
      { id: 't1-1', topicId: 't1' },
      { id: 't1-2', topicId: 't1' },
      { id: 't2-1', topicId: 't2' },
      { id: 't2-2', topicId: 't2' },
      { id: 't3-1', topicId: 't3' },
    ]
    const picked = pickPracticeBatchForContext({
      carryoverUnresolved: [],
      carryoverUnattempted: [],
      practicePool: pool,
      todayScheduledIds: new Set(['t1-1', 't1-2']),
      todayAttemptedIds: new Set(['t1-1']),
      goal: 10,
      getId: (item) => item.id,
      getTopicId: (item) => item.topicId,
    })
    expect(picked.map((item) => item.id)).toEqual(['t2-1', 't2-2'])
  })

  it('releases unattempted cross-device empty forks instead of returning 0/0', () => {
    const pool = [
      { id: 't1-1', topicId: 't1' },
      { id: 't1-2', topicId: 't1' },
      { id: 't1-3', topicId: 't1' },
    ]
    const picked = pickPracticeBatchForContext({
      carryoverUnresolved: [],
      carryoverUnattempted: [],
      practicePool: pool,
      // Phone scheduled t1-1 (completed), desktop empty fork scheduled t1-2 & t1-3 (0 attempted).
      todayScheduledIds: new Set(['t1-1', 't1-2', 't1-3']),
      todayAttemptedIds: new Set(['t1-1']),
      goal: 10,
      getId: (item) => item.id,
      getTopicId: (item) => item.topicId,
    })
    expect(picked.map((item) => item.id)).toEqual(['t1-2', 't1-3'])
  })

  it('returns empty only when every remaining item was already attempted today', () => {
    const pool = [{ id: 't1-1', topicId: 't1' }]
    const picked = pickPracticeBatchForContext({
      carryoverUnresolved: [],
      carryoverUnattempted: [],
      practicePool: pool,
      todayScheduledIds: new Set(['t1-1']),
      todayAttemptedIds: new Set(['t1-1']),
      goal: 10,
      getId: (item) => item.id,
      getTopicId: (item) => item.topicId,
    })
    expect(picked).toEqual([])
  })

  it('does not drop items whose topicId is missing or empty', () => {
    const pool = [
      { id: 'orphan-1', topicId: '' },
      { id: 'orphan-2', topicId: undefined as string | undefined },
    ]
    const picked = pickPracticeBatchForContext({
      carryoverUnresolved: [],
      carryoverUnattempted: [],
      practicePool: pool,
      todayScheduledIds: new Set(),
      todayAttemptedIds: new Set(),
      goal: 10,
      getId: (item) => item.id,
      getTopicId: (item) => item.topicId,
    })
    expect(picked.map((item) => item.id)).toEqual(['orphan-1', 'orphan-2'])
  })
})
