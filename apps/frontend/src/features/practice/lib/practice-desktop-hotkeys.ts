/** Desktop practice dialog: Alt+arrows / Alt+T without stealing plain typing or browser Ctrl+T. */

export const PRACTICE_TOGGLE_HINT_EVENT = 'manyu:practice-toggle-hint'

export function dispatchPracticeToggleHint() {
  window.dispatchEvent(new CustomEvent(PRACTICE_TOGGLE_HINT_EVENT))
}

export function focusPracticeAnswerInput() {
  const input = document.querySelector<HTMLTextAreaElement>(
    '[data-practice-answer-input]:not([disabled])',
  )
  if (!input) return
  input.focus({ preventScroll: true })
}

export function isPracticeArrowHotkey(event: KeyboardEvent): 'prev' | 'next' | null {
  if (event.isComposing) return null
  // Alt/Option alone — do not require clearing other modifiers beyond Ctrl/Meta/Shift,
  // but reject those so we do not fight Cmd/Ctrl chords.
  if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return null
  // Prefer `code` (physical key). Also accept BrowserBack/Forward where browsers emit them.
  if (
    event.code === 'ArrowLeft'
    || event.key === 'ArrowLeft'
    || event.key === 'BrowserBack'
  ) return 'prev'
  if (
    event.code === 'ArrowRight'
    || event.key === 'ArrowRight'
    || event.key === 'BrowserForward'
  ) return 'next'
  return null
}

export function isPracticeHintHotkey(event: KeyboardEvent): boolean {
  if (event.isComposing) return false
  if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return false
  return event.code === 'KeyT'
}

export function isPracticeHotkeyEvent(event: KeyboardEvent): boolean {
  return isPracticeArrowHotkey(event) !== null || isPracticeHintHotkey(event)
}
