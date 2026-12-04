import { afterEach, expect, it, vi } from 'vitest'
import { statisticsDb } from '@/lib/offline/__tests__/statistics-sqlite.fixture'

const dependencies = vi.hoisted(() => ({ db: null as any, write: vi.fn() }))
vi.mock('@/lib/offline/unified-storage', () => ({ localDb: new Proxy({}, { get: (_, key) => dependencies.db[key] }) }))
vi.mock('@/providers/auth-session', () => ({ getCurrentSessionSnapshot: () => ({ user: { id: 'owner' } }) }))
vi.mock('@capacitor/filesystem', () => ({
  Directory: { Data: 'DATA' }, Encoding: { UTF8: 'utf8' }, Filesystem: { writeFile: dependencies.write },
}))
vi.mock('@/lib/offline/favorite-audio-pin.service', () => ({
  favoriteAudioPinService: { pinMany: vi.fn(async () => undefined) },
}))

import { buildSessionManifest } from '../build-session-manifest'
import { learningNotebookRepository } from '@/lib/offline/learning-notebook.repository'

afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks() })

it('exports every SQLite page through the real repository and installed-pack hydration without network or extraction', async () => {
  const fixture = await statisticsDb()
  dependencies.db = fixture.store
  const fetch = vi.fn(() => { throw new Error('Offline manifest export must not fetch') })
  vi.stubGlobal('fetch', fetch)
  try {
    await fixture.store.put('learning_notebooks', { id: 'book', name: 'Offline book' })
    const entries = Array.from({ length: 505 }, (_, i) => ({
      id: 'word:' + String(i).padStart(4, '0'), kind: 'word', type: 'word', original: 'word' + i,
      sourceId: 'vocab-' + i, contentSnapshot: { word: 'word' + i, audioUsUrl: 'https://old.example.test/' + i + '.mp3' },
    }))
    await fixture.store.putMany('expression_entries', entries)
    await fixture.store.putMany('learning_notebook_items', entries.map((entry, i) => ({
      id: 'item:' + String(i).padStart(4, '0'), notebookId: 'book', expressionEntryId: entry.id,
      masteryStatus: 'learning', createdAt: '2026-12-01T00:00:00Z',
    })))
    await fixture.store.put('offline_vocabularies', {
      id: 'vocab-0', word: 'word0', normalizedText: 'word0', meaning: 'From installed pack',
      audioUsUrl: 'asset://word-us', examples: [{ en: 'A recorded example.', audioUrl: 'asset://example' }],
    })
    await fixture.store.put('local_assets', {
      id: 'word-us', assetId: 'word-sha', status: 'ready', localPath: 'offline-assets/word.mp3',
    })
    await fixture.store.put('deferred_pack_assets', {
      id: 'pack:asset:example', lookupKey: 'asset:example', fileAssetId: 'example', packId: 'pack',
      sourceZipVersion: 3, zipPath: 'audio/example.mp3', sha256: 'a'.repeat(64), status: 'deferred',
    })

    // Reproduce the actual storage contract that the former 500-row mock missed.
    await expect(fixture.store.listNotebookExpressionPage({ notebookId: 'book', kind: 'word', limit: 500 }))
      .rejects.toThrow('Page limit must be an integer from 1 to 100')
    const pages = vi.spyOn(fixture.store, 'listNotebookExpressionPage')
    const progress = vi.fn()
    const result = await buildSessionManifest({ notebookId: 'book', type: 'word', sort: 'oldest' }, progress)
    expect(pages.mock.calls.map(([query]) => [query.limit, query.offset])).toEqual([
      [100, 0], [100, 100], [100, 200], [100, 300], [100, 400], [100, 500],
    ])
    expect(result.manifest.entries.map(entry => entry.id)).toEqual(entries.map(entry => entry.id))
    expect(result.manifest.entries[504].sourceIndex).toBe(504)
    expect(result.manifest.entries[0]).toMatchObject({
      meaning: 'From installed pack', wordUsAssetId: 'word-us', exampleAssetId: 'example',
    })
    expect(result.manifest.assets['word-us'].localRelativePath).toBe('offline-assets/word.mp3')
    expect(result.manifest.assets.example.archive).toEqual({
      archiveRelativePath: 'learning-packs/pack/3.zip', entryPath: 'audio/example.mp3',
    })
    expect(result.manifest.allowsNetwork).toBe(false)
    expect(progress.mock.calls.at(-1)).toEqual([505, 505])
    expect(dependencies.write).toHaveBeenCalledTimes(1)
    expect(JSON.parse(dependencies.write.mock.calls[0][0].data)).toEqual(result.manifest)
    expect(await learningNotebookRepository.listCachedExpressionItems({ notebookId: 'book', type: 'word', sort: 'oldest' }))
      .toHaveLength(505)
    expect(fetch).not.toHaveBeenCalled()
  } finally { fixture.db.close() }
})
