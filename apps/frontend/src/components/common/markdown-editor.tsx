import { useEffect, useRef, type ReactNode } from 'react'
import MDEditor, { type MDEditorProps } from '@uiw/react-md-editor'
import '@uiw/react-md-editor/markdown-editor.css'
import { DialogueChat, DialogueNarration } from '@/components/common/dialogue-chat'
import { hastText, isNarrationParagraph, parseDialogueFromHast, reactNodeText } from '@/lib/dialogue-markdown'
import { cn } from '@/lib/cn'
import { bindSyncedScroll, resolveMarkdownLiveScrollPair } from '@/lib/synced-scroll'

const markdownPreviewOptions = {
  components: {
    table: ({ node, children }: { node?: unknown; children?: ReactNode }) => {
      const dialogue = parseDialogueFromHast(node as Parameters<typeof parseDialogueFromHast>[0])
      if (dialogue) return <DialogueChat turns={dialogue} />
      return <table>{children}</table>
    },
    p: ({ node, children }: { node?: unknown; children?: ReactNode }) => (
      isNarrationParagraph(hastText(node as Parameters<typeof hastText>[0]) || reactNodeText(children))
        ? <DialogueNarration>{children}</DialogueNarration>
        : <p>{children}</p>
    ),
  },
}

interface MarkdownEditorProps extends Omit<MDEditorProps, 'onChange'> {
  value: string
  onChange?: (value: string) => void
  height?: number
  preview?: 'live' | 'edit' | 'preview'
  label?: string
  placeholder?: string
  disabled?: boolean
  minimal?: boolean
  className?: string
}

export function MarkdownEditor({
  value,
  onChange,
  height = 250,
  preview = 'live',
  label,
  disabled = false,
  minimal = false,
  className,
  ...rest
}: MarkdownEditorProps) {
  const rootRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const root = rootRef.current
    if (!root) return
    return bindSyncedScroll(root, (target) => resolveMarkdownLiveScrollPair(root, target))
  }, [])

  return (
    <div className={cn('space-y-1.5', className)}>
      {label && (
        <label className="text-xs font-medium text-foreground/80">{label}</label>
      )}
      <div
        ref={rootRef}
        data-color-mode="light"
        className={cn(
          '[&_.w-md-editor]:shadow-none [&_.w-md-editor]:border [&_.w-md-editor]:border-border [&_.w-md-editor]:rounded-lg [&_.w-md-editor-text]:!min-h-full [&_.w-md-editor-preview]:pb-8 [&_.w-md-editor-text-input]:pb-8',
          minimal && '[&_.w-md-editor-toolbar]:hidden',
          disabled && '[&_.w-md-editor]:opacity-60 [&_.w-md-editor]:pointer-events-none',
        )}
      >
        <MDEditor
          value={value}
          onChange={(val) => onChange?.(val || '')}
          height={height}
          preview={preview}
          visibleDragbar={false}
          hideToolbar={false}
          {...rest}
          previewOptions={{
            ...markdownPreviewOptions,
            ...rest.previewOptions,
            components: {
              ...markdownPreviewOptions.components,
              ...rest.previewOptions?.components,
            },
          }}
          enableScroll={false}
        />
      </div>
    </div>
  )
}
