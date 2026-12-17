import type { ContentIssueSurface, SubmitContentIssuePayload } from '@/features/feedback/api-content-issues'

export function buildContentIssueReportKey(input: {
  surface: ContentIssueSurface
  topicId?: string | null
  contentId?: string | null
  contentKind?: string | null
  promptIndex?: number | null
}): string {
  const contentId = (input.contentId || '').trim() || 'unknown'
  if (input.surface === 'insight') {
    return `insight:${input.contentKind || 'content'}:${contentId}`
  }
  const topicId = (input.topicId || '').trim() || 'unknown'
  const idx = input.promptIndex == null ? 'step' : String(input.promptIndex)
  return `practice:${topicId}:${contentId}:${idx}`
}

export function reportKeyFromPayload(payload: SubmitContentIssuePayload): string {
  const promptIndex = typeof payload.context?.promptIndex === 'number'
    ? payload.context.promptIndex
    : typeof payload.context?.promptIndex === 'string' && /^\d+$/.test(payload.context.promptIndex)
      ? Number(payload.context.promptIndex)
      : null
  return buildContentIssueReportKey({
    surface: payload.surface,
    topicId: payload.topicId,
    contentId: payload.contentId,
    contentKind: payload.contentKind,
    promptIndex,
  })
}

const storagePrefix = 'manyu:content-issue-reported:'

export function loadReportedContentIssueKeys(userId: string): Set<string> {
  try {
    const raw = localStorage.getItem(`${storagePrefix}${userId}`)
    if (!raw) return new Set()
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return new Set()
    return new Set(parsed.map(String).filter(Boolean))
  } catch {
    return new Set()
  }
}

export function saveReportedContentIssueKeys(userId: string, keys: Set<string>) {
  try {
    localStorage.setItem(`${storagePrefix}${userId}`, JSON.stringify([...keys]))
  } catch {
    // ignore quota / private mode
  }
}

export function markContentIssueReported(userId: string, reportKey: string) {
  if (!userId || !reportKey) return
  const next = loadReportedContentIssueKeys(userId)
  next.add(reportKey)
  saveReportedContentIssueKeys(userId, next)
}

export function mergeReportedContentIssueKeys(userId: string, keys: string[]) {
  if (!userId) return loadReportedContentIssueKeys(userId)
  const next = loadReportedContentIssueKeys(userId)
  for (const key of keys) {
    if (key) next.add(key)
  }
  saveReportedContentIssueKeys(userId, next)
  return next
}
