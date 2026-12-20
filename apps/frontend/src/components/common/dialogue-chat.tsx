import { useMemo, type ReactNode } from 'react'
import { DialogueAvatar } from '@/components/common/dialogue-avatar'
import { cn } from '@/lib/cn'
import type { DialogueHastTurn, HastNode } from '@/lib/dialogue-markdown'
import { assignSpeakerThemes } from '@/lib/dialogue-speaker'

function HastInline({ node }: { node: HastNode }) {
  if (typeof node.value === 'string' && node.type !== 'element') return <>{node.value}</>
  if (node.tagName === 'br') return <br />

  const children = (node.children ?? []).map((child, index) => <HastInline key={index} node={child} />)
  if (node.tagName === 'strong' || node.tagName === 'b') return <strong className="font-semibold text-foreground">{children}</strong>
  if (node.tagName === 'em' || node.tagName === 'i') return <em>{children}</em>
  if (node.tagName === 'code') return <code className="rounded bg-background/70 px-1 py-0.5 font-mono text-[0.82em]">{children}</code>
  if (node.tagName === 'del' || node.tagName === 's') return <s>{children}</s>
  if (node.tagName === 'p') return <>{children}</>
  return <>{children}</>
}

const NARRATION_CARD =
  'not-prose mx-auto my-3 max-w-[34rem] rounded-xl border border-dashed border-[#e0d6c4] bg-[#f6f1e7] px-4 py-2 text-center text-[12.5px] italic leading-6 text-[#6a6358] [&_strong]:font-semibold [&_strong]:not-italic [&_strong]:text-[#5a5348]'

export function DialogueNarration({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div data-dialogue-narration className={cn(NARRATION_CARD, className)}>
      {children}
    </div>
  )
}

export function DialogueChat({ turns, className }: { turns: DialogueHastTurn[]; className?: string }) {
  const themes = useMemo(
    () => assignSpeakerThemes(turns.filter((turn) => turn.kind === 'speech').map((turn) => turn.speaker)),
    [turns],
  )

  return (
    <div
      data-dialogue-chat
      className={cn('not-prose my-4 flex flex-col gap-3.5', className)}
    >
      {turns.map((turn, index) => {
        if (turn.kind === 'narration') {
          return (
            <div
              key={`${turn.speaker}-${index}`}
              data-dialogue-narration
              className={cn(NARRATION_CARD, 'my-0 max-w-[92%]')}
            >
              <p className="text-[10px] font-semibold not-italic tracking-[0.16em] text-[#8a8175]">{turn.speaker}</p>
              <div className="mt-0.5">
                <HastInline node={turn.content} />
              </div>
            </div>
          )
        }

        const right = turn.side === 'right'
        const theme = themes.get(turn.speaker)
        return (
          <div
            key={`${turn.speaker}-${index}`}
            className={cn('flex max-w-[90%] items-start gap-2', right ? 'ml-auto flex-row-reverse' : 'mr-auto')}
          >
            <DialogueAvatar speaker={turn.speaker} />
            <div className={cn('flex min-w-0 flex-col', right ? 'items-end' : 'items-start')}>
              <span className={cn('mb-0.5 px-0.5 text-[10px] font-normal leading-none tracking-wide', theme?.name ?? 'text-muted-foreground')}>
                {turn.speaker}
              </span>
              <div
                className={cn(
                  'rounded-2xl px-3.5 py-2 text-left text-[14px] leading-6',
                  right ? 'rounded-tr-md' : 'rounded-tl-md',
                  theme?.bubble ?? 'bg-muted/55 text-foreground',
                )}
              >
                <HastInline node={turn.content} />
              </div>
            </div>
          </div>
        )
      })}
    </div>
  )
}
