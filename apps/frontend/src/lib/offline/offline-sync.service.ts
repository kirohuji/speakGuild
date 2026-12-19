import i18n from '@/lib/i18n'
import { checkInRepository, type CheckInPayload } from './check-in.repository'
import { pointsApi } from '@/features/points/api'
import { useUserStore } from '@/stores/user.store'
import {
  prepareRecordingPayload,
  uploadUserRecording,
  uploadPendingRecordingsZip,
  RecordingDependencyError,
  type RecordingPrepareFailure,
} from './user-recordings'
import {
  replayNotebookMutation,
  selectNotebookPushBatch,
  ackNotebookPushResults,
  rebaseConflictedNotebookMutations,
  isNotebookVersionConflict,
  normalizeDeletedNotebookRef,
  applyDeletedRefToPendingRow,
  ackConvergedNotebookDeletes,
} from './notebook-sync'
import { serializeNotebookWrite } from './notebook-mutations'
import { getCurrentSessionSnapshot } from '@/providers/auth-session'
import { learningStatisticsRepository } from './learning-statistics.repository'
import { batchStatisticsNotifications, notifyStatisticsChanged } from './storage-events'
import { flushPracticeActivityRecords } from '@/stores/practice-activity.store'
import { refreshLearningBadgeFromTodayRun } from '@/lib/native/learning-reminder'
import { learningApi } from '@/features/learning/api/learning-api'
import { practiceApi, expressionApi, dailyPracticeApi } from '@/features/practice/api/english-practice-api'
import { scriptCommunityApi } from '@/features/scripts/api/script-community-api'
import { writeNqtrSave } from '@/features/nqtr/api/nqtr-save-api'
import { toast } from 'sonner'
import { syncApi, type PullResult } from './sync-api'
import { localDb } from './unified-storage'
import { syncOutbox, isOutboxQuarantined, OUTBOX_QUARANTINE_AT, type SyncEntityType, type SyncOutboxItem } from './sync-outbox'
import { learningContentRepository, notifyLearningLibraryChanged } from './learning-content.repository'
import { emitPracticeSyncFailed, scriptRepository } from './script.repository'
import { useOfflineSyncStore, type OfflineSyncFailure } from '@/stores/offline-sync.store'
import { upsertWarmupRecordEntries } from './warmup-record-index'
import { dailyPracticeRepository, pullRemoteDailyProgress, restoreRemoteDailyPracticeRun } from './daily-practice.repository'
import { toIsoString, errorMessage, resolveSessionId } from './utils'
import { createLogger } from './logger'
import { resolveSyncScope, type SyncScope } from './sync-scope'
import { readSyncSnapshotZip } from './sync-snapshot'

const logger = createLogger('offline-sync')

export type { SyncScope } from './sync-scope'
export { resolveSyncScope } from './sync-scope'
export { readSyncSnapshotZip } from './sync-snapshot'

const USER_SYNC_CURSOR_KEY = 'sync:user:cursor'

export interface OfflineSyncResult {
  push: { synced: number; failed: number; skipped: number; remaining?: number; operations?: Record<string, number> }
  pull: { changed: number; deleted: number; complete?: boolean } | null
  offline?: boolean
  refreshedPacks: string[]
}

// All callers must share one real sync promise. In particular, logout must wait
// for an already-running foreground sync instead of treating it as a no-op.
let accountResetInProgress = false
let activeSyncPromise: Promise<OfflineSyncResult> | null = null
let activeSyncScope: SyncScope = 'all'
let continuationTimer: ReturnType<typeof setTimeout> | undefined
const lastAutomaticSync = new Map<string, number>()

function userSyncCursorKey(userId?: string | null) {
  return userId ? `sync:user:${userId}:cursor` : USER_SYNC_CURSOR_KEY
}

const MAX_LOGGED_FAILURES = 50
const RECORDING_STAGE_PATTERN = /^(读取本地录音|上传到云存储|绑定文件引用)失败：/

/** 当前仍失败（含退避中、已隔离）的 outbox 条目，逐条带上原因，供同步日志展示。 */
async function collectOutboxFailures(outboxTypes?: ReadonlySet<SyncEntityType>): Promise<OfflineSyncFailure[]> {
  const rows = await localDb.list<SyncOutboxItem>('outbox')
  return rows
    .filter((item) => item.status === 'failed' && (!outboxTypes || outboxTypes.has(item.entityType)))
    .map((item) => {
      const error = item.lastError || '未知错误'
      return {
        entityType: item.entityType,
        entityId: item.entityId,
        operation: item.operation,
        stage: error.match(RECORDING_STAGE_PATTERN)?.[1],
        retryCount: item.retryCount ?? 0,
        nextRetryAt: isOutboxQuarantined(item) ? undefined : item.nextRetryAt,
        quarantined: isOutboxQuarantined(item),
        error,
      }
    })
}

function summarizeFailures(failures: OfflineSyncFailure[]): string {
  const grouped = new Map<string, { count: number; error: string }>()
  for (const failure of failures) {
    const key = failure.entityType
    const entry = grouped.get(key)
    if (entry) entry.count += 1
    else grouped.set(key, { count: 1, error: failure.error })
  }
  return [...grouped.entries()].map(([type, entry]) => `${type} ×${entry.count}：${entry.error}`).join('；')
}

/** 单轮 flush 里录音 zip 预上传最多占用的时间；超出部分留给下一轮。 */
const RECORDING_PREUPLOAD_BUDGET_MS = 20_000

/** pending / failed 且未被隔离的 outbox 条数。 */
async function countActiveOutbox(outboxTypes?: ReadonlySet<SyncEntityType>): Promise<number> {
  const typeFilter = outboxTypes ? [{ column: 'entity_type', value: [...outboxTypes] }] : []
  const [open, quarantined] = await Promise.all([
    localDb.countWhere('outbox', [{ column: 'status', value: ['pending', 'failed'] }, ...typeFilter]),
    localDb.countWhere('outbox', [
      { column: 'status', value: ['pending', 'failed'] },
      { column: 'next_retry_at', value: OUTBOX_QUARANTINE_AT },
      ...typeFilter,
    ]),
  ])
  return Math.max(0, open - quarantined)
}

function isPermanentSyncError(error: unknown): boolean {
  if (error instanceof RecordingDependencyError) return false
  const message = errorMessage(error)
  const status = (error as any)?.response?.status
  return status === 404 || [
    '练习话题不存在',
    '话题不存在',
    '练习会话不存在',
    'Topic not found',
    'Session not found',
    'Not Found',
  ].some((marker) => message.includes(marker))
}

/** Pending rows used to skip pull application while the cursor still advanced — rewind so conflict bases can refresh. */
async function rewindNotebookPullCursors(userId?: string | null): Promise<void> {
  const cursorKey = userSyncCursorKey(userId)
  const raw = await localDb.get<{ id: string; value: string }>('kv', cursorKey).catch(() => null)
  if (!raw?.value) return
  try {
    const cursors = JSON.parse(raw.value) as Record<string, string | null>
    let changed = false
    for (const key of [
      'learningNotebooks',
      'learningNotebookItems',
      'deletedLearningNotebooks',
      'deletedLearningNotebookItems',
    ]) {
      if (cursors[key]) {
        cursors[key] = null
        changed = true
      }
    }
    if (!changed) return
    await localDb.put('kv', {
      id: cursorKey,
      value: JSON.stringify(cursors),
      updatedAt: new Date().toISOString(),
    })
    await localDb.put('kv', { id: 'sync:user:notebooks-complete', value: false }).catch(() => undefined)
  } catch {
    // Corrupt cursor JSON — leave as-is; next full sync path still runs.
  }
}

async function discardSessionDependents(sessionId: string): Promise<void> {
  const items = await localDb.list<SyncOutboxItem>('outbox')
  await Promise.all(items.map(async (item) => {
    const payload = item.payload as any
    const referencesSession =
      item.entityId === sessionId ||
      payload?.sessionId === sessionId ||
      payload?.data?.sessionId === sessionId
    if (referencesSession) {
      await syncOutbox.markDiscarded(item.id)
    }
  }))
}

async function applyExpressionItem(item: any): Promise<void> {
  await learningContentRepository.saveRemoteExpressionEntry(item)
}

async function cacheExpressionItem(
  expressionCache: { items: any[] } | undefined,
  item: any,
): Promise<void> {
  if (!item) return
  await applyExpressionItem(item)
  if (!expressionCache?.items) return
  const index = expressionCache.items.findIndex((expr: any) => expr.id === item.id)
  if (index >= 0) {
    expressionCache.items[index] = item
  } else {
    expressionCache.items.push(item)
  }
}

async function deleteExpressionItem(remoteId: string): Promise<void> {
  await learningContentRepository.deleteExpressionByRemoteId(remoteId)
}

async function applyPracticeSessionItem(item: any, localSessionId?: string | null): Promise<void> {
  if (!item?.id) return
  if (localSessionId && localSessionId !== item.id) {
    await localDb.delete('practice_records', `session:${localSessionId}`)
  }
  if (item.status !== 'analyzed' || !item.analysisResult) return

  if (item.summaryOnly) {
    const id = `session:${item.id}`
    const existing = await localDb.get<any>('practice_records', id)
    if (existing?.syncStatus === 'pending') return
    await localDb.put('practice_records', {
      ...existing, id, type: 'history', remoteId: item.id, sessionId: item.id,
      topicId: item.topicId, sceneId: item.sceneId, status: item.status,
      record: {
        recordId: item.id, sessionId: item.id, topicId: item.topicId,
        topicName: item.sceneSnapshot?.title || '英语输出训练',
        questionId: item.topicId, questionText: item.topicSnapshot?.title || '练习题目',
        practiceCount: item.turnCount ?? 0, lastPracticeAt: toIsoString(item.startedAt),
        status: item.status, score: item.analysisResult?.overallScore ?? null,
        summary: item.analysisResult?.summary ?? null,
        completedAt: toIsoString(item.completedAt), analyzedAt: toIsoString(item.analyzedAt),
      },
      updatedAt: toIsoString(item.updatedAt), syncStatus: 'synced',
    })
    return
  }
  const fullSession = await practiceApi.getSession(item.id).catch(() => null)
  if (!fullSession?.analysisResult || fullSession.status !== 'analyzed') return

  const analysis = fullSession.analysisResult as any
  const topicSnapshot = fullSession.topicSnapshot as any
  const sceneSnapshot = fullSession.sceneSnapshot as any
  await localDb.put('practice_records', {
    id: `session:${fullSession.id}`,
    type: 'history',
    remoteId: fullSession.id,
    sessionId: fullSession.id,
    localSessionId: localSessionId ?? undefined,
    topicId: fullSession.topicId,
    sceneId: fullSession.sceneId,
    status: fullSession.status,
    record: {
      recordId: fullSession.id,
      sessionId: fullSession.id,
      topicId: fullSession.topicId,
      topicName: sceneSnapshot?.title || '英语输出训练',
      questionId: fullSession.topicId,
      questionText: topicSnapshot?.title || '练习题目',
      practiceCount: fullSession.turnCount ?? fullSession.turns?.length ?? 0,
      lastPracticeAt: toIsoString(fullSession.startedAt) ?? new Date().toISOString(),
      status: fullSession.status,
      score: typeof analysis?.overallScore === 'number' ? analysis.overallScore : null,
      summary: typeof analysis?.summary === 'string' ? analysis.summary : null,
      completedAt: toIsoString(fullSession.completedAt),
      analyzedAt: toIsoString(fullSession.analyzedAt),
    },
    session: {
      id: fullSession.id,
      topicId: fullSession.topicId,
      sceneId: fullSession.sceneId,
      inkScriptId: fullSession.inkScriptId,
      status: fullSession.status,
      turnCount: fullSession.turnCount ?? 0,
      topicSnapshot: fullSession.topicSnapshot,
      sceneSnapshot: fullSession.sceneSnapshot,
      analysisResult: fullSession.analysisResult,
      analysisRaw: fullSession.analysisRaw,
      analysisError: fullSession.analysisError,
      startedAt: toIsoString(fullSession.startedAt),
      completedAt: toIsoString(fullSession.completedAt),
      analyzedAt: toIsoString(fullSession.analyzedAt),
      turns: fullSession.turns ?? [],
    },
    updatedAt: new Date().toISOString(),
    syncStatus: 'synced',
  })
}

async function findLocalGuidedWarmupRecord(clientRunId: string, remoteId: string) {
  const all = await localDb.list<any>('warmup_records').catch(() => [])
  return all.find((record) => record?.clientRunId === clientRunId)
    ?? all.find((record) => record?.remoteId === remoteId && String(record?.id ?? '').startsWith('guided-warmup:'))
    ?? all.find((record) => record?.remoteId === remoteId && String(record?.id ?? '').startsWith('remote-warmup:'))
    ?? null
}

async function applyWarmupRecordItem(item: any): Promise<void> {
  if (!item?.id || !Array.isArray(item.items) || item.items.length === 0) return
  // 今日任务记录由 complete 按 clientRunId 关联 run。pull 时落回本地
  // `today-warmup:<clientRunId>`，与本地作答使用同一 key —— loadToday 恢复
  // 时才能读到完整作答（含 userAnswer），而不是用空占位快照覆盖服务端。
  // 话题页 guided: 记录落回原来的 guided-warmup:... key，避免再复制成 today-warmup。
  const clientRunId = typeof item.clientRunId === 'string' && item.clientRunId && !item.clientRunId.startsWith('activity:')
    ? item.clientRunId
    : null
  const guided = Boolean(clientRunId?.startsWith('guided:'))
  const existingGuided = guided && clientRunId
    ? await findLocalGuidedWarmupRecord(clientRunId, item.id)
    : null
  const localId = existingGuided?.id
    ?? (guided ? `remote-warmup:${item.id}` : (clientRunId ? `today-warmup:${clientRunId}` : `remote-warmup:${item.id}`))
  const existing = existingGuided ?? await localDb.get<any>('warmup_records', localId).catch(() => null)
  // 本地还有未同步的新作答（离线/错题重练刚答）时，服务端旧快照不得覆盖。
  if (existing?.syncStatus === 'pending') return
  const createdAt = toIsoString(item.createdAt) ?? new Date().toISOString()
  const updatedAt = toIsoString(item.updatedAt) ?? createdAt
  const record = {
    id: localId,
    remoteId: item.id,
    clientRunId: clientRunId ?? existing?.clientRunId ?? null,
    packId: item.packId ?? existing?.packId ?? null,
    topicId: item.topicId,
    topicTitle: item.topicTitle ?? existing?.topicTitle ?? '',
    score: item.score ?? null,
    feedback: item.feedback ?? null,
    items: item.items,
    createdAt: existing?.createdAt ?? createdAt,
    updatedAt,
    practicedDate: existing?.practicedDate,
    syncStatus: 'synced',
  }
  await localDb.put('warmup_records', record)
  await upsertWarmupRecordEntries(record)
}

/** Exported for unit tests (cold-start batch apply semantics). */
export async function applyUserPullChanges(changed: any, deleted: any, checkpoint?: { id: string; value: string }): Promise<void> {
  const notebookWrites: import('./unified-storage').LocalWrite[] = []
  const pending = (await localDb.list<SyncOutboxItem>('outbox')).filter(op => op.status !== 'synced')
  const pendingIds = new Set(pending.map(op => op.entityId))
  const pendingExpressions = new Set(pending.filter(op => ['word_entry', 'chunk_entry', 'pattern_entry'].includes(op.entityType))
    .map(op => `${op.entityType.replace('_entry', '')}:${op.entityId}`))
  const hasPending = (row: any) => row && (pendingIds.has(row.id) || pendingExpressions.has(row.expressionEntryId))

  const remoteExpressions = new Map<string, any>((changed?.expressions ?? changed?.expressionItems ?? []).map((item: any) => [item.id, item]))
  for (const item of changed?.learningNotebookItems ?? []) {
    const embedded = item?.expressionItem
    if (embedded?.id && !remoteExpressions.has(embedded.id)) remoteExpressions.set(embedded.id, embedded)
  }
  const savedExpressions = await learningContentRepository.saveRemoteExpressionEntries([...remoteExpressions.values()])

  {
    const notebooks = (changed?.learningNotebooks ?? []).filter((notebook: any) => notebook?.id)
    const notebookRemoteIds = notebooks.map((notebook: any) => String(notebook.id))
    const notebooksByRemote = new Map<string, any[]>()
    if (notebookRemoteIds.length > 0) {
      for (const row of await localDb.findByIndexIn<any>('learning_notebooks', 'remote_id', notebookRemoteIds)) {
        const key = String(row.remoteId ?? '')
        const list = notebooksByRemote.get(key)
        if (list) list.push(row)
        else notebooksByRemote.set(key, [row])
      }
    }
    const notebooksById = new Map<string, any>()
    if (notebookRemoteIds.length > 0) {
      for (const row of await localDb.findByIndexIn<any>('learning_notebooks', 'id', notebookRemoteIds)) {
        notebooksById.set(String(row.id), row)
      }
    }
    let uncategorizedFallback: any | undefined
    let uncategorizedLoaded = false
    const loadUncategorizedFallback = async () => {
      if (uncategorizedLoaded) return uncategorizedFallback
      uncategorizedLoaded = true
      uncategorizedFallback = (await localDb.list<any>('learning_notebooks')).find((row) =>
        row.kind === 'uncategorized' && !row.deletedAt && !row.remoteId)
      return uncategorizedFallback
    }

    const notebookAliases = new Map<string, string>()
    for (const notebook of notebooks) {
      let existing = notebooksByRemote.get(String(notebook.id))?.[0] ?? notebooksById.get(String(notebook.id)) ?? null
      if (!existing && notebook.kind === 'uncategorized') existing = await loadUncategorizedFallback() ?? null
      notebookAliases.set(notebook.id, existing?.id ?? notebook.id)
      if (hasPending(existing)) {
        // Keep local field edits queued, but refresh concurrency metadata so conflicts can rebase.
        notebookWrites.push({
          table: 'learning_notebooks',
          value: {
            ...existing,
            remoteId: notebook.id,
            remoteUpdatedAt: notebook.updatedAt,
            remoteVersion: notebook.version,
          },
        })
        continue
      }
      notebookWrites.push({ table: 'learning_notebooks', value: { ...notebook, id: existing?.id ?? notebook.id,
        remoteId: notebook.id, remoteUpdatedAt: notebook.updatedAt, remoteVersion: notebook.version, syncStatus: 'synced' } })
    }

    const notebookItems = (changed?.learningNotebookItems ?? []).filter((item: any) => item?.id)
    const aliasNotebookIds: string[] = Array.from(new Set<string>(
      notebookItems
        .map((item: any) => String(item.notebookId || ''))
        .filter((id: string) => id.length > 0),
    ))
    const notebookAliasByRemote = new Map<string, any[]>()
    if (aliasNotebookIds.length > 0) {
      for (const row of await localDb.findByIndexIn<any>('learning_notebooks', 'remote_id', aliasNotebookIds)) {
        const key = String(row.remoteId ?? '')
        const list = notebookAliasByRemote.get(key)
        if (list) list.push(row)
        else notebookAliasByRemote.set(key, [row])
      }
    }
    const resolvedNotebookIds: string[] = Array.from(new Set<string>(
      notebookItems
        .map((item: any) => {
          const fromAlias = notebookAliases.get(item.notebookId)
          if (fromAlias) return String(fromAlias)
          const fromRemote = notebookAliasByRemote.get(String(item.notebookId))?.[0]?.id
          return String(fromRemote ?? item.notebookId ?? '')
        })
        .filter((id: string) => id.length > 0),
    ))
    const itemsByNotebookId = new Map<string, any[]>()
    if (resolvedNotebookIds.length > 0) {
      for (const row of await localDb.findByIndexIn<any>('learning_notebook_items', 'notebook_id', resolvedNotebookIds)) {
        const key = String(row.notebookId ?? '')
        const list = itemsByNotebookId.get(key)
        if (list) list.push(row)
        else itemsByNotebookId.set(key, [row])
      }
    }

    for (const item of notebookItems) {
      const remoteExpression = item.expressionItem ?? remoteExpressions.get(item.expressionItemId)
      if (!remoteExpression) throw new Error('Missing notebook expression dependency')
      const expression = savedExpressions.get(String(remoteExpression.id))
        ?? await learningContentRepository.saveRemoteExpressionEntry(remoteExpression)
      if (!expression) continue
      const notebookId = notebookAliases.get(item.notebookId)
        ?? notebookAliasByRemote.get(String(item.notebookId))?.[0]?.id
        ?? item.notebookId
      const rows = (itemsByNotebookId.get(String(notebookId)) ?? [])
        .filter((row) => row.expressionEntryId === expression.id)
      const existing = rows.find((row) => row.remoteId === item.id) ?? rows[0]
      if (rows.some(hasPending)) {
        // Refresh every pending duplicate so rebase reads the correct remote base.
        for (const row of rows.filter(hasPending)) {
          notebookWrites.push({
            table: 'learning_notebook_items',
            value: {
              ...row,
              remoteId: item.id,
              notebookId,
              expressionEntryId: expression.id,
              remoteUpdatedAt: item.updatedAt,
              remoteVersion: item.version,
            },
          })
        }
        continue
      }
      notebookWrites.push({ table: 'learning_notebook_items', value: { ...item, id: existing?.id ?? item.id,
        remoteId: item.id, notebookId, expressionEntryId: expression.id,
        remoteUpdatedAt: item.updatedAt, remoteVersion: item.version, syncStatus: 'synced', expressionItem: undefined } })
      for (const duplicate of rows) if (duplicate.id !== (existing?.id ?? item.id)) notebookWrites.push({ table: 'learning_notebook_items', deleteId: duplicate.id })
    }
  }

  const progressRows: any[] = []
  for (const item of changed?.sceneProgresses ?? []) {
    if (!item.sceneId) continue
    progressRows.push({
      id: `scene:${item.sceneId}`,
      type: 'scene',
      remoteId: item.id,
      sceneId: item.sceneId,
      readiness: item.readiness ?? 0,
      mastery: item.mastery ?? 0,
      vocabLearned: item.vocabLearned ?? 0,
      vocabTotal: item.vocabTotal ?? 0,
      chunkMastered: item.chunkMastered ?? 0,
      chunkTotal: item.chunkTotal ?? 0,
      completedPracticeCount: item.completedPracticeCount ?? 0,
      completedScriptCount: item.completedScriptCount ?? 0,
      prerequisiteCompleted: item.prerequisiteCompleted ?? false,
      updatedAt: toIsoString(item.updatedAt) ?? new Date().toISOString(),
      syncStatus: 'synced',
    })
  }
  for (const item of changed?.chunkProgresses ?? []) {
    if (!item.chunkId) continue
    progressRows.push({
      id: `chunk:${item.chunkId}`,
      type: 'chunk',
      remoteId: item.id,
      chunkId: item.chunkId,
      status: item.status ?? 'not_learned',
      seenCount: item.seenCount ?? 0,
      spokenCount: item.spokenCount ?? 0,
      correctUseCount: item.correctUseCount ?? 0,
      usedSceneIds: item.usedSceneIds ?? [],
      lastPracticedAt: toIsoString(item.lastPracticedAt),
      updatedAt: toIsoString(item.updatedAt) ?? new Date().toISOString(),
      syncStatus: 'synced',
    })
  }
  if (progressRows.length > 0) await localDb.putMany('user_progress', progressRows)

  for (const item of changed?.practiceSessions ?? []) {
    await applyPracticeSessionItem(item)
  }

  for (const item of changed?.practiceWarmupRecords ?? []) {
    await applyWarmupRecordItem(item)
  }

  await learningStatisticsRepository.saveRemoteRuns(changed?.dailyPracticeRuns ?? [])
  for (const item of changed?.dailyPracticeRuns ?? []) await restoreRemoteDailyPracticeRun(item)

  const topicSessions: any[] = []
  const topicSubmissions: any[] = []
  for (const session of changed?.topicSessions ?? []) {
    if (!session?.id) continue
    topicSessions.push({
      id: `session:${session.id}`,
      remoteId: session.id,
      topicId: session.topicId,
      sceneId: session.sceneId,
      status: session.status,
      analysisResult: session.analysisResult,
      analysisError: session.analysisError ?? null,
      startedAt: toIsoString(session.startedAt),
      completedAt: toIsoString(session.completedAt),
      analyzedAt: toIsoString(session.analyzedAt),
      submissions: session.submissions ?? [],
      updatedAt: toIsoString(session.updatedAt) ?? new Date().toISOString(),
      syncStatus: 'synced',
    })
    for (const sub of session.submissions ?? []) {
      if (!sub?.id) continue
      topicSubmissions.push({
        id: `sub:${sub.id}`,
        remoteId: sub.id,
        sessionId: session.id,
        revision: sub.revision,
        status: sub.status,
        response: sub.response,
        syncStatus: 'synced',
      })
    }
  }
  if (topicSessions.length > 0) await localDb.putMany('topic_sessions', topicSessions)
  if (topicSubmissions.length > 0) await localDb.putMany('topic_submissions', topicSubmissions)

  const expressionsToUnpin: string[] = []
  const deletedExpressionRemoteIds: string[] = Array.from(new Set<string>(
    (deleted?.expressionItems ?? [])
      .map((id: unknown) => String(id ?? ''))
      .filter((id: string) => id.length > 0),
  ))
  if (deletedExpressionRemoteIds.length > 0) {
    const deletedEntries = await localDb.findByIndexIn<any>('expression_entries', 'remote_id', deletedExpressionRemoteIds)
    const entryIds = [...new Set(deletedEntries.map((entry) => String(entry.id)))]
    const relatedByEntryId = new Map<string, any[]>()
    if (entryIds.length > 0) {
      for (const row of await localDb.findByIndexIn<any>('learning_notebook_items', 'expression_entry_id', entryIds)) {
        const key = String(row.expressionEntryId ?? '')
        const list = relatedByEntryId.get(key)
        if (list) list.push(row)
        else relatedByEntryId.set(key, [row])
      }
    }
    for (const entry of deletedEntries) {
      const related = relatedByEntryId.get(String(entry.id)) ?? []
      if (!related.some(hasPending)) {
        notebookWrites.push({ table: 'expression_entries', deleteId: entry.id })
        expressionsToUnpin.push(entry.id)
      }
    }
  }

  const convergedDeleteEntityIds = new Set<string>()
  {
    for (const [rawIds, table] of [
      [deleted?.learningNotebookItems ?? [], 'learning_notebook_items'],
      [deleted?.learningNotebooks ?? [], 'learning_notebooks'],
    ] as const) {
      const refs = rawIds.map((raw: unknown) => normalizeDeletedNotebookRef(raw)).filter(Boolean) as Array<NonNullable<ReturnType<typeof normalizeDeletedNotebookRef>>>
      const refIds = [...new Set(refs.map((ref) => ref.id))]
      const aliasesByRemote = new Map<string, any[]>()
      if (refIds.length > 0) {
        for (const row of await localDb.findByIndexIn<any>(table, 'remote_id', refIds)) {
          const key = String(row.remoteId ?? '')
          const list = aliasesByRemote.get(key)
          if (list) list.push(row)
          else aliasesByRemote.set(key, [row])
        }
      }
      const directsById = new Map<string, any>()
      if (refIds.length > 0) {
        for (const row of await localDb.findByIndexIn<any>(table, 'id', refIds)) {
          directsById.set(String(row.id), row)
        }
      }
      for (const ref of refs) {
        const aliases = aliasesByRemote.get(ref.id) ?? []
        const direct = directsById.get(ref.id)
        for (const row of direct ? [...aliases, direct] : aliases) {
          if (table === 'learning_notebook_items' && hasPending(row)) {
            notebookWrites.push({
              table,
              value: applyDeletedRefToPendingRow(row, ref),
            })
            if (pendingIds.has(row.id)) convergedDeleteEntityIds.add(row.id)
            continue
          }
          notebookWrites.push({
            table,
            value: {
              ...row,
              remoteId: ref.id,
              deletedAt: ref.deletedAt || new Date().toISOString(),
              ...(ref.updatedAt != null ? { remoteUpdatedAt: ref.updatedAt } : {}),
              ...(ref.version != null && !Number.isNaN(ref.version) ? { remoteVersion: ref.version } : {}),
            },
          })
        }
      }
    }
  }

  const deletedProgressRemoteIds = [
    ...new Set([
      ...(deleted?.sceneProgresses ?? []).map(String),
      ...(deleted?.chunkProgresses ?? []).map(String),
    ].filter(Boolean)),
  ]
  if (deletedProgressRemoteIds.length > 0) {
    const byRemote = await localDb.findByIndexIn<any>('user_progress', 'remote_id', deletedProgressRemoteIds)
    const byId = await localDb.findByIndexIn<any>('user_progress', 'id', deletedProgressRemoteIds)
    const deleteIds = [...new Set([...byRemote, ...byId].map((row) => String(row.id)))]
    if (deleteIds.length > 0) await localDb.deleteMany('user_progress', deleteIds)
  }
  if (checkpoint) notebookWrites.push({ table: 'kv', value: { ...checkpoint, updatedAt: new Date().toISOString() } })
  await localDb.commitLocalWrites(notebookWrites)
  if (convergedDeleteEntityIds.size > 0) {
    await ackConvergedNotebookDeletes(convergedDeleteEntityIds)
  }

  const favoriteAudioPin = await import('./favorite-audio-pin.service')
    .then((mod) => mod.favoriteAudioPinService)
    .catch(() => null)
  for (const entryId of expressionsToUnpin) {
    void favoriteAudioPin?.unpinExpressionAudio(entryId).catch(() => undefined)
  }
  const pinEntryIds = new Set<string>()
  const maybeOrphanEntryIds = new Set<string>()
  for (const write of notebookWrites) {
    if (write.table !== 'learning_notebook_items' || write.deleteId || !write.value) continue
    const expressionEntryId = write.value.expressionEntryId ? String(write.value.expressionEntryId) : ''
    if (!expressionEntryId) continue
    if (write.value.deletedAt) maybeOrphanEntryIds.add(expressionEntryId)
    else pinEntryIds.add(expressionEntryId)
  }
  for (const entryId of pinEntryIds) {
    const entry = await localDb.get<any>('expression_entries', entryId)
    if (entry) void favoriteAudioPin?.pinExpressionAudio(entry).catch(() => undefined)
  }
  if (maybeOrphanEntryIds.size > 0) {
    const activeIds = new Set((await localDb.activeNotebookItems()).map((row) => row.expressionEntryId))
    for (const entryId of maybeOrphanEntryIds) {
      if (!activeIds.has(entryId)) {
        void favoriteAudioPin?.unpinExpressionAudio(entryId).catch(() => undefined)
      }
    }
  }

  notifyLearningLibraryChanged()
}

async function replayItem(
  item: SyncOutboxItem,
  expressionCache?: { items: any[] },
): Promise<boolean> {
  if (item.entityType === 'check_in') {
    const payload = item.payload as CheckInPayload
    if (accountResetInProgress || payload.ownerId !== getCurrentSessionSnapshot()?.user?.id) throw new Error('签到账号已变化')
    const result = await pointsApi.checkIn({ ownerId: payload.ownerId, date: payload.date, occurredAt: payload.occurredAt,
      timeZone: payload.timeZone, clientMutationId: item.clientMutationId })
    if (!result.status || result.date !== payload.date) throw new Error('服务端尚不支持离线签到，请稍后同步')
    await checkInRepository.acknowledge(payload, result)
    if (getCurrentSessionSnapshot()?.user?.id === payload.ownerId && useUserStore.getState().currentUserId === payload.ownerId) {
      useUserStore.getState().setPointsBalance(result.points)
    }
    return true
  }
  if (item.entityType === 'user_recording') { await uploadUserRecording((item.payload as { reference: string }).reference); return true }
  if (item.entityType === 'daily_practice') {
    // 今日进度是整体快照：单条录音失败不能阻塞进度同步。失败的录音字段先置空推送，
    // 录音由独立通道按退避重试，上传成功后会把该快照重新入队补上远端引用。
    const degraded: RecordingPrepareFailure[] = []
    item = { ...item, payload: await prepareRecordingPayload(item.payload, { degraded }) }
    if (degraded.length > 0) {
      logger.warn(`daily_practice snapshot pushed without ${degraded.length} recording(s)`, degraded.map((entry) => entry.reference))
    }
  } else if (['practice_turn', 'topic_submission'].includes(item.entityType)) {
    item = { ...item, payload: await prepareRecordingPayload(item.payload) }
  }
  if (item.entityType === 'notebook' || item.entityType === 'notebook_item') return replayNotebookMutation(item)
  if (item.entityType === 'learning_activity') {
    const result = await dailyPracticeApi.recordActivity(item.payload as any)
    if ((result as any)?.accepted === false) throw new Error('学习时长未被接受')
    return true
  }
  if (item.entityType === 'my_unit') {
    if (item.operation === 'create') {
      await learningApi.startUnit(item.entityId)
      return true
    }
    if (item.operation === 'delete') {
      await learningApi.quitUnit(item.entityId)
      return true
    }
    if (item.operation === 'complete') {
      await learningApi.completeUnit(item.entityId)
      return true
    }
  }

  if (item.entityType === 'novel_progress' && item.operation === 'update') {
    const payload = item.payload as { locator?: Record<string, any>; percentage?: number }
    await learningApi.saveNovelProgress(item.entityId, {
      locator: payload.locator ?? {},
      percentage: Number(payload.percentage ?? 0),
    })
    return true
  }

  if (item.entityType === 'practice_session') {
    const payload = item.payload as any
    if (item.operation === 'create') {
      const remote = await practiceApi.createSession(payload.topicId)
      await localDb.put('kv', {
        id: `session-map:${payload.localSessionId ?? item.entityId}`,
        value: remote.id,
        updatedAt: new Date().toISOString(),
      })
      await applyPracticeSessionItem(remote, payload.localSessionId ?? item.entityId)
      return true
    }
    if (item.operation === 'update' && payload.status === 'completed') {
      const remoteSessionId = await resolveSessionId(localDb, payload.sessionId ?? item.entityId)
      if (!remoteSessionId) return false
      const updated = await practiceApi.completeSession(remoteSessionId)
      await applyPracticeSessionItem(updated, payload.sessionId ?? item.entityId)
      return true
    }
  }

  if (item.entityType === 'practice_turn' && item.operation === 'create') {
    const payload = item.payload as any
    const remoteSessionId = await resolveSessionId(localDb, payload.sessionId)
    if (!remoteSessionId) throw new Error('练习会话尚未同步')
    await practiceApi.submitTurn(remoteSessionId, payload.data)
    return true
  }

  // warmup_records 不再单独入队：统一走 daily_practice → dailyPracticeApi.complete（含 SM-2 排期）。
  // 旧的 bare push 分支已删除，避免与 complete 路径重复创建 practiceWarmupRecord。

  if (item.entityType === 'daily_practice') {
    const payload = item.payload as any
    const result = await dailyPracticeApi.complete(payload)
    // A push response is the only pull guaranteed to contain the merge which
    // that push just caused.  Apply it now; cursor advancement must never be
    // relied on to deliver this reconciliation later.
    if (result?.run) {
      const deliveredHistoryIds = Array.isArray(payload?.run?.attemptHistory)
        ? payload.run.attemptHistory.map((entry: any) => entry?.id).filter(Boolean)
        : []
      await restoreRemoteDailyPracticeRun(result.run, deliveredHistoryIds)
    }
    await localDb.putMany(
      'daily_practice_items',
      (result.itemProgresses ?? []).map((progress) => ({ ...progress, id: progress.itemId })),
    )
    const attempts = (payload?.attempts ?? []) as Array<{ id?: string; clientAttemptId?: string }>
    await Promise.all((result.syncedAttempts ?? []).map(async (clientAttemptId: string) => {
      const attempt = attempts.find((entry) => entry.clientAttemptId === clientAttemptId)
      if (attempt?.id) {
        await localDb.put('daily_practice_attempts', { ...attempt, id: attempt.id, syncStatus: 'synced' })
      }
    }))
    // 回写本地 warmup 记录：离线完成的记录，联网重放成功后标记 synced + remoteId
    const localRecordId = payload?.localWarmupRecordId
    if (localRecordId && result.warmupRecordId) {
      const existing = await localDb.get<any>('warmup_records', localRecordId)
      if (existing) {
        const next = {
          ...existing,
          remoteId: result.warmupRecordId,
          updatedAt: new Date().toISOString(),
          syncStatus: 'synced',
        }
        await localDb.put('warmup_records', next)
        await upsertWarmupRecordEntries({ ...next, updatedAt: existing.updatedAt ?? existing.createdAt ?? next.updatedAt })
      }
    }
    // Outbox acknowledgement happens in flush.  Do not mutate run sync state
    // here: this request may be carrying an older payload than a snapshot
    // coalesced into the same outbox row while the request was in flight.
    return true
  }

  // 生词本同步
  if (item.entityType === 'word_entry') {
    const payload = item.payload as any
    const word = payload.word ?? item.entityId

    if (item.operation === 'create') {
      const created = await expressionApi.create({
        type: 'word',
        original: word,
        chunkText: payload.meaning || payload.chunkText || '',
        notebookIds: payload.notebookIds,
        sourceType: payload.sourceType,
        sourceId: payload.sourceId,
        sourceSnapshot: payload.sourceSnapshot,
      })
      await cacheExpressionItem(expressionCache, created)
      return true
    }
  }

  // 句块同步
  if (item.entityType === 'chunk_entry') {
    const payload = item.payload as any
    const text = payload.chunkText ?? payload.original ?? item.entityId

    if (item.operation === 'create') {
      const created = await expressionApi.create({
        type: 'chunk',
        chunkText: text,
        original: payload.original ?? '',
        sceneName: payload.sceneName,
        notebookIds: payload.notebookIds,
        sourceType: payload.sourceType,
        sourceId: payload.sourceId,
        sourceSnapshot: payload.sourceSnapshot,
      })
      await cacheExpressionItem(expressionCache, created)
      return true
    }
  }

  // 句型同步
  if (item.entityType === 'pattern_entry') {
    const payload = item.payload as any
    const pattern = payload.pattern ?? item.entityId

    if (item.operation === 'create') {
      const created = await expressionApi.create({
        type: 'scene_phrase',
        chunkText: pattern,
        corrected: payload.example ?? pattern,
        original: payload.meaning ?? '',
        sceneName: payload.sceneName,
        notebookIds: payload.notebookIds,
        sourceType: payload.sourceType,
        sourceId: payload.sourceId,
        sourceSnapshot: payload.sourceSnapshot,
      })
      await cacheExpressionItem(expressionCache, created)
      return true
    }
  }

  // ---- 阅读/写作 TopicSession + Submission ----
  if (item.entityType === 'topic_session') {
    const payload = item.payload as any
    if (item.operation === 'create') {
      const created = await learningApi.startTopicSession(payload.topicId)
      return true
    }
    if (item.operation === 'complete') {
      const remoteId = await resolveSessionId(localDb, item.entityId)
      if (!remoteId) return false
      await learningApi.completeTopicSession(payload.topicId, remoteId)
      return true
    }
  }

  if (item.entityType === 'topic_submission') {
    const payload = item.payload as any
    if (item.operation === 'create') {
      const remoteSessionId = await resolveSessionId(localDb, payload.sessionId)
      if (!remoteSessionId) throw new Error('练习会话尚未同步')
      await learningApi.saveTopicSubmission(payload.topicId, {
        response: payload.response,
        status: payload.status ?? 'submitted',
        revision: payload.revision,
        sessionId: remoteSessionId,
      })
      return true
    }
  }

  if (item.entityType === 'script_practice_record' && item.operation === 'create') {
    const payload = item.payload as {
      episodeId: string
      data: Parameters<typeof scriptCommunityApi.completeRecord>[1]
      localId?: string
    }
    const remote = await scriptCommunityApi.completeRecord(payload.episodeId, payload.data)
    await scriptRepository.applySyncedPracticeRecord({
      localId: payload.localId,
      clientMutationId: payload.data.clientMutationId,
      record: {
        ...remote,
        episode: remote.episode ?? {
          id: payload.episodeId,
          title: '',
          chapterName: '',
          characterName: '',
          scene: { id: '', title: '' },
        },
        works: remote.works ?? [],
      },
    })
    return true
  }

  if (item.entityType === 'nqtr_save' && (item.operation === 'update' || item.operation === 'create')) {
    const payload = item.payload as Parameters<typeof writeNqtrSave>[0]
    await writeNqtrSave(payload)
    return true
  }

  return false
}

export const offlineSyncService = {
  pauseForAccountReset() {
    accountResetInProgress = true
    checkInRepository.pause()
    clearTimeout(continuationTimer)
    lastAutomaticSync.clear()
  },
  resumeForAccount() { accountResetInProgress = false; checkInRepository.resume() },
  async waitForIdle() { await activeSyncPromise?.catch(() => undefined) },
  async syncPending(userId: string) {
    if (accountResetInProgress || activeSyncPromise || typeof document === 'undefined' || document.visibilityState !== 'visible' || !navigator.onLine) return
    if (getCurrentSessionSnapshot()?.user?.id !== userId) return
    if (!(await localDb.listDueOutbox(new Date().toISOString(), 1)).length) return (await countActiveOutbox()) > 0
    if (accountResetInProgress || activeSyncPromise || getCurrentSessionSnapshot()?.user?.id !== userId) return
    const work = (async (): Promise<OfflineSyncResult> => {
      // Periodic transport sends queued facts only. Full pull/content checks stay on foreground/manual sync.
      await flushPracticeActivityRecords()
      const push = await this.flush()
      return { push, pull: null, refreshedPacks: [] }
    })()
    activeSyncPromise = work
    try { await work }
    finally { if (activeSyncPromise === work) activeSyncPromise = null }
    return (await countActiveOutbox()) > 0
  },
  async pull(userId?: string | null, types?: string[]): Promise<{
    cursors: Record<string, string | null>
    changed: number
    deleted: number
    dailyPracticeRunIds: string[]
    complete: boolean
  }> {
    const cursorKey = userSyncCursorKey(userId)
    const cursorRecord = await localDb.get<{ value?: string }>('kv', cursorKey)
    // cursors 以 JSON 对象存储在 kv 中，每种类型独立
    let cursors: Record<string, string> = {}
    try {
      cursors = cursorRecord?.value ? JSON.parse(cursorRecord.value) : {}
    } catch { /* 旧格式兼容：忽略 */ }
    // Older timestamp-only cursors could have skipped records at a page boundary.
    // Reconcile once through the same sync protocol; retain all pending local edits.
    if ((!types || types.includes('learningNotebookItems')) && !(await localDb.get<any>('kv', 'sync:user:notebook-protocol-v2'))?.value) {
      for (const type of ['learningNotebooks', 'learningNotebookItems', 'deletedLearningNotebooks', 'deletedLearningNotebookItems', 'expressionItems', 'deletedExpressionItems']) delete cursors[type]
      await localDb.commitLocalWrites([
        { table: 'kv', value: { id: cursorKey, value: JSON.stringify(cursors) } },
        { table: 'kv', value: { id: 'sync:user:notebook-protocol-v2', value: true } },
      ])
    }
    let totalChanged = 0
    let totalDeleted = 0
    const dailyPracticeRunIds = new Set<string>()
    let complete = false
    let dailyHistoryComplete = false
    let finalCursors: Record<string, string | null> = { ...cursors }
    const syncStore = useOfflineSyncStore.getState()
    // 顶栏进度只在冷启动 zip 快照阶段展示；增量分页 pull 不刷 UI。
    const reportSnapshotProgress = (pages: number, message: string) => {
      syncStore.setRestoreProgress({ phase: 'snapshot', pages, message })
    }

    const countChanged = (changed: PullResult['changed']) =>
      (changed.expressions?.length ?? 0)
      + (changed.expressionItems?.length ?? 0)
      + (changed.sceneProgresses?.length ?? 0)
      + (changed.chunkProgresses?.length ?? 0)
      + (changed.practiceSessions?.length ?? 0)
      + (changed.practiceTurns?.length ?? 0)
      + (changed.topicSessions?.length ?? 0)
      + (changed.practiceWarmupRecords?.length ?? 0)
      + (changed.dailyPracticeRuns?.length ?? 0)
      + (changed.learningNotebooks?.length ?? 0)
      + (changed.learningNotebookItems?.length ?? 0)

    const countDeleted = (deleted: PullResult['deleted']) =>
      (deleted.expressionItems?.length ?? 0)
      + (deleted.sceneProgresses?.length ?? 0)
      + (deleted.chunkProgresses?.length ?? 0)
      + (deleted.learningNotebooks?.length ?? 0)
      + (deleted.learningNotebookItems?.length ?? 0)

    const len = (value: unknown) => (Array.isArray(value) ? value.length : 0)
    const nonzeroCounts = (counts: Record<string, number>) =>
      Object.fromEntries(Object.entries(counts).filter(([, n]) => n > 0))
    const summarizePullBatch = (changed: PullResult['changed'], deleted: PullResult['deleted'], hasMore?: Record<string, boolean>) => {
      const changedByType = nonzeroCounts({
        expressions: len(changed.expressions),
        expressionItems: len(changed.expressionItems),
        sceneProgresses: len(changed.sceneProgresses),
        chunkProgresses: len(changed.chunkProgresses),
        topicSessions: len(changed.topicSessions),
        practiceSessions: len(changed.practiceSessions),
        practiceTurns: len(changed.practiceTurns),
        practiceWarmupRecords: len(changed.practiceWarmupRecords),
        dailyPracticeRuns: len(changed.dailyPracticeRuns),
        learningNotebooks: len(changed.learningNotebooks),
        learningNotebookItems: len(changed.learningNotebookItems),
      })
      const deletedByType = nonzeroCounts({
        expressionItems: len(deleted.expressionItems),
        sceneProgresses: len(deleted.sceneProgresses),
        chunkProgresses: len(deleted.chunkProgresses),
        learningNotebooks: len(deleted.learningNotebooks),
        learningNotebookItems: len(deleted.learningNotebookItems),
      })
      const remainingHasMore = Object.entries(hasMore ?? {})
        .filter(([, more]) => Boolean(more))
        .map(([type]) => type)
      return {
        changedTotal: countChanged(changed),
        deletedTotal: countDeleted(deleted),
        changedByType,
        deletedByType,
        remainingHasMore,
      }
    }

    // Cold start (no cursors, full pull): prefer one zip snapshot, then resume with pages.
    const notebooksComplete = (await localDb.get<{ value?: boolean }>('kv', 'sync:user:notebooks-complete'))?.value
    const isColdStart = !types && Object.keys(cursors).length === 0 && !notebooksComplete
    if (isColdStart) {
      try {
        reportSnapshotProgress(0, '正在同步数据')
        const downloadStartedAt = Date.now()
        const snapshot = await syncApi.pullSnapshot()
        const downloadMs = Date.now() - downloadStartedAt
        const zipBytes = snapshot.buffer.byteLength
        const zipKb = (zipBytes / 1024).toFixed(1)
        const zipMb = (zipBytes / (1024 * 1024)).toFixed(2)
        const parseStartedAt = Date.now()
        const payload = await readSyncSnapshotZip(snapshot.buffer)
        const parseMs = Date.now() - parseStartedAt
        if (userId && payload.userId !== userId) throw new Error('Account changed')
        const summary = summarizePullBatch(payload.changed, payload.deleted, payload.hasMore)
        reportSnapshotProgress(1, '正在同步数据')
        const applyStartedAt = Date.now()
        await serializeNotebookWrite(() => batchStatisticsNotifications(() => applyUserPullChanges(
          payload.changed,
          payload.deleted,
          { id: cursorKey, value: JSON.stringify(payload.cursors) },
        )))
        const applyMs = Date.now() - applyStartedAt
        for (const run of payload.changed.dailyPracticeRuns ?? []) {
          if (typeof run?.clientRunId === 'string' && run.clientRunId) dailyPracticeRunIds.add(run.clientRunId)
        }
        totalChanged += summary.changedTotal
        totalDeleted += summary.deletedTotal
        finalCursors = payload.cursors
        cursors = Object.fromEntries(
          Object.entries(payload.cursors).filter((entry): entry is [string, string] => typeof entry[1] === 'string' && entry[1].length > 0),
        )
        dailyHistoryComplete ||= !payload.hasMore?.dailyPracticeRuns
        if (payload.complete || snapshot.complete || !Object.values(payload.hasMore ?? {}).some(Boolean)) {
          complete = true
        }
        logger.info('cold-start snapshot applied', {
          zipBytes,
          zipSize: `${zipKb} KB / ${zipMb} MB`,
          downloadMs,
          parseMs,
          applyMs,
          totalMs: downloadMs + parseMs + applyMs,
          headerComplete: snapshot.complete,
          payloadComplete: payload.complete,
          appliedComplete: complete,
          changedTotal: summary.changedTotal,
          deletedTotal: summary.deletedTotal,
          changedByType: summary.changedByType,
          deletedByType: summary.deletedByType,
          remainingHasMore: summary.remainingHasMore,
          willContinuePagedPull: !complete,
        })
        syncStore.setRestoreProgress(null)
      } catch (error) {
        syncStore.setRestoreProgress(null)
        logger.warn('cold-start snapshot failed, falling back to paged pull', error)
      }
    }

    // 循环分页拉取，直到所有类型 hasMore 均为 false。
    const MAX_PULL_DURATION_MS = 30_000
    const pullStartedAt = Date.now()
    let pullPages = 0

    let pendingTypes = types
    while (!complete) {
      pullPages += 1
      const result = await syncApi.pull(cursors, pendingTypes)
      if (accountResetInProgress || (userId && (getCurrentSessionSnapshot()?.user?.id !== userId || result.userId !== userId))) throw new Error('Account changed')
      await serializeNotebookWrite(() => batchStatisticsNotifications(() => applyUserPullChanges(result.changed, result.deleted, { id: cursorKey, value: JSON.stringify(result.cursors) })))
      for (const run of result.changed.dailyPracticeRuns ?? []) {
        if (typeof run?.clientRunId === 'string' && run.clientRunId) dailyPracticeRunIds.add(run.clientRunId)
      }

      totalChanged += countChanged(result.changed)
      totalDeleted += countDeleted(result.deleted)

      finalCursors = result.cursors

      // 检查是否所有类型都已拉完
      dailyHistoryComplete ||= !result.hasMore.dailyPracticeRuns
      const anyMore = Object.values(result.hasMore).some(Boolean)
      if (!anyMore) { complete = true; break }

      if (Date.now() - pullStartedAt > MAX_PULL_DURATION_MS) {
        // 已提交的页保留游标，下次从下一页继续
        logger.warn(`pull timeout after ${MAX_PULL_DURATION_MS}ms, will resume on next sync`)
        finalCursors = result.cursors
        break
      }
      cursors = result.cursors
      pendingTypes = [...new Set(Object.entries(result.hasMore).filter(([, more]) => more).map(([type]) => ({
        deletedExpressionItems: 'expressionItems', deletedLearningNotebooks: 'learningNotebooks',
        deletedLearningNotebookItems: 'learningNotebookItems',
      })[type] ?? type))]
    }

    if ((!types || types.includes('dailyPracticeRuns')) && dailyHistoryComplete) {
      const marker = await localDb.get<{ value?: boolean }>('kv', 'sync:user:statistics-complete')
      if (!marker?.value) {
        await localDb.put('kv', { id: 'sync:user:statistics-complete', value: true })
        notifyStatisticsChanged('daily_activity')
      }
    }
    if (finalCursors) {
      await localDb.put('kv', {
        id: cursorKey,
        value: JSON.stringify(finalCursors),
        updatedAt: new Date().toISOString(),
      })
    }

    if (complete && (!types || types.includes('learningNotebookItems'))) {
      await localDb.put('kv', { id: 'sync:user:notebooks-complete', value: true })
      notifyLearningLibraryChanged()
    }
    if (isColdStart || pullPages > 0 || totalChanged > 0 || totalDeleted > 0) {
      logger.info('pull finished', {
        coldStart: isColdStart,
        complete,
        changed: totalChanged,
        deleted: totalDeleted,
        pagedPullPages: pullPages,
        pagedPullMs: pullPages > 0 ? Date.now() - pullStartedAt : 0,
        dailyPracticeRunIds: dailyPracticeRunIds.size,
        scopedTypes: types ?? null,
      })
    }
    return { cursors: finalCursors, changed: totalChanged, deleted: totalDeleted, dailyPracticeRunIds: [...dailyPracticeRunIds], complete }
  },

  async sync(userId?: string | null, options?: {
    quiet?: boolean
    scope?: SyncScope
    retryNow?: boolean
    automatic?: boolean
    /** full = push+pull (default). push = flush only; notebook version conflicts still get a scoped pull+rebase. */
    durability?: 'full' | 'push'
  }): Promise<OfflineSyncResult> {
    userId ??= getCurrentSessionSnapshot()?.user?.id
    if (accountResetInProgress) throw new Error('Account data reset in progress')
    if (typeof navigator !== 'undefined' && !navigator.onLine) return { push: { synced: 0, failed: 0, skipped: 0, remaining: await countActiveOutbox() }, pull: null, refreshedPacks: [], offline: true }
    if (userId && getCurrentSessionSnapshot()?.user?.id !== userId) throw new Error('Account changed')
    const durability = options?.durability ?? 'full'
    // 局部同步：只上传/拉取该范围对应的类型；'all'/不传 = 完整同步。
    const { outboxTypes, pullTypes } = resolveSyncScope(options?.scope)
    // A snapshot can be enqueued while a foreground sync is already pulling.
    // Callers that need a durability barrier (notably sign-out) must therefore
    // start a fresh pass after the in-flight pass completes, rather than merely
    // sharing a promise whose flush phase may already have finished.
    if (activeSyncPromise) {
      if (options?.automatic && (activeSyncScope === 'all' || activeSyncScope === (options.scope ?? 'all'))) return activeSyncPromise
      await activeSyncPromise
      return this.sync(userId, options)
    }
    const automaticKey = `${userId}:${options?.scope ?? 'all'}`
    if (options?.automatic && Date.now() - (lastAutomaticSync.get(automaticKey) ?? 0) < 30_000) {
      return { push: { synced: 0, failed: 0, skipped: 0 }, pull: null, refreshedPacks: [] }
    }
    activeSyncScope = options?.scope ?? 'all'
    if (options?.retryNow) {
      const failed = (await localDb.list<SyncOutboxItem>('outbox')).filter(item => item.status === 'failed' && (!outboxTypes || outboxTypes.has(item.entityType)))
      // 隔离项（永久错误 / 超过重试上限）手动重试时清零计数，重新享有完整的重试额度。
      await localDb.commitLocalWrites(failed.map(item => ({
        table: 'outbox',
        value: { ...item, status: 'pending', nextRetryAt: new Date().toISOString(), ...(isOutboxQuarantined(item) ? { retryCount: 0 } : {}) },
      })))
    }
    const syncStore = useOfflineSyncStore.getState()
    const logId = syncStore.begin(durability === 'push' ? '开始推送同步' : '开始同步')
    const running = (async (): Promise<OfflineSyncResult> => {
      try {
        if (!outboxTypes || outboxTypes.has('learning_activity')) await flushPracticeActivityRecords()
        let push = await this.flush(outboxTypes)
        const conflicted = (await localDb.list<SyncOutboxItem>('outbox')).filter(
          (item) =>
            (item.entityType === 'notebook' || item.entityType === 'notebook_item')
            && (item.status === 'pending' || item.status === 'failed')
            && isNotebookVersionConflict(item.lastError)
            && (!outboxTypes || outboxTypes.has(item.entityType)),
        )

        let pull: {
          cursors: Record<string, string | null>
          changed: number
          deleted: number
          dailyPracticeRunIds: string[]
          complete: boolean
        } | null = null
        let dailyProgressFailed = false

        if (durability === 'push') {
          // Logout / push-only: skip full pull unless notebook version conflicts need a rebase base.
          if (conflicted.length > 0) {
            await rewindNotebookPullCursors(userId)
            const notebookPullTypes = resolveSyncScope('notebook').pullTypes
            pull = await this.pull(userId, notebookPullTypes)
            const rebased = await rebaseConflictedNotebookMutations()
            if (rebased > 0) {
              const retry = await this.flush(outboxTypes)
              push = {
                synced: push.synced + retry.synced,
                failed: retry.failed,
                skipped: push.skipped + retry.skipped,
                remaining: retry.remaining,
                operations: {
                  ...(push.operations ?? {}),
                  ...(retry.operations ?? {}),
                },
              }
            }
          }
        } else {
          if (conflicted.length > 0) await rewindNotebookPullCursors(userId)

          pull = await this.pull(userId, pullTypes)

          // Rebase version conflicts onto the refreshed remote base, then push once more in this pass.
          if (!outboxTypes || outboxTypes.has('notebook') || outboxTypes.has('notebook_item')) {
            const rebased = await rebaseConflictedNotebookMutations()
            if (rebased > 0) {
              const retry = await this.flush(outboxTypes)
              push = {
                synced: push.synced + retry.synced,
                failed: retry.failed,
                skipped: push.skipped + retry.skipped,
                remaining: retry.remaining,
                operations: {
                  ...(push.operations ?? {}),
                  ...(retry.operations ?? {}),
                },
              }
            }
          }

          // 今日任务 item 进度：全量或今日范围同步时全量拉取（不传本地 itemIds 过滤，避免漏拉其他设备新练的题）
          if (!options?.scope || options.scope === 'all' || options.scope === 'today') {
            const ok = await pullRemoteDailyProgress()
            if (!ok) dailyProgressFailed = true
          }
        }

        if (push.remaining > 0 && !options?.quiet && navigator.onLine) {
          toast.error(i18n.t('offlineSync.pendingRemaining', { count: push.remaining }))
        }

        // Content updates use the existing version check and download queue.
        // They must not delay personal-data synchronization.
        const refreshedPacks: string[] = []
        if (durability === 'full' && (!options?.scope || options.scope === 'all')) {
          void import('@/stores/learning.store').then(({ useLearningStore }) => {
            if (!accountResetInProgress && getCurrentSessionSnapshot()?.user?.id === userId) {
              return useLearningStore.getState().checkPackUpdates(true)
            }
          }).catch(error => logger.warn('pack update check failed', error))
        }
        if (durability === 'full') {
          if (pull?.complete) {
            // 今日进度拉取失败时不进入自动同步冷却，但不改 pull.complete，避免触发 1s continuationTimer 无限重试
            if (dailyProgressFailed) lastAutomaticSync.delete(automaticKey)
            else lastAutomaticSync.set(automaticKey, Date.now())
          } else {
            lastAutomaticSync.delete(automaticKey)
            clearTimeout(continuationTimer)
            continuationTimer = setTimeout(() => {
              if (!accountResetInProgress && getCurrentSessionSnapshot()?.user?.id === userId) {
                void this.sync(userId, { quiet: true, scope: options?.scope, automatic: true })
                  .catch(error => logger.warn('sync continuation failed', error))
              }
            }, 1000)
          }
          void refreshLearningBadgeFromTodayRun().catch(() => undefined)
        }
        const failures = await collectOutboxFailures(outboxTypes)
        const quarantinedCount = failures.filter((entry) => entry.quarantined).length
        const pullSummary = pull
          ? { changed: pull.changed, deleted: pull.deleted, complete: pull.complete }
          : null
        const result = { push, pull: pullSummary, refreshedPacks }
        // success：拉取完整（或 push-only 无拉取）且无遗留失败；partial：拉取完整但仍有失败 / 隔离项 / 今日进度拉取失败；
        // failed：拉取没跑完，下次继续。
        const hasLeftovers = push.remaining > 0 || failures.length > 0 || dailyProgressFailed
        const pullIncomplete = Boolean(pull && !pull.complete)
        const status = pullIncomplete ? 'failed' : hasLeftovers ? 'partial' : 'success'
        const pulledCount = pull ? pull.changed + pull.deleted : 0
        const counts = durability === 'push'
          ? `上传 ${push.synced}${pull ? `，冲突拉取 ${pulledCount}` : ''}`
          : `上传 ${push.synced}，拉取 ${pulledCount}，更新学习包 ${refreshedPacks.length}`
        const partialSuffix = dailyProgressFailed ? '，今日练习进度拉取失败' : ''
        const summary = status === 'success'
          ? `同步完成：${counts}`
          : status === 'partial'
            ? `部分完成：${counts}；失败 ${failures.length - quarantinedCount}，已暂停重试 ${quarantinedCount}${partialSuffix}`
            : `同步未完成，下次继续：${counts}`
        const errorMessage = [
          failures.length ? summarizeFailures(failures) : null,
          dailyProgressFailed ? '今日练习进度拉取失败' : null,
        ].filter(Boolean).join('；') || undefined
        useOfflineSyncStore.getState().finish(logId, {
          status,
          summary,
          // 日志会持久化到 localStorage，逐条失败只保留前 50 条，总数单独记录。
          detail: { ...result, failures: failures.slice(0, MAX_LOGGED_FAILURES), failureTotal: failures.length },
          error: errorMessage,
          pulledDailyPracticeRunIds: pull?.dailyPracticeRunIds,
        })
        return result
      } catch (error) {
        useOfflineSyncStore.getState().finish(logId, {
          status: 'failed',
          summary: '同步失败',
          error,
        })
        throw error
      }
    })()
    activeSyncPromise = running
    try {
      return await running
    } finally {
      if (activeSyncPromise === running) activeSyncPromise = null
    }
  },

  async flush(outboxTypes?: ReadonlySet<SyncEntityType>): Promise<{ synced: number; failed: number; skipped: number; remaining: number; operations: Record<string, number> }> {
    let synced = 0
    let failed = 0
    let skipped = 0
    // 「待同步」不含隔离项：隔离项等用户手动重试，不应让每一轮同步都显示为未完成。
    const countRemaining = () => countActiveOutbox(outboxTypes)

    let items = await syncOutbox.listPending(outboxTypes)
    if (outboxTypes) items = items.filter((item) => outboxTypes.has(item.entityType))
    const operations = items.reduce<Record<string, number>>((acc, item) => {
      const key = `${item.entityType}:${item.operation}`
      acc[key] = (acc[key] ?? 0) + 1
      return acc
    }, {})
    if (items.length === 0) {
      // 清理历史上残留的 synced 记录
      await syncOutbox.cleanup()
      return { synced, failed, skipped, remaining: await countRemaining(), operations }
    }

    // 预取 expression 全量列表，供 replayItem 中 delete 操作复用（避免逐条 list()）
    let exprCtx: { items: any[] } | undefined
    try {
      if (!items.some(item => ['word_entry', 'chunk_entry', 'pattern_entry'].includes(item.entityType))) throw new Error('No expression operations')
      const raw = await expressionApi.list()
      exprCtx = { items: Array.isArray(raw) ? raw : (raw as any)?.items ?? [] }
    } catch { /* 预取失败不影响同步，回退到逐条查询 */ }

    // 分离可批量推送的类型和需要单独处理的复杂类型。
    // practice_session / practice_turn 需要按创建顺序 replay，才能把 local_session 映射到远端 session。
    // notebook / notebook_item 走专用批量路径（predecessor + remoteId remap）。
    const bulkEntityTypes = new Set([
      'my_unit',
      'word_entry',
      'chunk_entry',
      'pattern_entry',
      'check_in',
      'novel_progress',
      'learning_activity',
    ])
    const notebookEntityTypes = new Set(['notebook', 'notebook_item'])
    const bulkItems = items.filter((item) => bulkEntityTypes.has(item.entityType))

    const applyBulkSideEffects = async (item: SyncOutboxItem, result: { remoteItem?: any }) => {
      if (result.remoteItem && ['word_entry', 'chunk_entry', 'pattern_entry'].includes(item.entityType)) {
        await cacheExpressionItem(exprCtx, result.remoteItem)
      }
      if (item.entityType === 'check_in' && result.remoteItem) {
        const payload = item.payload as CheckInPayload
        await checkInRepository.acknowledge(payload, result.remoteItem)
        if (getCurrentSessionSnapshot()?.user?.id === payload.ownerId && useUserStore.getState().currentUserId === payload.ownerId) {
          useUserStore.getState().setPointsBalance(result.remoteItem.points)
        }
      }
    }

    // 批量推送（每批最多 100 条，防止单次请求体过大）
    const BATCH_SIZE = 100
    for (let offset = 0; offset < bulkItems.length; offset += BATCH_SIZE) {
      const batch = bulkItems.slice(offset, offset + BATCH_SIZE)
      try {
        const { results } = await syncApi.push(
          batch.map((item) => ({
            entityType: item.entityType,
            entityId: item.entityId,
            operation: item.operation,
            payload: item.payload,
            clientMutationId: item.clientMutationId,
          })),
        )

        for (let i = 0; i < batch.length; i++) {
          const result = results[i]
          if (result?.status === 'synced') {
            await applyBulkSideEffects(batch[i], result)
            if (await syncOutbox.markSynced(batch[i].id, batch[i])) synced += 1
          } else if (result?.status === 'skipped') {
            if (await syncOutbox.markSynced(batch[i].id, batch[i])) skipped += 1
          } else if (isPermanentSyncError(result?.error)) {
            await syncOutbox.markDiscarded(batch[i].id)
            skipped += 1
          } else {
            await syncOutbox.markFailed(batch[i].id, result?.error, batch[i])
            failed += 1
          }
        }
      } catch {
        // 批量失败，回退到逐条 replay
        for (const item of batch) {
          try {
            const handled = await replayItem(item, exprCtx)
            if (handled) {
              if (await syncOutbox.markSynced(item.id, item)) synced += 1
            } else {
              await syncOutbox.markFailed(item.id, new Error('同步依赖尚未准备好'), item)
              failed += 1
            }
          } catch (error) {
            if (item.entityType !== 'notebook' && item.entityType !== 'notebook_item' && item.entityType !== 'user_recording' && isPermanentSyncError(error)) {
              await syncOutbox.markDiscarded(item.id)
              if (item.entityType === 'practice_session') {
                await discardSessionDependents(item.entityId)
              }
              skipped += 1
            } else {
              await syncOutbox.markFailed(item.id, error, item)
              failed += 1
            }
          }
        }
      }
    }

    // 学习库：依赖安全切片后一次（或按 100 条分批）push
    {
      let notebookPending = (await syncOutbox.listPending(outboxTypes))
        .filter((item) => notebookEntityTypes.has(item.entityType))
      if (outboxTypes) notebookPending = notebookPending.filter((item) => outboxTypes.has(item.entityType))

      while (notebookPending.length > 0) {
        const { batch, prepared } = await selectNotebookPushBatch(notebookPending, BATCH_SIZE)
        if (batch.length === 0) break
        try {
          const { results } = await syncApi.push(prepared)
          const acks: Array<{ item: SyncOutboxItem; result: import('./sync-api').PushResult }> = []
          let stopChain = false
          for (let i = 0; i < batch.length; i++) {
            const result = results[i]
            if (stopChain) break
            if (result?.status === 'synced') {
              acks.push({ item: batch[i], result })
            } else if (result?.status === 'skipped') {
              if (await syncOutbox.markSynced(batch[i].id, batch[i])) skipped += 1
            } else if (isPermanentSyncError(result?.error)) {
              await syncOutbox.markDiscarded(batch[i].id)
              skipped += 1
              stopChain = true
            } else {
              await syncOutbox.markFailed(batch[i].id, result?.error, batch[i])
              failed += 1
              stopChain = true
            }
          }
          if (acks.length > 0) {
            await ackNotebookPushResults(acks)
            for (const { item } of acks) {
              if (await syncOutbox.markSynced(item.id, item)) synced += 1
            }
          }
        } catch {
          for (const item of batch) {
            try {
              await replayNotebookMutation(item)
              if (await syncOutbox.markSynced(item.id, item)) synced += 1
            } catch (error) {
              await syncOutbox.markFailed(item.id, error, item)
              failed += 1
            }
          }
        }

        notebookPending = (await syncOutbox.listPending(outboxTypes))
          .filter((item) => notebookEntityTypes.has(item.entityType))
        if (outboxTypes) notebookPending = notebookPending.filter((item) => outboxTypes.has(item.entityType))
        // Avoid infinite loop when remaining rows cannot enter a batch (blocked deps).
        if (batch.length > 0) {
          const remainingIds = new Set(notebookPending.map((item) => item.id))
          if (batch.every((item) => remainingIds.has(item.id))) break
        }
      }
    }

    // 录音预上传（zip 分块）放在批量类型与学习库之后：录音再慢或再失败，也不会拖住其他数据。
    // 仍排在顺序回放之前，这样 daily_practice / practice_turn 等回放时直接复用已上传的远端引用。
    // 带时间预算，超时的部分留给下一轮；退避期 / 已隔离的录音在内部被跳过。
    const needsRecordingUpload = !outboxTypes || [...outboxTypes].some((type) =>
      type === 'user_recording' || type === 'daily_practice' || type === 'practice_turn' || type === 'topic_submission')
    if (needsRecordingUpload) {
      try {
        const zipUpload = await uploadPendingRecordingsZip({ budgetMs: RECORDING_PREUPLOAD_BUDGET_MS })
        if (zipUpload.synced > 0) synced += zipUpload.synced
      } catch (error) {
        logger.warn('recording zip pre-upload failed; falling back to per-file upload', error)
      }
    }

    // 逐条处理需要顺序 replay 的类型。
    let madeProgress = true
    let replayPasses = 0
    while (madeProgress && replayPasses++ < 2) {
      madeProgress = false
      const pending = (await syncOutbox.listPending(outboxTypes)).sort((a, b) => Number(b.entityType === 'notebook') - Number(a.entityType === 'notebook') || Number(b.entityType === 'check_in') - Number(a.entityType === 'check_in') || (a.entityType === 'check_in' && b.entityType === 'check_in' ? a.entityId.localeCompare(b.entityId) : a.createdAt.localeCompare(b.createdAt)))

      for (const item of pending) {
        if (bulkEntityTypes.has(item.entityType) || notebookEntityTypes.has(item.entityType)) {
          continue // 已批量处理，跳过
        }
        try {
          const handled = await replayItem(item, exprCtx)
          if (!handled) {
            await syncOutbox.markFailed(item.id, new Error('同步依赖尚未准备好'), item)
            failed += 1
            continue
          }
          const acknowledged = await syncOutbox.markSynced(item.id, item)
          if (acknowledged) {
            synced += 1
            madeProgress = true
          } else if (await syncOutbox.hasNewerRevision(item.id, item)) {
            // A write occurred while this request was in flight. Replay that
            // newer immutable revision in this same flush, once.
            madeProgress = true
          }
          // Acknowledgement storage failed without a newer revision. Do not
          // spin on the same successful request; leave it pending for the
          // next scheduled/manual sync.
        } catch (error) {
          if (item.entityType !== 'notebook' && item.entityType !== 'notebook_item' && item.entityType !== 'user_recording' && isPermanentSyncError(error)) {
            await syncOutbox.markDiscarded(item.id)
            if (item.entityType === 'practice_session') {
              await discardSessionDependents(item.entityId)
            }
            skipped += 1
            madeProgress = true
          } else {
            await syncOutbox.markFailed(item.id, error, item)
            if (item.entityType === 'script_practice_record') {
              emitPracticeSyncFailed({ clientMutationId: item.entityId, error: errorMessage(error) })
            }
            failed += 1
          }
        }
      }
    }

    // 清理 outbox 中已同步的旧记录
    await syncOutbox.cleanup()

    return { synced, failed, skipped, remaining: await countRemaining(), operations }
  },
}
