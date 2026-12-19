import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  hasFs: true,
  connectionType: 'cellular' as 'wifi' | 'cellular' | 'none',
  wifiOnlyMedia: true,
  confirmCellular: vi.fn(),
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
  enrollRepo: vi.fn(),
  installUnit: vi.fn(),
  getUnits: vi.fn(),
  refreshMyUnits: vi.fn(async () => []),
  listInstalled: vi.fn(async () => []),
  clearCoverCache: vi.fn(async () => undefined),
}))

vi.mock('@capacitor/network', () => ({
  Network: {
    getStatus: vi.fn(async () => ({ connected: mocks.connectionType !== 'none', connectionType: mocks.connectionType })),
  },
}))

vi.mock('@/lib/native/platform', () => ({
  hasAppFilesystem: () => mocks.hasFs,
  isCapacitorMobile: () => mocks.hasFs,
  isElectron: () => false,
}))

vi.mock('@/stores/preferences.store', () => ({
  usePreferencesStore: {
    getState: () => ({ wifiOnlyMedia: mocks.wifiOnlyMedia }),
  },
}))

vi.mock('@/components/common/cellular-download-confirm-dialog', () => ({
  confirmCellularDownload: (...args: unknown[]) => mocks.confirmCellular(...args),
}))

vi.mock('sonner', () => ({
  toast: {
    error: (...args: unknown[]) => mocks.toastError(...args),
    success: (...args: unknown[]) => mocks.toastSuccess(...args),
  },
}))

vi.mock('@/lib/i18n', () => ({
  default: { t: (key: string) => key },
}))

vi.mock('@/lib/request-feedback', () => ({
  showRequestError: vi.fn(),
}))

vi.mock('@/lib/request', () => ({
  ApiRequestError: class ApiRequestError extends Error {
    apiCode?: string
  },
}))

vi.mock('@/providers/auth-session', () => ({
  getCurrentSessionSnapshot: () => ({ user: { id: 'u1' } }),
}))

vi.mock('@/lib/offline/check-in.repository', () => ({
  checkInRepository: {},
  subscribeCheckInsChanged: vi.fn(),
}))

vi.mock('@/lib/offline/unified-storage', () => ({
  localDb: { get: vi.fn(), put: vi.fn(), deleteWhere: vi.fn() },
}))

vi.mock('@/lib/offline/cover-cache', () => ({
  clearCoverCache: () => mocks.clearCoverCache(),
}))

vi.mock('@/lib/offline/learning-pack-diagnostics', () => ({
  recordLearningPackDownloadFailure: vi.fn(),
}))

vi.mock('@/stores/daily-practice.store', () => ({
  useDailyPracticeStore: { getState: () => ({ reset: vi.fn(), invalidatePlans: vi.fn(), waitForPendingWrites: vi.fn(async () => undefined) }) },
}))

vi.mock('@/features/points/api', () => ({
  pointsApi: {},
}))

vi.mock('@/features/learning/api/learning-api', () => ({
  learningApi: {
    getUnits: (...args: unknown[]) => mocks.getUnits(...args),
  },
  isInProgressLearningUnit: (u: { status?: string }) => u.status !== 'completed',
  isScriptLearningUnit: () => false,
  MAX_CONCURRENT_LEARNING_UNITS: 5,
}))

vi.mock('@/lib/offline/daily-practice.repository', () => ({
  restorePackDailyPractice: vi.fn(async () => undefined),
}))

vi.mock('@/lib/offline', () => ({
  learningRepository: {
    enrollUnit: (...args: unknown[]) => mocks.enrollRepo(...args),
    refreshMyUnits: () => mocks.refreshMyUnits(),
    getMyUnits: vi.fn(async () => []),
    getCachedMyUnits: vi.fn(async () => [
      { id: 'pack-1' },
      { id: 'pack-2' },
      { id: 'pack-3' },
      { id: 'pack-4' },
      { id: 'pack-5' },
    ]),
  },
  learningPackService: {
    installUnit: (...args: unknown[]) => mocks.installUnit(...args),
    listInstalled: () => mocks.listInstalled(),
    drainPackGcQueue: vi.fn(async () => undefined),
    uninstallMetadata: vi.fn(async () => undefined),
  },
}))

import { useLearningStore } from '../learning.store'

async function flushQueue() {
  for (let i = 0; i < 6; i++) {
    await Promise.resolve()
  }
}

describe('learning.store cellular pre-check & shop TTL', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.hasFs = true
    mocks.connectionType = 'cellular'
    mocks.wifiOnlyMedia = true
    mocks.confirmCellular.mockResolvedValue(false)
    mocks.enrollRepo.mockResolvedValue(undefined)
    mocks.installUnit.mockImplementation((_id: string, _onProgress?: unknown, signal?: AbortSignal) => new Promise<void>((_resolve, reject) => {
      signal?.addEventListener('abort', () => {
        const err = new Error('aborted')
        err.name = 'AbortError'
        reject(err)
      })
    }))
    useLearningStore.getState().resetUserState()
    useLearningStore.setState({ downloadTasks: [], packInstallingIds: [], downloadedPacks: [] })
  })

  it('blocks enrollUnit on cellular when wifiOnlyMedia=true without calling repository', async () => {
    const ok = await useLearningStore.getState().enrollUnit('pack-1', 'Pack 1')
    expect(ok).toBe(false)
    expect(mocks.enrollRepo).not.toHaveBeenCalled()
    expect(mocks.toastError).toHaveBeenCalledWith('profile.wifiOnlyBlockedHint')
    expect(useLearningStore.getState().downloadTasks).toHaveLength(0)
  })

  it('prompts only once when user confirms cellular download with wifiOnlyMedia=false', async () => {
    mocks.wifiOnlyMedia = false
    mocks.confirmCellular.mockResolvedValue(true)

    const ok = await useLearningStore.getState().enrollUnit('pack-2', 'Pack 2')
    await flushQueue()

    expect(ok).toBe(true)
    expect(mocks.enrollRepo).toHaveBeenCalledWith('pack-2', null)
    expect(mocks.confirmCellular).toHaveBeenCalledTimes(1)
    expect(mocks.installUnit).toHaveBeenCalledTimes(1)

    // Release the queue worker for subsequent tests.
    useLearningStore.getState().cancelPackTask('pack-2')
    await flushQueue()
  })

  it('blocks a queued Wi-Fi task when network switches to cellular before execution', async () => {
    mocks.connectionType = 'wifi'
    mocks.wifiOnlyMedia = true

    expect(await useLearningStore.getState().enrollUnit('pack-1', 'Pack 1')).toBe(true)
    await flushQueue()
    expect(await useLearningStore.getState().enrollUnit('pack-5', 'Pack 5')).toBe(true)

    // Switch to cellular while pack-5 is queued behind pack-1, then cancel pack-1 so queue advances immediately.
    mocks.connectionType = 'cellular'
    useLearningStore.getState().cancelPackTask('pack-1')
    await flushQueue()

    expect(mocks.toastError).toHaveBeenCalledWith('profile.wifiOnlyBlockedHint')
    expect(useLearningStore.getState().downloadTasks.some((t) => t.packId === 'pack-5')).toBe(false)
    expect(mocks.installUnit).toHaveBeenCalledTimes(1)
  })

  it('returns false when user cancels cellular confirmation dialog', async () => {
    mocks.wifiOnlyMedia = false
    mocks.confirmCellular.mockResolvedValue(false)

    const ok = await useLearningStore.getState().enrollUnit('pack-3', 'Pack 3')
    expect(ok).toBe(false)
    expect(mocks.enrollRepo).not.toHaveBeenCalled()
    expect(useLearningStore.getState().downloadTasks).toHaveLength(0)
  })

  it('keeps paused task intact when resumePackTask is blocked on cellular', async () => {
    useLearningStore.setState({
      downloadTasks: [{ packId: 'pack-4', title: 'Pack 4', progress: 30, status: 'paused' }],
    })

    await useLearningStore.getState().resumePackTask('pack-4')
    await flushQueue()

    expect(mocks.toastError).toHaveBeenCalledWith('profile.wifiOnlyBlockedHint')
    expect(useLearningStore.getState().downloadTasks).toEqual([
      expect.objectContaining({ packId: 'pack-4', status: 'paused', progress: 30 }),
    ])
  })

  it('skips duplicate refreshShop within TTL when force=false and params match', async () => {
    mocks.getUnits.mockResolvedValue({ list: [{ id: 'u1' }], total: 1, page: 1 })

    await useLearningStore.getState().refreshShop({ excludePackageType: 'story', force: false })
    await useLearningStore.getState().refreshShop({ excludePackageType: 'story', force: false })
    expect(mocks.getUnits).toHaveBeenCalledTimes(1)

    await useLearningStore.getState().refreshShop({ excludePackageType: 'story', tag: 'work', force: false })
    expect(mocks.getUnits).toHaveBeenCalledTimes(2)
  })
})
