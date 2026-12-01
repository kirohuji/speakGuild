import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  files: [] as { name: string; mtime: number; size: number }[],
  receipts: new Map<string, unknown>(),
  missing: new Set<string>(),
  put: vi.fn(async () => undefined),
  aliases: vi.fn(async () => undefined),
}))
vi.mock('@capacitor/filesystem', () => ({
  Directory: { Data: 'DATA' }, Encoding: { UTF8: 'utf8' },
  Filesystem: {
    readdir: vi.fn(async () => ({ files: mocks.files })),
    readFile: vi.fn(async ({ path }: { path: string }) => ({ data: JSON.stringify(mocks.receipts.get(path.split('/').at(-1)!)) })),
    getUri: vi.fn(async ({ path }: { path: string }) => ({ uri: 'file://' + path })),
    stat: vi.fn(async ({ path }: { path: string }) => {
      if (mocks.missing.has(path)) throw new Error('evicted')
      return { size: 123 }
    }),
  },
}))
vi.mock('@/lib/offline/unified-storage', () => ({ localDb: { put: mocks.put } }))
vi.mock('@/lib/offline/asset-cache.service', () => ({ assetCacheService: { addAliases: mocks.aliases } }))

import { reconcileNativeAudioReceipts } from '../reconcile-native-audio-receipts'

const digest = 'a'.repeat(64)
function receipt(name: string, relativePath = `offline-assets/${digest}.mp3`) {
  mocks.files.push({ name, mtime: 1, size: 200 })
  mocks.receipts.set(name, { assetId: name, revision: '1', relativePath, sha256: digest, remoteURL: 'https://audio.example.com/' + name })
}
describe('native audio receipt projection', () => {
  beforeEach(() => {
    mocks.files.length = 0
    mocks.receipts.clear()
    mocks.missing.clear()
    mocks.put.mockClear()
    mocks.aliases.mockClear()
  })
  it('continues past evicted or unsafe receipts and imports the usable shared asset', async () => {
    receipt('evicted.json', `offline-assets/${digest}.wav`)
    mocks.missing.add(`offline-assets/${digest}.wav`)
    receipt('unsafe.json', 'offline-assets/../private/file.mp3')
    receipt('ready.json')
    await reconcileNativeAudioReceipts('session-stale')
    expect(mocks.put).toHaveBeenCalledTimes(1)
    expect(mocks.put).toHaveBeenCalledWith('local_assets', expect.objectContaining({
      id: digest, localPath: `offline-assets/${digest}.mp3`, status: 'ready', size: 123,
    }))
    expect(mocks.aliases).toHaveBeenCalledWith(digest, expect.objectContaining({ assetId: 'ready.json' }))
  })
  it('deduplicates foreground work and reprojects on receipt updates or a new session', async () => {
    receipt('same.json')
    await reconcileNativeAudioReceipts('session-one')
    await reconcileNativeAudioReceipts('session-one')
    expect(mocks.put).toHaveBeenCalledTimes(1)
    mocks.files[0].mtime = 2
    await reconcileNativeAudioReceipts('session-one')
    expect(mocks.put).toHaveBeenCalledTimes(2)
    await reconcileNativeAudioReceipts('session-two')
    expect(mocks.put).toHaveBeenCalledTimes(3)
  })
  it('projects local-only receipts and preserves the existing URL cache digest alias', async () => {
    receipt('offline.json')
    mocks.receipts.set('offline.json', {
      assetId: 'url:' + 'b'.repeat(64), revision: '1', relativePath: `offline-assets/${digest}.mp3`, sha256: digest,
    })
    await reconcileNativeAudioReceipts('session-offline')
    expect(mocks.aliases).toHaveBeenCalledWith(digest, expect.objectContaining({
      assetId: 'url:' + 'b'.repeat(64), alias: 'b'.repeat(64),
    }))
  })
})
