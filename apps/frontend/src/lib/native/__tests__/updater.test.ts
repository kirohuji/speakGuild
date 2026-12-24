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
  capReset: vi.fn(),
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
  liveReset: vi.fn(),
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
    reset: mocks.capReset,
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
    reset: mocks.liveReset,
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

import { __resetUpdaterStateForTests, updater } from '../updater'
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
    __resetUpdaterStateForTests()
    storage.clear()
    mocks.platform = 'ios'
    mocks.capCurrent.mockResolvedValue({ bundle: { id: 'bundle-cur', version: '1.0.0' }, native: '1.0.0' })
    mocks.capGetNextBundle.mockResolvedValue(null)
    mocks.capSetBundleError.mockResolvedValue({})
    mocks.capDelete.mockResolvedValue({})
    mocks.capReload.mockResolvedValue(undefined)
    mocks.capReset.mockResolvedValue(undefined)
    mocks.capNext.mockResolvedValue({})
    mocks.capDownload.mockResolvedValue({ id: 'bundle-new', version: '1.0.4' })
    mocks.liveGetCurrentBundle.mockResolvedValue({ bundleId: '1.0.0' })
    mocks.liveGetNextBundle.mockResolvedValue({ bundleId: null })
    mocks.liveSetNextBundle.mockResolvedValue(undefined)
    mocks.liveDeleteBundle.mockResolvedValue(undefined)
    mocks.liveReload.mockResolvedValue(undefined)
    mocks.liveReset.mockResolvedValue(undefined)
    mocks.liveDownloadBundle.mockResolvedValue(undefined)
    mocks.fetch.mockResolvedValue({ ok: true, status: 200, json: async () => ({ message: 'No update available' }) })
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
    expect(mocks.liveReset).not.toHaveBeenCalled()
  })

  it('reports isBuiltin accurately for mobile and electron and forwards it to checkUpdate', async () => {
    mocks.platform = 'ios'
    mocks.capCurrent.mockResolvedValueOnce({ bundle: { id: 'builtin', version: '1.0.0' }, native: '1.0.0' })
    expect((await updater.getCurrent()).isBuiltin).toBe(true)

    mocks.capCurrent.mockResolvedValue({ bundle: { id: 'bundle-103', version: '1.0.3' }, native: '1.0.0' })
    await updater.checkUpdate()
    const mobileBody = JSON.parse(mocks.fetch.mock.calls[0][1].body)
    expect(mobileBody.isBuiltin).toBe(false)
    expect(mobileBody.currentBundleVersion).toBe('1.0.3')
    expect(mobileBody.platform).toBe('ios')

    mocks.platform = 'android'
    await updater.checkUpdate()
    const androidBody = JSON.parse(mocks.fetch.mock.calls[1][1].body)
    expect(androidBody.platform).toBe('android')

    mocks.platform = 'electron'
    mocks.liveGetCurrentBundle.mockResolvedValue({ bundleId: null })
    await updater.checkUpdate()
    const electronBody = JSON.parse(mocks.fetch.mock.calls[2][1].body)
    expect(electronBody.isBuiltin).toBe(true)
    expect(electronBody.currentBundleVersion).toBe('1.0.0')
  })

  it('schedules electron rollback via LiveUpdate.reset() without reloading, and stays idempotent', async () => {
    mocks.platform = 'electron'
    mocks.liveGetCurrentBundle.mockResolvedValue({ bundleId: '1.0.3' })
    mocks.fetch.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ message: 'No update available', rollbackToBuiltin: true }),
    })

    await updater.checkUpdate()
    await updater.checkUpdate()

    expect(mocks.liveReset).toHaveBeenCalledTimes(1)
    expect(mocks.liveReload).not.toHaveBeenCalled()
    expect(mocks.liveDeleteBundle).not.toHaveBeenCalled()
  })

  it('schedules mobile rollback via CapacitorUpdater.next(builtin) without calling reset(), and stays idempotent', async () => {
    mocks.platform = 'ios'
    mocks.capCurrent.mockResolvedValue({ bundle: { id: 'bundle-103', version: '1.0.3' }, native: '1.0.0' })
    mocks.capGetNextBundle.mockResolvedValue(null)
    mocks.fetch.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ message: 'No update available', rollbackToBuiltin: true }),
    })

    await updater.checkUpdate()
    await updater.checkUpdate()

    expect(mocks.capNext).toHaveBeenCalledTimes(1)
    expect(mocks.capNext).toHaveBeenCalledWith({ id: 'builtin' })
    expect(mocks.capReset).not.toHaveBeenCalled()
    expect(mocks.capReload).not.toHaveBeenCalled()
  })

  it('skips mobile next(builtin) when native next bundle is already builtin', async () => {
    mocks.platform = 'ios'
    mocks.capCurrent.mockResolvedValue({ bundle: { id: 'bundle-103', version: '1.0.3' }, native: '1.0.0' })
    mocks.capGetNextBundle.mockResolvedValue({ id: 'builtin', version: '1.0.0' })
    mocks.fetch.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ message: 'No update available', rollbackToBuiltin: true }),
    })

    await updater.checkUpdate()

    expect(mocks.capNext).not.toHaveBeenCalled()
    expect(mocks.capReset).not.toHaveBeenCalled()
  })

  it('never schedules rollback when current bundle is already builtin', async () => {
    mocks.fetch.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ message: 'No update available', rollbackToBuiltin: true }),
    })

    mocks.platform = 'ios'
    mocks.capCurrent.mockResolvedValue({ bundle: { id: 'builtin', version: '1.0.0' }, native: '1.0.0' })
    await updater.checkUpdate()
    expect(mocks.capNext).not.toHaveBeenCalled()
    expect(mocks.capReset).not.toHaveBeenCalled()

    mocks.platform = 'electron'
    mocks.liveGetCurrentBundle.mockResolvedValue({ bundleId: null })
    await updater.checkUpdate()
    expect(mocks.liveReset).not.toHaveBeenCalled()
  })

  it('clears a stale pending OTA before scheduling rollback to builtin', async () => {
    mocks.platform = 'electron'
    mocks.liveGetCurrentBundle.mockResolvedValue({ bundleId: '1.0.3' })
    mocks.liveGetNextBundle.mockResolvedValue({ bundleId: '1.0.4' })
    storage.setItem('manyu-pending-downloaded-update', JSON.stringify({ version: '1.0.4', bundleId: '1.0.4' }))
    mocks.fetch.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ message: 'No update available', rollbackToBuiltin: true }),
    })

    await updater.checkUpdate()

    expect(mocks.liveSetNextBundle).toHaveBeenCalledWith({ bundleId: '1.0.3' })
    expect(mocks.liveDeleteBundle).toHaveBeenCalledWith({ bundleId: '1.0.4' })
    expect(mocks.liveReset).toHaveBeenCalledTimes(1)
    expect(mocks.liveSetNextBundle.mock.invocationCallOrder[0]).toBeLessThan(mocks.liveReset.mock.invocationCallOrder[0])
    expect(storage.getItem('manyu-pending-downloaded-update')).toBeNull()
  })

  it('does not roll back or clear pending update on HTTP error or network failure', async () => {
    storage.setItem('manyu-pending-downloaded-update', JSON.stringify({ version: '1.0.4', bundleId: 'bundle-104' }))
    mocks.capGetNextBundle.mockResolvedValue({ id: 'bundle-104', version: '1.0.4' })

    mocks.fetch.mockResolvedValueOnce({
      ok: false,
      status: 502,
      json: async () => ({ rollbackToBuiltin: true }),
    })
    await updater.checkUpdate()

    mocks.fetch.mockRejectedValueOnce(new Error('offline'))
    await updater.checkUpdate()

    expect(mocks.capNext).not.toHaveBeenCalled()
    expect(mocks.capReset).not.toHaveBeenCalled()
    expect(mocks.capDelete).not.toHaveBeenCalled()
    expect(storage.getItem('manyu-pending-downloaded-update')).not.toBeNull()
  })

  it('degrades gracefully when native rollback rejects', async () => {
    mocks.platform = 'electron'
    mocks.liveGetCurrentBundle.mockResolvedValue({ bundleId: '1.0.3' })
    mocks.liveReset.mockRejectedValueOnce(new Error('unsupported'))
    mocks.fetch.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ message: 'No update available', rollbackToBuiltin: true }),
    })

    await expect(updater.checkUpdate()).resolves.toEqual({})
    // Because reset failed, a subsequent check retries instead of being stuck as scheduled.
    await expect(updater.checkUpdate()).resolves.toEqual({})
    expect(mocks.liveReset).toHaveBeenCalledTimes(2)
  })

  it('upgrades normally and resets rollback idempotency when a newer bundle is later published', async () => {
    mocks.platform = 'electron'
    mocks.liveGetCurrentBundle.mockResolvedValue({ bundleId: '1.0.3' })
    mocks.fetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({ message: 'No update available', rollbackToBuiltin: true }),
    })
    await updater.checkUpdate()
    expect(mocks.liveReset).toHaveBeenCalledTimes(1)

    mocks.fetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({ version: '1.0.4', url: 'https://cos.example.com/1.0.4.zip', isMandatory: false, shouldNotify: false }),
    })
    const upgradeRes = await updater.checkUpdate()
    expect(upgradeRes.newVersion).toBe('1.0.4')
    expect(mocks.liveSetNextBundle).toHaveBeenCalledWith({ bundleId: '1.0.4' })

    // If 1.0.4 is later unpublished before relaunch, rollback can be scheduled again.
    mocks.liveGetNextBundle.mockResolvedValue({ bundleId: '1.0.4' })
    mocks.fetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({ message: 'No update available', rollbackToBuiltin: true }),
    })
    await updater.checkUpdate()
    expect(mocks.liveReset).toHaveBeenCalledTimes(2)
  })
})
