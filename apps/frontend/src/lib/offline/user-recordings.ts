import { hasAppFilesystem } from '@/lib/native/platform'
import { Capacitor } from '@capacitor/core'
import { Directory, Filesystem } from '@capacitor/filesystem'
import { BlobReader, BlobWriter, ZipWriter } from '@zip.js/zip.js'
import { getCurrentSessionSnapshot } from '@/providers/auth-session'
import {
  createFileReference,
  createFileAssetReference,
  uploadBatchRecordingsZip,
  uploadFileToCosAndComplete,
} from '@/features/file-assets/api'
import { digestSync } from '@/lib/offline/sha256'
import { localDb } from './unified-storage'
import { createId } from './utils'
import { isOutboxQuarantined, type SyncOutboxItem } from './sync-outbox'

export class RecordingDependencyError extends Error { constructor(cause: unknown) { super('录音尚未上传，练习记录已保留', { cause }); this.name = 'RecordingDependencyError' } }

export const LOCAL_RECORDING_SCHEME = 'user-recording://'
type Recording = {
  id: string; ownerId: string; filename: string; mimeType: string; path?: string; base64?: string
  remoteReference?: string; pendingAssetId?: string; createdAt: string
}
const uploads = new Map<string, Promise<string>>()

const BATCH_MAX_FILES = 20
const BATCH_MAX_BYTES = 40 * 1024 * 1024

async function base64(blob: Blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer())
  let binary = ''
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(binary)
}
function fromBase64(data: string, mimeType: string) {
  return new Blob([Uint8Array.from(atob(data), char => char.charCodeAt(0))], { type: mimeType })
}
async function metadata(reference: string): Promise<Recording> {
  const id = reference.slice(LOCAL_RECORDING_SCHEME.length)
  const row = await localDb.get<Recording>('kv', `user-recording:${id}`)
  if (!row || row.ownerId !== getCurrentSessionSnapshot()?.user?.id) throw new Error('录音在本机不可用')
  return row
}

async function readRecordingBlob(row: Recording): Promise<Blob> {
  if (row.path) {
    const { data } = await Filesystem.readFile({ path: row.path, directory: Directory.Data })
    return data instanceof Blob ? data : fromBase64(data, row.mimeType)
  }
  if (row.base64) return fromBase64(row.base64, row.mimeType)
  throw new Error('录音文件缺失，待同步记录已保留')
}

function extensionFor(filename: string, mimeType: string) {
  const fromName = filename.includes('.') ? filename.split('.').pop() : ''
  if (fromName && /^[a-z0-9]{2,5}$/i.test(fromName)) return fromName.toLowerCase()
  if (mimeType.includes('mp4') || mimeType.includes('m4a')) return 'm4a'
  if (mimeType.includes('mpeg') || mimeType.includes('mp3')) return 'mp3'
  return 'webm'
}

/** Collect unique local recording ids from a nested payload. */
export function collectLocalRecordingIds(value: unknown, into = new Set<string>()): Set<string> {
  if (typeof value === 'string') {
    if (value.startsWith(LOCAL_RECORDING_SCHEME)) {
      into.add(value.slice(LOCAL_RECORDING_SCHEME.length))
    } else if (value.includes(LOCAL_RECORDING_SCHEME) && /^[\[{]/.test(value)) {
      try { collectLocalRecordingIds(JSON.parse(value), into) } catch { /* ignore */ }
    }
    return into
  }
  if (Array.isArray(value)) {
    for (const item of value) collectLocalRecordingIds(item, into)
    return into
  }
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) collectLocalRecordingIds(child, into)
  }
  return into
}

/** The durable local identity is committed with its upload operation before returning. */
export async function saveUserRecording(blob: Blob, filename = 'recording.webm'): Promise<string> {
  if (!blob.size) throw new Error('录音内容为空')
  const ownerId = getCurrentSessionSnapshot()?.user?.id
  if (!ownerId) throw new Error('请先登录后保存录音')
  const id = createId('recording'), now = new Date().toISOString()
  const row: Recording = { id: `user-recording:${id}`, ownerId, filename, mimeType: blob.type || 'audio/webm', createdAt: now }
  const data = await base64(blob)
  if (hasAppFilesystem()) {
    row.path = `user-recordings/${encodeURIComponent(ownerId)}/${id}`
    await Filesystem.writeFile({ path: row.path, directory: Directory.Data, data, recursive: true })
  } else row.base64 = data
  const queueId = `recording-upload:${id}`
  try {
    await localDb.commitLocalWrites([
      { table: 'kv', value: row },
      { table: 'outbox', value: { id: queueId, entityType: 'user_recording', entityId: id, operation: 'create',
        payload: { reference: `${LOCAL_RECORDING_SCHEME}${id}` }, clientMutationId: queueId,
        revision: 1, status: 'pending', retryCount: 0, createdAt: now, updatedAt: now, nextRetryAt: now } },
    ])
  } catch (error) {
    if (row.path) await Filesystem.deleteFile({ path: row.path, directory: Directory.Data }).catch(() => undefined)
    throw error
  }
  return `${LOCAL_RECORDING_SCHEME}${id}`
}

/**
 * Drop a durable local recording that was never attached to a submitted answer.
 * Safe no-op for non-local references or missing rows.
 */
export async function discardUserRecording(reference: string | null | undefined): Promise<void> {
  if (!reference?.startsWith(LOCAL_RECORDING_SCHEME)) return
  const id = reference.slice(LOCAL_RECORDING_SCHEME.length)
  const row = await localDb.get<Recording>('kv', `user-recording:${id}`)
  if (row?.path) {
    await Filesystem.deleteFile({ path: row.path, directory: Directory.Data }).catch(() => undefined)
  }
  await localDb.commitLocalWrites([
    { table: 'kv', deleteId: `user-recording:${id}` },
    { table: 'outbox', deleteId: `recording-upload:${id}` },
  ])
  uploads.delete(reference)
}

export async function resolveLocalRecording(reference: string): Promise<string> {
  if (!reference.startsWith(LOCAL_RECORDING_SCHEME)) return reference
  const row = await metadata(reference)
  if (row.path) {
    try {
      await Filesystem.stat({ path: row.path, directory: Directory.Data })
      const uri = await Filesystem.getUri({ path: row.path, directory: Directory.Data })
      if (uri.uri.startsWith('manyu-local:')) return uri.uri
      return Capacitor.convertFileSrc(uri.uri)
    } catch { if (row.remoteReference) return row.remoteReference; throw new Error('本机录音文件缺失') }
  }
  if (row.base64) return `data:${row.mimeType};base64,${row.base64}`
  if (row.remoteReference) return row.remoteReference
  throw new Error('录音在本机不可用')
}

/** 给失败原因加上阶段前缀（读取 / 上传 / 绑定），保留原始错误的 HTTP 状态，供同步日志展示与错误分类。 */
async function withStage<T>(stage: string, run: () => Promise<T>): Promise<T> {
  try {
    return await run()
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (message.startsWith(`${stage}失败：`)) throw error
    const wrapped = new Error(`${stage}失败：${message}`, { cause: error })
    const response = (error as { response?: unknown } | null)?.response
    if (response) (wrapped as { response?: unknown }).response = response
    throw wrapped
  }
}

export async function uploadUserRecording(reference: string): Promise<string> {
  if (!reference.startsWith(LOCAL_RECORDING_SCHEME)) return reference
  const existing = uploads.get(reference)
  if (existing) return existing
  const work = (async () => {
    let row = await metadata(reference)
    let uploadedNow = false
    if (!row.remoteReference) {
      uploadedNow = true
      let assetId = row.pendingAssetId
      if (!assetId) {
        const blob = await withStage('读取本地录音', () => readRecordingBlob(row))
        const mimeType = row.mimeType?.trim() || blob.type || 'audio/webm'
        const filename = row.filename || `recording.${extensionFor(row.filename || 'recording.webm', mimeType)}`
        const asset = await withStage('上传到云存储', () => uploadFileToCosAndComplete({
          file: new File([blob], filename, { type: mimeType }),
          group: 'user_recording',
        }))
        if (getCurrentSessionSnapshot()?.user?.id !== row.ownerId) throw new Error('录音所属账号已切换，上传状态已保留')
        // Persist the asset id before binding so a failed createFileReference
        // does not force a second COS upload on the next sync attempt.
        assetId = asset.id
        row = { ...row, pendingAssetId: assetId, mimeType, filename }
        await localDb.put('kv', row)
      }
      // A recording is not delivered until its server reference protects it from orphan cleanup.
      await withStage('绑定文件引用', () => createFileReference(assetId!, 'practice_recording', row.id))
      row = {
        id: row.id,
        ownerId: row.ownerId,
        filename: row.filename,
        mimeType: row.mimeType,
        path: row.path,
        base64: row.base64,
        createdAt: row.createdAt,
        remoteReference: createFileAssetReference(assetId),
      }
      await localDb.put('kv', row)
    }
    const id = reference.slice(LOCAL_RECORDING_SCHEME.length)
    await localDb.patchOutbox(`recording-upload:${id}`, 1, 'synced')
    // 此前以「去掉录音」降级推送过的快照，补推带远端引用的版本。
    if (uploadedNow) await requeueSnapshotsReferencingRecordings([id])
    return row.remoteReference!
  })()
  uploads.set(reference, work)
  try { return await work } finally { uploads.delete(reference) }
}

type PackEntry = {
  localId: string
  reference: string
  row: Recording
  blob: Blob
  sha256: string
  pathInZip: string
}

async function listPendingRecordingIds(): Promise<string[]> {
  const ids = new Set<string>()
  const blocked = new Set<string>()
  const nowIso = new Date().toISOString()
  const outbox = await localDb.list<SyncOutboxItem>('outbox')
  for (const item of outbox) {
    if (item.status !== 'pending' && item.status !== 'failed') continue
    // 退避期内 / 已隔离的录音不参与本轮预上传，避免每轮都重读文件、重算 sha256 并重复失败。
    if (item.entityType === 'user_recording' && item.status === 'failed'
      && (isOutboxQuarantined(item) || Boolean(item.nextRetryAt && item.nextRetryAt > nowIso))) {
      if (item.entityId) blocked.add(item.entityId)
      continue
    }
    if (item.entityType === 'user_recording') {
      const reference = (item.payload as { reference?: string } | undefined)?.reference
      if (reference?.startsWith(LOCAL_RECORDING_SCHEME)) {
        ids.add(reference.slice(LOCAL_RECORDING_SCHEME.length))
      } else if (item.entityId) {
        ids.add(item.entityId)
      }
      continue
    }
    if (['daily_practice', 'practice_turn', 'topic_submission'].includes(item.entityType)) {
      collectLocalRecordingIds(item.payload, ids)
    }
  }
  return [...ids].filter((id) => !blocked.has(id))
}

async function buildRecordingPack(localIds: string[], deadline: number): Promise<PackEntry[]> {
  const ownerId = getCurrentSessionSnapshot()?.user?.id
  if (!ownerId) return []
  const entries: PackEntry[] = []
  for (const localId of localIds) {
    if (Date.now() > deadline) break
    const reference = `${LOCAL_RECORDING_SCHEME}${localId}`
    try {
      const row = await metadata(reference)
      if (row.remoteReference) {
        await localDb.patchOutbox(`recording-upload:${localId}`, 1, 'synced')
        continue
      }
      const blob = await readRecordingBlob(row)
      const sha256 = digestSync(await blob.arrayBuffer())
      const ext = extensionFor(row.filename, row.mimeType)
      entries.push({
        localId,
        reference,
        row,
        blob,
        sha256,
        pathInZip: `files/${localId}.${ext}`,
      })
    } catch {
      // Leave for single-upload fallback / RecordingDependencyError on dependents.
    }
  }
  return entries
}

async function packAndUploadChunk(chunk: PackEntry[]): Promise<number> {
  if (chunk.length === 0) return 0
  const writer = new ZipWriter(new BlobWriter('application/zip'))
  const manifest = {
    entries: chunk.map((entry) => ({
      localId: entry.localId,
      path: entry.pathInZip,
      filename: entry.row.filename,
      mimeType: entry.row.mimeType,
      sha256: entry.sha256,
      bizId: entry.row.id,
    })),
  }
  await writer.add('manifest.json', new BlobReader(new Blob([JSON.stringify(manifest)], { type: 'application/json' })))
  for (const entry of chunk) {
    await writer.add(entry.pathInZip, new BlobReader(entry.blob))
  }
  const zip = await writer.close()
  const { results } = await uploadBatchRecordingsZip(zip)
  let synced = 0
  const uploadedIds: string[] = []
  const byId = new Map(results.map((row) => [row.localId, row]))
  for (const entry of chunk) {
    const result = byId.get(entry.localId)
    if (result?.status !== 'synced' || !result.assetId) continue
    if (getCurrentSessionSnapshot()?.user?.id !== entry.row.ownerId) {
      throw new Error('录音所属账号已切换，上传状态已保留')
    }
    entry.row.remoteReference = createFileAssetReference(result.assetId)
    await localDb.put('kv', entry.row)
    await localDb.patchOutbox(`recording-upload:${entry.localId}`, 1, 'synced')
    uploadedIds.push(entry.localId)
    synced += 1
  }
  await requeueSnapshotsReferencingRecordings(uploadedIds)
  return synced
}

/**
 * Pre-flush: pack pending local recordings into zip chunks and upload once per chunk.
 * Returns how many recordings were acknowledged. Failures leave rows pending for single-file fallback.
 */
export async function uploadPendingRecordingsZip(
  options: { budgetMs?: number } = {},
): Promise<{ attempted: number; synced: number }> {
  // 时间预算：超出后不再读取新文件 / 不再开新的分块，剩余录音留到下一轮。
  const deadline = Date.now() + (options.budgetMs ?? Number.POSITIVE_INFINITY)
  const localIds = await listPendingRecordingIds()
  if (localIds.length === 0) return { attempted: 0, synced: 0 }
  const pack = await buildRecordingPack(localIds, deadline)
  if (pack.length === 0) return { attempted: 0, synced: 0 }

  let synced = 0
  let chunk: PackEntry[] = []
  let chunkBytes = 0

  const flushChunk = async () => {
    if (chunk.length === 0) return
    if (Date.now() > deadline) {
      chunk = []
      chunkBytes = 0
      return
    }
    try {
      synced += await packAndUploadChunk(chunk)
    } catch (error) {
      // Fall back to per-file upload (user_recording replay), which records the failure reason per item.
      console.warn('[user-recordings] zip chunk upload failed, falling back to per-file upload', error)
    }
    chunk = []
    chunkBytes = 0
  }

  for (const entry of pack) {
    const nextBytes = chunkBytes + entry.blob.size
    if (chunk.length >= BATCH_MAX_FILES || (chunk.length > 0 && nextBytes > BATCH_MAX_BYTES)) {
      await flushChunk()
    }
    chunk.push(entry)
    chunkBytes += entry.blob.size
  }
  await flushChunk()
  return { attempted: pack.length, synced }
}

export type RecordingPrepareFailure = { reference: string; error: unknown }

export type PrepareRecordingOptions = {
  /**
   * 降级模式：单条录音不可用时把该字段置空并收集失败，而不是让整份 payload 失败。
   * 仅用于「整体快照」类数据（daily_practice）：录音失败不应阻塞学习进度同步。
   */
  degraded?: RecordingPrepareFailure[]
}

/** 退避期内的失败录音不在每次快照回放时重复上传，由录音通道按退避统一重试。 */
async function isRecordingUploadBackedOff(reference: string): Promise<boolean> {
  const id = reference.slice(LOCAL_RECORDING_SCHEME.length)
  try {
    const item = await localDb.get<SyncOutboxItem>('outbox', `recording-upload:${id}`)
    if (!item || item.status !== 'failed') return false
    if (isOutboxQuarantined(item)) return true
    return Boolean(item.nextRetryAt && item.nextRetryAt > new Date().toISOString())
  } catch {
    return false
  }
}

/** Resolve recording dependencies before submitting any record; never upload a local-only URI. */
export async function prepareRecordingPayload<T>(payload: T, options?: PrepareRecordingOptions): Promise<T> {
  if (typeof payload === 'string') {
    if (payload.startsWith(LOCAL_RECORDING_SCHEME)) {
      if (options?.degraded) {
        if (await isRecordingUploadBackedOff(payload)) {
          options.degraded.push({ reference: payload, error: new Error('录音上传处于退避或已隔离，稍后由录音通道重试') })
          return null as T
        }
        try { return await uploadUserRecording(payload) as T }
        catch (error) {
          options.degraded.push({ reference: payload, error })
          return null as T
        }
      }
      try { return await uploadUserRecording(payload) as T }
      catch (error) { throw new RecordingDependencyError(error) }
    }
    // Sentence decomposition historically encoded its per-level recording map as JSON text.
    if (payload.includes(LOCAL_RECORDING_SCHEME) && /^[\[{]/.test(payload)) {
      let parsed: unknown
      try { parsed = JSON.parse(payload) } catch { throw new Error('录音关联数据无法读取，已保留待同步操作') }
      return JSON.stringify(await prepareRecordingPayload(parsed, options)) as T
    }
    // Legacy answers may still embed expired blob: URLs. Drop them so progress
    // can sync; durable user-recording:// refs continue to upload above.
    if (payload.startsWith('blob:')) return null as T
    return payload
  }
  if (Array.isArray(payload)) return await Promise.all(payload.map((item) => prepareRecordingPayload(item, options))) as T
  if (payload && typeof payload === 'object') return Object.fromEntries(await Promise.all(Object.entries(payload).map(async ([key, value]) => [key, await prepareRecordingPayload(value, options)]))) as T
  return payload
}

/**
 * 录音真正上传成功后，把此前以「去掉录音」降级方式推送过的快照重新置为待同步，
 * 下次回放时本地引用会解析成远端引用并覆盖服务端的空字段。
 * 只处理已 synced 的 daily_practice：pending / failed 的本来就会重放。
 */
export async function requeueSnapshotsReferencingRecordings(localIds: string[]): Promise<number> {
  if (localIds.length === 0) return 0
  try {
    const wanted = new Set(localIds)
    const outbox = await localDb.list<SyncOutboxItem>('outbox')
    const now = new Date().toISOString()
    const writes: Array<{ table: 'outbox'; value: SyncOutboxItem }> = []
    for (const item of outbox) {
      if (item.entityType !== 'daily_practice' || item.status !== 'synced') continue
      const referenced = collectLocalRecordingIds(item.payload)
      if (![...referenced].some((id) => wanted.has(id))) continue
      writes.push({
        table: 'outbox',
        value: {
          ...item,
          status: 'pending',
          lastError: undefined,
          nextRetryAt: now,
          updatedAt: now,
          revision: (item.revision ?? 0) + 1,
        },
      })
    }
    if (writes.length > 0) await localDb.commitLocalWrites(writes)
    return writes.length
  } catch {
    // 重新入队失败不影响录音本身已上传；下次该快照有新作答时会带上远端引用。
    return 0
  }
}
