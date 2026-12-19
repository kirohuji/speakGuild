import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  installUnit: vi.fn(async () => undefined),
  restorePackDailyPractice: vi.fn(async () => undefined),
  listInstalled: vi.fn(async () => [] as Array<{ packId: string; status: string; version: number; title: string }>),
  refreshMyUnits: vi.fn(async () => []),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}))

vi.mock('@capacitor/network', () => ({
  Network: {
    getStatus: vi.fn(async () => ({ connected: true, connectionType: 'wifi' })),
  },
}))

vi.mock('@/lib/native/platform', () => ({
  hasAppFilesystem: () => false,
  isCapacitorMobile: () => false,
  isElectron: () => false,
}))

vi.mock('@/stores/preferences.store', () => ({
  usePreferencesStore: {
    getState: () => ({ wifiOnlyMedia: false }),
  },
}))

vi.mock('@/components/common/cellular-download-confirm-dialog', () => ({
  confirmCellularDownload: vi.fn(async () => true),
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
  localDb: { get: vi.fn(async () => null), put: vi.fn(), deleteWhere: vi.fn() },
}))

vi.mock('@/lib/offline/cover-cache', () => ({
  clearCoverCache: vi.fn(async () => undefined),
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
  learningApi: { getUnits: vi.fn() },
  isInProgressLearningUnit: (u: { status?: string }) => u.status !== 'completed',
  isScriptLearningUnit: () => false,
  MAX_CONCURRENT_LEARNING_UNITS: 5,
}))

vi.mock('@/lib/offline/daily-practice.repository', () => ({
  restorePackDailyPractice: (...args: unknown[]) => mocks.restorePackDailyPractice(...args),
}))

vi.mock('@/lib/offline', () => ({
  learningRepository: {
    enrollUnit: vi.fn(),
    refreshMyUnits: () => mocks.refreshMyUnits(),
    getMyUnits: vi.fn(async () => []),
    getCachedMyUnits: vi.fn(async () => [{ id: 'pack-1' }]),
  },
  learningPackService: {
    installUnit: (...args: unknown[]) => mocks.installUnit(...args),
    installDelta: vi.fn(async () => undefined),
    listInstalled: () => mocks.listInstalled(),
    drainPackGcQueue: vi.fn(async () => undefined),
    uninstallMetadata: vi.fn(async () => undefined),
  },
}))

import { useLearningStore } from '../learning.store'
import { useOfflineSyncStore } from '../offline-sync.store'

async function waitFor(predicate: () => boolean, timeoutMs = 2000) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    if (predicate()) return
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  throw new Error('timeout waiting for condition')
}

describe('learning.store pack install restore', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.listInstalled.mockResolvedValue([])
    mocks.installUnit.mockImplementation(async () => {
      mocks.listInstalled.mockResolvedValue([
        { packId: 'pack-1', status: 'installed', version: 1, title: 'Pack 1' },
      ])
    })
    mocks.restorePackDailyPractice.mockResolvedValue(undefined)
    useLearningStore.getState().resetUserState()
    useLearningStore.setState({
      myUnits: [{ id: 'pack-1', title: 'Pack 1' } as any],
      downloadTasks: [],
      packInstallingIds: [],
      downloadedPacks: [],
      availablePackUpdates: [],
    })
    useOfflineSyncStore.getState().setPackProgressRestorePending(false)
  })

  it('enters restoring_progress after install and only toasts after restore succeeds', async () => {
    let sawRestoreStep = false
    mocks.restorePackDailyPractice.mockImplementation(async () => {
      const task = useLearningStore.getState().downloadTasks.find((item) => item.packId === 'pack-1')
      sawRestoreStep = task?.step === 'restoring_progress'
      expect(useOfflineSyncStore.getState().packProgressRestorePending).toBe(true)
      expect(mocks.toastSuccess).not.toHaveBeenCalled()
    })

    await useLearningStore.getState().downloadUnitPack('pack-1')
    await waitFor(() => mocks.toastSuccess.mock.calls.length > 0)

    expect(mocks.installUnit).toHaveBeenCalledTimes(1)
    expect(mocks.restorePackDailyPractice).toHaveBeenCalledWith('pack-1')
    expect(sawRestoreStep).toBe(true)
    expect(useOfflineSyncStore.getState().packProgressRestorePending).toBe(false)
  })

  it('keeps the pack installed and retries restore only after a restore failure', async () => {
    mocks.restorePackDailyPractice.mockRejectedValueOnce(new Error('restore failed'))

    await useLearningStore.getState().downloadUnitPack('pack-1')
    await waitFor(() => useLearningStore.getState().downloadTasks.some((task) => task.status === 'error'))

    expect(mocks.installUnit).toHaveBeenCalledTimes(1)
    expect(mocks.listInstalled).toHaveBeenCalled()
    expect(useLearningStore.getState().downloadTasks[0]?.status).toBe('error')
    expect(mocks.toastSuccess).not.toHaveBeenCalled()

    mocks.restorePackDailyPractice.mockResolvedValue(undefined)
    await useLearningStore.getState().downloadUnitPack('pack-1')
    await waitFor(() => mocks.restorePackDailyPractice.mock.calls.length >= 2)

    expect(mocks.installUnit).toHaveBeenCalledTimes(1)
    expect(mocks.restorePackDailyPractice).toHaveBeenCalledTimes(2)
  })
})
