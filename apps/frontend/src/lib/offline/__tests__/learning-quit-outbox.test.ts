import { beforeEach, describe, expect, it, vi } from 'vitest'
import { statisticsDb } from './statistics-sqlite.fixture'

const state = vi.hoisted(() => ({
  db: null as any,
}))

vi.mock('../unified-storage', () => ({
  localDb: new Proxy({}, { get: (_, key) => state.db[key] }),
}))

vi.mock('@/features/learning/api/learning-api', () => ({
  learningApi: { quitUnit: vi.fn(async () => undefined) },
  isInProgressLearningUnit: () => true,
  isScriptLearningUnit: () => false,
  MAX_CONCURRENT_LEARNING_UNITS: 5,
}))

vi.mock('@/lib/request', () => ({
  ApiRequestError: class ApiRequestError extends Error {},
}))

vi.mock('../learning-pack-read-model', () => ({
  ensurePackProjection: vi.fn(),
  readUnitScene: vi.fn(),
  readUnitShell: vi.fn(),
  readUnitSummary: vi.fn(),
}))

vi.mock('../daily-practice/candidates', () => ({
  buildWarmupPracticeItemIds: vi.fn(() => []),
}))

import { learningRepository } from '../learning.repository'
import { syncOutbox } from '../sync-outbox'

describe('quit learning keeps pending daily_practice outbox', () => {
  beforeEach(async () => {
    state.db = (await statisticsDb()).store
  })

  it('clears local pack progress without discarding unsynced daily_practice snapshots', async () => {
    await state.db.put('daily_practice_items', {
      id: 'item-1',
      itemId: 'item-1',
      packId: 'pack-a',
      bestScoreRank: 2,
    })
    await syncOutbox.enqueue({
      entityType: 'daily_practice',
      entityId: 'run-1',
      operation: 'snapshot',
      payload: { run: { clientRunId: 'run-1', packIds: ['pack-a'] }, attempts: [{ itemId: 'item-1' }] },
    })
    await syncOutbox.enqueue({
      entityType: 'novel_progress',
      entityId: 'pack-a',
      operation: 'update',
      payload: { percentage: 10 },
    })

    await learningRepository.clearPackPracticeProgress('pack-a')

    expect(await state.db.get('daily_practice_items', 'item-1')).toBeNull()
    const pending = await syncOutbox.listPending()
    expect(pending.some((item) => item.entityType === 'daily_practice' && item.entityId === 'run-1')).toBe(true)
    expect(pending.some((item) => item.entityType === 'novel_progress' && item.entityId === 'pack-a')).toBe(false)
  })
})
