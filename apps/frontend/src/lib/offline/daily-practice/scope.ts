/**
 * 今日任务的「范围」解析：哪些学习包参与本次计划。
 *
 * 纯读取：不改 active 指针、不读题目内容。需要修正 active 指针时通过
 * activePackFix 返回，由真正「构建并落盘计划」的调用方（buildTodayPlan）去写；
 * 角标、复习债、Tab 摘要等只读路径不会因为被调用而写库。
 * 唯一保留的写入是旧包缺少投影时的 ensurePackProjection（一次性迁移，单飞）。
 */
import { learningRepository } from '../learning.repository'
import { learningPackService } from '../learning-pack.service'
import { ensurePackProjection, readUnitSummary } from '../learning-pack-read-model'

export type PracticeScopeKind = 'single' | 'mixed'

/** 计划里替代整包 UnitDetail 的轻量摘要 */
export interface PracticePackSummary {
  id: string
  title: string
  coverImage?: string | null
}

export interface PracticeScope {
  scope: PracticeScopeKind
  packs: PracticePackSummary[]
  packIds: string[]
  /** 单包模式下 active 指针应当修正成的包；null 表示无需修正 */
  activePackFix: string | null
}

const inflight = new Map<string, Promise<PracticeScope>>()

/** 单个包是否可练习：已有（或能迁移出）投影，且不是剧情/NQTR 包，且有题。 */
export async function loadPracticePackSummary(unitId: string): Promise<PracticePackSummary | null> {
  let summary = await readUnitSummary(unitId)
  if (!summary) {
    if (!(await ensurePackProjection(unitId))) return null
    summary = await readUnitSummary(unitId)
  }
  if (!summary || summary.contentMode === 'story' || summary.contentMode === 'nqtr' || (summary.practiceItemCount ?? 0) === 0) return null
  return { id: unitId, title: summary.title ?? '', coverImage: summary.coverImage ?? null }
}

async function resolveScope(
  scope: PracticeScopeKind,
  targetPackId: string | null | undefined,
  activePackId: string | null,
): Promise<PracticeScope> {
  const empty: PracticeScope = { scope, packs: [], packIds: [], activePackFix: null }
  // Today 的候选题、计划和角标都来自同一份本地包快照；这里绝不为了显示临时请求后端。
  const myUnits = await learningRepository.getCachedMyUnits().catch(() => [])
  const packs = await learningPackService.listInstalled().catch(() => [])
  const installedIds = new Set(packs.filter((pack) => pack.status === 'installed').map((pack) => pack.packId))
  const enrolledIds = new Set(myUnits.map((unit) => unit.id))

  const toScope = (selected: Array<PracticePackSummary | null>, activePackFix: string | null): PracticeScope => {
    const loaded = selected.filter((pack): pack is PracticePackSummary => Boolean(pack))
    return { scope, packs: loaded, packIds: loaded.map((pack) => pack.id), activePackFix }
  }

  if (targetPackId) {
    if (!enrolledIds.has(targetPackId) || !installedIds.has(targetPackId)) return empty
    return toScope([await loadPracticePackSummary(targetPackId)], null)
  }

  const eligibleIds = myUnits.map((unit) => unit.id).filter((id) => installedIds.has(id))
  if (eligibleIds.length === 0) return empty

  const summaries = await Promise.all(eligibleIds.map(async (id) => ({ id, summary: await readUnitSummary(id) })))
  const readyIds = summaries
    .filter((item) => item.summary && item.summary.contentMode !== 'story' && item.summary.contentMode !== 'nqtr' && (item.summary.practiceItemCount ?? 0) > 0)
    .map((item) => item.id)
  for (const item of summaries) {
    if (!item.summary) void ensurePackProjection(item.id).catch(() => {})
  }

  const selectedPackIds = readyIds.length === 0
    ? [eligibleIds.includes(activePackId ?? '') ? activePackId! : eligibleIds[0]]
    : scope === 'mixed'
      ? readyIds
      : [readyIds.includes(activePackId ?? '') ? activePackId! : readyIds[0]].filter(Boolean)

  const activePackFix = scope === 'single' && selectedPackIds[0] && selectedPackIds[0] !== activePackId
    ? selectedPackIds[0]
    : null
  return toScope(await Promise.all(selectedPackIds.map((id) => loadPracticePackSummary(id))), activePackFix)
}

/** 并发的相同请求共用一次解析（Tab 点击、角标、同步回调常常同时到达）。 */
export function resolvePracticeScope(
  scope: PracticeScopeKind,
  targetPackId: string | null | undefined,
  activePackId: string | null,
): Promise<PracticeScope> {
  const key = `${scope}|${targetPackId ?? ''}|${targetPackId ? '' : activePackId ?? ''}`
  const running = inflight.get(key)
  if (running) return running
  const task = resolveScope(scope, targetPackId, activePackId).finally(() => inflight.delete(key))
  inflight.set(key, task)
  return task
}
