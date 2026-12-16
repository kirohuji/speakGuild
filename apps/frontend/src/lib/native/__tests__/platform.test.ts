import { beforeEach, describe, expect, it, vi } from 'vitest'

const getPlatformMock = vi.fn()
const isNativePlatformMock = vi.fn()

vi.mock('@capacitor/core', () => ({
  Capacitor: {
    getPlatform: () => getPlatformMock(),
    isNativePlatform: () => isNativePlatformMock(),
  },
}))

describe('platform gates', () => {
  beforeEach(() => {
    vi.resetModules()
    getPlatformMock.mockReset()
    isNativePlatformMock.mockReset()
  })

  async function load() {
    return import('../platform')
  }

  it('web: browser-only gates', async () => {
    getPlatformMock.mockReturnValue('web')
    isNativePlatformMock.mockReturnValue(false)
    const p = await load()
    expect(p.isWeb()).toBe(true)
    expect(p.isElectron()).toBe(false)
    expect(p.isCapacitorMobile()).toBe(false)
    expect(p.hasAppFilesystem()).toBe(false)
    expect(p.isNative()).toBe(false)
  })

  it('ios: mobile + filesystem', async () => {
    getPlatformMock.mockReturnValue('ios')
    isNativePlatformMock.mockReturnValue(true)
    const p = await load()
    expect(p.isWeb()).toBe(false)
    expect(p.isElectron()).toBe(false)
    expect(p.isCapacitorMobile()).toBe(true)
    expect(p.hasAppFilesystem()).toBe(true)
    expect(p.isNative()).toBe(true)
  })

  it('electron: filesystem without mobile exclusives', async () => {
    getPlatformMock.mockReturnValue('electron')
    isNativePlatformMock.mockReturnValue(true)
    const p = await load()
    expect(p.isWeb()).toBe(false)
    expect(p.isElectron()).toBe(true)
    expect(p.isCapacitorMobile()).toBe(false)
    expect(p.hasAppFilesystem()).toBe(true)
    expect(p.isNative()).toBe(true)
  })
})
