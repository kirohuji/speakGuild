import { useSearchStore } from '@/stores/search.store'

export const ANDROID_EXIT_ROUTES = ['/', '/today', '/learning', '/expressions', '/auth/login'] as const

export function normalizeAppPath(pathname: string) {
  if (pathname !== '/' && pathname.endsWith('/')) return pathname.slice(0, -1)
  return pathname
}

export function isAndroidExitRoute(pathname: string) {
  return (ANDROID_EXIT_ROUTES as readonly string[]).includes(normalizeAppPath(pathname))
}

export function hasOpenOverlay(root: ParentNode = document) {
  return Boolean(
    root.querySelector('[role="dialog"][data-state="open"]')
    || root.querySelector('[role="alertdialog"][data-state="open"]')
    || root.querySelector('[data-vaul-drawer][data-state="open"]')
    || root.querySelector('[data-slot="drawer-content"][data-state="open"]'),
  )
}

export function dismissTopOverlay() {
  const search = useSearchStore.getState()
  if (search.open) {
    search.closeSearch()
    return true
  }

  if (!hasOpenOverlay()) return false

  document.dispatchEvent(new KeyboardEvent('keydown', {
    key: 'Escape',
    code: 'Escape',
    bubbles: true,
  }))
  return true
}
