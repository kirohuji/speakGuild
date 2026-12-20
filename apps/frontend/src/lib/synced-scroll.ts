export function syncScrollRatio(from: HTMLElement, to: HTMLElement) {
  const fromMax = from.scrollHeight - from.clientHeight
  const toMax = Math.max(0, to.scrollHeight - to.clientHeight)
  const next = fromMax <= 0 ? 0 : (from.scrollTop / fromMax) * toMax
  if (Math.abs(to.scrollTop - next) < 1) return
  to.scrollTop = next
}

export function bindSyncedScroll(
  root: HTMLElement,
  resolvePair: (target: HTMLElement) => [HTMLElement, HTMLElement] | null,
) {
  let active: HTMLElement | null = null
  let idleTimer = 0

  const clearActiveLater = () => {
    window.clearTimeout(idleTimer)
    idleTimer = window.setTimeout(() => {
      active = null
    }, 180)
  }

  const markActive = (event: Event) => {
    const target = event.target
    if (!(target instanceof HTMLElement)) return
    const pair = resolvePair(target)
    if (!pair) return
    active = pair[0]
    clearActiveLater()
  }

  const onScroll = (event: Event) => {
    const target = event.target
    if (!(target instanceof HTMLElement)) return
    const pair = resolvePair(target)
    if (!pair) return
    const [from, to] = pair
    // 只跟随用户正在滚动的一侧。对侧被写入后触发的 scroll 不能再回写，否则会来回跳动。
    if (active && from !== active) return
    active = from
    syncScrollRatio(from, to)
    clearActiveLater()
  }

  const listenerOptions: AddEventListenerOptions = { capture: true, passive: true }
  root.addEventListener('wheel', markActive, listenerOptions)
  root.addEventListener('pointerdown', markActive, listenerOptions)
  root.addEventListener('touchstart', markActive, listenerOptions)
  root.addEventListener('keydown', markActive, listenerOptions)
  root.addEventListener('scroll', onScroll, true)

  return () => {
    window.clearTimeout(idleTimer)
    root.removeEventListener('wheel', markActive, true)
    root.removeEventListener('pointerdown', markActive, true)
    root.removeEventListener('touchstart', markActive, true)
    root.removeEventListener('keydown', markActive, true)
    root.removeEventListener('scroll', onScroll, true)
  }
}

export function getMarkdownTextScroller(root: HTMLElement): HTMLElement | null {
  const textarea = root.querySelector<HTMLElement>('.w-md-editor-text-input')
  const area = root.querySelector<HTMLElement>('.w-md-editor-area')
  if (textarea && textarea.scrollHeight - textarea.clientHeight > 1) return textarea
  if (area && area.scrollHeight - area.clientHeight > 1) return area
  return textarea ?? area
}

export function resolveMarkdownLiveScrollPair(
  root: HTMLElement,
  target: HTMLElement,
): [HTMLElement, HTMLElement] | null {
  const editor = root.querySelector('.w-md-editor')
  if (!editor?.classList.contains('w-md-editor-show-live')) return null
  const textScroller = getMarkdownTextScroller(root)
  const preview = root.querySelector<HTMLElement>('.w-md-editor-preview')
  if (!textScroller || !preview) return null
  if (target === textScroller || textScroller.contains(target) || target.classList.contains('w-md-editor-area')) {
    return [textScroller, preview]
  }
  if (target === preview || preview.contains(target)) {
    return [preview, textScroller]
  }
  return null
}

export function resolvePreviewPaneScrollPair(
  root: HTMLElement,
  target: HTMLElement,
): [HTMLElement, HTMLElement] | null {
  const panes = [...root.querySelectorAll<HTMLElement>('.w-md-editor-preview')]
  if (panes.length < 2) return null
  const source = panes.find((pane) => pane === target || pane.contains(target))
  if (!source) return null
  const other = panes.find((pane) => pane !== source)
  return other ? [source, other] : null
}
