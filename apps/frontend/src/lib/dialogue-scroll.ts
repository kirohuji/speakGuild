function isScrollContainer(node: HTMLElement) {
  const overflowY = window.getComputedStyle(node).overflowY
  return overflowY === 'auto' || overflowY === 'scroll' || overflowY === 'overlay'
}

function isScrollable(node: HTMLElement) {
  return isScrollContainer(node) && node.scrollHeight - node.clientHeight > 1
}

export function findDialogueScrollParent(node: HTMLElement): HTMLElement | null {
  const preview = node.closest('.w-md-editor-preview')
  if (preview instanceof HTMLElement) return preview
  let current = node.parentElement
  let fallback: HTMLElement | null = null
  while (current) {
    if (isScrollable(current)) return current
    if (!fallback && isScrollContainer(current)) fallback = current
    current = current.parentElement
  }
  if (fallback) return fallback
  const root = document.scrollingElement
  return root instanceof HTMLElement ? root : null
}

export function alignDialogueSectionStart(section: HTMLElement) {
  const scroller = findDialogueScrollParent(section)
  if (!scroller) {
    section.scrollIntoView({ block: 'start', behavior: 'auto' })
    return
  }
  const scrollerRect = scroller.getBoundingClientRect()
  const sectionRect = section.getBoundingClientRect()
  const nextTop = scroller.scrollTop + (sectionRect.top - scrollerRect.top) - 8
  scroller.scrollTop = Math.max(0, nextTop)
}

export function reserveDialoguePlaybackSpace(section: HTMLElement) {
  const scroller = findDialogueScrollParent(section)
  section.style.minHeight = `${Math.max(scroller?.clientHeight ?? 0, 320)}px`
}

export function releaseDialoguePlaybackSpace(section: HTMLElement) {
  section.style.minHeight = ''
}

export function followDialogueLine(line: HTMLElement) {
  const scroller = findDialogueScrollParent(line)
  if (!scroller) {
    line.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
    return
  }
  const scrollerRect = scroller.getBoundingClientRect()
  const lineRect = line.getBoundingClientRect()
  const bottomGap = 28
  const topGap = 12
  if (lineRect.bottom > scrollerRect.bottom - bottomGap) {
    scroller.scrollTo({
      top: scroller.scrollTop + (lineRect.bottom - scrollerRect.bottom) + bottomGap,
      behavior: 'smooth',
    })
    return
  }
  if (lineRect.top < scrollerRect.top + topGap) {
    scroller.scrollTo({
      top: Math.max(0, scroller.scrollTop - (scrollerRect.top + topGap - lineRect.top)),
      behavior: 'smooth',
    })
  }
}
