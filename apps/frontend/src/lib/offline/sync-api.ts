import instance from '@/lib/request'
import { getBearerToken } from '@/features/auth/client'

const SYNC_BASE = '/sync'

export interface PushResult {
  clientMutationId?: string
  status: 'synced' | 'failed' | 'skipped'
  error?: string
  remoteId?: string
  remoteItem?: any
}

export interface PullResult {
  userId: string
  cursors: Record<string, string | null>
  hasMore: Record<string, boolean>
  changed: {
    expressions?: any[]
    expressionItems: any[]
    sceneProgresses: any[]
    chunkProgresses: any[]
    topicSessions?: any[]
    practiceSessions: any[]
    practiceTurns: any[]
    practiceWarmupRecords: any[]
    dailyPracticeRuns: any[]
    learningNotebooks: any[]
    learningNotebookItems: any[]
  }
  deleted: {
    expressionItems: string[]
    sceneProgresses: string[]
    chunkProgresses: string[]
    /** Legacy string ids or { id, version, updatedAt, deletedAt }. */
    learningNotebooks: Array<string | { id: string; version?: number; updatedAt?: string; deletedAt?: string }>
    learningNotebookItems: Array<string | { id: string; version?: number; updatedAt?: string; deletedAt?: string }>
  }
}

export interface ContentManifest {
  version: number
  generatedAt: string
  changed: {
    dictionaries: { id: string; updatedAt: string }[]
    vocabularies: { id: string; updatedAt: string }[]
    chunks: { id: string; updatedAt: string }[]
    sentencePatterns: { id: string; updatedAt: string }[]
    scenes: { id: string; updatedAt: string }[]
    topics: { id: string; updatedAt: string }[]
    storyEpisodes: { id: string; updatedAt: string }[]
  }
  deleted: Record<string, string[]>
}

export const syncApi = {
  /** 批量推送离线变更 */
  async push(items: { entityType: string; entityId: string; operation: string; payload: any; clientMutationId?: string }[]): Promise<{ results: PushResult[] }> {
    return instance.post(`${SYNC_BASE}/push`, { items }) as any
  },

  /** 增量拉取用户数据（按类型独立 cursor；types 可选，限制只拉指定类型） */
  async pull(cursors?: Record<string, string> | null, types?: string[] | null): Promise<PullResult> {
    const params: Record<string, string> = { compact: 'true' }
    if (cursors && Object.keys(cursors).length > 0) params.cursors = JSON.stringify(cursors)
    if (types && types.length > 0) params.types = JSON.stringify(types)
    return instance.get(`${SYNC_BASE}/pull`, { params }) as any
  },

  /** 公共内容增量 manifest */
  async contentManifest(since?: string | null): Promise<ContentManifest> {
    const params = since ? { since } : {}
    return instance.get(`${SYNC_BASE}/content/manifest`, { params }) as any
  },

  /** Cold-start zip snapshot (bypasses JSON interceptor via fetch). */
  async pullSnapshot(): Promise<{ buffer: ArrayBuffer; complete: boolean }> {
    const base = (import.meta.env.VITE_API_BASE_URL || '/api/v1/manyu').replace(/\/$/, '')
    const token = getBearerToken()
    const response = await fetch(`${base}${SYNC_BASE}/pull/snapshot`, {
      method: 'GET',
      headers: {
        Accept: 'application/zip',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
    })
    if (!response.ok) {
      throw new Error(`sync snapshot failed: ${response.status}`)
    }
    const complete = response.headers.get('X-Sync-Snapshot-Complete') === '1'
    const buffer = await response.arrayBuffer()
    return { buffer, complete }
  },
}
