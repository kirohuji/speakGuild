import { localDb } from './unified-storage'
import { createId } from './utils'

export type SyncEntityType =
  | 'check_in'
  | 'user_recording'
  | 'notebook'
  | 'notebook_item'
  | 'my_unit'
  | 'word_entry'
  | 'chunk_entry'
  | 'pattern_entry'
  | 'practice_session'
  | 'practice_turn'
  | 'daily_practice'
  | 'learning_activity'
  | 'topic_session'
  | 'topic_submission'
  | 'novel_progress'
  | 'script_practice_record'
  | 'nqtr_save'

export type SyncOperation = 'create' | 'update' | 'delete' | 'complete' | 'snapshot'

export interface SyncOutboxItem<TPayload = unknown> {
  id: string
  entityType: SyncEntityType
  entityId: string
  operation: SyncOperation
  payload: TPayload
  clientMutationId: string
  createdAt: string
  updatedAt: string
  /** Monotonic local revision used to acknowledge exactly one sent payload. */
  revision?: number
  nextRetryAt?: string
  retryCount: number
  status: 'pending' | 'syncing' | 'synced' | 'failed'
  lastError?: string
  syncedAt?: string
}

/**
 * 隔离（quarantine）：永久错误或超过重试上限的项不再自动重试，也不计入「待同步」。
 * 用 nextRetryAt 的远期哨兵值表示，复用现有的 next_retry_at 列与 listDueOutbox 过滤，无需 schema 迁移。
 */
export const OUTBOX_QUARANTINE_AT = '9999-12-31T00:00:00.000Z'
/** 录音上传的自动重试上限；超过后隔离，等用户手动重试。 */
export const MAX_RECORDING_RETRIES = 8

export function isOutboxQuarantined(item: Pick<SyncOutboxItem, 'nextRetryAt'>): boolean {
  return Boolean(item.nextRetryAt && item.nextRetryAt >= OUTBOX_QUARANTINE_AT)
}

/** 本机永远无法恢复的录音错误：文件已丢失 / 元数据不存在。重试没有意义。 */
const PERMANENT_RECORDING_MARKERS = [
  '本机录音文件缺失',
  '录音在本机不可用',
  '录音文件缺失',
  '录音内容为空',
  // Capacitor Filesystem 读取不存在文件时的原生报错
  'File does not exist',
  'No such file',
]

export function isPermanentRecordingError(error: unknown): boolean {
  const status = httpStatusOf(error)
  if (status !== undefined && status >= 400 && status < 500 && ![401, 408, 409, 425, 429].includes(status)) return true
  const message = serializeError(error)
  return PERMANENT_RECORDING_MARKERS.some((marker) => message.includes(marker))
}

function httpStatusOf(error: unknown): number | undefined {
  const value = error as any
  const status = value?.response?.status ?? value?.cause?.response?.status ?? value?.status
  return typeof status === 'number' ? status : undefined
}

export const syncOutbox = {
  async enqueue<TPayload>(input: {
    entityType: SyncEntityType
    entityId: string
    operation: SyncOperation
    payload: TPayload
  }): Promise<SyncOutboxItem<TPayload>> {
    if (input.entityType === 'daily_practice') {
      await localDb.saveDailyPracticeOutbox(input.entityId, input.operation, input.payload)
      return (await localDb.get<SyncOutboxItem<TPayload>>('outbox', `daily-practice:${input.entityId}`))!
    }
    const now = new Date().toISOString()
    const existing = (await localDb.findByIndex<SyncOutboxItem<TPayload>>('outbox', 'entity_id', input.entityId)).find((item) =>
      item.entityType === input.entityType
      && item.entityId === input.entityId
      && item.operation === input.operation
      && (item.status === 'pending' || item.status === 'failed'),
    )
    if (existing) {
      const merged: SyncOutboxItem<TPayload> = {
        ...existing,
        payload: input.payload,
        updatedAt: now,
        revision: (existing.revision ?? 0) + 1,
        status: 'pending',
        lastError: undefined,
        nextRetryAt: now,
      }
      await localDb.put('outbox', merged)
      return merged
    }
    const item: SyncOutboxItem<TPayload> = {
      id: createId(),
      entityType: input.entityType,
      entityId: input.entityId,
      operation: input.operation,
      payload: input.payload,
      clientMutationId: createId(),
      createdAt: now,
      updatedAt: now,
      revision: 1,
      nextRetryAt: now,
      retryCount: 0,
      status: 'pending',
    }
    await localDb.put('outbox', item)
    return item
  },

  async listPending(types?: ReadonlySet<SyncEntityType>): Promise<SyncOutboxItem[]> {
    return localDb.listDueOutbox(new Date().toISOString(), 100, types ? [...types] : undefined)
  },

  /**
   * A replay works on a snapshot of an outbox row.  Do not acknowledge a row
   * which was coalesced with a newer payload while that request was in flight.
   */
  async markSynced(id: string, expected?: Pick<SyncOutboxItem, 'revision' | 'updatedAt'>): Promise<boolean> {
    // 标记为已同步（而非立即删除），保留 7 天审计追溯。
    // 旧记录由 cleanup() 统一清理。
    try {
      const item = await localDb.get<SyncOutboxItem>('outbox', id)
      if (!item) return false
      if (expected?.revision !== undefined) {
        if (item.revision !== expected.revision) return false
      } else if (expected?.updatedAt && item.updatedAt !== expected.updatedAt) return false
      return await localDb.patchOutbox(id, item.revision ?? 0, 'synced')
    } catch (error) {
      console.warn('[sync-outbox] markSynced update failed:', error)
      return false
    }
  },

  /** True only when a coalesced payload replaced the snapshot just replayed. */
  async hasNewerRevision(id: string, expected: Pick<SyncOutboxItem, 'revision' | 'updatedAt'>): Promise<boolean> {
    try {
      const item = await localDb.get<SyncOutboxItem>('outbox', id)
      if (!item || (item.status !== 'pending' && item.status !== 'failed')) return false
      if (expected.revision !== undefined) return item.revision !== expected.revision
      return item.updatedAt !== expected.updatedAt
    } catch {
      // A local read failure is not evidence of a new payload.  Let the next
      // foreground/background sync retry instead of spinning forever here.
      return false
    }
  },

  async markDiscarded(id: string): Promise<void> {
    // Permanent failures were removed by cleanup immediately; keep that behavior without scanning failures.
    try { await localDb.delete('outbox', id) }
    catch (error) { console.warn('[sync-outbox] markDiscarded failed:', error) }
  },

  /**
   * Drop a stuck outbox row (e.g. unresolvable notebook conflict) and clear the
   * local row's pending marker so a later pull can overwrite with server state.
   */
  async discardPending(id: string): Promise<void> {
    const item = await localDb.get<SyncOutboxItem>('outbox', id)
    if (!item) return
    await this.markDiscarded(id)
    if (item.entityType !== 'notebook' && item.entityType !== 'notebook_item') return
    const table = item.entityType === 'notebook' ? 'learning_notebooks' : 'learning_notebook_items'
    const local = await localDb.get<any>(table, item.entityId)
    if (!local) return
    if (local.lastMutationId && local.lastMutationId !== item.id) return
    await localDb.put(table, {
      ...local,
      syncStatus: 'synced',
      lastMutationId: undefined,
    })
    try {
      const { notifyLearningLibraryChanged } = await import('./learning-content.repository')
      notifyLearningLibraryChanged()
    } catch {
      // optional UI refresh
    }
  },

  /** 清理已同步记录和永久失败记录；普通失败记录不按时间过期。 */
  async cleanup(): Promise<number> {
    try {
      await localDb.pruneSyncedOutbox(new Date(Date.now() - 7 * 86400000).toISOString())
      // Ordinary failures are never deleted by age.
      return 0
    } catch {
      return 0
    }
  },

  async markFailed(id: string, error: unknown, expected?: Pick<SyncOutboxItem, 'revision' | 'updatedAt'>): Promise<boolean> {
    const item = await localDb.get<SyncOutboxItem>('outbox', id)
    if (!item) return false
    if (expected?.revision !== undefined) {
      if (item.revision !== expected.revision) return false
    } else if (expected?.updatedAt && item.updatedAt !== expected.updatedAt) return false
    const message = serializeError(error)
    // 只对录音上传启用隔离：它的失败（文件丢失、账号/权限错误）重试多少次结果都一样，
    // 其余类型（含笔记冲突重放）保持原有无限退避语义，避免关键进度被误隔离。
    if (item.entityType === 'user_recording') {
      const attempts = (item.retryCount ?? 0) + 1
      const permanent = isPermanentRecordingError(error)
      if (permanent || attempts >= MAX_RECORDING_RETRIES) {
        const reason = permanent ? '已停止自动重试（本机无法恢复该录音）' : `已重试 ${attempts} 次，已停止自动重试`
        return localDb.patchOutbox(id, item.revision ?? 0, 'failed', `${message}（${reason}）`, OUTBOX_QUARANTINE_AT)
      }
    }
    return localDb.patchOutbox(id, item.revision ?? 0, 'failed', message,
      new Date(Date.now() + Math.min(3600000, 30000 * 2 ** Math.min(item.retryCount, 7))).toISOString())
  },

  /** 手动重试：把隔离项恢复为待同步，并清零重试计数，使其重新享有完整的重试额度。 */
  async releaseQuarantined(types?: ReadonlySet<SyncEntityType>): Promise<number> {
    const items = (await localDb.list<SyncOutboxItem>('outbox'))
      .filter((item) => item.status === 'failed' && isOutboxQuarantined(item) && (!types || types.has(item.entityType)))
    if (items.length === 0) return 0
    const now = new Date().toISOString()
    await localDb.commitLocalWrites(items.map((item) => ({
      table: 'outbox' as const,
      value: { ...item, status: 'pending' as const, retryCount: 0, nextRetryAt: now, updatedAt: now, revision: (item.revision ?? 0) + 1 },
    })))
    return items.length
  },
}

function serializeError(error: unknown): string {
  if (!error) return 'Unknown error'
  if (error instanceof Error) {
    const status = (error as any)?.response?.status
    return typeof status === 'number' && !error.message.includes(String(status)) ? `${status}: ${error.message}` : error.message
  }
  if (typeof error === 'string') return error
  const value = error as any
  const status = value?.response?.status
  const message = value?.response?.data?.message ?? value?.message
  if (status && message) return `${status}: ${message}`
  if (message) return String(message)
  try {
    return JSON.stringify(error)
  } catch {
    return String(error)
  }
}
