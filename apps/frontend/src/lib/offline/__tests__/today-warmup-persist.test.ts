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
  return { db: null as any }
})

vi.mock('../unified-storage', () => ({
  localDb: new Proxy({}, { get: (_, key) => state.db[key] }),
}))
vi.mock('@/features/practice/api/english-practice-api', () => ({
  dailyPracticeApi: { progress: vi.fn(), currentRun: vi.fn(), complete: vi.fn() },
  practiceApi: {},
  practiceAiApi: {},
}))
vi.mock('../logger', () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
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

import { dailyPracticeRepository, type DailyPracticePlan } from '../daily-practice.repository'
import { practiceRepository } from '../practice.repository'

const localRecordId = 'today-warmup:run-review'
const plan = {
  runId: 'run-review',
  date: '2026-12-19',
  scope: 'single',
  mode: 'review',
  dailyGoal: 10,
  reviewBatchSize: 10,
  configFingerprint: 'test',
  availableReviewCount: 1,
  practicePoolCount: 0,
  units: [],
  scheduledItemIds: ['item-review-1'],
  topicStats: [{
    topicId: 'topic-1',
    topicTitle: 'Topic 1',
    packId: 'pack-1',
    packTitle: 'Pack 1',
    activeChunksCount: 0,
    vocabCount: 1,
    chunkCount: 0,
    patternCount: 0,
    suggestedDurationSec: 30,
    difficulty: 'easy',
    totalCount: 1,
    todayNewCount: 0,
    todayReviewCount: 1,
    overdueCount: 0,
    doneTodayCount: 0,
    scheduledTodayCount: 1,
    masteredCount: 0,
    practicedCount: 0,
    topicWarmupProgress: 0,
    status: 'review',
  }],
  steps: [{
    itemId: 'item-review-1',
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
    scheduleStatus: 'review',
    progress: {
      id: 'item-review-1',
      itemId: 'item-review-1',
      packId: 'pack-1',
      topicId: 'topic-1',
      type: 'sentence_decomposition',
      status: 'review',
      dueDate: '2026-12-19',
      bestScore: 'ok',
      bestScoreRank: 2,
      lastScore: 'ok',
      lastScoreRank: 2,
      attempts: 1,
      correctCount: 1,
      reviewCount: 1,
      lapseCount: 0,
      intervalDays: 1,
      easeFactor: 2.5,
      updatedAt: '2026-12-18T00:00:00.000Z',
    },
  }],
} as DailyPracticePlan

function completedRecord(overrides: Record<string, unknown> = {}) {
  return {
    stepId: 'item-review-1',
    stepType: 'sentence_decomposition',
    zh: '你好',
    answer: 'Hello',
    userAnswer: '{"0":"user-recording://a","1":"user-recording://b"}',
    passed: true,
    feedback: '',
    score: 'strong' as const,
    practiceCount: 1,
    ...overrides,
  }
}

beforeEach(async () => {
  state.db = (await statisticsDb()).store
})

describe('today review persist effect contract', () => {
  it('keeps a completed review answer when a stale draft persist arrives later', async () => {
    await dailyPracticeRepository.persistTodayWarmup(plan, [completedRecord()], localRecordId)
    await dailyPracticeRepository.persistTodayWarmup(plan, [{
      ...completedRecord(),
      draft: true,
      passed: false,
      userAnswer: '{"0":"user-recording://a"}',
      practiceCount: undefined,
      score: undefined,
    }], localRecordId)

    const local = await practiceRepository.getLocalWarmupRecord(localRecordId) as any
    expect(local.items[0]).toMatchObject({
      passed: true,
      practiceCount: 1,
      userAnswer: '{"0":"user-recording://a","1":"user-recording://b"}',
    })
    expect(local.items[0].draft).not.toBe(true)
  })

  it('does not re-dirty an already synced review record when persist sees the same items', async () => {
    await dailyPracticeRepository.persistTodayWarmup(plan, [completedRecord()], localRecordId)
    await practiceRepository.markWarmupRecordSynced(localRecordId, 'remote-review-1')

    await dailyPracticeRepository.persistTodayWarmup(plan, [completedRecord()], localRecordId)

    const local = await practiceRepository.getLocalWarmupRecord(localRecordId) as any
    expect(local.syncStatus).toBe('synced')
    expect(local.remoteId).toBe('remote-review-1')
  })

  it('re-enqueues a review snapshot when late pronunciation scores change the saved answer', async () => {
    await state.db.put('daily_practice_runs', {
      id: 'run-review',
      date: '2026-12-19',
      scope: 'single',
      mode: 'review',
      packIds: ['pack-1'],
      scheduledItemIds: ['item-review-1'],
      attemptedItemIds: ['item-review-1'],
      unresolvedItemIds: [],
      srsAppliedItemIds: ['item-review-1'],
      initialRecallResults: {},
      continuationResults: {},
      remediationResults: {},
      attemptHistory: [],
      submissionStatus: 'dirty',
      syncStatus: 'pending',
      incrementalSyncReady: true,
      syncedHistoryEventIds: [],
    })
    await dailyPracticeRepository.persistTodayWarmup(plan, [completedRecord()], localRecordId)
    await dailyPracticeRepository.syncRunSnapshot('run-review')
    await practiceRepository.markWarmupRecordSynced(localRecordId, 'remote-review-1')
    const first = await state.db.get('outbox', 'daily-practice:run-review') as any
    await state.db.put('outbox', { ...first, status: 'synced' })

    await dailyPracticeRepository.persistTodayWarmup(plan, [completedRecord({
      levelScores: { 0: { prob: 0.91, words: [{ text: 'Hello', prob: 0.91, start: 0, end: 0.4 }] } },
    })], localRecordId)
    await dailyPracticeRepository.syncRunSnapshot('run-review')

    const queued = await state.db.get('outbox', 'daily-practice:run-review') as any
    expect(queued.status).toBe('pending')
    expect(queued.payload.warmupRecord.items[0].levelScores[0].prob).toBe(0.91)
    expect((await practiceRepository.getLocalWarmupRecord(localRecordId) as any).syncStatus).toBe('pending')
  })
})
