import { localDb } from './unified-storage'
import { syncApi, type PushResult } from './sync-api'
import { syncOutbox, type SyncOutboxItem } from './sync-outbox'
import { learningContentRepository, notifyLearningLibraryChanged } from './learning-content.repository'
import { serializeNotebookWrite } from './notebook-mutations'

export type NotebookPushItem = {
  entityType: string
  entityId: string
  operation: string
  payload: any
  clientMutationId?: string
}

export type NotebookBatchContext = {
  /** Outbox ids already marked synced (or acked earlier in this flush). */
  syncedIds: Set<string>
  /** Ordered batch currently being prepared / pushed. */
  batchIds: Set<string>
  batchOrder: SyncOutboxItem[]
  /** Local notebook id → known server id (remoteId or in-batch create entityId). */
  notebookServerIds: Map<string, string>
}

/** Match a locally initialized system book before pulling its server identity. */
export async function findPulledNotebook(notebook: any) {
  const aliases = await localDb.findByIndex<any>('learning_notebooks', 'remote_id', notebook.id)
  const existing = aliases[0] ?? await localDb.get<any>('learning_notebooks', notebook.id)
  if (existing || notebook.kind !== 'uncategorized') return existing
  return (await localDb.list<any>('learning_notebooks')).find(row =>
    row.kind === 'uncategorized' && !row.deletedAt && !row.remoteId)
}

function predecessorReady(predecessor: string | undefined, ctx?: NotebookBatchContext): boolean {
  if (!predecessor) return true
  if (ctx?.syncedIds.has(predecessor)) return true
  if (!ctx?.batchOrder.length) return false
  // Current candidate is always last in batchOrder while preparing.
  const index = ctx.batchOrder.findIndex((row) => row.id === predecessor)
  return index >= 0 && index < ctx.batchOrder.length - 1
}

/**
 * Resolve payload for a notebook outbox row.
 * Returns null when dependencies are not ready for this batch (caller should skip / defer).
 * Throws when the mutation is permanently blocked outside a batch context.
 */
export async function prepareNotebookPushItem(
  item: SyncOutboxItem,
  ctx?: NotebookBatchContext,
): Promise<NotebookPushItem | null> {
  const payload = { ...(item.payload as any) }
  if (payload.predecessor) {
    const previous = await localDb.get<SyncOutboxItem>('outbox', payload.predecessor)
    const ready =
      !previous
      || previous.status === 'synced'
      || predecessorReady(payload.predecessor, ctx)
    if (!ready) {
      if (ctx) return null
      throw new Error('前置操作尚未同步')
    }
  }

  if (item.entityType === 'notebook_item') {
    const localNotebookId = payload.notebookId
    const notebook = await localDb.get<any>('learning_notebooks', localNotebookId)
    const mapped = ctx?.notebookServerIds.get(localNotebookId)
    const serverId = notebook?.remoteId ?? mapped
    if (!serverId) {
      if (ctx) return null
      throw new Error('学习本尚未同步')
    }
    payload.notebookId = serverId
    // Enrich LearningNotebookItem remoteId for deletes/status queued before this field existed.
    if (!payload.remoteId) {
      const localItem = await localDb.get<any>('learning_notebook_items', item.entityId)
      if (localItem?.remoteId) payload.remoteId = localItem.remoteId
    }
  } else {
    const notebook = await localDb.get<any>('learning_notebooks', item.entityId)
    payload.remoteId = notebook?.remoteId ?? undefined
    // Client-created notebooks use entityId as the server primary key on first create.
    if (ctx && !notebook?.remoteId) {
      ctx.notebookServerIds.set(item.entityId, item.entityId)
    } else if (ctx && notebook?.remoteId) {
      ctx.notebookServerIds.set(item.entityId, notebook.remoteId)
    }
  }

  return {
    entityType: item.entityType,
    entityId: item.entityId,
    operation: item.operation,
    payload,
    clientMutationId: item.clientMutationId,
  }
}

export async function ackNotebookPushResult(
  item: SyncOutboxItem,
  result: PushResult,
  options?: { notify?: boolean },
): Promise<void> {
  if (result?.status !== 'synced' || !result.remoteItem) {
    throw new Error(result?.error || '学习本同步未确认')
  }
  await serializeNotebookWrite(async () => {
    const table = item.entityType === 'notebook' ? 'learning_notebooks' : 'learning_notebook_items'
    const local = await localDb.get<any>(table, item.entityId)
    if (!local) return
    const remote = result.remoteItem
    const state = table === 'learning_notebook_items' && local.lastMutationId === item.id && !remote.superseded
      ? Object.fromEntries(['masteryStatus', 'reviewCount', 'intervalDays', 'easeFactor', 'lapseCount', 'lastReviewedAt', 'nextReviewAt'].filter(key => remote[key] !== undefined).map(key => [key, remote[key]])) : {}
    await localDb.put(table, { ...local, ...state, remoteId: remote.id, remoteUpdatedAt: remote.updatedAt, remoteVersion: remote.version,
      ...(remote.superseded ? { deletedAt: remote.deletedAt } : {}),
      syncStatus: local.lastMutationId === item.id ? 'synced' : local.syncStatus })
    if (remote.expressionItem) await learningContentRepository.saveRemoteExpressionEntry(remote.expressionItem)
  })
  if (options?.notify !== false) notifyLearningLibraryChanged()
}

export async function ackNotebookPushResults(
  writes: Array<{ item: SyncOutboxItem; result: PushResult }>,
): Promise<void> {
  for (const { item, result } of writes) {
    await ackNotebookPushResult(item, result, { notify: false })
  }
  if (writes.length > 0) notifyLearningLibraryChanged()
}

/**
 * Build a dependency-safe batch of notebook mutations for one /sync/push call.
 * Preserves input order; skips items whose deps are not yet satisfied.
 */
export async function selectNotebookPushBatch(
  pending: SyncOutboxItem[],
  batchSize = 100,
  alreadySyncedIds?: Iterable<string>,
): Promise<{ batch: SyncOutboxItem[]; prepared: NotebookPushItem[] }> {
  const notebookPending = pending
    .filter((item) => item.entityType === 'notebook' || item.entityType === 'notebook_item')
    .sort((a, b) =>
      Number(b.entityType === 'notebook') - Number(a.entityType === 'notebook')
      || a.createdAt.localeCompare(b.createdAt),
    )

  const ctx: NotebookBatchContext = {
    syncedIds: new Set(alreadySyncedIds ?? []),
    batchIds: new Set(),
    batchOrder: [],
    notebookServerIds: new Map(),
  }

  // Seed known remote notebook ids from local storage for items already synced.
  for (const notebook of await localDb.list<any>('learning_notebooks')) {
    if (notebook?.remoteId) ctx.notebookServerIds.set(notebook.id, notebook.remoteId)
  }

  const batch: SyncOutboxItem[] = []
  const prepared: NotebookPushItem[] = []

  for (const item of notebookPending) {
    if (batch.length >= batchSize) break
    ctx.batchOrder = [...batch, item]
    ctx.batchIds = new Set(ctx.batchOrder.map((row) => row.id))
    const pushItem = await prepareNotebookPushItem(item, ctx)
    if (!pushItem) continue
    batch.push(item)
    prepared.push(pushItem)
    if (item.entityType === 'notebook' && !ctx.notebookServerIds.has(item.entityId)) {
      ctx.notebookServerIds.set(item.entityId, item.entityId)
    }
  }

  return { batch, prepared }
}

export async function replayNotebookMutation(item: SyncOutboxItem) {
  const prepared = await prepareNotebookPushItem(item)
  if (!prepared) throw new Error('前置操作尚未同步')
  const { results } = await syncApi.push([prepared])
  await ackNotebookPushResult(item, results[0])
  return true
}

/** Version / concurrent-edit conflicts that can be recovered by rebasing onto the latest remote base. */
export function isNotebookVersionConflict(error: unknown): boolean {
  const message = typeof error === 'string'
    ? error
    : error instanceof Error
      ? error.message
      : String((error as any)?.response?.data?.message ?? (error as any)?.message ?? error ?? '')
  return message.includes('其他设备已修改')
}

export type DeletedNotebookRef = {
  id: string
  deletedAt?: string | null
  updatedAt?: string | null
  version?: number | null
}

/** Accept legacy string ids or { id, version, updatedAt, deletedAt } from pull/snapshot. */
export function normalizeDeletedNotebookRef(value: unknown): DeletedNotebookRef | null {
  if (typeof value === 'string' && value.trim()) return { id: value.trim() }
  if (!value || typeof value !== 'object') return null
  const record = value as Record<string, unknown>
  const id = typeof record.id === 'string' ? record.id.trim() : ''
  if (!id) return null
  return {
    id,
    deletedAt: typeof record.deletedAt === 'string' ? record.deletedAt : record.deletedAt == null ? null : String(record.deletedAt),
    updatedAt: typeof record.updatedAt === 'string' ? record.updatedAt : record.updatedAt == null ? null : String(record.updatedAt),
    version: typeof record.version === 'number' ? record.version : record.version == null ? null : Number(record.version),
  }
}

/** Refresh concurrency metadata on a pending local row when the server reports soft-delete. */
export function applyDeletedRefToPendingRow(row: any, ref: DeletedNotebookRef) {
  const deletedAt = ref.deletedAt || row.deletedAt || new Date().toISOString()
  return {
    ...row,
    remoteId: ref.id,
    deletedAt,
    ...(ref.updatedAt != null ? { remoteUpdatedAt: ref.updatedAt } : {}),
    ...(ref.version != null && !Number.isNaN(ref.version) ? { remoteVersion: ref.version } : {}),
  }
}

/**
 * When pull confirms a notebook_item is already deleted and the pending outbox
 * mutation is also a delete, acknowledge locally — no further push needed.
 */
export async function ackConvergedNotebookDeletes(
  entityIds: Iterable<string>,
): Promise<number> {
  const ids = new Set([...entityIds].filter(Boolean))
  if (ids.size === 0) return 0
  let acked = 0
  const pending = (await localDb.list<SyncOutboxItem>('outbox')).filter(
    (item) =>
      item.entityType === 'notebook_item'
      && ids.has(item.entityId)
      && (item.status === 'pending' || item.status === 'failed')
      && Boolean((item.payload as any)?.deleted),
  )
  for (const item of pending) {
    const local = await localDb.get<any>('learning_notebook_items', item.entityId)
    if (!local?.deletedAt) continue
    if (await syncOutbox.markSynced(item.id, item)) {
      await localDb.put('learning_notebook_items', {
        ...local,
        syncStatus: local.lastMutationId === item.id ? 'synced' : local.syncStatus,
        lastMutationId: local.lastMutationId === item.id ? undefined : local.lastMutationId,
      })
      acked += 1
    }
  }
  if (acked > 0) notifyLearningLibraryChanged()
  return acked
}

/**
 * After a pull refreshes remoteVersion/remoteUpdatedAt on a pending row, rewrite the
 * outbox payload so the next push uses that base instead of a stale predecessor receipt.
 * Returns how many mutations were rewritten.
 */
export async function rebaseConflictedNotebookMutations(
  items?: SyncOutboxItem[],
): Promise<number> {
  const pending = items ?? (await localDb.list<SyncOutboxItem>('outbox')).filter(
    (item) =>
      (item.entityType === 'notebook' || item.entityType === 'notebook_item')
      && (item.status === 'pending' || item.status === 'failed')
      && isNotebookVersionConflict(item.lastError),
  )
  let rebased = 0
  for (const item of pending) {
    if (item.entityType !== 'notebook' && item.entityType !== 'notebook_item') continue
    const table = item.entityType === 'notebook' ? 'learning_notebooks' : 'learning_notebook_items'
    const local = await localDb.get<any>(table, item.entityId)
    if (!local) {
      await localDb.delete('outbox', item.id)
      rebased += 1
      continue
    }
    const payload = { ...(item.payload as any) }
    const remoteVersion = local.remoteVersion ?? null
    const remoteUpdatedAt = local.remoteUpdatedAt ?? null
    const baseChanged =
      remoteVersion !== payload.baseVersion || remoteUpdatedAt !== payload.baseUpdatedAt
    // Pull must refresh remote* first; otherwise clearing predecessor still targets a stale base.
    if (!baseChanged) continue
    const now = new Date().toISOString()
    await localDb.put('outbox', {
      ...item,
      payload: {
        ...payload,
        predecessor: null,
        baseVersion: remoteVersion,
        baseUpdatedAt: remoteUpdatedAt,
      },
      status: 'pending' as const,
      lastError: undefined,
      nextRetryAt: now,
      updatedAt: now,
      revision: (item.revision ?? 0) + 1,
    })
    rebased += 1
  }
  return rebased
}
