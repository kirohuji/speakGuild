import { beforeEach, describe, expect, it, vi } from 'vitest'
import { statisticsDb } from './statistics-sqlite.fixture'

const state = vi.hoisted(() => ({
  db: null as any,
  pin: vi.fn(async () => undefined),
  activeNotebookItems: vi.fn(async () => [] as Array<{ expressionEntryId: string; notebookId: string; id: string }>),
}))

vi.mock('../unified-storage', () => ({
  localDb: new Proxy({}, {
    get: (_, key) => {
      if (key === 'activeNotebookItems') return state.activeNotebookItems
      return state.db?.[key]
    },
  }),
}))

vi.mock('../favorite-audio-pin.service', () => ({
  favoriteAudioPinService: {
    pinExpressionAudio: (...args: unknown[]) => state.pin(...args),
    unpinExpressionAudio: vi.fn(async () => undefined),
  },
}))

import { learningContentRepository } from '../learning-content.repository'

beforeEach(async () => {
  state.db = (await statisticsDb()).store
  state.pin.mockClear()
  state.activeNotebookItems.mockClear().mockResolvedValue([])
})

describe('saveRemoteExpressionEntries', () => {
  it('matches serial saveRemoteExpressionEntry for fold/merge/empty semantics', async () => {
    await state.db.put('expression_entries', {
      id: 'word:keep',
      kind: 'word',
      type: 'word',
      original: 'keep',
      chunkText: '本地释义',
      contentSnapshot: { id: 'local', word: 'keep', meaning: '本地释义', examples: [{ en: 'old' }] },
      remoteId: 'old-remote',
      syncStatus: 'synced',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    })

    const fixtures = [
      { id: 'r1', type: 'word', word: 'Good', meaning: '好', createdAt: '2026-02-01T00:00:00.000Z', updatedAt: '2026-02-01T00:00:00.000Z' },
      { id: 'r2', type: 'word', word: 'good', meaning: '更好', description: 'desc', createdAt: '2026-02-02T00:00:00.000Z', updatedAt: '2026-02-02T00:00:00.000Z' },
      { id: 'r3', type: 'word', word: 'keep', contentData: { word: 'keep', meaning: '保留' }, createdAt: '2026-02-03T00:00:00.000Z', updatedAt: '2026-02-03T00:00:00.000Z' },
      { id: 'r4', type: 'word', word: '   ', meaning: 'empty' },
      { id: 'r5', type: 'chunk', chunkText: 'take care', original: '保重', createdAt: '2026-02-04T00:00:00.000Z', updatedAt: '2026-02-04T00:00:00.000Z' },
    ]

    // Serial baseline on a fresh clone of the same seed row.
    const serialDb = (await statisticsDb()).store
    await serialDb.put('expression_entries', {
      id: 'word:keep',
      kind: 'word',
      type: 'word',
      original: 'keep',
      chunkText: '本地释义',
      contentSnapshot: { id: 'local', word: 'keep', meaning: '本地释义', examples: [{ en: 'old' }] },
      remoteId: 'old-remote',
      syncStatus: 'synced',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    })
    const prevDb = state.db
    state.db = serialDb
    const serialMap = new Map<string, any>()
    for (const item of fixtures) {
      serialMap.set(String(item.id), await learningContentRepository.saveRemoteExpressionEntry(item))
    }
    const serialRows = (await serialDb.list('expression_entries')).sort((a: any, b: any) => String(a.id).localeCompare(String(b.id)))

    state.db = prevDb
    const batchMap = await learningContentRepository.saveRemoteExpressionEntries(fixtures)
    const batchRows = (await state.db.list('expression_entries')).sort((a: any, b: any) => String(a.id).localeCompare(String(b.id)))

    expect(batchMap.get('r4')).toBeNull()
    expect(serialMap.get('r4')).toBeNull()
    expect(batchMap.get('r1')?.id).toBe('word:good')
    expect(batchMap.get('r2')?.id).toBe('word:good')
    expect(batchMap.get('r2')?.remoteId).toBe('r2')
    // Serial keeps the earlier returned object for r1 (remoteId still r1), same as batch.
    expect(batchMap.get('r1')?.remoteId).toBe('r1')
    expect(serialMap.get('r1')?.remoteId).toBe('r1')

    expect(batchRows).toEqual(serialRows)
    expect([...batchMap.keys()].sort()).toEqual([...serialMap.keys()].sort())
  })

  it('calls activeNotebookItems once and pins only active entries', async () => {
    state.activeNotebookItems.mockResolvedValue([
      { id: 'ni-1', notebookId: 'book', expressionEntryId: 'word:pinme' },
    ])
    const putMany = vi.spyOn(state.db, 'putMany')

    await learningContentRepository.saveRemoteExpressionEntries([
      { id: 'a', type: 'word', word: 'pinme', meaning: 'a', createdAt: '2026-01-01', updatedAt: '2026-01-01' },
      { id: 'b', type: 'word', word: 'skip', meaning: 'b', createdAt: '2026-01-01', updatedAt: '2026-01-01' },
    ])

    expect(state.activeNotebookItems).toHaveBeenCalledTimes(1)
    expect(putMany).toHaveBeenCalledTimes(1)
    await vi.waitFor(() => expect(state.pin).toHaveBeenCalledTimes(1))
    expect(state.pin.mock.calls[0]?.[0]?.id).toBe('word:pinme')
  })
})
