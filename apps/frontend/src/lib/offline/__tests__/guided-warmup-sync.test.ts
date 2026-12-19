import { beforeEach, describe, expect, it, vi } from 'vitest'
import { localDateKey } from '@/lib/date/calendar-date'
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
    completeApi: vi.fn(),
  }
})

vi.mock('../unified-storage', () => ({
  localDb: new Proxy({}, { get: (_, key) => state.db[key] }),
}))
vi.mock('@/features/practice/api/english-practice-api', () => ({
  dailyPracticeApi: {
    progress: vi.fn(),
    currentRun: vi.fn(),
    complete: (...args: unknown[]) => state.completeApi(...args),
  },
  practiceApi: {},
  practiceAiApi: {},
}))
vi.mock('../logger', () => ({
  createLogger: () => ({
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  }),
}))
vi.mock('@/lib/native/learning-reminder', () => ({
  refreshLearningBadgeFromTodayRun: vi.fn(async () => undefined),
  cancelTodayLearningReminder: vi.fn(async () => undefined),
  rescheduleLearningReminder: vi.fn(async () => undefined),
}))
vi.mock('@/stores/preferences.store', () => ({
  usePreferencesStore: { getState: () => ({ dailyPracticeGoal: 10, reviewBatchSize: 10, dailyPracticeMixedPacks: false }) },
}))
vi.mock('../user-recordings', () => ({
  prepareRecordingPayload: vi.fn(async (payload: unknown) => payload),
}))
vi.mock('../learning-pack.service', () => ({
  learningPackService: { listInstalled: vi.fn(async () => []) },
}))

import { dailyPracticeRepository, type DailyPracticeCandidate } from '../daily-practice.repository'
import { practiceRepository } from '../practice.repository'
import { syncOutbox } from '../sync-outbox'

const candidate: DailyPracticeCandidate = {
  itemId: 'item-guided-1',
  packId: 'pack-1',
  packTitle: 'Pack 1',
  topicId: 'topic-1',
  topicTitle: 'Topic 1',
  type: 'sentence_decomposition',
  item: {},
  prompt: {},
  promptIndex: 0,
  label: '拆解',
  displayLabel: '句子拆解',
  headerContent: 'Hello',
}

const localRecordId = 'guided-warmup:topic-1:1:records'

function record(overrides: Record<string, unknown> = {}) {
  return {
    stepId: 'item-guided-1',
    stepType: 'sentence_decomposition',
    zh: '你好',
    answer: 'Hello',
    userAnswer: '{"0":"user-recording://a"}',
    passed: true,
    feedback: '',
    score: 'strong' as const,
    correction: '[]',
    levelAudios: { 0: 'user-recording://a' },
    ...overrides,
  }
}

beforeEach(async () => {
  state.db = (await statisticsDb()).store
  state.completeApi.mockReset()
})

describe('guided warmup incremental sync', () => {
  it('enqueues a guided snapshot after one answered item without calling complete', async () => {
    await dailyPracticeRepository.completeAdHocItem(candidate, 'strong')
    const result = await dailyPracticeRepository.syncAdHocRun({
      packId: 'pack-1',
      topicId: 'topic-1',
      topicTitle: 'Topic 1',
      itemIds: [candidate.itemId],
      records: [record()],
      clientRunKey: 'topic-1',
      localWarmupRecordId: localRecordId,
    })

    const clientRunId = `guided:topic-1:${localDateKey()}`
    expect(result).toMatchObject({ skipped: false, enqueued: true, clientRunId })
    expect(state.completeApi).not.toHaveBeenCalled()

    const queued = await state.db.get('outbox', `daily-practice:${clientRunId}`) as any
    expect(queued.entityId).toBe(clientRunId)
    expect(queued.payload.run.clientRunId).toBe(clientRunId)
    expect(queued.payload.localWarmupRecordId).toBe(localRecordId)
    expect(queued.payload.warmupRecord.items[0].userAnswer).toBe('{"0":"user-recording://a"}')
    expect(queued.payload.attempts).toHaveLength(1)

    const local = await state.db.get('warmup_records', localRecordId) as any
    expect(local.syncStatus).toBe('pending')
    expect(local.clientRunId).toBe(clientRunId)
  })

  it('re-enqueues late sentence decomposition scores onto the same guided snapshot', async () => {
    await dailyPracticeRepository.completeAdHocItem(candidate, 'strong')
    await dailyPracticeRepository.syncAdHocRun({
      packId: 'pack-1',
      topicId: 'topic-1',
      topicTitle: 'Topic 1',
      itemIds: [candidate.itemId],
      records: [record()],
      localWarmupRecordId: localRecordId,
    })

    await dailyPracticeRepository.syncAdHocRun({
      packId: 'pack-1',
      topicId: 'topic-1',
      topicTitle: 'Topic 1',
      itemIds: [candidate.itemId],
      records: [record({
        levelScores: { 0: { prob: 0.91, words: [{ text: 'Hello', prob: 0.91, start: 0, end: 0.4 }] } },
      })],
      localWarmupRecordId: localRecordId,
    })

    const clientRunId = `guided:topic-1:${localDateKey()}`
    const queued = await state.db.get('outbox', `daily-practice:${clientRunId}`) as any
    expect(queued.payload.warmupRecord.items[0].levelScores[0].prob).toBe(0.91)
    expect((await state.db.list('outbox') as any[]).filter((item) => item.entityType === 'daily_practice')).toHaveLength(1)
  })

  it('skips catch-up after the local record and attempts are already synced', async () => {
    await dailyPracticeRepository.completeAdHocItem(candidate, 'strong')
    await dailyPracticeRepository.syncAdHocRun({
      packId: 'pack-1',
      topicId: 'topic-1',
      topicTitle: 'Topic 1',
      itemIds: [candidate.itemId],
      records: [record()],
      localWarmupRecordId: localRecordId,
    })

    const clientRunId = `guided:topic-1:${localDateKey()}`
    const queued = await state.db.get('outbox', `daily-practice:${clientRunId}`) as any
    await practiceRepository.markWarmupRecordSynced(localRecordId, 'remote-warmup-1')
    const attempts = await state.db.list('daily_practice_attempts') as any[]
    await Promise.all(attempts.map((attempt) => state.db.put('daily_practice_attempts', { ...attempt, syncStatus: 'synced' })))
    await syncOutbox.markSynced(queued.id, queued)

    const result = await dailyPracticeRepository.syncAdHocRun({
      packId: 'pack-1',
      topicId: 'topic-1',
      topicTitle: 'Topic 1',
      itemIds: [candidate.itemId],
      records: [record()],
      localWarmupRecordId: localRecordId,
    })

    expect(result).toMatchObject({ skipped: true, enqueued: false, clientRunId })
    expect((await state.db.get('outbox', queued.id) as any).status).toBe('synced')
    expect((await state.db.get('warmup_records', localRecordId) as any).syncStatus).toBe('synced')
  })

  it('marks the guided local record synced after flush acknowledgement', async () => {
    await dailyPracticeRepository.syncAdHocRun({
      packId: 'pack-1',
      topicId: 'topic-1',
      topicTitle: 'Topic 1',
      itemIds: [candidate.itemId],
      records: [record({ passed: false, score: 'miss' })],
      localWarmupRecordId: localRecordId,
    })

    const clientRunId = `guided:topic-1:${localDateKey()}`
    const queued = await state.db.get('outbox', `daily-practice:${clientRunId}`) as any
    expect(queued.payload.attempts).toHaveLength(0)
    await practiceRepository.markWarmupRecordSynced(queued.payload.localWarmupRecordId, 'remote-warmup-2')
    await syncOutbox.markSynced(queued.id, queued)

    const local = await state.db.get('warmup_records', localRecordId) as any
    expect(local.syncStatus).toBe('synced')
    expect(local.remoteId).toBe('remote-warmup-2')
  })

  it('counts guided activity once per run even after late score re-enqueue', async () => {
    await dailyPracticeRepository.completeAdHocItem(candidate, 'strong', undefined, `guided:topic-1:${localDateKey()}`)
    await dailyPracticeRepository.syncAdHocRun({
      packId: 'pack-1',
      topicId: 'topic-1',
      topicTitle: 'Topic 1',
      itemIds: [candidate.itemId],
      records: [record()],
      localWarmupRecordId: localRecordId,
    })
    await dailyPracticeRepository.syncAdHocRun({
      packId: 'pack-1',
      topicId: 'topic-1',
      topicTitle: 'Topic 1',
      itemIds: [candidate.itemId],
      records: [record({
        levelScores: { 0: { prob: 0.91, words: [{ text: 'Hello', prob: 0.91, start: 0, end: 0.4 }] } },
      })],
      localWarmupRecordId: localRecordId,
    })

    const activity = await state.db.get('daily_activity', `daily:${localDateKey()}`) as any
    expect(activity.count).toBe(1)
    expect(activity.sources[`guided:topic-1:${localDateKey()}`]).toBe(1)
  })

  it('keeps a completed guided answer when a stale draft persist arrives later', async () => {
    const clientRunId = `guided:topic-1:${localDateKey()}`
    await dailyPracticeRepository.persistGuidedWarmup({
      localWarmupRecordId: localRecordId,
      topicId: 'topic-1',
      topicTitle: 'Topic 1',
      packId: 'pack-1',
      clientRunId,
      records: [record({ practiceCount: 1 })],
    })
    await dailyPracticeRepository.persistGuidedWarmup({
      localWarmupRecordId: localRecordId,
      topicId: 'topic-1',
      topicTitle: 'Topic 1',
      packId: 'pack-1',
      clientRunId,
      records: [record({ draft: true, passed: false, userAnswer: '{"0":"user-recording://a"}', score: undefined, practiceCount: undefined })],
    })

    const local = await state.db.get('warmup_records', localRecordId) as any
    expect(local.items[0]).toMatchObject({
      passed: true,
      userAnswer: '{"0":"user-recording://a"}',
      practiceCount: 1,
    })
    expect(local.items[0].draft).not.toBe(true)
  })

  it('does not attach a pending today-task attempt to the guided snapshot', async () => {
    await state.db.put('daily_practice_attempts', {
      id: 'today-attempt-1',
      clientAttemptId: 'today-attempt-1',
      itemId: candidate.itemId,
      packId: 'pack-1',
      topicId: 'topic-1',
      type: 'sentence_decomposition',
      score: 'miss',
      passed: false,
      practicedAt: `${localDateKey()}T12:00:00.000Z`,
      syncStatus: 'pending',
      runId: 'today-run-1',
      applyStatus: 'applied',
    })
    await dailyPracticeRepository.completeAdHocItem(candidate, 'strong', undefined, `guided:topic-1:${localDateKey()}`)
    await dailyPracticeRepository.syncAdHocRun({
      packId: 'pack-1',
      topicId: 'topic-1',
      topicTitle: 'Topic 1',
      itemIds: [candidate.itemId],
      records: [record()],
      localWarmupRecordId: localRecordId,
    })

    const queued = await state.db.get('outbox', `daily-practice:guided:topic-1:${localDateKey()}`) as any
    expect(queued.payload.attempts.map((attempt: any) => attempt.clientAttemptId)).toEqual([
      expect.stringMatching(/^client_attempt/),
    ])
    expect(queued.payload.attempts.every((attempt: any) => attempt.runId === `guided:topic-1:${localDateKey()}`)).toBe(true)
  })
})
