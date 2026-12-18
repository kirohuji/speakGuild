import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  hasFs: true,
  files: new Map<string, { mtime: number }>(),
  fetch: vi.fn(),
  writeBuffer: vi.fn(),
}))

vi.mock('@capacitor/core', () => ({
  Capacitor: {
    convertFileSrc: (uri: string) => uri.replace(/^file:\/\//, 'capacitor://localhost/_capacitor_file_'),
  },
}))

vi.mock('@capacitor/filesystem', () => ({
  Directory: { Cache: 'CACHE' },
  Filesystem: {
    readdir: vi.fn(async ({ path }: { path: string }) => {
      const prefix = `${path}/`
      const files = [...mocks.files.entries()]
        .filter(([k]) => k.startsWith(prefix))
        .map(([k, v]) => ({ name: k.slice(prefix.length), type: 'file', mtime: v.mtime }))
      return { files }
    }),
    stat: vi.fn(async ({ path }: { path: string }) => {
      const entry = mocks.files.get(path)
      if (!entry) throw new Error('ENOENT')
      return { mtime: entry.mtime, size: 12, type: 'file', uri: `file:///cache/${path}` }
    }),
    getUri: vi.fn(async ({ path }: { path: string }) => ({ uri: `file:///cache/${path}` })),
    deleteFile: vi.fn(async ({ path }: { path: string }) => {
      mocks.files.delete(path)
    }),
    rmdir: vi.fn(async ({ path }: { path: string }) => {
      const prefix = `${path}/`
      for (const k of [...mocks.files.keys()]) {
        if (k.startsWith(prefix)) mocks.files.delete(k)
      }
    }),
  },
}))

vi.mock('@/lib/native/platform', () => ({
  hasAppFilesystem: () => mocks.hasFs,
}))

vi.mock('@/lib/file-asset-reference', () => ({
  fileAssetIdFromUrl: (url?: string | null) => {
    const m = url?.match(/\/file-assets\/([^/]+)\/content/)
    return m?.[1] ?? null
  },
}))

vi.mock('../asset-cache.service', () => ({
  nativeWriteBuffer: async (path: string, _dir: string, buf: ArrayBuffer) => {
    mocks.writeBuffer(path, buf.byteLength)
    mocks.files.set(path, { mtime: Date.now() })
  },
}))

import {
  clearCoverCache,
  coverCacheKey,
  getCachedDisplayUrl,
  invalidateDisplayUrlCache,
  resolveOrCacheCover,
  setCachedDisplayUrl,
  trimCoverCacheIfNeeded,
} from '../cover-cache'

describe('cover-cache', () => {
  beforeEach(async () => {
    vi.clearAllMocks()
    mocks.hasFs = true
    mocks.files.clear()
    await clearCoverCache()
    vi.stubGlobal('fetch', mocks.fetch)
  })

  it('derives stable key from fileAssetId and ignores signed query params', () => {
    expect(coverCacheKey('https://api.example/file-assets/asset_123/content?sig=a')).toBe('asset_123')
    expect(coverCacheKey('https://api.example/file-assets/asset_123/content?sig=b')).toBe('asset_123')
  })

  it('dedupes concurrent downloads, stores with mime extension, and serves disk hit afterwards', async () => {
    mocks.fetch.mockResolvedValue({
      ok: true,
      headers: new Headers({ 'content-type': 'image/webp' }),
      arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer,
    })

    const url = 'https://api.example/file-assets/img-1/content'
    const [a, b] = await Promise.all([resolveOrCacheCover(url), resolveOrCacheCover(url)])

    expect(a).toBe('capacitor://localhost/_capacitor_file_/cache/cover-cache/img-1.webp')
    expect(b).toBe(a)
    expect(mocks.fetch).toHaveBeenCalledTimes(1)
    expect(mocks.writeBuffer).toHaveBeenCalledTimes(1)

    const c = await resolveOrCacheCover(url)
    expect(c).toBe(a)
    expect(mocks.fetch).toHaveBeenCalledTimes(1)
  })

  it('falls back to remote URL on download failure', async () => {
    mocks.fetch.mockResolvedValue({ ok: false, status: 500 })
    const url = 'https://api.example/file-assets/img-fail/content'
    expect(await resolveOrCacheCover(url)).toBe(url)
  })

  it('evicts oldest cached files when exceeding limit', async () => {
    mocks.files.set('cover-cache/a.jpg', { mtime: 100 })
    mocks.files.set('cover-cache/b.jpg', { mtime: 300 })
    mocks.files.set('cover-cache/c.jpg', { mtime: 200 })

    await trimCoverCacheIfNeeded(2)

    expect(mocks.files.has('cover-cache/a.jpg')).toBe(false)
    expect(mocks.files.has('cover-cache/b.jpg')).toBe(true)
    expect(mocks.files.has('cover-cache/c.jpg')).toBe(true)
  })

  it('supports memory cache lookup and pack-scoped invalidation', () => {
    setCachedDisplayUrl('asset://1', 'pack-a', 'capacitor://a')
    setCachedDisplayUrl('asset://2', 'pack-b', 'capacitor://b')
    expect(getCachedDisplayUrl('asset://1', 'pack-a')).toBe('capacitor://a')

    invalidateDisplayUrlCache('pack-a')
    expect(getCachedDisplayUrl('asset://1', 'pack-a')).toBeNull()
    expect(getCachedDisplayUrl('asset://2', 'pack-b')).toBe('capacitor://b')
  })
})
