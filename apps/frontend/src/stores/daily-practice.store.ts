import { create } from 'zustand'
import {
  dailyPracticeRepository,
  type DailyPracticePlan,
  type DailyPracticePlanMode,
  type ScheduledDailyPracticeItem,
} from '@/lib/offline/daily-practice.repository'
import { getPersistableWarmupRecords, useWarmupSessionStore, type WarmupRecordEntry } from '@/stores/warmup-session.store'
import { refreshLearningBadgeFromTodayRun } from '@/lib/native/learning-reminder'
import { syncOutbox } from '@/lib/offline/sync-outbox'
import { localDateKey } from '@/lib/date/calendar-date'
import { useOfflineSyncStore } from '@/stores/offline-sync.store'
import {
  captureTodayPracticeSnapshot,
  deriveTodayPractice,
  initialTodayPracticeState,
  restoreTodayPracticeSnapshot,
  serializeTodayRunFacts,
  todayPracticeReducer,
  toInitialSrsRating,
  toPracticeRemediationSrsRating,
  useTodayPracticeStore,
  type AssistanceLevel,
  type AttemptOutcome,
  type StoredTodayRunFacts,
  type TodayPracticeState,
} from '@/stores/today-practice.store'

interface DailyPracticeState {
  plan: DailyPracticePlan | null
  /** 每个模式（今日复习/今日练习）已构建的计划缓存，切换时直接复用，避免重复构建 */
  plansByMode: Record<string, DailyPracticePlan>
  loading: boolean
  error: string | null
  submitting: boolean
  /** 后台校验发现缓存失效并重建时递增，页面据此重新恢复热身会话。 */
  reloadEpoch: number
  loadToday: (targetPackId?: string | null, targetDate?: string | null, mode?: DailyPracticePlanMode, forceNew?: boolean) => Promise<DailyPracticePlan | null>
  /**
   * 同步切换到已缓存的计划（含状态机 / 热身会话内存快照），命中返回该 plan，
   * 未命中返回 null（调用方回退到 loadToday）。命中后在后台做轻量校验。
   */
  activateCachedPlan: (targetPackId: string | null, targetDate: string | null, mode: DailyPracticePlanMode, forceNew?: boolean) => DailyPracticePlan | null
  /**
   * 空闲时后台构建另一个模式的计划并放进缓存（不触碰当前计划与状态机），
   * 用户点 Tab 时即可同步激活。失败或被同步/失效打断都会静默丢弃。
   */
  prewarmMode: (targetPackId: string | null, targetDate: string | null, mode: DailyPracticePlanMode) => Promise<void>
  recordAttempt: (step: ScheduledDailyPracticeItem, outcome: AttemptOutcome, assistance: AssistanceLevel) => Promise<void>
  recordRehearsalAttempt: (stepId: string, outcome: AttemptOutcome, assistance: AssistanceLevel) => Promise<void>
  openMainSession: (startStepId?: string | null, options?: { stepIds?: string[]; includeAttempted?: boolean }) => void
  startMistakeRetry: () => void
  setCurrentStep: (stepId: string | null) => void
  closeSession: () => void
  syncRunSnapshot: (records?: WarmupRecordEntry[], localWarmupRecordId?: string | null) => Promise<void>
  submitToday: (records: WarmupRecordEntry[], localWarmupRecordId?: string | null) => Promise<void>
  reshuffle: (targetPackId?: string | null, targetDate?: string | null, mode?: DailyPracticePlanMode) => Promise<void>
  /**
   * 软失效：丢弃内存 mode 缓存与快照戳，保留当前 plan 给 UI。
   * 用于同步后重建，避免全屏「正在拉取学习计划」。
   */
  invalidatePlanCaches: () => void
  /** 硬失效：清空当前 plan 与缓存（退包 / 卸载 / 重学）。 */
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

/** 离开某个计划前暂存其状态机与热身会话（内存），切回时可同步还原。 */
interface RunSnapshot {
  machine: TodayPracticeState
  warmup: Pick<ReturnType<typeof useWarmupSessionStore.getState>, 'stepStates' | 'records' | 'attemptHistory' | 'decompositionProgress'>
}
const runSnapshots = new Map<string, RunSnapshot>()
/** 空队列计划只在「同步状态戳」未变时才可复用；同步后再次进入会重建。 */
const emptyPlanStamps = new Map<string, string>()
/** 最近一次解析出的当前学习包（undefined = 尚未解析过）。 */
let lastResolvedPackId: string | null | undefined

function syncStamp() {
  const sync = useOfflineSyncStore.getState()
  return `${sync.lastSyncedAt ?? ''}|${sync.lastPulledDailyPracticeRunIds.join(',')}`
}

function stashActiveRun(plan: DailyPracticePlan | null) {
  if (!plan) return
  const machine = useTodayPracticeStore.getState()
  if (machine.runId !== plan.runId) return
  const warmup = useWarmupSessionStore.getState()
  runSnapshots.set(plan.runId, {
    machine: captureTodayPracticeSnapshot(machine),
    warmup: { stepStates: warmup.stepStates, records: warmup.records, attemptHistory: warmup.attemptHistory, decompositionProgress: warmup.decompositionProgress },
  })
}

/** 正在后台预热的缓存 key；loadToday 遇到同 key 会先等它，避免并发重复建 run。 */
const prewarming = new Map<string, Promise<void>>()
/** 缓存世代：invalidatePlans / reset 后到达的预热结果必须丢弃。 */
let cacheGeneration = 0

function clearRunCaches() {
  runSnapshots.clear()
  emptyPlanStamps.clear()
  lastResolvedPackId = undefined
  cacheGeneration += 1
}

export const useDailyPracticeStore = create<DailyPracticeState>((set, get) => ({
  plan: null,
  plansByMode: {},
  loading: false,
  error: null,
  submitting: false,
  reloadEpoch: 0,

  activateCachedPlan(targetPackId, targetDate, mode, forceNew = false) {
    stashActiveRun(get().plan)
    if (forceNew || lastResolvedPackId === undefined) return null
    const packId = targetPackId ?? lastResolvedPackId
    const key = planCacheKey(mode, targetDate, packId)
    const cached = get().plansByMode[key]
    if (!cached) return null
    if (cached.date !== (targetDate || localDateKey())) return null
    if (cached.scheduledItemIds.length === 0 && emptyPlanStamps.get(key) !== syncStamp()) return null
    const snapshot = runSnapshots.get(cached.runId)
    if (!snapshot) return null

    restoreTodayPracticeSnapshot(snapshot.machine)
    useWarmupSessionStore.setState({ ...snapshot.warmup })
    set({ plan: cached, loading: false, error: null })

    // 后台轻量校验：学习包 / activeRunId / 本地事实是否与缓存一致；不一致才丢弃缓存重建。
    void (async () => {
      const stillActive = () => get().plan?.runId === cached.runId
      const dropAndReload = async () => {
        runSnapshots.delete(cached.runId)
        emptyPlanStamps.delete(key)
        const { [key]: _dropped, ...rest } = get().plansByMode
        set((state) => ({ plansByMode: rest, reloadEpoch: state.reloadEpoch + 1 }))
        useWarmupSessionStore.getState().clearSession()
        await get().loadToday(targetPackId, targetDate, mode)
      }
      try {
        const resolvedPackId = targetPackId
          ?? await dailyPracticeRepository.getActivePracticePackId().catch(() => null)
        if (!stillActive()) return
        if (resolvedPackId !== packId) { await dropAndReload(); return }
        const activeRunId = await dailyPracticeRepository.getActiveRunId(mode, targetDate, resolvedPackId).catch(() => null)
        if (!stillActive()) return
        if (activeRunId && activeRunId !== cached.runId) { await dropAndReload(); return }
        if (await get().checkRunChangedLocally()) {
          if (!stillActive()) return
          await dropAndReload()
        }
      } catch (error) {
        console.warn('[daily-practice] cached plan validation failed:', error)
      }
    })()
    return cached
  },

  prewarmMode(targetPackId, targetDate, mode) {
    const task = (async () => {
      // 优先用已解析的当前包，让登记 in-flight 的动作同步完成（loadToday 不会错过它）。
      const resolvedPackId = targetPackId
        ?? (lastResolvedPackId !== undefined ? lastResolvedPackId : await dailyPracticeRepository.getActivePracticePackId().catch(() => null))
      const key = planCacheKey(mode, targetDate, resolvedPackId)
      if (get().plansByMode[key]) return
      const running = prewarming.get(key)
      if (running) return running
      const generation = cacheGeneration
      const stampBefore = syncStamp()
      const job = (async () => {
        const plan = await dailyPracticeRepository.buildTodayPlan(targetPackId, targetDate, mode)
        const facts = await dailyPracticeRepository.getRunFacts(plan.runId).catch(() => null)
        // 同步或失效发生在构建期间，或别人已经填好缓存：丢弃，绝不覆盖更新的数据。
        if (generation !== cacheGeneration || syncStamp() !== stampBefore || get().plansByMode[key]) return
        // 只预热「尚未作答」的 run：这样空的热身会话快照就是准确的；
        // 已有作答的 run 走正常 loadToday（从落盘记录恢复热身会话）。
        if (facts && (facts.attemptedItemIds.length > 0 || facts.sessionStepIds.length > 0)) return
        const machine = todayPracticeReducer(initialTodayPracticeState, { type: 'RUN_LOADED', run: facts ?? emptyFacts(plan) })
        runSnapshots.set(plan.runId, { machine, warmup: { stepStates: {}, records: [], attemptHistory: [], decompositionProgress: {} } })
        if (plan.scheduledItemIds.length === 0) emptyPlanStamps.set(key, stampBefore)
        set((state) => ({ plansByMode: { ...state.plansByMode, [key]: plan } }))
      })().finally(() => prewarming.delete(key))
      prewarming.set(key, job)
      return job
    })()
    return task.catch((error) => console.warn('[daily-practice] prewarm failed:', error))
  },

  async loadToday(targetPackId, targetDate, mode = 'practice', forceNew = false) {
    if (useOfflineSyncStore.getState().packProgressRestorePending) {
      set({ loading: true, error: null })
      return get().plan
    }
    stashActiveRun(get().plan)
    set({ loading: true, error: null })
    try {
      // 未显式指定学习包时，由“当前激活学习包”决定构建内容 → 把它纳入缓存
      // 维度。这样在学习计划页切换学习包后，下次 loadToday 的缓存 key 自然
      // 变化并重建，而不是复用旧学习包的计划；切 Tab（同包）仍命中缓存。
      const stampBeforeBuild = syncStamp()
      const resolvedPackId = targetPackId
        ?? await dailyPracticeRepository.getActivePracticePackId().catch(() => null)
      lastResolvedPackId = resolvedPackId
      const cacheKey = planCacheKey(mode, targetDate, resolvedPackId)
      // 同一目标正在后台预热：等它完成再决定复用还是重建，避免两次并发构建各建一个 run。
      const warming = prewarming.get(cacheKey)
      if (warming) await warming.catch(() => undefined)
      const cachedPlan = get().plansByMode[cacheKey]
      // 切换「今日复习 ↔ 今日练习」时，目标模式的 plan 通常已经构建过。只要
      // 本地 run 还在，就直接复用缓存：完全跳过 buildTodayPlan（不再请求
      // 服务端、也就没有旧快照覆盖本地数据的风险），从本地 facts 恢复进度。
      // 空队列不能长期作为缓存真相：同步、跨设备答题或到达新的到期日后，
      // 它可能已变成有待复习题的队列，因此只在同步状态戳未变时复用。
      if (cachedPlan && !forceNew
        && (cachedPlan.scheduledItemIds.length > 0 || emptyPlanStamps.get(cacheKey) === stampBeforeBuild)) {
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
            return hydrated
          }
        }
      }
      // 离线优先：构建计划纯本地；本地上传 / 服务端拉取统一由同步机制
      // （手动同步按钮 / 自动同步 / 登录同步）负责。
      const plan = await dailyPracticeRepository.buildTodayPlan(targetPackId, targetDate, mode, { forceNew })
      const previousPlan = get().plan
      const shouldPreserve = Boolean(
        forceNew
        && plan.scheduledItemIds.length === 0
        && previousPlan
        && previousPlan.scheduledItemIds.length > 0
        && previousPlan.mode === mode
        && previousPlan.date === plan.date,
      )
      if (forceNew || plan.scheduledItemIds.length === 0) {
        console.info('[daily-practice-diag] store-loadToday', {
          forceNew, mode, cacheKey,
          prevRunId: previousPlan?.runId?.slice(-8) ?? null, prevLen: previousPlan?.scheduledItemIds.length ?? null,
          prevMode: previousPlan?.mode ?? null, prevDate: previousPlan?.date ?? null,
          builtRunId: plan.runId.slice(-8), builtDate: plan.date,
          builtLen: plan.scheduledItemIds.length, builtStepsLen: plan.steps.length,
          poolCount: plan.practicePoolCount, shouldPreserve,
        })
      }
      if (shouldPreserve && previousPlan) {
        const preserved: DailyPracticePlan = {
          ...previousPlan,
          practicePoolCount: plan.practicePoolCount,
          availableReviewCount: plan.availableReviewCount,
        }
        set((state) => ({
          plan: preserved,
          plansByMode: { ...state.plansByMode, [cacheKey]: preserved },
          loading: false,
        }))
        return preserved
      }
      const hydrated = await hydratePlanIntoStore(plan)
      if (hydrated.scheduledItemIds.length === 0) emptyPlanStamps.set(cacheKey, stampBeforeBuild)
      else emptyPlanStamps.delete(cacheKey)
      set({ plan: hydrated, plansByMode: { ...get().plansByMode, [cacheKey]: hydrated }, loading: false })
      return hydrated
    } catch (error: any) {
      set({ error: error?.message || '加载失败', loading: false, plan: null })
      return null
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
    const recordsAtAttempt = getPersistableWarmupRecords()
    if (!factsAtAttempt || factsAtAttempt.id !== planAtAttempt.runId) return
    attemptChain = attemptChain.catch(() => undefined).then(async () => {
      await dailyPracticeRepository.persistRunFacts(factsAtAttempt, { plan: planAtAttempt, records: recordsAtAttempt })

      const initial = after.initialRecallResults[step.itemId]
      const remediation = after.remediationResults[step.itemId]
      const rating = initial ? toInitialSrsRating(after.mode, initial) : null
      const recoverableRating = rating ?? (after.mode === 'practice' && remediation?.resolved ? toPracticeRemediationSrsRating(remediation) : null)

      if (recoverableRating && !after.srsAppliedIds.has(step.itemId)) {
        const { progress: progressAfter } = await dailyPracticeRepository.applySrsRatingOnce({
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
        // 增量补丁：只改这道题和它所在话题的计数，叠加在「当前」计划上（连续答题时
        // planAtAttempt 可能已落后于前一次补丁）；找不到对应 step 时才完整重算。
        const reviewDebt = await dailyPracticeRepository.getReviewDebtCount(planAtAttempt.date, planAtAttempt.scope)
        const patch = (candidate: DailyPracticePlan) => {
          const patched = dailyPracticeRepository.applyProgressToPlan(candidate, progressAfter)
          return patched ? { ...patched, availableReviewCount: reviewDebt } : null
        }
        const current = get().plan
        const patchedCurrent = current?.runId === planAtAttempt.runId ? patch(current) : null
        const fallbackPlan = patchedCurrent ? null : await dailyPracticeRepository.refreshPlanProgress(planAtAttempt)
        set((state) => {
          if (state.plan?.runId !== planAtAttempt.runId) return state
          const resolve = (candidate: DailyPracticePlan) => patch(candidate) ?? fallbackPlan ?? candidate
          const plansByMode = Object.fromEntries(
            Object.entries(state.plansByMode).map(([key, cached]) => [
              key,
              cached.runId === planAtAttempt.runId ? resolve(cached) : cached,
            ]),
          )
          return { plan: resolve(state.plan), plansByMode }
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

  invalidatePlanCaches() {
    // Soft invalidate for sync refresh: drop mode caches so the next loadToday
    // rebuilds from post-pull pointers, but keep `plan` so the page stays visible.
    clearRunCaches()
    set({ plansByMode: {} })
  },

  invalidatePlans() {
    // A pack can be quit/uninstalled while Today is open. Keeping `plan` here
    // lets the page's reuse guard render that removed pack until navigation.
    useTodayPracticeStore.getState().reset()
    clearRunCaches()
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
    clearRunCaches()
    set({ plan: null, plansByMode: {}, loading: false, error: null, submitting: false })
  },
}))
