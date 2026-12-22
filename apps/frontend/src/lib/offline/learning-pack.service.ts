import { hasAppFilesystem, isCapacitorMobile } from '@/lib/native/platform'
import { assetCacheService, type AssetRef } from './asset-cache.service'
import { deferredLookupKeys, deferredPackAssetService, learningPackZipPath, type DeferredPackAsset } from './deferred-pack-asset.service'
import { invalidateInstalledPackMediaCache } from './installed-pack-media'
import { digestBuffer } from './sha256-worker.service'
import { learningApi } from '@/features/learning/api/learning-api'
import { readStoredTopicDetail, readStoredUnitDetail, writePackProjection } from './learning-pack-read-model'
import { localDb } from './unified-storage'
import { packAuditService, type PackAuditAction } from './pack-audit.service'
import { BlobReader, BlobWriter, TextWriter, Uint8ArrayWriter, ZipReader, type Entry } from '@zip.js/zip.js'
import { learningContentRepository } from './learning-content.repository'
import { Capacitor } from '@capacitor/core'
import { FileTransfer } from '@capacitor/file-transfer'
import { Directory, Filesystem } from '@capacitor/filesystem'
import { Network } from '@capacitor/network'
import { getBearerToken } from '@/features/auth/client'
import { createFileAssetReference, fileAssetIdFromUrl } from '@/lib/file-asset-reference'
import write_blob from 'capacitor-blob-writer'
import { canonicalContentUrl } from './asset-url-identity'
import { createLogger } from './logger'
import { PackInstallPerfSession } from './learning-pack-install-perf'

const logger = createLogger('learning-pack')

function learningPackDownloadUrl(unitId: string) {
  const base = import.meta.env.VITE_API_BASE_URL || '/api/v1/manyu'
  return new URL(`${base.replace(/\/$/, '')}/learning/units/${encodeURIComponent(unitId)}/download-pack`, window.location.origin).toString()
}

export interface LearningPackManifest {
  source?: 'published' | 'dynamic'
  packId: string
  version: number
  title: string
  /** Only practice-mode packs supply Today practice items. */
  packageType?: string
  contentMode?: string
  updatedAt: string
  units: string[]
  topics: string[]
  vocabularies: string[]
  chunks: string[]
  sentencePatterns: string[]
  storyEpisodes: string[]
  inkScripts: string[]
  assets: AssetRef[]
  files?: Record<string, string>
  formatVersion?: number
  failedAssets?: Array<{ url: string; reason: string }>
}

export interface InstalledLearningPack {
  id: string
  packId: string
  version: number
  title: string
  manifest: LearningPackManifest
  status: 'installing' | 'installed' | 'failed'
  installedAt: string | null
  updatedAt: string
  lastError?: string
}

export interface LearningPackInstallProgress {
  label?: string
  current?: number
  total?: number
  currentItem?: string
  /** Zip download bytes (downloading step only). */
  loadedBytes?: number
  totalBytes?: number
}

export type LearningPackInstallProgressHandler = (
  step: string,
  progress: number,
  detail?: LearningPackInstallProgress,
) => void

function orderParsedTopicDetails(topicDetails: any[], topicIds?: string[]) {
  if (topicIds?.length) {
    const byId = new Map(topicDetails.map((detail) => [detail?.topic?.id, detail]))
    const ordered = topicIds.map((topicId) => byId.get(topicId)).filter(Boolean)
    const seen = new Set(topicIds)
    return [...ordered, ...topicDetails.filter((detail) => detail?.topic?.id && !seen.has(detail.topic.id))]
  }
  return [...topicDetails].sort((left, right) => {
    const leftOrder = left?.topic?.sortOrder
    const rightOrder = right?.topic?.sortOrder
    if (typeof leftOrder === 'number' && typeof rightOrder === 'number' && leftOrder !== rightOrder) {
      return leftOrder - rightOrder
    }
    return 0
  })
}

function throwIfAborted(signal?: AbortSignal) {
  if (signal?.aborted) throw new DOMException('Learning pack download cancelled', 'AbortError')
}

function chunkArray<T>(values: T[], size: number): T[][] {
  const chunks: T[][] = []
  for (let index = 0; index < values.length; index += size) chunks.push(values.slice(index, index + size))
  return chunks
}

function pushUrlAsset(assets: AssetRef[], url?: string | null, role?: AssetRef['role']) {
  if (!url || url.startsWith('blob:') || url.startsWith('data:')) return
  if (assets.some((asset) => asset.url === url)) return
  assets.push({ url, role })
}

function debugError(error: unknown) {
  if (error instanceof Error) {
    return {
      name: error.name,
      message: error.message,
      stack: error.stack,
    }
  }
  return error
}

function debugErrorMessage(error: unknown) {
  const detail = debugError(error)
  return typeof detail === 'string' ? detail : JSON.stringify(detail)
}

function createTimer(_scope?: string) {
  return {
    lap(_label: string, _extra?: Record<string, unknown>) {},
    done(_extra?: Record<string, unknown>) {},
  }
}

function summarizeZipEntries(entries: Map<string, Entry>) {
  const paths = [...entries.keys()]
  return {
    count: paths.length,
    hasPackManifest: entries.has('pack-manifest.json'),
    hasChecksums: entries.has('checksums.json'),
    hasScene: entries.has('content/scene.json'),
    topicCount: paths.filter((path) => path.startsWith('content/topics/') && path.endsWith('.json')).length,
    inkCount: paths.filter((path) => path.startsWith('content/inks/') && path.endsWith('.json')).length,
    assetCount: paths.filter(isAssetPath).length,
    firstPaths: paths.slice(0, 30),
  }
}

async function persistUnitContent(unitDetail: any, topicDetails: any[]) {
  let inkCount = 0
  for (const topicDetail of topicDetails) {
    if (!topicDetail?.inkScript) continue
    await localDb.put('ink_scripts', {
      id: topicDetail.inkScript.id,
      topicId: topicDetail.topic.id,
      unitId: unitDetail.id,
      ...topicDetail.inkScript,
      updatedAt: new Date().toISOString(),
    })
    inkCount++
  }
  await writePackProjection(unitDetail, topicDetails)
  logger.info(`  SQLite: ${topicDetails.length} 个 topic, ${inkCount} 个 ink_script，文档和流水线分行存放`)
}

/**
 * Compute SHA-256 digest of a buffer.
 *
 * Always use the project's pure-JS implementation. Capacitor live reload can
 * run from HTTP, where Web Crypto is unavailable; a single implementation also
 * guarantees identical hashes in development and production.
 */
async function digest(buffer: ArrayBuffer): Promise<string> {
  return digestBuffer(buffer)
}

function normalizeZipPath(path: string) {
  return path.replace(/\\/g, '/').replace(/^\/+/, '')
}

function safeFilePart(value: string) {
  return value.replace(/[^a-zA-Z0-9._-]+/g, '_').replace(/^_+|_+$/g, '') || 'file'
}

function isAssetPath(path: string) {
  return normalizeZipPath(path).startsWith('assets/')
}

/** Word pronunciation + example audio — large and slow to extract on web IndexedDB. */
function isSkippableWebVocabularyAudioRole(role?: string | null) {
  return role === 'vocabulary_pronunciation_us'
    || role === 'vocabulary_pronunciation_uk'
    || role === 'vocabulary_example_audio'
}

function isSkippableWebVocabularyAudioPath(path: string) {
  const normalized = normalizeZipPath(path)
  return normalized.startsWith('assets/vocabulary_pronunciation_us/')
    || normalized.startsWith('assets/vocabulary_pronunciation_uk/')
    || normalized.startsWith('assets/vocabulary_example_audio/')
}

/**
 * Web skips vocabulary pronunciation/example-audio install/uninstall (playback
 * already falls back to signed URLs). Native indexes deferred rows; materialize
 * on demand (resolve/preload).
 * Exported for unit tests.
 */
export function shouldSkipWebVocabularyAudio(asset?: Pick<AssetRef, 'role' | 'path'> | null, path?: string) {
  if (hasAppFilesystem()) return false
  if (isSkippableWebVocabularyAudioRole(asset?.role)) return true
  return isSkippableWebVocabularyAudioPath(path ?? asset?.path ?? '')
}

function isSkippableWebVocabularyAudioAssetRef(ref: { logicalPath?: string | null; data?: unknown }) {
  if (isSkippableWebVocabularyAudioPath(String(ref.logicalPath ?? ''))) return true
  try {
    const raw = ref.data
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw
    return isSkippableWebVocabularyAudioRole(
      parsed && typeof parsed === 'object' ? (parsed as { role?: string }).role : null,
    )
  } catch {
    return false
  }
}

/** Preserve the persisted asset:// URL (including a possible suffix) that UI playback uses. */
function collectContentAssetUrls(value: unknown, output = new Map<string, string>()): Map<string, string> {
  if (typeof value === 'string') {
    const id = fileAssetIdFromUrl(value)
    if (id && !output.has(id)) output.set(id, value)
    return output
  }
  if (Array.isArray(value)) {
    for (const item of value) collectContentAssetUrls(item, output)
    return output
  }
  if (value && typeof value === 'object') {
    for (const item of Object.values(value as Record<string, unknown>)) collectContentAssetUrls(item, output)
  }
  return output
}

interface DownloadedUnitZip {
  blob: Blob
  /** Native FileTransfer destination, promoted by rename once the manifest is trusted. */
  temporaryPath?: string
}

async function retainPackZip(packId: string, version: number, zip: DownloadedUnitZip) {
  const directory = `learning-packs/${packId}`
  const partial = `${directory}/${version}.zip.partial`
  const target = learningPackZipPath(packId, version)
  const previous = `${directory}/${version}.zip.previous`

  // A failed same-version reinstall must never remove the only source archive
  // of already-installed deferred pronunciations. Repair an interrupted prior
  // exchange before starting a new one.
  const targetExists = await Filesystem.stat({ path: target, directory: Directory.Data }).then(() => true).catch(() => false)
  const previousExists = await Filesystem.stat({ path: previous, directory: Directory.Data }).then(() => true).catch(() => false)
  if (!targetExists && previousExists) {
    await Filesystem.rename({ from: previous, to: target, directory: Directory.Data })
  } else if (targetExists && previousExists) {
    await Filesystem.deleteFile({ path: previous, directory: Directory.Data }).catch(() => undefined)
  }

  // Both download paths first produce a same-directory partial file.
  await Filesystem.deleteFile({ path: partial, directory: Directory.Data }).catch(() => undefined)
  if (zip.temporaryPath) {
    await Filesystem.rename({ from: zip.temporaryPath, to: partial, directory: Directory.Data })
  } else {
    await write_blob({ path: partial, directory: Directory.Data, blob: zip.blob, recursive: true })
  }

  const hasCurrent = await Filesystem.stat({ path: target, directory: Directory.Data }).then(() => true).catch(() => false)
  if (hasCurrent) await Filesystem.rename({ from: target, to: previous, directory: Directory.Data })
  try {
    await Filesystem.rename({ from: partial, to: target, directory: Directory.Data })
  } catch (error) {
    if (hasCurrent) await Filesystem.rename({ from: previous, to: target, directory: Directory.Data }).catch(() => undefined)
    throw error
  }
  if (hasCurrent) await Filesystem.deleteFile({ path: previous, directory: Directory.Data }).catch(() => undefined)
}

async function removePartialPackZips(packId: string) {
  if (!hasAppFilesystem()) return
  try {
    const listing = await Filesystem.readdir({ path: `learning-packs/${packId}`, directory: Directory.Data }) as any
    await Promise.all((listing.files ?? [])
      .filter((file: any) => String(file.name ?? '').endsWith('.partial'))
      .map((file: any) => Filesystem.deleteFile({
        path: `learning-packs/${packId}/${file.name}`,
        directory: Directory.Data,
      }).catch(() => undefined)))
  } catch {
    // No retained archive directory yet.
  }
}

async function restoreReferencedPreviousPackZips(packId: string) {
  if (!hasAppFilesystem()) return
  const deferred = await localDb.findByIndex<DeferredPackAsset>('deferred_pack_assets', 'pack_id', packId)
  for (const version of new Set(deferred.filter((asset) => asset.status === 'deferred').map((asset) => asset.sourceZipVersion))) {
    const target = learningPackZipPath(packId, version)
    const previous = `learning-packs/${packId}/${version}.zip.previous`
    const targetExists = await Filesystem.stat({ path: target, directory: Directory.Data }).then(() => true).catch(() => false)
    if (targetExists) continue
    const previousExists = await Filesystem.stat({ path: previous, directory: Directory.Data }).then(() => true).catch(() => false)
    if (previousExists) await Filesystem.rename({ from: previous, to: target, directory: Directory.Data }).catch(() => undefined)
  }
}

async function pruneUnreferencedPackZips(packId: string) {
  if (!hasAppFilesystem()) return
  const [pack, deferred] = await Promise.all([
    localDb.get<InstalledLearningPack>('downloaded_packs', packId),
    localDb.findByIndex<DeferredPackAsset>('deferred_pack_assets', 'pack_id', packId),
  ])
  const retainedVersions = new Set<number>([
    ...(pack?.status === 'installed' ? [pack.version] : []),
    ...deferred.filter((asset) => asset.status === 'deferred').map((asset) => asset.sourceZipVersion),
  ])
  try {
    const listing = await Filesystem.readdir({ path: `learning-packs/${packId}`, directory: Directory.Data }) as any
    await Promise.all((listing.files ?? []).map(async (file: any) => {
      const name = String(file.name ?? '')
      const versionMatch = name.match(/^(\d+)\.zip$/)
      const previousMatch = name.match(/^(\d+)\.zip\.previous$/)
      // A failed restore leaves the only copy under .previous. Keep it while
      // deferred rows still reference that version and the official zip is absent.
      if (previousMatch && retainedVersions.has(Number(previousMatch[1]))) {
        const officialExists = await Filesystem.stat({
          path: learningPackZipPath(packId, Number(previousMatch[1])),
          directory: Directory.Data,
        }).then(() => true).catch(() => false)
        if (!officialExists) return
      }
      if (name.endsWith('.partial') || previousMatch || (versionMatch && !retainedVersions.has(Number(versionMatch[1])))) {
        await Filesystem.deleteFile({ path: `learning-packs/${packId}/${name}`, directory: Directory.Data }).catch(() => undefined)
      }
    }))
  } catch {
    // Nothing to prune.
  }
}

async function cleanupObsoletePackAssetRefs(packId: string, manifest: LearningPackManifest) {
  // Web never installs vocabulary pronunciations/example audio, so treat them as undeclared
  // and drop leftovers from older installs. Native keeps every declared sha.
  const declared = new Set(
    (manifest.assets ?? [])
      .filter((asset) => !shouldSkipWebVocabularyAudio(asset))
      .map((asset) => asset.sha256)
      .filter(Boolean),
  )
  const refs = await localDb.findByIndex<any>('asset_refs', 'pack_id', packId)
  for (const ref of refs) {
    if (declared.has(ref.sha256)) continue
    await localDb.delete('asset_refs', ref.id)
    await assetCacheService.releaseIfUnreferenced(ref.sha256)
  }
}

/** 从文件路径或 URL 提取扩展名 */
function extensionFrom(urlOrPath: string, mimeType?: string | null) {
  const match = urlOrPath.match(/\.([a-z0-9]{2,5})$/i)
  if (match) return match[1].toLowerCase()
  if (mimeType?.includes('png')) return 'png'
  if (mimeType?.includes('jpeg') || mimeType?.includes('jpg')) return 'jpg'
  if (mimeType?.includes('webp')) return 'webp'
  if (mimeType?.includes('mpeg')) return 'mp3'
  return 'bin'
}

async function readEntryText(entry: Entry) {
  const readable = entry as Entry & { getData?: (writer: TextWriter) => Promise<string> }
  if (!readable.getData) throw new Error(`Zip entry is not readable: ${entry.filename}`)
  return readable.getData(new TextWriter())
}

async function readEntryBuffer(entry: Entry) {
  const readable = entry as Entry & {
    getData?: (writer: BlobWriter | Uint8ArrayWriter) => Promise<Blob | Uint8Array>
  }
  if (!readable.getData) throw new Error(`Zip entry is not readable: ${entry.filename}`)
  // Prefer Uint8ArrayWriter to avoid Blob → ArrayBuffer extra copy on large JSON entries.
  try {
    const bytes = await readable.getData(new Uint8ArrayWriter()) as Uint8Array
    return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
  } catch {
    const blob = await readable.getData(new BlobWriter()) as Blob
    return blob.arrayBuffer()
  }
}

async function readJsonEntry<T = any>(entries: Map<string, Entry>, path: string): Promise<T> {
  const entry = entries.get(path)
  if (!entry) throw new Error(`Pack is missing ${path}`)
  const buffer = await readEntryBuffer(entry)
  return JSON.parse(new TextDecoder().decode(buffer)) as T
}

async function verifyEntry(path: string, buffer: ArrayBuffer, checksums?: Record<string, string>) {
  const expected = checksums?.[path]
  if (!expected) return

  const actual = await digest(buffer)
  if (actual.toLowerCase() !== expected.toLowerCase()) {
    throw new Error(`Pack file checksum mismatch: ${path}`)
  }
}

/** Inflate once → checksum → JSON.parse (no TextEncoder round-trip). */
async function readVerifiedJsonEntry<T = any>(
  entry: Entry,
  path: string,
  checksums?: Record<string, string>,
): Promise<T> {
  const buffer = await readEntryBuffer(entry)
  await verifyEntry(path, buffer, checksums)
  return JSON.parse(new TextDecoder().decode(buffer)) as T
}

async function readPackContentFromEntries(
  entries: Map<string, Entry>,
  manifest: LearningPackManifest,
  checksums?: Record<string, string>,
) {
  const sceneEntry = entries.get('content/scene.json')
  let unitDetail: any
  if (sceneEntry) {
    unitDetail = await readVerifiedJsonEntry(sceneEntry, 'content/scene.json', checksums)
  } else {
    unitDetail = await readStoredUnitDetail(manifest.packId)
  }
  if (!unitDetail) throw new Error('Delta pack cannot reconstruct content/scene.json')

  const topicDetails: any[] = []
  for (const topicId of manifest.topics ?? []) {
    const path = `content/topics/${safeFilePart(topicId)}.json`
    const topicEntry = entries.get(path)
    if (topicEntry) {
      topicDetails.push(await readVerifiedJsonEntry(topicEntry, path, checksums))
      continue
    }

    const cachedDetail = await readStoredTopicDetail(topicId)
    if (!cachedDetail) throw new Error(`Delta pack cannot reconstruct topic content: ${topicId}`)
    topicDetails.push(cachedDetail)
  }

  return { unitDetail, topicDetails }
}

async function persistInstalledRecord(manifest: LearningPackManifest): Promise<InstalledLearningPack> {
  const now = new Date().toISOString()
  const installed: InstalledLearningPack = {
    id: manifest.packId,
    packId: manifest.packId,
    version: manifest.version,
    title: manifest.title,
    manifest,
    status: 'installed',
    installedAt: now,
    updatedAt: now,
  }
  logger.info('persist installed downloaded_packs input', {
    packId: installed.packId,
    version: installed.version,
    manifestVersion: installed.manifest?.version,
    title: installed.title,
    status: installed.status,
    installedAt: installed.installedAt,
  })
  await localDb.put('downloaded_packs', installed)
  const saved = await localDb.get<InstalledLearningPack>('downloaded_packs', manifest.packId)
  logger.info('persist installed downloaded_packs saved', {
    packId: saved?.packId,
    version: saved?.version,
    manifestVersion: saved?.manifest?.version,
    title: saved?.title,
    status: saved?.status,
    installedAt: saved?.installedAt,
    updatedAt: saved?.updatedAt,
  })
  return installed
}

async function recordPackAudit(input: {
  packId: string
  action: PackAuditAction
  version: number | null
  previousVersion: number | null
  title?: string
  updateMode?: 'full' | 'delta'
}): Promise<void> {
  try {
    await packAuditService.record(input)
    await packAuditService.cleanup()
  } catch (error) {
    // Auditing must never turn a completed package operation into a failure.
    logger.warn('learning-pack audit write failed', { ...input, error: debugError(error) })
  }
}

type PackOperationKind = 'install' | 'update' | 'uninstall'

interface PackStateSnapshot {
  pack: InstalledLearningPack | null
  unitDetails: any[]
  inkScripts: any[]
  contentRefs: any[]
  vocabularies: any[]
  chunks: any[]
  patterns: any[]
  assetRefs: any[]
  deferredAssets: DeferredPackAsset[]
}

interface PackOperationJournal {
  id: string
  packId: string
  kind: PackOperationKind
  phase: 'prepared' | 'committing'
  snapshot: PackStateSnapshot
  /** Uninstall: sha256 list that must be deleted (crash-safe for GC retry). */
  filesToRemove?: string[]
  createdAt: string
  updatedAt: string
}

function operationJournalId(packId: string) {
  return `learning-pack-operation:${packId}`
}

const PACK_GC_ID_PREFIX = 'learning-pack-gc:'
const PACK_GC_INDEX_ID = 'learning-pack-gc-index'

type PackGcJobStatus = 'pending' | 'running'

interface PackGcJob {
  id: string
  packId: string
  filesToRemove: string[]
  version?: number
  title?: string
  createdAt: string
  status: PackGcJobStatus
}

interface PackGcIndex {
  id: typeof PACK_GC_INDEX_ID
  packIds: string[]
  updatedAt: string
}

function packGcJobId(packId: string) {
  return `${PACK_GC_ID_PREFIX}${packId}`
}

async function readPackGcIndex(): Promise<string[]> {
  const index = await localDb.get<PackGcIndex>('kv', PACK_GC_INDEX_ID)
  return Array.isArray(index?.packIds) ? [...new Set(index.packIds.filter(Boolean))] : []
}

async function writePackGcIndex(packIds: string[]): Promise<void> {
  await localDb.put<PackGcIndex>('kv', {
    id: PACK_GC_INDEX_ID,
    packIds: [...new Set(packIds.filter(Boolean))],
    updatedAt: new Date().toISOString(),
  })
}

/**
 * List GC jobs without scanning every kv row on the hot path.
 * Full-table kv scans hydrate huge pack-operation journals and can freeze the
 * install queue at 0% before the first download progress event.
 */
async function listPackGcJobs(): Promise<PackGcJob[]> {
  const index = await localDb.get<PackGcIndex>('kv', PACK_GC_INDEX_ID)
  // Missing index => one-time legacy rebuild. Present empty index => no jobs,
  // and must NOT fall back to listing all kv rows (journals are huge).
  if (!index) {
    const legacy = (await localDb.list<PackGcJob>('kv')).filter((item) => (
      typeof item?.id === 'string'
      && item.id.startsWith(PACK_GC_ID_PREFIX)
      && item.id !== PACK_GC_INDEX_ID
      && typeof item.packId === 'string'
    ))
    await writePackGcIndex(legacy.map((job) => job.packId))
    return legacy
  }

  const packIds = Array.isArray(index.packIds) ? [...new Set(index.packIds.filter(Boolean))] : []
  const jobs: PackGcJob[] = []
  const livingIds: string[] = []
  for (const packId of packIds) {
    const job = await localDb.get<PackGcJob>('kv', packGcJobId(packId))
    if (job?.packId) {
      jobs.push(job)
      livingIds.push(packId)
    }
  }
  if (livingIds.length !== packIds.length) await writePackGcIndex(livingIds)
  return jobs
}

async function putPackGcJob(job: PackGcJob): Promise<void> {
  await localDb.put('kv', job)
  const packIds = await readPackGcIndex()
  if (!packIds.includes(job.packId)) await writePackGcIndex([...packIds, job.packId])
}

async function deletePackGcJob(packId: string): Promise<void> {
  await localDb.delete('kv', packGcJobId(packId))
  const packIds = await readPackGcIndex()
  if (packIds.includes(packId)) await writePackGcIndex(packIds.filter((id) => id !== packId))
}

async function getPackGcJob(packId: string): Promise<PackGcJob | null> {
  return (await localDb.get<PackGcJob>('kv', packGcJobId(packId))) ?? null
}

async function ensurePackGcJobFromUninstallJournal(packId: string): Promise<void> {
  const existingJob = await getPackGcJob(packId)
  if (existingJob) return
  const journal = await localDb.get<PackOperationJournal>('kv', operationJournalId(packId))
  if (!journal || journal.kind !== 'uninstall' || journal.phase !== 'committing') return
  // Prefer the sha list computed before committing. An empty fallback only
  // finishes discard/rmdir + journal cleanup — never invents files to delete.
  const filesToRemove = Array.isArray(journal.filesToRemove)
    ? [...new Set(journal.filesToRemove.filter(Boolean))]
    : []
  await putPackGcJob({
    id: packGcJobId(packId),
    packId,
    filesToRemove,
    version: journal.snapshot.pack?.version,
    title: journal.snapshot.pack?.title,
    createdAt: new Date().toISOString(),
    status: 'pending',
  })
}

let packGcDrainPromise: Promise<void> | null = null

async function runPackGcJob(job: PackGcJob): Promise<void> {
  const { assertLearningAudioPathNotInUse } = await import('../native/learning-audio-resource-lease')
  await assertLearningAudioPathNotInUse(`learning-packs/${job.packId}/`)
  const timer = createTimer(`learning-pack:gc:${job.packId}`)
  logger.info(`[gc:${job.packId}] start`, {
    files: job.filesToRemove.length,
    status: job.status,
    title: job.title,
    version: job.version,
  })
  await putPackGcJob({ ...job, status: 'running' })

  await deferredPackAssetService.discardPack(job.packId)
  let deletedFiles = 0
  for (const shaBatch of chunkArray([...new Set(job.filesToRemove)], 8)) {
    const results = await Promise.allSettled(shaBatch.map((sha256) => assetCacheService.remove(sha256)))
    for (const result of results) {
      if (result.status === 'fulfilled') deletedFiles++
      else logger.warn('asset garbage collection failed', result.reason)
    }
  }
  if (hasAppFilesystem()) {
    await Filesystem.rmdir({
      path: `learning-packs/${job.packId}`,
      directory: Directory.Data,
      recursive: true,
    }).catch(() => undefined)
  }
  timer.lap('delete asset files', { deletedFiles, queued: job.filesToRemove.length })

  await finishPackOperation(job.packId)
  await deletePackGcJob(job.packId)
  await recordPackAudit({
    packId: job.packId,
    action: 'uninstall',
    version: job.version ?? null,
    previousVersion: job.version ?? null,
    title: job.title,
  })
  timer.done({ packId: job.packId, title: job.title, version: job.version })
  logger.info(`🗑️ 已完成后台 GC: ${job.packId}`)
}

/** Ensure prior uninstall GC finished before reusing the same packId directory. */
async function awaitPackGcBeforeInstall(packId: string): Promise<void> {
  const hasBlockingState = async () => {
    const job = await getPackGcJob(packId)
    if (job) return true
    const journal = await localDb.get<PackOperationJournal>('kv', operationJournalId(packId))
    return Boolean(journal && journal.kind === 'uninstall' && journal.phase === 'committing')
  }

  if (!(await hasBlockingState())) return

  logger.info(`[install:${packId}] waiting for pending pack GC`)
  // Committing uninstall journals without a GC row used to make drain a no-op
  // and then hard-fail install; always materialize a job first.
  await ensurePackGcJobFromUninstallJournal(packId)
  await drainPackGcQueueInternal()
  if (await hasBlockingState()) {
    await ensurePackGcJobFromUninstallJournal(packId)
    await drainPackGcQueueInternal()
  }
  if (await hasBlockingState()) {
    throw new Error('正在清理旧学习包数据，请稍后再试')
  }
}

async function drainPackGcQueueInternal(): Promise<void> {
  if (packGcDrainPromise) return packGcDrainPromise
  packGcDrainPromise = (async () => {
    try {
      // Loop until empty so jobs enqueued while a drain is running still finish.
      for (;;) {
        const jobs = await listPackGcJobs()
        if (jobs.length === 0) return
        logger.info(`[gc] draining ${jobs.length} pack GC job(s)`)
        let hadFailure = false
        for (const job of jobs) {
          try {
            await runPackGcJob(job)
          } catch (error) {
            hadFailure = true
            logger.warn(`[gc:${job.packId}] failed; will retry later`, debugError(error))
            await putPackGcJob({ ...job, status: 'pending' }).catch(() => undefined)
          }
        }
        if (hadFailure) return
      }
    } finally {
      packGcDrainPromise = null
    }
  })()
  return packGcDrainPromise
}

let packAssetMaterializePromise: Promise<void> | null = null

async function hasDeferredPackAssets(packId?: string): Promise<boolean> {
  if (!hasAppFilesystem()) return false
  if (packId) {
    const rows = await localDb.findByIndex<DeferredPackAsset>('deferred_pack_assets', 'pack_id', packId)
    return rows.some((row) => row.status === 'deferred')
  }
  const rows = await localDb.findByIndex<DeferredPackAsset>('deferred_pack_assets', 'status', 'deferred')
  return rows.length > 0
}

async function drainPackAssetMaterializeQueueInternal(packId?: string): Promise<void> {
  // Wait out an in-flight drain, then start another pass if new deferred rows
  // were enqueued while it was already finishing (install raced with recover).
  if (packAssetMaterializePromise) await packAssetMaterializePromise
  if (!(await hasDeferredPackAssets(packId))) return
  if (packAssetMaterializePromise) return drainPackAssetMaterializeQueueInternal(packId)

  const perf = await PackInstallPerfSession.begin('materialize', packId ?? 'all')
  const deferredBefore = packId
    ? (await localDb.findByIndex<DeferredPackAsset>('deferred_pack_assets', 'pack_id', packId)
      .then((rows) => rows.filter((row) => row.status === 'deferred').length)
      .catch(() => -1))
    : (await localDb.findByIndex<DeferredPackAsset>('deferred_pack_assets', 'status', 'deferred')
      .then((rows) => rows.length)
      .catch(() => -1))
  perf.setExtra('deferredBefore', deferredBefore)

  let materializeFailed: unknown = null
  packAssetMaterializePromise = (async () => {
    try {
      // Never extract into a pack directory that GC still owns.
      await perf.measure('gc_before_materialize', () => drainPackGcQueueInternal())
      if (!hasAppFilesystem()) {
        perf.mark('skip_non_native')
        return
      }
      logger.info('[materialize] draining deferred pack assets', { packId: packId ?? 'all' })
      await perf.measure('materialize_pending', () => deferredPackAssetService.materializePending(packId), {
        packId: packId ?? 'all',
        deferredBefore,
      })
    } catch (error) {
      materializeFailed = error
      logger.warn('[materialize] drain failed; will retry later', debugError(error))
    } finally {
      packAssetMaterializePromise = null
    }
  })()
  await packAssetMaterializePromise

  const deferredAfter = packId
    ? (await localDb.findByIndex<DeferredPackAsset>('deferred_pack_assets', 'pack_id', packId)
      .then((rows) => rows.filter((row) => row.status === 'deferred').length)
      .catch(() => -1))
    : (await localDb.findByIndex<DeferredPackAsset>('deferred_pack_assets', 'status', 'deferred')
      .then((rows) => rows.length)
      .catch(() => -1))
  perf.mergeExtras({
    deferredAfter,
    materializedApprox: deferredBefore >= 0 && deferredAfter >= 0 ? deferredBefore - deferredAfter : undefined,
  })
  await perf.finish(!materializeFailed, materializeFailed ?? undefined)

  if (await hasDeferredPackAssets(packId)) {
    await drainPackAssetMaterializeQueueInternal(packId)
  }
}

async function snapshotPackState(packId: string): Promise<PackStateSnapshot> {
  const [pack, indexedDetails, rootDetail, inkScripts, contentRefs, assetRefs, deferredAssets] = await Promise.all([
    localDb.get<InstalledLearningPack>('downloaded_packs', packId),
    localDb.findByIndex<any>('downloaded_unit_details', 'unit_id', packId),
    localDb.get<any>('downloaded_unit_details', packId),
    localDb.findByIndex<any>('ink_scripts', 'unit_id', packId),
    localDb.findByIndex<any>('offline_content_refs', 'pack_id', packId),
    localDb.findByIndex<any>('asset_refs', 'pack_id', packId),
    localDb.findByIndex<DeferredPackAsset>('deferred_pack_assets', 'pack_id', packId),
  ])
  const unitDetails = [...indexedDetails]
  if (rootDetail && !unitDetails.some((item) => item.id === rootDetail.id)) unitDetails.push(rootDetail)

  const idsByKind = {
    vocab: [...new Set(contentRefs.filter((ref) => ref.kind === 'vocab').map((ref) => String(ref.contentId)))],
    chunk: [...new Set(contentRefs.filter((ref) => ref.kind === 'chunk').map((ref) => String(ref.contentId)))],
    pattern: [...new Set(contentRefs.filter((ref) => ref.kind === 'pattern').map((ref) => String(ref.contentId)))],
  }
  const [vocabularies, chunks, patterns] = await Promise.all([
    Promise.all(idsByKind.vocab.map((id) => localDb.get<any>('offline_vocabularies', id))).then((items) => items.filter(Boolean)),
    Promise.all(idsByKind.chunk.map((id) => localDb.get<any>('offline_chunks', id))).then((items) => items.filter(Boolean)),
    Promise.all(idsByKind.pattern.map((id) => localDb.get<any>('offline_patterns', id))).then((items) => items.filter(Boolean)),
  ])
  return { pack, unitDetails, inkScripts, contentRefs, vocabularies, chunks, patterns, assetRefs, deferredAssets }
}

async function beginPackOperation(packId: string, kind: PackOperationKind): Promise<void> {
  const id = operationJournalId(packId)
  const existing = await localDb.get<PackOperationJournal>('kv', id)
  if (existing) {
    // Never restore a committed uninstall: that rewrites the pack the GC is
    // deleting and can stall install before the first progress callback.
    if (existing.kind === 'uninstall' && existing.phase === 'committing') {
      await ensurePackGcJobFromUninstallJournal(packId)
      await drainPackGcQueueInternal()
      const stillThere = await localDb.get<PackOperationJournal>('kv', id)
      if (stillThere) await localDb.delete('kv', id)
    } else {
      await restorePackOperation(existing)
    }
  }
  const now = new Date().toISOString()
  await localDb.put<PackOperationJournal>('kv', {
    id,
    packId,
    kind,
    phase: 'prepared',
    snapshot: await snapshotPackState(packId),
    createdAt: now,
    updatedAt: now,
  })
}

async function markPackOperationCommitting(packId: string, filesToRemove?: string[]): Promise<void> {
  const id = operationJournalId(packId)
  const journal = await localDb.get<PackOperationJournal>('kv', id)
  if (!journal) return
  await localDb.put('kv', {
    ...journal,
    phase: 'committing',
    filesToRemove: filesToRemove
      ? [...new Set(filesToRemove.filter(Boolean))]
      : journal.filesToRemove,
    updatedAt: new Date().toISOString(),
  })
}

async function restorePackOperation(journal: PackOperationJournal): Promise<void> {
  const { packId, snapshot } = journal
  await learningContentRepository.removePackContentIndex(packId)
  await localDb.deleteByIndex('downloaded_unit_details', 'unit_id', packId)
  await localDb.delete('downloaded_unit_details', packId)
  await localDb.deleteByIndex('ink_scripts', 'unit_id', packId)
  await localDb.deleteByIndex('asset_refs', 'pack_id', packId)
  await localDb.deleteByIndex('deferred_pack_assets', 'pack_id', packId)
  await localDb.delete('downloaded_packs', packId)

  if (snapshot.vocabularies.length > 0) await localDb.putMany('offline_vocabularies', snapshot.vocabularies)
  if (snapshot.chunks.length > 0) await localDb.putMany('offline_chunks', snapshot.chunks)
  if (snapshot.patterns.length > 0) await localDb.putMany('offline_patterns', snapshot.patterns)
  if (snapshot.contentRefs.length > 0) await localDb.putMany('offline_content_refs', snapshot.contentRefs)
  if (snapshot.unitDetails.length > 0) await localDb.putMany('downloaded_unit_details', snapshot.unitDetails)
  if (snapshot.inkScripts.length > 0) await localDb.putMany('ink_scripts', snapshot.inkScripts)
  if (snapshot.assetRefs.length > 0) await localDb.putMany('asset_refs', snapshot.assetRefs)
  if (snapshot.deferredAssets.length > 0) await localDb.putMany('deferred_pack_assets', snapshot.deferredAssets)
  if (snapshot.pack) await localDb.put('downloaded_packs', snapshot.pack)
  await restoreReferencedPreviousPackZips(packId)
  await pruneUnreferencedPackZips(packId)
  await localDb.delete('kv', journal.id)
}

async function finishPackOperation(packId: string): Promise<void> {
  await localDb.delete('kv', operationJournalId(packId))
}

export const learningPackService = {
  async recoverInterruptedOperations(): Promise<void> {
    const journals = (await localDb.list<PackOperationJournal>('kv'))
      .filter((item) => item.id?.startsWith('learning-pack-operation:'))
    for (const journal of journals) {
      const current = await localDb.get<InstalledLearningPack>('downloaded_packs', journal.packId)
      const committed = journal.phase === 'committing' && (
        (journal.kind === 'uninstall' && !current)
        || (journal.kind !== 'uninstall'
          && current?.status === 'installed'
          && (!journal.snapshot.pack
            || current.version !== journal.snapshot.pack.version
            || current.updatedAt !== journal.snapshot.pack.updatedAt))
      )
      if (committed) {
        await restoreReferencedPreviousPackZips(journal.packId)
        if (journal.kind === 'uninstall') {
          // Metadata already committed; ensure a durable GC job carries the
          // precomputed filesToRemove list so drain can finish file cleanup.
          await ensurePackGcJobFromUninstallJournal(journal.packId)
          continue
        }
        await finishPackOperation(journal.packId)
      } else {
        await removePartialPackZips(journal.packId)
        await restorePackOperation(journal)
      }
    }
    // An exchange can finish just before a journal is created/removed. Repair
    // retained sources for every installed pack as part of normal startup too.
    for (const pack of await localDb.list<InstalledLearningPack>('downloaded_packs')) {
      await restoreReferencedPreviousPackZips(pack.packId)
      await pruneUnreferencedPackZips(pack.packId)
    }
    await drainPackGcQueueInternal()
    // Deferred assets stay on-demand; do not bulk-materialize after recovery.
  },

  /** Drain persisted pack file GC jobs (safe to call repeatedly). */
  drainPackGcQueue(): Promise<void> {
    return drainPackGcQueueInternal()
  },

  /** Drain deferred pack asset materialization (safe to call repeatedly). */
  drainPackAssetMaterializeQueue(packId?: string): Promise<void> {
    return drainPackAssetMaterializeQueueInternal(packId)
  },

  async buildManifestFromUnit(unitId: string): Promise<{ manifest: LearningPackManifest; unitDetail: any; topicDetails: any[] }> {
    return learningApi.getOfflineManifest(unitId) as any
  },

  async downloadUnitZip(
    unitId: string,
    onProgress?: LearningPackInstallProgressHandler,
    signal?: AbortSignal,
  ): Promise<DownloadedUnitZip> {
    const connectionType = isCapacitorMobile()
      ? await Network.getStatus().then((status) => status.connectionType).catch(() => 'unknown')
      : 'unknown'
    // Wi-Fi keeps the proven API/XHR downloader. Only cellular uses native
    // FileTransfer because its progress and long-lived disk write are more
    // reliable there.
    if (!isCapacitorMobile() || connectionType !== 'cellular') {
      const buffer = await learningApi.downloadPack(unitId, signal, (loaded, total) => {
        const percent = total && total > 0
          ? 5 + (loaded / total) * 10
          : Math.min(14, 5 + Math.log10(Math.max(loaded, 1)) * 1.5)
        onProgress?.('downloading', percent, {
          label: '下载学习包',
          loadedBytes: loaded,
          totalBytes: total && total > 0 ? total : undefined,
        })
      })
      return { blob: new Blob([buffer], { type: 'application/zip' }) }
    }

    throwIfAborted(signal)
    const url = learningPackDownloadUrl(unitId)
    const temporaryPath = `learning-packs/${unitId}/download-${Date.now()}.zip.partial`
    await Filesystem.mkdir({ path: `learning-packs/${unitId}`, directory: Directory.Data, recursive: true }).catch(() => undefined)
    const target = await Filesystem.getUri({
      path: temporaryPath,
      directory: Directory.Data,
    })
    const listener = await FileTransfer.addListener('progress', (progress) => {
      if (progress.url !== url) return
      const total = progress.contentLength || 0
      const percent = total > 0 ? 5 + (progress.bytes / total) * 10 : 5
      onProgress?.('downloading', percent, {
        label: '下载学习包',
        loadedBytes: progress.bytes,
        totalBytes: total > 0 ? total : undefined,
      })
    })

    try {
      await FileTransfer.downloadFile({
        url,
        path: target.uri,
        headers: getBearerToken() ? { Authorization: `Bearer ${getBearerToken()}` } : undefined,
        progress: true,
        connectTimeout: 60_000,
        readTimeout: 10 * 60_000,
      })
      throwIfAborted(signal)
      // Do not use Filesystem.readFile here: native bridge returns base64,
      // which transiently inflates a large pack into a second JS string.
      // Capacitor's local scheme streams the temporary file as a Blob instead.
      const response = await fetch(Capacitor.convertFileSrc(target.uri))
      if (!response.ok) throw new Error(`Unable to read downloaded pack (${response.status})`)
      return { blob: await response.blob(), temporaryPath }
    } catch (error) {
      await Filesystem.deleteFile({ path: temporaryPath, directory: Directory.Data }).catch(() => undefined)
      throw error
    } finally {
      await listener.remove()
    }
  },

  async installUnit(unitId: string, onProgress?: LearningPackInstallProgressHandler, signal?: AbortSignal): Promise<InstalledLearningPack> {
    const { assertLearningAudioPathNotInUse } = await import('../native/learning-audio-resource-lease')
    await assertLearningAudioPathNotInUse('learning-packs/' + unitId + '/')
    logger.info('installUnit start zip-only mode', {
      unitId,
      platform: Capacitor.getPlatform(),
      isNative: hasAppFilesystem(),
    })
    const perf = await PackInstallPerfSession.begin('install', unitId)
    // Emit progress before GC/journal work so the task UI does not sit at 0%
    // with "等待开始" while SQLite cleanup runs.
    onProgress?.('preparing', 2, { label: '准备安装' })
    await perf.measure('await_pack_gc', () => awaitPackGcBeforeInstall(unitId))
    throwIfAborted(signal)
    onProgress?.('preparing', 4, { label: '准备安装' })
    const previous = await localDb.get<InstalledLearningPack>('downloaded_packs', unitId)
    perf.setExtra('previousVersion', previous?.version ?? null)
    await perf.measure('begin_pack_operation', () => beginPackOperation(unitId, previous ? 'update' : 'install'))
    try {
      const installed = await this.installUnitFromZip(unitId, onProgress, signal, perf)
      await perf.measure('finish_pack_operation', () => finishPackOperation(unitId))
      if (hasAppFilesystem() && previous && previous.version !== installed.version) {
        // Full replacement removes every prior deferred row before inserting
        // the new generation, so the old complete archive is no longer a
        // source for playback once the new pack has committed.
        await deferredPackAssetService.discardPack(unitId)
        await Filesystem.deleteFile({
          path: learningPackZipPath(unitId, previous.version),
          directory: Directory.Data,
        }).catch(() => undefined)
        perf.mark('discard_previous_zip', { previousVersion: previous.version, nextVersion: installed.version })
      }
      await recordPackAudit({
        packId: unitId,
        action: previous ? 'update' : 'install',
        version: installed.version,
        previousVersion: previous?.version ?? null,
        title: installed.title,
        updateMode: previous ? 'full' : undefined,
      })
      // Native assets stay deferred until playback/resolve — do not bulk-materialize here.
      invalidateInstalledPackMediaCache(unitId)
      await perf.finish(true)
      return installed
    } catch (error) {
      logger.error('install failed, rolling back partial data', { unitId, error: debugError(error) })
      await perf.finish(false, error)
      await this.rollbackInstall(unitId)
      throw error
    }
  },

  /** 清理安装失败残留的 SQLite 数据，避免下次重试被误判为"已存在" */
  async rollbackInstall(packId: string): Promise<void> {
    try {
      const journal = await localDb.get<PackOperationJournal>('kv', operationJournalId(packId))
      if (journal) {
        await restorePackOperation(journal)
        return
      }
      await learningContentRepository.removePackContentIndex(packId)
      await localDb.deleteByIndex('ink_scripts', 'unit_id', packId)
      await localDb.deleteByIndex('downloaded_unit_details', 'unit_id', packId)
      await localDb.delete('downloaded_unit_details', packId)
      await localDb.delete('downloaded_packs', packId)
      // 清理本次安装写入的 asset_refs（不去重计数，简单全部清除）
      await localDb.deleteByIndex('asset_refs', 'pack_id', packId)
      await deferredPackAssetService.withPackLock(packId, () => localDb.deleteByIndex('deferred_pack_assets', 'pack_id', packId))
      logger.info(`🧹 已回滚残留数据: ${packId}`)
    } catch (rollbackErr) {
      logger.warn(`回滚清理异常: ${packId}`, rollbackErr)
    }
  },

  /**
   * 从已解析的 zip entries 读取并校验 pack-manifest / checksums / scene / topics。
   * 纯读取，无副作用；供全量安装复用，独立可测。
   * Uses a single inflate buffer for checksum + JSON.parse (no TextEncoder round-trip).
   */
  async parsePackContent(
    entries: Map<string, Entry>,
    checksums: Record<string, string>,
    signal?: AbortSignal,
    onTopicProgress?: (done: number, total: number, path: string) => void,
    topicIds?: string[],
  ): Promise<{ unitDetail: any; topicDetails: any[] }> {
    // ④ 场景数据
    const sceneEntry = entries.get('content/scene.json')
    if (!sceneEntry) {
      throw new Error('Pack is missing content/scene.json')
    }
    const unitDetail = await readVerifiedJsonEntry(sceneEntry, 'content/scene.json', checksums)

    // ⑤ 话题数据
    const topicPaths = [...entries.keys()].filter(
      (path) => path.startsWith('content/topics/') && path.endsWith('.json'),
    )
    const topicDetails: any[] = []
    for (let index = 0; index < topicPaths.length; index++) {
      throwIfAborted(signal)
      const path = topicPaths[index]
      const entry = entries.get(path)
      if (!entry) continue
      topicDetails.push(await readVerifiedJsonEntry(entry, path, checksums))
      onTopicProgress?.(index + 1, topicPaths.length, path)
    }
    return { unitDetail, topicDetails: orderParsedTopicDetails(topicDetails, topicIds) }
  },

  async installUnitFromZip(
    unitId: string,
    onProgress?: LearningPackInstallProgressHandler,
    signal?: AbortSignal,
    perf?: PackInstallPerfSession,
  ): Promise<InstalledLearningPack> {
    const report = (step: string, progress: number, detail?: LearningPackInstallProgress) => {
      throwIfAborted(signal)
      onProgress?.(step, Math.min(99, Math.round(progress)), detail)
    }
    const startTime = performance.now()
    logger.info('⏳ ① 下载 zip...')
    report('downloading', 5, { label: '下载学习包' })
    const downloadedZip = await (perf
      ? perf.measure('download_zip', () => this.downloadUnitZip(unitId, onProgress, signal))
      : this.downloadUnitZip(unitId, onProgress, signal))
    throwIfAborted(signal)
    const zipSizeMB = (downloadedZip.blob.size / 1024 / 1024).toFixed(1)
    logger.info(`✅ ① zip 下载完成: ${zipSizeMB} MB (${downloadedZip.blob.size} bytes)`)
    perf?.mergeExtras({ zipBytes: downloadedZip.blob.size, zipMB: Number(zipSizeMB), downloadPath: downloadedZip.temporaryPath ? 'file-transfer' : 'xhr-blob' })
    report('parsing', 15, { label: '解析压缩包' })

    logger.info('⏳ ② 解析 zip 条目...')
    const reader = new ZipReader(new BlobReader(downloadedZip.blob))
    try {
      const entryList = await (perf
        ? perf.measure('zip_get_entries', () => reader.getEntries())
        : reader.getEntries())
      throwIfAborted(signal)
      const entries = new Map<string, Entry>()
      let fileCount = 0
      let dirCount = 0
      for (const entry of entryList) {
        if (entry.directory) { dirCount++; continue }
        fileCount++
        entries.set(normalizeZipPath(entry.filename), entry)
      }
      logger.info(`✅ ② zip 解析完成: ${fileCount} 个文件, ${dirCount} 个目录`)
      logger.info('zip entries summary', summarizeZipEntries(entries))
      perf?.mark('zip_index_built', { fileCount, dirCount })
      report('reading_manifest', 20, { label: '读取清单' })

      logger.info('⏳ ③ 读取 manifest + checksums...')
      const manifest = await readJsonEntry<LearningPackManifest>(entries, 'pack-manifest.json')
      if (manifest.packId !== unitId) {
        throw new Error(`Pack manifest identity mismatch: ${manifest.packId} !== ${unitId}`)
      }
      const checksums = await readJsonEntry<Record<string, string>>(entries, 'checksums.json').catch(() => manifest.files ?? {})
      logger.info('zip pack-manifest.json parsed', {
        packId: manifest.packId,
        version: manifest.version,
        title: manifest.title,
        updatedAt: manifest.updatedAt,
        topicCount: manifest.topics?.length,
        assetCount: manifest.assets?.length,
        checksumCount: Object.keys(checksums).length,
      })
      perf?.mergeExtras({
        packVersion: manifest.version,
        packTitle: manifest.title,
        manifestAssetCount: manifest.assets?.length ?? 0,
        topicCount: manifest.topics?.length ?? 0,
        vocabCount: manifest.vocabularies?.length ?? 0,
        chunkCount: manifest.chunks?.length ?? 0,
        patternCount: manifest.sentencePatterns?.length ?? 0,
      })
      perf?.mark('read_manifest', {
        assetCount: manifest.assets?.length ?? 0,
        topicCount: manifest.topics?.length ?? 0,
      })

      // Native packs retain their original archive as the source for deferred
      // vocabulary pronunciations. The archive is versioned so an interrupted
      // update can still restore the previous generation.
      if (hasAppFilesystem()) {
        await (perf
          ? perf.measure('retain_pack_zip', () => retainPackZip(manifest.packId, manifest.version, downloadedZip))
          : retainPackZip(manifest.packId, manifest.version, downloadedZip))
      }

      // ④⑤ 读取并校验 scene + topics（独立 helper，便于测试）
      report('reading_topics', 20, { label: '读取话题内容', current: 0, total: 0 })
      const onTopicProgress = (done: number, total: number, path: string) => {
        const pct = 20 + (done / Math.max(total, 1)) * 10
        report('reading_topics', pct, {
          label: '读取话题内容',
          current: done,
          total,
          currentItem: path,
        })
      }
      const { unitDetail, topicDetails } = await (perf
        ? perf.measure('parse_pack_content', () => this.parsePackContent(entries, checksums, signal, onTopicProgress, manifest.topics))
        : this.parsePackContent(entries, checksums, signal, onTopicProgress, manifest.topics))
      const contentUrlsByFileAssetId = collectContentAssetUrls([unitDetail, ...topicDetails])
      logger.info(`✅ ④⑤ scene + ${topicDetails.length} 个话题读取完成`)
      perf?.mergeExtras({ topicDetails: topicDetails.length })
      report('persisting_content', 30, { label: '写入学习内容' })

      const now = new Date().toISOString()
      logger.info('⏳ ⑥ 写入 downloaded_packs 记录...')
      const installingRecord: InstalledLearningPack = {
        id: manifest.packId,
        packId: manifest.packId,
        version: manifest.version,
        title: manifest.title,
        manifest,
        status: 'installing',
        installedAt: null,
        updatedAt: now,
      }
      logger.info('persist installing downloaded_packs input', {
        packId: installingRecord.packId,
        version: installingRecord.version,
        manifestVersion: installingRecord.manifest?.version,
        title: installingRecord.title,
        status: installingRecord.status,
        installedAt: installingRecord.installedAt,
      })
      await (perf
        ? perf.measure('sqlite_put_installing_record', () => localDb.put<InstalledLearningPack>('downloaded_packs', installingRecord))
        : localDb.put<InstalledLearningPack>('downloaded_packs', installingRecord))
      const savedInstalling = await localDb.get<InstalledLearningPack>('downloaded_packs', manifest.packId)
      logger.info('persist installing downloaded_packs saved', {
        packId: savedInstalling?.packId,
        version: savedInstalling?.version,
        manifestVersion: savedInstalling?.manifest?.version,
        title: savedInstalling?.title,
        status: savedInstalling?.status,
        installedAt: savedInstalling?.installedAt,
        updatedAt: savedInstalling?.updatedAt,
      })

      logger.info('⏳ ⑦ 持久化单元内容到 SQLite...')
      try {
        await (perf
          ? perf.measure('sqlite_persist_unit_content', () => persistUnitContent(unitDetail, topicDetails), {
            topics: topicDetails.length,
          })
          : persistUnitContent(unitDetail, topicDetails))
      } catch (error) {
        logger.error('persist unit content failed', {
          unitId: unitDetail?.id,
          topicCount: topicDetails.length,
          error: debugError(error),
        })
        throw error
      }
      logger.info('✅ ⑦ 单元内容写入完成')
      report('indexing', 35, { label: '建立内容索引' })

      logger.info('⏳ ⑧ 写入内容索引表...')
      try {
        await (perf
          ? perf.measure('sqlite_save_pack_content_index', () => learningContentRepository.savePackContentIndex(manifest.packId, unitDetail.id ?? unitId, unitDetail, topicDetails), {
            topics: topicDetails.length,
          })
          : learningContentRepository.savePackContentIndex(manifest.packId, unitDetail.id ?? unitId, unitDetail, topicDetails))
      } catch (error) {
        logger.error('save content index failed', {
          packId: manifest.packId,
          unitId: unitDetail?.id ?? unitId,
          topicCount: topicDetails.length,
          error: debugError(error),
        })
        throw error
      }
      logger.info('✅ ⑧ 索引表写入完成')

      const manifestAssets = manifest.assets ?? []
      let assetOk = 0
      let assetDeduped = 0
      let assetDeferred = 0

      if (hasAppFilesystem()) {
        // Native: index every asset as deferred (or reuse a ready shared file).
        // Physical extract happens on demand via resolve/preload when used.
        report('extracting_assets', 55, {
          label: '索引离线资源',
          current: 0,
          total: manifestAssets.length,
        })
        logger.info(`⏳ ⑨ Native 延迟物化索引 (${manifestAssets.length} 个资源)...`)

        const buildNativeAssetIndex = async () => {
          for (let i = 0; i < manifestAssets.length; i++) {
            const asset = manifestAssets[i]
            if (!asset.path) throw new Error(`Pack asset is missing path at index ${i}`)
            if (!asset.sha256) throw new Error(`Pack asset is missing sha256: ${asset.path}`)
            if (!entries.get(normalizeZipPath(asset.path))) {
              throw new Error(`Pack asset file is missing: ${asset.path}`)
            }
          }

          const declaredAssetShas = manifestAssets
            .map((asset) => asset.sha256)
            .filter((sha256): sha256 is string => Boolean(sha256))
          const allRefsList = await localDb.findByIndexIn<any>('asset_refs', 'sha256', declaredAssetShas)
          const refsBySha256 = new Map<string, any>()
          for (const ref of allRefsList) {
            if (ref.sha256) refsBySha256.set(ref.sha256, ref)
          }

          const assetRefsToWrite: any[] = []
          const aliasJobs: Array<{ sha256: string; asset: AssetRef }> = []
          const deferredRows: DeferredPackAsset[] = []
          const seenLookup = new Set<string>()
          const readyShaCache = new Map<string, boolean>()
          const nowIso = new Date().toISOString()

          for (const asset of manifestAssets) {
            throwIfAborted(signal)
            const sha256 = asset.sha256!
            const fromContent = asset.fileAssetId
              ? contentUrlsByFileAssetId.get(asset.fileAssetId)
              : null
            const contentUrl = canonicalContentUrl(asset.fileAssetId, fromContent || asset.url)
              || fromContent
              || asset.url
              || ''
            let ready = readyShaCache.get(sha256)
            if (ready === undefined) {
              ready = Boolean(refsBySha256.get(sha256)) && await assetCacheService.isReady(sha256)
              readyShaCache.set(sha256, ready)
            }

            if (ready) {
              const existingRef = refsBySha256.get(sha256)
              const ext = existingRef?.ext ?? extensionFrom(asset.path ?? asset.url, asset.mimeType)
              assetRefsToWrite.push({
                id: `${manifest.packId}:${sha256}`,
                sha256,
                packId: manifest.packId,
                logicalPath: asset.path ?? asset.url ?? '',
                ext,
                updatedAt: nowIso,
                data: JSON.stringify({ role: asset.role }),
              })
              aliasJobs.push({ sha256, asset: { ...asset, sha256, url: contentUrl || asset.url } })
              assetDeduped++
              assetOk++
              continue
            }

            const lookupKeys = [...new Set([
              ...deferredLookupKeys(contentUrl, asset.fileAssetId),
              ...deferredLookupKeys(asset.url || '', asset.fileAssetId),
            ].filter(Boolean))]
            if (lookupKeys.length === 0) {
              throw new Error(`Pack asset is missing lookup identity: ${asset.path}`)
            }
            let wroteAny = false
            for (const lookupKey of lookupKeys) {
              if (seenLookup.has(lookupKey)) continue
              seenLookup.add(lookupKey)
              deferredRows.push({
                id: `${manifest.packId}:${manifest.version}:${lookupKey}`,
                packId: manifest.packId,
                lookupKey,
                fileAssetId: asset.fileAssetId ?? null,
                sourceZipVersion: manifest.version,
                contentUrl,
                signedUrl: asset.url,
                zipPath: asset.path!,
                sha256,
                mimeType: asset.mimeType,
                size: asset.size,
                role: asset.role ?? 'asset',
                status: 'deferred',
                createdAt: nowIso,
                updatedAt: nowIso,
              })
              wroteAny = true
            }
            if (wroteAny) assetDeferred++
            assetOk++
          }

          return { assetRefsToWrite, aliasJobs, deferredRows }
        }

        const nativeIndex = await (perf
          ? perf.measure('sqlite_scan_ready_and_build_deferred', buildNativeAssetIndex, {
            manifestAssets: manifestAssets.length,
          })
          : buildNativeAssetIndex())

        await (perf
          ? perf.measure('sqlite_write_deferred_and_refs', async () => {
            await deferredPackAssetService.withPackLock(manifest.packId, async () => {
              await localDb.deleteByIndex('deferred_pack_assets', 'pack_id', manifest.packId)
              if (nativeIndex.deferredRows.length > 0) await localDb.putMany('deferred_pack_assets', nativeIndex.deferredRows)
            })
            if (nativeIndex.assetRefsToWrite.length > 0) await localDb.putMany('asset_refs', nativeIndex.assetRefsToWrite)
            await Promise.all(nativeIndex.aliasJobs.map(({ sha256, asset }) => assetCacheService.addAliases(sha256, asset)))
          }, {
            deferredRows: nativeIndex.deferredRows.length,
            assetRefs: nativeIndex.assetRefsToWrite.length,
            aliases: nativeIndex.aliasJobs.length,
          })
          : (async () => {
            await deferredPackAssetService.withPackLock(manifest.packId, async () => {
              await localDb.deleteByIndex('deferred_pack_assets', 'pack_id', manifest.packId)
              if (nativeIndex.deferredRows.length > 0) await localDb.putMany('deferred_pack_assets', nativeIndex.deferredRows)
            })
            if (nativeIndex.assetRefsToWrite.length > 0) await localDb.putMany('asset_refs', nativeIndex.assetRefsToWrite)
            await Promise.all(nativeIndex.aliasJobs.map(({ sha256, asset }) => assetCacheService.addAliases(sha256, asset)))
          })())

        // Native: only index deferred rows here. Physical extract happens on demand
        // via deferredPackAssetService.resolve / preload when playback needs the file.
        report('extracting_assets', 90, {
          label: '索引离线资源',
          current: manifestAssets.length,
          total: manifestAssets.length,
        })
        logger.info(`✅ ⑨ Native 资源索引完成: ${assetOk} 项 (${assetDeduped} 复用, ${assetDeferred} 按需物化)`)
        perf?.mergeExtras({ assetOk, assetDeduped, assetDeferred, manifestAssets: manifestAssets.length })
      } else {
        // Web: keep eager extract — there is no retained zip for deferred materialize.
        // Skip vocabulary pronunciations + example audio: web playback already uses
        // signed URLs, and extracting hundreds of short clips into IndexedDB is too slow.
        const eagerAssets = manifestAssets.filter((asset) => !shouldSkipWebVocabularyAudio(asset))
        const skippedVocabAudio = manifestAssets.length - eagerAssets.length
        if (skippedVocabAudio > 0) {
          logger.info(`Web: skip installing ${skippedVocabAudio} vocabulary audio assets`)
        }
        report('extracting_assets', 40, { label: '提取离线资源', current: 0, total: eagerAssets.length })
        logger.info(`⏳ ⑨ 提取资源文件 (${eagerAssets.length} 个)...`)
        const totalAssets = eagerAssets.length

        const declaredAssetShas = eagerAssets
          .map((asset) => asset.sha256)
          .filter((sha256): sha256 is string => Boolean(sha256))
        const allRefsList = await localDb.findByIndexIn<any>('asset_refs', 'sha256', declaredAssetShas)
        const refsBySha256 = new Map<string, any>()
        for (const ref of allRefsList) {
          if (ref.sha256) refsBySha256.set(ref.sha256, ref)
        }
        logger.info(`asset_refs 预加载: ${refsBySha256.size} 条`)

        const ASSET_CONCURRENCY = 20
        const assetTasks: Array<{
          asset: any
          entry: ReturnType<typeof entries.get>
          index: number
        }> = []

        for (let i = 0; i < totalAssets; i++) {
          const asset = eagerAssets[i]
          if (!asset.path) throw new Error(`Pack asset is missing path at index ${i}`)
          const entry = entries.get(normalizeZipPath(asset.path))
          if (!entry) throw new Error(`Pack asset file is missing: ${asset.path}`)
          assetTasks.push({ asset, entry, index: i })
        }
        const progressForAssetRead = (done: number, label: string, currentItem?: string) => {
          const total = Math.max(assetTasks.length, 1)
          const pct = 40 + (done / total) * 35
          report('extracting_assets', pct, {
            label,
            current: Math.min(done, assetTasks.length),
            total: assetTasks.length,
            currentItem,
          })
        }
        const progressForAssetWrite = (done: number, totalToWrite: number, currentItem?: string) => {
          const total = Math.max(totalToWrite, 1)
          const pct = 75 + (done / total) * 20
          report('extracting_assets', pct, {
            label: '写入本地资源',
            current: Math.min(done, totalToWrite),
            total: totalToWrite,
            currentItem,
          })
        }

        type AssetResult =
          | { ok: true; asset: any; sha256: string; buffer: ArrayBuffer | null; index: number; staged?: boolean }
          | { ok: false; asset: any; error: string; index: number }

        const assetResults: AssetResult[] = []
        const scheduledAssetShas = new Set<string>()
        for (let i = 0; i < assetTasks.length; i += ASSET_CONCURRENCY) {
          throwIfAborted(signal)
          const batch = assetTasks.slice(i, i + ASSET_CONCURRENCY)
          progressForAssetRead(i, '读取资源文件', batch[0]?.asset?.path ?? batch[0]?.asset?.url)
          const batchResults = await Promise.all(
            batch.map(async ({ asset, entry, index }): Promise<AssetResult> => {
              try {
                const buffer = await readEntryBuffer(entry!)
                const actualSha256 = await digest(buffer)
                if (asset.sha256 && actualSha256.toLowerCase() !== asset.sha256.toLowerCase()) {
                  return { ok: false, asset, error: `SHA-256 mismatch: expected ${asset.sha256}, got ${actualSha256}`, index }
                }
                return { ok: true, asset, sha256: actualSha256, buffer, index }
              } catch (e) {
                return { ok: false, asset, error: debugErrorMessage(e), index }
              }
            }),
          )
          const failedBatch = batchResults.filter((result): result is Extract<AssetResult, { ok: false }> => !result.ok)
          if (failedBatch.length > 0) {
            throw new Error(`Pack asset validation failed: ${failedBatch.map((item) => `${item.asset.path}: ${item.error}`).join('; ')}`)
          }

          await Promise.all(batchResults.map(async (result) => {
            if (!result.ok || !result.buffer) return
            const existingRef = refsBySha256.get(result.sha256)
            const ready = scheduledAssetShas.has(result.sha256)
              || (Boolean(existingRef) && await assetCacheService.isReady(result.sha256))
            if (!ready) {
              scheduledAssetShas.add(result.sha256)
              await assetCacheService.saveFromBufferWithSha256(
                { ...result.asset, sha256: result.sha256 },
                result.buffer,
                result.sha256,
              )
              result.staged = true
              refsBySha256.set(result.sha256, {
                sha256: result.sha256,
                ext: extensionFrom(result.asset.path ?? result.asset.url, result.asset.mimeType),
              })
            }
            result.buffer = null
          }))
          assetResults.push(...batchResults)
          progressForAssetRead(assetResults.length, '校验资源文件', batch[batch.length - 1]?.asset?.path ?? batch[batch.length - 1]?.asset?.url)
        }

        const failedAssets = assetResults.filter((result): result is Extract<AssetResult, { ok: false }> => !result.ok)
        if (failedAssets.length > 0) {
          throw new Error(`Pack asset validation failed: ${failedAssets.map((item) => `${item.asset.path}: ${item.error}`).join('; ')}`)
        }

        const assetRefsToWrite: any[] = []
        const filesToSave: Array<{ asset: any; sha256: string; buffer: ArrayBuffer }> = []
        let assetFail = 0

        for (const result of assetResults) {
          if (result.ok === false) {
            assetFail++
            logger.warn('asset extract failed', { path: result.asset.path, error: result.error })
            continue
          }

          const { asset, sha256: actualSha256, buffer } = result
          const existingRef = refsBySha256.get(actualSha256)
          const alreadyInPool = Boolean(result.staged) || scheduledAssetShas.has(actualSha256)
            || (Boolean(existingRef) && await assetCacheService.isReady(actualSha256))

          if (!alreadyInPool && buffer) {
            filesToSave.push({ asset, sha256: actualSha256, buffer })
            scheduledAssetShas.add(actualSha256)
          } else if (!result.staged) {
            assetDeduped++
          }

          const ext = existingRef?.ext ?? extensionFrom(asset.path ?? asset.url, asset.mimeType)
          const nowIso = new Date().toISOString()
          assetRefsToWrite.push({
            id: `${manifest.packId}:${actualSha256}`,
            sha256: actualSha256,
            packId: manifest.packId,
            logicalPath: asset.path ?? asset.url ?? '',
            ext,
            updatedAt: nowIso,
            data: JSON.stringify({ role: asset.role }),
          })

          if (!alreadyInPool) {
            refsBySha256.set(actualSha256, { sha256: actualSha256, ext })
          }
          assetOk++
        }

        let savedFiles = 0
        progressForAssetWrite(0, filesToSave.length, filesToSave[0]?.asset?.path ?? filesToSave[0]?.asset?.url)
        for (const fileBatch of chunkArray(filesToSave, 2)) {
          await Promise.all(fileBatch.map(async ({ asset, sha256, buffer }) => {
            progressForAssetWrite(savedFiles, filesToSave.length, asset.path ?? asset.url)
            const saved = await assetCacheService.saveFromBufferWithSha256({ ...asset, sha256 }, buffer, sha256)
            savedFiles++
            progressForAssetWrite(savedFiles, filesToSave.length, asset.path ?? asset.url)
            return saved
          }))
        }
        if (assetRefsToWrite.length > 0) {
          await localDb.putMany('asset_refs', assetRefsToWrite)
        }

        await Promise.all(assetResults
          .filter((result): result is Extract<AssetResult, { ok: true }> => result.ok)
          .filter((result) => !result.staged)
          .map((result) => assetCacheService.addAliases(result.sha256, {
            ...result.asset,
            sha256: result.sha256,
          })))

        logger.info(`✅ ⑨ 资源提取完成: ${assetOk} 成功 (${assetDeduped} 去重复用), ${assetFail} 失败`)
      }

      report('finishing', 99, { label: '完成安装' })

      const commitInstalled = async () => {
        await markPackOperationCommitting(unitId)
        const installed = await persistInstalledRecord(manifest)
        await cleanupObsoletePackAssetRefs(manifest.packId, manifest)
        return installed
      }
      const result = await (perf
        ? perf.measure('sqlite_commit_installed_record', commitInstalled)
        : commitInstalled())
      perf?.mergeExtras({
        assetOk,
        assetDeduped,
        assetDeferred,
        installPathElapsedSec: Number(((performance.now() - startTime) / 1000).toFixed(1)),
      })
      const elapsed = ((performance.now() - startTime) / 1000).toFixed(1)
      logger.info(`🎉 安装完成! 耗时 ${elapsed}s`, {
        packId: manifest.packId,
        version: manifest.version,
        topics: topicDetails.length,
        assets: assetOk,
        deferred: assetDeferred,
      })
      return result
    } finally {
      await reader.close()
      if (downloadedZip.temporaryPath) {
        await Filesystem.deleteFile({ path: downloadedZip.temporaryPath, directory: Directory.Data }).catch(() => undefined)
      }
    }
  },

  /** V2: 安装 delta 增量包 */
  async installDelta(
    packId: string,
    fromVersion: number,
    toVersion: number,
    signal?: AbortSignal,
    onProgress?: LearningPackInstallProgressHandler,
  ): Promise<InstalledLearningPack> {
    onProgress?.('preparing', 2, { label: '准备安装' })
    await beginPackOperation(packId, 'update')
    try {
      const installed = await this.installDeltaUnsafe(packId, fromVersion, toVersion, signal, onProgress)
      await finishPackOperation(packId)
      await recordPackAudit({
        packId,
        action: 'update',
        version: installed.version,
        previousVersion: fromVersion,
        title: installed.title,
        updateMode: 'delta',
      })
      onProgress?.('finishing', 100, { label: '完成安装' })
      return installed
    } catch (error) {
      const journal = await localDb.get<PackOperationJournal>('kv', operationJournalId(packId))
      if (journal) await restorePackOperation(journal)
      throw error
    }
  },

  async installDeltaUnsafe(
    packId: string,
    fromVersion: number,
    toVersion: number,
    signal?: AbortSignal,
    onProgress?: LearningPackInstallProgressHandler,
  ): Promise<InstalledLearningPack> {
    const { assertLearningAudioPathNotInUse } = await import('../native/learning-audio-resource-lease')
    await assertLearningAudioPathNotInUse('learning-packs/' + packId + '/')
    const startTime = performance.now()
    logger.info(`📦 开始安装增量包 v${fromVersion} → v${toVersion}`, { packId })

    onProgress?.('downloading', 5, { label: '下载学习包' })
    const deltaBuffer = await learningApi.downloadDelta(
      packId,
      fromVersion,
      toVersion,
      signal,
      (loaded, total) => {
        const percent = total && total > 0
          ? 5 + (loaded / total) * 10
          : Math.min(14, 5 + Math.log10(Math.max(loaded, 1)) * 1.5)
        onProgress?.('downloading', percent, {
          label: '下载学习包',
          loadedBytes: loaded,
          totalBytes: total && total > 0 ? total : undefined,
        })
      },
    )
    throwIfAborted(signal)
    const deltaSizeMB = (deltaBuffer.byteLength / 1024 / 1024).toFixed(1)
    logger.info(`✅ delta 下载完成: ${deltaSizeMB} MB`)
    onProgress?.('parsing', 15, { label: '解析压缩包' })

    const reader = new ZipReader(new BlobReader(new Blob([deltaBuffer], { type: 'application/zip' })))
    try {
      const entryList = await reader.getEntries()
      const entries = new Map<string, Entry>()
      for (const entry of entryList) {
        if (!entry.directory) entries.set(normalizeZipPath(entry.filename), entry)
      }

      const deltaManifest = await readJsonEntry<any>(entries, 'delta-manifest.json')
      if (!deltaManifest) throw new Error('Delta pack is missing delta-manifest.json')
      if (deltaManifest.packId && deltaManifest.packId !== packId) {
        throw new Error(`Delta packId mismatch: ${deltaManifest.packId} !== ${packId}`)
      }
      if (Number(deltaManifest.fromVersion) !== fromVersion || Number(deltaManifest.toVersion) !== toVersion) {
        throw new Error(`Delta version mismatch: ${deltaManifest.fromVersion}→${deltaManifest.toVersion}`)
      }
      logger.info(`delta manifest: +${deltaManifest.added?.length ?? 0} / ~${deltaManifest.modified?.length ?? 0} / -${deltaManifest.removed?.length ?? 0}`)

      const targetManifest = entries.has('pack-manifest.json')
        ? await readJsonEntry<LearningPackManifest>(entries, 'pack-manifest.json')
        : deltaManifest.targetManifest as LearningPackManifest | undefined
      if (!targetManifest) throw new Error('Delta pack is missing target pack manifest')
      if (targetManifest.packId !== packId) {
        throw new Error(`Target manifest packId mismatch: ${targetManifest.packId} !== ${packId}`)
      }
      const checksums = entries.has('checksums.json')
        ? await readJsonEntry<Record<string, string>>(entries, 'checksums.json')
        : (deltaManifest.targetFiles ?? targetManifest.files ?? {})
      const obsoleteAssetRefs: any[] = []
      const targetAssetForPath = (path: string) => targetManifest.assets?.find(
        (asset) => normalizeZipPath(asset.path ?? '') === normalizeZipPath(path),
      )
      const deltaAssetRef = (path: string, sha256: string): AssetRef => {
        const manifestAsset = targetAssetForPath(path)
        return {
          ...manifestAsset,
          // Aliases must match persisted content's asset:// identity, not the
          // target manifest's signed URL.
          url: manifestAsset?.fileAssetId
            ? createFileAssetReference(manifestAsset.fileAssetId)
            : (manifestAsset?.url ?? `cos://${sha256}`),
          path,
          sha256,
        }
      }

      // 1. 应用 content 文件，重建本地详情和索引
      const hasContentChanges = [...(deltaManifest.added ?? []), ...(deltaManifest.modified ?? []), ...(deltaManifest.removed ?? [])]
        .some((path) => normalizeZipPath(path).startsWith('content/'))
      if (hasContentChanges) {
        const { unitDetail, topicDetails } = await readPackContentFromEntries(entries, targetManifest, checksums)
        const topicIds = new Set(targetManifest.topics ?? [])
        const previousTopics = await localDb.findByIndex<any>('downloaded_unit_details', 'unit_id', packId)
        for (const item of previousTopics) {
          if (item.topicId && !topicIds.has(item.topicId)) await localDb.delete('downloaded_unit_details', item.id)
        }
        await localDb.deleteByIndex('ink_scripts', 'unit_id', packId)
        await learningContentRepository.removePackContentIndex(packId)
        await persistUnitContent(unitDetail, topicDetails)
        await learningContentRepository.savePackContentIndex(packId, unitDetail.id ?? packId, unitDetail, topicDetails)
        logger.info(`  content: ${topicDetails.length} topics re-indexed`)
      }

      // 2. 应用 added asset 文件
      let skippedWebVocabAdded = 0
      for (const path of deltaManifest.added ?? []) {
        if (!isAssetPath(path)) continue
        const manifestAsset = targetAssetForPath(path)
        if (shouldSkipWebVocabularyAudio(manifestAsset, path)) {
          skippedWebVocabAdded++
          continue
        }
        const entry = entries.get(normalizeZipPath(path))
        if (!entry) throw new Error(`Delta asset file is missing: ${path}`)
        const buffer = await readEntryBuffer(entry)
        await verifyEntry(normalizeZipPath(path), buffer, checksums)
        const sha256 = await digest(buffer)

        const existingRefs = await localDb.findByIndex<any>('asset_refs', 'sha256', sha256)
        const assetRef = deltaAssetRef(path, sha256)
        if (!(await assetCacheService.isReady(sha256))) await assetCacheService.saveFromBufferWithSha256(assetRef, buffer, sha256)
        await assetCacheService.addAliases(sha256, assetRef)
        const ext = existingRefs[0]?.ext ?? extensionFrom(path, null)
        await localDb.put('asset_refs', {
          id: `${packId}:${sha256}`,
          sha256,
          packId,
          logicalPath: path,
          ext,
          updatedAt: new Date().toISOString(),
          data: '{}',
        })
      }
      logger.info(`  added: ${deltaManifest.added?.length ?? 0}${skippedWebVocabAdded ? ` (web skipped vocab audio: ${skippedWebVocabAdded})` : ''}`)

      // 3. 应用 modified asset 文件（替换旧 SHA256 → 新 SHA256）
      let skippedWebVocabModified = 0
      for (const path of deltaManifest.modified ?? []) {
        if (!isAssetPath(path)) continue
        const manifestAsset = targetAssetForPath(path)
        if (shouldSkipWebVocabularyAudio(manifestAsset, path)) {
          skippedWebVocabModified++
          // Drop any leftover local refs from older installs that still extracted these.
          const packRefs = await localDb.findByIndex<any>('asset_refs', 'pack_id', packId)
          obsoleteAssetRefs.push(...packRefs.filter((r: any) => r.logicalPath === path))
          continue
        }
        const entry = entries.get(normalizeZipPath(path))
        if (!entry) throw new Error(`Delta asset file is missing: ${path}`)
        const buffer = await readEntryBuffer(entry)
        await verifyEntry(normalizeZipPath(path), buffer, checksums)
        const newSha256 = await digest(buffer)

        // Keep the previous file until the new resource and pack version are
        // both durable. Interrupted updates may leak cache, but never break the
        // currently installed generation.
        const packRefs = await localDb.findByIndex<any>('asset_refs', 'pack_id', packId)
        const oldRefs = packRefs.filter((r: any) => r.logicalPath === path)

        const assetRef = deltaAssetRef(path, newSha256)
        if (!(await assetCacheService.isReady(newSha256))) await assetCacheService.saveFromBufferWithSha256(assetRef, buffer, newSha256)
        await assetCacheService.addAliases(newSha256, assetRef)
        const ext = extensionFrom(path, null)
        await localDb.put('asset_refs', {
          id: `${packId}:${newSha256}`,
          sha256: newSha256,
          packId,
          logicalPath: path,
          ext,
          updatedAt: new Date().toISOString(),
          data: '{}',
        })
        obsoleteAssetRefs.push(...oldRefs.filter((ref: any) => ref.sha256 !== newSha256))
      }
      logger.info(`  modified: ${deltaManifest.modified?.length ?? 0}${skippedWebVocabModified ? ` (web skipped vocab audio: ${skippedWebVocabModified})` : ''}`)

      // 4. 应用 removed asset 文件
      for (const path of deltaManifest.removed ?? []) {
        if (!isAssetPath(path)) continue
        const packRefs = await localDb.findByIndex<any>('asset_refs', 'pack_id', packId)
        const oldRefs = packRefs.filter((r: any) => r.logicalPath === path)
        obsoleteAssetRefs.push(...oldRefs)
      }
      logger.info(`  removed: ${deltaManifest.removed?.length ?? 0}`)

      // Delta packs keep unchanged pronunciations deferred against their old
      // complete ZIP. Changed/deleted entries were materialized above, so their
      // stale deferred source must not keep an obsolete ZIP alive.
      const changedAssetPaths = new Set([
        ...(deltaManifest.added ?? []),
        ...(deltaManifest.modified ?? []),
        ...(deltaManifest.removed ?? []),
      ].map(normalizeZipPath))
      const deferredRows = await localDb.findByIndex<DeferredPackAsset>('deferred_pack_assets', 'pack_id', packId)
      await deferredPackAssetService.withPackLock(packId, async () => {
        await Promise.all(deferredRows
          .filter((row) => changedAssetPaths.has(normalizeZipPath(row.zipPath)))
          .map((row) => localDb.delete('deferred_pack_assets', row.id)))
      })

      // 5. 更新 pack 记录
      await markPackOperationCommitting(packId)
      const pack = await localDb.get<InstalledLearningPack>('downloaded_packs', packId)
      if (pack) {
        await localDb.put('downloaded_packs', {
          ...pack,
          version: toVersion,
          title: targetManifest.title,
          manifest: targetManifest,
          status: 'installed',
          installedAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        })
      }
      await pruneUnreferencedPackZips(packId)

      // Garbage collection is intentionally last. A failure here only leaves
      // extra cache files and can be retried; it cannot corrupt the new pack.
      for (const oldRef of obsoleteAssetRefs) {
        try {
          await localDb.delete('asset_refs', oldRef.id)
          const remaining = await localDb.findByIndex<any>('asset_refs', 'sha256', oldRef.sha256)
          if (remaining.length === 0) await assetCacheService.remove(oldRef.sha256)
        } catch (error) {
          logger.warn('delta asset garbage collection failed', { packId, sha256: oldRef.sha256, error })
        }
      }

      const elapsed = ((performance.now() - startTime) / 1000).toFixed(1)
      logger.info(`🎉 增量安装完成! 耗时 ${elapsed}s`)
      return (await localDb.get<InstalledLearningPack>('downloaded_packs', packId))!
    } finally {
      await reader.close()
    }
  },

  /**
   * Full uninstall in-path: metadata + content index + best-effort file delete.
   * GC only retries files that failed to delete (crash-safe via journal.filesToRemove).
   */
  async uninstallMetadata(
    packId: string,
    onProgress?: LearningPackInstallProgressHandler,
  ): Promise<void> {
    const { assertLearningAudioPathNotInUse } = await import('../native/learning-audio-resource-lease')
    await assertLearningAudioPathNotInUse('learning-packs/' + packId + '/')
    const report = (step: string, progress: number, detail?: LearningPackInstallProgress) => {
      onProgress?.(step, Math.min(99, Math.round(progress)), { label: step, ...detail })
    }
    const timer = createTimer(`learning-pack:uninstall-metadata:${packId}`)
    logger.info(`[uninstall:${packId}] start`)
    report('preparing', 4)
    const pack = await localDb.get<InstalledLearningPack>('downloaded_packs', packId)
    timer.lap('load pack record', { found: Boolean(pack) })
    if (!pack) {
      await drainPackGcQueueInternal()
      onProgress?.('finishing', 100, { label: 'finishing' })
      return
    }
    await beginPackOperation(packId, 'uninstall')

    report('resolving_refs', 18, { current: 0, total: 0 })
    let myRefs = await localDb.findByIndex<any>('asset_refs', 'pack_id', packId)
    // Web never installs vocabulary pronunciations/example audio; skip them on
    // uninstall too so old leftover word-audio refs do not dominate shared counting.
    if (!hasAppFilesystem()) {
      const before = myRefs.length
      myRefs = myRefs.filter((ref) => !isSkippableWebVocabularyAudioAssetRef(ref))
      const skipped = before - myRefs.length
      if (skipped > 0) {
        logger.info(`Web: skip uninstalling ${skipped} vocabulary audio assets`)
      }
    }
    timer.lap('load asset refs', { packRefs: myRefs.length })

    const uniqueShas = [...new Set(myRefs.map((ref) => String(ref.sha256)).filter(Boolean))]
    const sharedSha = new Set<string>()
    const shaTotal = uniqueShas.length
    report('resolving_refs', 18, { current: 0, total: shaTotal })
    // Batch like install: findByIndexIn instead of N× findByIndex.
    let shaDone = 0
    for (const shaBatch of chunkArray(uniqueShas, 80)) {
      const allRefs = await localDb.findByIndexIn<any>('asset_refs', 'sha256', shaBatch)
      const bySha = new Map<string, any[]>()
      for (const ref of allRefs) {
        const sha = String(ref.sha256 ?? '')
        if (!sha) continue
        const list = bySha.get(sha)
        if (list) list.push(ref)
        else bySha.set(sha, [ref])
      }
      for (const sha of shaBatch) {
        const refs = bySha.get(sha) ?? []
        if (refs.some((ref) => ref.packId !== packId)) sharedSha.add(sha)
      }
      shaDone += shaBatch.length
      report('resolving_refs', 18 + Math.round((shaDone / Math.max(shaTotal, 1)) * 20), {
        current: shaDone,
        total: shaTotal,
      })
    }
    timer.lap('compute shared asset refs', { sharedAssetCount: sharedSha.size })

    const filesToRemove = [...new Set(
      myRefs
        .map((ref) => String(ref.sha256 ?? ''))
        .filter((sha) => sha && !sharedSha.has(sha)),
    )]
    const keptFiles = uniqueShas.length - filesToRemove.length

    // Keep SQLite cleanup sequential. The web adapter is much happier when
    // large deletes do not compete on the same connection.
    report('removing_indexes', 40, { current: 0, total: 0 })
    try {
      await deferredPackAssetService.withPackLock(packId, () => localDb.deleteByIndex('deferred_pack_assets', 'pack_id', packId))
      await localDb.deleteByIndex('asset_refs', 'pack_id', packId)
      timer.lap('delete asset refs', { deletedRefs: myRefs.length })
      await learningContentRepository.removePackContentIndex(packId, (current, total, phase) => {
        const base = phase === 'scanning' ? 42 : 50
        const span = phase === 'scanning' ? 8 : 20
        const ratio = total > 0 ? current / total : 1
        report('removing_indexes', base + Math.round(ratio * span), {
          current,
          total,
          currentItem: phase,
        })
      })
      timer.lap('remove content index')
      await localDb.deleteByIndex('ink_scripts', 'unit_id', packId)
      timer.lap('delete ink scripts')
      await localDb.deleteByIndex('downloaded_unit_details', 'unit_id', packId)
      timer.lap('delete topic unit details')
      await localDb.delete('downloaded_unit_details', packId)
      timer.lap('delete root unit detail')
      report('removing_pack_record', 72)
      await localDb.delete('downloaded_packs', packId)
      timer.lap('delete downloaded pack record')
    } catch (error) {
      logger.warn(`关联数据清理异常: ${packId}`, error)
      const journal = await localDb.get<PackOperationJournal>('kv', operationJournalId(packId))
      if (journal) await restorePackOperation(journal)
      throw error
    }

    // Persist the sha list before file I/O so crash recovery never invents an empty job.
    await markPackOperationCommitting(packId, filesToRemove)
    invalidateInstalledPackMediaCache(packId)
    void import('@/features/vn-engine/prepare-story-vn-entry')
      .then((mod) => mod.clearPreparedStoryVnEntry())
      .catch(() => undefined)

    const fileTotal = filesToRemove.length
    report('reclaiming_files', 78, { current: 0, total: fileTotal })
    const failedFiles: string[] = []
    let fileDone = 0
    for (const shaBatch of chunkArray(filesToRemove, 8)) {
      const results = await Promise.allSettled(shaBatch.map((sha256) => assetCacheService.remove(sha256)))
      results.forEach((result, index) => {
        if (result.status === 'rejected') {
          failedFiles.push(shaBatch[index]!)
          logger.warn('asset remove failed during uninstall', { packId, sha256: shaBatch[index], error: result.reason })
        }
      })
      fileDone += shaBatch.length
      report('reclaiming_files', 78 + Math.round((fileDone / Math.max(fileTotal, 1)) * 18), {
        current: fileDone,
        total: fileTotal,
      })
    }
    await deferredPackAssetService.discardPack(packId).catch((error) => {
      logger.warn('discardPack failed during uninstall', { packId, error: debugError(error) })
    })
    if (hasAppFilesystem()) {
      await Filesystem.rmdir({
        path: `learning-packs/${packId}`,
        directory: Directory.Data,
        recursive: true,
      }).catch(() => undefined)
    }
    timer.lap('reclaim files', {
      removed: filesToRemove.length - failedFiles.length,
      failed: failedFiles.length,
      keptShared: keptFiles,
    })

    if (failedFiles.length > 0) {
      await markPackOperationCommitting(packId, failedFiles)
      await putPackGcJob({
        id: packGcJobId(packId),
        packId,
        filesToRemove: failedFiles,
        version: pack.version,
        title: pack.title,
        createdAt: new Date().toISOString(),
        status: 'pending',
      })
      logger.info(`🗑️ 卸载元数据完成，${failedFiles.length} 个文件改由 GC 重试: ${packId}`)
    } else {
      await finishPackOperation(packId)
      await recordPackAudit({
        packId,
        action: 'uninstall',
        version: pack.version ?? null,
        previousVersion: pack.version ?? null,
        title: pack.title,
      })
      logger.info(`🗑️ 卸载完成: ${packId} (${pack.title} v${pack.version}); removed ${filesToRemove.length}, retained ${keptFiles}`)
    }
    report('finishing', 100)
    onProgress?.('finishing', 100, { label: 'finishing' })
    timer.done({ packId, title: pack.title, version: pack.version })
  },

  /** Full uninstall; awaits residual GC only when some file deletes failed. */
  async uninstall(packId: string, onProgress?: LearningPackInstallProgressHandler): Promise<void> {
    await this.uninstallMetadata(packId, onProgress)
    await drainPackGcQueueInternal()
  },

  listInstalled(): Promise<InstalledLearningPack[]> {
    return localDb.list<InstalledLearningPack>('downloaded_packs')
  },

  async isInstalled(packId: string): Promise<boolean> {
    const pack = await localDb.get<InstalledLearningPack>('downloaded_packs', packId)
    return pack?.status === 'installed'
  },

  /** 🔍 调试用：打印所有离线存储状态 */
  async dumpStatus(): Promise<void> {
    const packs = await localDb.list<InstalledLearningPack>('downloaded_packs')
    const unitDetails = await localDb.list<any>('downloaded_unit_details')
    const inkScripts = await localDb.list<any>('ink_scripts')
    const localAssets = await localDb.list<any>('local_assets')
    const assetRefs = await localDb.list<any>('asset_refs')
    const vocabCount = await localDb.count('offline_vocabularies')
    const chunkCount = await localDb.count('offline_chunks')
    const patternCount = await localDb.count('offline_patterns')
    const refCount = await localDb.count('offline_content_refs')

    console.group('📦 [learning-pack] 离线存储状态总览')
    console.log('downloaded_packs:', packs.length, packs.map(p => `${p.title} v${p.version} [${p.status}]`))
    console.log('downloaded_unit_details:', unitDetails.length)
    console.log('ink_scripts:', inkScripts.length)
    console.log('local_assets:', localAssets.length, localAssets.filter((a: any) => a.status === 'ready').length, 'ready')
    console.log('asset_refs:', assetRefs.length)
    // 按 sha256 分组统计引用计数
    const sha256Counts = new Map<string, number>()
    for (const ref of assetRefs) {
      sha256Counts.set(ref.sha256, (sha256Counts.get(ref.sha256) ?? 0) + 1)
    }
    const sharedFiles = [...sha256Counts.values()].filter(c => c > 1).length
    if (sharedFiles > 0) console.log(`  └─ 其中 ${sharedFiles} 个文件被多个包共享 (总去重节省: 计算中...)`)
    console.log('offline_vocabularies:', vocabCount)
    console.log('offline_chunks:', chunkCount)
    console.log('offline_patterns:', patternCount)
    console.log('offline_content_refs:', refCount)
    console.groupEnd()
  },
}
