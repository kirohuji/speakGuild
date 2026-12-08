import { useCallback, useEffect, useRef, type ReactNode } from 'react'
import { cn } from '@/lib/cn'

/**
 * Split English text into long-pressable words. Host owns the lookup UI (drawer/popover).
 * Long-press (~500ms) or desktop contextmenu → onWordLookup(word).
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
  const touchStartPosRef = useRef<{ x: number; y: number } | null>(null)
  const suppressClickRef = useRef(false)
  const enabled = Boolean(onWordLookup)
  const tokens = text.split(/(\s+)/g)

  const clearLongPress = useCallback(() => {
    if (longPressRef.current) {
      clearTimeout(longPressRef.current)
      longPressRef.current = null
    }
    pendingWordRef.current = null
    touchStartPosRef.current = null
  }, [])

  const fireLookup = useCallback((word: string) => {
    if (!word || !onWordLookup) return
    suppressClickRef.current = true
    onWordLookup(word)
  }, [onWordLookup])

  useEffect(() => {
    const el = containerRef.current
    if (!el || !enabled) return

    const onTouchStart = (event: TouchEvent) => {
      const touch = event.touches[0]
      if (!touch) return
      touchStartPosRef.current = { x: touch.clientX, y: touch.clientY }

      const target = event.target as HTMLElement
      const wordEl = target.closest('[data-word]') as HTMLElement | null
      pendingWordRef.current = wordEl?.getAttribute('data-word') ?? null
      if (!pendingWordRef.current) return

      if (longPressRef.current) clearTimeout(longPressRef.current)
      longPressRef.current = setTimeout(() => {
        const word = pendingWordRef.current
        pendingWordRef.current = null
        touchStartPosRef.current = null
        if (word) fireLookup(word)
      }, 500)
    }

    const onTouchMove = (event: TouchEvent) => {
      if (!touchStartPosRef.current) return
      const touch = event.touches[0]
      if (!touch) return
      const dx = touch.clientX - touchStartPosRef.current.x
      const dy = touch.clientY - touchStartPosRef.current.y
      if (Math.abs(dx) > 10 || Math.abs(dy) > 10) clearLongPress()
    }

    const onTouchEnd = () => clearLongPress()
    const onTouchCancel = () => clearLongPress()

    const onContextMenu = (event: Event) => {
      const target = (event.target as HTMLElement).closest('[data-word]') as HTMLElement | null
      if (!target) return
      event.preventDefault()
      const word = target.getAttribute('data-word')
      if (word) fireLookup(word)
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
    el.addEventListener('contextmenu', onContextMenu)
    el.addEventListener('click', onClickCapture, true)

    return () => {
      el.removeEventListener('touchstart', onTouchStart)
      el.removeEventListener('touchmove', onTouchMove)
      el.removeEventListener('touchend', onTouchEnd)
      el.removeEventListener('touchcancel', onTouchCancel)
      el.removeEventListener('contextmenu', onContextMenu)
      el.removeEventListener('click', onClickCapture, true)
      clearLongPress()
    }
  }, [clearLongPress, enabled, fireLookup])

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
              'cursor-pointer select-none rounded transition-colors hover:bg-primary/10 active:bg-primary/15',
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
