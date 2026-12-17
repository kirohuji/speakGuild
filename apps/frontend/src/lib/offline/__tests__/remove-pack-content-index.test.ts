import { beforeEach, describe, expect, it, vi } from 'vitest'
import { statisticsDb } from './statistics-sqlite.fixture'

const state = vi.hoisted(() => ({ db: null as any, afterWrite: 0 }))

vi.mock('../unified-storage', () => ({
  localDb: new Proxy({}, { get: (_, key) => state.db[key] }),
}))

import { learningContentRepository } from '../learning-content.repository'

async function seedContent() {
  await state.db.putMany('offline_vocabularies', [
    { id: 'shared-word', word: 'shared', normalizedText: 'shared', data: { id: 'shared-word', word: 'shared' } },
    { id: 'pack-a-only', word: 'alone', normalizedText: 'alone', data: { id: 'pack-a-only', word: 'alone' } },
  ])
  await state.db.putMany('offline_chunks', [
    { id: 'chunk-a', text: 'chunk a', normalizedText: 'chunk a', data: { id: 'chunk-a', text: 'chunk a' } },
  ])
  await state.db.putMany('offline_patterns', [
    { id: 'pattern-a', pattern: 'pattern a', normalizedText: 'pattern a', data: { id: 'pattern-a', pattern: 'pattern a' } },
  ])
  await state.db.putMany('offline_content_refs', [
    { id: 'vocab:shared-word:pack-a:unit', kind: 'vocab', contentId: 'shared-word', packId: 'pack-a', unitId: 'pack-a', topicId: null, sortOrder: 0 },
    { id: 'vocab:shared-word:pack-b:unit', kind: 'vocab', contentId: 'shared-word', packId: 'pack-b', unitId: 'pack-b', topicId: null, sortOrder: 0 },
    { id: 'vocab:pack-a-only:pack-a:unit', kind: 'vocab', contentId: 'pack-a-only', packId: 'pack-a', unitId: 'pack-a', topicId: null, sortOrder: 1 },
    { id: 'chunk:chunk-a:pack-a:unit', kind: 'chunk', contentId: 'chunk-a', packId: 'pack-a', unitId: 'pack-a', topicId: null, sortOrder: 2 },
    { id: 'pattern:pattern-a:pack-a:unit', kind: 'pattern', contentId: 'pattern-a', packId: 'pack-a', unitId: 'pack-a', topicId: null, sortOrder: 3 },
  ])
}

beforeEach(async () => {
  state.afterWrite = 0
  const fixture = await statisticsDb()
  const base = fixture.store
  state.db = {
    ...base,
    deleteMany: async (store: string, ids: string[]) => {
      state.afterWrite += 1
      return base.deleteMany(store, ids)
    },
    delete: async (store: string, id: string) => {
      throw new Error(`unexpected per-row delete: ${store}:${id}`)
    },
  }
})

describe('removePackContentIndex', () => {
  it('keeps shared content and deletes pack-only orphans via deleteMany', async () => {
    await seedContent()
    await learningContentRepository.removePackContentIndex('pack-a')

    expect(await state.db.get('offline_vocabularies', 'shared-word')).not.toBeNull()
    expect(await state.db.get('offline_vocabularies', 'pack-a-only')).toBeNull()
    expect(await state.db.get('offline_chunks', 'chunk-a')).toBeNull()
    expect(await state.db.get('offline_patterns', 'pattern-a')).toBeNull()
    expect(await state.db.findByIndex('offline_content_refs', 'pack_id', 'pack-a')).toEqual([])
    expect(await state.db.findByIndex('offline_content_refs', 'pack_id', 'pack-b')).toHaveLength(1)
    // one deleteMany call per non-empty content table (vocab/chunk/pattern)
    expect(state.afterWrite).toBe(3)
  })

  it('clears all content when the only owning pack is removed', async () => {
    await state.db.putMany('offline_vocabularies', [
      { id: 'solo', word: 'solo', normalizedText: 'solo', data: { id: 'solo', word: 'solo' } },
    ])
    await state.db.putMany('offline_content_refs', [
      { id: 'vocab:solo:pack-solo:unit', kind: 'vocab', contentId: 'solo', packId: 'pack-solo', unitId: 'pack-solo', topicId: null, sortOrder: 0 },
    ])

    await learningContentRepository.removePackContentIndex('pack-solo')

    expect(await state.db.list('offline_vocabularies')).toEqual([])
    expect(await state.db.list('offline_content_refs')).toEqual([])
  })

  it('is a no-op when the pack has no content refs', async () => {
    await seedContent()
    await learningContentRepository.removePackContentIndex('missing-pack')
    expect(await state.db.list('offline_vocabularies')).toHaveLength(2)
    expect(state.afterWrite).toBe(0)
  })
})
