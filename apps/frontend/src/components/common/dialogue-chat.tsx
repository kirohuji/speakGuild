import { useMemo, type ReactNode } from 'react'
import { Pause, Play } from 'lucide-react'
import { toast } from 'sonner'
import { DialogueAvatar } from '@/components/common/dialogue-avatar'
import { DialogueDisplayProvider, useDialogueDisplay, useLocalDialogueDisplay } from '@/components/common/dialogue-display'
import {
  DialogueTimelineProvider,
  clipPlaybackKey,
  occurrenceOf,
  useDialogueTimeline,
  useSpeakerDisplayName,
  useTeachingDialogue,
  useTimelineItemState,
} from '@/components/common/dialogue-playback'
import { teachingDialogueClipUrl } from '@/lib/teaching-dialogue'
import { Switch } from '@/components/ui/switch'
import { cn } from '@/lib/cn'
import {
  hastText,
  sliceHastByChars,
  splitHastDialogue,
  teachingDialogueItemsFromTurns,
  type DialogueHastTurn,
  type HastNode,
  type TeachingDialogueItem,
} from '@/lib/dialogue-markdown'
import { assignSpeakerThemes } from '@/lib/dialogue-speaker'

function HastInline({ node }: { node: HastNode }) {
  if (typeof node.value === 'string' && node.type !== 'element') return <>{node.value}</>
  if (node.tagName === 'br') return <br />

  const children = (node.children ?? []).map((child, index) => <HastInline key={index} node={child} />)
  if (node.tagName === 'strong' || node.tagName === 'b') return <strong className="font-bold text-foreground">{children}</strong>
  if (node.tagName === 'em' || node.tagName === 'i') return <em>{children}</em>
  if (node.tagName === 'code') return <code className="rounded bg-background/70 px-1 py-0.5 font-mono text-[0.82em]">{children}</code>
  if (node.tagName === 'del' || node.tagName === 's') return <s>{children}</s>
  if (node.tagName === 'p') return <>{children}</>
  return <>{children}</>
}

function TypeCaret({ show }: { show: boolean }) {
  if (!show) return null
  return <span aria-hidden className="ml-px inline-block h-[0.95em] w-px translate-y-[0.12em] animate-pulse bg-current align-baseline opacity-70" />
}

function visibleCharCount(total: number, typing: boolean, progress: number) {
  if (!typing || total <= 0) return total
  return Math.min(total, Math.floor(Math.max(0, Math.min(1, progress)) * total))
}

const NARRATION_CARD =
  'not-prose mx-auto my-3 max-w-[34rem] rounded-xl border border-dashed border-[#e0d6c4]/45 bg-[#f6f1e7]/40 px-4 py-2.5 text-center text-[14px] italic leading-7 text-[#6a6358]/75'

function itemFromTurn(turn: DialogueHastTurn): TeachingDialogueItem {
  return teachingDialogueItemsFromTurns([{
    speaker: turn.speaker,
    kind: turn.kind,
    content: hastText(turn.content),
  }])[0]!
}

function narrationItem(text: string, speaker = '场景'): TeachingDialogueItem {
  return { kind: 'narration', speaker, text }
}

export function DialogueNarration({ children, className }: { children: ReactNode; className?: string }) {
  const text = typeof children === 'string' ? children : ''
  const scene = useTimelineItemState(narrationItem(text, '场景'), 0)
  const narration = useTimelineItemState(narrationItem(text, '旁白'), 0)
  const spoken = useTimelineItemState(narrationItem(text, '叙述'), 0)
  const timeline = useDialogueTimeline()
  const matched = [scene, narration, spoken].find((state, index) => {
    const speaker = index === 0 ? '场景' : index === 1 ? '旁白' : '叙述'
    return timeline?.items.some((item) => item.kind === 'narration' && item.speaker === speaker && item.text === text)
  }) ?? scene
  const typing = Boolean(matched.active)
  const visible = visibleCharCount(text.length, typing, timeline?.progress ?? 1)

  if (timeline?.playing && !matched.visible) return null

  return (
    <div
      data-dialogue-narration
      data-dialogue-active={matched.active ? 'true' : undefined}
      className={cn(NARRATION_CARD, matched.active && 'shadow-[0_8px_18px_rgba(90,62,38,0.16)]', className)}
    >
      {typing && text ? (
        <>
          {text.slice(0, visible)}
          <TypeCaret show={visible < text.length} />
        </>
      ) : children}
    </div>
  )
}

function DialogueSpeech({
  turn,
  typing,
  progress,
}: {
  turn: DialogueHastTurn
  typing: boolean
  progress: number
}) {
  const display = useDialogueDisplay()
  const showChinese = display?.showChinese ?? false
  const { english, chinese } = splitHastDialogue(turn.content)
  const chineseText = chinese ? chinese : null
  const englishLen = hastText(english).length
  const chineseLen = showChinese && chineseText ? hastText(chineseText).length : 0
  const total = englishLen + chineseLen
  const visible = visibleCharCount(total, typing, progress)
  const englishVisible = Math.min(englishLen, visible)
  const chineseVisible = Math.max(0, visible - englishLen)
  const showCaret = typing && visible < total

  return (
    <>
      <div className="min-h-6 font-bold leading-6 text-foreground [&_strong]:font-bold">
        <HastInline node={typing ? sliceHastByChars(english, englishVisible) : english} />
        {!(showChinese && chineseText && englishVisible >= englishLen) && <TypeCaret show={showCaret} />}
      </div>
      {showChinese && chineseText && (!typing || englishVisible >= englishLen) && (
        <div className="mt-1 min-h-6 text-[13px] font-normal leading-6 text-foreground/70">
          <HastInline node={typing ? sliceHastByChars(chineseText, chineseVisible) : chineseText} />
          {englishVisible >= englishLen && <TypeCaret show={showCaret} />}
        </div>
      )}
    </>
  )
}

function TimelineTurn({
  turn,
  item,
  occurrence,
  themeName,
  bubble,
}: {
  turn: DialogueHastTurn
  item: TeachingDialogueItem
  occurrence: number
  themeName?: string
  bubble?: string
}) {
  const state = useTimelineItemState(item, occurrence)
  const displayName = useSpeakerDisplayName(turn.speaker)
  const timeline = useDialogueTimeline()
  const teaching = useTeachingDialogue()
  const clipPlaying = timeline?.clipKey === clipPlaybackKey(item, occurrence)
  const typing = Boolean(state.active)
  const progress = typing ? (timeline?.progress ?? 0) : 1
  const narrationText = hastText(turn.content)
  const narrationVisible = visibleCharCount(narrationText.length, typing, progress)

  if (!state.visible) return null

  if (turn.kind === 'narration') {
    return (
      <div
        data-dialogue-narration
        data-dialogue-active={state.active ? 'true' : undefined}
        className={cn(NARRATION_CARD, 'my-0 max-w-[92%]', state.active && 'shadow-[0_8px_18px_rgba(90,62,38,0.16)]')}
      >
        {typing ? (
          <>
            {narrationText.slice(0, narrationVisible)}
            <TypeCaret show={narrationVisible < narrationText.length} />
          </>
        ) : (
          <HastInline node={turn.content} />
        )}
      </div>
    )
  }

  const right = turn.side === 'right'
  const playLine = () => {
    if (!timeline) return
    if (clipPlaying) {
      timeline.stop()
      return
    }
    if (!teachingDialogueClipUrl(teaching.config, item, occurrence)) {
      toast.error('请先生成对话音频')
      return
    }
    timeline.playClip(item, occurrence)
  }

  return (
    <div
      data-dialogue-active={state.active ? 'true' : undefined}
      className={cn(
        'flex max-w-[90%] items-start gap-2',
        right ? 'ml-auto flex-row-reverse' : 'mr-auto',
      )}
    >
      <DialogueAvatar speaker={turn.speaker} />
      <div className={cn('flex min-w-0 flex-col', right ? 'items-end' : 'items-start')}>
        <span className={cn('mb-0.5 px-0.5 text-[10px] font-normal leading-none tracking-wide', themeName ?? 'text-muted-foreground')}>
          {displayName}
        </span>
        <button
          type="button"
          className={cn(
            'rounded-2xl px-3.5 py-2 text-left text-[14px] leading-6 transition-[box-shadow,filter,transform]',
            right ? 'rounded-tr-md' : 'rounded-tl-md',
            bubble ?? 'bg-muted/55 text-foreground',
            'cursor-pointer hover:brightness-[0.98]',
            (state.active || clipPlaying) && 'brightness-[1.02] shadow-[0_8px_18px_rgba(90,62,38,0.22),0_2px_6px_rgba(90,62,38,0.12)]',
          )}
          aria-label={clipPlaying ? '停止播放这句' : '播放这句'}
          aria-pressed={clipPlaying}
          onClick={playLine}
        >
          <DialogueSpeech turn={turn} typing={typing} progress={progress} />
        </button>
      </div>
    </div>
  )
}

function DialogueChatBody({ turns, className }: { turns: DialogueHastTurn[]; className?: string }) {
  const themes = useMemo(
    () => assignSpeakerThemes(turns.filter((turn) => turn.kind === 'speech').map((turn) => turn.speaker)),
    [turns],
  )
  const items = useMemo(() => turns.map(itemFromTurn), [turns])

  return (
    <div data-dialogue-chat className={cn('not-prose my-4 flex flex-col gap-3.5', className)}>
      {turns.map((turn, index) => (
        <TimelineTurn
          key={`${turn.speaker}-${index}`}
          turn={turn}
          item={items[index]!}
          occurrence={occurrenceOf(items, index)}
          themeName={themes.get(turn.speaker)?.name}
          bubble={themes.get(turn.speaker)?.bubble}
        />
      ))}
    </div>
  )
}

function DialoguePlayButton() {
  const timeline = useDialogueTimeline()
  if (!timeline) return null
  return (
    <button
      type="button"
      className="flex size-7 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted/70 hover:text-foreground"
      aria-label={timeline.playing ? '停止播放' : '播放对话'}
      onClick={() => (timeline.playing ? timeline.stop() : timeline.start())}
    >
      {timeline.playing ? <Pause className="size-3.5" /> : <Play className="size-3.5" />}
    </button>
  )
}

export function DialogueChat({ turns, className }: { turns: DialogueHastTurn[]; className?: string }) {
  const inherited = useDialogueDisplay()
  const local = useLocalDialogueDisplay()
  const items = useMemo(() => turns.map(itemFromTurn), [turns])

  if (inherited) return <DialogueChatBody turns={turns} className={className} />

  return (
    <DialogueDisplayProvider {...local}>
      <DialogueTimelineProvider items={items}>
        <div className="relative">
          <div className="mb-1 flex items-center justify-end gap-1.5">
            <DialoguePlayButton />
            <Switch
              checked={local.showChinese}
              onCheckedChange={local.setShowChinese}
              aria-label="显示中文"
            />
          </div>
          <DialogueChatBody turns={turns} className={cn('mt-0', className)} />
        </div>
      </DialogueTimelineProvider>
    </DialogueDisplayProvider>
  )
}
