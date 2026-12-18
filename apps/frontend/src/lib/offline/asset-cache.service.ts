import { Directory, Filesystem } from '@capacitor/filesystem'
import { Capacitor } from '@capacitor/core'
import { fileAssetIdFromUrl } from '@/lib/file-asset-reference'
import { hasAppFilesystem, isElectron } from '@/lib/native'
import { audioDiag } from './audio-playback-diag'
import { isCollapsedOpaqueStableUrl, stableRemoteUrl } from './asset-url-identity'
import { localDb } from './unified-storage'
import write_blob from 'capacitor-blob-writer'
import { digestBuffer } from './sha256-worker.service'

export { isCollapsedOpaqueStableUrl, stableRemoteUrl } from './asset-url-identity'

export interface AssetRef {
  assetId?: string
  /** Stable server-side file asset ID. Unlike a signed URL it survives refreshes. */
  fileAssetId?: string
  /** Ink tag alias (e.g. bg_city); another SQLite alias for the same file. */
  alias?: string
  url: string
  path?: string
  sha256?: string | null
  mimeType?: string | null
  size?: number | null
  role?: 'background' | 'sprite' | 'voice' | 'bgm' | 'sfx' | 'thumbnail' | string
  /** For an installed package, a cache miss must not silently issue a network request. */
  offlineOnly?: boolean
  /**
   * Native audio players cannot open the WebView `capacitor://` URL.
   * They need the original `file://` URI.
   */
  asFileUri?: boolean
}

export interface LocalAsset {
  id: string
  assetId: string
  remoteUrl: string
  sha256?: string | null
  mimeType?: string | null
  size?: number | null
  localPath: string | null
  localUri: string | null
  status: 'missing' | 'downloading' | 'ready' | 'failed'
  downloadedAt: string | null
  lastAccessedAt: string | null
  lastError?: string
}

function normalizeUrl(url: string) {
  const value = typeof url === 'string' ? url : String(url ?? '')
  if (!value) return value
  if (value.startsWith('//')) return `https:${value}`
  return value
}

export const OFFLINE_RESOURCE_MISSING = '__offline_resource_missing__'

export function isCachedPlaybackUrl(url: string) {
  return isLoadableLocalUrl(url)
}

async function readyAsset(id: string, depth = 0): Promise<LocalAsset | null> {
  if (!id || depth > 3) return null
  const row = await localDb.get<LocalAsset>('local_assets', id)
  if (!row || row.status !== 'ready') return null
  if (row.localUri) return row
  if (row.assetId && row.assetId !== id) return readyAsset(row.assetId, depth + 1)
  return null
}

function isLoadableLocalUrl(url: string) {
  return url.startsWith('capacitor://')
    || url.startsWith('manyu-local:') // Electron Capacitor FS plugin
    || url.startsWith('file:')
    || url.startsWith('http://localhost/_capacitor_file_')
    || url.startsWith('https://localhost/_capacitor_file_')
}

// ── Pure-JS SHA-256 — works everywhere, no crypto.subtle needed ──

function sha256Pure(data: ArrayBuffer): Uint8Array {
  const msg = new Uint8Array(data)
  // Pre-processing
  const ml = msg.length * 8
  const padLen = (56 - (msg.length + 1) % 64 + 64) % 64
  const totalLen = msg.length + 1 + padLen + 8
  const buf = new Uint8Array(totalLen)
  buf.set(msg)
  buf[msg.length] = 0x80

  // 64-bit big-endian message length (in bits) at the end of the padding
  const dv = new DataView(buf.buffer)
  dv.setUint32(totalLen - 8, Math.floor(ml / 0x100000000), false)
  dv.setUint32(totalLen - 4, ml >>> 0, false)

  // Initial hash values
  const H = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19])

  // Round constants
  const K = new Uint32Array([
    0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,
    0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,
    0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,
    0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,
    0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,
    0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,
    0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,
    0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2,
  ])

  // Process 64-byte blocks
  for (let i = 0; i < totalLen; i += 64) {
    const W = new Uint32Array(64)
    for (let t = 0; t < 16; t++) W[t] = dv.getUint32(i + t * 4, false)
    for (let t = 16; t < 64; t++) {
      const s0 = (rotr(W[t-15], 7) ^ rotr(W[t-15], 18) ^ (W[t-15] >>> 3))
      const s1 = (rotr(W[t-2], 17) ^ rotr(W[t-2], 19) ^ (W[t-2] >>> 10))
      W[t] = (W[t-16] + s0 + W[t-7] + s1) >>> 0
    }
    let [a,b,c,d,e,f,g,h] = H
    for (let t = 0; t < 64; t++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)
      const ch = (e & f) ^ (~e & g)
      const T1 = (h + S1 + ch + K[t] + W[t]) >>> 0
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)
      const maj = (a & b) ^ (a & c) ^ (b & c)
      const T2 = (S0 + maj) >>> 0
      h = g; g = f; f = e; e = (d + T1) >>> 0
      d = c; c = b; b = a; a = (T1 + T2) >>> 0
    }
    H[0] = (H[0] + a) >>> 0; H[1] = (H[1] + b) >>> 0
    H[2] = (H[2] + c) >>> 0; H[3] = (H[3] + d) >>> 0
    H[4] = (H[4] + e) >>> 0; H[5] = (H[5] + f) >>> 0
    H[6] = (H[6] + g) >>> 0; H[7] = (H[7] + h) >>> 0
  }
  const out = new Uint8Array(32)
  for (let i = 0; i < 8; i++) {
    out[i*4]   = (H[i] >>> 24) & 0xff
    out[i*4+1] = (H[i] >>> 16) & 0xff
    out[i*4+2] = (H[i] >>>  8) & 0xff
    out[i*4+3] =  H[i]         & 0xff
  }
  return out
}
function rotr(x: number, n: number): number { return (x >>> n) | (x << (32 - n)) }

function hexFromBytes(bytes: Uint8Array): string {
  return Array.from(bytes).map(b => b.toString(16).padStart(2, '0')).join('')
}

function digestSync(data: ArrayBuffer): string {
  return hexFromBytes(sha256Pure(data))
}
export { digestSync }

async function digest(value: string | ArrayBuffer): Promise<string> {
  if (typeof value === 'string') {
    return digestSync(new TextEncoder().encode(value).buffer as ArrayBuffer)
  }
  return digestBuffer(value)
}

function extensionFrom(url: string, mimeType?: string | null) {
  const pathname = (() => {
    try { return new URL(normalizeUrl(url)).pathname } catch { return url }
  })()
  const match = pathname.match(/\.([a-z0-9]{2,5})$/i)
  if (match) return match[1].toLowerCase()
  if (mimeType?.includes('png')) return 'png'
  if (mimeType?.includes('jpeg') || mimeType?.includes('jpg')) return 'jpg'
  if (mimeType?.includes('webp')) return 'webp'
  if (mimeType?.includes('mpeg')) return 'mp3'
  if (mimeType?.includes('ogg')) return 'ogg'
  if (mimeType?.includes('wav')) return 'wav'
  return 'bin'
}

/**
 * 使用 capacitor-blob-writer 将 ArrayBuffer 写入原生文件系统。
 *
 * capacitor-blob-writer 在 App 内启动 localhost HTTP 服务器，
 * 通过 fetch PUT 以二进制流方式直传数据，完全绕过 Capacitor bridge，
 * 无 base64 编码、无消息大小限制。失败时自动 fallback 到分块 appendFile。
 */
export async function nativeWriteBuffer(
  path: string,
  directory: Directory,
  buffer: ArrayBuffer,
): Promise<void> {
  // Electron: capacitor-blob-writer is iOS/Android oriented; write base64 via Filesystem.
  if (isElectron()) {
    // Capacitor 8: omit encoding → data is treated as base64 binary.
    await Filesystem.writeFile({
      path,
      directory,
      data: arrayBufferToBase64(buffer),
      recursive: true,
    })
    return
  }
  const blob = new Blob([buffer])
  await write_blob({
    path,
    directory,
    blob,
    recursive: true,
    on_fallback: (error: Error) => {
      console.warn('[offline-assets] blob-writer fallback engaged', {
        path,
        bytes: buffer.byteLength,
        error: error instanceof Error ? error.message : String(error),
      })
    },
  })
}

function arrayBufferToBase64(buffer: ArrayBuffer) {
  const bytes = new Uint8Array(buffer)
  // 分块 btoa：避免先拼接整个 binary 字符串再编码，降低大文件（音频/图片）峰值内存。
  // ⚠️ chunk 大小必须是 3 的倍数！base64 每 3 字节一组，若块大小非 3 的倍数，
  // 每块的 btoa 输出会以 '=' 结尾，拼接后 '=' 出现在中间，解码器会在那里截断，
  // 导致 data URL 内容被截断（EPUB 加载失败）。
  const chunkSize = 32766 // 3 × 10922，紧贴原 0x8000，保持同量级内存
  let result = ''
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize)
    result += btoa(String.fromCharCode(...chunk))
  }
  // 防御性校验：正确 base64 长度必为 ceil(字节数/3)*4。若分块编码产生中间 padding
  // 或截断，长度必然不符，立刻抛错而不是把坏数据写进缓存。
  const expectedLength = Math.ceil(bytes.length / 3) * 4
  if (result.length !== expectedLength) {
    throw new Error(`base64 encode length mismatch: got ${result.length}, expected ${expectedLength}`)
  }
  return result
}

function arrayBufferToDataUrl(buffer: ArrayBuffer, mimeType?: string | null) {
  return `data:${mimeType || 'application/octet-stream'};base64,${arrayBufferToBase64(buffer)}`
}

async function assetKey(ref: AssetRef) {
  // `sha256` is the canonical on-disk key for package assets. A stable file
  // asset ID is deliberately only an alias: using it as the primary key would
  // break SHA based cross-package deduplication and uninstall reference counts.
  // Signed COS/query URLs must hash the pathname only — otherwise every refresh
  // creates a new miss for the same object.
  return ref.assetId || ref.sha256 || await digest(stableRemoteUrl(normalizeUrl(ref.url)))
}

async function putAliases(record: LocalAsset, ref: AssetRef, url: string): Promise<void> {
  // One physical file may have multiple ways to be addressed. Keep aliases in
  // SQLite, never as extra files. In particular fileAssetId makes an installed
  // pack work after the server generates a new signed URL for the same asset.
  const aliases = new Set<string>([await digest(url)])
  const stable = stableRemoteUrl(url)
  if (stable && !isCollapsedOpaqueStableUrl(stable)) {
    aliases.add(await digest(stable))
  }
  if (ref.assetId) aliases.add(ref.assetId)
  if (ref.fileAssetId) aliases.add(ref.fileAssetId)
  if (ref.alias) aliases.add(ref.alias)
  aliases.delete(record.id)
  await Promise.all([...aliases].map((id) => localDb.put<LocalAsset>('local_assets', {
    ...record,
    id,
    assetId: record.id,
    // Web keeps the image bytes on the hash row only. Alias rows are pointers.
    ...(!hasAppFilesystem() ? { localUri: null, localPath: null } : {}),
  })))
}

/**
 * 将 file:// URI 转为 WebView 可加载的 URL。
 *
 * iOS WKWebView 安全沙箱禁止直接加载 file:// 资源，
 * Capacitor 内置的 convertFileSrc 将其转换为 capacitor://localhost scheme，
 * 由 Capacitor 注册的本地 scheme handler 提供服务。
 *
 * @see https://capacitorjs.com/docs/apis/filesystem
 */
function toLoadableUrl(fileUri: string): string {
  if (!fileUri) return fileUri
  // Electron FS plugin returns manyu-local:// URLs already served to the renderer.
  if (fileUri.startsWith('manyu-local:')) return fileUri
  try {
    return Capacitor.convertFileSrc(fileUri)
  } catch {
    return fileUri
  }
}

export const assetCacheService = {
  /** Attach another manifest reference to an already written SHA file. */
  async addAliases(canonicalId: string, ref: AssetRef): Promise<void> {
    const record = await localDb.get<LocalAsset>('local_assets', canonicalId)
    if (!record?.localUri || record.status !== 'ready') return
    await putAliases(record, ref, normalizeUrl(ref.url))
  },

  /** Verify that the SQLite metadata still points to an actual local file. */
  async isReady(assetId: string): Promise<boolean> {
    const cached = await localDb.get<LocalAsset>('local_assets', assetId)
    if (cached?.status !== 'ready' || !cached.localUri) return false
    if (hasAppFilesystem() && cached.localPath) {
      try {
        await Filesystem.stat({ path: cached.localPath, directory: Directory.Data })
      } catch {
        const canonicalId = cached.assetId || cached.id
        const aliases = await localDb.findByIndex<LocalAsset>('local_assets', 'asset_id', canonicalId)
        await Promise.all(aliases.map((asset) => localDb.delete('local_assets', asset.id)))
        console.warn('[offline-assets] removed stale metadata', { assetId, canonicalId, path: cached.localPath })
        return false
      }
    }
    return true
  },

  async resolve(ref: AssetRef): Promise<string> {
    const url = normalizeUrl(ref.url)
    if (!url) return url
    // Inline payloads and temporary object URLs are already local — never
    // hash them as package assets or mark them as offline cache misses.
    if (url.startsWith('data:') || url.startsWith('blob:')) return url
    // Never hash, cache, or fetch a URL that already points at Capacitor's
    // local file handler. Re-processing it used to create a second file.
    // Callers sometimes still hold the raw Filesystem file:// URI; convert
    // that for WebView/Pixi/img unless NativeAudio asked for file://.
    if (isLoadableLocalUrl(url)) {
      if (ref.asFileUri) return url
      return hasAppFilesystem() && url.startsWith('file:') ? toLoadableUrl(url) : url
    }

    const key = await assetKey({ ...ref, url })
    const inferredFileAssetId = ref.fileAssetId || fileAssetIdFromUrl(url) || ''
    // A previous failed on-demand record may exist under fileAssetId while the
    // package installer has already saved the exact same resource under its
    // URL/SHA alias. Probe every stable identity and only treat a *ready* row
    // as authoritative; failed metadata must never shadow a real local file.
    const stable = stableRemoteUrl(url)
    const candidateIds = [...new Set([
      key,
      await digest(url),
      // Never probe digest("null") — legacy installs may still have that poisoned
      // shared alias from the opaque-origin bug; ignore it on read.
      ...(stable && !isCollapsedOpaqueStableUrl(stable) ? [await digest(stable)] : []),
      ref.sha256 ?? '',
      inferredFileAssetId,
      ref.alias ?? '',
    ].filter(Boolean))]
    let cached: LocalAsset | null = null
    let matchedKey = key
    for (const candidateId of candidateIds) {
      const candidate = await readyAsset(candidateId)
      if (candidate?.localUri) {
        cached = candidate
        matchedKey = candidate.id
        break
      }
    }
    if (cached?.status === 'ready' && cached.localUri) {
      if (hasAppFilesystem() && cached.localPath) {
        try {
          await Filesystem.stat({ path: cached.localPath, directory: Directory.Data })
        } catch {
          await localDb.delete('local_assets', matchedKey)
          if (ref.offlineOnly) {
            console.error('[offline-assets] offline package file is missing; remote request blocked', {
              key: matchedKey,
              requestedUrl: url,
              localPath: cached.localPath,
            })
            return OFFLINE_RESOURCE_MISSING
          }
          return this.download({ ...ref, url })
        }
        // Relative localPath is the source of truth. Absolute localUri can retain
        // a previous iOS container UUID after reinstall/live-reload and break HTMLAudio.
        const fresh = await Filesystem.getUri({ path: cached.localPath, directory: Directory.Data })
        const nowMs = Date.now()
        const lastAccessedMs = cached.lastAccessedAt ? Date.parse(cached.lastAccessedAt) : 0
        const shouldTouchAccess = !Number.isFinite(lastAccessedMs) || nowMs - lastAccessedMs >= 24 * 60 * 60 * 1000
        if (cached.localUri !== fresh.uri || shouldTouchAccess) {
          await localDb.put('local_assets', {
            ...cached,
            localUri: fresh.uri,
            lastAccessedAt: new Date(nowMs).toISOString(),
          })
        }
        if (ref.asFileUri) return fresh.uri
        return toLoadableUrl(fresh.uri)
      }
      const nowMs = Date.now()
      const lastAccessedMs = cached.lastAccessedAt ? Date.parse(cached.lastAccessedAt) : 0
      if (!Number.isFinite(lastAccessedMs) || nowMs - lastAccessedMs >= 24 * 60 * 60 * 1000) {
        await localDb.put('local_assets', { ...cached, lastAccessedAt: new Date(nowMs).toISOString() })
      }
      if (ref.asFileUri) return cached.localUri
      return hasAppFilesystem() ? toLoadableUrl(cached.localUri) : cached.localUri
    }

    // Native packs index many files as deferred ZIP entries. Try on-demand
    // materialize before treating the miss as offline-blocked or remote-only.
    if (hasAppFilesystem()) {
      try {
        const { deferredPackAssetService } = await import('./deferred-pack-asset.service')
        const deferred = await deferredPackAssetService.resolve({
          url,
          assetId: inferredFileAssetId || ref.assetId || null,
          role: ref.role,
          asFileUri: ref.asFileUri,
        })
        if (deferred && deferred !== OFFLINE_RESOURCE_MISSING) return deferred
      } catch {
        // Fall through to offline/remote handling below.
      }
    }

    // Package playback must stay local-only. Shop/list covers and similar
    // non-offline callers may still show the remote content URL.
    if (ref.offlineOnly) {
      console.error('[offline-assets] offline package resource missing; remote request blocked', {
        key,
        requestedUrl: url,
        assetId: ref.assetId,
        fileAssetId: inferredFileAssetId || undefined,
      })
      return OFFLINE_RESOURCE_MISSING
    }
    // Non-package misses stay online-capable: return the remote URL and let
    // callers (or download()) decide whether to materialize a local copy.
    // Avoid noisy "downloading" logs on web — download() is a no-op there.
    if (hasAppFilesystem()) {
      audioDiag('cache.miss_remote', {
        key,
        requestedUrl: url,
        fileAssetId: inferredFileAssetId || undefined,
        assetId: ref.assetId || null,
        role: ref.role || null,
      })
      console.warn('[offline-assets] native cache miss; using remote URL', {
        key,
        requestedUrl: url,
        fileAssetId: inferredFileAssetId || undefined,
      })
    }
    return url
  },

  async download(ref: AssetRef): Promise<string> {
    const url = normalizeUrl(ref.url)
    if (!hasAppFilesystem()) return url

    const key = await assetKey({ ...ref, url })
    const ext = extensionFrom(url, ref.mimeType)
    const path = `offline-assets/${key}.${ext}`
    const now = new Date().toISOString()

    await localDb.put<LocalAsset>('local_assets', {
      id: key,
      assetId: key,
      remoteUrl: url,
      sha256: ref.sha256,
      mimeType: ref.mimeType,
      size: ref.size,
      localPath: path,
      localUri: null,
      status: 'downloading',
      downloadedAt: null,
      lastAccessedAt: now,
    })

    try {
      const response = await fetch(url)
      if (!response.ok) throw new Error(`Download failed (${response.status})`)
      const buffer = await response.arrayBuffer()

      if (ref.sha256) {
        const actual = await digest(buffer)
        if (actual.toLowerCase() !== ref.sha256.toLowerCase()) {
          throw new Error('Downloaded asset hash mismatch')
        }
      }

      await nativeWriteBuffer(path, Directory.Data, buffer)
      const uri = await Filesystem.getUri({ path, directory: Directory.Data })

      const now = new Date().toISOString()
      const record: LocalAsset = {
        id: key,
        assetId: key,
        remoteUrl: url,
        sha256: ref.sha256,
        mimeType: ref.mimeType,
        size: ref.size ?? buffer.byteLength,
        localPath: path,
        localUri: uri.uri,
        status: 'ready',
        downloadedAt: now,
        lastAccessedAt: now,
      }
      await localDb.put<LocalAsset>('local_assets', record)
      await putAliases(record, ref, url)

      return ref.asFileUri ? uri.uri : toLoadableUrl(uri.uri)
    } catch (error) {
      await localDb.put<LocalAsset>('local_assets', {
        id: key,
        assetId: key,
        remoteUrl: url,
        sha256: ref.sha256,
        mimeType: ref.mimeType,
        size: ref.size,
        localPath: path,
        localUri: null,
        status: 'failed',
        downloadedAt: null,
        lastAccessedAt: now,
        lastError: error instanceof Error ? error.message : String(error),
      })
      return url
    }
  },

  async saveFromBuffer(ref: AssetRef, buffer: ArrayBuffer): Promise<string> {
    return this.saveFromBufferWithSha256(ref, buffer, null)
  },

  /**
   * 与 saveFromBuffer 相同，但接受调用方预先计算好的 SHA-256，
   * 避免重复哈希计算。传入 null 则内部自动计算。
   *
   * 用于 pack 安装场景：zip 提取循环中已计算过 SHA-256，
   * 此处直接复用，省去一次纯 JS 哈希计算。
   */
  async saveFromBufferWithSha256(ref: AssetRef, buffer: ArrayBuffer, precomputedSha256: string | null): Promise<string> {
    const url = normalizeUrl(ref.url)
    const key = await assetKey({ ...ref, url })
    const ext = extensionFrom(ref.path ?? url, ref.mimeType)
    const path = `offline-assets/${key}.${ext}`

    const effectiveSha256 = precomputedSha256 ?? await digest(buffer)

    if (ref.sha256 && effectiveSha256.toLowerCase() !== ref.sha256.toLowerCase()) {
      throw new Error('Pack asset hash mismatch')
    }

    if (!hasAppFilesystem()) {
      if (!import.meta.env.DEV) return url

      const dataUrl = arrayBufferToDataUrl(buffer, ref.mimeType)
      const now = new Date().toISOString()
      const record: LocalAsset = {
        id: key,
        assetId: key,
        remoteUrl: url,
        sha256: effectiveSha256,
        mimeType: ref.mimeType,
        size: ref.size ?? buffer.byteLength,
        localPath: path,
        localUri: dataUrl,
        status: 'ready',
        downloadedAt: now,
        lastAccessedAt: now,
      }
      await localDb.put<LocalAsset>('local_assets', record)
      await putAliases(record, ref, url)
      return dataUrl
    }

    await nativeWriteBuffer(path, Directory.Data, buffer)
    const uri = await Filesystem.getUri({ path, directory: Directory.Data })
    const now = new Date().toISOString()

    const record: LocalAsset = {
      id: key,
      assetId: key,
      remoteUrl: url,
      sha256: effectiveSha256,
      mimeType: ref.mimeType,
      size: ref.size ?? buffer.byteLength,
      localPath: path,
      localUri: uri.uri,
      status: 'ready',
      downloadedAt: now,
      lastAccessedAt: now,
    }
    await localDb.put<LocalAsset>('local_assets', record)
    await putAliases(record, ref, url)

    return toLoadableUrl(uri.uri)
  },

  async remove(assetId: string): Promise<void> {
    const cached = await localDb.get<LocalAsset>('local_assets', assetId)
    if (!cached) return
    if (hasAppFilesystem() && cached.localPath) {
      const { assertLearningAudioPathNotInUse } = await import('../native/learning-audio-resource-lease')
      await assertLearningAudioPathNotInUse(cached.localPath)
      try {
        await Filesystem.deleteFile({ path: cached.localPath, directory: Directory.Data })
      } catch {
        // Already gone.
      }
    }
    // Delete every alias together; otherwise a later install can see a stale
    // ready row and incorrectly deduplicate to a file that has been removed.
    const canonicalId = cached.assetId || cached.id
    const aliases = await localDb.findByIndex<LocalAsset>('local_assets', 'asset_id', canonicalId)
    await Promise.all(aliases.map((asset) => localDb.delete('local_assets', asset.id)))
  },

  async removeRef(ref: AssetRef): Promise<void> {
    const key = await assetKey(ref)
    await this.remove(key)
  },

  /** Locate a ready local_assets row for a content / asset:// URL after playback resolve. */
  async findReadyAssetForUrl(url: string, assetId?: string | null): Promise<LocalAsset | null> {
    const normalized = normalizeUrl(url)
    if (!normalized) return null
    const inferredFileAssetId = assetId || fileAssetIdFromUrl(normalized) || ''
    const stable = stableRemoteUrl(normalized)
    const candidateIds = [...new Set([
      inferredFileAssetId,
      await digest(normalized),
      ...(stable && !isCollapsedOpaqueStableUrl(stable) ? [await digest(stable)] : []),
    ].filter(Boolean))]
    for (const candidateId of candidateIds) {
      const candidate = await readyAsset(candidateId)
      if (candidate?.localUri) return candidate
    }
    return null
  },

  /** Drop the physical file once no asset_refs row still points at this sha256. */
  async releaseIfUnreferenced(sha256: string): Promise<void> {
    if (!sha256) return
    const remaining = await localDb.findByIndex<{ id: string }>('asset_refs', 'sha256', sha256)
    if (remaining.length === 0) await this.remove(sha256).catch(() => undefined)
  },
}
