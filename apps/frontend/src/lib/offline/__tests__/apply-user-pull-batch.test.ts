import { beforeEach, describe, expect, it, vi } from 'vitest'
import { statisticsDb } from './statistics-sqlite.fixture'

const state = vi.hoisted(() => ({
  db: null as any,
  pin: vi.fn(async () => undefined),
  unpin: vi.fn(async () => undefined),
  memory: new Map<string, string>(),
}))

vi.hoisted(() => {
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => state.memory.get(key) ?? null,
      setItem: (key: string, value: string) => { state.memory.set(key, String(value)) },
      removeItem: (key: string) => { state.memory.delete(key) },
      clear: () => { state.memory.clear() },
    },
  })
})

vi.mock('../unified-storage', () => ({
  localDb: new Proxy({}, { get: (_, key) => state.db[key] }),
}))
vi.mock('@/providers/auth-session', () => ({
  getCurrentSessionSnapshot: () => ({ user: { id: 'user-a' } }),
}))
vi.mock('../favorite-audio-pin.service', () => ({
  favoriteAudioPinService: {
    pinExpressionAudio: (...args: unknown[]) => state.pin(...args),
    unpinExpressionAudio: (...args: unknown[]) => state.unpin(...args),
  },
}))
vi.mock('../learning-statistics.repository', () => ({
  learningStatisticsRepository: { saveRemoteRuns: vi.fn(async () => undefined) },
}))
vi.mock('../daily-practice.repository', () => ({
  dailyPracticeRepository: {},
  pullRemoteDailyProgress: vi.fn(async () => true),
  restoreRemoteDailyPracticeRun: vi.fn(async () => undefined),
}))
vi.mock('../check-in.repository', () => ({
  checkInRepository: { pause: vi.fn(), resume: vi.fn() },
  subscribeCheckInsChanged: vi.fn(() => () => undefined),
}))
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }))
vi.mock('@/stores/practice-activity.store', () => ({
  flushPracticeActivityRecords: vi.fn(async () => undefined),
}))
vi.mock('@/stores/learning.store', () => ({
  useLearningStore: {
    getState: () => ({ checkPackUpdates: vi.fn(async () => undefined), resetUserState: vi.fn() }),
  },
}))
vi.mock('@/lib/native/learning-reminder', () => ({
  refreshLearningBadgeFromTodayRun: vi.fn(async () => undefined),
}))
vi.mock('@/stores/offline-sync.store', () => ({
  useOfflineSyncStore: {
    getState: () => ({
      begin: () => 'log-1',
      finish: vi.fn(),
      setRestoreProgress: vi.fn(),
    }),
  },
}))

import { applyUserPullChanges } from '../offline-sync.service'

beforeEach(async () => {
  state.db = (await statisticsDb()).store
  state.pin.mockClear()
  state.unpin.mockClear()
  state.memory.clear()
})

describe('applyUserPullChanges batch paths', () => {
  it('upserts progress and topics in bulk and last-write wins on same scene id', async () => {
    await applyUserPullChanges({
      sceneProgresses: [
        { id: 'sp1', sceneId: 'scene-1', readiness: 1, mastery: 1, updatedAt: '2026-01-01' },
        { id: 'sp2', sceneId: 'scene-1', readiness: 9, mastery: 9, updatedAt: '2026-01-02' },
      ],
      chunkProgresses: [
        { id: 'cp1', chunkId: 'chunk-1', status: 'learning', updatedAt: '2026-01-01' },
      ],
      topicSessions: [
        {
          id: 'ts1',
          topicId: 'topic-1',
          sceneId: 'scene-1',
          status: 'done',
          updatedAt: '2026-01-01',
          submissions: [
            { id: 'sub1', revision: 1, status: 'ok', response: { a: 1 } },
            { id: 'sub2', revision: 2, status: 'ok', response: { b: 2 } },
          ],
        },
      ],
    }, {})

    expect(await state.db.get('user_progress', 'scene:scene-1')).toMatchObject({
      remoteId: 'sp2',
      readiness: 9,
      mastery: 9,
    })
    expect(await state.db.get('user_progress', 'chunk:chunk-1')).toMatchObject({
      remoteId: 'cp1',
      status: 'learning',
    })
    expect(await state.db.list('topic_sessions')).toHaveLength(1)
    expect(await state.db.list('topic_submissions')).toHaveLength(2)
  })

  it('deletes user_progress by remote_id and by id fallback', async () => {
    await state.db.putMany('user_progress', [
      { id: 'scene:s1', type: 'scene', remoteId: 'remote-s1', sceneId: 's1', syncStatus: 'synced' },
      { id: 'legacy-id', type: 'scene', remoteId: 'other', sceneId: 'legacy', syncStatus: 'synced' },
    ])

    await applyUserPullChanges({}, {
      sceneProgresses: ['remote-s1', 'legacy-id'],
    })

    expect(await state.db.list('user_progress')).toEqual([])
  })

  it('does not delete expression when a pending notebook item still references it', async () => {
    await state.db.put('expression_entries', {
      id: 'word:hello',
      kind: 'word',
      type: 'word',
      original: 'hello',
      remoteId: 'expr-1',
      syncStatus: 'synced',
      createdAt: '2026-01-01',
      updatedAt: '2026-01-01',
    })
    await state.db.put('learning_notebook_items', {
      id: 'item-pending',
      notebookId: 'book',
      expressionEntryId: 'word:hello',
      remoteId: 'ni-1',
      syncStatus: 'pending',
    })
    await state.db.put('outbox', {
      id: 'ob-1',
      entityType: 'notebook_item',
      entityId: 'item-pending',
      status: 'pending',
      payload: {},
    })

    await applyUserPullChanges({}, { expressionItems: ['expr-1'] })

    expect(await state.db.get('expression_entries', 'word:hello')).not.toBeNull()
  })

  it('writes checkpoint with notebook rows in the same commit', async () => {
    const commit = vi.spyOn(state.db, 'commitLocalWrites')
    await applyUserPullChanges(
      {
        learningNotebooks: [
          { id: 'nb-remote', kind: 'custom', name: '自定义', updatedAt: '2026-01-01', version: 1 },
        ],
        expressionItems: [
          { id: 'expr-1', type: 'word', word: 'alpha', meaning: 'α', createdAt: '2026-01-01', updatedAt: '2026-01-01' },
        ],
        learningNotebookItems: [
          {
            id: 'ni-1',
            notebookId: 'nb-remote',
            expressionItemId: 'expr-1',
            expressionItem: { id: 'expr-1', type: 'word', word: 'alpha', meaning: 'α', createdAt: '2026-01-01', updatedAt: '2026-01-01' },
            updatedAt: '2026-01-01',
            version: 1,
          },
        ],
      },
      {},
      { id: 'sync:user:user-a:cursor', value: JSON.stringify({ expressionItems: 'cursor-1' }) },
    )

    expect(commit).toHaveBeenCalled()
    const writes = commit.mock.calls[0]?.[0] as Array<{ table: string; value?: any; deleteId?: string }>
    expect(writes.some((w) => w.table === 'kv' && w.value?.id === 'sync:user:user-a:cursor')).toBe(true)
    expect(writes.some((w) => w.table === 'learning_notebooks')).toBe(true)
    expect(writes.some((w) => w.table === 'learning_notebook_items')).toBe(true)
    expect(await state.db.get('kv', 'sync:user:user-a:cursor')).toMatchObject({
      value: JSON.stringify({ expressionItems: 'cursor-1' }),
    })
    expect(await state.db.get('expression_entries', 'word:alpha')).not.toBeNull()
  })

  it('throws when notebook item misses expression dependency', async () => {
    await expect(applyUserPullChanges({
      learningNotebookItems: [
        { id: 'ni-1', notebookId: 'nb-1', expressionItemId: 'missing' },
      ],
    }, {})).rejects.toThrow(/Missing notebook expression dependency/)
  })

  it('restores guided warmup records onto the local guided-warmup key', async () => {
    await state.db.put('warmup_records', {
      id: 'guided-warmup:topic-1:1:records',
      clientRunId: 'guided:topic-1:2026-12-19',
      topicId: 'topic-1',
      items: [{ stepId: 's1', userAnswer: 'local-new' }],
      syncStatus: 'synced',
      createdAt: '2026-12-19T00:00:00.000Z',
      updatedAt: '2026-12-19T00:00:00.000Z',
    })

    await applyUserPullChanges({
      practiceWarmupRecords: [{
        id: 'remote-guided-1',
        clientRunId: 'guided:topic-1:2026-12-19',
        topicId: 'topic-1',
        packId: 'pack-1',
        items: [{ stepId: 's1', userAnswer: 'remote' }],
        createdAt: '2026-12-19T01:00:00.000Z',
        updatedAt: '2026-12-19T01:00:00.000Z',
      }],
    }, {})

    expect(await state.db.get('warmup_records', 'today-warmup:guided:topic-1:2026-12-19')).toBeNull()
    expect(await state.db.get('warmup_records', 'guided-warmup:topic-1:1:records')).toMatchObject({
      remoteId: 'remote-guided-1',
      clientRunId: 'guided:topic-1:2026-12-19',
      items: [{ stepId: 's1', userAnswer: 'remote' }],
      syncStatus: 'synced',
    })
  })

  it('does not overwrite a pending guided warmup record during pull', async () => {
    await state.db.put('warmup_records', {
      id: 'guided-warmup:topic-1:1:records',
      clientRunId: 'guided:topic-1:2026-12-19',
      topicId: 'topic-1',
      items: [{ stepId: 's1', userAnswer: 'still-pending' }],
      syncStatus: 'pending',
      createdAt: '2026-12-19T00:00:00.000Z',
      updatedAt: '2026-12-19T02:00:00.000Z',
    })

    await applyUserPullChanges({
      practiceWarmupRecords: [{
        id: 'remote-guided-1',
        clientRunId: 'guided:topic-1:2026-12-19',
        topicId: 'topic-1',
        items: [{ stepId: 's1', userAnswer: 'stale-remote' }],
        createdAt: '2026-12-19T01:00:00.000Z',
        updatedAt: '2026-12-19T01:00:00.000Z',
      }],
    }, {})

    expect(await state.db.get('warmup_records', 'guided-warmup:topic-1:1:records')).toMatchObject({
      items: [{ stepId: 's1', userAnswer: 'still-pending' }],
      syncStatus: 'pending',
    })
  })

  it('does not reuse a today-warmup row just because the remoteId matches', async () => {
    await state.db.put('warmup_records', {
      id: 'today-warmup:run-review',
      remoteId: 'remote-guided-1',
      clientRunId: 'run-review',
      topicId: 'topic-1',
      items: [{ stepId: 's1', userAnswer: 'today-answer' }],
      syncStatus: 'synced',
      createdAt: '2026-12-19T00:00:00.000Z',
      updatedAt: '2026-12-19T00:00:00.000Z',
    })

    await applyUserPullChanges({
      practiceWarmupRecords: [{
        id: 'remote-guided-1',
        clientRunId: 'guided:topic-1:2026-12-19',
        topicId: 'topic-1',
        items: [{ stepId: 's1', userAnswer: 'guided-answer' }],
        createdAt: '2026-12-19T01:00:00.000Z',
        updatedAt: '2026-12-19T01:00:00.000Z',
      }],
    }, {})

    expect(await state.db.get('warmup_records', 'today-warmup:run-review')).toMatchObject({
      items: [{ stepId: 's1', userAnswer: 'today-answer' }],
    })
    expect(await state.db.get('warmup_records', 'remote-warmup:remote-guided-1')).toMatchObject({
      items: [{ stepId: 's1', userAnswer: 'guided-answer' }],
      clientRunId: 'guided:topic-1:2026-12-19',
    })
  })

  it('does not persist checkpoint when commit fails after content writes', async () => {
    const commit = vi.spyOn(state.db, 'commitLocalWrites').mockRejectedValueOnce(new Error('disk busy'))
    await expect(applyUserPullChanges(
      {
        expressionItems: [
          { id: 'expr-x', type: 'word', word: 'zeta', meaning: 'ζ', createdAt: '2026-01-01', updatedAt: '2026-01-01' },
        ],
      },
      {},
      { id: 'sync:user:user-a:cursor', value: JSON.stringify({ expressionItems: 'c1' }) },
    )).rejects.toThrow(/disk busy/)

    expect(commit).toHaveBeenCalled()
    expect(await state.db.get('kv', 'sync:user:user-a:cursor')).toBeNull()
    // Expression may already be written (data-before-cursor); replay is safe.
    expect(await state.db.get('expression_entries', 'word:zeta')).not.toBeNull()
  })
})
