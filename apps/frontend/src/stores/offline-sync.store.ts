import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { createId, errorMessage } from '@/lib/offline/utils'

/**
 * partial：拉取已完整完成，但推送侧仍有失败 / 隔离的条目。
 * 数据已经从服务端拿下来了，所以对页面而言算「已同步」，只是日志里要提示还有失败项。
 */
export type OfflineSyncLogStatus = 'success' | 'partial' | 'failed' | 'running'

/** 同步日志里的单条失败：哪类数据、哪一条、卡在哪个阶段、重试了几次、下次何时重试。 */
export interface OfflineSyncFailure {
  entityType: string
  entityId: string
  operation: string
  /** 录音上传的阶段：读取本地录音 / 上传到云存储 / 绑定文件引用 */
  stage?: string
  retryCount: number
  /** 已隔离的项没有下次重试时间 */
  nextRetryAt?: string
  quarantined: boolean
  error: string
}

export interface OfflineSyncLogEntry {
  id: string
  startedAt: string
  finishedAt?: string
  status: OfflineSyncLogStatus
  summary: string
  detail?: unknown
  error?: string | null
}

export type OfflineRestoreProgress = {
  phase: 'push' | 'snapshot' | 'pull' | 'done'
  pages: number
  message: string
}

interface OfflineSyncState {
  isSyncing: boolean
  /**
   * Login/session restore is flushing outbox + pulling remote progress in the
   * background. Today-task must not create a new local run until this clears.
   * Memory-only; not persisted.
   */
  loginRestorePending: boolean
  /**
   * Pack install is restoring that pack's Today progress. Today-task must not
   * create a new local run until this clears. Memory-only; not persisted.
   */
  packProgressRestorePending: boolean
  /** Memory-only: cold-start zip snapshot UI (large first pull only). */
  restoreProgress: OfflineRestoreProgress | null
  currentLogId: string | null
  lastSyncedAt: string | null
  /** 当前这次成功 pull 实际包含的今日任务 run；仅内存态，用于避免把无关同步当成任务更新。 */
  lastPulledDailyPracticeRunIds: string[]
  lastError: string | null
  logs: OfflineSyncLogEntry[]
  begin: (summary: string) => string
  finish: (id: string, input: {
    status: 'success' | 'partial' | 'failed'
    summary: string
    detail?: unknown
    error?: unknown
    pulledDailyPracticeRunIds?: string[]
  }) => void
  setLoginRestorePending: (pending: boolean) => void
  setPackProgressRestorePending: (pending: boolean) => void
  setRestoreProgress: (progress: OfflineRestoreProgress | null) => void
  clearLogs: () => void
  reset: () => void
}

const MAX_LOG_COUNT = 50

/** 自动清理：保留最近 50 条 + 全部错误日志，其余定期删除 */
function autoCleanLogs(logs: OfflineSyncLogEntry[]): OfflineSyncLogEntry[] {
  const maxKeep = 50
  if (logs.length <= maxKeep) return logs
  const errors = logs.filter((l) => l.status === 'failed' || l.error)
  const nonErrors = logs.filter((l) => l.status !== 'failed' && !l.error)
  const keptNonErrors = nonErrors.slice(0, maxKeep - errors.length)
  return [...errors, ...keptNonErrors].sort(
    (a, b) => new Date(b.startedAt).getTime() - new Date(a.startedAt).getTime(),
  )
}

export const useOfflineSyncStore = create<OfflineSyncState>()(
  persist(
    (set) => ({
      isSyncing: false,
      loginRestorePending: false,
      packProgressRestorePending: false,
      restoreProgress: null,
      currentLogId: null,
      lastSyncedAt: null,
      lastPulledDailyPracticeRunIds: [],
      lastError: null,
      logs: [],

      begin(summary) {
        const id = createId()
        const startedAt = new Date().toISOString()
        set((state) => ({
          isSyncing: true,
          currentLogId: id,
          lastError: null,
          logs: autoCleanLogs([
            { id, startedAt, status: 'running' as const, summary },
            ...state.logs.filter((item) => item.status !== 'running'),
          ]),
        }))
        return id
      },

      finish(id, input) {
        const finishedAt = new Date().toISOString()
        const lastError = input.status === 'failed' ? errorMessage(input.error) : null
        // partial 也要更新：拉取已完整成功，页面依赖这两个信号刷新；
        // 否则一条永远失败的录音会让其他设备的更新永远到不了页面。
        const pullLanded = input.status === 'success' || input.status === 'partial'
        const entryError = input.status === 'failed' || input.status === 'partial' ? errorMessage(input.error) : null
        set((state) => ({
          isSyncing: state.currentLogId === id ? false : state.isSyncing,
          currentLogId: state.currentLogId === id ? null : state.currentLogId,
          lastSyncedAt: pullLanded ? finishedAt : state.lastSyncedAt,
          lastPulledDailyPracticeRunIds: pullLanded
            ? [...new Set(input.pulledDailyPracticeRunIds ?? [])]
            : state.lastPulledDailyPracticeRunIds,
          lastError,
          logs: autoCleanLogs(state.logs.map((item) =>
            item.id === id
              ? {
                  ...item,
                  finishedAt,
                  status: input.status,
                  summary: input.summary,
                  detail: input.detail,
                  error: entryError,
                }
              : item,
          )),
        }))
      },

      setLoginRestorePending(pending) {
        set(pending
          ? { loginRestorePending: true }
          : { loginRestorePending: false, restoreProgress: null })
      },

      setPackProgressRestorePending(pending) {
        set({ packProgressRestorePending: pending })
      },

      setRestoreProgress(progress) {
        set({ restoreProgress: progress })
      },

      clearLogs() {
        set({ logs: [], lastError: null })
      },

      reset() {
        set({
          isSyncing: false,
          loginRestorePending: false,
          packProgressRestorePending: false,
          restoreProgress: null,
          currentLogId: null,
          lastSyncedAt: null,
          lastPulledDailyPracticeRunIds: [],
          lastError: null,
          logs: [],
        })
      },
    }),
    {
      name: 'manyu-offline-sync',
      partialize: (state) => ({
        lastSyncedAt: state.lastSyncedAt,
        lastError: state.lastError,
        logs: state.logs,
      }),
    },
  ),
)
