import { useEffect, type ReactNode } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { isCapacitorMobile } from '@/lib/native'
import { useIsMobile } from '@/hooks/use-mobile'
import { useSearchStore } from '@/stores/search.store'

type SwipeDirection = 'left' | 'right'

const PRIMARY_ROUTES = ['/', '/today', '/learning', '/expressions'] as const
const MIN_SWIPE_DISTANCE = 70
const MAX_VERTICAL_DRIFT = 90
const EDGE_GUARD = 12
/** Pull-to-open word search (like pull-to-refresh). */
const MIN_PULL_DOWN = 28
const MAX_PULL_HORIZONTAL = 90
const PULL_LOCK_DY = 8

function normalizePath(pathname: string) {
  if (pathname !== '/' && pathname.endsWith('/')) return pathname.slice(0, -1)
  return pathname
}

function isPrimaryRoute(pathname: string) {
  return (PRIMARY_ROUTES as readonly string[]).includes(normalizePath(pathname))
}

function isGestureBlockedTarget(target: EventTarget | null) {
  if (!(target instanceof HTMLElement)) return false

  const explicitBlock = target.closest(
    [
      'input',
      'textarea',
      'select',
      '[role="dialog"]',
      '[role="slider"]',
      '[data-mobile-gesture-block]',
      '[data-horizontal-scroll]',
      '.overflow-x-auto',
      '.scrollbar-hide',
    ].join(','),
  )
  if (explicitBlock) return true

  if (target.closest('[data-mobile-gesture-allow]')) return false

  const interactive = target.closest(
    [
      'button',
      'a',
      '[role="button"]',
    ].join(','),
  )
  if (interactive) return true
  return false
}

/** Pull-down search: only hard-block typing / open dialogs / explicit blocks. */
function isPullSearchBlockedTarget(target: EventTarget | null) {
  if (!(target instanceof HTMLElement)) return false
  return Boolean(
    target.closest(
      [
        'input',
        'textarea',
        'select',
        '[role="dialog"]',
        '[role="slider"]',
        '[data-mobile-gesture-block]',
      ].join(','),
    ),
  )
}

function hasOpenOverlay() {
  return Boolean(
    document.querySelector(
      [
        '[role="dialog"][data-state="open"]',
        '[data-radix-popper-content-wrapper]',
        '[data-mobile-gesture-block="true"]',
      ].join(','),
    ),
  )
}

function getPrimaryNavigation(pathname: string, direction: SwipeDirection) {
  const current = normalizePath(pathname)
  const index = PRIMARY_ROUTES.indexOf(current as (typeof PRIMARY_ROUTES)[number])
  if (index < 0) return null

  const nextIndex = direction === 'left' ? index + 1 : index - 1
  return PRIMARY_ROUTES[nextIndex] ?? null
}

function shouldLetExpressionTabsHandle(pathname: string) {
  return normalizePath(pathname) === '/expressions'
    && document.body.dataset.mobileExpressionTab
    && document.body.dataset.mobileExpressionTab !== 'words'
}

function shouldBackInsteadOfPrimary(pathname: string) {
  const current = normalizePath(pathname)
  if (current.startsWith('/admin') || current.startsWith('/auth') || current === '/portal' || current === '/company') {
    return false
  }
  return !isPrimaryRoute(current)
}

function getMainScrollTop() {
  const main = document.querySelector('main')
  if (main instanceof HTMLElement) return main.scrollTop
  return window.scrollY || document.documentElement.scrollTop || 0
}

export function MobileGestureProvider({ children }: { children: ReactNode }) {
  const navigate = useNavigate()
  const location = useLocation()
  const isMobile = useIsMobile()
  const openSearch = useSearchStore((s) => s.openSearch)
  const searchOpen = useSearchStore((s) => s.open)

  // Horizontal: native primary tab / back swipe
  useEffect(() => {
    if (!isCapacitorMobile()) return

    let startX = 0
    let startY = 0
    let startTime = 0
    let blocked = false

    const onTouchStart = (event: TouchEvent) => {
      const touch = event.touches[0]
      if (!touch) return

      startX = touch.clientX
      startY = touch.clientY
      startTime = Date.now()
      blocked = isGestureBlockedTarget(event.target) || hasOpenOverlay()

      if (startX < EDGE_GUARD || startX > window.innerWidth - EDGE_GUARD) {
        blocked = true
      }
    }

    const onTouchEnd = (event: TouchEvent) => {
      if (blocked) return

      const touch = event.changedTouches[0]
      if (!touch) return

      const dx = touch.clientX - startX
      const dy = touch.clientY - startY
      const absX = Math.abs(dx)
      const absY = Math.abs(dy)

      if (absX < MIN_SWIPE_DISTANCE || absY > MAX_VERTICAL_DRIFT || absX < absY * 1.4) return

      const direction: SwipeDirection = dx < 0 ? 'left' : 'right'
      const elapsed = Date.now() - startTime
      if (elapsed > 850 && absX < 120) return

      if (direction === 'right' && shouldBackInsteadOfPrimary(location.pathname)) {
        navigate(-1)
        return
      }

      if (shouldLetExpressionTabsHandle(location.pathname)) {
        return
      }

      const nextPath = getPrimaryNavigation(location.pathname, direction)
      if (nextPath) {
        navigate(nextPath)
      }
    }

    window.addEventListener('touchstart', onTouchStart, { passive: true })
    window.addEventListener('touchend', onTouchEnd, { passive: true })

    return () => {
      window.removeEventListener('touchstart', onTouchStart)
      window.removeEventListener('touchend', onTouchEnd)
    }
  }, [location.pathname, navigate])

  // Vertical: page at top + pull down anywhere → word search.
  // Use non-passive touchmove + preventDefault so the browser cannot steal the
  // gesture for scrolling (that was firing pointercancel around dy≈10–17).
  useEffect(() => {
    if (!isMobile) return

    let startX = 0
    let startY = 0
    let tracking = false
    let locked = false
    let opened = false

    const reset = () => {
      tracking = false
      locked = false
      opened = false
    }

    const canStartPull = (target: EventTarget | null) => {
      if (searchOpen) return false
      if (!isPrimaryRoute(location.pathname)) return false
      if (hasOpenOverlay()) return false
      if (isPullSearchBlockedTarget(target)) return false
      if (getMainScrollTop() > 4) return false
      return true
    }

    const maybeOpen = (clientX: number, clientY: number) => {
      if (!tracking || opened) return false
      const dx = clientX - startX
      const dy = clientY - startY
      if (Math.abs(dx) > MAX_PULL_HORIZONTAL && dy < MIN_PULL_DOWN) {
        reset()
        return false
      }
      if (dy < MIN_PULL_DOWN) return false
      if (dy < Math.abs(dx) * 1.05) return false
      opened = true
      tracking = false
      openSearch()
      return true
    }

    const onTouchStart = (event: TouchEvent) => {
      reset()
      const touch = event.touches[0]
      if (!touch) return
      if (!canStartPull(event.target)) return
      startX = touch.clientX
      startY = touch.clientY
      tracking = true
    }

    const onTouchMove = (event: TouchEvent) => {
      if (!tracking || opened) return
      const touch = event.touches[0]
      if (!touch) return
      const dx = touch.clientX - startX
      const dy = touch.clientY - startY

      // Once clearly pulling down at page top, lock scroll so the browser
      // cannot cancel the gesture.
      if (!locked && dy > PULL_LOCK_DY && dy >= Math.abs(dx)) {
        locked = true
      }
      if (locked) {
        event.preventDefault()
      }

      maybeOpen(touch.clientX, touch.clientY)
    }

    const onTouchEnd = (event: TouchEvent) => {
      if (!tracking) return
      const touch = event.changedTouches[0]
      if (touch && !opened) maybeOpen(touch.clientX, touch.clientY)
      reset()
    }

    const onTouchCancel = () => {
      reset()
    }

    // Mouse / Chrome device-mode without touch emulation
    const onMouseDown = (event: MouseEvent) => {
      if (event.button !== 0) return
      // Prefer touch path when the device also emits touch events.
      if (window.matchMedia('(pointer: coarse)').matches) return
      reset()
      if (!canStartPull(event.target)) return
      startX = event.clientX
      startY = event.clientY
      tracking = true
    }

    const onMouseMove = (event: MouseEvent) => {
      if (!tracking || opened) return
      maybeOpen(event.clientX, event.clientY)
    }

    const onMouseUp = (event: MouseEvent) => {
      if (!tracking) return
      if (!opened) maybeOpen(event.clientX, event.clientY)
      reset()
    }

    window.addEventListener('touchstart', onTouchStart, { passive: true })
    window.addEventListener('touchmove', onTouchMove, { passive: false })
    window.addEventListener('touchend', onTouchEnd, { passive: true })
    window.addEventListener('touchcancel', onTouchCancel, { passive: true })
    window.addEventListener('mousedown', onMouseDown)
    window.addEventListener('mousemove', onMouseMove)
    window.addEventListener('mouseup', onMouseUp)

    return () => {
      window.removeEventListener('touchstart', onTouchStart)
      window.removeEventListener('touchmove', onTouchMove)
      window.removeEventListener('touchend', onTouchEnd)
      window.removeEventListener('touchcancel', onTouchCancel)
      window.removeEventListener('mousedown', onMouseDown)
      window.removeEventListener('mousemove', onMouseMove)
      window.removeEventListener('mouseup', onMouseUp)
    }
  }, [isMobile, location.pathname, openSearch, searchOpen])

  return <>{children}</>
}
