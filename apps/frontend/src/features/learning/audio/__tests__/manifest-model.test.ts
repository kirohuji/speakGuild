import { describe, expect, it } from 'vitest'
import { contentHash, createManifestModel, type ListeningRow } from '../manifest-model'

const row: ListeningRow = {
  id: 'word:hello', kind: 'word', original: 'hello',
  contentSnapshot: {
    word: 'hello', audioUsUrl: 'asset://word-us',
    examples: [
      { en: 'No recording yet' },
      { en: 'Hello there', audioUrl: 'asset://example' },
      { en: 'Another example', audioUrl: 'asset://other' },
    ],
  },
}
function input() {
  return {
    ownerId: 'owner', notebookId: 'book', title: 'Book', rows: [row],
    localAssets: [
      { id: 'word-us', assetId: 'sha', status: 'ready' },
      { id: 'sha', assetId: 'sha', status: 'ready', localPath: 'offline-assets/word.mp3', sha256: 'abc' },
    ],
    deferredAssets: [{
      lookupKey: 'asset:example', fileAssetId: 'example', packId: 'pack', sourceZipVersion: 7,
      zipPath: 'audio/example.mp3', sha256: 'def', status: 'deferred',
    }],
  }
}
describe('native listening manifest', () => {
  it('exports the full logical list without materializing bytes and fixes the first recorded example', () => {
    const manifest = createManifestModel(input())
    expect(manifest.entries[0]).toMatchObject({ exampleText: 'Hello there', exampleAssetId: 'example' })
    expect(manifest.assets['word-us'].localRelativePath).toBe('offline-assets/word.mp3')
    expect(manifest.assets.example.archive).toEqual({
      archiveRelativePath: 'learning-packs/pack/7.zip', entryPath: 'audio/example.mp3',
    })
    expect(manifest.entries[0].examples).toHaveLength(2)
    expect(manifest.assets.other).toBeDefined()
  })
  it('keeps bookmark identity when physical cache locations change', () => {
    const before = createManifestModel(input())
    const changed = input()
    changed.localAssets[1].localPath = 'offline-assets/new-container.mp3'
    expect(createManifestModel(changed).id).toBe(before.id)
    changed.ownerId = 'another-account'
    expect(createManifestModel(changed).id).not.toBe(before.id)
  })
  it('breaks alias cycles and always exports local sources without remote playback URLs', () => {
    const value = input()
    value.localAssets.push({ id: 'cycle', assetId: 'cycle', status: 'ready' })
    value.rows = [...value.rows, { ...row, id: 'cycle', contentSnapshot: { audioUsUrl: 'asset://cycle' } }]
    const manifest = createManifestModel(value)
    expect(manifest.allowsNetwork).toBe(false)
    expect(manifest.allowsCellular).toBe(false)
    expect(Object.values(manifest.assets).every(asset => !('remoteURL' in asset))).toBe(true)
    expect(manifest.assets.example.archive).toBeDefined()
    expect(manifest.entries[1].wordUsAssetId).toBe('cycle')
  })
  it('keeps missing recorded audio required, so native can report the download instead of skipping it', () => {
    const value = input()
    value.localAssets = []
    value.deferredAssets = []
    const manifest = createManifestModel(value)
    expect(manifest.entries[0].wordUsAssetId).toBe('word-us')
    expect(manifest.entries[0].exampleAssetId).toBe('example')
    expect(manifest.assets.example).toEqual(expect.objectContaining({ id: 'example', revision: '1' }))
    expect(manifest.assets.example.archive).toBeUndefined()
    expect(manifest.assets.example.localRelativePath).toBeUndefined()
  })
  it('reuses a shared SHA file even when its managed ID alias has not been projected yet', () => {
    const value = input()
    value.localAssets = [{ id: 'def', assetId: 'def', status: 'ready', sha256: 'def', localPath: 'offline-assets/example.mp3' }]
    expect(createManifestModel(value).assets.example.localRelativePath).toBe('offline-assets/example.mp3')
  })
  it('preserves bookmarks when native receipts make a previously unknown SHA available', () => {
    const value = input()
    value.localAssets = []
    const before = createManifestModel(value)
    value.localAssets = input().localAssets
    const after = createManifestModel(value)
    expect(after.id).toBe(before.id)
    expect(after.assets['word-us'].sha256).toBe('abc')
  })
  it('reuses URL digest aliases and stable ZIP lookup after a signed URL refresh', () => {
    const stable = 'https://audio.example.com/word.mp3'
    const value = input()
    value.rows = [{ id: 'external', kind: 'word', original: 'hello', contentSnapshot: {
      audioUsUrl: stable + '?signature=new',
      examples: [{ en: 'Hello', audioUrl: 'https://audio.example.com/example.mp3?signature=new' }],
    } }]
    value.localAssets = [{ id: contentHash(stable), assetId: 'sha', status: 'ready',
      localPath: 'offline-assets/existing.mp3', sha256: 'abc' }]
    value.deferredAssets = [{ ...value.deferredAssets[0], fileAssetId: undefined,
      lookupKey: 'url:https://audio.example.com/example.mp3' }]
    const manifest = createManifestModel(value)
    expect(manifest.assets[manifest.entries[0].wordUsAssetId!].localRelativePath).toBe('offline-assets/existing.mp3')
    expect(manifest.assets[manifest.entries[0].exampleAssetId!].archive?.entryPath).toBe('audio/example.mp3')
  })
  it('supports large queues without creating any physical playback items', () => {
    const value = input()
    value.rows = Array.from({ length: 10000 }, (_, i) => ({ ...row, id: 'word:' + i }))
    const manifest = createManifestModel(value)
    expect(manifest.entries).toHaveLength(10000)
    expect(Object.keys(manifest.assets)).toHaveLength(3)
  })
})
