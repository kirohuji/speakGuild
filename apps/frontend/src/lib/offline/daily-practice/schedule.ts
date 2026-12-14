/**
 * 排程上下文：范围（scope）+ 各包的练习索引（index）= 本次计划可用的全部候选题坐标。
 *
 * 取代旧的 resolvePracticeCandidateContext —— 旧版为了拿到候选题要把整包 UnitDetail
 * 的 pipeline 读出来再 buildCandidates（逐题 stableStringify + hash）。
 * 现在只读索引（持久化 + 内存缓存），排程只面对「坐标」，不碰题目内容。
 */
import type { PracticeCandidateRef } from './candidates'
import { getPracticeIndex, type PackPracticeIndex } from './practice-index'
import { resolvePracticeScope, type PracticePackSummary, type PracticeScope, type PracticeScopeKind } from './scope'

export interface PracticeContext {
  scope: PracticeScopeKind
  packs: PracticePackSummary[]
  packIds: string[]
  indexes: PackPracticeIndex[]
  /** 全部候选题（练习顺序），元素复用索引里的对象，不会重新分配 */
  refs: PracticeCandidateRef[]
  itemIds: Set<string>
  /** 仅在需要落盘计划的调用方才应用 */
  activePackFix: string | null
}

export async function resolvePracticeContext(
  scope: PracticeScopeKind,
  targetPackId: string | null | undefined,
  activePackId: string | null,
): Promise<PracticeContext> {
  const resolved: PracticeScope = await resolvePracticeScope(scope, targetPackId, activePackId)
  return loadPracticeContext(scope, resolved.packs, resolved.activePackFix)
}

/** 已知包列表（例如计划里的 units）时直接装配上下文，跳过范围解析。 */
export async function loadPracticeContext(
  scope: PracticeScopeKind,
  packs: PracticePackSummary[],
  activePackFix: string | null = null,
): Promise<PracticeContext> {
  const loaded = await Promise.all(packs.map(async (pack) => ({ pack, index: await getPracticeIndex(pack.id) })))
  // 索引缺失（包刚被卸载/投影损坏）的包视为不可练习，和旧版「读不出详情」同口径。
  const usable = loaded.filter((item): item is { pack: PracticePackSummary; index: PackPracticeIndex } => Boolean(item.index))
  const indexes = usable.map((item) => item.index)
  const refs = indexes.length === 1 ? indexes[0].refs : indexes.flatMap((index) => index.refs)
  return {
    scope,
    packs: usable.map((item) => item.pack),
    packIds: usable.map((item) => item.pack.id),
    indexes,
    refs,
    itemIds: indexes.length === 1
      ? new Set(indexes[0].refsById.keys())
      : new Set(refs.map((ref) => ref.itemId)),
    activePackFix,
  }
}
