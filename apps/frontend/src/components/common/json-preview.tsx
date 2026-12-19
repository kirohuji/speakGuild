import { useMemo, useState } from 'react'
import { Check, ChevronRight, Copy, FoldVertical, UnfoldVertical } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/cn'

type ExpandMode = 'default' | 'all' | 'none'

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function isExpandable(value: unknown): value is Record<string, unknown> | unknown[] {
  return Array.isArray(value) || isPlainObject(value)
}

export function summarizeJsonValue(value: unknown): string {
  if (value == null) return '无数据'
  if (Array.isArray(value)) return `${value.length} 项`
  if (isPlainObject(value)) {
    if ('confirmed' in value) {
      const reason = typeof value.reason === 'string' ? value.reason.trim() : ''
      const status = value.confirmed ? '已确认' : '未确认'
      return reason ? `${status} · ${reason}` : status
    }
    const preview = pickPreviewText(value)
    const count = `${Object.keys(value).length} 个字段`
    return preview ? `${preview} · ${count}` : count
  }
  if (typeof value === 'string') return value
  return String(value)
}

function pickPreviewText(value: Record<string, unknown>): string | null {
  for (const key of ['prompt', 'question', 'text', 'en', 'title', 'id', 'itemId']) {
    const item = value[key]
    if (typeof item === 'string' && item.trim()) return item.trim()
  }
  return null
}

function childEntries(value: Record<string, unknown> | unknown[]): Array<[string, unknown]> {
  if (Array.isArray(value)) return value.map((item, index) => [String(index), item])
  return Object.entries(value)
}

function collectPaths(
  value: unknown,
  path: string,
  depth: number,
  maxDepth: number,
  out: Set<string>,
  seen: WeakSet<object>,
) {
  if (!isExpandable(value) || seen.has(value)) return
  seen.add(value)
  if (depth < maxDepth) out.add(path)
  for (const [key, child] of childEntries(value)) {
    collectPaths(child, `${path}.${key}`, depth + 1, maxDepth, out, seen)
  }
}

function defaultExpandedPaths(value: unknown, defaultExpandDepth: number): Set<string> {
  const paths = new Set<string>()
  collectPaths(value, '$', 0, defaultExpandDepth, paths, new WeakSet())
  return paths
}

function allExpandedPaths(value: unknown): Set<string> {
  const paths = new Set<string>()
  collectPaths(value, '$', 0, Number.POSITIVE_INFINITY, paths, new WeakSet())
  return paths
}

function formatJson(value: unknown): string {
  if (value == null) return 'null'
  try {
    return JSON.stringify(value, null, 2)
  } catch {
    return String(value)
  }
}

function JsonScalar({ value }: { value: unknown }) {
  if (value === null) return <span className="text-muted-foreground">null</span>
  if (value === undefined) return <span className="text-muted-foreground">undefined</span>
  if (typeof value === 'string') {
    return <span className="break-all text-foreground">&quot;{value}&quot;</span>
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return <span className="text-primary">{String(value)}</span>
  }
  return <span className="break-all text-muted-foreground">{String(value)}</span>
}

function JsonNode({
  name,
  value,
  path,
  depth,
  expanded,
  onToggle,
  seen,
}: {
  name?: string
  value: unknown
  path: string
  depth: number
  expanded: Set<string>
  onToggle: (path: string) => void
  seen: WeakSet<object>
}) {
  const expandable = isExpandable(value)
  const circular = expandable && seen.has(value)
  const open = expandable && !circular && expanded.has(path)
  const entries = expandable && !circular ? childEntries(value) : []
  const bracket = Array.isArray(value) ? ['[', ']'] : ['{', '}']

  if (expandable && !circular) seen.add(value)

  return (
    <div className="min-w-0">
      <div className="flex min-w-0 items-start gap-1">
        {expandable && !circular ? (
          <button
            type="button"
            className="mt-0.5 inline-flex size-4 shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:bg-muted hover:text-foreground"
            aria-expanded={open}
            aria-label={open ? '收起' : '展开'}
            onClick={() => onToggle(path)}
          >
            <ChevronRight className={cn('size-3.5 transition-transform', open && 'rotate-90')} />
          </button>
        ) : (
          <span className="size-4 shrink-0" />
        )}
        <div className="min-w-0 flex-1 font-mono text-[11px] leading-5">
          {name != null ? (
            <>
              <span className="text-muted-foreground">{Array.isArray(value) || /^\d+$/.test(name) ? name : `"${name}"`}</span>
              <span className="text-muted-foreground">: </span>
            </>
          ) : null}
          {circular ? (
            <span className="text-muted-foreground">[Circular]</span>
          ) : expandable ? (
            <button
              type="button"
              className="text-left text-muted-foreground hover:text-foreground"
              onClick={() => onToggle(path)}
            >
              {open
                ? bracket[0]
                : `${bracket[0]}${entries.length ? ` ${entries.length} ${Array.isArray(value) ? 'items' : 'keys'} ` : ''}${bracket[1]}`}
            </button>
          ) : (
            <JsonScalar value={value} />
          )}
        </div>
      </div>
      {open ? (
        <div className="ml-2 border-l border-border/60 pl-2">
          {entries.length === 0 ? (
            <div className="pl-5 font-mono text-[11px] leading-5 text-muted-foreground">{bracket[1]}</div>
          ) : (
            <>
              {entries.map(([key, child]) => (
                <JsonNode
                  key={`${path}.${key}`}
                  name={key}
                  value={child}
                  path={`${path}.${key}`}
                  depth={depth + 1}
                  expanded={expanded}
                  onToggle={onToggle}
                  seen={seen}
                />
              ))}
              <div className="pl-5 font-mono text-[11px] leading-5 text-muted-foreground">{bracket[1]}</div>
            </>
          )}
        </div>
      ) : null}
    </div>
  )
}

export function JsonPreview({
  value,
  defaultExpandDepth = 1,
  className,
}: {
  value: unknown
  defaultExpandDepth?: number
  className?: string
}) {
  const [mode, setMode] = useState<ExpandMode>('default')
  const [customExpanded, setCustomExpanded] = useState<Set<string> | null>(null)
  const [copied, setCopied] = useState(false)

  const expanded = useMemo(() => {
    if (customExpanded) return customExpanded
    if (mode === 'all') return allExpandedPaths(value)
    if (mode === 'none') return new Set<string>()
    return defaultExpandedPaths(value, defaultExpandDepth)
  }, [customExpanded, defaultExpandDepth, mode, value])

  const togglePath = (path: string) => {
    setCustomExpanded((prev) => {
      const next = new Set(prev ?? expanded)
      if (next.has(path)) next.delete(path)
      else next.add(path)
      return next
    })
  }

  const copyJson = async () => {
    try {
      await navigator.clipboard.writeText(formatJson(value))
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1200)
    } catch {
      // 剪贴板不可用时保持原按钮文案
    }
  }

  if (value == null) {
    return (
      <div className={cn('rounded-lg bg-muted/40 px-3 py-4 text-center text-xs text-muted-foreground', className)}>
        无数据
      </div>
    )
  }

  return (
    <div className={cn('flex min-h-0 flex-col overflow-hidden rounded-md bg-muted/30', className)}>
      <div className="flex shrink-0 items-center justify-end gap-0.5 px-1 py-0.5">
        <Button
          type="button"
          size="icon-xs"
          variant="ghost"
          aria-label="全部展开"
          onClick={() => {
            setMode('all')
            setCustomExpanded(null)
          }}
        >
          <UnfoldVertical />
        </Button>
        <Button
          type="button"
          size="icon-xs"
          variant="ghost"
          aria-label="全部收起"
          onClick={() => {
            setMode('none')
            setCustomExpanded(null)
          }}
        >
          <FoldVertical />
        </Button>
        <Button
          type="button"
          size="icon-xs"
          variant="ghost"
          aria-label={copied ? '已复制' : '复制 JSON'}
          onClick={() => { void copyJson() }}
        >
          {copied ? <Check /> : <Copy />}
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-auto p-2">
        {isExpandable(value) ? (
          <JsonNode
            value={value}
            path="$"
            depth={0}
            expanded={expanded}
            onToggle={togglePath}
            seen={new WeakSet()}
          />
        ) : (
          <div className="px-1 font-mono text-[11px] leading-5">
            <JsonScalar value={value} />
          </div>
        )}
      </div>
    </div>
  )
}
