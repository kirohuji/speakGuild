/**
 * 话题统计：基于「索引 + 进度」的单次遍历，以及答题后的增量补丁。
 *
 * 旧实现对每个话题都 candidates.filter(topicId)（O(话题数 × 题数)），
 * 每次答题后还会重新枚举整包内容。这里：
 *   - buildTopicStats  每道题只被访问一次；
 *   - applyProgressToPlan  答一道题只改它所在话题的计数，O(该话题的排程题数)。
 * 两者对同一份输入必须给出相同结果（由对拍测试保证）。
 */
import type {
  DailyPracticePlan,
  DailyPracticeProgress,
  DailyPracticeStatus,
  TopicDailyPracticeStats,
} from '../daily-practice.repository'
import type { PackPracticeIndex } from './practice-index'
import type { PracticePackSummary } from './scope'

interface ScheduledLike {
  topicId: string
  scheduleStatus: DailyPracticeStatus
}

function isDoneToday(progress: DailyPracticeProgress | undefined, date: string) {
  return progress?.lastPracticedAt?.slice(0, 10) === date
}

function isMastered(progress: DailyPracticeProgress | undefined) {
  return progress?.status === 'mastered'
}

function isPracticed(progress: DailyPracticeProgress | undefined) {
  return (progress?.bestScoreRank ?? 0) >= 2
}

export function topicStatus(params: {
  scheduled: ScheduledLike[]
  masteredCount: number
  total: number
}): { status: DailyPracticeStatus; overdueCount: number; todayReviewCount: number; todayNewCount: number } {
  let overdueCount = 0
  let todayReviewCount = 0
  let todayNewCount = 0
  let allDone = params.scheduled.length > 0
  for (const step of params.scheduled) {
    if (step.scheduleStatus === 'overdue') overdueCount += 1
    else if (step.scheduleStatus === 'review') todayReviewCount += 1
    else if (step.scheduleStatus === 'new') todayNewCount += 1
    if (step.scheduleStatus !== 'done') allDone = false
  }
  const status: DailyPracticeStatus = overdueCount > 0
    ? 'overdue'
    : allDone
      ? 'done'
      : todayReviewCount > 0
        ? 'review'
        : todayNewCount > 0
          ? 'new'
          : params.masteredCount > 0 && params.masteredCount === params.total
            ? 'mastered'
            : 'new'
  return { status, overdueCount, todayReviewCount, todayNewCount }
}

function warmupProgress(practicedCount: number, total: number) {
  return total > 0 ? Math.min(100, Math.round((practicedCount / total) * 100)) : 0
}

export function buildTopicStats(
  context: { packs: PracticePackSummary[]; indexes: PackPracticeIndex[] },
  progressMap: Map<string, DailyPracticeProgress>,
  scheduled: ScheduledLike[],
  date: string,
): TopicDailyPracticeStats[] {
  const scheduledByTopic = new Map<string, ScheduledLike[]>()
  for (const step of scheduled) {
    const list = scheduledByTopic.get(step.topicId)
    if (list) list.push(step)
    else scheduledByTopic.set(step.topicId, [step])
  }
  const packTitleById = new Map(context.packs.map((pack) => [pack.id, pack.title]))
  const stats: TopicDailyPracticeStats[] = []
  for (const index of context.indexes) {
    for (const topic of index.topics) {
      let doneTodayCount = 0
      let masteredCount = 0
      let practicedCount = 0
      for (const ref of topic.refs) {
        const progress = progressMap.get(ref.itemId)
        if (!progress) continue
        if (isDoneToday(progress, date)) doneTodayCount += 1
        if (isMastered(progress)) masteredCount += 1
        if (isPracticed(progress)) practicedCount += 1
      }
      const total = topic.refs.length
      const scheduledSteps = scheduledByTopic.get(topic.topicId) ?? []
      const { status, overdueCount, todayReviewCount, todayNewCount } = topicStatus({ scheduled: scheduledSteps, masteredCount, total })
      stats.push({
        topicId: topic.topicId,
        topicTitle: topic.title,
        packId: index.unitId,
        packTitle: packTitleById.get(index.unitId) ?? '',
        activeChunksCount: topic.chunkCount,
        vocabCount: topic.vocabCount,
        chunkCount: topic.chunkCount,
        patternCount: topic.patternCount,
        suggestedDurationSec: topic.suggestedDurationSec,
        difficulty: topic.difficulty,
        totalCount: total,
        todayNewCount,
        todayReviewCount,
        overdueCount,
        doneTodayCount,
        scheduledTodayCount: scheduledSteps.length,
        masteredCount,
        practicedCount,
        topicWarmupProgress: warmupProgress(practicedCount, total),
        status,
      })
    }
  }
  return stats
}

/**
 * 答完一道题后的增量补丁：只替换对应 step 的进度/状态，并按「新旧进度之差」
 * 修正它所在话题的累计计数。找不到该 step（例如计划已被替换）时返回 null，
 * 由调用方退回完整重算。
 */
export function applyProgressToPlan(
  plan: DailyPracticePlan,
  progress: DailyPracticeProgress,
  scheduleStatusOf: (progress: DailyPracticeProgress, date: string) => DailyPracticeStatus,
): DailyPracticePlan | null {
  const stepIndex = plan.steps.findIndex((step) => step.itemId === progress.itemId)
  if (stepIndex < 0) return null
  const previous = plan.steps[stepIndex].progress
  const steps = plan.steps.slice()
  steps[stepIndex] = { ...steps[stepIndex], progress, scheduleStatus: scheduleStatusOf(progress, plan.date) }

  const topicId = steps[stepIndex].topicId
  const topicStats = plan.topicStats.map((stat) => {
    if (stat.topicId !== topicId) return stat
    const doneTodayCount = stat.doneTodayCount + Number(isDoneToday(progress, plan.date)) - Number(isDoneToday(previous, plan.date))
    const masteredCount = stat.masteredCount + Number(isMastered(progress)) - Number(isMastered(previous))
    const practicedCount = stat.practicedCount + Number(isPracticed(progress)) - Number(isPracticed(previous))
    const scheduledSteps = steps.filter((step) => step.topicId === topicId)
    const { status, overdueCount, todayReviewCount, todayNewCount } = topicStatus({ scheduled: scheduledSteps, masteredCount, total: stat.totalCount })
    return {
      ...stat,
      doneTodayCount,
      masteredCount,
      practicedCount,
      overdueCount,
      todayReviewCount,
      todayNewCount,
      scheduledTodayCount: scheduledSteps.length,
      topicWarmupProgress: warmupProgress(practicedCount, stat.totalCount),
      status,
    }
  })
  return { ...plan, steps, topicStats }
}
