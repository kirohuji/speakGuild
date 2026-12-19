import { checkInRepository, subscribeCheckInsChanged } from '@/lib/offline/check-in.repository'
import { getCurrentSessionSnapshot } from '@/providers/auth-session'
import { showRequestError } from '@/lib/request-feedback'
import { localDateKey } from '@/lib/date/calendar-date'
import { create } from 'zustand'
import { Network } from '@capacitor/network'
import {
  learningApi,
  isInProgressLearningUnit,
  isScriptLearningUnit,
  MAX_CONCURRENT_LEARNING_UNITS,
  type LearningUnitSummary,
  type LearningPackageType,
  type MyUnit,
  type PackUpdateInfo,
  type TagInfo,
  type UnitDetail,
} from '@/features/learning/api/learning-api'
import { pointsApi, type CheckInCalendar, type CheckInStatus } from '@/features/points/api'
import {
  learningPackService,
  learningRepository,
  type InstalledLearningPack,
  type LearningPackInstallProgress,
} from '@/lib/offline'
import { restorePackDailyPractice } from '@/lib/offline/daily-practice.repository'
import { useOfflineSyncStore } from '@/stores/offline-sync.store'
import { localDb } from '@/lib/offline/unified-storage'
import { clearCoverCache } from '@/lib/offline/cover-cache'
import { hasAppFilesystem } from '@/lib/native/platform'
import { usePreferencesStore } from '@/stores/preferences.store'
import { useDailyPracticeStore } from '@/stores/daily-practice.store'
import { toast } from 'sonner'
import i18n from '@/lib/i18n'
import { ApiRequestError } from '@/lib/request'
import { confirmCellularDownload } from '@/components/common/cellular-download-confirm-dialog'
import { recordLearningPackDownloadFailure } from '@/lib/offline/learning-pack-diagnostics'

/** 下载任务状态 */
export interface DownloadTask {
  packId: string
  title: string
  coverImage?: string | null
  kind?: 'download' | 'uninstall'
  progress: number        // 0-100
  step?: string           // 当前步骤标识（如 'downloading', 'extracting_assets'）
  stepLabel?: string
  currentItem?: string
  current?: number
  total?: number
  /** Zip download bytes (downloading step only). */
  loadedBytes?: number
  totalBytes?: number
  status: 'queued' | 'downloading' | 'extracting' | 'uninstalling' | 'paused' | 'done' | 'error'
  pausedFrom?: Exclude<DownloadTask['status'], 'paused'>
  error?: string
}

/** 最大并发下载数 */
let checkInRequestGeneration = 0
let checkInCacheWrites: Promise<void> = Promise.resolve()
export async function waitForCheckInCacheWrites() { await checkInCacheWrites }
let packCheckPromise: Promise<void> | null = null
let packCheckGeneration = 0
let lastPackCheckKey = ''
let lastPackCheckAt = 0
let lastShopParamsKey = ''
let lastShopFetchedAt = 0
const SHOP_CACHE_TTL_MS = 2 * 60 * 1000
const PACK_TASKS_STORAGE_KEY = 'manyu.learning-pack.tasks.v1'
const activePackTaskIds = new Set<string>()
const activePackTaskControllers = new Map<string, AbortController>()
/** 已在入队前经用户确认的蜂窝下载包 ID（纯内存，队列拉起时消费以防重复弹窗） */
const cellularApprovedPackIds = new Set<string>()

function markPackProgressRestorePending(pending: boolean) {
  useOfflineSyncStore.getState().setPackProgressRestorePending(pending)
}

function packTaskStepLabel(step: string, kind: DownloadTask['kind'] = 'download', phase?: string) {
  if (kind === 'uninstall') {
    if (step === 'preparing') return i18n.t('learning.packTaskStepPreparingUninstall')
    if (step === 'quitting' || step === 'clearing_progress') return i18n.t('learning.packTaskStepClearingProgress')
    if (step === 'resolving_refs') return i18n.t('learning.packTaskStepResolvingRefs')
    if (step === 'removing_indexes' || step === 'removing_assets') {
      if (phase === 'scanning') return i18n.t('learning.packTaskStepScanningContentIndex')
      if (phase === 'deleting') return i18n.t('learning.packTaskStepDeletingOrphans')
      return i18n.t('learning.packTaskStepRemovingIndexes')
    }
    if (step === 'removing_pack_record') return i18n.t('learning.packTaskStepRemovingPackRecord')
    if (step === 'reclaiming_files') return i18n.t('learning.packTaskStepReclaimingFiles')
    if (step === 'refreshing') return i18n.t('learning.packTaskStepRefreshingPlan')
    if (step === 'finishing' || step === 'done') return i18n.t('learning.packTaskStepUninstallDone')
    if (step === 'paused') return i18n.t('learning.packTaskPaused')
    return i18n.t('learning.packTaskUninstalling')
  }
  if (step === 'preparing') return i18n.t('learning.packTaskStepPreparing')
  if (step === 'downloading') return i18n.t('learning.packTaskStepDownloadingPack')
  if (step === 'parsing') return i18n.t('learning.packTaskStepParsingPack')
  if (step === 'reading_manifest') return i18n.t('learning.packTaskStepReadingManifest')
  if (step === 'reading_topics') return i18n.t('learning.packTaskStepReadingTopics')
  if (step === 'persisting_content') return i18n.t('learning.packTaskStepPersistingContent')
  if (step === 'indexing') return i18n.t('learning.packTaskStepIndexing')
  if (step === 'extracting_assets') return i18n.t('learning.packTaskStepExtractingAssets')
  if (step === 'finishing') return i18n.t('learning.packTaskStepFinishing')
  if (step === 'restoring_progress') return i18n.t('learning.packTaskStepRestoringProgress')
  if (step === 'paused') return i18n.t('learning.packTaskPaused')
  return i18n.t('learning.packTaskDownloading')
}

interface LearningStore {
  // 我的学习
  myUnits: MyUnit[]
  myLoading: boolean

  // 学习商店（分页扁平列表）
  shopUnits: LearningUnitSummary[]
  shopTotal: number
  shopPage: number
  shopHasMore: boolean
  shopLoading: boolean

  // 签到日历
  checkInData: CheckInCalendar | null
  checkInStreak: number | null
  checkInLoading: boolean

  // 分类标签
  tags: TagInfo[]

  // 单元详情
  unitDetail: UnitDetail | null
  unitDetailLoading: boolean
  downloadedPacks: InstalledLearningPack[]
  packInstallingIds: string[]
  availablePackUpdates: PackUpdateInfo[]

  // 下载队列
  downloadTasks: DownloadTask[]

  // Actions
  fetchMyLearning: (silent?: boolean) => Promise<void>
  refreshMyUnits: () => Promise<void>
  fetchTags: (packageType?: LearningPackageType) => Promise<void>
  fetchUnitDetail: (unitId: string) => Promise<void>
  fetchShop: (params?: { tag?: string; packageType?: LearningPackageType; excludePackageType?: LearningPackageType; search?: string; page?: number }) => Promise<void>
  refreshShop: (params?: { tag?: string; packageType?: LearningPackageType; excludePackageType?: LearningPackageType; search?: string; page?: number; force?: boolean }) => Promise<void>
  loadMoreShop: (params?: { tag?: string; packageType?: LearningPackageType; excludePackageType?: LearningPackageType; search?: string }) => Promise<void>
  fetchCheckInCalendar: (startDate: string, endDate: string) => Promise<CheckInCalendar | null>
  invalidateCheckInCalendar: (status?: CheckInStatus) => Promise<void>
  enrollUnit: (
    unitId: string,
    title?: string,
    sourceUnit?: LearningUnitSummary | UnitDetail | null,
  ) => Promise<boolean>
  quitUnit: (unitId: string) => Promise<void>
  fetchDownloadedPacks: () => Promise<void>
  syncPackStateAfterLocalChange: (changedPackId?: string) => Promise<void>
  checkPackUpdates: (silent?: boolean) => Promise<void>
  downloadUnitPack: (unitId: string) => Promise<void>
  uninstallUnitPack: (unitId: string) => Promise<void>
  pauseActivePackTasks: (reason?: string) => void
  pausePackTask: (packId: string) => void
  cancelPackTask: (packId: string) => void
  resumePackTask: (packId: string) => Promise<void>
  resetUserState: () => void
  /** 清除所有离线数据 */
  clearAllOfflineData: () => Promise<void>
}

/**
 * 检查网络环境，决定是否允许下载资产文件。
 *
 * 逻辑：
 * - Web 端：始终放行（无 WiFi/蜂窝概念）
 * - 原生端 + wifiOnlyMedia=ON：仅 WiFi 可下载，蜂窝弹 Toast 阻止
 * - 原生端 + wifiOnlyMedia=OFF：WiFi 放行，蜂窝弹确认对话框
 *
 * @returns true = 允许继续下载，false = 用户取消或阻止
 */
async function checkNetworkBeforeDownload(packId?: string): Promise<boolean> {
  if (!hasAppFilesystem()) return true

  const wifiOnlyMedia = usePreferencesStore.getState().wifiOnlyMedia

  try {
    const status = await Network.getStatus()
    if (status.connectionType !== 'cellular') return true

    // 当前是蜂窝网络
    if (wifiOnlyMedia) {
      // 仅 WiFi 模式 → 阻止下载
      toast.error(i18n.t('profile.wifiOnlyBlockedHint'))
      return false
    }

    // 允许移动网络 → 由应用根部的 Dialog 进行明确确认。
    const approved = await confirmCellularDownload()
    if (approved && packId) {
      cellularApprovedPackIds.add(packId)
    }
    return approved
  } catch {
    // 无法获取网络状态时放行
    return true
  }
}

export const useLearningStore = create<LearningStore>()((set, getState) => ({
  myUnits: [],
  myLoading: true,

  shopUnits: [],
  shopTotal: 0,
  shopPage: 1,
  shopHasMore: false,
  shopLoading: false,

  checkInData: null,
  checkInStreak: null,
  checkInLoading: false,

  tags: [],

  unitDetail: null,
  unitDetailLoading: false,
  downloadedPacks: [],
  packInstallingIds: [],
  availablePackUpdates: [],
  downloadTasks: readPersistedPackTasks(),

  /** 首次加载：我的学习 + 商店 */
  async fetchMyLearning(silent = false) {
    // silent 模式用于页面重新进入时的后台刷新：不把 myLoading 翻回 true，
    // 避免“loading → 空状态”来回闪烁（例如每次进入剧本页都闪一下）。
    if (!silent) set({ myLoading: true })
    try {
      const units = await learningRepository.getMyUnits().catch(() => [] as MyUnit[])
      set({ myUnits: units, myLoading: false })
    } catch {
      set({ myLoading: false })
    }
  },

  async refreshMyUnits() {
    try {
      const units = await learningRepository.refreshMyUnits()
      set({ myUnits: units })
    } catch {
      const units = await learningRepository.getMyUnits().catch(() => [] as MyUnit[])
      if (units.length > 0) set({ myUnits: units })
    }
  },

  async syncPackStateAfterLocalChange(changedPackId) {
    const downloadedPacks = await learningPackService.listInstalled()
    set({ downloadedPacks })
    const changedPack = changedPackId
      ? downloadedPacks.find((pack) => pack.packId === changedPackId)
      : null
    const changedUnit = changedPackId
      ? getState().myUnits.find((unit) => unit.id === changedPackId)
      : null
    const localPackDetail = changedPackId
      ? await localDb.get<{ packageType?: string; contentMode?: string }>('downloaded_unit_details', changedPackId).catch(() => null)
      : null
    const packageType = changedPack?.manifest?.packageType ?? changedUnit?.packageType ?? localPackDetail?.packageType
    const contentMode = changedPack?.manifest?.contentMode ?? changedUnit?.contentMode ?? localPackDetail?.contentMode
    const affectsTodayPractice = contentMode ? contentMode === 'practice' : packageType !== 'story'
    // Only practice-mode packages feed Today. Do not discard an already-built
    // daily plan when reading, writing, listening, novel or story content changes.
    if (affectsTodayPractice) useDailyPracticeStore.getState().reset()
    await getState().refreshMyUnits()
  },

  async fetchShop(params) {
    const { shopUnits } = getState()
    if (shopUnits.length > 0 && !params) return
    set({ shopLoading: true })
    try {
      const pageSize = 20
      const result = await learningApi.getUnits({ ...params, page: params?.page ?? 1, pageSize })
      set({
        shopUnits: result.list,
        shopTotal: result.total,
        shopPage: result.page,
        shopHasMore: result.list.length === pageSize,
        shopLoading: false,
      })
    } catch {
      set({ shopLoading: false })
    }
  },

  async refreshShop(params) {
    const { force = true, ...queryParams } = params ?? {}
    const paramsKey = JSON.stringify({
      tag: queryParams.tag ?? null,
      packageType: queryParams.packageType ?? null,
      excludePackageType: queryParams.excludePackageType ?? null,
      search: queryParams.search ?? null,
      page: queryParams.page ?? 1,
    })
    if (
      !force
      && getState().shopUnits.length > 0
      && lastShopParamsKey === paramsKey
      && Date.now() - lastShopFetchedAt < SHOP_CACHE_TTL_MS
    ) {
      return
    }
    set({ shopLoading: true })
    try {
      const pageSize = 20
      const result = await learningApi.getUnits({ ...queryParams, page: queryParams.page ?? 1, pageSize })
      lastShopParamsKey = paramsKey
      lastShopFetchedAt = Date.now()
      set({
        shopUnits: result.list,
        shopTotal: result.total,
        shopPage: result.page,
        shopHasMore: result.list.length === pageSize,
        shopLoading: false,
      })
    } catch {
      set({ shopLoading: false })
    }
  },

  async loadMoreShop(params) {
    const { shopLoading, shopHasMore, shopPage } = getState()
    if (shopLoading || !shopHasMore) return
    set({ shopLoading: true })
    try {
      const pageSize = 20
      const nextPage = shopPage + 1
      const result = await learningApi.getUnits({ ...params, page: nextPage, pageSize })
      set((s) => ({
        shopUnits: [...s.shopUnits, ...result.list],
        shopTotal: result.total,
        shopPage: result.page,
        shopHasMore: result.list.length === pageSize,
        shopLoading: false,
      }))
    } catch {
      set({ shopLoading: false })
    }
  },

  async fetchTags(packageType) {
    try {
      const data = await learningApi.getTags(packageType)
      set({ tags: data })
    } catch {
      // ignore
    }
  },

  async fetchUnitDetail(unitId) {
    set({ unitDetailLoading: true })
    try {
      const data = await learningRepository.getUnitDetail(unitId)
      set({ unitDetail: data, unitDetailLoading: false })
    } catch {
      set({ unitDetail: null, unitDetailLoading: false })
    }
  },

  async fetchCheckInCalendar(startDate, endDate) {
    const generation = ++checkInRequestGeneration
    const cacheId = `user_profile:checkin:${startDate}:${endDate}`
    set({ checkInLoading: true })
    try {
      const [cached, status] = await Promise.all([
        localDb.get<{ id: string; value: CheckInCalendar }>('kv', cacheId),
        localDb.get<{ today: string; currentStreak: number }>('kv', 'user_profile:checkin-status'),
      ])
      if (generation !== checkInRequestGeneration) return null
      if (status?.today === localDateKey()) set({ checkInStreak: status.currentStreak })
      if (cached) await checkInRepository.rememberCalendar(cached.value)
      const local = await checkInRepository.overlayCalendar(startDate, endDate, cached?.value ?? null)
      if (generation !== checkInRequestGeneration) return null
      set({ checkInData: local, checkInStreak: local.currentStreak, checkInLoading: false })
      if (!navigator.onLine) return local
      const data = await pointsApi.getCheckInCalendar(startDate, endDate)
      if (generation !== checkInRequestGeneration) return null
      checkInCacheWrites = checkInCacheWrites.catch(() => undefined).then(async () => {
        if (generation !== checkInRequestGeneration) return
        await localDb.put('kv', { id: cacheId, value: data })
        if (generation === checkInRequestGeneration) await localDb.put('kv', { id: 'user_profile:checkin-status', today: data.today, currentStreak: data.currentStreak })
      })
      await checkInCacheWrites
      if (generation !== checkInRequestGeneration) return null
      await checkInRepository.rememberCalendar(data, true)
      const merged = await checkInRepository.overlayCalendar(startDate, endDate, data)
      if (generation !== checkInRequestGeneration) return null
      set({ checkInData: merged, checkInStreak: merged.currentStreak, checkInLoading: false })
      return merged
    } catch {
      if (generation === checkInRequestGeneration) set({ checkInLoading: false })
      return null
    }
  },
  async invalidateCheckInCalendar(status) {
    const generation = ++checkInRequestGeneration
    checkInCacheWrites = checkInCacheWrites.catch(() => undefined).then(async () => {
      if (generation !== checkInRequestGeneration) return
      await localDb.deleteWhere<any>('kv', row => row.id.startsWith('user_profile:checkin:'))
      if (generation !== checkInRequestGeneration) return
      const snapshot = getState().checkInData
      if (snapshot?.startDate && snapshot.endDate) await localDb.put('kv', { id: `user_profile:checkin:${snapshot.startDate}:${snapshot.endDate}`, value: snapshot })
      if (status && generation === checkInRequestGeneration) await localDb.put('kv', { id: 'user_profile:checkin-status', today: status.today, currentStreak: status.currentStreak })
    })
    await checkInCacheWrites
  },


  async enrollUnit(unitId, title, providedUnit) {
    const state = getState()
    const sourceUnit = providedUnit ?? (state.unitDetail?.id === unitId
      ? state.unitDetail
      : state.shopUnits.find((unit) => unit.id === unitId) ?? null)
    const packTitle = title ?? sourceUnit?.title ?? unitId

    const alreadyEnrolled = state.myUnits.some((unit) => unit.id === unitId)
    const isScript = sourceUnit ? isScriptLearningUnit(sourceUnit) : false
    const inProgressCount = state.myUnits.filter(isInProgressLearningUnit).length
    if (!alreadyEnrolled && !isScript && inProgressCount >= MAX_CONCURRENT_LEARNING_UNITS) {
      toast.error(i18n.t('learning.concurrentUnitLimit'))
      return false
    }

    if (!await checkNetworkBeforeDownload(unitId)) {
      return false
    }

    try {
      await learningRepository.enrollUnit(unitId, sourceUnit)
    } catch (error) {
      cellularApprovedPackIds.delete(unitId)
      const message = error instanceof ApiRequestError && error.apiCode === 'LEARNING_UNIT_LIMIT_REACHED'
        ? i18n.t('learning.concurrentUnitLimit')
        : error instanceof Error ? error.message : i18n.t('learning.enrollFailed')
      // 清理同一包可能遗留的下载任务，避免被服务端拒绝后仍显示下载或继续安装。
      set((current) => ({
        downloadTasks: current.downloadTasks.filter((task) => task.packId !== unitId),
        packInstallingIds: current.packInstallingIds.filter((id) => id !== unitId),
      }))
      showRequestError(error, message)
      return false
    }

    // 加入下载队列
    enqueueDownloadTask(unitId, packTitle, sourceUnit?.coverImage ?? resolvePackCoverImage(unitId))

    // 触发队列处理（异步，不 await）
    processDownloadQueue()
    return true
  },

  async quitUnit(unitId) {
    if (activePackTaskIds.has(unitId) || activePackTaskControllers.has(unitId)) return
    const state = getState()
    const unitTitle =
      state.myUnits.find((unit) => unit.id === unitId)?.title ??
      state.downloadedPacks.find((pack) => pack.packId === unitId)?.title ??
      unitId
    const coverImage =
      state.myUnits.find((unit) => unit.id === unitId)?.coverImage
      ?? state.shopUnits.find((unit) => unit.id === unitId)?.coverImage
      ?? null
    activePackTaskIds.add(unitId)
    set((s) => ({
      downloadTasks: [
        ...s.downloadTasks.filter((task) => task.packId !== unitId),
        {
          packId: unitId,
          title: unitTitle,
          coverImage,
          kind: 'uninstall' as const,
          status: 'uninstalling' as const,
          progress: 4,
          step: 'clearing_progress',
          stepLabel: packTaskStepLabel('clearing_progress', 'uninstall'),
        },
      ],
      packInstallingIds: s.packInstallingIds.includes(unitId)
        ? s.packInstallingIds
        : [...s.packInstallingIds, unitId],
    }))
    const updateUninstallProgress = (
      progress: number,
      step: string,
      detail?: { current?: number; total?: number; currentItem?: string },
    ) => {
      set((s) => ({
        downloadTasks: s.downloadTasks.map((task) =>
          task.packId === unitId
            ? {
                ...task,
                progress: Math.max(task.progress ?? 0, progress),
                step,
                stepLabel: packTaskStepLabel(step, 'uninstall', detail?.currentItem),
                current: detail?.current,
                total: detail?.total,
                currentItem: detail?.currentItem,
                status: 'uninstalling' as const,
              }
            : task,
        ),
      }))
    }
    try {
      // 退出学习只移出计划并卸本地包。先等本地写入并尽量把未上传作答推上云端，
      // 再清本地练习缓存；云端已练记录保留，重新加入并下载后可恢复。
      updateUninstallProgress(8, 'clearing_progress')
      await useDailyPracticeStore.getState().waitForPendingWrites()
      try {
        const { offlineSyncService } = await import('@/lib/offline/offline-sync.service')
        await offlineSyncService.flush(new Set(['daily_practice']))
      } catch (error) {
        console.warn('[learning-store] quitUnit flush daily_practice failed', { unitId, error })
      }
      updateUninstallProgress(12, 'clearing_progress')
      await learningRepository.clearPackPracticeProgress(unitId)
      useDailyPracticeStore.getState().invalidatePlans()
      await learningRepository.quitUnit(unitId)
      await learningPackService.uninstall(unitId, (step, progress, detail) => {
        updateUninstallProgress(Math.max(20, progress), step, detail)
      })
      updateUninstallProgress(92, 'refreshing')
      await getState().syncPackStateAfterLocalChange(unitId)
      set((current) => ({
        availablePackUpdates: current.availablePackUpdates.filter((update) => update.packId !== unitId),
      }))

      set((s) => ({
        downloadTasks: s.downloadTasks.map((task) =>
          task.packId === unitId
            ? { ...task, progress: 100, status: 'done' as const, step: 'done', stepLabel: packTaskStepLabel('done', 'uninstall') }
            : task,
        ),
        packInstallingIds: s.packInstallingIds.filter((id) => id !== unitId),
      }))
      toast.success(i18n.t('learning.packUninstallSuccess', {
        title: unitTitle,
      }))
      setTimeout(() => {
        useLearningStore.setState((s) => ({
          downloadTasks: s.downloadTasks.filter(
            (task) => !(task.packId === unitId && task.status === 'done'),
          ),
        }))
      }, 3000)
    } catch (error) {
      console.warn('[learning-store] uninstall failed', { unitId, error })
      set((s) => ({
        downloadTasks: s.downloadTasks.map((task) =>
          task.packId === unitId
            ? { ...task, status: 'error' as const, error: error instanceof Error ? error.message : i18n.t('learning.packTaskUninstallFailed'), stepLabel: i18n.t('learning.packTaskUninstallFailed') }
            : task,
        ),
        packInstallingIds: s.packInstallingIds.filter((id) => id !== unitId),
      }))
      toast.error(i18n.t('learning.packUninstallFailed', { title: unitTitle }))
    } finally {
      activePackTaskIds.delete(unitId)
    }
  },

  async fetchDownloadedPacks() {
    const downloadedPacks = await learningPackService.listInstalled()
    set({ downloadedPacks })
  },

  async checkPackUpdates(silent = true) {
    if (!navigator.onLine) return
    const userId = getCurrentSessionSnapshot()?.user?.id
    if (!userId) return
    if (packCheckPromise) {
      await packCheckPromise
      if (silent) return
    }
    const generation = packCheckGeneration
    const isCurrent = () => generation === packCheckGeneration && getCurrentSessionSnapshot()?.user?.id === userId
    const running = (async () => {
      const downloadedPacks = await learningPackService.listInstalled()
      if (!isCurrent()) return
      const installed = downloadedPacks
        .filter((pack) => pack.status === 'installed')
        .map((pack) => ({ packId: pack.packId, version: pack.version, source: pack.manifest?.source }))
      const key = `${userId}:${JSON.stringify([...installed].sort((a, b) => a.packId.localeCompare(b.packId)))}`
      if (installed.length === 0) {
        set({ downloadedPacks, availablePackUpdates: [] })
        return
      }
      if (silent && key === lastPackCheckKey && Date.now() - lastPackCheckAt < 30 * 60_000) return
      try {
        const result = await learningApi.checkPacks(installed)
        if (!isCurrent()) return
        // Installation/uninstallation may have completed while this request was in flight.
        const current = await learningPackService.listInstalled()
        if (!isCurrent()) return
        set({ downloadedPacks: current, availablePackUpdates: result.updates.filter(update =>
          current.some(pack => pack.status === 'installed' && pack.packId === update.packId && pack.version === update.fromVersion)) })
        lastPackCheckKey = key
        lastPackCheckAt = Date.now()
        if (!silent && getState().availablePackUpdates.length > 0) toast.info(i18n.t('learning.packUpdatesAvailable'))
      } catch (error) {
        if (!isCurrent()) return
        set({ downloadedPacks })
        console.warn('[learning-store] pack update check failed', error)
        if (!silent) showRequestError(error, i18n.t('learning.packUpdateCheckFailed'))
      }
    })()
    packCheckPromise = running
    try { await running } finally { if (packCheckPromise === running) packCheckPromise = null }
  },

  async downloadUnitPack(unitId) {
    reclaimOrphanedDownloadTasks()
    const state = getState()
    // Live workers own the pack; orphaned downloading/extracting rows are
    // reclaimed above so a stuck 0% task can be restarted without a full reload.
    if (activePackTaskIds.has(unitId) || activePackTaskControllers.has(unitId)) return
    const existing = state.downloadTasks.find((task) => task.packId === unitId)
    if (existing && existing.status !== 'error' && existing.status !== 'paused') {
      if (existing.status === 'queued') processDownloadQueue()
      return
    }
    if (!state.myUnits.some((unit) => unit.id === unitId)) {
      toast.error(i18n.t('learning.downloadRequiresEnrollment'))
      return
    }

    if (!await checkNetworkBeforeDownload(unitId)) {
      return
    }

    const unitTitle =
      state.myUnits.find((unit) => unit.id === unitId)?.title ??
      state.shopUnits.find((unit) => unit.id === unitId)?.title ??
      state.downloadedPacks.find((pack) => pack.packId === unitId)?.title ??
      existing?.title ??
      unitId

    enqueueDownloadTask(unitId, unitTitle, existing?.coverImage ?? resolvePackCoverImage(unitId))
    processDownloadQueue()
  },

  async uninstallUnitPack(unitId) {
    if (activePackTaskIds.has(unitId) || activePackTaskControllers.has(unitId)) return
    const state = getState()
    const unitTitle =
      state.myUnits.find((unit) => unit.id === unitId)?.title ??
      state.downloadedPacks.find((pack) => pack.packId === unitId)?.title ??
      unitId
    const coverImage =
      state.myUnits.find((unit) => unit.id === unitId)?.coverImage
      ?? state.shopUnits.find((unit) => unit.id === unitId)?.coverImage
      ?? resolvePackCoverImage(unitId)
    activePackTaskIds.add(unitId)
    set((s) => ({
      downloadTasks: [
        ...s.downloadTasks.filter((task) => task.packId !== unitId),
        {
          packId: unitId,
          title: unitTitle,
          coverImage,
          kind: 'uninstall' as const,
          status: 'uninstalling' as const,
          progress: 4,
          step: 'preparing',
          stepLabel: packTaskStepLabel('preparing', 'uninstall'),
        },
      ],
      packInstallingIds: s.packInstallingIds.includes(unitId)
        ? s.packInstallingIds
        : [...s.packInstallingIds, unitId],
    }))
    const updateUninstallProgress = (
      progress: number,
      step: string,
      detail?: { current?: number; total?: number; currentItem?: string },
    ) => {
      set((s) => ({
        downloadTasks: s.downloadTasks.map((task) =>
          task.packId === unitId
            ? {
                ...task,
                progress: Math.max(task.progress ?? 0, progress),
                step,
                stepLabel: packTaskStepLabel(step, 'uninstall', detail?.currentItem),
                current: detail?.current,
                total: detail?.total,
                currentItem: detail?.currentItem,
                status: 'uninstalling' as const,
              }
            : task,
        ),
      }))
    }
    try {
      // 单纯卸载保留进度，以便将来重新下载；但不能继续把已卸载包作为 Today
      // 的内存计划展示。重新加载时会按仍安装的学习包重新解析。
      await learningPackService.uninstall(unitId, (step, progress, detail) => {
        updateUninstallProgress(progress, step, detail)
      })
      useDailyPracticeStore.getState().invalidatePlans()
      updateUninstallProgress(92, 'refreshing')
      await getState().syncPackStateAfterLocalChange(unitId)
      set((s) => ({
        availablePackUpdates: s.availablePackUpdates.filter((update) => update.packId !== unitId),
        downloadTasks: s.downloadTasks.map((task) =>
          task.packId === unitId
            ? { ...task, progress: 100, status: 'done' as const, step: 'done', stepLabel: packTaskStepLabel('done', 'uninstall') }
            : task,
        ),
        packInstallingIds: s.packInstallingIds.filter((id) => id !== unitId),
      }))
      toast.success(i18n.t('learning.packUninstallSuccess', { title: unitTitle }))
      setTimeout(() => {
        useLearningStore.setState((s) => ({
          downloadTasks: s.downloadTasks.filter(
            (task) => !(task.packId === unitId && task.status === 'done'),
          ),
        }))
      }, 3000)
    } catch (error) {
      console.warn('[learning-store] uninstallUnitPack failed', { unitId, error })
      set((s) => ({
        downloadTasks: s.downloadTasks.map((task) =>
          task.packId === unitId
            ? {
                ...task,
                status: 'error' as const,
                error: error instanceof Error ? error.message : i18n.t('learning.packTaskUninstallFailed'),
                stepLabel: i18n.t('learning.packTaskUninstallFailed'),
              }
            : task,
        ),
        packInstallingIds: s.packInstallingIds.filter((id) => id !== unitId),
      }))
      toast.error(i18n.t('learning.packUninstallFailed', { title: unitTitle }))
    } finally {
      activePackTaskIds.delete(unitId)
    }
  },

  pauseActivePackTasks(reason = i18n.t('learning.packTaskPausedInBackground')) {
    for (const controller of activePackTaskControllers.values()) controller.abort()
    set((s) => ({
      downloadTasks: s.downloadTasks.map((task) =>
        task.status === 'queued' || task.status === 'downloading' || task.status === 'extracting' || task.status === 'uninstalling'
          ? {
              ...task,
              status: 'paused' as const,
              pausedFrom: task.status,
              step: 'paused',
              stepLabel: reason,
            }
          : task,
      ),
    }))
  },

  pausePackTask(packId) {
    const task = getState().downloadTasks.find((item) => item.packId === packId)
    if (!task || task.kind === 'uninstall' || task.status === 'done' || task.status === 'error' || task.status === 'paused') return
    activePackTaskControllers.get(packId)?.abort()
    set((s) => ({
      downloadTasks: s.downloadTasks.map((item) => item.packId === packId
        ? { ...item, status: 'paused' as const, pausedFrom: item.status as DownloadTask['pausedFrom'], step: 'paused', stepLabel: i18n.t('learning.packTaskPaused') } as DownloadTask
        : item,
      ),
      packInstallingIds: s.packInstallingIds.filter((id) => id !== packId),
    }))
  },

  cancelPackTask(packId) {
    const task = getState().downloadTasks.find((item) => item.packId === packId)
    if (!task || task.kind === 'uninstall') return
    cellularApprovedPackIds.delete(packId)
    activePackTaskControllers.get(packId)?.abort()
    set((s) => ({
      downloadTasks: s.downloadTasks.filter((item) => item.packId !== packId),
      packInstallingIds: s.packInstallingIds.filter((id) => id !== packId),
    }))
    processDownloadQueue()
  },

  async resumePackTask(packId) {
    const task = getState().downloadTasks.find((item) => item.packId === packId)
    if (!task || task.status !== 'paused') return

    if (activePackTaskIds.has(packId)) {
      set((s) => ({
        downloadTasks: s.downloadTasks.map((item) =>
          item.packId === packId
            ? {
                ...item,
                status: item.pausedFrom === 'uninstalling' ? 'uninstalling' : 'downloading',
                stepLabel: item.kind === 'uninstall' ? i18n.t('learning.resumeUninstall') : i18n.t('learning.resumeDownload'),
              }
            : item,
        ),
      }))
      return
    }

    if (task.kind === 'uninstall') {
      await getState().quitUnit(packId)
      return
    }

    if (!await checkNetworkBeforeDownload(packId)) {
      return
    }

    enqueueDownloadTask(packId, task.title, task.coverImage)
    processDownloadQueue()
  },

  resetUserState() {
    packCheckGeneration++
    packCheckPromise = null
    lastPackCheckKey = ''
    lastPackCheckAt = 0
    lastShopParamsKey = ''
    lastShopFetchedAt = 0
    cellularApprovedPackIds.clear()
    checkInRequestGeneration++
    set({
      myUnits: [],
      availablePackUpdates: [],
      myLoading: true,
      shopUnits: [],
      shopTotal: 0,
      shopPage: 1,
      shopHasMore: false,
      shopLoading: false,
      checkInData: null,
      checkInStreak: null,
      checkInLoading: false,
      tags: [],
      unitDetail: null,
      unitDetailLoading: false,
    })
    markPackProgressRestorePending(false)
  },

  async clearAllOfflineData() {
    const packs = await learningPackService.listInstalled()
    for (const pack of packs) {
      await learningPackService.uninstallMetadata(pack.packId)
    }
    await learningPackService.drainPackGcQueue()
    await clearCoverCache().catch(() => undefined)
    useDailyPracticeStore.getState().invalidatePlans()
    await getState().syncPackStateAfterLocalChange()
    set({
      availablePackUpdates: [],
      downloadTasks: [],
      packInstallingIds: [],
    })
    toast.success(i18n.t('profile.offlineDataCleared'))
  },
}))

// ─── 下载队列调度器（模块级函数，避免 store action 循环引用） ───

function resolvePackCoverImage(packId: string): string | null {
  const state = useLearningStore.getState()
  return (
    state.myUnits.find((unit) => unit.id === packId)?.coverImage
    ?? state.shopUnits.find((unit) => unit.id === packId)?.coverImage
    ?? null
  )
}

function enqueueDownloadTask(packId: string, title: string, coverImage?: string | null) {
  const resolvedCover = coverImage ?? resolvePackCoverImage(packId)
  useLearningStore.setState((s) => ({
    downloadTasks: [
      ...s.downloadTasks.filter((task) => task.packId !== packId),
      {
        packId,
        title,
        coverImage: resolvedCover,
        kind: 'download' as const,
        progress: 0,
        status: 'queued' as const,
      },
    ],
    packInstallingIds: s.packInstallingIds.includes(packId)
      ? s.packInstallingIds
      : [...s.packInstallingIds, packId],
  }))
}

let isProcessingQueue = false

/** Re-queue tasks that claim to be running but have no live worker (tab refresh / aborted hang). */
function reclaimOrphanedDownloadTasks() {
  const state = useLearningStore.getState()
  let changed = false
  const nextTasks = state.downloadTasks.map((task) => {
    if ((task.kind ?? 'download') === 'uninstall') return task
    if (task.status !== 'downloading' && task.status !== 'extracting') return task
    if (activePackTaskIds.has(task.packId) || activePackTaskControllers.has(task.packId)) return task
    changed = true
    return {
      ...task,
      status: 'queued' as const,
      progress: 0,
      step: undefined,
      stepLabel: undefined,
      currentItem: undefined,
      current: undefined,
      total: undefined,
      loadedBytes: undefined,
      totalBytes: undefined,
      error: undefined,
    }
  })
  if (changed) useLearningStore.setState({ downloadTasks: nextTasks })
}

async function processDownloadQueue() {
  if (isProcessingQueue) return
  isProcessingQueue = true
  try {
    reclaimOrphanedDownloadTasks()
  } catch (error) {
    console.warn('[learning-store] failed to reclaim orphaned pack tasks', error)
  }
  const state = useLearningStore.getState()

  // Mobile package installation is intentionally a single FIFO queue. It keeps
  // ZIP memory, filesystem writes, and the shared SQLite connection bounded.
  const next = state.downloadTasks.find((t) => t.status === 'queued' && (t.kind ?? 'download') === 'download')
  if (!next) {
    isProcessingQueue = false
    return
  }

  const enrolled = (await learningRepository.getCachedMyUnits()).some((unit) => unit.id === next.packId)
  if (!enrolled) {
    console.warn('[learning-store] dropping download task for a unit that is not in the learning plan', { packId: next.packId })
    useLearningStore.setState((s) => ({
      downloadTasks: s.downloadTasks.filter((task) => task.packId !== next.packId),
      packInstallingIds: s.packInstallingIds.filter((id) => id !== next.packId),
    }))
    isProcessingQueue = false
    processDownloadQueue()
    return
  }

  useLearningStore.setState((s) => ({
    downloadTasks: s.downloadTasks.map((t) =>
      t.packId === next.packId ? { ...t, status: 'downloading' as const, progress: 0 } : t,
    ),
  }))

  try {
    activePackTaskIds.add(next.packId)
    const controller = new AbortController()
    activePackTaskControllers.set(next.packId, controller)
    const wasPreApproved = cellularApprovedPackIds.delete(next.packId)
    const skipNetworkCheck = wasPreApproved && !usePreferencesStore.getState().wifiOnlyMedia
    if (!skipNetworkCheck && !await checkNetworkBeforeDownload()) {
      useLearningStore.setState((s) => ({
        downloadTasks: s.downloadTasks.filter((t) => t.packId !== next.packId),
        packInstallingIds: s.packInstallingIds.filter((id) => id !== next.packId),
      }))
      return
    }

    // 真实进度回调：安装流程每步上报
    const onProgress = (step: string, progress: number, detail?: LearningPackInstallProgress) => {
      const status: DownloadTask['status'] = step === 'extracting_assets' ? 'extracting' : 'downloading'
      const isDownloading = step === 'downloading'
      useLearningStore.setState((s) => ({
        downloadTasks: s.downloadTasks.map((t) =>
          t.packId === next.packId && (t.status === 'downloading' || t.status === 'extracting')
            ? {
                ...t,
                progress: Math.max(t.progress ?? 0, progress),
                step,
                status,
                stepLabel: packTaskStepLabel(step, 'download'),
                currentItem: detail?.currentItem,
                current: detail?.current,
                total: detail?.total,
                loadedBytes: isDownloading ? detail?.loadedBytes : undefined,
                totalBytes: isDownloading ? detail?.totalBytes : undefined,
              }
            : t,
        ),
      }))
    }

    const update = useLearningStore.getState().availablePackUpdates.find((u) => u.packId === next.packId)
    const installedPack = (await learningPackService.listInstalled())
      .find((pack) => pack.packId === next.packId && pack.status === 'installed')
    const needsInstall = !installedPack || Boolean(update && installedPack.version < update.toVersion)
    if (needsInstall) {
      if (update?.updateType === 'delta' && update.deltaDownloadUrl) {
        try {
          await learningPackService.installDelta(next.packId, update.fromVersion, update.toVersion, controller.signal, onProgress)
        } catch (error) {
          if (controller.signal.aborted) throw error
          console.warn('[learning-store] delta failed; falling back to full package', error)
          await learningPackService.installUnit(next.packId, onProgress, controller.signal)
        }
      } else {
        // Native install awaits content + foreground asset materialize (with progress).
        await learningPackService.installUnit(next.packId, onProgress, controller.signal)
      }
    }

    const restoreLabel = packTaskStepLabel('restoring_progress', 'download')
    markPackProgressRestorePending(true)
    useLearningStore.setState((s) => ({
      downloadTasks: s.downloadTasks.map((t) =>
        t.packId === next.packId
          ? {
              ...t,
              progress: Math.max(t.progress ?? 0, 96),
              step: 'restoring_progress',
              status: 'downloading' as const,
              stepLabel: restoreLabel,
              currentItem: restoreLabel,
            }
          : t,
      ),
    }))
    try {
      await useDailyPracticeStore.getState().waitForPendingWrites()
      await restorePackDailyPractice(next.packId)
    } catch (error) {
      markPackProgressRestorePending(false)
      throw error
    }
    if (controller.signal.aborted) {
      markPackProgressRestorePending(false)
      throw Object.assign(new Error('aborted'), { name: 'AbortError' })
    }

    useLearningStore.setState((s) => ({
      downloadTasks: s.downloadTasks.map((t) =>
        t.packId === next.packId ? { ...t, progress: Math.max(t.progress ?? 0, 99) } : t,
      ),
    }))

    // 先跳到 100% 进度，短暂停留让用户感知完成
    useLearningStore.setState((s) => ({
      downloadTasks: s.downloadTasks.map((t) =>
        t.packId === next.packId ? { ...t, progress: 100 } : t,
      ),
    }))
    await new Promise((r) => setTimeout(r, 600))

    useLearningStore.setState((s) => ({
      downloadTasks: s.downloadTasks.map((t) =>
        t.packId === next.packId ? { ...t, status: 'done' as const } : t,
      ),
      packInstallingIds: s.packInstallingIds.filter((id) => id !== next.packId),
    }))
    toast.success(i18n.t('learning.packDownloadSuccess', {
      title: next.title,
    }))

    const updates = useLearningStore.getState().availablePackUpdates
    await useLearningStore.getState().syncPackStateAfterLocalChange(next.packId)
    useLearningStore.setState({
      availablePackUpdates: updates.filter((u) => u.packId !== next.packId),
    })
    markPackProgressRestorePending(false)

    setTimeout(() => {
      useLearningStore.setState((s) => ({
        downloadTasks: s.downloadTasks.filter(
          (t) => !(t.packId === next.packId && t.status === 'done'),
        ),
      }))
    }, 3000)
  } catch (error: any) {
    const cancelled = activePackTaskControllers.get(next.packId)?.signal.aborted || error?.name === 'AbortError' || error?.code === 'ERR_CANCELED'
    if (cancelled) {
      // pause* actions usually flip status first; if abort wins the race, do not
      // leave the task forever stuck in downloading/extracting at 0%.
      useLearningStore.setState((s) => ({
        downloadTasks: s.downloadTasks.map((t) =>
          t.packId === next.packId && (t.status === 'downloading' || t.status === 'extracting' || t.status === 'queued')
            ? {
                ...t,
                status: 'paused' as const,
                pausedFrom: t.status === 'queued' ? 'downloading' : t.status,
                step: 'paused',
                stepLabel: i18n.t('learning.packTaskPaused'),
              }
            : t,
        ),
        packInstallingIds: s.packInstallingIds.filter((id) => id !== next.packId),
      }))
      markPackProgressRestorePending(false)
      return
    }
    console.error(`[learning-store] ❌ 下载失败: ${next.title}`, error)
    const activeTask = useLearningStore.getState().downloadTasks.find((task) => task.packId === next.packId)
    const connectionType = await Network.getStatus().then((status) => status.connectionType).catch(() => 'unknown')
    recordLearningPackDownloadFailure({
      packId: next.packId,
      title: next.title,
      stage: activeTask?.step,
      connectionType,
      error,
    })
    useLearningStore.setState((s) => ({
        downloadTasks: s.downloadTasks.map((t) =>
          t.packId === next.packId
          ? { ...t, status: 'error' as const, error: error?.message ?? i18n.t('learning.packTaskDownloadFailed') }
          : t,
      ),
      packInstallingIds: s.packInstallingIds.filter((id) => id !== next.packId),
    }))
    markPackProgressRestorePending(false)
    showRequestError(error, i18n.t('learning.packDownloadFailed'))
  } finally {
    if (useOfflineSyncStore.getState().packProgressRestorePending) {
      markPackProgressRestorePending(false)
    }
    activePackTaskIds.delete(next.packId)
    activePackTaskControllers.delete(next.packId)
    isProcessingQueue = false
    processDownloadQueue()
  }
}

function readPersistedPackTasks(): DownloadTask[] {
  if (typeof window === 'undefined') return []
  try {
    const raw = window.localStorage.getItem(PACK_TASKS_STORAGE_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed
      .filter((task: Partial<DownloadTask>) => task?.packId && task?.title && task.status !== 'done')
      .map((task: DownloadTask) => ({
        ...task,
        status: task.status === 'error' ? 'error' : 'paused',
        pausedFrom: task.status === 'paused' ? task.pausedFrom : task.status,
        step: task.status === 'error' ? task.step : 'paused',
        stepLabel: task.status === 'error' ? task.stepLabel : i18n.t('learning.packTaskPausedFromLastRun'),
      }))
  } catch (err) {
    console.warn('[learning-store] failed to parse persisted pack tasks, clearing', err)
    try { window.localStorage.removeItem(PACK_TASKS_STORAGE_KEY) } catch { /* ignore */ }
    return []
  }
}

function persistPackTasks(tasks: DownloadTask[]) {
  if (typeof window === 'undefined') return
  const active = tasks.filter((task) => task.status !== 'done')
  try {
    if (active.length === 0) {
      window.localStorage.removeItem(PACK_TASKS_STORAGE_KEY)
    } else {
      window.localStorage.setItem(PACK_TASKS_STORAGE_KEY, JSON.stringify(active))
    }
  } catch {
    // ignore storage quota/private mode errors
  }
}

let persistTimer: ReturnType<typeof setTimeout> | null = null
useLearningStore.subscribe((state) => {
  if (persistTimer) clearTimeout(persistTimer)
  persistTimer = setTimeout(() => persistPackTasks(state.downloadTasks), 500)
})

/** App 启动/恢复时调用：检查已安装包更新 + 加载本地状态 */
export async function startupPackSync() {
  const store = useLearningStore.getState()
  await learningPackService.recoverInterruptedOperations()
  void learningPackService.drainPackGcQueue()
  // Do not bulk-materialize deferred pack assets on startup — extract on demand.
  await store.fetchDownloadedPacks()
  await store.checkPackUpdates(true)
}

// Local check-ins update an open calendar without a network request.
subscribeCheckInsChanged(() => {
  const owner = getCurrentSessionSnapshot()?.user?.id
  const generation = checkInRequestGeneration
  const current = useLearningStore.getState().checkInData
  if (!owner) return
  void (async () => {
    const status = await checkInRepository.readStatus()
    const merged = current?.startDate && current.endDate
      ? await checkInRepository.overlayCalendar(current.startDate, current.endDate, current) : null
    if (generation !== checkInRequestGeneration || getCurrentSessionSnapshot()?.user?.id !== owner) return
    useLearningStore.setState(state => ({ checkInStreak: status.currentStreak,
      ...(merged && state.checkInData === current ? { checkInData: merged } : {}) }))
  })().catch(() => undefined)
})
