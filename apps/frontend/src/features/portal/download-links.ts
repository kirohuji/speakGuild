/**
 * Portal「获取」入口链接。
 * 面向用户展示时用 App Store / 网页版 / Windows / macOS，不暴露 Electron 等实现名词。
 */

function trimEnv(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function stripHashAndTrailingSlash(url: string): string {
  return url.replace(/\/$/, '').replace(/#.*$/, '').replace(/\/$/, '')
}

/** App Store 正式页（VITE_APP_STORE_URL） */
export function getAppStoreUrl(): string {
  return trimEnv(import.meta.env.VITE_APP_STORE_URL)
}

/** 网页版对外地址（展示用） */
export function getWebAppUrl(): string {
  const fromEnv = trimEnv(import.meta.env.VITE_PUBLIC_WEB_URL)
    || trimEnv(import.meta.env.VITE_INVITE_BASE_URL)
  if (fromEnv) return stripHashAndTrailingSlash(fromEnv)
  if (typeof window !== 'undefined') return window.location.origin
  return ''
}

export type AppReleasePlatform = 'android' | 'windows' | 'mac_arm64' | 'mac_x64'

export interface PortalAppRelease {
  platform: AppReleasePlatform
  version: string
  versionCode: number | null
  releaseNotes: string | null
  filename: string
  size: number
  downloadUrl: string
}

export function resolveReleaseDownloadUrl(downloadUrl: string): string {
  if (!downloadUrl) return ''
  if (/^https?:\/\//i.test(downloadUrl)) return downloadUrl
  const apiBase = trimEnv(import.meta.env.VITE_API_BASE_URL)
  if (/^https?:\/\//i.test(apiBase)) {
    return new URL(downloadUrl, new URL(apiBase).origin).toString()
  }
  return downloadUrl
}

export type PortalPlatformHint = 'android' | 'windows' | 'mac' | 'web'
export type DesktopOsHint = 'windows' | 'mac'

function isIpadOsDesktopUa(): boolean {
  if (typeof navigator === 'undefined') return false
  return navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1
}

/** 桌面版 switch 默认：Windows / macOS（手机/平板等非桌面环境回退 windows） */
export function detectDesktopOs(): DesktopOsHint {
  if (typeof navigator === 'undefined') return 'windows'

  const uaData = (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData
  const platformHint = (uaData?.platform || navigator.platform || '').toLowerCase()
  if (platformHint.includes('win')) return 'windows'
  if (platformHint.includes('mac') && !isIpadOsDesktopUa()) return 'mac'

  const ua = navigator.userAgent || ''
  if (/Windows|Win64|Win32|WOW64/i.test(ua)) return 'windows'
  if (/Macintosh|Mac OS X/i.test(ua) && !isIpadOsDesktopUa()) return 'mac'
  return 'windows'
}

/** 根据 UA 给出推荐平台（猜错也无妨，其它入口仍可见） */
export function detectRecommendedPlatform(): PortalPlatformHint {
  if (typeof navigator === 'undefined') return 'web'
  const ua = navigator.userAgent || ''
  // App Store 上架前，iPhone 和 iPad 默认推荐网页版。
  if (/iPhone|iPad|iPod/i.test(ua) || isIpadOsDesktopUa()) return 'web'
  if (/Android/i.test(ua)) return 'android'
  if (/Windows|Win64|Win32|WOW64/i.test(ua)) return 'windows'
  if (/Macintosh|Mac OS X/i.test(ua)) return 'mac'
  return 'web'
}
