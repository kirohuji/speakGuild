import { Directory, Encoding, Filesystem } from '@capacitor/filesystem'
import { localDb } from '@/lib/offline/unified-storage'
import { assetCacheService, type LocalAsset } from '@/lib/offline/asset-cache.service'

const seen = new Map<string, string>()
let currentSession = ''
let pending: Promise<void> | null = null

/** Native playback does not wait for this foreground projection into SQLite. */
export function reconcileNativeAudioReceipts(sessionId: string): Promise<void> {
  if (sessionId !== currentSession) { seen.clear(); currentSession = sessionId }
  if (pending) return pending
  pending = (async () => {
    const directory = 'native-learning-audio/receipts'
    const listing = await Filesystem.readdir({ path: directory, directory: Directory.Data }).catch(() => ({ files: [] }))
    const stamp = (file: { mtime?: number; size?: number }) => `${file.mtime ?? 0}:${file.size ?? 0}`
    const mark = (file: { name: string; mtime?: number; size?: number }) => {
      if (currentSession === sessionId) seen.set(file.name, stamp(file))
    }
    for (const file of listing.files.filter(file => file.name.endsWith('.json') && seen.get(file.name) !== stamp(file)).slice(0, 32)) {
      if (currentSession !== sessionId) break
      let receipt: { assetId: string; revision: string; relativePath: string; sha256: string; remoteURL?: string }
      try {
        const loaded = await Filesystem.readFile({
          path: directory + '/' + file.name, directory: Directory.Data, encoding: Encoding.UTF8,
        })
        receipt = JSON.parse(typeof loaded.data === 'string' ? loaded.data : await loaded.data.text())
        const expectedPath = new RegExp('^offline-assets/' + receipt.sha256 + '\\.(mp3|m4a|aac|wav|caf|mp4)$')
        if (typeof receipt.assetId !== 'string' || !/^[a-f0-9]{64}$/.test(receipt.sha256)
          || !expectedPath.test(receipt.relativePath)) { mark(file); continue }
      } catch { mark(file); continue }
      const resolved = await Promise.all([
        Filesystem.getUri({ path: receipt.relativePath, directory: Directory.Data }),
        Filesystem.stat({ path: receipt.relativePath, directory: Directory.Data }),
      ]).catch(() => null)
      // Receipts outlive cache eviction. One stale file must not block newer audio.
      if (!resolved) { mark(file); continue }
      const [uri, stat] = resolved
      if (currentSession !== sessionId) break
      const now = new Date().toISOString()
      const url = typeof receipt.remoteURL === 'string' && /^https?:\/\//.test(receipt.remoteURL)
        ? receipt.remoteURL : 'asset://' + encodeURIComponent(receipt.assetId)
      await localDb.put<LocalAsset & { size: number }>('local_assets', {
        id: receipt.sha256, assetId: receipt.sha256, sha256: receipt.sha256, remoteUrl: url,
        localPath: receipt.relativePath, localUri: uri.uri, status: 'ready',
        size: stat.size, downloadedAt: now, lastAccessedAt: now,
      })
      // External URLs use url:<stable URL digest> as their native ID. The old
      // cache facade looks up that digest directly; preserve both aliases even
      // though the native receipt no longer carries a remote playback URL.
      const urlDigest = /^url:([a-f0-9]{64})$/.exec(receipt.assetId)?.[1]
      await assetCacheService.addAliases(receipt.sha256, {
        url, assetId: receipt.assetId, alias: urlDigest, sha256: receipt.sha256,
      })
      mark(file)
    }
  })().finally(() => { pending = null })
  return pending
}
