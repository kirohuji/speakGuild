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
    progressApi: vi.fn(),
    warn: vi.fn(),
  }
})

vi.mock('../unified-storage', () => ({
  localDb: new Proxy({}, { get: (_, key) => state.db[key] }),
}))
vi.mock('@/features/practice/api/english-practice-api', () => ({
  dailyPracticeApi: {
    progress: (...args: unknown[]) => state.progressApi(...args),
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

import {
  dailyPracticeRepository,
  pullRemoteDailyProgress,
  type DailyPracticeCandidate,
  type DailyPracticeProgress,
  type ScheduledDailyPracticeItem,
  type StoredDailyPracticeRun,
} from '../daily-practice.repository'

function makeProgress(itemId: string, overrides: Partial<DailyPracticeProgress> = {}): DailyPracticeProgress {
  return {
    id: itemId,
    itemId,
    packId: 'pack-1',
    topicId: 'topic-1',
    type: 'chunk',
    status: 'learning',
    dueDate: '2026-12-19',
    lastPracticedAt: '2026-12-18T00:00:00.000Z',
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
    updatedAt: '2026-12-18T00:00:00.000Z',
    ...overrides,
  }
}

function makeAttempt(itemId: string, syncStatus: 'pending' | 'synced', id = `attempt:${itemId}`) {
  return {
    id,
    clientAttemptId: id,
    itemId,
    packId: 'pack-1',
    topicId: 'topic-1',
    type: 'chunk',
    score: 'ok',
    passed: true,
    payload: { label: itemId },
    practicedAt: '2026-12-18T01:00:00.000Z',
    syncStatus,
  }
}

beforeEach(async () => {
  state.db = (await statisticsDb()).store
  state.progressApi.mockReset()
  state.warn.mockReset()
})

describe('pullRemoteDailyProgress', () => {
  it('merges new and updated items, protects pending items, and prunes stale synced items on full pull', async () => {
    await state.db.putMany('daily_practice_items', [
      makeProgress('synced-keep', { intervalDays: 1 }),
      makeProgress('synced-stale', { intervalDays: 3 }),
      makeProgress('pending-both', { intervalDays: 9 }),
      makeProgress('pending-local-only', { intervalDays: 5 }),
    ])
    await state.db.putMany('daily_practice_attempts', [
      makeAttempt('pending-both', 'pending'),
      makeAttempt('pending-local-only', 'pending'),
      makeAttempt('synced-stale', 'synced'),
    ])

    state.progressApi.mockResolvedValue({
      items: [
        makeProgress('synced-keep', { intervalDays: 6 }),
        makeProgress('remote-new', { intervalDays: 2 }),
        makeProgress('pending-both', { intervalDays: 1 }),
      ],
    })

    const ok = await pullRemoteDailyProgress()
    expect(ok).toBe(true)
    expect(state.progressApi).toHaveBeenCalledWith(undefined)

    const rows = await state.db.list('daily_practice_items') as DailyPracticeProgress[]
    const byId = new Map(rows.map((row) => [row.itemId, row]))
    expect([...byId.keys()].sort()).toEqual([
      'pending-both',
      'pending-local-only',
      'remote-new',
      'synced-keep',
    ])
    expect(byId.get('synced-keep')?.intervalDays).toBe(6)
    expect(byId.get('remote-new')?.intervalDays).toBe(2)
    expect(byId.get('pending-both')?.intervalDays).toBe(9)
    expect(byId.get('pending-local-only')?.intervalDays).toBe(5)
  })

  it('prunes all synced local items when full pull returns an empty array while keeping pending ones', async () => {
    await state.db.putMany('daily_practice_items', [
      makeProgress('stale-a'),
      makeProgress('pending-a'),
    ])
    await state.db.put('daily_practice_attempts', makeAttempt('pending-a', 'pending'))
    state.progressApi.mockResolvedValue({ items: [] })

    expect(await pullRemoteDailyProgress()).toBe(true)
    const rows = await state.db.list('daily_practice_items') as DailyPracticeProgress[]
    expect(rows.map((row) => row.itemId)).toEqual(['pending-a'])
  })

  it('writes pack-scoped remote progress without pruning other packs or pending items', async () => {
    await state.db.putMany('daily_practice_items', [
      makeProgress('pack-a-old', { packId: 'pack-a', intervalDays: 1 }),
      makeProgress('pack-b-keep', { packId: 'pack-b', intervalDays: 4 }),
      makeProgress('pack-a-pending', { packId: 'pack-a', intervalDays: 9 }),
    ])
    await state.db.put('daily_practice_attempts', makeAttempt('pack-a-pending', 'pending'))
    state.progressApi.mockResolvedValue({
      items: [
        makeProgress('pack-a-old', { packId: 'pack-a', intervalDays: 6 }),
        makeProgress('pack-a-new', { packId: 'pack-a', intervalDays: 2 }),
        makeProgress('pack-a-pending', { packId: 'pack-a', intervalDays: 1 }),
      ],
    })

    expect(await pullRemoteDailyProgress(undefined, 'pack-a')).toBe(true)
    expect(state.progressApi).toHaveBeenCalledWith(undefined, 'pack-a')

    const rows = await state.db.list('daily_practice_items') as DailyPracticeProgress[]
    const byId = new Map(rows.map((row) => [row.itemId, row]))
    expect([...byId.keys()].sort()).toEqual(['pack-a-new', 'pack-a-old', 'pack-a-pending', 'pack-b-keep'])
    expect(byId.get('pack-a-old')?.intervalDays).toBe(6)
    expect(byId.get('pack-a-new')?.intervalDays).toBe(2)
    expect(byId.get('pack-a-pending')?.intervalDays).toBe(9)
    expect(byId.get('pack-b-keep')?.intervalDays).toBe(4)
  })

  it('never deletes local items when called with explicit itemIds (partial pull)', async () => {
    await state.db.putMany('daily_practice_items', [
      makeProgress('item-a', { intervalDays: 1 }),
      makeProgress('item-b', { intervalDays: 4 }),
    ])
    state.progressApi.mockResolvedValue({ items: [] })

    expect(await pullRemoteDailyProgress(['item-a'])).toBe(true)
    expect(state.progressApi).toHaveBeenCalledWith(['item-a'])

    const rows = await state.db.list('daily_practice_items') as DailyPracticeProgress[]
    expect(rows.map((row) => row.itemId).sort()).toEqual(['item-a', 'item-b'])
  })

  it.each([null, {}, { items: null }, { items: 'bad' }])(
    'returns false and leaves local items intact when payload is invalid (%o)',
    async (payload) => {
      await state.db.put('daily_practice_items', makeProgress('keep-me', { intervalDays: 7 }))
      state.progressApi.mockResolvedValue(payload)

      expect(await pullRemoteDailyProgress()).toBe(false)
      expect(state.warn).toHaveBeenCalledTimes(1)

      const rows = await state.db.list('daily_practice_items') as DailyPracticeProgress[]
      expect(rows.map((row) => [row.itemId, row.intervalDays])).toEqual([['keep-me', 7]])
    },
  )

  it('returns false, warns, and keeps local items when request rejects', async () => {
    await state.db.put('daily_practice_items', makeProgress('keep-me'))
    state.progressApi.mockRejectedValue(new Error('network down'))

    expect(await pullRemoteDailyProgress()).toBe(false)
    expect(state.warn).toHaveBeenCalledTimes(1)

    const rows = await state.db.list('daily_practice_items') as DailyPracticeProgress[]
    expect(rows.map((row) => row.itemId)).toEqual(['keep-me'])
  })

  it('protects items created during in-flight request (pendingAfter) and items synced concurrently by syncAdHocRun (pendingBefore)', async () => {
    await state.db.put('daily_practice_items', makeProgress('concurrent-synced', { intervalDays: 2 }))
    await state.db.put('daily_practice_attempts', makeAttempt('concurrent-synced', 'pending'))

    state.progressApi.mockImplementation(async () => {
      // 模拟请求进行中：syncAdHocRun 完成直推并把 concurrent-synced 标为 synced 且写入较新进度
      await state.db.put('daily_practice_items', makeProgress('concurrent-synced', { intervalDays: 12 }))
      await state.db.put('daily_practice_attempts', makeAttempt('concurrent-synced', 'synced'))

      // 模拟请求进行中：用户在本地新答了一题（先 attempt 后 item）
      await state.db.put('daily_practice_attempts', makeAttempt('created-midflight', 'pending'))
      await state.db.put('daily_practice_items', makeProgress('created-midflight', { intervalDays: 4 }))

      // 远端快照较旧：不包含 created-midflight，且对 concurrent-synced 返回旧值
      return {
        items: [makeProgress('concurrent-synced', { intervalDays: 1 })],
      }
    })

    expect(await pullRemoteDailyProgress()).toBe(true)
    const rows = await state.db.list('daily_practice_items') as DailyPracticeProgress[]
    const byId = new Map(rows.map((row) => [row.itemId, row]))
    expect([...byId.keys()].sort()).toEqual(['concurrent-synced', 'created-midflight'])
    expect(byId.get('concurrent-synced')?.intervalDays).toBe(12)
    expect(byId.get('created-midflight')?.intervalDays).toBe(4)
  })

  it('protects an item written between localDb.list and the second pending scan', async () => {
    await state.db.put('daily_practice_items', makeProgress('stale-item'))
    state.progressApi.mockResolvedValue({ items: [] })

    const originalList = state.db.list.bind(state.db)
    state.db.list = async (table: string) => {
      const rows = await originalList(table)
      if (table === 'daily_practice_items') {
        const raced = makeProgress('raced-item', { intervalDays: 5 })
        await state.db.put('daily_practice_attempts', makeAttempt('raced-item', 'pending'))
        await state.db.put('daily_practice_items', raced)
        return [...rows, raced]
      }
      return rows
    }

    expect(await pullRemoteDailyProgress()).toBe(true)
    const rows = await originalList('daily_practice_items') as DailyPracticeProgress[]
    expect(rows.map((row) => row.itemId)).toEqual(['raced-item'])
  })
})

describe('dailyPracticeRepository.completeAdHocItem', () => {
  it('writes pending attempt before daily_practice_items to preserve journal-first ordering', async () => {
    const writes: Array<{ table: string; syncStatus?: string }> = []
    const originalPut = state.db.put.bind(state.db)
    state.db.put = async (table: string, value: any) => {
      writes.push({ table, syncStatus: value?.syncStatus })
      return originalPut(table, value)
    }

    const candidate: DailyPracticeCandidate = {
      itemId: 'item-adhoc',
      packId: 'pack-1',
      packTitle: 'Pack 1',
      topicId: 'topic-1',
      topicTitle: 'Topic 1',
      type: 'chunk',
      item: {},
      prompt: {},
      promptIndex: 0,
      label: 'take off',
      displayLabel: 'take off',
      headerContent: 'take off',
    }

    await dailyPracticeRepository.completeAdHocItem(candidate, 'strong', '2026-12-18')

    expect(writes).toEqual([
      { table: 'daily_practice_attempts', syncStatus: 'pending' },
      { table: 'daily_practice_items', syncStatus: undefined },
    ])
  })
})

describe('dailyPracticeRepository.applySrsRatingOnce', () => {
  const step: ScheduledDailyPracticeItem = {
    itemId: 'item-review-1',
    packId: 'pack-1',
    packTitle: 'Pack 1',
    topicId: 'topic-1',
    topicTitle: 'Topic 1',
    type: 'chunk',
    item: {},
    prompt: {},
    promptIndex: 0,
    label: 'take off',
    displayLabel: 'take off',
    headerContent: 'take off',
    scheduleStatus: 'review',
    progress: makeProgress('item-review-1', {
      reviewCount: 2,
      lapseCount: 0,
      intervalDays: 6,
      easeFactor: 2.5,
      dueDate: '2026-12-19',
    }),
  }

  async function seedReviewRun() {
    const run: StoredDailyPracticeRun = {
      id: 'run-review',
      date: '2026-12-19',
      scope: 'single',
      mode: 'review',
      dailyPracticeGoal: 10,
      reviewBatchSize: 10,
      configFingerprint: 'test',
      packIds: ['pack-1'],
      packIdsKey: 'pack-1',
      scheduledItemIds: [step.itemId],
      attemptedItemIds: [],
      unresolvedItemIds: [],
      srsAppliedItemIds: [],
      initialRecallResults: {},
      continuationResults: {},
      remediationResults: {},
      attemptHistory: [],
      createdAt: '2026-12-19T00:00:00.000Z',
      updatedAt: '2026-12-19T00:00:00.000Z',
      syncStatus: 'pending',
      submissionStatus: 'dirty',
      activityMarked: false,
    }
    await state.db.put('daily_practice_runs', run)
    await state.db.put('daily_practice_items', step.progress)
  }

  it('writes lapseCount and next dueDate when a review answer fails', async () => {
    await seedReviewRun()

    const result = await dailyPracticeRepository.applySrsRatingOnce({
      runId: 'run-review',
      step,
      rating: 'again',
      targetDate: '2026-12-19',
    })

    expect(result.applied).toBe(true)
    expect(result.progress).toMatchObject({
      itemId: 'item-review-1',
      lastScore: 'miss',
      lapseCount: 1,
      reviewCount: 0,
      intervalDays: 1,
      dueDate: '2026-12-20',
      status: 'learning',
    })
    expect(await state.db.get('daily_practice_items', 'item-review-1')).toMatchObject({
      lapseCount: 1,
      dueDate: '2026-12-20',
    })
    expect(await state.db.get('daily_practice_runs', 'run-review')).toMatchObject({
      srsAppliedItemIds: ['item-review-1'],
    })
  })

  it('does not apply the same review rating twice for one run item', async () => {
    await seedReviewRun()
    await dailyPracticeRepository.applySrsRatingOnce({
      runId: 'run-review',
      step,
      rating: 'again',
      targetDate: '2026-12-19',
    })

    const second = await dailyPracticeRepository.applySrsRatingOnce({
      runId: 'run-review',
      step,
      rating: 'easy',
      targetDate: '2026-12-19',
    })

    expect(second.applied).toBe(false)
    expect(await state.db.get('daily_practice_items', 'item-review-1')).toMatchObject({
      lapseCount: 1,
      dueDate: '2026-12-20',
      lastScore: 'miss',
    })
  })
})
