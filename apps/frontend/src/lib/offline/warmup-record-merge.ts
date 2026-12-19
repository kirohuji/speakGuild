import type { WarmupRecordEntry } from '@/stores/warmup-session.store'

function isDraft(item?: WarmupRecordEntry | null) {
  return item?.draft === true
}

function draftProgress(item: WarmupRecordEntry) {
  return Object.keys(item.levelAudios ?? {}).length + Object.keys(item.levelScores ?? {}).length
}

/** Completed answers always beat drafts; newer practiceCount beats older retries. */
export function pickWarmupRecordItem(previous: WarmupRecordEntry | undefined, incoming: WarmupRecordEntry): WarmupRecordEntry {
  if (!previous) return incoming
  const previousDraft = isDraft(previous)
  const incomingDraft = isDraft(incoming)
  if (previousDraft && !incomingDraft) return incoming
  if (!previousDraft && incomingDraft) return previous
  if (previousDraft && incomingDraft) {
    return draftProgress(incoming) >= draftProgress(previous) ? incoming : previous
  }
  const previousCount = previous.practiceCount ?? 0
  const incomingCount = incoming.practiceCount ?? 0
  if (incomingCount !== previousCount) return incomingCount > previousCount ? incoming : previous
  return incoming
}

export function mergeWarmupRecordItems(
  existing: WarmupRecordEntry[] = [],
  incoming: WarmupRecordEntry[] = [],
): WarmupRecordEntry[] {
  const byStep = new Map<string, WarmupRecordEntry>()
  for (const item of existing) {
    if (item?.stepId) byStep.set(item.stepId, item)
  }
  for (const item of incoming) {
    if (!item?.stepId) continue
    byStep.set(item.stepId, pickWarmupRecordItem(byStep.get(item.stepId), item))
  }
  const incomingIds = new Set(incoming.map((item) => item.stepId).filter(Boolean))
  const mergedIncoming = incoming
    .filter((item) => item?.stepId)
    .map((item) => byStep.get(item.stepId) ?? item)
  const leftovers = existing
    .filter((item) => item?.stepId && !incomingIds.has(item.stepId))
    .map((item) => byStep.get(item.stepId) ?? item)
  return [...mergedIncoming, ...leftovers]
}
