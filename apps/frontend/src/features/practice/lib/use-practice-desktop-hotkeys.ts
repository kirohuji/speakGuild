import { useEffect, useRef } from 'react'
import {
  PRACTICE_TOGGLE_HINT_EVENT,
  dispatchPracticeToggleHint,
  focusPracticeAnswerInput,
  isPracticeArrowHotkey,
  isPracticeAutoNextHotkey,
  isPracticeHintHotkey,
} from './practice-desktop-hotkeys'

/**
 * Desktop-only practice shortcuts while a practice dialog/session is open.
 * Alt+← / Alt+→ navigate; Alt+T toggles hint; Alt+S toggles auto-next.
 */
export function usePracticeDesktopHotkeys(options: {
  enabled: boolean
  hasPrev: boolean
  hasNext: boolean
  onPrev: () => void
  onNext: () => void
  onToggleAutoNext?: () => void
}) {
  const { enabled, hasPrev, hasNext, onPrev, onNext, onToggleAutoNext } = options
  // Capture-phase handler must see the latest bounds without re-binding every step
  // (re-binding mid long-press can drop a repeat tick).
  const navRef = useRef({ hasPrev, hasNext, onPrev, onNext, onToggleAutoNext })
  navRef.current = { hasPrev, hasNext, onPrev, onNext, onToggleAutoNext }

  useEffect(() => {
    if (!enabled) return

    const onKeyDown = (event: KeyboardEvent) => {
      const arrow = isPracticeArrowHotkey(event)
      if (arrow) {
        // Capture + stopImmediatePropagation: Chrome/Edge treat Alt+←/→ as
        // Back/Forward unless the page cancels the event before the browser UI.
        event.preventDefault()
        event.stopPropagation()
        event.stopImmediatePropagation()
        const nav = navRef.current
        if (arrow === 'prev' && nav.hasPrev) nav.onPrev()
        if (arrow === 'next' && nav.hasNext) nav.onNext()
        return
      }

      if (isPracticeHintHotkey(event)) {
        event.preventDefault()
        event.stopPropagation()
        if (!event.repeat) dispatchPracticeToggleHint()
        return
      }

      if (isPracticeAutoNextHotkey(event)) {
        event.preventDefault()
        event.stopPropagation()
        if (!event.repeat) navRef.current.onToggleAutoNext?.()
      }
    }

    // Fallback when the browser still performs Back despite preventDefault:
    // keep a throwaway history entry for the life of the practice overlay.
    const guard = { manyuPracticeGuard: 1 as const }
    window.history.pushState(guard, '')
    const onPopState = () => {
      window.history.pushState(guard, '')
    }

    // Capture phase on window: must run before Chrome/Edge handle Alt+← as Back.
    window.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('popstate', onPopState)
    return () => {
      window.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('popstate', onPopState)
      if (window.history.state?.manyuPracticeGuard) {
        window.history.back()
      }
    }
  }, [enabled])
}

/** After the active question changes, put the caret back in the answer box (desktop). */
export function usePracticeDesktopAnswerFocus(options: {
  enabled: boolean
  stepKey: string | null | undefined
}) {
  const { enabled, stepKey } = options

  useEffect(() => {
    if (!enabled || !stepKey) return
    const id = window.requestAnimationFrame(() => {
      focusPracticeAnswerInput()
    })
    return () => window.cancelAnimationFrame(id)
  }, [enabled, stepKey])
}

/** Active drill card listens for Alt+T (dispatched as a window event). */
export function usePracticeToggleHintHotkey(enabled: boolean, onToggle: () => void) {
  useEffect(() => {
    if (!enabled) return
    const handler = () => onToggle()
    window.addEventListener(PRACTICE_TOGGLE_HINT_EVENT, handler)
    return () => window.removeEventListener(PRACTICE_TOGGLE_HINT_EVENT, handler)
  }, [enabled, onToggle])
}
