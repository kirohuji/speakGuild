import { useEffect, type ReactNode } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { isCapacitorMobile } from '@/lib/native'
import { useIsMobile } from '@/hooks/use-mobile'
import { useSearchStore } from '@/stores/search.store'

type SwipeDirection = 'left' | 'right'

const PRIMARY_ROUTES = ['/', '/today', '/learning', '/expressions'] as const
const MIN_SWIPE_DISTANCE = 70
const MAX_VERTICAL_DRIFT = 90
const EDGE_GUARD = 4
const LOCK_SLOP = 5
const HORIZONTAL_LOCK_RATIO = 1.15
const MAX_SCROLL_DRIFT = 12
/** Pull-to-open word search (like pull-to-refresh). */
const MIN_PULL_DOWN = 28
const MAX_PULL_HORIZONTAL = 90
const PULL_LOCK_DY = 8

type GesturePhase = 'idle' | 'pending' | 'horizontal' | 'vertical-pull' | 'native'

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

function findVerticalScroller(target: EventTarget | null): HTMLElement | null {
  let node = target instanceof HTMLElement ? target : null
  while (node && node !== document.body && node !== document.documentElement) {
    if (node.scrollHeight > node.clientHeight + 1) {
      const overflowY = window.getComputedStyle(node).overflowY
      if (overflowY === 'auto' || overflowY === 'scroll' || overflowY === 'overlay') {
        return node
      }
    }
    node = node.parentElement
  }
  const main = document.querySelector('main')
  return main instanceof HTMLElement ? main : null
}

function getScrollTop(scroller: HTMLElement | null) {
  if (scroller) return scroller.scrollTop
  return window.scrollY || document.documentElement.scrollTop || 0
}

function hasHorizontalTarget(pathname: string, direction: SwipeDirection) {
  if (direction === 'right' && shouldBackInsteadOfPrimary(pathname)) return true
  if (shouldLetExpressionTabsHandle(pathname)) return false
  return Boolean(getPrimaryNavigation(pathname, direction))
}

export function MobileGestureProvider({ children }: { children: ReactNode }) {
  const navigate = useNavigate()
  const location = useLocation()
  const isMobile = useIsMobile()
  const openSearch = useSearchStore((s) => s.openSearch)
  const searchOpen = useSearchStore((s) => s.open)

  // Single touch state machine combining:
  // 1) Horizontal tab / back swipe (Capacitor mobile) with early axis lock so
  //    iOS does not jitter vertically during a horizontal drag.
  // 2) Vertical pull-down at page top -> word search (mobile).
  useEffect(() => {
    const enableHorizontal = isCapacitorMobile()
    const enablePull = isMobile
    if (!enableHorizontal && !enablePull) return

    let phase: GesturePhase = 'idle'
    let startX = 0
    let startY = 0
    let startTime = 0
    let startScrollTop = 0
    let scroller: HTMLElement | null = null
    let canHorizontal = false
    let canPull = false
    let openedPull = false
    let mouseTracking = false

    const resetTouch = () => {
      phase = 'idle'
      scroller = null
      canHorizontal = false
      canPull = false
      openedPull = false
    }

    const canStartPull = (target: EventTarget | null, activeScroller: HTMLElement | null) => {
      if (!enablePull || searchOpen) return false
      if (!isPrimaryRoute(location.pathname)) return false
      if (hasOpenOverlay()) return false
      if (isPullSearchBlockedTarget(target)) return false
      if (getScrollTop(activeScroller) > 4) return false
      return true
    }

    const maybeOpenPull = (clientX: number, clientY: number) => {
      if (openedPull) return false
      const dx = clientX - startX
      const dy = clientY - startY
      if (Math.abs(dx) > MAX_PULL_HORIZONTAL && dy < MIN_PULL_DOWN) {
        return false
      }
      if (dy < MIN_PULL_DOWN) return false
      if (dy < Math.abs(dx) * 1.05) return false
      openedPull = true
      openSearch()
      return true
    }

    const onTouchStart = (event: TouchEvent) => {
      resetTouch()
      if (event.touches.length !== 1) return
      const touch = event.touches[0]
      if (!touch) return

      startX = touch.clientX
      startY = touch.clientY
      startTime = Date.now()
      scroller = findVerticalScroller(event.target)
      startScrollTop = getScrollTop(scroller)

      const overlayOpen = hasOpenOverlay()
      const inEdgeGuard = startX < EDGE_GUARD || startX > window.innerWidth - EDGE_GUARD
      canHorizontal = enableHorizontal && !overlayOpen && !inEdgeGuard && !isGestureBlockedTarget(event.target)
      canPull = !overlayOpen && canStartPull(event.target, scroller)

      if (canHorizontal || canPull) {
        phase = 'pending'
      }
    }

    const onTouchMove = (event: TouchEvent) => {
      if (phase === 'idle' || phase === 'native') return
      if (event.touches.length !== 1) {
        resetTouch()
        return
      }
      const touch = event.touches[0]
      if (!touch) return

      if (phase === 'horizontal') {
        if (event.cancelable) event.preventDefault()
        return
      }

      if (phase === 'vertical-pull') {
        if (event.cancelable) event.preventDefault()
        if (maybeOpenPull(touch.clientX, touch.clientY)) {
          resetTouch()
        }
        return
      }

      const dx = touch.clientX - startX
      const dy = touch.clientY - startY
      const absX = Math.abs(dx)
      const absY = Math.abs(dy)
      if (absX < LOCK_SLOP && absY < LOCK_SLOP) return

      if (canHorizontal && absX > absY * HORIZONTAL_LOCK_RATIO) {
        const direction: SwipeDirection = dx < 0 ? 'left' : 'right'
        if (hasHorizontalTarget(location.pathname, direction) && event.cancelable) {
          phase = 'horizontal'
          event.preventDefault()
        } else {
          // No route in this direction, or iOS already claimed native scrolling.
          phase = 'native'
        }
        return
      }

      if (canPull && dy > 0 && dy >= absX) {
        if (dy > PULL_LOCK_DY) {
          phase = 'vertical-pull'
          if (event.cancelable) event.preventDefault()
          if (maybeOpenPull(touch.clientX, touch.clientY)) {
            resetTouch()
          }
        }
        return
      }

      phase = 'native'
    }

    const onTouchEnd = (event: TouchEvent) => {
      const currentPhase = phase
      const activeScroller = scroller
      const touch = event.changedTouches[0]

      if (touch && currentPhase === 'horizontal') {
        const dx = touch.clientX - startX
        const dy = touch.clientY - startY
        const absX = Math.abs(dx)
        const absY = Math.abs(dy)
        const elapsed = Date.now() - startTime
        const scrollDrift = Math.abs(getScrollTop(activeScroller) - startScrollTop)

        const validDistance = absX >= MIN_SWIPE_DISTANCE && absY <= MAX_VERTICAL_DRIFT && absX >= absY * 1.4
        const validSpeed = elapsed <= 850 || absX >= 120

        if (validDistance && validSpeed && scrollDrift <= MAX_SCROLL_DRIFT) {
          const direction: SwipeDirection = dx < 0 ? 'left' : 'right'
          if (direction === 'right' && shouldBackInsteadOfPrimary(location.pathname)) {
            navigate(-1)
          } else if (!shouldLetExpressionTabsHandle(location.pathname)) {
            const nextPath = getPrimaryNavigation(location.pathname, direction)
            if (nextPath) navigate(nextPath)
          }
        }
      } else if (touch && (currentPhase === 'vertical-pull' || (currentPhase === 'pending' && canPull)) && !openedPull) {
        maybeOpenPull(touch.clientX, touch.clientY)
      }

      resetTouch()
    }

    const onTouchCancel = () => {
      resetTouch()
    }

    // Mouse / Chrome device-mode without touch emulation
    const onMouseDown = (event: MouseEvent) => {
      if (event.button !== 0) return
      if (window.matchMedia('(pointer: coarse)').matches) return
      mouseTracking = false
      openedPull = false
      const activeScroller = findVerticalScroller(event.target)
      if (!canStartPull(event.target, activeScroller)) return
      startX = event.clientX
      startY = event.clientY
      mouseTracking = true
    }

    const onMouseMove = (event: MouseEvent) => {
      if (!mouseTracking || openedPull) return
      if (maybeOpenPull(event.clientX, event.clientY)) {
        mouseTracking = false
      }
    }

    const onMouseUp = (event: MouseEvent) => {
      if (!mouseTracking) return
      if (!openedPull) maybeOpenPull(event.clientX, event.clientY)
      mouseTracking = false
      openedPull = false
    }

    window.addEventListener('touchstart', onTouchStart, { passive: true })
    window.addEventListener('touchmove', onTouchMove, { passive: false })
    window.addEventListener('touchend', onTouchEnd, { passive: true })
    window.addEventListener('touchcancel', onTouchCancel, { passive: true })
    if (enablePull) {
      window.addEventListener('mousedown', onMouseDown)
      window.addEventListener('mousemove', onMouseMove)
      window.addEventListener('mouseup', onMouseUp)
    }

    return () => {
      window.removeEventListener('touchstart', onTouchStart)
      window.removeEventListener('touchmove', onTouchMove)
      window.removeEventListener('touchend', onTouchEnd)
      window.removeEventListener('touchcancel', onTouchCancel)
      if (enablePull) {
        window.removeEventListener('mousedown', onMouseDown)
        window.removeEventListener('mousemove', onMouseMove)
        window.removeEventListener('mouseup', onMouseUp)
      }
    }
  }, [isMobile, location.pathname, navigate, openSearch, searchOpen])

  return <>{children}</>
}
