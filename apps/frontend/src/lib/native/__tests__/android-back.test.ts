import { describe, expect, it } from 'vitest'
import { hasOpenOverlay, isAndroidExitRoute, normalizeAppPath } from '../android-back'

describe('android back helpers', () => {
  it('treats primary tabs and login as exit routes', () => {
    expect(isAndroidExitRoute('/')).toBe(true)
    expect(isAndroidExitRoute('/today')).toBe(true)
    expect(isAndroidExitRoute('/learning/')).toBe(true)
    expect(isAndroidExitRoute('/expressions')).toBe(true)
    expect(isAndroidExitRoute('/auth/login')).toBe(true)
    expect(isAndroidExitRoute('/member')).toBe(false)
    expect(normalizeAppPath('/today/')).toBe('/today')
  })

  it('detects open dialog overlays', () => {
    const openRoot = {
      querySelector: (selector: string) =>
        selector.includes('dialog') ? ({} as Element) : null,
    }
    const closedRoot = {
      querySelector: () => null,
    }
    expect(hasOpenOverlay(openRoot as ParentNode)).toBe(true)
    expect(hasOpenOverlay(closedRoot as ParentNode)).toBe(false)
  })
})
