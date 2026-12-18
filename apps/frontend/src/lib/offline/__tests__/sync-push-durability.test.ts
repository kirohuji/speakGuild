import { beforeEach, describe, expect, it, vi } from 'vitest'
import { statisticsDb } from './statistics-sqlite.fixture'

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
    sessionUserId: 'user-a' as string | null,
    rebase: vi.fn(async () => 0),
    isConflict: vi.fn((error?: string | null) => String(error ?? '').includes('version conflict')),
    pullRemoteDailyProgress: vi.fn(async () => true),
    finish: vi.fn(),
  }
})

vi.mock('../unified-storage', () => ({
  localDb: new Proxy({}, { get: (_, key) => state.db[key] }),
}))
vi.mock('@/providers/auth-session', () => ({
  getCurrentSessionSnapshot: () => (state.sessionUserId ? { user: { id: state.sessionUserId } } : null),
}))
vi.mock('@/stores/practice-activity.store', () => ({
  flushPracticeActivityRecords: vi.fn(async () => undefined),
}))
vi.mock('@/stores/learning.store', () => ({
  useLearningStore: {
    getState: () => ({ checkPackUpdates: vi.fn(async () => undefined) }),
  },
}))
vi.mock('@/stores/offline-sync.store', () => ({
  useOfflineSyncStore: {
    getState: () => ({
      begin: () => 'log-1',
      finish: (...args: unknown[]) => state.finish(...args),
    }),
  },
}))
vi.mock('@/lib/native/learning-reminder', () => ({
  refreshLearningBadgeFromTodayRun: vi.fn(async () => undefined),
}))
vi.mock('../daily-practice.repository', () => ({
  dailyPracticeRepository: {},
  pullRemoteDailyProgress: (...args: unknown[]) => state.pullRemoteDailyProgress(...args),
  restoreRemoteDailyPracticeRun: vi.fn(),
}))
vi.mock('../notebook-sync', () => ({
  replayNotebookMutation: vi.fn(),
  findPulledNotebook: vi.fn(),
  selectNotebookPushBatch: vi.fn(),
  ackNotebookPushResults: vi.fn(),
  rebaseConflictedNotebookMutations: (...args: unknown[]) => state.rebase(...args),
  isNotebookVersionConflict: (error?: string | null) => state.isConflict(error),
  normalizeDeletedNotebookRef: vi.fn(),
  applyDeletedRefToPendingRow: vi.fn(),
  ackConvergedNotebookDeletes: vi.fn(),
}))
vi.mock('../check-in.repository', () => ({
  checkInRepository: { pause: vi.fn(), resume: vi.fn() },
}))
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }))

import { offlineSyncService } from '../offline-sync.service'

beforeEach(async () => {
  state.db = (await statisticsDb()).store
  state.sessionUserId = 'user-a'
  state.rebase.mockClear().mockResolvedValue(0)
  state.pullRemoteDailyProgress.mockClear().mockResolvedValue(true)
  state.finish.mockClear()
  offlineSyncService.resumeForAccount()
  await offlineSyncService.waitForIdle()
  Object.defineProperty(navigator, 'onLine', { configurable: true, value: true })
})

describe('offlineSyncService durability:push', () => {
  it('skips full pull and daily progress when there are no notebook conflicts', async () => {
    const flush = vi.spyOn(offlineSyncService, 'flush').mockResolvedValue({
      synced: 2,
      failed: 0,
      skipped: 0,
      remaining: 0,
      operations: {},
    })
    const pull = vi.spyOn(offlineSyncService, 'pull').mockResolvedValue({
      cursors: {},
      changed: 9,
      deleted: 0,
      dailyPracticeRunIds: [],
      complete: true,
    })

    const result = await offlineSyncService.sync('user-a', { quiet: true, durability: 'push' })

    expect(flush).toHaveBeenCalledTimes(1)
    expect(pull).not.toHaveBeenCalled()
    expect(state.pullRemoteDailyProgress).not.toHaveBeenCalled()
    expect(state.rebase).not.toHaveBeenCalled()
    expect(result.pull).toBeNull()
    expect(result.push.synced).toBe(2)

    flush.mockRestore()
    pull.mockRestore()
  })

  it('scoped-pulls notebook data and rebases when version conflicts remain', async () => {
    await state.db.put('outbox', {
      id: 'nb-conflict',
      entityType: 'notebook',
      entityId: 'book-1',
      operation: 'update',
      status: 'failed',
      lastError: 'version conflict',
      nextRetryAt: new Date().toISOString(),
      payload: {},
    })

    const flush = vi.spyOn(offlineSyncService, 'flush')
      .mockResolvedValueOnce({
        synced: 0,
        failed: 1,
        skipped: 0,
        remaining: 1,
        operations: {},
      })
      .mockResolvedValueOnce({
        synced: 1,
        failed: 0,
        skipped: 0,
        remaining: 0,
        operations: {},
      })
    const pull = vi.spyOn(offlineSyncService, 'pull').mockResolvedValue({
      cursors: {},
      changed: 1,
      deleted: 0,
      dailyPracticeRunIds: [],
      complete: true,
    })
    state.rebase.mockResolvedValue(1)

    const result = await offlineSyncService.sync('user-a', { quiet: true, durability: 'push' })

    expect(pull).toHaveBeenCalledTimes(1)
    expect(pull.mock.calls[0]?.[1]).toEqual([
      'expressionItems',
      'learningNotebooks',
      'learningNotebookItems',
    ])
    expect(state.rebase).toHaveBeenCalledTimes(1)
    expect(flush).toHaveBeenCalledTimes(2)
    expect(state.pullRemoteDailyProgress).not.toHaveBeenCalled()
    expect(result.pull).toEqual({ changed: 1, deleted: 0, complete: true })
    expect(result.push.synced).toBe(1)
    expect(result.push.remaining).toBe(0)

    flush.mockRestore()
    pull.mockRestore()
  })

  it('keeps full sync behavior by default', async () => {
    const flush = vi.spyOn(offlineSyncService, 'flush').mockResolvedValue({
      synced: 0,
      failed: 0,
      skipped: 0,
      remaining: 0,
      operations: {},
    })
    const pull = vi.spyOn(offlineSyncService, 'pull').mockResolvedValue({
      cursors: {},
      changed: 3,
      deleted: 1,
      dailyPracticeRunIds: ['run-1'],
      complete: true,
    })

    const result = await offlineSyncService.sync('user-a', { quiet: true })

    expect(pull).toHaveBeenCalledTimes(1)
    expect(state.pullRemoteDailyProgress).toHaveBeenCalledTimes(1)
    expect(state.pullRemoteDailyProgress).toHaveBeenCalledWith()
    expect(result.pull).toEqual({ changed: 3, deleted: 1, complete: true })

    flush.mockRestore()
    pull.mockRestore()
  })
})

describe('offlineSyncService daily progress pull', () => {
  const emptyFlush = { synced: 0, failed: 0, skipped: 0, remaining: 0, operations: {} }
  const completePull = { cursors: {}, changed: 0, deleted: 0, dailyPracticeRunIds: [], complete: true }

  it('calls pullRemoteDailyProgress without itemIds for full and today scopes even when local items exist', async () => {
    await state.db.put('daily_practice_items', {
      id: 'existing-item',
      itemId: 'existing-item',
      packId: 'pack-1',
      topicId: 'topic-1',
      type: 'chunk',
      status: 'learning',
      dueDate: '2026-12-19',
      bestScoreRank: 0,
      lastScoreRank: 0,
      attempts: 0,
      correctCount: 0,
      reviewCount: 0,
      lapseCount: 0,
      intervalDays: 0,
      easeFactor: 2.5,
      updatedAt: '2026-12-18T00:00:00.000Z',
    })
    const flush = vi.spyOn(offlineSyncService, 'flush').mockResolvedValue(emptyFlush)
    const pull = vi.spyOn(offlineSyncService, 'pull').mockResolvedValue(completePull)

    state.sessionUserId = 'user-daily-full'
    await offlineSyncService.sync('user-daily-full', { quiet: true })
    await offlineSyncService.sync('user-daily-full', { quiet: true, scope: 'today' })

    expect(state.pullRemoteDailyProgress).toHaveBeenCalledTimes(2)
    expect(state.pullRemoteDailyProgress).toHaveBeenNthCalledWith(1)
    expect(state.pullRemoteDailyProgress).toHaveBeenNthCalledWith(2)

    flush.mockRestore()
    pull.mockRestore()
  })

  it('marks sync log partial, skips automatic cooldown, and does not schedule continuation timer when pullRemoteDailyProgress returns false', async () => {
    vi.useFakeTimers()
    try {
      const flush = vi.spyOn(offlineSyncService, 'flush').mockResolvedValue(emptyFlush)
      const pull = vi.spyOn(offlineSyncService, 'pull').mockResolvedValue(completePull)
      state.pullRemoteDailyProgress.mockResolvedValueOnce(false).mockResolvedValueOnce(true)
      state.sessionUserId = 'user-daily-fail'

      const first = await offlineSyncService.sync('user-daily-fail', { quiet: true, automatic: true })
      expect(first.pull?.complete).toBe(true)
      expect(state.finish).toHaveBeenLastCalledWith('log-1', expect.objectContaining({
        status: 'partial',
        summary: expect.stringContaining('今日练习进度拉取失败'),
        error: expect.stringContaining('今日练习进度拉取失败'),
      }))

      // 不应触发 1s continuationTimer
      await vi.advanceTimersByTimeAsync(2500)
      expect(pull).toHaveBeenCalledTimes(1)

      // 未进入 30s 自动同步冷却：下一次 automatic: true 立即执行
      await offlineSyncService.sync('user-daily-fail', { quiet: true, automatic: true })
      expect(pull).toHaveBeenCalledTimes(2)
      expect(state.finish).toHaveBeenLastCalledWith('log-1', expect.objectContaining({
        status: 'success',
        error: undefined,
      }))

      flush.mockRestore()
      pull.mockRestore()
    } finally {
      vi.useRealTimers()
    }
  })

  it('skips pullRemoteDailyProgress for notebook scope and reports success', async () => {
    const flush = vi.spyOn(offlineSyncService, 'flush').mockResolvedValue(emptyFlush)
    const pull = vi.spyOn(offlineSyncService, 'pull').mockResolvedValue(completePull)
    state.sessionUserId = 'user-daily-notebook'

    await offlineSyncService.sync('user-daily-notebook', { quiet: true, scope: 'notebook' })

    expect(state.pullRemoteDailyProgress).not.toHaveBeenCalled()
    expect(state.finish).toHaveBeenLastCalledWith('log-1', expect.objectContaining({
      status: 'success',
    }))

    flush.mockRestore()
    pull.mockRestore()
  })
})
