import { Capacitor } from '@capacitor/core'
import { Directory, Filesystem } from '@capacitor/filesystem'
import { fileAssetIdFromUrl } from '@/lib/file-asset-reference'
import { hasAppFilesystem } from '@/lib/native/platform'
import { isCollapsedOpaqueStableUrl, stableRemoteUrl } from './asset-url-identity'

const COVER_CACHE_DIR = 'cover-cache'
const MAX_MEMORY_ENTRIES = 300
const MAX_CONCURRENCY = 4
export const MAX_COVER_CACHE_FILES = 200

const ALLOWED_IMAGE_EXTS = new Set(['jpg', 'jpeg', 'png', 'webp', 'gif', 'avif'])

const displayUrlCache = new Map<string, string>()
const inFlight = new Map<string, Promise<string>>()

let diskIndex: Map<string, string> | null = null
let diskIndexPromise: Promise<Map<string, string>> | null = null
let trimming = false
let activeDownloads = 0
const waitQueue: Array<() => void> = []

function displayUrlMemoryKey(url?: string | null, packId?: string | null): string | null {
  if (!url) return null
  return `${packId ?? ''}|${url}`
}

export function getCachedDisplayUrl(url?: string | null, packId?: string | null): string | null {
  const key = displayUrlMemoryKey(url, packId)
  if (!key) return null
  const value = displayUrlCache.get(key)
  if (value === undefined) return null
  // Refresh LRU order.
  displayUrlCache.delete(key)
  displayUrlCache.set(key, value)
  return value
}

export function setCachedDisplayUrl(url: string | null | undefined, packId: string | null | undefined, value: string): void {
  const key = displayUrlMemoryKey(url, packId)
  if (!key || !value) return
  if (displayUrlCache.has(key)) displayUrlCache.delete(key)
  displayUrlCache.set(key, value)
  if (displayUrlCache.size > MAX_MEMORY_ENTRIES) {
    const oldest = displayUrlCache.keys().next().value
    if (oldest !== undefined) displayUrlCache.delete(oldest)
  }
}

export function invalidateDisplayUrlCache(packId?: string | null): void {
  if (!packId) {
    displayUrlCache.clear()
    return
  }
  const prefix = `${packId}|`
  for (const key of displayUrlCache.keys()) {
    if (key.startsWith(prefix)) displayUrlCache.delete(key)
  }
}

function hashString(value: string): string {
  // Deterministic 64-bit FNV-1a (two 32-bit lanes) for fallback cache filenames.
  let h1 = 0x811c9dc5
  let h2 = 0x811c9dc5 ^ 0x9e3779b9
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i)
    h1 = Math.imul(h1 ^ code, 0x01000193)
    h2 = Math.imul(h2 ^ code ^ (i & 0xff), 0x01000193)
  }
  return `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`
}

export function coverCacheKey(url: string, fileAssetId?: string | null): string | null {
  if (!url) return null
  const id = fileAssetId || fileAssetIdFromUrl(url)
  if (id) {
    if (id.length <= 80 && /^[a-zA-Z0-9._-]+$/.test(id)) return id
    return hashString(id)
  }
  const stable = stableRemoteUrl(url)
  if (stable && !isCollapsedOpaqueStableUrl(stable)) return hashString(stable)
  return hashString(url)
}

function keyFromFilename(filename: string): string {
  const dot = filename.lastIndexOf('.')
  return dot > 0 ? filename.slice(0, dot) : filename
}

function detectImageExtension(url: string, contentType?: string | null): string {
  const mime = (contentType || '').toLowerCase()
  if (mime.includes('webp')) return 'webp'
  if (mime.includes('png')) return 'png'
  if (mime.includes('gif')) return 'gif'
  if (mime.includes('avif')) return 'avif'
  if (mime.includes('jpeg') || mime.includes('jpg')) return 'jpg'
  try {
    const pathname = new URL(url, 'https://manyu.local').pathname
    const match = pathname.match(/\.([a-z0-9]{2,5})$/i)
    const ext = match?.[1]?.toLowerCase()
    if (ext && ALLOWED_IMAGE_EXTS.has(ext)) return ext
  } catch {
    // ignore malformed URL
  }
  return 'jpg'
}

function toWebViewUrl(uri: string): string {
  if (!uri || uri.startsWith('manyu-local:')) return uri
  try {
    return Capacitor.convertFileSrc(uri)
  } catch {
    return uri
  }
}

async function ensureDiskIndex(): Promise<Map<string, string>> {
  if (diskIndex) return diskIndex
  if (diskIndexPromise) return diskIndexPromise
  diskIndexPromise = (async () => {
    const map = new Map<string, string>()
    try {
      const result = await Filesystem.readdir({ path: COVER_CACHE_DIR, directory: Directory.Cache })
      for (const entry of result.files) {
        if (entry.type === 'directory') continue
        map.set(keyFromFilename(entry.name), entry.name)
      }
    } catch {
      // Directory does not exist yet on first run.
    }
    diskIndex = map
    return map
  })()
  return diskIndexPromise
}

function acquireSlot(): Promise<void> {
  if (activeDownloads < MAX_CONCURRENCY) {
    activeDownloads++
    return Promise.resolve()
  }
  return new Promise<void>((resolve) => {
    waitQueue.push(() => {
      activeDownloads++
      resolve()
    })
  })
}

function releaseSlot(): void {
  activeDownloads = Math.max(0, activeDownloads - 1)
  const next = waitQueue.shift()
  if (next) next()
}

export async function trimCoverCacheIfNeeded(maxFiles = MAX_COVER_CACHE_FILES): Promise<void> {
  if (!hasAppFilesystem() || trimming) return
  const index = await ensureDiskIndex()
  if (index.size <= maxFiles) return
  trimming = true
  try {
    const result = await Filesystem.readdir({ path: COVER_CACHE_DIR, directory: Directory.Cache })
    const files = result.files.filter((entry) => entry.type !== 'directory')
    if (files.length <= maxFiles) return
    files.sort((a, b) => (a.mtime ?? 0) - (b.mtime ?? 0))
    const toRemove = files.slice(0, files.length - maxFiles)
    await Promise.all(toRemove.map(async (entry) => {
      await Filesystem.deleteFile({
        path: `${COVER_CACHE_DIR}/${entry.name}`,
        directory: Directory.Cache,
      }).catch(() => undefined)
      index.delete(keyFromFilename(entry.name))
    }))
  } catch {
    // Best-effort eviction.
  } finally {
    trimming = false
  }
}

/**
 * Resolve a remote cover image from Directory.Cache/cover-cache or fetch and
 * persist it once (deduped + concurrency-limited). Falls back to remoteUrl on error.
 */
export async function resolveOrCacheCover(remoteUrl: string, fileAssetId?: string | null): Promise<string> {
  if (!remoteUrl || !hasAppFilesystem()) return remoteUrl
  const key = coverCacheKey(remoteUrl, fileAssetId)
  if (!key) return remoteUrl

  const existing = inFlight.get(key)
  if (existing) return existing

  const task = (async () => {
    try {
      const index = await ensureDiskIndex()
      const cachedFilename = index.get(key)
      if (cachedFilename) {
        const cachedPath = `${COVER_CACHE_DIR}/${cachedFilename}`
        try {
          await Filesystem.stat({ path: cachedPath, directory: Directory.Cache })
          const uri = await Filesystem.getUri({ path: cachedPath, directory: Directory.Cache })
          return toWebViewUrl(uri.uri)
        } catch {
          // OS may purge Directory.Cache at any time; drop stale entry and re-fetch.
          index.delete(key)
        }
      }

      await acquireSlot()
      try {
        const response = await fetch(remoteUrl)
        if (!response.ok) return remoteUrl
        const buffer = await response.arrayBuffer()
        if (buffer.byteLength === 0) return remoteUrl
        const ext = detectImageExtension(remoteUrl, response.headers.get('content-type'))
        const filename = `${key}.${ext}`
        const path = `${COVER_CACHE_DIR}/${filename}`
        const { nativeWriteBuffer } = await import('./asset-cache.service')
        await nativeWriteBuffer(path, Directory.Cache, buffer)
        const uri = await Filesystem.getUri({ path, directory: Directory.Cache })
        index.set(key, filename)
        if (index.size > MAX_COVER_CACHE_FILES) {
          void trimCoverCacheIfNeeded()
        }
        return toWebViewUrl(uri.uri)
      } finally {
        releaseSlot()
      }
    } catch {
      return remoteUrl
    } finally {
      inFlight.delete(key)
    }
  })()

  inFlight.set(key, task)
  return task
}

export async function clearCoverCache(): Promise<void> {
  displayUrlCache.clear()
  diskIndex = null
  diskIndexPromise = null
  if (!hasAppFilesystem()) return
  await Filesystem.rmdir({
    path: COVER_CACHE_DIR,
    directory: Directory.Cache,
    recursive: true,
  }).catch(() => undefined)
}
