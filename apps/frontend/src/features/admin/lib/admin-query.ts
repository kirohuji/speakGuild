import { useCallback } from 'react'
import { useSearchParams } from 'react-router-dom'

export function readQueryInt(value: string | null, fallback: number) {
  const parsed = Number(value)
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback
}

export function readQueryText(value: string | null, fallback = '') {
  return value?.trim() || fallback
}

export const USER_INSPECT_QUERY_KEYS = [
  'userId', 'userTab',
  'loginPage', 'loginPageSize',
  'syncPage', 'syncPageSize', 'syncDir',
  'pq', 'psource', 'ppack', 'ptopic', 'ppage', 'ppageSize',
  'nq', 'ndeleted', 'npage', 'npageSize', 'notebook',
  'iq', 'itype', 'ipage', 'ipageSize',
] as const

export const TOPIC_EDITOR_QUERY_KEYS = [
  'topicId', 'dialog', 'tab',
  'warmupType', 'warmupView', 'warmupUnlinked', 'warmupIssue', 'warmupScope', 'warmupKind', 'warmupMaterial',
  'teachQ',
  'storyQ', 'storyType', 'storyPage', 'storyPageSize',
] as const

export function emptyQueryPatch(keys: readonly string[]) {
  return Object.fromEntries(keys.map((key) => [key, null])) as Record<string, null>
}

/** 后台列表筛选写入路由，默认值不占查询串，方便复制链接和回退。 */
export function useAdminQueryPatch() {
  const [searchParams, setSearchParams] = useSearchParams()

  const updateQuery = useCallback((
    patch: Record<string, string | number | null | undefined>,
    omit: Record<string, string> = {},
  ) => {
    setSearchParams((current) => {
      const next = new URLSearchParams(current)
      for (const [key, raw] of Object.entries(patch)) {
        if (raw === undefined) continue
        const value = raw == null ? '' : String(raw).trim()
        const fallback = omit[key] ?? (key === 'page' || /Page$/.test(key) ? '1' : '')
        if (!value || value === fallback) next.delete(key)
        else next.set(key, value)
      }
      return next
    }, { replace: true })
  }, [setSearchParams])

  return { searchParams, setSearchParams, updateQuery }
}
