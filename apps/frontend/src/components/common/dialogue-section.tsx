import { useLayoutEffect, useMemo, useRef, type ReactNode } from 'react'
import { Pause, Play } from 'lucide-react'
import { DialogueDisplayProvider, useDialogueDisplay, useLocalDialogueDisplay } from '@/components/common/dialogue-display'
import { DialogueTimelineProvider, useDialogueTimeline, useTeachingDialogue } from '@/components/common/dialogue-playback'
import { Switch } from '@/components/ui/switch'
import { cn } from '@/lib/cn'
import { alignDialogueSectionStart, followDialogueLine, releaseDialoguePlaybackSpace, reserveDialoguePlaybackSpace } from '@/lib/dialogue-scroll'

function DialogueSectionControls() {
  const display = useDialogueDisplay()
  const timeline = useDialogueTimeline()
  if (!display) return null

  return (
    <div className="ml-auto flex shrink-0 items-center gap-1.5">
      {timeline && (
        <button
          type="button"
          className="flex size-7 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted/70 hover:text-foreground"
          aria-label={timeline.playing ? '停止播放' : '播放对话'}
          onClick={() => (timeline.playing ? timeline.stop() : timeline.start())}
        >
          {timeline.playing ? <Pause className="size-3.5" /> : <Play className="size-3.5" />}
        </button>
      )}
      <Switch
        checked={display.showChinese}
        onCheckedChange={display.setShowChinese}
        aria-label="显示中文"
        className="shrink-0"
      />
    </div>
  )
}

function DialogueSectionBody({
  title,
  children,
  className,
}: {
  title: string
  children: ReactNode
  className?: string
}) {
  const timeline = useDialogueTimeline()
  const sectionRef = useRef<HTMLElement>(null)
  const alignedRef = useRef(false)

  useLayoutEffect(() => {
    const section = sectionRef.current
    if (!section || !timeline?.playing) {
      alignedRef.current = false
      if (section) releaseDialoguePlaybackSpace(section)
      return
    }
    const syncScroll = () => {
      reserveDialoguePlaybackSpace(section)
      if (!alignedRef.current || timeline.current < 0) {
        alignDialogueSectionStart(section)
        alignedRef.current = true
      }
      const active = section.querySelector<HTMLElement>('[data-dialogue-active="true"]')
      if (active) followDialogueLine(active)
    }
    syncScroll()
    const frame = requestAnimationFrame(syncScroll)
    return () => {
      cancelAnimationFrame(frame)
      if (!timeline?.playing) releaseDialoguePlaybackSpace(section)
    }
  }, [timeline?.current, timeline?.playing, timeline?.revealed])

  return (
    <section ref={sectionRef} data-dialogue-section className={cn('not-prose mb-3', className)}>
      <div className="mb-2 flex items-center gap-2">
        <h2 className="min-w-0 flex-1 truncate text-2xl font-bold tracking-tight text-foreground">{title}</h2>
        <DialogueSectionControls />
      </div>
      <div>{children}</div>
    </section>
  )
}

export function DialogueSection({
  title,
  children,
  className,
}: {
  title: string
  children: ReactNode
  className?: string
}) {
  const display = useLocalDialogueDisplay()
  const teaching = useTeachingDialogue()
  const items = useMemo(() => {
    const matched = teaching.sections.find((section) => section.title === title)
    return matched?.items ?? []
  }, [teaching.sections, title])

  return (
    <DialogueDisplayProvider {...display}>
      <DialogueTimelineProvider items={items}>
        <DialogueSectionBody title={title} className={className}>
          {children}
        </DialogueSectionBody>
      </DialogueTimelineProvider>
    </DialogueDisplayProvider>
  )
}
