import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  platform: 'ios' as 'ios' | 'android' | 'electron' | 'web',
  capAddListener: vi.fn(),
  capNotifyAppReady: vi.fn(),
  capCurrent: vi.fn(),
  capGetNextBundle: vi.fn(),
  capSetBundleError: vi.fn(),
  capDelete: vi.fn(),
  capReload: vi.fn(),
  capDownload: vi.fn(),
  capNext: vi.fn(),
  capSet: vi.fn(),
  liveAddListener: vi.fn(async () => ({ remove: vi.fn() })),
  liveReady: vi.fn(),
  liveGetCurrentBundle: vi.fn(),
  liveGetNextBundle: vi.fn(),
  liveSetNextBundle: vi.fn(),
  liveDeleteBundle: vi.fn(),
  liveGetVersionName: vi.fn(async () => ({ versionName: '1.0.0' })),
  liveReload: vi.fn(),
  liveDownloadBundle: vi.fn(),
  appGetInfo: vi.fn(async () => ({ version: '1.0.0', build: '1' })),
  deviceGetInfo: vi.fn(async () => ({ model: 'iPhone', operatingSystem: 'ios', osVersion: '18.0' })),
  fetch: vi.fn(),
}))

vi.mock('@capgo/capacitor-updater', () => ({
  CapacitorUpdater: {
    addListener: mocks.capAddListener,
    notifyAppReady: mocks.capNotifyAppReady,
    current: mocks.capCurrent,
    getNextBundle: mocks.capGetNextBundle,
    setBundleError: mocks.capSetBundleError,
    delete: mocks.capDelete,
    reload: mocks.capReload,
    download: mocks.capDownload,
    next: mocks.capNext,
    set: mocks.capSet,
  },
}))

vi.mock('@capawesome/capacitor-live-update', () => ({
  LiveUpdate: {
    addListener: mocks.liveAddListener,
    ready: mocks.liveReady,
    getCurrentBundle: mocks.liveGetCurrentBundle,
    getNextBundle: mocks.liveGetNextBundle,
    setNextBundle: mocks.liveSetNextBundle,
    deleteBundle: mocks.liveDeleteBundle,
    getVersionName: mocks.liveGetVersionName,
    reload: mocks.liveReload,
    downloadBundle: mocks.liveDownloadBundle,
  },
}))

vi.mock('@capacitor/app', () => ({
  App: { getInfo: mocks.appGetInfo },
}))

vi.mock('@capacitor/device', () => ({
  Device: { getInfo: mocks.deviceGetInfo },
}))

vi.mock('../platform', () => ({
  getPlatform: () => mocks.platform,
  isCapacitorMobile: () => mocks.platform === 'ios' || mocks.platform === 'android',
  isElectron: () => mocks.platform === 'electron',
}))

import { updater } from '../updater'
import { useAppUpdateStore } from '@/stores/app-update.store'

function createStorage() {
  const map = new Map<string, string>()
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => { map.set(key, value) },
    removeItem: (key: string) => { map.delete(key) },
    clear: () => { map.clear() },
  }
}

describe('UpdaterService reload & pending bundle cleanup', () => {
  const storage = createStorage()
  const locationReload = vi.fn()

  beforeEach(() => {
    vi.clearAllMocks()
    storage.clear()
    mocks.platform = 'ios'
    mocks.capCurrent.mockResolvedValue({ bundle: { id: 'bundle-cur', version: '1.0.0' }, native: '1.0.0' })
    mocks.capGetNextBundle.mockResolvedValue(null)
    mocks.capSetBundleError.mockResolvedValue({})
    mocks.capDelete.mockResolvedValue({})
    mocks.capReload.mockResolvedValue(undefined)
    mocks.liveGetCurrentBundle.mockResolvedValue({ bundleId: '1.0.0' })
    mocks.liveGetNextBundle.mockResolvedValue({ bundleId: null })
    mocks.liveSetNextBundle.mockResolvedValue(undefined)
    mocks.liveDeleteBundle.mockResolvedValue(undefined)
    mocks.liveReload.mockResolvedValue(undefined)
    mocks.fetch.mockResolvedValue({ json: async () => ({ message: 'No update available' }) })
    vi.stubGlobal('localStorage', storage)
    vi.stubGlobal('fetch', mocks.fetch)
    vi.stubGlobal('window', { location: { reload: locationReload } })
  })

  it('dispatches reload() to CapacitorUpdater on mobile, LiveUpdate on electron, and falls back to location.reload', async () => {
    await updater.reload()
    expect(mocks.capReload).toHaveBeenCalledTimes(1)
    expect(locationReload).not.toHaveBeenCalled()

    mocks.capReload.mockRejectedValueOnce(new Error('native failure'))
    await updater.reload()
    expect(locationReload).toHaveBeenCalledTimes(1)

    mocks.platform = 'electron'
    await updater.reload()
    expect(mocks.liveReload).toHaveBeenCalledTimes(1)

    mocks.platform = 'web'
    await updater.reload()
    expect(locationReload).toHaveBeenCalledTimes(2)
  })

  it('clears localStorage and cancels pending mobile bundle via setBundleError + delete on noUpdate', async () => {
    storage.setItem('manyu-pending-downloaded-update', JSON.stringify({ version: '1.1.0', bundleId: 'bundle-next' }))
    mocks.capGetNextBundle.mockResolvedValue({ id: 'bundle-next', version: '1.1.0' })

    useAppUpdateStore.getState().bindUpdaterEvents(updater)
    useAppUpdateStore.setState({ status: 'ready', stage: 'ready', version: '1.1.0', dialogOpen: true })

    await updater.checkUpdate()

    expect(storage.getItem('manyu-pending-downloaded-update')).toBeNull()
    expect(mocks.capSetBundleError).toHaveBeenCalledWith({ id: 'bundle-next' })
    expect(mocks.capDelete).toHaveBeenCalledWith({ id: 'bundle-next' })
    expect(mocks.capNext).not.toHaveBeenCalled()
    expect(useAppUpdateStore.getState().status).toBe('idle')
    expect(useAppUpdateStore.getState().dialogOpen).toBe(false)
    expect(useAppUpdateStore.getState().version).toBe('')
  })

  it('skips setBundleError and delete when next bundle is builtin or current', async () => {
    mocks.capGetNextBundle.mockResolvedValueOnce({ id: 'builtin', version: 'builtin' })
    await updater.checkUpdate()
    expect(mocks.capSetBundleError).not.toHaveBeenCalled()
    expect(mocks.capDelete).not.toHaveBeenCalled()

    mocks.capGetNextBundle.mockResolvedValueOnce({ id: 'bundle-cur', version: '1.0.0' })
    await updater.checkUpdate()
    expect(mocks.capSetBundleError).not.toHaveBeenCalled()
    expect(mocks.capDelete).not.toHaveBeenCalled()
  })

  it('degrades gracefully when old native shell rejects setBundleError', async () => {
    storage.setItem('manyu-pending-downloaded-update', JSON.stringify({ version: '1.1.0', bundleId: 'bundle-next' }))
    mocks.capGetNextBundle.mockResolvedValue({ id: 'bundle-next', version: '1.1.0' })
    mocks.capSetBundleError.mockRejectedValueOnce(new Error('not enabled'))

    await expect(updater.checkUpdate()).resolves.toEqual({})
    expect(storage.getItem('manyu-pending-downloaded-update')).toBeNull()
    expect(mocks.capDelete).not.toHaveBeenCalled()
  })

  it('resets electron pending bundle to current and deletes it on noUpdate', async () => {
    mocks.platform = 'electron'
    mocks.liveGetCurrentBundle.mockResolvedValue({ bundleId: '1.0.0' })
    mocks.liveGetNextBundle.mockResolvedValue({ bundleId: '1.1.0' })

    await updater.checkUpdate()

    expect(mocks.liveSetNextBundle).toHaveBeenCalledWith({ bundleId: '1.0.0' })
    expect(mocks.liveDeleteBundle).toHaveBeenCalledWith({ bundleId: '1.1.0' })
  })
})
