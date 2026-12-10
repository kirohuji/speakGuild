import { create } from 'zustand'
import {
  dailyPracticeRepository,
  type DailyPracticePlan,
  type DailyPracticePlanMode,
  type ScheduledDailyPracticeItem,
} from '@/lib/offline/daily-practice.repository'
import { useWarmupSessionStore, type WarmupRecordEntry } from '@/stores/warmup-session.store'
import { refreshLearningBadgeFromTodayRun } from '@/lib/native/learning-reminder'
import { syncOutbox } from '@/lib/offline/sync-outbox'
import {
  deriveTodayPractice,
  serializeTodayRunFacts,
  toInitialSrsRating,
  toPracticeRemediationSrsRating,
  useTodayPracticeStore,
  type AssistanceLevel,
  type AttemptOutcome,
  type StoredTodayRunFacts,
} from '@/stores/today-practice.store'

interface DailyPracticeState {
  plan: DailyPracticePlan | null
  /** 每个模式（今日复习/今日练习）已构建的计划缓存，切换时直接复用，避免重复构建 */
  plansByMode: Record<string, DailyPracticePlan>
  loading: boolean
  error: string | null
  submitting: boolean
  loadToday: (targetPackId?: string | null, targetDate?: string | null, mode?: DailyPracticePlanMode, forceNew?: boolean) => Promise<void>
  recordAttempt: (step: ScheduledDailyPracticeItem, outcome: AttemptOutcome, assistance: AssistanceLevel) => Promise<void>
  recordRehearsalAttempt: (stepId: string, outcome: AttemptOutcome, assistance: AssistanceLevel) => Promise<void>
  openMainSession: (startStepId?: string | null, options?: { stepIds?: string[]; includeAttempted?: boolean }) => void
  startMistakeRetry: () => void
  setCurrentStep: (stepId: string | null) => void
  closeSession: () => void
  syncRunSnapshot: (records?: WarmupRecordEntry[], localWarmupRecordId?: string | null) => Promise<void>
  submitToday: (records: WarmupRecordEntry[], localWarmupRecordId?: string | null) => Promise<void>
  reshuffle: (targetPackId?: string | null, targetDate?: string | null, mode?: DailyPracticePlanMode) => Promise<void>
  /** 清空计划缓存，下次 loadToday 会基于最新本地数据重建。 */
  invalidatePlans: () => void
  /** 本地 run 是否已被服务端同步改写（与当前页面状态不一致）。 */
  checkRunChangedLocally: () => Promise<boolean>
  /** 等待当前答题落库与 outbox 快照完成，供手动同步建立单次传输边界。 */
  waitForPendingWrites: () => Promise<void>
  reset: () => void
}

let attemptChain: Promise<void> = Promise.resolve()

function emptyFacts(plan: DailyPracticePlan): StoredTodayRunFacts {
  return {
    id: plan.runId,
    mode: plan.mode,
    scheduledItemIds: [...plan.scheduledItemIds],
    attemptedItemIds: [],
    unresolvedItemIds: [],
    srsAppliedItemIds: [],
    initialRecallResults: {},
    continuationResults: {},
    remediationResults: {},
    attemptHistory: [],
    submissionStatus: 'idle',
    roundKind: 'main',
    sessionStepIds: [],
    currentStepId: null,
  }
}

async function persistCurrentFacts() {
  const facts = serializeTodayRunFacts(useTodayPracticeStore.getState())
  if (facts) await dailyPracticeRepository.persistRunFacts(facts)
}

function planCacheKey(mode: DailyPracticePlanMode, targetDate?: string | null, targetPackId?: string | null) {
  return `${mode}:${targetDate ?? ''}:${targetPackId ?? ''}`
}

/** 将已持久化的 plan + run facts 装载进今日状态机；该过程必须只读。 */
async function hydratePlanIntoStore(plan: DailyPracticePlan) {
  const facts = await dailyPracticeRepository.getRunFacts(plan.runId).catch(() => null)
  useTodayPracticeStore.getState().dispatch({ type: 'RUN_LOADED', run: facts ?? emptyFacts(plan) })
  return plan
}

export const useDailyPracticeStore = create<DailyPracticeState>((set, get) => ({
  plan: null,
  plansByMode: {},
  loading: false,
  error: null,
  submitting: false,

  async loadToday(targetPackId, targetDate, mode = 'practice', forceNew = false) {
    set({ loading: true, error: null })
    try {
      // 未显式指定学习包时，由“当前激活学习包”决定构建内容 → 把它纳入缓存
      // 维度。这样在学习计划页切换学习包后，下次 loadToday 的缓存 key 自然
      // 变化并重建，而不是复用旧学习包的计划；切 Tab（同包）仍命中缓存。
      const resolvedPackId = targetPackId
        ?? await dailyPracticeRepository.getActivePracticePackId().catch(() => null)
      const cacheKey = planCacheKey(mode, targetDate, resolvedPackId)
      const cachedPlan = get().plansByMode[cacheKey]
      // 切换「今日复习 ↔ 今日练习」时，目标模式的 plan 通常已经构建过。只要
      // 本地 run 还在，就直接复用缓存：完全跳过 buildTodayPlan（不再请求
      // 服务端、也就没有旧快照覆盖本地数据的风险），从本地 facts 恢复进度。
      // 空队列不能长期作为缓存真相：同步、跨设备答题或到达新的到期日后，
      // 它可能已变成有待复习题的队列。非空队列仍正常复用，避免切 Tab 重建。
      if (cachedPlan && !forceNew && cachedPlan.scheduledItemIds.length > 0) {
        const activeRunId = await dailyPracticeRepository
          .getActiveRunId(mode, targetDate, resolvedPackId)
          .catch(() => null)
        // After a cross-device pull the pointer may move to another clientRunId.
        // Reusing the stale in-memory plan would hide the synced progress.
        if (!activeRunId || activeRunId === cachedPlan.runId) {
          const cachedFacts = await dailyPracticeRepository.getRunFacts(cachedPlan.runId).catch(() => null)
          if (cachedFacts) {
            const hydrated = await hydratePlanIntoStore(cachedPlan)
            set({ plan: hydrated, plansByMode: { ...get().plansByMode, [cacheKey]: hydrated }, loading: false })
            return
          }
        }
      }
      // 离线优先：构建计划纯本地；本地上传 / 服务端拉取统一由同步机制
      // （手动同步按钮 / 自动同步 / 登录同步）负责。
      const plan = await dailyPracticeRepository.buildTodayPlan(targetPackId, targetDate, mode, { forceNew })
      const hydrated = await hydratePlanIntoStore(plan)
      set({ plan: hydrated, plansByMode: { ...get().plansByMode, [cacheKey]: hydrated }, loading: false })
    } catch (error: any) {
      set({ error: error?.message || '加载失败', loading: false, plan: null })
    }
  },

  async recordAttempt(step, outcome, assistance) {
    // Capture and transition synchronously.  The card callback may be followed
    // immediately by a tab switch, which replaces the global Today store with
    // the other mode's run.  Queuing the transition itself made a successful
    // mistake retry look green briefly but persist to no run at all.
    const planAtAttempt = get().plan
    const before = useTodayPracticeStore.getState()
    if (!planAtAttempt || !before.runId || before.runId !== planAtAttempt.runId) return
    const dispatch = before.dispatch
    if (before.roundKind === 'mistakeRetry') {
      dispatch({ type: 'RETRY_CYCLE_ATTEMPT', stepId: step.itemId, outcome, assistance })
    } else if (before.initialRecallResults[step.itemId]) {
      dispatch({ type: 'CONTINUATION_ATTEMPT', stepId: step.itemId, outcome, assistance })
    } else {
      dispatch({ type: 'INITIAL_RECALL_ATTEMPT', stepId: step.itemId, outcome, assistance })
    }

    let after = useTodayPracticeStore.getState()
    const factsAtAttempt = serializeTodayRunFacts(after)
    const recordsAtAttempt = useWarmupSessionStore.getState().records
    if (!factsAtAttempt || factsAtAttempt.id !== planAtAttempt.runId) return
    attemptChain = attemptChain.catch(() => undefined).then(async () => {
      await dailyPracticeRepository.persistRunFacts(factsAtAttempt, { plan: planAtAttempt, records: recordsAtAttempt })

      const initial = after.initialRecallResults[step.itemId]
      const remediation = after.remediationResults[step.itemId]
      const rating = initial ? toInitialSrsRating(after.mode, initial) : null
      const recoverableRating = rating ?? (after.mode === 'practice' && remediation?.resolved ? toPracticeRemediationSrsRating(remediation) : null)

      if (recoverableRating && !after.srsAppliedIds.has(step.itemId)) {
        await dailyPracticeRepository.applySrsRatingOnce({
          runId: planAtAttempt.runId, step, rating: recoverableRating, targetDate: planAtAttempt.date,
        })
        const persistedAfterSrs = {
          ...factsAtAttempt,
          srsAppliedItemIds: [...new Set([...factsAtAttempt.srsAppliedItemIds, step.itemId])],
        }
        await dailyPracticeRepository.persistRunFacts(persistedAfterSrs)

        // Only update the visible state when this exact run is still active.
        if (useTodayPracticeStore.getState().runId === planAtAttempt.runId) {
          dispatch({ type: 'SRS_APPLIED', stepId: step.itemId })
          after = useTodayPracticeStore.getState()
        }
        const refreshedPlan = await dailyPracticeRepository.refreshPlanProgress(planAtAttempt)
        set((state) => {
          if (state.plan?.runId !== planAtAttempt.runId) return state
          const plansByMode = Object.fromEntries(
            Object.entries(state.plansByMode).map(([key, cached]) => [
              key,
              cached.runId === planAtAttempt.runId ? refreshedPlan : cached,
            ]),
          )
          return { plan: refreshedPlan, plansByMode }
        })
        // My Learning reads the same SQLite progress projection. Refresh its
        // Zustand cache immediately without making a network request.
        const { useLearningStore } = await import('./learning.store')
        await useLearningStore.getState().fetchMyLearning(true)
      }
      void refreshLearningBadgeFromTodayRun().catch(() => undefined)
      await dailyPracticeRepository.syncRunSnapshot(planAtAttempt.runId).catch(() => undefined)
    })
    return attemptChain
  },

  async recordRehearsalAttempt(stepId, outcome, assistance) {
    useTodayPracticeStore.getState().dispatch({ type: 'REHEARSAL_ATTEMPT', stepId, outcome, assistance })
    await persistCurrentFacts().catch(() => undefined)
  },

  openMainSession(startStepId, options) {
    const state = useTodayPracticeStore.getState()
    const scopedIds = options?.stepIds ?? state.roundStepIds
    const candidates = scopedIds.filter((id) => !state.attemptedIds.has(id))
    const stepIds = options?.includeAttempted ? [...scopedIds] : (candidates.length > 0 ? candidates : [...scopedIds])
    const first = startStepId && stepIds.includes(startStepId) ? startStepId : (stepIds[0] ?? null)
    state.dispatch({ type: 'MAIN_SESSION_OPENED', stepIds, startStepId: first })
    void persistCurrentFacts().catch(() => undefined)
  },

  startMistakeRetry() {
    const state = useTodayPracticeStore.getState()
    state.dispatch({ type: 'MISTAKE_RETRY_STARTED' })
    void persistCurrentFacts().catch(() => undefined)
  },

  setCurrentStep(stepId) {
    useTodayPracticeStore.getState().dispatch({ type: 'CURRENT_STEP_SET', stepId })
    void persistCurrentFacts().catch(() => undefined)
  },

  closeSession() {
    useTodayPracticeStore.getState().dispatch({ type: 'SESSION_CLOSED' })
    void persistCurrentFacts().catch(() => undefined)
  },

  async syncRunSnapshot(records = [], localWarmupRecordId?: string | null) {
    const plan = get().plan
    if (!plan) return
    if (records.length > 0) {
      await dailyPracticeRepository.persistTodayWarmup(plan, records, localWarmupRecordId ?? `today-warmup:${plan.runId}`)
    }
    await dailyPracticeRepository.syncRunSnapshot(plan.runId)
  },

  async submitToday(records, localWarmupRecordId) {
    const plan = get().plan
    if (!plan) return
    const machine = useTodayPracticeStore.getState()
    if (!deriveTodayPractice(machine).allAttempted && machine.roundKind === 'main') return
    machine.dispatch({ type: 'SUBMISSION_STARTED' })
    set({ submitting: true })
    await persistCurrentFacts()
    try {
      await dailyPracticeRepository.completeRun(plan, records, localWarmupRecordId)
      useTodayPracticeStore.getState().dispatch({ type: 'SUBMISSION_SYNCED' })
      await persistCurrentFacts()
    } catch (error) {
      useTodayPracticeStore.getState().dispatch({ type: 'SUBMISSION_FAILED' })
      await persistCurrentFacts().catch(() => undefined)
      throw error
    } finally {
      set({ submitting: false })
    }
  },

  async reshuffle(targetPackId, targetDate, mode) {
    await get().loadToday(targetPackId, targetDate, mode, true)
  },

  invalidatePlans() {
    // A pack can be quit/uninstalled while Today is open. Keeping `plan` here
    // lets the page's reuse guard render that removed pack until navigation.
    useTodayPracticeStore.getState().reset()
    set({ plan: null, plansByMode: {} })
  },

  async checkRunChangedLocally() {
    const plan = get().plan
    if (!plan) return false
    const current = serializeTodayRunFacts(useTodayPracticeStore.getState())
    if (!current || current.id !== plan.runId) return false
    // 当前设备还有未上传的快照，或正处在本地状态迁移（答题 / 提交）时，
    // 远端回包只能作为后续同步的候选，绝不能打断练习或提示用户刷新。
    // 这也避免了“自己的快照刚上传、服务端又回拉”造成的假更新。
    if (current.submissionStatus === 'dirty' || current.submissionStatus === 'submitting') return false
    const pending = await syncOutbox.listPending().catch(() => [])
    if (pending.some((item) => item.entityType === 'daily_practice' && item.entityId === plan.runId)) return false
    const local = await dailyPracticeRepository.getRunFacts(plan.runId).catch(() => null)
    if (!local || local.id !== current.id) return false
    // All run id arrays are sets.  Transport/database ordering is not a
    // user-visible change and must never reset the page's current position.
    const sameArray = (a: string[] = [], b: string[] = []) => {
      const left = new Set(a)
      const right = new Set(b)
      return left.size === right.size && [...left].every((item) => right.has(item))
    }
    const sameValue = (a: unknown, b: unknown): boolean => {
      if (Object.is(a, b)) return true
      if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false
      if (Array.isArray(a) || Array.isArray(b)) {
        return Array.isArray(a) && Array.isArray(b)
          && a.length === b.length
          && a.every((item, index) => sameValue(item, b[index]))
      }
      const aRecord = a as Record<string, unknown>
      const bRecord = b as Record<string, unknown>
      const aKeys = Object.keys(aRecord).sort()
      const bKeys = Object.keys(bRecord).sort()
      return sameArray(aKeys, bKeys) && aKeys.every((key) => sameValue(aRecord[key], bRecord[key]))
    }
    // 本地答题会同时更新 store 与本地 run（一致）；同步 pull 只改写本地 run
    // （restoreRemoteDailyPracticeRun），两者不一致即说明服务端带来了更新。
    return !(
      sameArray(local.scheduledItemIds, current.scheduledItemIds)
      && sameArray(local.attemptedItemIds, current.attemptedItemIds)
      && sameArray(local.unresolvedItemIds, current.unresolvedItemIds)
      && sameArray(local.srsAppliedItemIds, current.srsAppliedItemIds)
      && local.submissionStatus === current.submissionStatus
      && sameValue(local.initialRecallResults, current.initialRecallResults)
      && sameValue(local.continuationResults, current.continuationResults)
      && sameValue(local.remediationResults, current.remediationResults)
      && sameValue(local.attemptHistory, current.attemptHistory)
    )
  },

  async waitForPendingWrites() {
    await attemptChain
  },

  reset() {
    useTodayPracticeStore.getState().reset()
    set({ plan: null, plansByMode: {}, loading: false, error: null, submitting: false })
  },
}))
