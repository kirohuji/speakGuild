import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  waitForPendingWrites: vi.fn(async () => undefined),
  invalidatePlans: vi.fn(),
  flush: vi.fn(async () => ({ synced: 1, failed: 0, skipped: 0, remaining: 0, operations: {} })),
  clearPackPracticeProgress: vi.fn(async () => undefined),
  quitUnit: vi.fn(async () => undefined),
  uninstall: vi.fn(async () => undefined),
  listInstalled: vi.fn(async () => [] as Array<{ packId: string; status: string; version: number; title: string }>),
  refreshMyUnits: vi.fn(async () => []),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
  calls: [] as string[],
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
  useDailyPracticeStore: {
    getState: () => ({
      reset: vi.fn(),
      invalidatePlans: () => mocks.invalidatePlans(),
      waitForPendingWrites: () => mocks.waitForPendingWrites(),
    }),
  },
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
  restorePackDailyPractice: vi.fn(async () => undefined),
}))

vi.mock('@/lib/offline/offline-sync.service', () => ({
  offlineSyncService: {
    flush: (...args: unknown[]) => mocks.flush(...args),
  },
}))

vi.mock('@/lib/offline', () => ({
  learningRepository: {
    enrollUnit: vi.fn(),
    refreshMyUnits: () => mocks.refreshMyUnits(),
    getMyUnits: vi.fn(async () => []),
    getCachedMyUnits: vi.fn(async () => [{ id: 'pack-1' }]),
    clearPackPracticeProgress: (...args: unknown[]) => mocks.clearPackPracticeProgress(...args),
    quitUnit: (...args: unknown[]) => mocks.quitUnit(...args),
  },
  learningPackService: {
    installUnit: vi.fn(async () => undefined),
    installDelta: vi.fn(async () => undefined),
    listInstalled: () => mocks.listInstalled(),
    drainPackGcQueue: vi.fn(async () => undefined),
    uninstallMetadata: vi.fn(async () => undefined),
    uninstall: (...args: unknown[]) => mocks.uninstall(...args),
  },
}))

import { useLearningStore } from '../learning.store'

describe('learning.store quitUnit', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.calls = []
    mocks.waitForPendingWrites.mockImplementation(async () => {
      mocks.calls.push('wait')
    })
    mocks.flush.mockImplementation(async (types?: unknown) => {
      mocks.calls.push('flush')
      expect(types).toBeInstanceOf(Set)
      expect((types as Set<string>).has('daily_practice')).toBe(true)
      return { synced: 1, failed: 0, skipped: 0, remaining: 0, operations: {} }
    })
    mocks.clearPackPracticeProgress.mockImplementation(async () => {
      mocks.calls.push('clear')
    })
    mocks.quitUnit.mockImplementation(async () => {
      mocks.calls.push('quit')
    })
    mocks.uninstall.mockImplementation(async () => {
      mocks.calls.push('uninstall')
    })
    useLearningStore.getState().resetUserState()
    useLearningStore.setState({
      myUnits: [{ id: 'pack-1', title: 'Pack 1' } as any],
      downloadTasks: [],
      packInstallingIds: [],
      downloadedPacks: [{ packId: 'pack-1', status: 'installed', version: 1, title: 'Pack 1' } as any],
      availablePackUpdates: [],
    })
  })

  it('waits for local writes and flushes daily_practice before clearing local progress', async () => {
    await useLearningStore.getState().quitUnit('pack-1')

    expect(mocks.calls).toEqual(['wait', 'flush', 'clear', 'quit', 'uninstall'])
    expect(mocks.clearPackPracticeProgress).toHaveBeenCalledWith('pack-1')
    expect(mocks.quitUnit).toHaveBeenCalledWith('pack-1')
    expect(mocks.uninstall).toHaveBeenCalled()
  })

  it('still clears local progress and keeps going when flush fails', async () => {
    mocks.flush.mockImplementation(async () => {
      mocks.calls.push('flush')
      throw new Error('offline')
    })

    await useLearningStore.getState().quitUnit('pack-1')

    expect(mocks.calls).toEqual(['wait', 'flush', 'clear', 'quit', 'uninstall'])
    expect(mocks.toastSuccess).toHaveBeenCalled()
  })
})
