/**
 * 物化：把已经排好的「题目坐标」变成界面要用的完整题目（含 item/prompt 内容）。
 *
 * 只读取被排进今日队列的那几道题所在话题的 pipeline 行（每话题一次主键读取），
 * 不再为了显示十几道题去枚举整包上千道题。
 * 每道题都会用 itemId 回验：坐标指向的内容被改写（索引过期）时不会展示错位的题，
 * 而是报告 staleUnitIds，由调用方作废索引后重试。
 */
import type { DailyPracticeProgress, DailyPracticeStatus, ScheduledDailyPracticeItem } from '../daily-practice.repository'
import { readTopicPipeline } from '../learning-pack-read-model'
import { describePracticeCandidate, locatePracticePrompt, type PracticeCandidateRef } from './candidates'
import type { PracticeContext } from './schedule'

export interface ScheduledRef {
  ref: PracticeCandidateRef
  progress: DailyPracticeProgress
  status: DailyPracticeStatus
}

export interface MaterializeResult {
  steps: ScheduledDailyPracticeItem[]
  /** 回验失败的包：其索引已经过期 */
  staleUnitIds: string[]
}

export async function materializeSteps(context: PracticeContext, scheduled: ScheduledRef[]): Promise<MaterializeResult> {
  if (scheduled.length === 0) return { steps: [], staleUnitIds: [] }
  const packTitleById = new Map(context.packs.map((pack) => [pack.id, pack.title]))
  const topicTitleById = new Map<string, string>()
  for (const index of context.indexes) {
    for (const topic of index.topics) topicTitleById.set(topic.topicId, topic.title)
  }

  const topicIds = [...new Set(scheduled.map((item) => item.ref.topicId))]
  const pipelines = new Map<string, any>()
  await Promise.all(topicIds.map(async (topicId) => {
    pipelines.set(topicId, (await readTopicPipeline(topicId))?.metadata ?? {})
  }))

  const stale = new Set<string>()
  const steps: ScheduledDailyPracticeItem[] = []
  for (const { ref, progress, status } of scheduled) {
    const source = locatePracticePrompt(ref.packId, pipelines.get(ref.topicId), ref)
    if (!source) {
      stale.add(ref.packId)
      continue
    }
    const display = describePracticeCandidate(source)
    steps.push({
      itemId: ref.itemId,
      packId: ref.packId,
      packTitle: packTitleById.get(ref.packId) ?? '',
      topicId: ref.topicId,
      topicTitle: topicTitleById.get(ref.topicId) ?? '',
      type: ref.type,
      item: source.item,
      prompt: source.prompt,
      promptIndex: ref.promptIndex,
      ...(ref.patternIndex != null ? { patternIndex: ref.patternIndex, pattern: source.pattern } : {}),
      ...display,
      progress,
      scheduleStatus: status,
    })
  }
  return { steps, staleUnitIds: [...stale] }
}
