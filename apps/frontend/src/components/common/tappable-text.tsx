import { useCallback, useEffect, useRef, type ReactNode } from 'react'
import { cn } from '@/lib/cn'

/**
 * Split English text into long-pressable words. Host owns the lookup UI (drawer/popover).
 * Touch long-press (~500ms), desktop mouse long-press, or right-click → onWordLookup(word).
 * After a successful lookup, the next click is swallowed so parent seek/advance handlers do not fire.
 */
export function TappableText({
  text,
  onWordLookup,
  className,
  wordClassName,
}: {
  text: string
  onWordLookup?: (word: string) => void
  className?: string
  wordClassName?: string
}) {
  const containerRef = useRef<HTMLSpanElement | null>(null)
  const longPressRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const pendingWordRef = useRef<string | null>(null)
  const pressStartPosRef = useRef<{ x: number; y: number } | null>(null)
  const suppressClickRef = useRef(false)
  const enabled = Boolean(onWordLookup)
  const tokens = text.split(/(\s+)/g)

  const clearLongPress = useCallback(() => {
    if (longPressRef.current) {
      clearTimeout(longPressRef.current)
      longPressRef.current = null
    }
    pendingWordRef.current = null
    pressStartPosRef.current = null
  }, [])

  const fireLookup = useCallback((word: string) => {
    if (!word || !onWordLookup) return
    suppressClickRef.current = true
    onWordLookup(word)
  }, [onWordLookup])

  const wordFromTarget = (target: EventTarget | null) => {
    const wordEl = (target as HTMLElement | null)?.closest?.('[data-word]') as HTMLElement | null
    return wordEl?.getAttribute('data-word') ?? null
  }

  const startLongPress = useCallback((word: string | null, x: number, y: number) => {
    if (!word) return
    pendingWordRef.current = word
    pressStartPosRef.current = { x, y }
    if (longPressRef.current) clearTimeout(longPressRef.current)
    longPressRef.current = setTimeout(() => {
      const next = pendingWordRef.current
      pendingWordRef.current = null
      pressStartPosRef.current = null
      if (next) fireLookup(next)
    }, 500)
  }, [fireLookup])

  const moveCancelsLongPress = useCallback((x: number, y: number) => {
    if (!pressStartPosRef.current) return
    const dx = x - pressStartPosRef.current.x
    const dy = y - pressStartPosRef.current.y
    if (Math.abs(dx) > 10 || Math.abs(dy) > 10) clearLongPress()
  }, [clearLongPress])

  useEffect(() => {
    const el = containerRef.current
    if (!el || !enabled) return

    const onTouchStart = (event: TouchEvent) => {
      const touch = event.touches[0]
      if (!touch) return
      startLongPress(wordFromTarget(event.target), touch.clientX, touch.clientY)
    }

    const onTouchMove = (event: TouchEvent) => {
      const touch = event.touches[0]
      if (!touch) return
      moveCancelsLongPress(touch.clientX, touch.clientY)
    }

    const onTouchEnd = () => clearLongPress()
    const onTouchCancel = () => clearLongPress()

    // Desktop: left-button hold (~500ms), same affordance as mobile long-press
    const onMouseDown = (event: MouseEvent) => {
      if (event.button !== 0) return
      startLongPress(wordFromTarget(event.target), event.clientX, event.clientY)
    }

    const onMouseMove = (event: MouseEvent) => {
      moveCancelsLongPress(event.clientX, event.clientY)
    }

    const onMouseUp = () => clearLongPress()
    const onMouseLeave = () => clearLongPress()

    const onContextMenu = (event: Event) => {
      const word = wordFromTarget(event.target)
      if (!word) return
      event.preventDefault()
      clearLongPress()
      fireLookup(word)
    }

    const onClickCapture = (event: Event) => {
      if (!suppressClickRef.current) return
      event.preventDefault()
      event.stopPropagation()
      suppressClickRef.current = false
    }

    el.addEventListener('touchstart', onTouchStart, { passive: true })
    el.addEventListener('touchmove', onTouchMove, { passive: true })
    el.addEventListener('touchend', onTouchEnd)
    el.addEventListener('touchcancel', onTouchCancel)
    el.addEventListener('mousedown', onMouseDown)
    el.addEventListener('mousemove', onMouseMove)
    el.addEventListener('mouseup', onMouseUp)
    el.addEventListener('mouseleave', onMouseLeave)
    el.addEventListener('contextmenu', onContextMenu)
    el.addEventListener('click', onClickCapture, true)

    return () => {
      el.removeEventListener('touchstart', onTouchStart)
      el.removeEventListener('touchmove', onTouchMove)
      el.removeEventListener('touchend', onTouchEnd)
      el.removeEventListener('touchcancel', onTouchCancel)
      el.removeEventListener('mousedown', onMouseDown)
      el.removeEventListener('mousemove', onMouseMove)
      el.removeEventListener('mouseup', onMouseUp)
      el.removeEventListener('mouseleave', onMouseLeave)
      el.removeEventListener('contextmenu', onContextMenu)
      el.removeEventListener('click', onClickCapture, true)
      clearLongPress()
    }
  }, [clearLongPress, enabled, fireLookup, moveCancelsLongPress, startLongPress])

  if (!enabled) {
    return <span className={className}>{text}</span>
  }

  return (
    <span ref={containerRef} className={className}>
      {tokens.map((token, index) => {
        if (/^\s+$/.test(token)) {
          return <span key={index}>{token}</span>
        }
        const wordMatch = token.match(/^(\w[\w'-]*)/)
        const word = wordMatch ? wordMatch[1] : ''
        if (word.length < 2) {
          return <span key={index}>{token}</span>
        }
        return (
          <span
            key={index}
            data-word={word}
            className={cn(
              // 仅在支持真实 hover 的设备上高亮；触屏点击后浏览器会让 :hover 粘在被点的单词上，看起来像"被选中"
              'cursor-pointer select-none rounded transition-colors [@media(hover:hover)]:hover:bg-primary/10 [@media(hover:hover)]:active:bg-primary/15',
              wordClassName,
            )}
            style={{ WebkitTouchCallout: 'none', WebkitUserSelect: 'none', touchAction: 'manipulation' }}
          >
            {token}
          </span>
        )
      })}
    </span>
  )
}

export type TappableTextProps = {
  text: string
  onWordLookup?: (word: string) => void
  className?: string
  wordClassName?: string
  children?: ReactNode
}
