export interface PracticeRunForPlanning {
  id: string
  date: string
  mode: 'practice' | 'review'
  scope: 'single' | 'mixed'
  packIdsKey: string
  scheduledItemIds: string[]
  attemptedItemIds?: string[]
  unresolvedItemIds?: string[]
  submissionStatus?: string
  updatedAt?: string
  createdAt?: string
  stats?: Record<string, unknown>
}

interface SummarizedRun<T extends PracticeRunForPlanning> {
  run: T
  scheduledSet: Set<string>
  attemptedCount: number
  unresolvedCount: number
  completed: boolean
  tier: 1 | 2 | 3
  timestamp: string
}

/** Exclude non-Today-task rows sharing the daily_practice_runs store. */
export function isTodayTaskRunId(id?: string | null): boolean {
  return typeof id === 'string'
    && id.length > 0
    && id !== 'daily:active-pack'
    && !id.startsWith('activity:')
    && !id.startsWith('guided:')
    && !id.startsWith('daily-active:')
}

function summarizeRun<T extends PracticeRunForPlanning>(run: T): SummarizedRun<T> {
  const scheduledSet = new Set(run.scheduledItemIds ?? [])
  const attemptedSet = new Set((run.attemptedItemIds ?? []).filter((id) => scheduledSet.has(id)))
  const unresolvedSet = new Set((run.unresolvedItemIds ?? []).filter((id) => attemptedSet.has(id)))
  const attemptedCount = attemptedSet.size
  const unresolvedCount = unresolvedSet.size
  const completed = scheduledSet.size > 0 && attemptedCount >= scheduledSet.size && unresolvedCount === 0
  const startedManually = run.stats?.startedManually === true
  const tier: 1 | 2 | 3 = completed ? 2 : (attemptedCount > 0 || startedManually ? 3 : 1)
  return {
    run,
    scheduledSet,
    attemptedCount,
    unresolvedCount,
    completed,
    tier,
    timestamp: String(run.updatedAt ?? run.createdAt ?? run.date),
  }
}

export function isDailyPracticeRunCompleted(run: PracticeRunForPlanning): boolean {
  return summarizeRun(run).completed
}

function compareWithinCluster<T extends PracticeRunForPlanning>(left: SummarizedRun<T>, right: SummarizedRun<T>): number {
  if (left.attemptedCount !== right.attemptedCount) return right.attemptedCount - left.attemptedCount
  if (left.completed !== right.completed) return Number(right.completed) - Number(left.completed)
  if (left.unresolvedCount !== right.unresolvedCount) return left.unresolvedCount - right.unresolvedCount
  return right.timestamp.localeCompare(left.timestamp) || right.run.id.localeCompare(left.run.id)
}

function compareAcrossClusters<T extends PracticeRunForPlanning>(left: SummarizedRun<T>, right: SummarizedRun<T>): number {
  if (left.tier !== right.tier) return right.tier - left.tier
  const byTime = right.timestamp.localeCompare(left.timestamp)
  if (byTime !== 0) return byTime
  if (left.attemptedCount !== right.attemptedCount) return right.attemptedCount - left.attemptedCount
  return right.run.id.localeCompare(left.run.id)
}

/**
 * Pick the active daily-practice run for one (date, mode, scope, packIds) context.
 *
 * - Overlapping runs are cross-device forks of the same batch; pick the fork
 *   with the most progress so an empty desktop fork never hides phone work.
 * - Disjoint runs are separate same-day sets (e.g. clicking "next set"); prefer
 *   an active/manually-started incomplete set (tier 3) over a completed set
 *   (tier 2), and both over an empty auto-created fork (tier 1).
 * - Order-independent and deterministic via union-find clustering and id tie-breaks.
 */
export function selectBestDailyPracticeRun<T extends PracticeRunForPlanning>(runs: T[]): T | null {
  const summaries = runs
    .filter((run) => isTodayTaskRunId(run.id) && Array.isArray(run.scheduledItemIds) && run.scheduledItemIds.length > 0)
    .map(summarizeRun)
  if (summaries.length === 0) return null

  const higherTierItems = new Set<string>()
  for (const summary of summaries) {
    if (summary.tier > 1) {
      for (const itemId of summary.scheduledSet) higherTierItems.add(itemId)
    }
  }
  // Drop empty auto-created forks that overlap a higher-tier run so they cannot
  // bridge two disjoint same-day sets into a single cluster.
  const candidates = summaries.filter((summary) =>
    summary.tier > 1 || ![...summary.scheduledSet].some((itemId) => higherTierItems.has(itemId)),
  )

  const parent = candidates.map((_, index) => index)
  const find = (index: number): number => {
    let root = index
    while (parent[root] !== root) root = parent[root]
    let current = index
    while (parent[current] !== root) {
      const next = parent[current]
      parent[current] = root
      current = next
    }
    return root
  }
  const union = (left: number, right: number) => {
    const leftRoot = find(left)
    const rightRoot = find(right)
    if (leftRoot !== rightRoot) parent[rightRoot] = leftRoot
  }

  const ownerByItem = new Map<string, number>()
  candidates.forEach((candidate, index) => {
    for (const itemId of candidate.scheduledSet) {
      const owner = ownerByItem.get(itemId)
      if (owner === undefined) ownerByItem.set(itemId, index)
      else union(owner, index)
    }
  })

  const clusters = new Map<number, SummarizedRun<T>[]>()
  candidates.forEach((candidate, index) => {
    const root = find(index)
    const group = clusters.get(root)
    if (group) group.push(candidate)
    else clusters.set(root, [candidate])
  })

  const representatives = [...clusters.values()].map((group) => [...group].sort(compareWithinCluster)[0])
  representatives.sort(compareAcrossClusters)
  return representatives[0]?.run ?? null
}

function normalizedPackKey(packIds: string[]) {
  return [...packIds].sort().join(',') || 'none'
}

export function deriveTodayScheduledPracticeIds(
  runs: PracticeRunForPlanning[],
  date: string,
  scope: 'single' | 'mixed',
  packIds: string[],
) {
  const requestedPackKey = normalizedPackKey(packIds)
  return new Set(runs
    .filter((run) => isTodayTaskRunId(run.id) && run.mode === 'practice' && run.date === date && run.scope === scope && run.packIdsKey === requestedPackKey)
    .flatMap((run) => run.scheduledItemIds ?? []))
}

export function deriveTodayAttemptedPracticeIds(
  runs: Array<PracticeRunForPlanning & { srsAppliedItemIds?: string[] }>,
  date: string,
  scope: 'single' | 'mixed',
  packIds: string[],
) {
  const requestedPackKey = normalizedPackKey(packIds)
  return new Set(runs
    .filter((run) => isTodayTaskRunId(run.id) && run.mode === 'practice' && run.date === date && run.scope === scope && run.packIdsKey === requestedPackKey)
    .flatMap((run) => [...(run.attemptedItemIds ?? []), ...(run.srsAppliedItemIds ?? [])]))
}

export function pickPracticeBatchForContext<T>(params: {
  carryoverUnresolved: T[]
  carryoverUnattempted: T[]
  practicePool: T[]
  todayScheduledIds: Set<string>
  todayAttemptedIds: Set<string>
  goal: number
  getId: (item: T) => string
  getTopicId: (item: T) => string | undefined | null
  orderTopicPool?: (items: T[]) => T[]
}): T[] {
  const order = params.orderTopicPool ?? ((items: T[]) => items)
  const pickWithExclusions = (excludedIds: Set<string>) => {
    const availableFresh = params.practicePool.filter((item) => !excludedIds.has(params.getId(item)))
    const currentTopicId = availableFresh.map(params.getTopicId).find((topicId): topicId is string => Boolean(topicId))
    const topicPool = currentTopicId
      ? order(availableFresh.filter((item) => params.getTopicId(item) === currentTopicId))
      : order(availableFresh)
    return selectPracticeBatch({
      carryoverUnresolved: params.carryoverUnresolved,
      carryoverUnattempted: params.carryoverUnattempted,
      fresh: topicPool,
      todayScheduledIds: excludedIds,
      goal: params.goal,
      getId: params.getId,
    })
  }

  // First prefer items not scheduled in any same-day run, advancing past topics
  // whose remaining new items are already scheduled today.
  const strict = pickWithExclusions(params.todayScheduledIds)
  if (strict.length > 0) return strict

  // Fallback: if unattempted cross-device empty forks consumed all remaining
  // items, release them and exclude only items actually attempted today.
  return pickWithExclusions(params.todayAttemptedIds)
}

export function compareReviewDebt<
  T extends { candidate: { itemId: string }; progress: { dueDate: string; lapseCount: number } },
>(left: T, right: T) {
  return left.progress.dueDate.localeCompare(right.progress.dueDate)
    || right.progress.lapseCount - left.progress.lapseCount
    || left.candidate.itemId.localeCompare(right.candidate.itemId)
}

export function selectPracticeBatch<T>(params: {
  carryoverUnresolved: T[]
  carryoverUnattempted: T[]
  fresh: T[]
  todayScheduledIds: Set<string>
  goal: number
  getId: (item: T) => string
}) {
  const seen = new Set<string>()
  return [...params.carryoverUnresolved, ...params.carryoverUnattempted, ...params.fresh]
    .filter((item) => {
      const id = params.getId(item)
      if (seen.has(id) || params.todayScheduledIds.has(id)) return false
      seen.add(id)
      return true
    })
    .slice(0, params.goal)
}

export function selectReviewBatch<T>(sortedDebt: T[], reviewBatchSize: number) {
  return sortedDebt.slice(0, Math.max(0, reviewBatchSize))
}
