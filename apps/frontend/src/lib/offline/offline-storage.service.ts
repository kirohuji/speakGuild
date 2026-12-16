import { STATISTICS_TABLES } from './sqlite/statistics-schema'
import { Directory, Filesystem } from '@capacitor/filesystem'
import { hasAppFilesystem } from '@/lib/native'
import { localDb } from './unified-storage'
import type { InstalledLearningPack } from './learning-pack.service'
import { learningPackService } from './learning-pack.service'
import { deferredPackAssetService } from './deferred-pack-asset.service'
import type { LocalAsset } from './asset-cache.service'
import type { TableName } from './sqlite/schema'
import type { SyncOutboxItem } from './sync-outbox'
import { warmupEmbeddingCacheRepository } from '@/lib/local-ai/warmup-embedding-cache.repository'

export type OfflineCacheCategory = 'packs' | 'assets' | 'dictionary' | 'practice' | 'all'

const USER_SCOPED_TABLES: TableName[] = [
  'my_learning_units',
  'expression_entries',
  'learning_notebooks',
  'learning_notebook_items',
  'user_progress',
  'practice_records',
  'script_practice_records',
  'script_works',
  'warmup_records',
  'warmup_record_entries',
  'daily_activity',
  'daily_progress',
  'daily_practice_items',
  'daily_practice_runs',
  'daily_practice_attempts',
  // Draft answers and cached review sessions contain user-authored content.
  'topic_sessions',
  'topic_submissions',
  'outbox',
  ...STATISTICS_TABLES,
]

const USER_SCOPED_KV_KEYS = new Set([
  'practice-records-cache:loaded',
  'practice-data-reset-at',
])

/** kv 表中按前缀归属当前用户的 key */
const USER_SCOPED_KV_PREFIXES = [
  'check-in:',
  'user-recording:',
  'session-map:',
  'expression-cache:',
  'sync:user:',
  'user_profile:',
]

export interface OfflineStorageStats {
  downloadedPackCount: number
  downloadedPackBytes: number
  offlineVocabularyCount: number
  offlineChunkCount: number
  offlinePatternCount: number
  localAssetCount: number
  localAssetBytes: number
  audioAssetCount: number
  audioAssetBytes: number
  imageAssetCount: number
  imageAssetBytes: number
  otherAssetCount: number
  otherAssetBytes: number
  dictionaryEntryCount: number
  dictionaryBytes: number
  expressionEntryCount: number
  expressionBytes: number
  embeddingCacheCount: number
  embeddingCacheBytes: number
  pendingOutboxCount: number
  totalCacheBytes: number
}

export interface OfflineStorageDetails {
  assets: {
    audio: { count: number; bytes: number }
    image: { count: number; bytes: number }
    other: { count: number; bytes: number }
    failed: { count: number; bytes: number }
  }
  packs: Array<{
    packId: string
    title: string
    version: number
    manifestVersion: number
    status: InstalledLearningPack['status']
    packageType?: string
    contentMode?: string
    installedAt: string | null
    updatedAt: string
    bytes: number
    topicCount: number
    scriptCount: number
    vocabularyCount: number
    chunkCount: number
    patternCount: number
    assetCount: number
    lastError?: string
  }>
  outbox: SyncOutboxItem[]
}

function approximateJsonBytes(value: unknown): number {
  try {
    return new Blob([JSON.stringify(value)]).size
  } catch {
    return 0
  }
}

function sumJsonBytes(values: unknown[]): number {
  return values.reduce<number>((sum, value) => sum + approximateJsonBytes(value), 0)
}

function assetExtension(asset: LocalAsset) {
  const source = `${asset.localPath ?? ''} ${asset.remoteUrl ?? ''}`.toLowerCase()
  const match = source.match(/\.([a-z0-9]{2,5})(?:$|[?#\s])/i)
  return match?.[1]?.toLowerCase() ?? ''
}

function assetKind(asset: LocalAsset): 'audio' | 'image' | 'other' {
  const mimeType = asset.mimeType?.toLowerCase() ?? ''
  const ext = assetExtension(asset)
  if (mimeType.startsWith('audio/') || ['mp3', 'm4a', 'aac', 'ogg', 'opus', 'wav', 'webm', 'mp4'].includes(ext)) return 'audio'
  if (mimeType.startsWith('image/') || ['png', 'jpg', 'jpeg', 'webp', 'gif', 'svg', 'avif'].includes(ext)) return 'image'
  return 'other'
}

function summarizeAssets(assets: LocalAsset[]) {
  const summary = {
    audio: { count: 0, bytes: 0 },
    image: { count: 0, bytes: 0 },
    other: { count: 0, bytes: 0 },
    failed: { count: 0, bytes: 0 },
  }

  // local_assets contains lookup aliases (URL / fileAssetId) for one physical
  // file. Count each canonical asset only once; otherwise a 13.7 MB package is
  // displayed as roughly 27.4 MB even though it was written once.
  const physicalAssets = new Map<string, LocalAsset>()
  for (const asset of assets) {
    const canonicalId = asset.assetId || asset.id
    const current = physicalAssets.get(canonicalId)
    if (!current || asset.id === canonicalId) physicalAssets.set(canonicalId, asset)
  }

  for (const asset of physicalAssets.values()) {
    const bytes = Number(asset.size ?? 0)
    if (asset.status !== 'ready') {
      if (asset.status === 'failed') {
        summary.failed.count += 1
        summary.failed.bytes += bytes
      }
      continue
    }
    const kind = assetKind(asset)
    summary[kind].count += 1
    summary[kind].bytes += bytes
  }

  return summary
}

async function clearTables(tableNames: TableName[]): Promise<void> {
  for (const tableName of tableNames) {
    await localDb.clear(tableName)
  }
}

async function clearAssetFiles(): Promise<void> {
  if (!hasAppFilesystem()) return
  const { assertLearningAudioPathNotInUse } = await import('../native/learning-audio-resource-lease')
  await assertLearningAudioPathNotInUse('offline-assets/')
  await assertLearningAudioPathNotInUse('learning-packs/')

  try {
    await Filesystem.rmdir({ path: 'offline-assets', directory: Directory.Data, recursive: true })
  } catch {
    // Directory may not exist.
  }
  try {
    await Filesystem.rmdir({ path: 'learning-packs', directory: Directory.Data, recursive: true })
  } catch {
    // Directory may not exist.
  }
  await deferredPackAssetService.clearOpenZips()
}

function isUserScopedLocalStorageKey(key: string): boolean {
  return ['guided-progress:', 'guided-session:', 'manyu:novel-progress:', 'nqtr-save:', 'story-episode-passed:'].some(prefix => key.startsWith(prefix))
    || ['manyu-search-history', 'learning-library:last-notebook-id', 'manyu:today-teaching-hint-seen'].includes(key)
}

function clearPracticeLocalStorageKeys(): void {
  if (typeof localStorage === 'undefined') return
  for (const key of Object.keys(localStorage)) {
    if (
      key.startsWith('guided-progress:')
      || key.startsWith('guided-session:')
      || key.startsWith('manyu:novel-progress:')
      || key.startsWith('nqtr-save:')
      || key.startsWith('story-episode-passed:')
    ) {
      localStorage.removeItem(key)
    }
  }
}

function clearUserScopedLocalStorageKeys(): void {
  clearPracticeLocalStorageKeys()
  if (typeof localStorage === 'undefined') return
  localStorage.removeItem('manyu-search-history')
  localStorage.removeItem('learning-library:last-notebook-id')
  localStorage.removeItem('manyu:today-teaching-hint-seen')
}

export const offlineStorageService = {
  /** Preserve legacy rows before clearing an unidentified account's active space. */
  async archiveUserData(archiveId: string): Promise<void> {
    const key = `offline-account-archive:${archiveId}`
    let archive = await localDb.get<any>('kv', key)
    if (!archive) {
      const tables = await localDb.snapshotTables(USER_SCOPED_TABLES)
      const kv = (await localDb.list<any>('kv')).filter(item => USER_SCOPED_KV_KEYS.has(item.id)
        || USER_SCOPED_KV_PREFIXES.some(prefix => item.id.startsWith(prefix)))
      const localStorageData: Record<string, string> = {}
      if (typeof localStorage !== 'undefined') for (const name of Object.keys(localStorage)) {
        if (isUserScopedLocalStorageKey(name)) localStorageData[name] = localStorage.getItem(name)
      }
      archive = { id: key, format: 'sqlite-rows-v1', createdAt: new Date().toISOString(), tables, kv, localStorageData, ready: false }
      await localDb.put('kv', archive)
    }
    if (archive.ready) return
    if (hasAppFilesystem()) {
      const root = await Filesystem.readdir({ path: '', directory: Directory.Data })
      if (root.files.some(file => file.name === 'user-recordings')) {
        const target = `offline-account-archives/${archiveId}`
        await Filesystem.mkdir({ path: target, directory: Directory.Data, recursive: true })
        await Filesystem.rename({ from: 'user-recordings', to: `${target}/user-recordings`, directory: Directory.Data, toDirectory: Directory.Data })
      }
    }
    await localDb.put('kv', { ...archive, ready: true, recordingsDirectory: `offline-account-archives/${archiveId}/user-recordings` })
  },

  async inspectUserData(): Promise<{ hasData: boolean; ownerIds: string[] }> {
    let hasData = false
    const ownerIds = new Set<string>()
    for (const table of USER_SCOPED_TABLES) {
      if (await localDb.count(table)) hasData = true
    }
    for (const row of await localDb.list<any>('outbox')) {
      const owner = row.payload?.ownerId
      if (typeof owner === 'string' && owner) ownerIds.add(owner)
    }
    for (const row of await localDb.list<any>('kv')) {
      if (USER_SCOPED_KV_KEYS.has(row.id) || USER_SCOPED_KV_PREFIXES.some(prefix => String(row.id).startsWith(prefix))) hasData = true
      if (String(row.id).startsWith('user_profile:')) ownerIds.add(String(row.id).slice('user_profile:'.length))
    }
    return { hasData, ownerIds: [...ownerIds] }
  },
  /**
   * Clear data that belongs to the signed-in user while keeping reusable offline
   * resources such as installed learning packs, downloaded assets, dictionaries,
   * and local AI/STT model files.
   */
  async clearUserData(): Promise<void> {
    const { isFavoriteAudioPackId } = await import('./favorite-audio-pin.service')
    const { assetCacheService } = await import('./asset-cache.service')
    const favoriteRefs = (await localDb.list<any>('asset_refs')).filter((ref) => isFavoriteAudioPackId(ref.packId))
    const favoriteShas = [...new Set(favoriteRefs.map((ref) => String(ref.sha256 ?? '')).filter(Boolean))]
    await localDb.deleteWhere<any>('asset_refs', (ref) => isFavoriteAudioPackId(ref.packId))

    await clearTables(USER_SCOPED_TABLES)
    await localDb.deleteWhere<any>('kv', (item) => {
      const id = String(item.id ?? '')
      return USER_SCOPED_KV_KEYS.has(id)
        || USER_SCOPED_KV_PREFIXES.some((prefix) => id.startsWith(prefix))
    })
    clearUserScopedLocalStorageKeys()
    if (hasAppFilesystem()) await Filesystem.rmdir({ path: 'user-recordings', directory: Directory.Data, recursive: true }).catch(() => undefined)

    await Promise.all(favoriteShas.map((sha256) => assetCacheService.releaseIfUnreferenced(sha256)))
  },

  async getStats(): Promise<OfflineStorageStats> {
    const [
      packs,
      unitDetails,
      inkScripts,
      offlineVocabularies,
      offlineChunks,
      offlinePatterns,
      offlineContentRefs,
      assets,
      dictionaries,
      expressions,
      outbox,
      embeddingStats,
    ] = await Promise.all([
      localDb.list<InstalledLearningPack>('downloaded_packs'),
      localDb.list<any>('downloaded_unit_details'),
      localDb.list<any>('ink_scripts'),
      localDb.list<any>('offline_vocabularies'),
      localDb.list<any>('offline_chunks'),
      localDb.list<any>('offline_patterns'),
      localDb.list<any>('offline_content_refs'),
      localDb.list<LocalAsset>('local_assets'),
      localDb.list<any>('dictionary_entries'),
      localDb.list<any>('expression_entries'),
      localDb.list<any>('outbox'),
      warmupEmbeddingCacheRepository.getStats(),
    ])

    const installedPacks = packs.filter((pack) => pack.status === 'installed')
    const installedPackIds = new Set(installedPacks.map((pack) => pack.packId))
    const downloadedUnitDetails = unitDetails.filter((item) => {
      const id = String(item?.id ?? '')
      const unitId = String(item?.unitId ?? '')
      return installedPackIds.has(id) || installedPackIds.has(unitId)
    })
    const downloadedInkScripts = inkScripts.filter((item) => installedPackIds.has(String(item?.unitId ?? '')))
    const downloadedContentRefs = offlineContentRefs.filter((item) => installedPackIds.has(String(item?.packId ?? '')))
    const downloadedContentIds = {
      vocab: new Set(downloadedContentRefs.filter((item) => item.kind === 'vocab').map((item) => String(item.contentId))),
      chunk: new Set(downloadedContentRefs.filter((item) => item.kind === 'chunk').map((item) => String(item.contentId))),
      pattern: new Set(downloadedContentRefs.filter((item) => item.kind === 'pattern').map((item) => String(item.contentId))),
    }
    const downloadedVocabularies = offlineVocabularies.filter((item) => downloadedContentIds.vocab.has(String(item.id)))
    const downloadedChunks = offlineChunks.filter((item) => downloadedContentIds.chunk.has(String(item.id)))
    const downloadedPatterns = offlinePatterns.filter((item) => downloadedContentIds.pattern.has(String(item.id)))
    const assetSummary = summarizeAssets(assets)

    const downloadedPackBytes = sumJsonBytes([
      ...installedPacks,
      ...downloadedUnitDetails,
      ...downloadedInkScripts,
      ...downloadedVocabularies,
      ...downloadedChunks,
      ...downloadedPatterns,
      ...downloadedContentRefs,
    ])
    const dictionaryBytes = sumJsonBytes(dictionaries)
    const expressionBytes = sumJsonBytes(expressions)
    const localAssetCount = assetSummary.audio.count + assetSummary.image.count + assetSummary.other.count
    const localAssetBytes = assetSummary.audio.bytes + assetSummary.image.bytes + assetSummary.other.bytes

    return {
      downloadedPackCount: installedPacks.length,
      offlineVocabularyCount: downloadedVocabularies.length,
      offlineChunkCount: downloadedChunks.length,
      offlinePatternCount: downloadedPatterns.length,
      localAssetCount,
      localAssetBytes,
      audioAssetCount: assetSummary.audio.count,
      audioAssetBytes: assetSummary.audio.bytes,
      imageAssetCount: assetSummary.image.count,
      imageAssetBytes: assetSummary.image.bytes,
      otherAssetCount: assetSummary.other.count,
      otherAssetBytes: assetSummary.other.bytes,
      downloadedPackBytes,
      dictionaryEntryCount: dictionaries.length,
      dictionaryBytes,
      expressionEntryCount: expressions.length,
      expressionBytes,
      embeddingCacheCount: embeddingStats.count,
      embeddingCacheBytes: embeddingStats.bytes,
      pendingOutboxCount: outbox.filter((item) => item.status === 'pending' || item.status === 'failed').length,
      totalCacheBytes: downloadedPackBytes + localAssetBytes + dictionaryBytes + expressionBytes + embeddingStats.bytes,
    }
  },

  async getDetails(): Promise<OfflineStorageDetails> {
    const [packs, unitDetails, inkScripts, offlineVocabularies, offlineChunks, offlinePatterns, offlineContentRefs, assets, outbox] = await Promise.all([
      localDb.list<InstalledLearningPack>('downloaded_packs'),
      localDb.list<any>('downloaded_unit_details'),
      localDb.list<any>('ink_scripts'),
      localDb.list<any>('offline_vocabularies'),
      localDb.list<any>('offline_chunks'),
      localDb.list<any>('offline_patterns'),
      localDb.list<any>('offline_content_refs'),
      localDb.list<LocalAsset>('local_assets'),
      localDb.list<SyncOutboxItem>('outbox'),
    ])

    const packDetails = packs
      .filter((pack) => pack.status === 'installed' || pack.status === 'failed' || pack.status === 'installing')
      .map((pack) => {
        const relatedUnitDetails = unitDetails.filter((item) => {
          const id = String(item?.id ?? '')
          const unitId = String(item?.unitId ?? '')
          return id === pack.packId || unitId === pack.packId
        })
        const relatedInkScripts = inkScripts.filter((item) => String(item?.unitId ?? '') === pack.packId)
        const unitDetail = relatedUnitDetails.find((item) => String(item?.id ?? '') === pack.packId)
          ?? relatedUnitDetails.find((item) => item?.detail && String(item?.detail?.id ?? '') === pack.packId)
        const packageType = unitDetail?.packageType ?? unitDetail?.detail?.packageType
        const contentMode = pack.manifest?.contentMode ?? unitDetail?.contentMode ?? unitDetail?.detail?.contentMode
        const storyEpisodes = unitDetail?.storyEpisodes ?? unitDetail?.detail?.storyEpisodes
        const relatedRefs = offlineContentRefs.filter((item) => String(item?.packId ?? '') === pack.packId)
        const vocabIds = new Set(relatedRefs.filter((item) => item.kind === 'vocab').map((item) => String(item.contentId)))
        const chunkIds = new Set(relatedRefs.filter((item) => item.kind === 'chunk').map((item) => String(item.contentId)))
        const patternIds = new Set(relatedRefs.filter((item) => item.kind === 'pattern').map((item) => String(item.contentId)))
        const relatedVocabularies = offlineVocabularies.filter((item) => vocabIds.has(String(item.id)))
        const relatedChunks = offlineChunks.filter((item) => chunkIds.has(String(item.id)))
        const relatedPatterns = offlinePatterns.filter((item) => patternIds.has(String(item.id)))
        return {
          packId: pack.packId,
          title: pack.title,
          version: pack.version,
          manifestVersion: pack.manifest?.version ?? pack.version,
          status: pack.status,
          packageType,
          contentMode,
          installedAt: pack.installedAt,
          updatedAt: pack.updatedAt,
          bytes: sumJsonBytes([
            pack,
            ...relatedUnitDetails,
            ...relatedInkScripts,
            ...relatedVocabularies,
            ...relatedChunks,
            ...relatedPatterns,
            ...relatedRefs,
          ]),
          topicCount: pack.manifest?.topics?.length ?? relatedUnitDetails.filter((item) => item?.topicId).length,
          scriptCount: Array.isArray(storyEpisodes)
            ? storyEpisodes.length
            : pack.manifest?.storyEpisodes?.length ?? 0,
          vocabularyCount: vocabIds.size || pack.manifest?.vocabularies?.length || 0,
          chunkCount: chunkIds.size || pack.manifest?.chunks?.length || 0,
          patternCount: patternIds.size || pack.manifest?.sentencePatterns?.length || 0,
          assetCount: pack.manifest?.assets?.length ?? 0,
          lastError: pack.lastError,
        }
      })
      .sort((a, b) => (b.installedAt ?? b.updatedAt).localeCompare(a.installedAt ?? a.updatedAt))

    return {
      assets: summarizeAssets(assets),
      packs: packDetails,
      outbox: outbox
        .filter((item) => item.status === 'pending' || item.status === 'failed' || item.status === 'syncing')
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
    }
  },

  async clearPack(packId: string): Promise<void> {
    await learningPackService.uninstall(packId)
  },

  async clearCategory(category: OfflineCacheCategory): Promise<void> {
    if (category === 'all' || category === 'packs' || category === 'assets') {
      const { assertLearningAudioPathNotInUse } = await import('../native/learning-audio-resource-lease')
      await assertLearningAudioPathNotInUse('offline-assets/')
      await assertLearningAudioPathNotInUse('learning-packs/')
    }
    if (category === 'all') {
      await this.clearCategory('packs')
      await this.clearCategory('assets')
      await this.clearCategory('dictionary')
      await warmupEmbeddingCacheRepository.clear()
      return
    }

    if (category === 'practice') {
      // Learning progress, Today runs, attempts, and records are user data—not cache.
      // Never remove them from a storage-management action; doing so makes an
      // in-progress 1/10 run depend on a fragile remote restore path.
      await localDb.deleteWhere<any>('kv', (item) => {
        const id = String(item.id)
        return id.startsWith('practice-ui-cache:') || id === 'practice-records-cache:loaded'
      })
      return
    }

    if (category === 'packs') {
      // Do not clear tables directly: uninstall owns the asset reference-count
      // protocol and removes both asset_refs and unshared physical files.
      const packs = await localDb.list<InstalledLearningPack>('downloaded_packs')
      for (const pack of packs) {
        await learningPackService.uninstallMetadata(pack.packId)
      }
      // Finish queued file GC before the broad directory wipe so journals/jobs
      // are not racing native rmdir.
      await learningPackService.drainPackGcQueue()
      // Repair interrupted/legacy installs that left no downloaded_packs row.
      // Keep favorite:{expressionEntryId} refs so collected audio stays offline.
      const { isFavoriteAudioPackId } = await import('./favorite-audio-pin.service')
      await localDb.deleteWhere<any>('asset_refs', (ref) => !isFavoriteAudioPackId(ref.packId))
      await localDb.clear('deferred_pack_assets')
      await clearTables(['downloaded_packs', 'downloaded_unit_details', 'ink_scripts'])
      await clearTables(['offline_vocabularies', 'offline_chunks', 'offline_patterns', 'offline_content_refs'])
      if (hasAppFilesystem()) {
        await deferredPackAssetService.clearOpenZips()
        await Filesystem.rmdir({ path: 'learning-packs', directory: Directory.Data, recursive: true }).catch(() => undefined)
      }
      return
    }

    if (category === 'assets') {
      const packs = await localDb.list<InstalledLearningPack>('downloaded_packs')
      const now = new Date().toISOString()
      if (packs.length > 0) {
        await localDb.putMany('downloaded_packs', packs.map((pack) => ({
          ...pack,
          status: 'failed' as const,
          lastError: 'assets_cleared_reinstall_required',
          updatedAt: now,
        })))
      }
      await clearAssetFiles()
      // A reference without a file is invalid. Keeping it makes the next pack
      // install deduplicate against a non-existent asset and produce 0 local
      // resource files.
      await localDb.clear('local_assets')
      await localDb.clear('asset_refs')
      await localDb.clear('deferred_pack_assets')
      const [{ useDailyPracticeStore }, { useLearningStore }] = await Promise.all([
        import('@/stores/daily-practice.store'),
        import('@/stores/learning.store'),
      ])
      useDailyPracticeStore.getState().invalidatePlans()
      await useLearningStore.getState().fetchDownloadedPacks()
      return
    }

    if (category === 'dictionary') {
      await localDb.clear('dictionary_entries')
      return
    }

  },

  async clearCache(): Promise<void> {
    await this.clearCategory('all')
  },
}
