import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { useTheme } from 'next-themes'
import { useTranslation } from 'react-i18next'
import { ExternalLink, History, Loader2, RotateCcw, Settings, Volume2, X } from 'lucide-react'
import { cn } from '@/lib/cn'
import { releaseMediaElement, stopTransientMediaPlayback } from '@/lib/media-playback-lifecycle'
import { assetCacheService } from '@/lib/offline/asset-cache.service'
import { resolveDisplayAssetUrl } from '@/lib/file-asset-reference'
import { isCapacitorMobile } from '@/lib/native/platform'
import { get } from '@/lib/request'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import type { VnPlayerLine, VnPlayerChoice, BackgroundFit } from './vn-player'
import type { DictionaryEntry } from '@/features/admin/api-dictionary'
import { TurnGuidanceCard, type VnTurnGuidance } from './practice-guidance'
import { VnInputPanel, type VnInputRecording } from './vn-input-panel'
import { resolveUserRecordingPlaybackUrl } from './user-recording-url'

// ── 单词查询缓存 ──
const wordCache = new Map<string, DictionaryEntry | null>()

async function lookupWord(word: string): Promise<DictionaryEntry | null> {
  const key = word.toLowerCase().trim()
  if (!key) return null
  if (wordCache.has(key)) return wordCache.get(key)!
  try {
    const entry = await get<DictionaryEntry>(`/dictionary/${encodeURIComponent(key)}`)
    wordCache.set(key, entry)
    return entry
  } catch {
    wordCache.set(key, null)
    return null
  }
}

/** 长按单词弹出释义的 Popover */
function WordPopover({
  word,
  onViewDetail,
  onDismiss,
}: {
  word: string
  onViewDetail?: (word: string) => void
  onDismiss?: () => void
}) {
  const { t } = useTranslation()
  const [entry, setEntry] = useState<DictionaryEntry | null | 'loading'>('loading')

  useEffect(() => {
    setEntry('loading')
    lookupWord(word).then(setEntry)
  }, [word])

  const firstSense = entry !== 'loading' && entry ? entry.senseClusters?.[0]?.senses?.[0] : null
  const zh = firstSense?.translations?.zh ?? ''

  return (
    <PopoverContent
      side="top"
      align="center"
      className="w-56 p-3 text-sm"
      onOpenAutoFocus={(e) => e.preventDefault()}
      onInteractOutside={(e) => {
        e.preventDefault() // 阻止点击穿透到 VN 对话推进
        onDismiss?.()
      }}
    >
      <p className="font-semibold text-foreground">{word}</p>
      {entry === 'loading' ? (
        <div className="mt-1.5 flex items-center gap-1.5 text-xs text-muted-foreground">
          <Loader2 className="size-3 animate-spin" />
          {t('vnSettings.lookupLoading')}
        </div>
      ) : zh ? (
        <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{zh}</p>
      ) : (
        <p className="mt-1 text-xs text-muted-foreground">{t('expressionLib.noMeaning')}</p>
      )}
      {onViewDetail && (
        <button
          type="button"
          className="mt-2 inline-flex w-full items-center justify-center gap-1 rounded-md bg-primary/10 px-2.5 py-1.5 text-xs font-medium text-primary transition-colors hover:bg-primary/15"
          onClick={(e) => {
            e.stopPropagation()
            e.preventDefault()
            onViewDetail(word)
          }}
        >
          <ExternalLink className="size-3" />
          {t('expressionLib.viewDetail')}
        </button>
      )}
    </PopoverContent>
  )
}

/** 将文本拆为单词，每个单词可长按查词。
 *  长按检测通过父容器事件委托实现（touchstart → 500ms → 激活），
 *  不阻断 click 冒泡，保证短按单词时父级的 onClick（推进对话）正常触发。 */
export function TappableText({
  text,
  onWordDetail,
}: {
  text: string
  /** 点击"查看详情"：打开完整单词 dialog */
  onWordDetail?: (word: string) => void
}) {
  // 用 "word-index" 唯一标识每个单词实例，避免重复单词全部弹窗
  const [activeKey, setActiveKey] = useState<string | null>(null)
  const activeWordRef = useRef<string | null>(null)
  const containerRef = useRef<HTMLSpanElement | null>(null)
  const longPressRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const pendingKeyRef = useRef<string | null>(null)
  const touchStartPosRef = useRef<{ x: number; y: number } | null>(null)

  // 按空格拆分英文单词，中文按字符
  const tokens = text.split(/(\s+)/g)

  // 只要传了 onWordDetail 就启用长按查词
  const enabled = !!onWordDetail

  const clearLongPress = useCallback(() => {
    if (longPressRef.current) {
      clearTimeout(longPressRef.current)
      longPressRef.current = null
    }
    pendingKeyRef.current = null
    touchStartPosRef.current = null
  }, [])

  // ── 容器级长按检测（事件委托，不阻断 click 冒泡） ──
  useEffect(() => {
    const el = containerRef.current
    if (!el || !enabled) return

    const onTouchStart = (e: TouchEvent) => {
      const touch = e.touches[0]
      touchStartPosRef.current = { x: touch.clientX, y: touch.clientY }

      // 通过 data-word-key 属性判断触摸目标是否为单词实例
      const target = e.target as HTMLElement
      const wordEl = target.closest('[data-word-key]') as HTMLElement | null
      pendingKeyRef.current = wordEl?.getAttribute('data-word-key') ?? null
      if (!pendingKeyRef.current) return

      clearLongPress()
      longPressRef.current = setTimeout(() => {
        if (pendingKeyRef.current) {
          setActiveKey(pendingKeyRef.current)
          activeWordRef.current = wordEl?.getAttribute('data-word') ?? null
          pendingKeyRef.current = null
          touchStartPosRef.current = null
        }
      }, 500)
    }

    const onTouchMove = (e: TouchEvent) => {
      if (!touchStartPosRef.current) return
      const touch = e.touches[0]
      const dx = touch.clientX - touchStartPosRef.current.x
      const dy = touch.clientY - touchStartPosRef.current.y
      // 移动超过阈值 → 取消长按（判定为滚动）
      if (Math.abs(dx) > 10 || Math.abs(dy) > 10) {
        clearLongPress()
      }
    }

    const onTouchEnd = () => {
      clearLongPress()
    }

    const onTouchCancel = () => {
      clearLongPress()
    }

    // 桌面端右键 → 查词
    const onContextMenu = (e: Event) => {
      const target = (e.target as HTMLElement).closest('[data-word-key]') as HTMLElement | null
      if (target) {
        e.preventDefault()
        const key = target.getAttribute('data-word-key')
        if (key) {
          setActiveKey(key)
          activeWordRef.current = target.getAttribute('data-word')
        }
      }
    }

    el.addEventListener('touchstart', onTouchStart, { passive: true })
    el.addEventListener('touchmove', onTouchMove, { passive: true })
    el.addEventListener('touchend', onTouchEnd)
    el.addEventListener('touchcancel', onTouchCancel)
    el.addEventListener('contextmenu', onContextMenu)

    return () => {
      el.removeEventListener('touchstart', onTouchStart)
      el.removeEventListener('touchmove', onTouchMove)
      el.removeEventListener('touchend', onTouchEnd)
      el.removeEventListener('touchcancel', onTouchCancel)
      el.removeEventListener('contextmenu', onContextMenu)
      clearLongPress()
    }
  }, [enabled, clearLongPress])

  return (
    <span ref={containerRef}>
      {tokens.map((token, i) => {
        if (/^\s+$/.test(token)) {
          return <span key={i}>{token}</span>
        }
        // 对每个片段，提取纯单词（去掉标点）用于查询
        const wordMatch = token.match(/^(\w[\w'-]*)/)
        const word = wordMatch ? wordMatch[1] : ''
        const isWord = word.length >= 2

        if (!isWord || !enabled) {
          return <span key={i}>{token}</span>
        }

        // 唯一实例 key：避免重复单词全部弹窗
        const wordKey = `${word}-${i}`

        return (
          <TappableWord
            key={i}
            word={word}
            wordKey={wordKey}
            displayText={token}
            isActive={activeKey === wordKey}
            onDeactivate={() => { setActiveKey(null); activeWordRef.current = null }}
            onViewDetail={onWordDetail}
          />
        )
      })}
    </span>
  )
}

/** 单个可长按单词。
 *  长按检测由父级 TappableText 通过事件委托处理，
 *  此处仅渲染带 data-word / data-word-key 属性的 span + Popover。 */
function TappableWord({
  word,
  wordKey,
  displayText,
  isActive,
  onDeactivate,
  onViewDetail,
}: {
  word: string
  /** 唯一实例标识（word-index），用于区分重复单词 */
  wordKey: string
  displayText: string
  isActive: boolean
  onDeactivate: () => void
  onViewDetail?: (word: string) => void
}) {
  return (
    <Popover open={isActive} onOpenChange={(open) => { if (!open) onDeactivate() }}>
      <PopoverTrigger asChild>
        <span
          data-word={word}
          data-word-key={wordKey}
          className={cn(
            'cursor-pointer select-none rounded transition-colors hover:bg-primary/10 active:bg-primary/15',
            isActive && 'bg-primary/15 ring-1 ring-primary/30',
          )}
          style={{ WebkitTouchCallout: 'none', WebkitUserSelect: 'none', touchAction: 'manipulation' }}
        >
          {displayText}
        </span>
      </PopoverTrigger>
      {isActive && (
        <WordPopover
          word={word}
          onViewDetail={onViewDetail}
          onDismiss={onDeactivate}
        />
      )}
    </Popover>
  )
}

interface DialogueListViewProps {
  backgroundUrl?: string
  backgroundFit?: BackgroundFit
  currentLine?: VnPlayerLine | null
  history?: VnPlayerLine[]
  choices?: VnPlayerChoice[]
  currentAvatarUrl?: string
  currentAvatarAlt?: string
  isWaiting?: boolean
  isEnded?: boolean
  hideEndedCaption?: boolean
  onAdvance?: () => void
  onChoice?: (index: number) => void
  onSubmitInput?: (text: string, audioUrl?: string, recording?: VnInputRecording) => void | Promise<void>
  inputFeedback?: ReactNode
  inputGuidance?: VnTurnGuidance
  inputDisabled?: boolean
  onReset?: () => void
  endedActions?: ReactNode
  onHistoryOpenChange?: (open: boolean) => void
  /** External control for history dialog (e.g. from parent header button) */
  historyOpen?: boolean
  onToggleHistory?: (open: boolean) => void
  className?: string
  showHistoryButton?: boolean
  fontSize?: number
  bilingual?: boolean
  showUserInputInDialogue?: boolean
  onSettingsOpen?: () => void
  hideTopBar?: boolean
  /** 用户长按单词后点击"查看详情"时回调 */
  onWordInsight?: (word: string) => void
  /** 打字机效果开关 */
  typewriter?: boolean
}

const BgFitStyle: Record<string, string> = {
  cover: 'cover',
  contain: 'contain',
  stretch: '100% 100%',
  repeat: 'auto',
}

export function DialogueListView({
  backgroundUrl,
  backgroundFit = 'cover',
  currentLine,
  history = [],
  choices = [],
  currentAvatarUrl,
  currentAvatarAlt,
  isWaiting = false,
  isEnded = false,
  hideEndedCaption = false,
  onAdvance,
  onChoice,
  onSubmitInput,
  inputFeedback,
  inputGuidance,
  inputDisabled,
  onReset,
  endedActions,
  onHistoryOpenChange,
  historyOpen: historyOpenProp,
  onToggleHistory,
  className,
  showHistoryButton = true,
  fontSize = 14,
  bilingual = false,
  showUserInputInDialogue = true,
  onSettingsOpen,
  hideTopBar = false,
  onWordInsight,
  typewriter = false,
}: DialogueListViewProps) {
  const { t } = useTranslation()
  const { resolvedTheme } = useTheme()
  const [historyOpenInternal, setHistoryOpenInternal] = useState(false)
  const historyOpen = historyOpenProp !== undefined ? historyOpenProp : historyOpenInternal
  const setHistoryOpen = (value: boolean) => {
    if (onToggleHistory) {
      onToggleHistory(value)
      return
    }
    setHistoryOpenInternal(value)
    onHistoryOpenChange?.(value)
  }
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const bottomRef = useRef<HTMLDivElement | null>(null)

  // ── Build display list: history + current line ──
  const displayLines: VnPlayerLine[] = [...history]
  if (currentLine) {
    // If the current line is already the last in history, don't duplicate
    const lastHistoryLine = history[history.length - 1]
    if (!lastHistoryLine || lastHistoryLine.text !== currentLine.text || lastHistoryLine.speaker !== currentLine.speaker) {
      displayLines.push(currentLine)
    }
  }

  // Filter user lines based on setting
  const visibleLines = displayLines.filter((line) => {
    if (line.isUser && !showUserInputInDialogue) return false
    return true
  })

  const canInteract = !!onAdvance && !isEnded && !isWaiting && choices.length === 0 && !historyOpen

  // ── Auto-scroll to bottom ──
  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [visibleLines.length, choices.length, isWaiting])

  const toggleHistory = (value: boolean) => {
    setHistoryOpen(value)
    onHistoryOpenChange?.(value)
  }

  return (
    <div className={cn('relative flex h-full w-full flex-col overflow-hidden bg-background', className)}>
      {/* ── Background ── */}
      <div
        className="absolute inset-0 bg-gradient-to-br from-background via-background to-background"
        style={{
          backgroundImage: backgroundUrl ? `url(${backgroundUrl})` : undefined,
          backgroundSize: BgFitStyle[backgroundFit] || 'cover',
          backgroundPosition: 'center',
          backgroundRepeat: backgroundFit === 'repeat' ? 'repeat' : 'no-repeat',
        }}
      />
      {/* Overlay for readability */}
      <div className="absolute inset-0 bg-background/68 backdrop-blur-[4px]" />
      {/* Dark mode: dim bright background images */}
      {resolvedTheme === 'dark' && <div className="pointer-events-none absolute inset-0 bg-black/35" />}
      <div className="pointer-events-none absolute -right-20 top-20 size-64 rounded-full bg-primary/[0.07] blur-3xl" />
      <div className="pointer-events-none absolute -left-24 bottom-24 size-72 rounded-full bg-amber-400/[0.06] blur-3xl" />

      {/* ── Top bar (hidden when merged into parent header) ── */}
      {!hideTopBar && (
      <div className="absolute right-3 z-40 flex items-center gap-1 rounded-full bg-background/60 px-1 shadow-lg backdrop-blur-2xl" style={{ top: 'calc(3.25rem + env(safe-area-inset-top, 0px))' }}>
        {onReset && (
          <IconButton label={t('practiceSession.retry')} onClick={onReset}>
            <RotateCcw className="size-3.5" />
          </IconButton>
        )}
        {showHistoryButton && (
          <IconButton label={t('vnHistory.title')} onClick={() => toggleHistory(!historyOpen)}>
            <History className="size-3.5" />
          </IconButton>
        )}
        {onSettingsOpen && (
          <IconButton label={t('vnSettings.title')} onClick={onSettingsOpen}>
            <Settings className="size-3.5" />
          </IconButton>
        )}
      </div>
      )}
      {/* ── Chat list ── */}
      <div
        ref={scrollRef}
        role="button"
        tabIndex={canInteract ? 0 : -1}
        aria-label={t('vnSettings.advanceDialogue')}
        className={cn(
          'relative z-10 min-h-0 flex-1 overflow-y-auto px-3.5 outline-none',
          hideTopBar && 'pt-[calc(3.25rem+env(safe-area-inset-top,0px))]',
          !hideTopBar && 'py-2',
          canInteract && 'cursor-pointer',
        )}
        onClick={() => { if (canInteract) onAdvance?.() }}
        onKeyDown={(event) => {
          if (canInteract && (event.key === 'Enter' || event.key === ' ')) {
            event.preventDefault()
            onAdvance?.()
          }
        }}
      >
        <div className="flex flex-col gap-3 pb-3">
          {visibleLines.map((line, index) => {
            const isLast = index === visibleLines.length - 1
            const isUser = line.isUser
            return (
              <ChatBubble
                key={index}
                line={line}
                isUser={isUser}
                isLast={isLast}
                avatarUrl={!isUser ? currentAvatarUrl : undefined}
                avatarAlt={!isUser ? (currentAvatarAlt || line.speaker || '') : undefined}
                fontSize={fontSize}
                bilingual={bilingual}
                typewriter={typewriter}
                onWordDetail={onWordInsight}
              />
            )
          })}

          {/* Choices */}
          {choices.length > 0 && (
            <div className="flex flex-col gap-2 py-2">
              {choices.map((choice) => (
                <button
                  key={choice.index}
                  type="button"
                  className="rounded-lg bg-muted/65 px-3.5 py-3 text-left text-sm font-medium text-foreground transition-colors hover:bg-muted/80"
                  onClick={(event) => {
                    event.stopPropagation()
                    onChoice?.(choice.index)
                  }}
                >
                  {choice.text}
                </button>
              ))}
            </div>
          )}

          {/* Waiting indicator */}
          {isWaiting && !onSubmitInput && (
            <div className="flex items-center gap-1.5 py-3">
              <span className="size-1.5 animate-bounce rounded-full bg-foreground/40" style={{ animationDelay: '0ms' }} />
              <span className="size-1.5 animate-bounce rounded-full bg-foreground/40" style={{ animationDelay: '150ms' }} />
              <span className="size-1.5 animate-bounce rounded-full bg-foreground/40" style={{ animationDelay: '300ms' }} />
            </div>
          )}

          {/* Tap-to-continue indicator */}
          {canInteract && visibleLines.length > 0 && (
            <div className="flex justify-center py-2">
              <span className="inline-block h-2 w-2 animate-bounce rounded-full bg-foreground/30" />
            </div>
          )}

          {/* Ended state */}
          {isEnded && (
            <div className="flex flex-col items-center gap-3 py-6">
              {!hideEndedCaption && (
                <p className="text-center text-sm text-muted-foreground">{t('vnHistory.storyEnded')}</p>
              )}
              {endedActions}
            </div>
          )}

          <div ref={bottomRef} />
        </div>
      </div>

      {/* ── Input area ── */}
      {inputFeedback && !(isWaiting && onSubmitInput) && (
        <div className="relative z-10 bg-background px-3 pb-[calc(0.75rem+env(safe-area-inset-bottom,0px))] pt-2" data-keyboard-lift>
          <div className="overflow-hidden rounded-lg bg-muted/30">
            {inputFeedback}
          </div>
        </div>
      )}

      {isWaiting && onSubmitInput && (
        <div className="relative z-10 bg-background px-3 pb-[calc(0.75rem+env(safe-area-inset-bottom,0px))] pt-2" data-keyboard-lift>
          <TurnGuidanceCard guidance={inputGuidance} className="mb-2 mr-0 max-w-[min(92%,360px)]" />
          {inputFeedback && <div className="mb-2 overflow-hidden rounded-lg bg-muted/30">{inputFeedback}</div>}
          <VnInputPanel
            variant="embedded"
            placeholder={t('practiceVn.chatInputPlaceholder')}
            disabled={inputDisabled}
            onSubmit={onSubmitInput}
          />
        </div>
      )}

      {/* ── History overlay ── */}
      {historyOpen && (
        <div className="absolute inset-0 z-40 bg-background/80 backdrop-blur-sm" onClick={(event) => event.stopPropagation()}>
          <div className="ml-auto flex h-full w-full max-w-[360px] flex-col overflow-hidden bg-background text-foreground">
            <div className="flex items-center justify-between bg-muted/30 px-4 pb-3 pt-[calc(0.75rem+env(safe-area-inset-top,0px))]">
              <div>
                <p className="text-sm font-semibold text-foreground">{t('vnHistory.title')}</p>
                <p className="text-[11px] text-muted-foreground">{t('vnHistory.count', { count: history.length })}</p>
              </div>
              <button
                type="button"
                className="flex size-7 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                onClick={() => toggleHistory(false)}
              >
                <X className="size-4" />
              </button>
            </div>
            <div className="min-h-0 flex-1 space-y-2 overflow-y-auto px-4 pb-[calc(1rem+env(safe-area-inset-bottom,0px))] pt-4">
              {history.length === 0 ? (
                <p className="py-10 text-center text-sm text-muted-foreground">{t('vnHistory.empty')}</p>
              ) : history.map((line, index) => (
                <div key={index} className={cn('rounded-lg px-3 py-2', line.isUser ? 'bg-primary/10' : 'bg-muted/40')}>
                  {line.speaker && <p className="mb-1 text-xs font-semibold text-muted-foreground">{line.speaker}</p>}
                  <p className="whitespace-pre-wrap text-sm leading-6 text-foreground">{line.text}</p>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

/** Chat bubble for a single dialogue line */
function ChatBubble({
  line,
  isUser,
  isLast,
  avatarUrl,
  avatarAlt,
  fontSize,
  bilingual,
  typewriter,
  onWordDetail,
}: {
  line: VnPlayerLine
  isUser: boolean
  isLast: boolean
  avatarUrl?: string
  avatarAlt?: string
  fontSize: number
  bilingual: boolean
  typewriter?: boolean
  onWordDetail?: (word: string) => void
}) {
  const { t } = useTranslation()
  // User input should appear immediately. Typewriter is reserved for new NPC replies.
  const hasTypewriter = typewriter !== false && isLast && !isUser && !!line.speaker
  const [displayedText, setDisplayedText] = useState(hasTypewriter ? '' : line.text)
  const timerRef = useRef<number | null>(null)

  useEffect(() => {
    if (!hasTypewriter) {
      setDisplayedText(line.text)
      return
    }
    setDisplayedText('')
    let index = 0
    const timer = window.setInterval(() => {
      index += 1
      setDisplayedText(line.text.slice(0, index))
      if (index >= line.text.length) {
        window.clearInterval(timer)
        if (timerRef.current === timer) timerRef.current = null
      }
    }, 28)
    timerRef.current = timer
    return () => {
      window.clearInterval(timer)
      if (timerRef.current === timer) timerRef.current = null
    }
  }, [line.text, hasTypewriter])

  const isTyping = isLast && displayedText.length < line.text.length
  const displayedTranslation = line.text
    ? line.translation?.slice(0, Math.ceil((displayedText.length / line.text.length) * line.translation.length))
    : line.translation

  // ── Narration: centered, transparent, italic ──
  if (!isUser && !line.speaker) {
    return (
      <div className="flex w-full flex-col items-center py-3">
        <p className="max-w-[72%] whitespace-pre-wrap text-center leading-relaxed italic text-muted-foreground" style={{ fontSize }}>
          {displayedText}
          {isTyping && (
            <span className="ml-0.5 inline-block h-[1em] w-[2px] animate-pulse bg-current align-middle opacity-70" />
          )}
        </p>
        {bilingual && line.translation && (
          <p className="mt-1 max-w-[72%] text-center text-[12px] leading-relaxed italic text-muted-foreground/50">
            {displayedTranslation}
          </p>
        )}
      </div>
    )
  }

  // ── NPC message card: 左列头像 + 右列名字/消息 ──
  if (!isUser) {
    return (
      <div className="flex w-full justify-start">
        <div className={cn(
          'relative flex max-w-[88%] min-w-[140px] gap-3 rounded-lg bg-muted/65 px-3.5 py-3 backdrop-blur-sm',
          line.audioUrl && 'pr-11',
        )}>
          {avatarUrl ? (
            <img
              src={avatarUrl}
              alt={avatarAlt || ''}
              className="size-10 shrink-0 rounded-lg object-cover"
            />
          ) : (
            <div className="size-10 shrink-0 rounded-lg bg-background/70" />
          )}
          <div className="min-w-0 flex-1">
            {line.speaker && (
              <p className="text-sm font-semibold text-foreground/90">{line.speaker}</p>
            )}
            <p className="mt-1 whitespace-pre-wrap leading-relaxed text-foreground" style={{ fontSize }}>
              <TappableText text={displayedText} onWordDetail={onWordDetail} />
              {isTyping && (
                <span className="ml-0.5 inline-block h-[1em] w-[2px] animate-pulse bg-current align-middle opacity-70" />
              )}
            </p>
            {bilingual && line.translation && (
              <p className="mt-1.5 text-[12px] leading-relaxed text-muted-foreground">{displayedTranslation}</p>
            )}
          </div>
          {line.audioUrl && (
            <LineAudioButton
              audioUrl={line.audioUrl}
              label={t('practiceSession.warmupDrill.playAudio')}
            />
          )}
        </div>
      </div>
    )
  }

  // ── User bubble: simple right-aligned message ──
  return (
    <div className="flex w-full justify-end">
      <div className="max-w-[78%]">
        <div className={cn(
          'relative rounded-lg bg-primary/15 px-3.5 py-2.5 text-foreground',
          line.audioUrl && 'pr-11',
        )}>
          {line.audioUrl && (
            <LineAudioButton
              audioUrl={line.audioUrl}
              isUser
              label={t('vnSettings.playbackRecording')}
            />
          )}
          <p className="whitespace-pre-wrap leading-relaxed" style={{ fontSize }}>
            {displayedText}
            {isTyping && (
              <span className="ml-0.5 inline-block h-[1em] w-[2px] animate-pulse bg-current align-middle opacity-70" />
            )}
          </p>
        </div>
        {bilingual && line.translation && (
          <p className="mt-1 mr-1 text-right text-[12px] leading-relaxed text-muted-foreground">
            {displayedTranslation}
          </p>
        )}
      </div>
    </div>
  )
}

function LineAudioButton({ audioUrl, label, isUser }: { audioUrl: string; label: string; isUser?: boolean }) {
  const [audioPlaying, setAudioPlaying] = useState(false)
  const audioRef = useRef<HTMLAudioElement | null>(null)
  const playGenRef = useRef(0)

  const handlePlayAudio = () => {
    // Second tap while *this* button owns playback → stop.
    if (audioPlaying && audioRef.current) {
      playGenRef.current += 1
      releaseMediaElement(audioRef.current)
      audioRef.current = null
      setAudioPlaying(false)
      return
    }

    // Stop VN autoplay / other transient clips, then play this line (may be user recording).
    playGenRef.current += 1
    const generation = playGenRef.current
    stopTransientMediaPlayback()
    releaseMediaElement(audioRef.current)
    const audio = new Audio()
    audio.preload = 'auto'
    audioRef.current = audio
    setAudioPlaying(true)
    audio.onplay = () => {
      if (audioRef.current === audio) setAudioPlaying(true)
    }
    audio.onpause = () => {
      if (audioRef.current === audio) setAudioPlaying(false)
    }
    audio.onended = () => {
      if (audioRef.current === audio) {
        setAudioPlaying(false)
        audioRef.current = null
      }
    }

    const start = (src: string) => {
      if (playGenRef.current !== generation || audioRef.current !== audio) return
      audio.src = src
      audio.play().catch((err) => {
        if (isCapacitorMobile() && err?.name === 'AbortError') {
          audio.addEventListener('canplay', () => {
            if (playGenRef.current === generation) audio.play().catch(() => setAudioPlaying(false))
          }, { once: true })
          return
        }
        if (playGenRef.current === generation) setAudioPlaying(false)
      })
    }

    // User recordings share the story-pack content-URL contract — never pack-cache them.
    if (isUser || audioUrl.startsWith('blob:') || audioUrl.startsWith('data:')) {
      start(resolveUserRecordingPlaybackUrl(audioUrl) || resolveDisplayAssetUrl(audioUrl) || audioUrl)
      return
    }

    void assetCacheService.resolve({ url: audioUrl, role: 'voice' }).then((resolved) => {
      start(resolved || resolveDisplayAssetUrl(audioUrl) || audioUrl)
    }).catch(() => {
      start(resolveDisplayAssetUrl(audioUrl) || audioUrl)
    })
  }

  useEffect(() => () => {
    playGenRef.current += 1
    releaseMediaElement(audioRef.current)
    audioRef.current = null
  }, [])

  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={(event) => {
        event.stopPropagation()
        handlePlayAudio()
      }}
      className={cn(
        'absolute right-2 top-2 flex size-7 items-center justify-center rounded-full bg-background/75 text-primary shadow-sm backdrop-blur transition-colors hover:bg-primary/10 active:scale-95',
        audioPlaying && 'bg-primary/10',
      )}
    >
      <Volume2 className={cn('size-3.5', audioPlaying && 'animate-pulse')} />
    </button>
  )
}

function IconButton({
  label,
  onClick,
  children,
}: {
  label: string
  onClick: () => void
  children: ReactNode
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      className="flex size-7 items-center justify-center rounded-full text-foreground/70 transition-colors hover:bg-muted hover:text-foreground"
      onClick={(event) => {
        event.stopPropagation()
        onClick()
      }}
    >
      {children}
    </button>
  )
}
