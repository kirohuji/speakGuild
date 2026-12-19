import { upsertWarmupRecordEntries } from './warmup-record-index'
import { dailyPracticeApi } from '@/features/practice/api/english-practice-api'
import type { WarmupRecordEntry, WarmupScore } from '@/stores/warmup-session.store'
import { usePreferencesStore } from '@/stores/preferences.store'
import { refreshLearningBadgeFromTodayRun } from '@/lib/native/learning-reminder'
import { invalidatePracticeIndex } from './daily-practice/practice-index'
import { loadPracticeContext, resolvePracticeContext, type PracticeContext } from './daily-practice/schedule'
import { getPracticeIndex } from './daily-practice/practice-index'
import { loadPracticePackSummary, type PracticePackSummary } from './daily-practice/scope'
import { materializeSteps, type ScheduledRef } from './daily-practice/materialize'
import { applyProgressToPlan, buildTopicStats } from './daily-practice/stats'
import { practiceRepository } from './practice.repository'
import { localDb } from './unified-storage'
import { syncOutbox } from './sync-outbox'
import { createLogger } from './logger'
import { createId, toIsoString } from './utils'
import { localDateKey, normalizeCalendarDate, utcDateKey } from '@/lib/date/calendar-date'
import { scheduleReview, warmupScoreToReviewRating } from '@/lib/spaced-repetition'
import type {
  AttemptHistoryEntry,
  ContinuationResult,
  InitialRecallResult,
  RemediationResult,
  SrsRating,
  StoredTodayRunFacts,
  SubmissionStatus,
} from '@/stores/today-practice.store'
import { learningPackService } from './learning-pack.service'
import { compareReviewDebt, deriveTodayAttemptedPracticeIds, deriveTodayScheduledPracticeIds, isTodayTaskRunId, pickPracticeBatchForContext, selectBestDailyPracticeRun, selectReviewBatch } from './daily-practice.planner'
import { createWarmupPracticeItemId, stableHash } from './warmup-practice-item-id'
import { mergeWarmupRecordItems } from './warmup-record-merge'
export { createWarmupPracticeItemId } from './warmup-practice-item-id'
export { compareReviewDebt, deriveTodayAttemptedPracticeIds, deriveTodayScheduledPracticeIds, isDailyPracticeRunCompleted, isTodayTaskRunId, pickPracticeBatchForContext, selectBestDailyPracticeRun, selectPracticeBatch, selectReviewBatch } from './daily-practice.planner'

export type DailyPracticeStatus = 'new' | 'review' | 'overdue' | 'done' | 'mastered'
export type DailyPracticeScope = 'single' | 'mixed'
export type DailyPracticePlanMode = 'review' | 'practice'

export interface DailyPracticeProgress {
  id: string
  itemId: string
  packId: string
  topicId: string
  type: string
  status: 'new' | 'learning' | 'review' | 'mastered'
  dueDate: string
  lastPracticedAt?: string | null
  bestScore?: WarmupScore | null
  bestScoreRank: number
  lastScore?: WarmupScore | null
  lastScoreRank: number
  attempts: number
  correctCount: number
  reviewCount: number
  lapseCount: number
  intervalDays: number
  easeFactor: number
  updatedAt: string
}

export interface DailyPracticeCandidate {
  itemId: string
  packId: string
  packTitle: string
  topicId: string
  topicTitle: string
  type: string
  item: any
  prompt: any
  promptIndex: number
  patternIndex?: number
  label: string
  displayLabel: string
  headerContent: string
}

export interface ScheduledDailyPracticeItem extends DailyPracticeCandidate {
  scheduleStatus: DailyPracticeStatus
  progress: DailyPracticeProgress
}

export interface TopicDailyPracticeStats {
  topicId: string
  topicTitle: string
  packId: string
  packTitle: string
  activeChunksCount: number
  vocabCount: number
  chunkCount: number
  patternCount: number
  suggestedDurationSec: number
  difficulty: string
  totalCount: number
  todayNewCount: number
  todayReviewCount: number
  overdueCount: number
  doneTodayCount: number
  scheduledTodayCount: number
  masteredCount: number
  /** 累计已练：曾通过（bestScoreRank >= 2）的题数，与学习计划同口径 */
  practicedCount: number
  topicWarmupProgress: number
  status: DailyPracticeStatus
}

export interface DailyPracticePlan {
  runId: string
  date: string
  scope: DailyPracticeScope
  mode: DailyPracticePlanMode
  dailyGoal: number
  reviewBatchSize: number
  configFingerprint: string
  availableReviewCount: number
  practicePoolCount: number
  /** 参与本次计划的学习包摘要（不再携带整包内容） */
  units: PracticePackSummary[]
  steps: ScheduledDailyPracticeItem[]
  topicStats: TopicDailyPracticeStats[]
  scheduledItemIds: string[]
}

export interface DailyPracticeAttempt {
  id: string
  clientAttemptId: string
  itemId: string
  packId: string
  topicId: string
  type: string
  score: WarmupScore
  passed: boolean
  payload?: any
  practicedAt: string
  syncStatus: 'pending' | 'synced'
  runId?: string
  rating?: SrsRating
  applyStatus?: 'applying' | 'applied'
  progressAfter?: DailyPracticeProgress
}

export type StoredDailyPracticeRun = {
  id: string
  date: string
  scope: DailyPracticeScope
  mode: DailyPracticePlanMode
  dailyPracticeGoal: number
  reviewBatchSize: number
  configFingerprint: string
  packIds: string[]
  packIdsKey: string
  scheduledItemIds: string[]
  attemptedItemIds: string[]
  unresolvedItemIds: string[]
  srsAppliedItemIds: string[]
  initialRecallResults: Record<string, InitialRecallResult>
  continuationResults: Record<string, ContinuationResult | undefined>
  remediationResults: Record<string, RemediationResult | undefined>
  attemptHistory: AttemptHistoryEntry[]
  /** Local-only delivery cursor.  It is never sent to the server. */
  syncedHistoryEventIds?: string[]
  incrementalSyncReady?: boolean
  createdAt: string
  updatedAt: string
  syncStatus: 'pending' | 'synced'
  submissionStatus: SubmissionStatus
  roundKind?: 'main' | 'mistakeRetry'
  sessionStepIds?: string[]
  currentStepId?: string | null
  activityMarked: boolean
  // Legacy-only migration input. Never used as the V2.5.1 truth source.
  completedItemIds?: string[]
  stats?: Record<string, unknown>
}

export type DailyPracticeRunSummary = {
  attemptedCount: number
  totalCount: number
}

type StoredActiveRunPointer = {
  id: string
  runId: string
  updatedAt: string
}

type StoredActiveDailyPracticePack = {
  id: 'daily:active-pack'
  packId: string
  updatedAt: string
}

const ACTIVE_DAILY_PRACTICE_PACK_ID = 'daily:active-pack'

async function getActivePracticePackId() {
  const activePack = await localDb
    .get<StoredActiveDailyPracticePack>('daily_practice_runs', ACTIVE_DAILY_PRACTICE_PACK_ID)
    .catch(() => null)
  return activePack?.packId ?? null
}

async function setActivePracticePackId(packId: string) {
  await localDb.put('daily_practice_runs', {
    id: ACTIVE_DAILY_PRACTICE_PACK_ID,
    packId,
    updatedAt: new Date().toISOString(),
  } satisfies StoredActiveDailyPracticePack)
}

function todayKey() {
  return localDateKey()
}

function normalizePlanDate(date?: string | null) {
  return normalizeCalendarDate(date, todayKey())
}

function practicedAtForDate(date: string) {
  return `${date}T12:00:00.000Z`
}

function packKey(packIds: string[]) {
  return [...packIds].sort().join(',') || 'none'
}

/** Keep client reconciliation byte-for-byte deterministic with the server. */
function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).sort().join(',')}]`
  if (!value || typeof value !== 'object') return JSON.stringify(value)
  const record = value as Record<string, unknown>
  return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${stableJson(record[key])}`).join(',')}}`
}

/** Stamp pack attribution while the live plan steps are still in memory. */
function attributeWarmupRecords(steps: ScheduledDailyPracticeItem[], records: WarmupRecordEntry[]): WarmupRecordEntry[] {
  const stepsById = new Map(steps.map((step) => [step.itemId, step]))
  return records.map((record) => {
    const step = stepsById.get(record.stepId)
    if (!step) return record
    return {
      ...record,
      packId: record.packId || step.packId,
      packTitle: record.packTitle || step.packTitle,
      displayLabel: record.displayLabel || step.displayLabel,
      topicTitle: record.topicTitle || step.topicTitle,
    }
  })
}

function todayWarmupSnapshot(plan: DailyPracticePlan, records: WarmupRecordEntry[], existingItems: WarmupRecordEntry[] = []) {
  if (!records.length) return null
  const topic = plan.topicStats.find(item => item.scheduledTodayCount > 0) ?? plan.topicStats[0]
  if (!topic) return null
  const attributed = attributeWarmupRecords(plan.steps, records)
  return { topicId: topic.topicId, topicTitle: topic.topicTitle,
    items: mergeWarmupRecordItems(existingItems, attributed) }
}

function scoreRankForMerge(score?: string | null) {
  if (score === 'strong') return 3
  if (score === 'ok') return 2
  if (score === 'weak') return 1
  return 0
}

function mergeOneResult(previous: any, next: any, kind: 'initial' | 'continuation' | 'remediation') {
  if (!previous) return next
  if (!next) return previous
  if (kind === 'remediation') {
    if (Boolean(previous.resolved) !== Boolean(next.resolved)) return previous.resolved ? previous : next
    const [left, right] = [scoreRankForMerge(previous.score), scoreRankForMerge(next.score)]
    if (left !== right) return left > right ? previous : next
    if ((previous.cycle ?? 0) !== (next.cycle ?? 0)) return (previous.cycle ?? 0) > (next.cycle ?? 0) ? previous : next
  }
  if (kind === 'continuation') {
    if ((previous.attemptCount ?? 0) !== (next.attemptCount ?? 0)) return (previous.attemptCount ?? 0) > (next.attemptCount ?? 0) ? previous : next
    if (previous.latestScore !== next.latestScore) return previous.latestScore === 'weak' ? previous : next
  }
  if (kind === 'initial') {
    const [left, right] = [scoreRankForMerge(previous.score), scoreRankForMerge(next.score)]
    if (left !== right) return left > right ? previous : next
  }
  return stableJson(previous) <= stableJson(next) ? previous : next
}

function mergeResultMap(localValue: unknown, remoteValue: unknown, kind: 'initial' | 'continuation' | 'remediation') {
  const local = localValue && typeof localValue === 'object' && !Array.isArray(localValue) ? localValue as Record<string, unknown> : {}
  const remote = remoteValue && typeof remoteValue === 'object' && !Array.isArray(remoteValue) ? remoteValue as Record<string, unknown> : {}
  return Object.fromEntries([...new Set([...Object.keys(local), ...Object.keys(remote)])]
    .map((itemId) => [itemId, mergeOneResult(local[itemId], remote[itemId], kind)]))
}

function mergeStats(localValue: unknown, remoteValue: unknown): Record<string, unknown> {
  const merge = (left: any, right: any): any => {
    if (left === undefined) return right
    if (right === undefined) return left
    if (Array.isArray(left) && Array.isArray(right)) return [...new Map([...left, ...right].map((item) => [stableJson(item), item])).values()]
    if (left && right && typeof left === 'object' && typeof right === 'object') {
      return Object.fromEntries([...new Set([...Object.keys(left), ...Object.keys(right)])].map((key) => [key, merge(left[key], right[key])]))
    }
    if (typeof left === 'number' && typeof right === 'number') return Math.max(left, right)
    return stableJson(left) <= stableJson(right) ? left : right
  }
  return merge(
    localValue && typeof localValue === 'object' && !Array.isArray(localValue) ? localValue : {},
    remoteValue && typeof remoteValue === 'object' && !Array.isArray(remoteValue) ? remoteValue : {},
  )
}

function activeRunPointerId(date: string, mode: DailyPracticePlanMode, scope: DailyPracticeScope, ids: string[]) {
  return `daily-active:${date}:${mode}:${scope}:${packKey(ids)}`
}

function runMatchesScope(run: StoredDailyPracticeRun, scope: DailyPracticeScope, ids: string[]) {
  return run.scope === scope && run.packIdsKey === packKey(ids)
}

async function appliedReviewItemIds(runs: StoredDailyPracticeRun[]): Promise<Set<string>> {
  const runIds = new Set(runs.map((run) => run.id))
  const applied = new Set(runs.flatMap((run) => run.srsAppliedItemIds ?? []))
  if (runIds.size === 0) return applied

  // The journal is the durable SRS fact. A run snapshot can lag behind it
  // briefly while an answer is being persisted, so both projections must use
  // this union rather than disagreeing about what was already reviewed.
  const attempts = await localDb.findByIndexIn<DailyPracticeAttempt>('daily_practice_attempts', 'run_id', [...runIds])
  for (const attempt of attempts) {
    if (attempt.runId && runIds.has(attempt.runId) && attempt.applyStatus === 'applied') {
      applied.add(attempt.itemId)
    }
  }
  return applied
}

/** Write one server run into the local shape used by the Today state machine. */
export async function restoreRemoteDailyPracticeRun(item: any, acknowledgedHistoryIds: string[] = []): Promise<void> {
  const runId = typeof item?.clientRunId === 'string' ? item.clientRunId : ''
  if (!runId || runId.startsWith('activity:')) return
  const remoteUpdatedAt = toIsoString(item.updatedAt) ?? new Date().toISOString()
  const local = await localDb.get<Partial<StoredDailyPracticeRun>>('daily_practice_runs', runId)
  // Never use wall-clock ordering to reject a pull.  The response to this
  // device's own upload is necessarily older than its local acknowledgement,
  // yet may contain another device's merge.  Merge the two projections; the
  // pending outbox remains the durability boundary for any local delta.
  const union = (...values: unknown[]) => [...new Set(values.flatMap((value) => Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : []))]
  const history = [...(Array.isArray(local?.attemptHistory) ? local.attemptHistory : []), ...(Array.isArray(item.attemptHistory) ? item.attemptHistory : [])]
  const uniqueHistory = [...new Map(history.map((entry: any) => {
    const content = stableJson(entry)
    return [entry?.id ? `${entry.id}:${content}` : content, entry]
  })).values()].sort((left: any, right: any) =>
    String(left?.createdAt ?? '').localeCompare(String(right?.createdAt ?? '')) || stableJson(left).localeCompare(stableJson(right)))

  const scheduledItemIds = Array.isArray(item.scheduledItemIds) ? item.scheduledItemIds : []
  const packIds = Array.isArray(item.packIds) ? item.packIds : []
  const mergedPackIds = union(local?.packIds, packIds)
  const mergedScheduledItemIds = union(local?.scheduledItemIds, scheduledItemIds)
  const initialRecallResults = mergeResultMap(local?.initialRecallResults, item.initialRecallResults, 'initial')
  const continuationResults = mergeResultMap(local?.continuationResults, item.continuationResults, 'continuation')
  const remediationResults = mergeResultMap(local?.remediationResults, item.remediationResults, 'remediation')
  const attemptedItemIds = union(local?.attemptedItemIds, item.attemptedItemIds)
  const unresolvedInput = new Set(union(local?.unresolvedItemIds, item.unresolvedItemIds))
  const unresolvedItemIds = attemptedItemIds.filter((id) => {
    if ((remediationResults as any)[id]?.resolved) return false
    const initial = (initialRecallResults as any)[id]
    // Old runs can lack the result map. Preserve their explicit unresolved
    // state until the first modern snapshot arrives, but never retain a loser.
    return initial ? initial.score === 'miss' : unresolvedInput.has(id)
  })
  const completedItemIds = union(
    local?.completedItemIds,
    item.completedItemIds,
    attemptedItemIds.filter((id) => !unresolvedItemIds.includes(id)),
  ).filter((id) => !unresolvedItemIds.includes(id))
  const date = toIsoString(item.date)?.slice(0, 10) ?? local?.date
  if (!date) return
  const mode: DailyPracticePlanMode = item.mode === 'review' ? 'review' : 'practice'
  const scope: DailyPracticeScope = item.scope === 'mixed' ? 'mixed' : 'single'
  const packIdsKey = packKey(mergedPackIds)
  await localDb.put('daily_practice_runs', {
    ...local,
    id: runId,
    date,
    mode,
    scope,
    packIds: mergedPackIds,
    packIdsKey,
    scheduledItemIds: mergedScheduledItemIds,
    completedItemIds,
    attemptedItemIds,
    unresolvedItemIds,
    srsAppliedItemIds: union(local?.srsAppliedItemIds, item.srsAppliedItemIds),
    initialRecallResults,
    continuationResults,
    remediationResults,
    attemptHistory: uniqueHistory,
    syncedHistoryEventIds: [...new Set([...(local?.syncedHistoryEventIds ?? []), ...(Array.isArray(item.attemptHistory) ? item.attemptHistory : []).map((entry: any) => entry?.id).filter(Boolean), ...acknowledgedHistoryIds])],
    incrementalSyncReady: true,
    dailyPracticeGoal: local?.dailyPracticeGoal ?? mergedScheduledItemIds.length,
    reviewBatchSize: local?.reviewBatchSize ?? mergedScheduledItemIds.length,
    configFingerprint: local?.configFingerprint ?? `remote:${runId}`,
    createdAt: toIsoString(item.createdAt) ?? remoteUpdatedAt,
    updatedAt: remoteUpdatedAt,
    syncStatus: local?.syncStatus === 'pending' ? 'pending' : 'synced',
    submissionStatus: local?.submissionStatus === 'dirty' || local?.submissionStatus === 'submitting'
      ? local.submissionStatus : (item.submissionStatus ?? 'synced'),
    activityMarked: local?.activityMarked ?? false,
    stats: mergeStats(local?.stats, item.stats),
  } satisfies StoredDailyPracticeRun)

  if (date && mergedPackIds.length > 0 && isTodayTaskRunId(runId)) {
    if (scope === 'single' && mergedPackIds.length === 1) {
      await localDb.put('daily_practice_runs', {
        id: ACTIVE_DAILY_PRACTICE_PACK_ID,
        packId: mergedPackIds[0],
        updatedAt: remoteUpdatedAt,
      } satisfies StoredActiveDailyPracticePack)
    }
    const pointerId = activeRunPointerId(date, mode, scope, mergedPackIds)
    const [sameDayRuns, currentPointer] = await Promise.all([
      localDb.findByIndex<StoredDailyPracticeRun>('daily_practice_runs', 'date', date),
      localDb.get<StoredActiveRunPointer>('daily_practice_runs', pointerId).catch(() => null),
    ])
    const winner = selectBestDailyPracticeRun(
      sameDayRuns.filter((candidate) => isTodayTaskRunId(candidate.id)
        && candidate.date === date
        && candidate.mode === mode
        && runMatchesScope(candidate, scope, mergedPackIds)
        && Array.isArray(candidate.scheduledItemIds)
        && candidate.scheduledItemIds.length > 0),
    )
    if (winner && currentPointer?.runId !== winner.id) {
      await localDb.put('daily_practice_runs', {
        id: pointerId,
        runId: winner.id,
        updatedAt: winner.updatedAt ?? winner.createdAt ?? remoteUpdatedAt,
      } satisfies StoredActiveRunPointer)
    }
  }
}


function scoreRank(score?: string | null) {
  if (score === 'strong') return 3
  if (score === 'ok') return 2
  if (score === 'weak') return 1
  return 0
}

function emptyProgress(candidate: Pick<DailyPracticeCandidate, 'itemId' | 'packId' | 'topicId' | 'type'>, date: string): DailyPracticeProgress {
  return {
    id: candidate.itemId,
    itemId: candidate.itemId,
    packId: candidate.packId,
    topicId: candidate.topicId,
    type: candidate.type,
    status: 'new',
    dueDate: date,
    bestScore: null,
    bestScoreRank: 0,
    lastScore: null,
    lastScoreRank: 0,
    attempts: 0,
    correctCount: 0,
    reviewCount: 0,
    lapseCount: 0,
    intervalDays: 0,
    easeFactor: 2.5,
    updatedAt: new Date().toISOString(),
  }
}

function scheduleStatus(progress: DailyPracticeProgress, date: string): DailyPracticeStatus {
  if (progress.lastPracticedAt?.slice(0, 10) === date) return 'done'
  if (progress.status === 'mastered' && progress.dueDate > date) return 'mastered'
  if (progress.dueDate < date) return 'overdue'
  if (progress.attempts > 0 && progress.dueDate <= date) return 'review'
  return 'new'
}

function nextProgressForRating(progress: DailyPracticeProgress, rating: SrsRating, date: string): DailyPracticeProgress {
  const score: WarmupScore = rating === 'easy' ? 'strong' : rating === 'good' ? 'ok' : 'miss'
  const rank = scoreRank(score)
  const passed = rank >= 2
  const schedule = scheduleReview(
    {
      reviewCount: progress.reviewCount,
      intervalDays: progress.intervalDays,
      easeFactor: progress.easeFactor,
      lapseCount: progress.lapseCount,
    },
    rating,
    new Date(practicedAtForDate(date)),
  )
  const bestRank = Math.max(progress.bestScoreRank, rank)
  return {
    ...progress,
    status: schedule.status,
    dueDate: utcDateKey(schedule.dueAt),
    lastPracticedAt: practicedAtForDate(date),
    bestScore: rank >= progress.bestScoreRank ? score : progress.bestScore,
    bestScoreRank: bestRank,
    lastScore: score,
    lastScoreRank: rank,
    attempts: progress.attempts + 1,
    correctCount: progress.correctCount + (passed ? 1 : 0),
    reviewCount: schedule.reviewCount,
    lapseCount: schedule.lapseCount,
    intervalDays: schedule.intervalDays,
    easeFactor: schedule.easeFactor,
    updatedAt: new Date().toISOString(),
  }
}

function nextProgress(progress: DailyPracticeProgress, score: WarmupScore, date: string): DailyPracticeProgress {
  return nextProgressForRating(progress, warmupScoreToReviewRating(score) as SrsRating, date)
}

function averageWarmupScore(records: WarmupRecordEntry[]): number | null {
  const values = records.map((record) => scoreRank(record.score)).filter((rank) => rank > 0)
  return values.length > 0
    ? Math.round(values.reduce((sum, rank) => sum + rank, 0) / values.length / 3 * 100)
    : null
}

function createTodayRunSyncPayload(params: {
  run: StoredDailyPracticeRun
  attempts: DailyPracticeAttempt[]
      records: WarmupRecordEntry[]
  topic: { topicId: string; topicTitle: string } | null
  localWarmupRecordId?: string | null
  submissionStatus: SubmissionStatus
  stats: Record<string, unknown>
  includeAllRecords?: boolean
}) {
  const bootstrap = !params.run.incrementalSyncReady
  const delivered = new Set(params.run.syncedHistoryEventIds ?? [])
  const historyDelta = bootstrap
    ? params.run.attemptHistory
    : params.run.attemptHistory.filter((entry) => !delivered.has(entry.id))
  const changedStepIds = new Set(historyDelta.map((entry) => entry.stepId))
  const deltaMap = <T,>(map: Record<string, T | undefined>) => bootstrap
    ? map
    : Object.fromEntries(Object.entries(map).filter(([stepId]) => changedStepIds.has(stepId)))
  // 作答原文只来自已经落盘的热身记录，顺序沿用「最新在前」。
  const recordsByStepId = new Map<string, WarmupRecordEntry>()
  for (const record of params.records) {
    if (!recordsByStepId.has(record.stepId)) recordsByStepId.set(record.stepId, record)
  }
  const records = [...recordsByStepId.values()]
  const recordDelta = bootstrap || params.includeAllRecords
    ? records
    : records.filter((record) => changedStepIds.has(record.stepId))
  const score = averageWarmupScore(records)
  return {
    run: {
      id: params.run.id,
      clientRunId: params.run.id,
      date: params.run.date,
      mode: params.run.mode,
      scope: params.run.scope,
      packIds: params.run.packIds,
      scheduledItemIds: params.run.scheduledItemIds,
      // Static plan metadata remains idempotent; mutable facts below are
      // event-derived deltas, never the full daily snapshot after bootstrap.
      completedItemIds: [],
      attemptedItemIds: [...changedStepIds],
      unresolvedItemIds: [],
      srsAppliedItemIds: bootstrap ? params.run.srsAppliedItemIds : params.run.srsAppliedItemIds.filter((id) => changedStepIds.has(id)),
      initialRecallResults: deltaMap(params.run.initialRecallResults),
      continuationResults: deltaMap(params.run.continuationResults),
      remediationResults: deltaMap(params.run.remediationResults),
      attemptHistory: historyDelta,
      submissionStatus: params.submissionStatus,
      // Outbox coalescing uses this local revision to reject a slower stale
      // snapshot for the same run (for example the original all-wrong submit).
      clientUpdatedAt: params.run.updatedAt,
      stats: params.stats,
    },
    attempts: params.attempts,
    warmupRecord: recordDelta.length > 0 && params.topic ? {
      topicId: params.topic.topicId,
      topicTitle: params.topic.topicTitle,
      // 归属学习包：每条 item 已带 packId，取首条即可（同一记录通常同包）。
      packId: recordDelta[0]?.packId ?? null,
      items: recordDelta,
      score: averageWarmupScore(recordDelta) ?? score,
      feedback: null,
    } : undefined,
    localWarmupRecordId: params.localWarmupRecordId ?? null,
  }
}

function shuffleItems<T>(items: T[]) {
  const shuffled = [...items]
  for (let i = shuffled.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]]
  }
  return shuffled
}

function shuffleWithinTrainingStages<T>(items: T[], getType: (item: T) => string) {
  const stageOrder: string[] = []
  const stageItems = new Map<string, T[]>()

  for (const item of items) {
    const type = getType(item)
    if (!stageItems.has(type)) {
      stageOrder.push(type)
      stageItems.set(type, [])
    }
    stageItems.get(type)!.push(item)
  }

  return stageOrder.flatMap((type) => shuffleItems(stageItems.get(type) ?? []))
}

/**
 * 从服务端拉取今日任务 item 的权威进度并写回本地。
 *
 * 规则：
 * 1. 不覆盖也不删除本地存在未同步 attempt 的 item（pending 优先）；在请求前后各读一次 pending
 *    （且在全量读取 localItems 之后再读 pendingAfter）并取并集，防止请求期间的新作答或旁路
 *    syncAdHocRun 刚完成的 synced 写入被较旧的远端快照覆盖或误删。
 * 2. 仅在全量拉取（未传 itemIds）且响应有效时，清理远端已不存在且未受保护的残留项
 *    （如跨端 restartUnit）。
 * 由 offlineSyncService.sync() 在 flush + pull 之后调用，返回是否拉取成功。
 */
const logger = createLogger('daily-practice')

async function readPendingAttemptItemIds(): Promise<Set<string>> {
  const pendingAttempts = await localDb.findByIndex<DailyPracticeAttempt>('daily_practice_attempts', 'sync_status', 'pending')
  return new Set(
    pendingAttempts.filter((attempt) => attempt.syncStatus !== 'synced').map((attempt) => attempt.itemId),
  )
}

export async function pullRemoteDailyProgress(itemIds?: string[], packId?: string): Promise<boolean> {
  try {
    const scopedPackId = packId?.trim() || undefined
    // Pack-scoped pulls are not a full snapshot: never prune other packs' items.
    const isFullPull = !itemIds?.length && !scopedPackId
    const pendingBefore = await readPendingAttemptItemIds()
    const remote = scopedPackId
      ? await dailyPracticeApi.progress(itemIds, scopedPackId)
      : await dailyPracticeApi.progress(itemIds)
    if (!Array.isArray(remote?.items)) {
      logger.warn('pullRemoteDailyProgress returned invalid payload', remote)
      return false
    }
    const localItems = isFullPull
      ? await localDb.list<DailyPracticeProgress>('daily_practice_items')
      : []
    const pendingAfter = await readPendingAttemptItemIds()
    const protectedItemIds = new Set([...pendingBefore, ...pendingAfter])
    const safeItems = remote.items
      .filter((item) => Boolean(item?.itemId) && !protectedItemIds.has(item.itemId))
      .map((item) => ({ ...item, id: item.itemId }))
    if (safeItems.length > 0) await localDb.putMany('daily_practice_items', safeItems)

    if (isFullPull) {
      const remoteItemIds = new Set(
        remote.items.map((item) => item?.itemId).filter((id): id is string => Boolean(id)),
      )
      const staleIds = localItems
        .filter((item) => {
          const key = item.itemId || item.id
          return Boolean(item.id) && !remoteItemIds.has(key) && !protectedItemIds.has(key)
        })
        .map((item) => item.id)
      if (staleIds.length > 0) await localDb.deleteMany('daily_practice_items', staleIds)
    }
    return true
  } catch (error) {
    // 离线或网络错误：保留本地进度，等待下次同步
    logger.warn('pullRemoteDailyProgress failed', error)
    return false
  }
}

function packAffectsTodayPractice(pack?: { manifest?: { contentMode?: string; packageType?: string } } | null) {
  const contentMode = pack?.manifest?.contentMode
  const packageType = pack?.manifest?.packageType
  return contentMode ? contentMode === 'practice' : packageType !== 'story'
}

/**
 * Restore one installed practice pack's item progress and today's runs.
 * Reuses the same merge rules as login/incremental sync. Throws on network
 * failure so the install task can retry without rolling back the pack.
 */
export async function restorePackDailyPractice(packId: string): Promise<void> {
  const id = String(packId ?? '').trim()
  if (!id) return

  const installed = (await learningPackService.listInstalled().catch(() => []))
    .filter((pack) => pack.status === 'installed')
  const pack = installed.find((item) => item.packId === id)
  if (!packAffectsTodayPractice(pack)) return

  try {
    const { offlineSyncService } = await import('./offline-sync.service')
    await offlineSyncService.flush(new Set(['daily_practice']))
  } catch (error) {
    logger.warn('restorePackDailyPractice flush failed', error)
  }

  const previousActivePackId = await getActivePracticePackId()
  const pulled = await pullRemoteDailyProgress(undefined, id)
  if (!pulled) {
    throw new Error('Failed to restore pack practice progress')
  }

  const remote = await dailyPracticeApi.currentRun({ date: localDateKey(), packId: id })
  const runs = Array.isArray(remote?.runs)
    ? remote.runs
    : (remote?.run ? [remote.run] : [])
  for (const run of runs) {
    await restoreRemoteDailyPracticeRun(run)
  }

  const installedIds = new Set(installed.map((item) => item.packId))
  if (
    previousActivePackId
    && previousActivePackId !== id
    && installedIds.has(previousActivePackId)
  ) {
    await setActivePracticePackId(previousActivePackId)
  }
}

/** 今日任务所有读路径的唯一入口：范围 + 持久化索引。只读，不改 active 指针。 */
async function resolveContext(scope: DailyPracticeScope, targetPackId?: string | null): Promise<PracticeContext> {
  return resolvePracticeContext(scope, targetPackId, await getActivePracticePackId())
}

/**
 * 按 pack_id 取本次范围内的全部进度（每个包一次索引查询，不再把几千个 itemId
 * 拼成 IN 列表）。pack_id 为空的历史行单独补查一次，避免丢进度。
 */
async function loadProgressMap(context: PracticeContext): Promise<Map<string, DailyPracticeProgress>> {
  const progressMap = new Map<string, DailyPracticeProgress>()
  if (context.itemIds.size === 0) return progressMap
  const groups = await Promise.all([
    ...context.packIds.map((packId) => localDb.findByIndex<DailyPracticeProgress>('daily_practice_items', 'pack_id', packId)),
    localDb.findByIndex<DailyPracticeProgress>('daily_practice_items', 'pack_id', null),
  ])
  for (const group of groups) {
    for (const progress of group) {
      if (context.itemIds.has(progress.itemId)) progressMap.set(progress.itemId, progress)
    }
  }
  return progressMap
}

export const dailyPracticeRepository = {
  async getActivePracticePackId() {
    return getActivePracticePackId()
  },

  /**
   * Active pointer for the same context loadToday / buildTodayPlan use.
   * Used to invalidate in-memory plan caches after a cross-device pull.
   */
  async getActiveRunId(
    mode: DailyPracticePlanMode,
    targetDate?: string | null,
    targetPackId?: string | null,
  ): Promise<string | null> {
    const date = normalizePlanDate(targetDate)
    const preferences = usePreferencesStore.getState()
    const packScope: DailyPracticeScope =
      mode === 'review' && preferences.dailyPracticeMixedPacks ? 'mixed' : 'single'
    const context = await resolveContext(
      packScope,
      targetPackId ?? (packScope === 'single' ? await getActivePracticePackId() : null),
    )
    if (context.packIds.length === 0 && packScope === 'single') return null
    const pointer = await localDb
      .get<StoredActiveRunPointer>('daily_practice_runs', activeRunPointerId(date, mode, packScope, context.packIds))
      .catch(() => null)
    return pointer?.runId ?? null
  },

  /**
   * 复习模式全局待办数量（逾期 + 今天到期），与当前 Tab/plan 无关。
   * 只统计当前仍“已加入 + 已安装 + 有可执行知识点练习”的学习包。SRS
   * 进度会为重装保留在本地，因而绝不能仅按 daily_practice_items 计数。
   * 此方法不请求每日练习后端接口；只读取本地的包、学习关系和 SRS 数据。
   */
  async getReviewDebtCount(
    targetDate?: string | null,
    requestedScope?: DailyPracticeScope,
  ): Promise<number> {
    const date = normalizePlanDate(targetDate)
    const preferences = usePreferencesStore.getState()
    const scope = requestedScope ?? (preferences.dailyPracticeMixedPacks ? 'mixed' : 'single')
    const context = await resolveContext(scope)
    if (context.itemIds.size === 0) return 0
    const [progressMap, runs] = await Promise.all([
      loadProgressMap(context),
      localDb.findByIndex<StoredDailyPracticeRun>('daily_practice_runs', 'date', date),
    ])
    const progresses = [...progressMap.values()]
    const reviewRuns = runs.filter((run) =>
      run.id !== ACTIVE_DAILY_PRACTICE_PACK_ID
      && run.mode === 'review'
      && run.date === date
      && runMatchesScope(run, scope, context.packIds),
    )
    const appliedToday = await appliedReviewItemIds(reviewRuns)
    return progresses.filter((p) =>
      context.itemIds.has(p.itemId)
      && (p.attempts ?? 0) > 0
      && (p.dueDate ?? '') <= date
      && !appliedToday.has(p.itemId)
    ).length
  },

  /**
   * Recompute every display field of an existing plan from the local SRS source
   * of truth. This never creates a run or changes its queue; it only keeps UI
   * projections (steps, topic cards, review debt) current after an answer.
   */
  /** 同步的增量补丁：答完一道题后只改它所在话题的计数；找不到该 step 返回 null。 */
  applyProgressToPlan(plan: DailyPracticePlan, progress: DailyPracticeProgress): DailyPracticePlan | null {
    return applyProgressToPlan(plan, progress, scheduleStatus)
  },

  async refreshPlanProgress(plan: DailyPracticePlan, changed?: DailyPracticeProgress): Promise<DailyPracticePlan> {
    // 答题后只改了一道题：增量补丁（O(该话题的排程题数)），只需重算复习债。
    if (changed) {
      const patched = applyProgressToPlan(plan, changed, scheduleStatus)
      if (patched) return { ...patched, availableReviewCount: await this.getReviewDebtCount(plan.date, plan.scope) }
    }
    // 兜底：按索引 + 进度完整重算，但不再枚举/解析整包内容。
    const context = await loadPracticeContext(plan.scope, plan.units)
    const [progressMap, reviewDebt] = await Promise.all([
      loadProgressMap(context),
      this.getReviewDebtCount(plan.date, plan.scope),
    ])
    const steps = plan.steps.map((previous) => {
      const progress = progressMap.get(previous.itemId) ?? previous.progress
      return { ...previous, progress, scheduleStatus: scheduleStatus(progress, plan.date) }
    })
    const topicStats = buildTopicStats(context, progressMap, steps, plan.date)
    return { ...plan, steps, topicStats, availableReviewCount: reviewDebt }
  },

  /**
   * Read a mode-specific tab summary without rebuilding or switching the
   * active plan. The Today page keeps one active plan at a time, so its tabs
   * must never borrow counts from that active plan for the other mode.
   */
  async getRunSummary(
    date: string,
    mode: DailyPracticePlanMode,
    scope: DailyPracticeScope = mode === 'review' && usePreferencesStore.getState().dailyPracticeMixedPacks ? 'mixed' : 'single',
  ): Promise<DailyPracticeRunSummary | null> {
    const context = await resolveContext(scope)
    if (context.itemIds.size === 0) return null
    const run = selectBestDailyPracticeRun(
      (await localDb.findByIndex<StoredDailyPracticeRun>('daily_practice_runs', 'date', date))
        .filter((item) => isTodayTaskRunId(item.id)
          && item.date === date
          && item.mode === mode
          && runMatchesScope(item, scope, context.packIds)
          && Array.isArray(item.scheduledItemIds)),
    )
    if (!run) return null
    const scheduled = new Set(run.scheduledItemIds)
    return {
      attemptedCount: new Set((run.attemptedItemIds ?? []).filter((id) => scheduled.has(id))).size,
      totalCount: run.scheduledItemIds.length,
    }
  },

  async setActivePracticePackId(packId: string) {
    const pack = await loadPracticePackSummary(packId)
    const index = pack ? await getPracticeIndex(packId) : null
    if (!pack || !index || index.itemCount === 0) {
      throw new Error('当前学习包没有可执行的知识点练习')
    }
    await setActivePracticePackId(packId)
    void refreshLearningBadgeFromTodayRun().catch(() => {})
  },

  async buildTodayPlan(
    targetPackId?: string | null,
    targetDate?: string | null,
    mode: DailyPracticePlanMode = 'practice',
    options: {
      forceNew?: boolean
      readOnly?: boolean
      /** 只排程不物化：不读取题目内容、不统计话题（角标等只需要 runId/数量的调用方） */
      scheduleOnly?: boolean
      /** 内部：索引过期后的重试标记 */
      staleRetried?: boolean
    } = {},
  ): Promise<DailyPracticePlan> {
    const date = normalizePlanDate(targetDate)
    const preferences = usePreferencesStore.getState()
    const dailyGoal = preferences.dailyPracticeGoal
    const reviewBatchSize = preferences.reviewBatchSize
    // 新学始终沿当前学习包推进；跨学习包设置只扩大复习候选范围。
    const packScope: DailyPracticeScope =
      mode === 'review' && preferences.dailyPracticeMixedPacks ? 'mixed' : 'single'
    // 离线优先：构建计划只读本地。服务端 run / item 进度的恢复统一由
    // offlineSyncService.sync（登录、自动、手动同步）的 pull 承担
    // （dailyPracticeRuns → restoreRemoteDailyPracticeRun，progress →
    // pullRemoteDailyProgress），不再在每次构建时请求网络。
    const storedRuns = (await localDb.findByIndex<StoredDailyPracticeRun>('daily_practice_runs', 'date', date))
      .filter((run) => isTodayTaskRunId(run.id) && Array.isArray(run.scheduledItemIds))
    const resumableStoredRun = !options.forceNew && !targetPackId
      ? storedRuns
        .filter((run) => run.date === date
          && run.mode === mode
          && run.scope === packScope
          && run.scheduledItemIds.length > 0
          && (run.submissionStatus !== 'synced'
            || run.attemptedItemIds.length < run.scheduledItemIds.length
            || run.unresolvedItemIds.length > 0))
        .sort((a, b) => (b.updatedAt ?? b.createdAt ?? b.date).localeCompare(a.updatedAt ?? a.createdAt ?? a.date))[0] ?? null
      : null
    const recoveredRun = resumableStoredRun
    // 选包优先级：显式 targetPackId > 当前激活学习包（用户主动切换的包必须
    // 生效）> 进行中的 run 恢复（仅当 active 指针为空，例如 logout 清库）。
    // 之前只从 run 恢复，导致切换学习包后仍构建旧包的今日计划。
    const activePackId = packScope === 'single' ? await getActivePracticePackId() : null
    const recoveredPackId = activePackId
      ?? (packScope === 'single' && recoveredRun?.packIds.length === 1
        ? recoveredRun.packIds[0]
        : null)
    let context = await resolveContext(packScope, targetPackId ?? recoveredPackId)
    // 旧 run 可能属于已经卸载/退出的包。它不能阻塞 Today 自动回退到
    // 当前仍有效的练习包；显式 URL 指定的包则保持严格失败，不做回退。
    if (!targetPackId && recoveredPackId && context.itemIds.size === 0) {
      context = await resolveContext(packScope)
    }
    // 读路径不写 active 指针；真正构建并落盘计划的这里才修正它。
    if (!options.readOnly && !options.scheduleOnly && context.activePackFix) {
      await setActivePracticePackId(context.activePackFix)
    }
    const { packs: units, refs: candidates, packIds } = context
    const packIdsKey = packKey(packIds)
    const allRuns = (await localDb.findByIndex<StoredDailyPracticeRun>('daily_practice_runs', 'pack_ids', packIdsKey))
      .filter((run) => isTodayTaskRunId(run.id) && Array.isArray(run.scheduledItemIds))
    const configFingerprint = stableHash({
      mode,
      scope: packScope,
      packIds: [...packIds].sort(),
      dailyPracticeGoal: dailyGoal,
      reviewBatchSize,
      random: preferences.dailyPracticeRandomOrder,
      mixed: preferences.dailyPracticeMixedPacks,
    })
    if (units.length === 0 || candidates.length === 0) {
      if (!options.scheduleOnly) {
        console.info('[daily-practice-diag] empty-context', {
          forceNew: Boolean(options.forceNew), mode, date, targetPackId, activePackId, recoveredPackId,
          packIds, unitsLen: units.length, candidatesLen: candidates.length,
        })
      }
      if (!options.readOnly && date === todayKey()) void refreshLearningBadgeFromTodayRun().catch(() => {})
      return {
        runId: createId('today_run'),
        date,
        scope: packScope,
        mode,
        dailyGoal,
        reviewBatchSize,
        configFingerprint,
        availableReviewCount: 0,
        practicePoolCount: 0,
        units,
        steps: [],
        topicStats: [],
        scheduledItemIds: [],
      }
    }

    const progressMap = await loadProgressMap(context)
    const withStatus = candidates.map((candidate) => {
      const progress = progressMap.get(candidate.itemId) ?? emptyProgress(candidate, date)
      return { candidate, progress, status: scheduleStatus(progress, date) }
    })

    const reviewAppliedToday = await appliedReviewItemIds(allRuns
      .filter((run) => run.mode === 'review' && run.date === date && runMatchesScope(run, packScope, packIds)))
    const reviewBacklog = withStatus
      .filter((x) => x.progress.attempts > 0 && x.progress.dueDate <= date && !reviewAppliedToday.has(x.candidate.itemId))
      .sort(compareReviewDebt)

    const previousPracticeRuns = allRuns
      .filter((run) => run.mode === 'practice' && run.date < date && runMatchesScope(run, packScope, packIds))
      .sort((a, b) => (a.updatedAt ?? a.createdAt ?? a.date).localeCompare(b.updatedAt ?? b.createdAt ?? b.date))
    const latestHistoricalState = new Map<string, { attempted: boolean; unresolved: boolean }>()
    for (const run of previousPracticeRuns) {
      const attempted = new Set(run.attemptedItemIds ?? [])
      const unresolved = new Set(run.unresolvedItemIds ?? [])
      for (const id of run.scheduledItemIds) latestHistoricalState.set(id, { attempted: attempted.has(id), unresolved: unresolved.has(id) })
    }
    const candidateById = new Map(withStatus.map((item) => [item.candidate.itemId, item]))
    const carryoverUnresolved = [...latestHistoricalState]
      .filter(([, value]) => value.attempted && value.unresolved)
      .map(([id]) => candidateById.get(id))
      .filter(Boolean) as typeof withStatus
    const carryoverUnattempted = [...latestHistoricalState]
      .filter(([, value]) => !value.attempted)
      .map(([id]) => candidateById.get(id))
      .filter(Boolean) as typeof withStatus
    const todayScheduledPracticeIds = deriveTodayScheduledPracticeIds(allRuns, date, packScope, packIds)
    const todayAttemptedPracticeIds = deriveTodayAttemptedPracticeIds(allRuns, date, packScope, packIds)
    const practicePool = withStatus.filter((x) => x.progress.status === 'new' && !latestHistoricalState.has(x.candidate.itemId))
    const remainingPracticePoolCount = practicePool.filter((x) => !todayAttemptedPracticeIds.has(x.candidate.itemId)).length
    const pointerId = activeRunPointerId(date, mode, packScope, packIds)
    const pointer = !options.forceNew
      ? await localDb.get<StoredActiveRunPointer>('daily_practice_runs', pointerId).catch(() => null)
      : null
    const pointedRun = pointer?.runId
      ? await localDb.get<StoredDailyPracticeRun>('daily_practice_runs', pointer.runId).catch(() => null)
      : null
    // Cross-device forks share date/mode/scope but different clientRunIds. Prefer
    // the run with the most progress (then freshest write) so a phone session is
    // not hidden behind an empty desktop fork after sync.
    const reusableCandidates = !options.forceNew
      ? allRuns.filter((run) => isTodayTaskRunId(run.id)
        && run.date === date
        && run.mode === mode
        && runMatchesScope(run, packScope, packIds)
        && run.scheduledItemIds.length > 0
        && run.scheduledItemIds.every((itemId) => candidateById.has(itemId)))
      : []
    const bestRun = selectBestDailyPracticeRun(reusableCandidates)
    const cachedRun = bestRun
      ?? (pointedRun?.scheduledItemIds.length ? pointedRun : null)
    // Active configuration is frozen. A settings change never invalidates the active run.
    const canReuseCachedRun = Boolean(cachedRun
      && cachedRun.date === date
      && cachedRun.mode === mode
      && runMatchesScope(cachedRun, packScope, packIds)
      && cachedRun.scheduledItemIds.every((itemId) => candidateById.has(itemId)))
    const scheduledSource = canReuseCachedRun
      ? cachedRun!.scheduledItemIds.map((itemId) => candidateById.get(itemId)!)
      : mode === 'review'
        ? selectReviewBatch(reviewBacklog, reviewBatchSize)
        : pickPracticeBatchForContext<(typeof withStatus)[number]>({
          carryoverUnresolved,
          carryoverUnattempted,
          practicePool,
          todayScheduledIds: todayScheduledPracticeIds,
          todayAttemptedIds: todayAttemptedPracticeIds,
          goal: dailyGoal,
          getId: (item) => item.candidate.itemId,
          getTopicId: (item) => item.candidate.topicId,
          // 随机仅发生在同一话题的同一训练阶段内，不改变阶段的教学顺序。
          orderTopicPool: preferences.dailyPracticeRandomOrder
            ? (topicItems) => shuffleWithinTrainingStages(topicItems, (item) => item.candidate.type)
            : undefined,
        })
    // 物化：只读取被排进队列的那几道题所在话题的内容。必须在落盘 run 之前完成：
    // 索引过期（包被就地改写）时作废后重来，不会留下指向错位题目的 run。
    const materialized = options.scheduleOnly
      ? null
      : await materializeSteps(context, scheduledSource.map(({ candidate, progress, status }) => ({
        ref: candidate, progress, status,
      } satisfies ScheduledRef)))
    if (materialized && materialized.staleUnitIds.length > 0 && !options.staleRetried) {
      await invalidatePracticeIndex(materialized.staleUnitIds)
      return this.buildTodayPlan(targetPackId, targetDate, mode, { ...options, staleRetried: true })
    }

    const effectiveItemIds = materialized
      ? materialized.steps.map((step) => step.itemId)
      : scheduledSource.map((item) => item.candidate.itemId)
    if (!options.scheduleOnly && (options.forceNew || effectiveItemIds.length === 0)) {
      const statusCounts: Record<string, number> = {}
      const topicAgg = new Map<string, { total: number; newCnt: number; unsched: number; unattempt: number }>()
      for (const x of withStatus) {
        statusCounts[x.progress.status] = (statusCounts[x.progress.status] ?? 0) + 1
        const tid = x.candidate.topicId || '(none)'
        const entry = topicAgg.get(tid) ?? { total: 0, newCnt: 0, unsched: 0, unattempt: 0 }
        entry.total += 1
        if (x.progress.status === 'new' && !latestHistoricalState.has(x.candidate.itemId)) {
          entry.newCnt += 1
          if (!todayScheduledPracticeIds.has(x.candidate.itemId)) entry.unsched += 1
          if (!todayAttemptedPracticeIds.has(x.candidate.itemId)) entry.unattempt += 1
        }
        topicAgg.set(tid, entry)
      }
      console.info('[daily-practice-diag] build-pool', {
        forceNew: Boolean(options.forceNew), mode, date, packIds,
        candidatesLen: candidates.length, statusCounts, histCount: latestHistoricalState.size,
        carryoverU: carryoverUnresolved.length, carryoverN: carryoverUnattempted.length,
        practicePoolLen: practicePool.length, todaySchedLen: todayScheduledPracticeIds.size,
        todayAttemptLen: todayAttemptedPracticeIds.size, remainingPool: remainingPracticePoolCount,
        allRunsToday: allRuns
          .filter((r) => r.date === date && r.mode === mode)
          .map((r) => ({ id: r.id.slice(-8), s: r.scheduledItemIds.length, a: (r.attemptedItemIds ?? []).length, m: r.stats?.startedManually === true })),
      })
      console.info('[daily-practice-diag] build-result', {
        canReuseCachedRun, cachedRunId: cachedRun?.id?.slice(-8) ?? null,
        scheduledSrcLen: scheduledSource.length, materializedLen: materialized?.steps.length ?? null,
        staleUnits: materialized?.staleUnitIds ?? [], effectiveLen: effectiveItemIds.length,
        random: preferences.dailyPracticeRandomOrder, goal: dailyGoal,
        topics: [...topicAgg.entries()].slice(0, 12).map(([tid, v]) => `${tid.slice(-6)}:${v.total}/${v.newCnt}/${v.unsched}/${v.unattempt}`),
      })
    }
    const now = new Date().toISOString()
    const run: StoredDailyPracticeRun = canReuseCachedRun ? cachedRun! : {
      id: createId('today_run'), date, scope: packScope, mode,
      dailyPracticeGoal: dailyGoal, reviewBatchSize, configFingerprint,
      packIds, packIdsKey, scheduledItemIds: effectiveItemIds,
      attemptedItemIds: [], unresolvedItemIds: [], srsAppliedItemIds: [],
      initialRecallResults: {}, continuationResults: {}, remediationResults: {}, attemptHistory: [],
      createdAt: now, updatedAt: now, syncStatus: 'pending', submissionStatus: 'idle', activityMarked: false,
      stats: {
        reviewDebt: reviewBacklog.length,
        carryover: carryoverUnresolved.length + carryoverUnattempted.length,
        // Never write `false`: mergeStats orders booleans lexicographically ("false" < "true").
        ...(options.forceNew ? { startedManually: true } : {}),
      },
    }
    // Never persist an empty 0/0 run or point `daily-active` at it; otherwise
    // clicking "next set" with no remaining items wipes out a completed batch.
    if (!options.readOnly && !canReuseCachedRun && run.scheduledItemIds.length > 0) {
      await localDb.put('daily_practice_runs', run)
      await localDb.put('daily_practice_runs', { id: pointerId, runId: run.id, updatedAt: now } satisfies StoredActiveRunPointer)
    } else if (!options.readOnly && run.scheduledItemIds.length > 0 && pointer?.runId !== run.id) {
      await localDb.put('daily_practice_runs', { id: pointerId, runId: run.id, updatedAt: now } satisfies StoredActiveRunPointer)
    }
    if (!options.readOnly && date === todayKey()) {
      void refreshLearningBadgeFromTodayRun().catch(() => {})
    }

    const plan: DailyPracticePlan = {
      runId: run.id,
      date,
      scope: packScope,
      mode,
      dailyGoal: run.dailyPracticeGoal,
      reviewBatchSize: run.reviewBatchSize,
      configFingerprint: run.configFingerprint,
      availableReviewCount: reviewBacklog.length,
      practicePoolCount: remainingPracticePoolCount,
      units,
      steps: [],
      topicStats: [],
      scheduledItemIds: run.scheduledItemIds,
    }
    if (!materialized) return plan
    return {
      ...plan,
      steps: materialized.steps,
      topicStats: buildTopicStats(context, progressMap, materialized.steps, date),
    }
  },

  async getRunFacts(runId: string): Promise<StoredTodayRunFacts | null> {
    const run = await localDb.get<StoredDailyPracticeRun>('daily_practice_runs', runId)
    if (!run) return null
    const applied = new Set(run.srsAppliedItemIds ?? [])
    for (const stepId of run.scheduledItemIds ?? []) {
      const journal = await localDb.get<DailyPracticeAttempt>('daily_practice_attempts', `today-srs:${runId}:${stepId}`)
      if (journal?.applyStatus === 'applied') applied.add(stepId)
    }
    return {
      id: run.id,
      mode: run.mode,
      scheduledItemIds: [...run.scheduledItemIds],
      attemptedItemIds: [...(run.attemptedItemIds ?? [])],
      unresolvedItemIds: [...(run.unresolvedItemIds ?? [])],
      srsAppliedItemIds: [...applied],
      initialRecallResults: { ...(run.initialRecallResults ?? {}) },
      continuationResults: { ...(run.continuationResults ?? {}) },
      remediationResults: { ...(run.remediationResults ?? {}) },
      attemptHistory: [...(run.attemptHistory ?? [])],
      submissionStatus: run.submissionStatus ?? 'idle',
      roundKind: run.roundKind ?? 'main',
      sessionStepIds: [...(run.sessionStepIds ?? [])],
      currentStepId: run.currentStepId ?? null,
    }
  },

  async persistRunFacts(facts: StoredTodayRunFacts, answer?: { plan: DailyPracticePlan; records: WarmupRecordEntry[] }): Promise<void> {
    const run = await localDb.get<StoredDailyPracticeRun>('daily_practice_runs', facts.id)
    if (!run) throw new Error(`Today run not found: ${facts.id}`)
    const nextRun = {
      ...run,
      attemptedItemIds: [...facts.attemptedItemIds],
      unresolvedItemIds: facts.unresolvedItemIds.filter((id) => facts.attemptedItemIds.includes(id)),
      srsAppliedItemIds: [...facts.srsAppliedItemIds],
      initialRecallResults: { ...facts.initialRecallResults },
      continuationResults: { ...facts.continuationResults },
      remediationResults: { ...facts.remediationResults },
      attemptHistory: [...(facts.attemptHistory ?? [])],
      submissionStatus: facts.submissionStatus,
      roundKind: facts.roundKind,
      sessionStepIds: [...(facts.sessionStepIds ?? [])],
      currentStepId: facts.currentStepId ?? null,
      // Completion and transport are independent: an offline-completed run
      // remains pending until replayItem receives the server acknowledgement.
      syncStatus: run.syncStatus,
      updatedAt: new Date().toISOString(),
    }
    if (!answer && (nextRun.attemptHistory?.length ?? 0) === (run.attemptHistory?.length ?? 0)) {
      await localDb.put('daily_practice_runs', nextRun)
      return
    }
    nextRun.syncStatus = 'pending'
    const localWarmupRecordId = `today-warmup:${nextRun.id}`
    const existing = answer ? await localDb.get<any>('warmup_records', localWarmupRecordId) : null
    const snapshot = answer ? todayWarmupSnapshot(answer.plan, answer.records, existing?.items ?? []) : null
    const now = new Date().toISOString()
    const warmup = snapshot ? { ...existing, ...snapshot, id: localWarmupRecordId,
      createdAt: existing?.createdAt ?? now, updatedAt: now, practicedDate: existing?.practicedDate ?? localDateKey(), syncStatus: 'pending' } : undefined
    const payload = createTodayRunSyncPayload({ run: nextRun, attempts: [], records: snapshot?.items ?? [], topic: snapshot,
      localWarmupRecordId, submissionStatus: nextRun.submissionStatus, stats: nextRun.stats ?? {} })
    // The first uploadable version already includes the original answer text.
    await localDb.saveRunFacts(nextRun, payload, warmup)
    if (warmup) await upsertWarmupRecordEntries(warmup)
  },

  async applySrsRatingOnce(params: {
    runId: string
    step: ScheduledDailyPracticeItem
    rating: SrsRating
    targetDate?: string | null
  }): Promise<{ applied: boolean; progress: DailyPracticeProgress }> {
    const run = await localDb.get<StoredDailyPracticeRun>('daily_practice_runs', params.runId)
    if (!run) throw new Error(`Today run not found: ${params.runId}`)
    const journalId = `today-srs:${params.runId}:${params.step.itemId}`
    const existingJournal = await localDb.get<DailyPracticeAttempt>('daily_practice_attempts', journalId)
    if (run.srsAppliedItemIds.includes(params.step.itemId) || existingJournal?.applyStatus === 'applied') {
      const progress = existingJournal?.progressAfter
        ?? await localDb.get<DailyPracticeProgress>('daily_practice_items', params.step.itemId)
        ?? params.step.progress
      if (!run.srsAppliedItemIds.includes(params.step.itemId)) {
        await localDb.put('daily_practice_runs', {
          ...run,
          srsAppliedItemIds: [...run.srsAppliedItemIds, params.step.itemId],
          updatedAt: new Date().toISOString(),
        })
      }
      return { applied: false, progress }
    }

    const date = normalizePlanDate(params.targetDate)
    const current = await localDb.get<DailyPracticeProgress>('daily_practice_items', params.step.itemId) ?? params.step.progress
    const progressAfter = existingJournal?.progressAfter ?? nextProgressForRating(current, params.rating, date)
    const score: WarmupScore = params.rating === 'easy' ? 'strong' : params.rating === 'good' ? 'ok' : 'miss'
    const journal: DailyPracticeAttempt = existingJournal ?? {
      id: journalId,
      clientAttemptId: journalId,
      itemId: params.step.itemId,
      packId: params.step.packId,
      topicId: params.step.topicId,
      type: params.step.type,
      score,
      passed: params.rating !== 'again',
      payload: { label: params.step.label, displayLabel: params.step.displayLabel },
      practicedAt: practicedAtForDate(date),
      syncStatus: 'pending',
      runId: params.runId,
      rating: params.rating,
      applyStatus: 'applying',
      progressAfter,
    }
    // Recoverable journal: replaying an interrupted write installs the same exact progress snapshot.
    await localDb.put('daily_practice_attempts', { ...journal, applyStatus: 'applying', progressAfter })
    await localDb.put('daily_practice_items', progressAfter)
    await localDb.put('daily_practice_attempts', { ...journal, applyStatus: 'applied', progressAfter })
    await localDb.put('daily_practice_runs', {
      ...run,
      srsAppliedItemIds: [...run.srsAppliedItemIds, params.step.itemId],
      updatedAt: new Date().toISOString(),
    })
    return { applied: true, progress: progressAfter }
  },

  async completeAdHocItem(candidate: DailyPracticeCandidate, score: WarmupScore, targetDate?: string | null, runId?: string | null): Promise<DailyPracticeProgress> {
    const date = normalizePlanDate(targetDate)
    const practicedAt = practicedAtForDate(date)
    const existing = await localDb.get<DailyPracticeProgress>('daily_practice_items', candidate.itemId)
    const updated = nextProgress(existing ?? emptyProgress(candidate, date), score, date)
    const attempt: DailyPracticeAttempt = {
      id: createId('attempt'),
      clientAttemptId: createId('client_attempt'),
      itemId: candidate.itemId,
      packId: candidate.packId,
      topicId: candidate.topicId,
      type: candidate.type,
      score,
      passed: scoreRank(score) >= 2,
      payload: { label: candidate.label, displayLabel: candidate.displayLabel },
      practicedAt,
      syncStatus: 'pending',
      ...(runId ? { runId } : {}),
    }
    // 与 applySrsRatingOnce 一致：先写 pending attempt 日志，再写 daily_practice_items，
    // 避免并发全量 pull 在两步之间把刚写入的本地进度当成残留行清理或覆盖。
    await localDb.put('daily_practice_attempts', attempt)
    await localDb.put('daily_practice_items', updated)

    return updated
  },

  guidedClientRunId(clientRunKey: string | undefined, topicId: string, date?: string | null) {
    return `guided:${clientRunKey ?? topicId}:${normalizePlanDate(date)}`
  },

  async persistGuidedWarmup(params: {
    localWarmupRecordId: string
    topicId: string
    topicTitle: string
    packId?: string | null
    clientRunId: string
    records: WarmupRecordEntry[]
  }) {
    if (!params.localWarmupRecordId || params.records.length === 0) return null
    const existing = await practiceRepository.getLocalWarmupRecord(params.localWarmupRecordId) as {
      items?: WarmupRecordEntry[]
      syncStatus?: 'pending' | 'synced'
      clientRunId?: string | null
      packId?: string | null
      topicId?: string
      topicTitle?: string
    } | null
    const mergedItems = mergeWarmupRecordItems(existing?.items ?? [], params.records)
    const sameItems = Boolean(existing?.items && stableJson(existing.items) === stableJson(mergedItems))
    if (sameItems && existing) {
      if (existing.clientRunId !== params.clientRunId || (params.packId && existing.packId !== params.packId)) {
        await practiceRepository.upsertLocalWarmupRecord({
          id: params.localWarmupRecordId,
          topicId: params.topicId,
          topicTitle: params.topicTitle,
          items: mergedItems,
          packId: params.packId ?? existing.packId ?? null,
          clientRunId: params.clientRunId,
          syncStatus: existing.syncStatus ?? 'pending',
        })
        return practiceRepository.getLocalWarmupRecord(params.localWarmupRecordId)
      }
      return existing
    }
    await practiceRepository.upsertLocalWarmupRecord({
      id: params.localWarmupRecordId,
      topicId: params.topicId,
      topicTitle: params.topicTitle,
      items: mergedItems,
      packId: params.packId ?? null,
      clientRunId: params.clientRunId,
      syncStatus: 'pending',
    })
    return practiceRepository.getLocalWarmupRecord(params.localWarmupRecordId)
  },

  async syncAdHocRun(params: {
    clientRunKey?: string
    packId: string
    topicId: string
    topicTitle: string
    itemIds: string[]
    records: WarmupRecordEntry[]
    date?: string | null
    localWarmupRecordId?: string | null
  }) {
    const date = normalizePlanDate(params.date)
    const clientRunId = this.guidedClientRunId(params.clientRunKey, params.topicId, date)
    if (params.localWarmupRecordId && params.records.length > 0) {
      await this.persistGuidedWarmup({
        localWarmupRecordId: params.localWarmupRecordId,
        topicId: params.topicId,
        topicTitle: params.topicTitle,
        packId: params.packId,
        clientRunId,
        records: params.records,
      })
    }

    const warmup = params.localWarmupRecordId
      ? await practiceRepository.getLocalWarmupRecord(params.localWarmupRecordId) as {
        topicId?: string
        topicTitle?: string
        items?: WarmupRecordEntry[]
        syncStatus?: 'pending' | 'synced'
      } | null
      : null
    const records = Array.isArray(warmup?.items) && warmup.items.length > 0 ? warmup.items : params.records
    const itemIdSet = new Set(params.itemIds)
    const attempts = params.itemIds.length > 0
      ? await localDb.findByIndexIn<DailyPracticeAttempt>('daily_practice_attempts', 'item_id', params.itemIds)
      : []
    const pending = attempts.filter((attempt) =>
      attempt.syncStatus !== 'synced'
      && itemIdSet.has(attempt.itemId)
      && (!attempt.runId || attempt.runId === clientRunId),
    )
    const progresses = params.itemIds.length > 0
      ? await localDb.findByIndexIn<DailyPracticeProgress>('daily_practice_items', 'item_id', params.itemIds)
      : []
    const itemProgresses = progresses.filter((progress) => itemIdSet.has(progress.itemId))
    const completedIds = itemProgresses
      .filter((progress) => progress.lastPracticedAt?.slice(0, 10) === date || progress.bestScoreRank >= 2)
      .map((progress) => progress.itemId)
    const scoreValues = records.map((record) => scoreRank(record.score)).filter((rank) => rank > 0)
    const score = scoreValues.length > 0 ? Math.round(scoreValues.reduce((a, b) => a + b, 0) / scoreValues.length / 3 * 100) : null
    const warmupPending = warmup?.syncStatus === 'pending' && records.length > 0
    const queued = await localDb.findByIndex<any>('outbox', 'entity_id', clientRunId)
    const hasPendingSnapshot = queued.some((entry) =>
      entry.entityType === 'daily_practice' && entry.entityId === clientRunId && entry.status !== 'synced')
    // 与今日任务相同：没有待传 attempt、记录已同步、队列里也没有这份快照时，查漏补缺直接跳过。
    if (pending.length === 0 && !warmupPending && !hasPendingSnapshot) {
      return { skipped: true as const, clientRunId, enqueued: false as const }
    }
    if (records.length === 0 && pending.length === 0) {
      return { skipped: true as const, clientRunId, enqueued: false as const }
    }

    const payload = {
      run: {
        id: clientRunId,
        clientRunId,
        date,
        mode: 'practice',
        scope: 'single',
        packIds: [params.packId],
        scheduledItemIds: params.itemIds,
        completedItemIds: completedIds,
        stats: {
          records: records.length,
          completed: completedIds.length,
          source: 'guided_warmup',
        },
      },
      attempts: pending,
      warmupRecord: records.length > 0 ? {
        topicId: params.topicId,
        topicTitle: params.topicTitle,
        items: records,
        score,
        feedback: null,
        packId: params.packId,
      } : undefined,
      localWarmupRecordId: params.localWarmupRecordId ?? null,
    }

    await practiceRepository.markTodayActivity(completedIds.length || records.length || 1, date, clientRunId)
    await syncOutbox.enqueue({
      entityType: 'daily_practice',
      entityId: clientRunId,
      operation: 'update',
      payload,
    })
    return { skipped: false as const, clientRunId, enqueued: true as const }
  },

  /**
   * Write the answer text before anything tries to enqueue it. Attribution
   * uses the live plan; after this returns, sync can rebuild the payload
   * from disk alone.
   */
  async persistTodayWarmup(plan: DailyPracticePlan, records: WarmupRecordEntry[], localWarmupRecordId?: string | null) {
    if (!localWarmupRecordId || records.length === 0) return null
    const existing = await practiceRepository.getLocalWarmupRecord(localWarmupRecordId) as {
      items?: WarmupRecordEntry[]
      syncStatus?: 'pending' | 'synced'
      topicId?: string
      topicTitle?: string
    } | null
    const snapshot = todayWarmupSnapshot(plan, records, existing?.items ?? [])
    if (!snapshot) return null
    const sameItems = Boolean(existing?.items && stableJson(existing.items) === stableJson(snapshot.items))
    if (sameItems && existing) return snapshot
    await practiceRepository.upsertLocalWarmupRecord({ id: localWarmupRecordId, ...snapshot, syncStatus: 'pending' })
    return snapshot
  },

  /**
   * Enqueue one in-progress Today run from the stored run and its warmup row.
   */
  async syncRunSnapshot(runId: string) {
    const run = await localDb.get<StoredDailyPracticeRun>('daily_practice_runs', runId)
    if (!run) return
    const localWarmupRecordId = `today-warmup:${runId}`
    const warmup = await practiceRepository.getLocalWarmupRecord(localWarmupRecordId).catch(() => null) as {
      topicId?: string
      topicTitle?: string
      items?: WarmupRecordEntry[]
      syncStatus?: 'pending' | 'synced'
    } | null
    const records = Array.isArray(warmup?.items) ? warmup.items : []
    if (records.length === 0) {
      // 没有作答原文时，不要用空记录替换队列里已经带着答案的快照。
      const pending = await localDb.findByIndex<any>('outbox', 'entity_id', runId)
      const hasPendingSnapshot = pending.some((entry) =>
        entry.entityType === 'daily_practice' && entry.entityId === runId && entry.status !== 'synced' && entry.payload?.warmupRecord?.items?.length > 0)
      if (hasPendingSnapshot) return
    }
    const attempts = await localDb.findByIndex<DailyPracticeAttempt>('daily_practice_attempts', 'run_id', runId)
    const pendingAttempts = attempts.filter((attempt) =>
      attempt.runId === runId
      && attempt.syncStatus !== 'synced'
      && attempt.applyStatus === 'applied',
    )
    const warmupPending = warmup?.syncStatus === 'pending' && records.length > 0
    const payload = createTodayRunSyncPayload({
      run,
      attempts: pendingAttempts,
      records,
      topic: warmup?.topicId ? { topicId: warmup.topicId, topicTitle: warmup.topicTitle ?? '' } : null,
      localWarmupRecordId,
      submissionStatus: run.submissionStatus,
      stats: run.stats ?? {},
      includeAllRecords: warmupPending,
    })
    const historyDelta = payload.run.attemptHistory ?? []
    // 入队只看历史游标。首次上传时 incrementalSyncReady 为 false，historyDelta 就是完整历史。
    // 评分晚到时没有新的作答事件，但仍要把已落盘的 warmup 记录补传上去。
    if (pendingAttempts.length === 0 && historyDelta.length === 0 && !warmupPending) return
    // 今日任务每个 run 只有一条队列记录。enqueue 会把同一条更新成最新快照。
    await syncOutbox.enqueue({
      entityType: 'daily_practice',
      entityId: runId,
      operation: 'update',
      payload,
    })
  },

  async completeRun(plan: DailyPracticePlan, records: WarmupRecordEntry[], localWarmupRecordId?: string | null) {
    let run = await localDb.get<StoredDailyPracticeRun>('daily_practice_runs', plan.runId)
    if (!run) throw new Error(`Today run not found: ${plan.runId}`)
    const attempts = await localDb.findByIndex<DailyPracticeAttempt>('daily_practice_attempts', 'run_id', plan.runId)
    const pending = attempts.filter((attempt) => attempt.syncStatus !== 'synced' && attempt.runId === plan.runId && attempt.applyStatus === 'applied')
    const completedIds = run.attemptedItemIds.filter((id) => !run.unresolvedItemIds.includes(id))
    const savedWarmup = await this.persistTodayWarmup(plan, records, localWarmupRecordId)
    const liveTopic = plan.topicStats.find((item) => item.scheduledTodayCount > 0) ?? plan.topicStats[0]
    const topic = savedWarmup
      ? { topicId: savedWarmup.topicId, topicTitle: savedWarmup.topicTitle }
      : (liveTopic ? { topicId: liveTopic.topicId, topicTitle: liveTopic.topicTitle } : null)
    const payload = createTodayRunSyncPayload({
      run,
      attempts: pending,
      records: savedWarmup?.items ?? attributeWarmupRecords(plan.steps, records),
      topic,
      localWarmupRecordId,
      submissionStatus: 'synced',
      stats: {
        records: records.length,
        completed: completedIds.length,
      },
      includeAllRecords: true,
    })

    if (!run.activityMarked) {
      await practiceRepository.markTodayActivity(completedIds.length || records.length || 1, plan.date, plan.runId)
      run = { ...run, activityMarked: true, updatedAt: new Date().toISOString() }
      await localDb.put('daily_practice_runs', run)
    }

    // Completion is an optimistic local state transition.  It shares the same
    // coalesced entry as in-progress snapshots, so the server always receives
    // one newest version of the run and sign-out can wait for that one entry.
    await syncOutbox.enqueue({
      entityType: 'daily_practice',
      entityId: plan.runId,
      operation: 'update',
      payload,
    })
    await localDb.put('daily_practice_runs', {
      ...run,
      syncStatus: 'pending' as const,
      submissionStatus: 'synced' as const,
      updatedAt: new Date().toISOString(),
    })
  },
}
