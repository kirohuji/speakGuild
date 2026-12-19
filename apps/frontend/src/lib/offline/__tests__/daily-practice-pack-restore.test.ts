import { beforeEach, describe, expect, it, vi } from 'vitest'
import { localDateKey } from '@/lib/date/calendar-date'
import { statisticsDb } from './statistics-sqlite.fixture'
import { selectBestDailyPracticeRun } from '../daily-practice.planner'

const state = vi.hoisted(() => {
  const memory = new Map<string, string>()
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => memory.get(key) ?? null,
      setItem: (key: string, value: string) => { memory.set(key, String(value)) },
      removeItem: (key: string) => { memory.delete(key) },
      clear: () => { memory.clear() },
    },
  })
  return {
    db: null as any,
    progressApi: vi.fn(),
    currentRunApi: vi.fn(),
    flush: vi.fn(async () => ({ synced: 0, failed: 0, skipped: 0, remaining: 0, operations: {} })),
    listInstalled: vi.fn(async () => [{
      packId: 'pack-a',
      status: 'installed',
      manifest: { packageType: 'practice', contentMode: 'practice' },
    }]),
    warn: vi.fn(),
  }
})

vi.mock('../unified-storage', () => ({
  localDb: new Proxy({}, { get: (_, key) => state.db[key] }),
}))
vi.mock('@/features/practice/api/english-practice-api', () => ({
  dailyPracticeApi: {
    progress: (...args: unknown[]) => state.progressApi(...args),
    currentRun: (...args: unknown[]) => state.currentRunApi(...args),
  },
}))
vi.mock('../logger', () => ({
  createLogger: () => ({
    info: vi.fn(),
    warn: (...args: unknown[]) => state.warn(...args),
    error: vi.fn(),
    debug: vi.fn(),
  }),
}))
vi.mock('@/lib/native/learning-reminder', () => ({
  refreshLearningBadgeFromTodayRun: vi.fn(async () => undefined),
}))
vi.mock('@/stores/preferences.store', () => ({
  usePreferencesStore: { getState: () => ({ dailyPracticeGoal: 10, reviewBatchSize: 10, dailyPracticeMixedPacks: false }) },
}))
vi.mock('@/stores/daily-practice.store', () => ({
  useDailyPracticeStore: { getState: () => ({ submitting: false }) },
}))
vi.mock('../user-recordings', () => ({
  prepareRecordingPayload: vi.fn(async (payload: unknown) => payload),
}))
vi.mock('../warmup-record-index', () => ({
  upsertWarmupRecordEntries: vi.fn(async () => undefined),
}))
vi.mock('../practice.repository', () => ({
  practiceRepository: {},
}))
vi.mock('../sync-outbox', () => ({
  syncOutbox: { enqueue: vi.fn(async () => undefined) },
}))
vi.mock('../offline-sync.service', () => ({
  offlineSyncService: { flush: (...args: unknown[]) => state.flush(...args) },
}))
vi.mock('../learning-pack.service', () => ({
  learningPackService: { listInstalled: () => state.listInstalled() },
}))

import { restorePackDailyPractice } from '../daily-practice.repository'

function remoteRun(id: string, overrides: Record<string, unknown> = {}) {
  return {
    clientRunId: id,
    date: localDateKey(),
    mode: 'practice',
    scope: 'single',
    packIds: ['pack-a'],
    scheduledItemIds: ['q1', 'q2'],
    completedItemIds: [],
    attemptedItemIds: [],
    unresolvedItemIds: [],
    srsAppliedItemIds: [],
    attemptHistory: [],
    submissionStatus: 'synced',
    stats: {},
    createdAt: '2026-12-19T08:00:00.000Z',
    updatedAt: '2026-12-19T08:00:00.000Z',
    ...overrides,
  }
}

beforeEach(async () => {
  state.db = (await statisticsDb()).store
  state.progressApi.mockReset()
  state.currentRunApi.mockReset()
  state.flush.mockClear()
  state.warn.mockReset()
  state.listInstalled.mockClear()
})

describe('restorePackDailyPractice', () => {
  it('writes pack progress and both same-day runs, then keeps the in-progress second set', async () => {
    state.progressApi.mockResolvedValue({
      items: [{
        itemId: 'q1',
        packId: 'pack-a',
        topicId: 'topic-1',
        type: 'chunk',
        status: 'learning',
        dueDate: localDateKey(),
        lastPracticedAt: null,
        bestScore: 'ok',
        bestScoreRank: 2,
        lastScore: 'ok',
        lastScoreRank: 2,
        attempts: 1,
        correctCount: 1,
        reviewCount: 0,
        lapseCount: 0,
        intervalDays: 1,
        easeFactor: 2.5,
        updatedAt: '2026-12-19T08:00:00.000Z',
      }],
    })
    state.currentRunApi.mockResolvedValue({
      run: remoteRun('run-2', {
        scheduledItemIds: ['q3', 'q4'],
        attemptedItemIds: ['q3'],
        stats: { startedManually: true },
        updatedAt: '2026-12-19T12:00:00.000Z',
      }),
      runs: [
        remoteRun('run-2', {
          scheduledItemIds: ['q3', 'q4'],
          attemptedItemIds: ['q3'],
          stats: { startedManually: true },
          updatedAt: '2026-12-19T12:00:00.000Z',
        }),
        remoteRun('run-1', {
          completedItemIds: ['q1', 'q2'],
          attemptedItemIds: ['q1', 'q2'],
          submissionStatus: 'synced',
          updatedAt: '2026-12-19T10:00:00.000Z',
        }),
      ],
    })

    await restorePackDailyPractice('pack-a')

    expect(state.flush).toHaveBeenCalled()
    expect(state.progressApi).toHaveBeenCalledWith(undefined, 'pack-a')
    expect(state.currentRunApi).toHaveBeenCalledWith({ date: localDateKey(), packId: 'pack-a' })

    const progress = await state.db.get('daily_practice_items', 'q1')
    expect(progress?.packId).toBe('pack-a')

    const first = await state.db.get('daily_practice_runs', 'run-1')
    const second = await state.db.get('daily_practice_runs', 'run-2')
    expect(first?.scheduledItemIds).toEqual(['q1', 'q2'])
    expect(second?.scheduledItemIds).toEqual(['q3', 'q4'])

    const todayRuns = (await state.db.findByIndex('daily_practice_runs', 'date', localDateKey()))
      .filter((run: any) => run.id === 'run-1' || run.id === 'run-2')
      .map((run: any) => ({
        id: run.id,
        date: run.date,
        mode: run.mode,
        scope: run.scope,
        packIdsKey: run.packIdsKey,
        scheduledItemIds: run.scheduledItemIds,
        attemptedItemIds: run.attemptedItemIds,
        unresolvedItemIds: run.unresolvedItemIds,
        submissionStatus: run.submissionStatus,
        updatedAt: run.updatedAt,
        stats: run.stats,
      }))
    expect(selectBestDailyPracticeRun(todayRuns)?.id).toBe('run-2')
  })
})
