import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useIsMobile } from '@/hooks/use-mobile'
import { InsightPracticeHostProvider } from './insight-practice-host'
import {
  BookText,
  BookmarkPlus,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  FileText,
  MessageSquareText,
  ArrowLeftRight,
  ListMusic,
  Loader2,
  Save,
  TextQuote,
  Volume2,
  Siren,
  X,
} from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Dialog, DialogContent, DialogTitle, DialogDescription } from '@/components/ui/dialog'
import { Drawer, DrawerContent, DrawerTitle } from '@/components/ui/drawer'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Skeleton } from '@/components/ui/skeleton'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { ManagedDictionaryView } from '@/components/common/managed-dictionary-view'
import { cn } from '@/lib/cn'
import { useBgmSuppress } from '@/lib/bgm-suppress'
import { MarkdownContent } from '@/features/system/components/markdown-content'
import { isAndroid, isIOS } from '@/lib/native'
import { enrichWord, type WordEnrichmentResult } from '@/lib/practice-ai-api'
import { ensureExampleAudio, ensurePhraseAudio, lookupManagedDictionary } from '@/lib/dictionary-lookup'
import { learningContentRepository } from '@/lib/offline'
import { audioDiag } from '@/lib/offline/audio-playback-diag'
import { deferredPackAssetService } from '@/lib/offline/deferred-pack-asset.service'
import { useAttemptedRequest } from '@/hooks/use-attempted-request'
import { useCachedAudio } from '@/hooks/use-cached-audio'
import { useOnlineStatus } from '@/hooks/use-online-status'
import { showRequestError } from '@/lib/request-feedback'
import type { DictionaryEntry } from '@/features/admin/api-dictionary'
import { type TopicDetail } from '../api/english-practice-api'
import { SaveToNotebookDrawer } from '@/features/expression/components/save-to-notebook-drawer'
import { WordMeaningInline, WordMeaningLines } from '@/features/learning/components/word-meaning-lines'
import { InsightPracticeButton } from './insight-practice-button'
import { InsightRegenerateButton, useInsightRegeneration, type InsightRegenerationPatch } from './insight-regeneration'
import { ContentIssueDialog } from '@/features/feedback/components/content-issue-dialog'
import {
  getMyContentIssueReportKeys,
  type ContentIssueType,
  type SubmitContentIssuePayload,
  type SubmitContentIssueResponse,
} from '@/features/feedback/api-content-issues'
import {
  buildContentIssueReportKey,
  loadReportedContentIssueKeys,
  markContentIssueReported,
  mergeReportedContentIssueKeys,
} from '@/features/feedback/lib/content-issue-report-key'
import { useAuth } from '@/providers/auth-provider'
import { usePreferencesStore } from '@/stores/preferences.store'
import { cacheInsightContentPatch, type InsightContentPatch } from '@/lib/offline/insight-content'
import { patternSlotLabel, type PatternSlot } from '@/features/learning/lib/pattern-slot'
import { InsightListLoadMoreSentinel, insightLoadMoreAfterIndex } from './insight-list-load-more'
import { useDoubleTapTabSwitch } from '../hooks/use-double-tap-tab-switch'

const WORD_INSIGHT_TABS = ['description', 'examples', 'dictionary']
const SIMPLE_INSIGHT_TABS = ['description', 'examples']

type VocabularyInsight = {
  kind: 'word'
  id: string
  word: string
  meaning?: string
  partOfSpeech?: string | null
  phoneticUs?: string | null
  phoneticUk?: string | null
  audioUsUrl?: string | null
  audioUkUrl?: string | null
  definitionEn?: string | null
  synonyms?: string[]
  examples?: unknown
  description?: string | null
  difficulty?: string
  sceneName?: string
}

type ChunkInsight = {
  kind: 'chunk'
  id: string
  text: string
  meaning: string
  description?: string | null
  examples?: TopicDetail['activeChunks'][number]['examples']
  sceneName?: string
  /** 是否已保存到学习库 */
  saved?: boolean
}

type PatternInsight = {
  kind: 'pattern'
  id: string
  pattern: string
  meaning?: string
  slots?: PatternSlot[]
  example?: string
  description?: string | null
  examples?: unknown
  difficulty?: string
  sceneName?: string
  /** 是否已保存到学习库 */
  saved?: boolean
}

export type LearningInsightItem = VocabularyInsight | ChunkInsight | PatternInsight

function textOrEmpty(value: unknown) {
  return typeof value === 'string' ? value.trim() : ''
}

function normalizeVocabExamples(value: unknown): Array<{ en: string; zh?: string; note?: string | null; level?: string; audioUrl?: string | null }> {
  let raw = value
  if (typeof raw === 'string') {
    const text = raw.trim()
    try {
      raw = JSON.parse(raw)
    } catch {
      return text ? [{ en: text }] : []
    }
  }
  if (!Array.isArray(raw)) return []
  return raw
    .map((item) => {
      if (typeof item === 'string') return { en: item.trim() }
      if (!item || typeof item !== 'object') return null
      const record = item as Record<string, unknown>
      const en = textOrEmpty(record.en) || textOrEmpty(record.english) || textOrEmpty(record.sentence) || textOrEmpty(record.text)
      const zh = textOrEmpty(record.zh) || textOrEmpty(record.cn) || textOrEmpty(record.chinese) || textOrEmpty(record.translation)
      const note = textOrEmpty(record.note) || null
      const level = textOrEmpty(record.level)
      const audioUrl = textOrEmpty(record.audioUrl) || null
      return en ? { en, ...(zh ? { zh } : {}), ...(note ? { note } : {}), ...(level ? { level } : {}), ...(audioUrl ? { audioUrl } : {}) } : null
    })
    .filter(Boolean) as Array<{ en: string; zh?: string; note?: string | null; level?: string; audioUrl?: string | null }>
}

/** 解析 description 文本中的 **标题：** 段落结构 */
function parseDescriptionSections(text: string): { title: string; body: string }[] {
  if (!text.trim()) return []

  // 按 **xxx：** 或 **xxx:** 分割（注意：冒号在 ** 内部）
  const parts = text.split(/(\*\*[^*]+\*\*\s*)/g)
  const sections: { title: string; body: string }[] = []

  for (let i = 0; i < parts.length; i++) {
    const trimmed = parts[i].trim()
    if (!trimmed) continue

    // 匹配 **标题：** 或 **标题:**
    const headerMatch = trimmed.match(/^\*\*([^*]+)\*\*$/)
    if (headerMatch) {
      // 去掉标题末尾的 ： 或 :
      const title = headerMatch[1].trim().replace(/[：:]\s*$/, '')
      const body = i + 1 < parts.length ? parts[i + 1].trim() : ''
      sections.push({ title, body })
      i++ // 跳过已消费的 body
    } else {
      // 第一个标题之前的前导文字
      sections.push({ title: '', body: trimmed })
    }
  }

  return sections
}

/** 将 body 文本拆成条目：按换行或按 "1. 2. 3." / "- " 模式 */
function splitBodyItems(body: string): { prefix?: string; content: string }[] {
  // 有换行：仅当行含列表标记时才拆成条目，否则保持为整段文本
  if (body.includes('\n')) {
    const lines = body.split(/\n+/).filter(Boolean)
    const hasListMarker = lines.some((line) => /^(\d+[.、)]\s+|[-•]\s+)/.test(line.trim()))
    if (hasListMarker) {
      return lines.map((line) => {
        const trimmed = line.trim()
        const numMatch = trimmed.match(/^(\d+)[.、)]\s+/)
        const bulletMatch = trimmed.match(/^[-•]\s+/)
        if (numMatch) return { prefix: numMatch[1], content: trimmed.slice(numMatch[0].length) }
        if (bulletMatch) return { content: trimmed.slice(bulletMatch[0].length) }
        return { content: trimmed }
      })
    }
    // 无列表标记 → 作为单段文本
    return [{ content: body.trim() }]
  }

  // 无换行但含编号列表："1. xxx 2. xxx"
  const numberedSplit = body.split(/(?=\d+[.、)]\s+)/g).filter(Boolean)
  if (numberedSplit.length > 1) {
    return numberedSplit.map((part) => {
      const trimmed = part.trim()
      const numMatch = trimmed.match(/^(\d+)[.、)]\s+/)
      if (numMatch) return { prefix: numMatch[1], content: trimmed.slice(numMatch[0].length) }
      return { content: trimmed }
    })
  }

  // 无换行但含 - 列表："- xxx - yyy"
  const bulletSplit = body.split(/(?=[-•]\s+)/g).filter(Boolean)
  if (bulletSplit.length > 1) {
    return bulletSplit.map((part) => {
      const trimmed = part.trim()
      const bulletMatch = trimmed.match(/^[-•]\s+/)
      if (bulletMatch) return { content: trimmed.slice(bulletMatch[0].length) }
      return { content: trimmed }
    })
  }

  return [{ content: body.trim() }]
}

/** 渲染 section body：单段文本、有序列表（编号）或无序列表（bullet） */
function SectionBody({ text }: { text: string }) {
  const items = splitBodyItems(text)

  if (items.length === 1 && !items[0].prefix) {
    return <p className="text-sm leading-6 text-muted-foreground">{renderInline(items[0].content)}</p>
  }

  // 全部有数字前缀 → 有序列表
  const isOrdered = items.every((item) => item.prefix)

  if (isOrdered) {
    return (
      <ol className="space-y-1.5" style={{ listStyleType: 'none', paddingLeft: 0 }}>
        {items.map((item, i) => (
          <li key={i} className="flex items-start gap-2 text-sm leading-6 text-muted-foreground">
            <span className="shrink-0 text-right text-xs tabular-nums leading-6 text-muted-foreground/50">{item.prefix}.</span>
            <span className="min-w-0">{renderInline(item.content)}</span>
          </li>
        ))}
      </ol>
    )
  }

  // 无序列表
  return (
    <ul className="space-y-1.5">
      {items.map((item, i) => (
        <li key={i} className="flex items-start gap-2 text-sm leading-6 text-muted-foreground">
          <span className="mt-[7px] block size-1 shrink-0 rounded-full bg-muted-foreground/25" />
          <span className="min-w-0">{renderInline(item.content)}</span>
        </li>
      ))}
    </ul>
  )
}

/** 行内渲染：处理 `code` 和 **bold** */
function renderInline(text: string): ReactNode {
  const parts = text.split(/(\*\*.+?\*\*|`[^`]+`)/g)
  return parts.map((part, i) => {
    if (part.startsWith('**') && part.endsWith('**')) {
      return <strong key={i} className="font-semibold text-foreground/85">{part.slice(2, -2)}</strong>
    }
    if (part.startsWith('`') && part.endsWith('`')) {
      return <code key={i} className="rounded bg-muted px-1 py-0.5 text-[12px] text-foreground/80">{part.slice(1, -1)}</code>
    }
    return <span key={i}>{part}</span>
  })
}

/** 把 **小节标题：** 拆成独立段落。覆盖核心含义、用法提示、易错点、常见搭配、类似表达、句式解析、使用场景、替换练习等。 */
function separateInsightSections(markdown: string) {
  return markdown
    .replace(/([^\n])\n?(?=\*\*[^*\n]+[：:]\*\*)/g, '$1\n\n')
    .replace(/\n{3,}/g, '\n\n')
}

function RichText({ text }: { text: string }) {
  if (!text.trim()) return null
  return (
    <MarkdownContent
      content={separateInsightSections(text)}
      className="flex flex-col gap-6 [&_ol]:!mb-0 [&_p]:!mb-0 [&_ul]:!mb-0"
    />
  )
}

type ServerPreview = {
  dictionary: DictionaryEntry | null | 'loading' | 'error'
  onUpdated: (patch: InsightRegenerationPatch) => void
}

interface LearningInsightDialogProps {
  practiceUnitId?: string
  items: LearningInsightItem[]
  index: number
  open: boolean
  onOpenChange: (open: boolean) => void
  onIndexChange: (index: number) => void
  /** Absolute playlist size (may exceed loaded `items.length`). */
  total?: number
  /**
   * Absolute offset of `items[0]` in the full playlist.
   * Lean append playlists keep this at 0 (`index` is absolute).
   */
  windowOffset?: number
  /** Append the next lean page when the playlist drawer scrolls near the end. */
  onLoadMore?: () => void
  /** 在"我的学习库"页面使用时设为 true，隐藏保存按钮 */
  hideSaveActions?: boolean
  /** 'inspect' | 'guided' | 'review' — review 模式底部显示复述输入 */
  mode?: string
  /** modal=弹层；rail=桌面右栏内嵌（关闭时由外层回退学习统计） */
  presentation?: 'modal' | 'rail'
  /** Preview the stored fields using the same renderer as the learner. */
  serverPreview?: ServerPreview
}

export function LearningInsightDialog({
  practiceUnitId,
  items,
  index,
  open,
  onOpenChange,
  onIndexChange,
  total,
  windowOffset = 0,
  onLoadMore,
  hideSaveActions = false,
  mode,
  presentation = 'modal',
  serverPreview,
}: LearningInsightDialogProps) {
  const { t } = useTranslation()
  const { session } = useAuth()
  const isServerPreview = Boolean(serverPreview)
  useBgmSuppress('learning-insight-dialog', open)
  const current = items[index] ?? null
  const playlistTotal = Math.max(total ?? items.length, items.length)
  const absoluteIndex = windowOffset + index
  const usesAbsoluteIndex = total != null
  const hasPrev = absoluteIndex > 0
  const hasNext = absoluteIndex < playlistTotal - 1
  const isMobile = useIsMobile()
  const [playlistOpen, setPlaylistOpen] = useState(false)
  const [contentIssueOpen, setContentIssueOpen] = useState(false)
  const [reportedIssueKeys, setReportedIssueKeys] = useState<Set<string>>(() => new Set())
  const [practiceView, setPracticeView] = useState<ReactNode>(null)
  const touchStartX = useRef(0)
  const touchStartY = useRef(0)
  const touchAxis = useRef<'pending' | 'horizontal' | 'vertical'>('pending')

  useEffect(() => {
    if (!open) setPracticeView(null)
  }, [open])

  useEffect(() => {
    const userId = session?.user?.id
    if (!open || !userId || isServerPreview) {
      if (!userId) setReportedIssueKeys(new Set())
      return
    }
    setReportedIssueKeys(loadReportedContentIssueKeys(userId))
    void getMyContentIssueReportKeys({ surface: 'insight' })
      .then((res) => {
        setReportedIssueKeys(mergeReportedContentIssueKeys(userId, res.keys || []))
      })
      .catch(() => undefined)
  }, [open, session?.user?.id, isServerPreview])

  const currentReportKey = useMemo(() => {
    if (!current) return ''
    return buildContentIssueReportKey({
      surface: 'insight',
      contentKind: current.kind,
      contentId: current.id,
    })
  }, [current])

  const currentIssueReported = !serverPreview && Boolean(currentReportKey && reportedIssueKeys.has(currentReportKey))

  const practiceHost = useMemo(() => ({
    openPractice: (node: ReactNode) => setPracticeView(node),
    closePractice: () => setPracticeView(null),
  }), [])

  // Native packages defer only this word's two pronunciations. Start opening
  // the retained ZIP after the dialog is visible so the first tap shares the
  // same in-flight work without delaying the dialog itself.
  useEffect(() => {
    if (!open || current?.kind !== 'word') return
    const surface = hideSaveActions ? 'library' : 'pack'
    audioDiag('insight.preload', {
      surface,
      word: current.word,
      audioUsUrl: current.audioUsUrl ?? null,
      audioUkUrl: current.audioUkUrl ?? null,
      exampleCount: Array.isArray(current.examples) ? current.examples.length : 0,
    })
    void deferredPackAssetService.preload([current.audioUsUrl, current.audioUkUrl])
  }, [open, current, hideSaveActions])

  const emitIndexChange = useCallback((nextAbsolute: number) => {
    onIndexChange(usesAbsoluteIndex ? nextAbsolute : nextAbsolute - windowOffset)
  }, [onIndexChange, usesAbsoluteIndex, windowOffset])

  const gotoPrev = useCallback(() => {
    if (hasPrev) emitIndexChange(absoluteIndex - 1)
  }, [absoluteIndex, emitIndexChange, hasPrev])

  const gotoNext = useCallback(() => {
    if (hasNext) emitIndexChange(absoluteIndex + 1)
  }, [absoluteIndex, emitIndexChange, hasNext])

  const buildInsightIssuePayload = useCallback((issueType: ContentIssueType, userNote?: string): SubmitContentIssuePayload => {
    if (!current) {
      return { surface: 'insight', issueType, userNote }
    }
    const text = current.kind === 'word'
      ? current.word
      : current.kind === 'chunk'
        ? current.text
        : current.pattern
    return {
      surface: 'insight',
      issueType,
      userNote,
      summary: text,
      contentKind: current.kind,
      contentId: current.id,
      packId: practiceUnitId,
      context: {
        kind: current.kind,
        text,
        meaning: current.meaning,
        exampleText: Array.isArray(current.examples)
          ? String((current.examples[0] as any)?.en ?? '')
          : '',
        word: current.kind === 'word' ? current.word : undefined,
      },
    }
  }, [current, practiceUnitId])

  const handleInsightIssueResolved = useCallback(async (result: SubmitContentIssueResponse) => {
    const userId = session?.user?.id
    const key = result.reportKey || currentReportKey
    if (userId && key && result.action !== 'rejected') {
      markContentIssueReported(userId, key)
      setReportedIssueKeys((prev) => {
        const next = new Set(prev)
        next.add(key)
        return next
      })
    }
    if (result.action !== 'regenerated' || !current || !result.patch) return
    const patch: InsightContentPatch = {}
    if ('description' in result.patch) patch.description = result.patch.description as string | undefined
    if ('examples' in result.patch) patch.examples = result.patch.examples
    if (!patch.description && !patch.examples) return
    try {
      await cacheInsightContentPatch(current.kind, current.id, patch)
    } catch (error) {
      console.error('[insight] failed to cache content-issue patch', error)
    }
  }, [current, currentReportKey, session?.user?.id])

  // 键盘导航
  useEffect(() => {
    if (!open) return
    const handler = (event: KeyboardEvent) => {
      if (document.querySelector('[data-insight-practice]')) return
      if (event.key === 'ArrowLeft') gotoPrev()
      if (event.key === 'ArrowRight') gotoNext()
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [open, gotoPrev, gotoNext])

  // 触摸滑动切换
  const handleTouchStart = useCallback((e: React.TouchEvent) => {
    if (document.querySelector('[data-insight-practice]')) return
    if (e.touches.length !== 1) {
      touchAxis.current = 'vertical'
      return
    }
    touchStartX.current = e.touches[0].clientX
    touchStartY.current = e.touches[0].clientY
    touchAxis.current = 'pending'
  }, [])

  const handleTouchMove = useCallback((e: React.TouchEvent) => {
    if (document.querySelector('[data-insight-practice]')) return
    if (touchAxis.current !== 'pending' || e.touches.length !== 1) return
    const deltaX = e.touches[0].clientX - touchStartX.current
    const deltaY = e.touches[0].clientY - touchStartY.current
    if (Math.hypot(deltaX, deltaY) < 12) return
    touchAxis.current = Math.abs(deltaX) > Math.abs(deltaY) * 1.25 ? 'horizontal' : 'vertical'
  }, [])

  const handleTouchEnd = useCallback(
    (e: React.TouchEvent) => {
      if (document.querySelector('[data-insight-practice]')) return
      if (touchAxis.current !== 'horizontal') return
      const deltaX = e.changedTouches[0].clientX - touchStartX.current
      const deltaY = e.changedTouches[0].clientY - touchStartY.current
      if (Math.abs(deltaX) < 64 || Math.abs(deltaX) <= Math.abs(deltaY) * 1.25) return
      if (deltaX > 0) gotoPrev()
      else gotoNext()
    },
    [gotoPrev, gotoNext],
  )

  const selectFromPlaylist = (idx: number) => {
    emitIndexChange(windowOffset + idx)
    setPlaylistOpen(false)
  }

  const useRail = presentation === 'rail' && !isMobile

  if (!open || !current) return null

  const playlistBody = (
    <ScrollArea className="min-h-0 min-w-0 max-w-full flex-1 overflow-x-hidden px-4 pb-8 pt-2">
      <div className="w-full max-w-full min-w-0 space-y-1 overflow-hidden">
        {items.map((item, i) => {
          const Icon = item.kind === 'word' ? BookText : item.kind === 'chunk' ? MessageSquareText : TextQuote
          const iconTone = item.kind === 'word'
            ? 'text-sky-600 dark:text-sky-400'
            : item.kind === 'chunk'
              ? 'text-emerald-600 dark:text-emerald-400'
              : 'text-violet-600 dark:text-violet-400'
          const title =
            item.kind === 'word' ? item.word : item.kind === 'chunk' ? item.text : item.pattern
          const isActive = i === index
          const loadMoreAfter = insightLoadMoreAfterIndex(items.length)

          return (
            <div key={item.id}>
              <button
                type="button"
                onClick={() => selectFromPlaylist(i)}
                className={cn(
                  'grid w-full max-w-full min-w-0 grid-cols-[1.25rem_minmax(0,1fr)_auto] items-center gap-2.5 overflow-hidden rounded-xl px-3 py-2.5 text-left transition-colors',
                  isActive
                    ? 'bg-primary/10 text-primary'
                    : 'text-foreground hover:bg-muted',
                )}
              >
                <Icon className={cn('size-4 shrink-0', iconTone)} />
                <span className="min-w-0 max-w-full overflow-hidden">
                  <span className="block truncate font-english text-sm font-medium">{title}</span>
                  <WordMeaningInline meaning={item.meaning} className="mt-0" />
                </span>
                {isActive ? (
                  <Badge variant="default" className="max-w-[4.5rem] shrink-0 truncate px-1.5 py-0 text-[10px]">
                    {t('insight.current')}
                  </Badge>
                ) : (
                  <span className="w-0" />
                )}
              </button>
              {i === loadMoreAfter ? (
                <InsightListLoadMoreSentinel
                  enabled={items.length < playlistTotal}
                  itemCount={items.length}
                  onLoadMore={onLoadMore}
                />
              ) : null}
            </div>
          )
        })}
      </div>
    </ScrollArea>
  )

  const insightBody = (
    <InsightPracticeHostProvider value={practiceHost}>
      <div className="flex h-full min-h-0 flex-1 flex-col" data-insight-practice={practiceView ? '' : undefined}>
        {practiceView ? (
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
            {practiceView}
          </div>
        ) : (
          <>
            <InsightHeader
              item={current}
              surface={hideSaveActions ? 'library' : 'pack'}
              onClose={() => onOpenChange(false)}
              onReport={serverPreview || currentIssueReported ? undefined : () => setContentIssueOpen(true)}
              reported={currentIssueReported}
              compact={useRail}
              meaningAction={serverPreview && <InsightRegenerateButton item={current} field="meaning" onUpdated={serverPreview.onUpdated} serverPreview />}
            />
            {currentIssueReported && (
              <div className="mx-4 mb-2 flex items-center gap-2 rounded-lg bg-muted/50 px-3 py-2 text-xs text-muted-foreground">
                <Siren className="size-3.5 shrink-0 opacity-50" />
                <span>{t('contentIssue.reportedLocked', { defaultValue: '本题已报错处理，仅可查看' })}</span>
              </div>
            )}
            <div
              className={cn(
                'scrollbar-hide min-h-0 flex-1 overflow-y-auto overscroll-contain',
                currentIssueReported && 'pointer-events-none select-none opacity-80',
              )}
            >
              {current.kind === 'word' && <WordInsight item={current} hideSave={hideSaveActions} practiceUnitId={practiceUnitId} serverPreview={serverPreview} />}
              {current.kind === 'chunk' && <ChunkInsightView item={current} hideSave={hideSaveActions} practiceUnitId={practiceUnitId} serverPreview={serverPreview} />}
              {current.kind === 'pattern' && <PatternInsightView item={current} hideSave={hideSaveActions} practiceUnitId={practiceUnitId} serverPreview={serverPreview} />}
            </div>
            <div className={cn('flex shrink-0 items-center justify-between gap-3 bg-muted/10 px-3 py-2.5', !useRail && (isIOS() || isAndroid()) && 'pb-safe')}>
              <Button variant="ghost" size="sm" onClick={gotoPrev} disabled={!hasPrev} className="gap-1 border-0 bg-primary/10 text-primary shadow-none hover:bg-primary/16 hover:text-primary">
                <ChevronLeft className="size-4" /> {t('insight.prev')}
              </Button>
              <span className="text-xs tabular-nums text-muted-foreground">
                {absoluteIndex + 1} / {playlistTotal}
              </span>
              <div className="flex items-center gap-1.5">
                <Button variant="ghost" size="sm" onClick={gotoNext} disabled={!hasNext} className="gap-1 border-0 bg-primary/10 text-primary shadow-none hover:bg-primary/16 hover:text-primary">
                  {t('insight.next')} <ChevronRight className="size-4" />
                </Button>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  onClick={() => setPlaylistOpen(true)}
                  title={t('insight.playlist')}
                >
                  <ListMusic className="size-4" />
                </Button>
              </div>
            </div>
          </>
        )}
      </div>
    </InsightPracticeHostProvider>
  )

  return (
    <>
      {useRail ? (
        <div className="flex h-full min-h-0 flex-col">
          {insightBody}
        </div>
      ) : (
        <Dialog open={open} onOpenChange={onOpenChange}>
          <DialogContent
            data-keyboard-overlay="practice"
            className="app-surface drawer-surface left-0 top-0 !z-[10000] flex h-[100dvh] w-screen max-w-none translate-x-0 translate-y-0 flex-col gap-0 overflow-hidden rounded-none p-0 pt-safe md:left-[50%] md:top-[50%] md:h-[88vh] md:max-w-3xl md:translate-x-[-50%] md:translate-y-[-50%] md:rounded-2xl md:pt-0 [&>button]:hidden"
            onTouchStart={handleTouchStart}
            onTouchMove={handleTouchMove}
            onTouchEnd={handleTouchEnd}
            onTouchCancel={() => { touchAxis.current = 'vertical' }}
          >
            <DialogTitle className="sr-only">
              {current.kind === 'word' ? current.word : current.kind === 'chunk' ? current.text : current.pattern}
            </DialogTitle>
            <DialogDescription className="sr-only">
              {current.kind === 'word' ? current.meaning : current.kind === 'chunk' ? current.meaning : ''}
            </DialogDescription>
            {insightBody}
          </DialogContent>
        </Dialog>
      )}

      {isMobile ? (
        <Drawer open={playlistOpen} onOpenChange={setPlaylistOpen}>
          <DrawerContent showHandle={false} className={cn('h-[100dvh] w-full max-w-full overflow-hidden overscroll-contain rounded-none pt-safe !z-[10001]', (isIOS() || isAndroid()) && 'pb-safe')} overlayClassName="!z-[10001]">
            <div className="flex min-w-0 items-center justify-between gap-3 px-5 pb-2 pt-1">
              <DrawerTitle className="min-w-0 truncate text-lg">{t('insight.playlist')}</DrawerTitle>
              <button
                type="button"
                onClick={() => setPlaylistOpen(false)}
                className="flex size-8 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground transition-colors hover:bg-muted/80 hover:text-foreground"
              >
                <ChevronDown className="size-5" />
              </button>
            </div>
            {playlistBody}
          </DrawerContent>
        </Drawer>
      ) : (
        <Dialog open={playlistOpen} onOpenChange={setPlaylistOpen}>
          <DialogContent
            overlayClassName="!z-[10001]"
            className="!z-[10001] flex h-[min(80vh,720px)] max-w-lg flex-col gap-0 overflow-hidden p-0 sm:rounded-2xl"
          >
            <div className="relative z-10 flex shrink-0 items-center justify-between gap-3 border-b border-border/60 bg-background px-5 py-3 pr-14">
              <DialogTitle className="min-w-0 truncate text-lg">{t('insight.playlist')}</DialogTitle>
            </div>
            {playlistBody}
          </DialogContent>
        </Dialog>
      )}

      <ContentIssueDialog
        open={contentIssueOpen}
        onOpenChange={setContentIssueOpen}
        surface="insight"
        buildPayload={buildInsightIssuePayload}
        onResolved={(result) => { void handleInsightIssueResolved(result) }}
      />
    </>
  )
}

function InsightHeader({
  item,
  surface,
  onClose,
  onReport,
  reported = false,
  compact = false,
  meaningAction,
}: {
  item: LearningInsightItem
  surface: 'pack' | 'library'
  onClose: () => void
  onReport?: () => void
  reported?: boolean
  compact?: boolean
  meaningAction?: ReactNode
}) {
  const { t } = useTranslation()
  const Icon = item.kind === 'word' ? BookText : item.kind === 'chunk' ? MessageSquareText : TextQuote
  const iconTone = item.kind === 'word'
    ? 'bg-sky-500/10 text-sky-600 dark:text-sky-400'
    : item.kind === 'chunk'
      ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
      : 'bg-violet-500/10 text-violet-600 dark:text-violet-400'
  const title = item.kind === 'word' ? item.word : item.kind === 'chunk' ? item.text : item.pattern
  const subtitle = item.meaning
  const label = item.kind === 'word' ? t('insight.vocabulary') : item.kind === 'chunk' ? t('insight.chunk') : t('insight.pattern')
  const isWord = item.kind === 'word'
  const hasBothPhonetics = isWord && item.phoneticUs && item.phoneticUk
  const preferredUk = usePreferencesStore((state) => state.wordPronunciationAccent === 'uk')
  const [showUk, setShowUk] = useState(preferredUk)

  useEffect(() => {
    setShowUk(preferredUk)
  }, [preferredUk, item.id])

  const { play: playCachedAudio, stop: stopAudio, isPlaying } = useCachedAudio()
  const playAudio = useCallback(async (url?: string | null, assetId?: string | null, role = 'voice') => {
    if (!url && !assetId) return
    audioDiag('insight.play_phonetic', {
      surface,
      word: isWord ? item.word : title,
      accent: showUk ? 'uk' : 'us',
      url: url || null,
      assetId: assetId || null,
      audioUsUrl: isWord ? item.audioUsUrl ?? null : null,
      audioUkUrl: isWord ? item.audioUkUrl ?? null : null,
    })
    await playCachedAudio(url, assetId, role)
  }, [isWord, item, playCachedAudio, showUk, surface, title])

  return (
    <div className={cn('shrink-0', compact ? 'px-1 pb-3 pt-1' : 'px-5 pb-4 pt-9 md:px-6')}>
      <div className="flex items-start gap-3">
        <div className={cn('mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-xl', iconTone)}>
          <Icon className="size-[18px]" />
        </div>
        <div className="min-w-0 flex-1">
          <Badge variant="secondary" className="mb-1.5">{label}</Badge>
          <h2 className={cn('break-words font-english font-bold leading-tight text-foreground', compact ? 'text-lg' : 'text-xl')}>{title}</h2>
          {meaningAction && !subtitle?.trim()
            ? <p className="text-sm text-muted-foreground">暂无中文释义</p>
            : <WordMeaningLines meaning={subtitle} />}
          {/* 音标：切换按钮在左，音标在右 */}
          {isWord && (item.phoneticUs || item.phoneticUk) && (
            <div className="mt-2 flex items-center gap-1.5">
              {hasBothPhonetics ? (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      stopAudio()
                      setShowUk((prev) => !prev)
                    }}
                    className="flex size-6 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                    aria-label={showUk ? t('insight.switchToUs') : t('insight.switchToUk')}
                  >
                    <ArrowLeftRight className="size-3.5" />
                  </button>
                  <PhoneticPill
                    label={showUk ? t('insight.accentUk') : t('insight.accentUs')}
                    value={showUk ? item.phoneticUk! : item.phoneticUs!}
                    audioUrl={showUk ? item.audioUkUrl : item.audioUsUrl}
                    onPlay={playAudio}
                    isPlaying={isPlaying}
                  />
                </>
              ) : (
                <PhoneticPill
                  label={item.phoneticUs ? t('insight.accentUs') : t('insight.accentUk')}
                  value={(item.phoneticUs || item.phoneticUk)!}
                  audioUrl={item.phoneticUs ? item.audioUsUrl : item.audioUkUrl}
                  onPlay={playAudio}
                  isPlaying={isPlaying}
                />
              )}
            </div>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {meaningAction}
          {(onReport || reported) && (
            <button
              type="button"
              onClick={() => onReport?.()}
              disabled={reported}
              className="flex size-8 items-center justify-center rounded-full bg-background/60 text-muted-foreground transition-colors hover:bg-background hover:text-foreground disabled:pointer-events-none disabled:opacity-50"
              aria-label={reported
                ? t('contentIssue.reportedHint', { defaultValue: '已提交纠错' })
                : t('contentIssue.title', { defaultValue: '内容纠错' })}
              title={reported
                ? t('contentIssue.reportedHint', { defaultValue: '已提交纠错' })
                : t('contentIssue.title', { defaultValue: '内容纠错' })}
            >
              <Siren className="size-4" />
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            aria-label={t('common.close', { defaultValue: '关闭' })}
            className="flex size-8 items-center justify-center rounded-full bg-background/60 text-muted-foreground transition-colors hover:bg-background hover:text-foreground"
          >
            <X className="size-4" />
          </button>
        </div>
      </div>
    </div>
  )
}

type InsightViewOptions = { hideSave?: boolean; practiceUnitId?: string; serverPreview?: ServerPreview }

function WordInsight({ item: original, hideSave = false, practiceUnitId, serverPreview }: InsightViewOptions & { item: VocabularyInsight }) {
  const isServerPreview = Boolean(serverPreview)
  const { item, onUpdated } = useInsightRegeneration(original, isServerPreview)
  const { t } = useTranslation()
  const isOnline = useOnlineStatus()
  const [dictData, setDictData] = useState<DictionaryEntry | null | 'loading'>(null)
  const [enrichData, setEnrichData] = useState<WordEnrichmentResult | null | 'loading'>(null)
  const [activeTab, setActiveTab] = useState('description')
  const [dictionaryRequested, setDictionaryRequested] = useState(false)
  const [showUncommon, setShowUncommon] = useState(false)
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)
  const [saveDrawerOpen, setSaveDrawerOpen] = useState(false)
  const [exampleAudioMap, setExampleAudioMap] = useState<Record<string, string>>({})
  const [exampleLoadingKey, setExampleLoadingKey] = useState<string | null>(null)
  const [playingExampleKey, setPlayingExampleKey] = useState<string | null>(null)
  const { play: playCachedAudio, activeUrl: playingExampleUrl, stop: stopExampleAudio } = useCachedAudio()
  const surface = hideSave ? 'library' : 'pack'
  const playExample = useCallback(async (exampleText: string, localAudioUrl?: string | null) => {
    const key = exampleText.trim().toLowerCase()
    if (!key || exampleLoadingKey) return
    const cachedUrl = localAudioUrl?.trim() || exampleAudioMap[key] || null
    setExampleLoadingKey(key)
    try {
      audioDiag('insight.play_example', {
        surface,
        kind: 'word',
        word: item.word,
        url: cachedUrl,
        ensure: !cachedUrl,
      })
      if (cachedUrl) {
        setPlayingExampleKey(key)
        await playCachedAudio(cachedUrl, null, 'dictionary_example')
        return
      }
      const result = await ensureExampleAudio(item.word, exampleText, 'us')
      setExampleAudioMap((prev) => ({ ...prev, [key]: result.audioUrl }))
      setPlayingExampleKey(key)
      await playCachedAudio(result.audioUrl, null, 'dictionary_example')
    } catch (error) {
      setPlayingExampleKey(null)
      showRequestError(error, t('learning.audioUnavailable'))
    } finally {
      setExampleLoadingKey(null)
    }
  }, [exampleAudioMap, exampleLoadingKey, item.word, playCachedAudio, surface, t])
  const { hasAttempted, resetAttempted, runOnce } = useAttemptedRequest()

  useEffect(() => {
    setDictData(null)
    setEnrichData(null)
    setActiveTab('description')
    setDictionaryRequested(false)
    resetAttempted()
    setShowUncommon(false)
    setExampleAudioMap({})
    setExampleLoadingKey(null)
    setPlayingExampleKey(null)
    stopExampleAudio()
  }, [item.word, resetAttempted, stopExampleAudio])

  useEffect(() => {
    if (!playingExampleUrl) setPlayingExampleKey(null)
  }, [playingExampleUrl])

  useEffect(() => {
    if (hideSave) return
    learningContentRepository.isExpressionSaved('word', item.word).then(setSaved)
  }, [hideSave, item.word])

  useEffect(() => {
    const attemptKey = `dictionary:${item.word}`
    if (isServerPreview || !dictionaryRequested || hasAttempted(attemptKey) || dictData === 'loading' || dictData) return
    setDictData('loading')
    runOnce(attemptKey, () => lookupManagedDictionary(item.word))
      .then((result) => {
        if (result !== undefined) setDictData(result)
      })
      .catch(() => setDictData(null))
  }, [dictionaryRequested, dictData, hasAttempted, item.word, runOnce, isServerPreview])

  useEffect(() => {
    const needsFallback = !textOrEmpty(item.meaning)
      || !textOrEmpty(item.description)
      || (!textOrEmpty(item.phoneticUs) && !textOrEmpty(item.phoneticUk))
      || normalizeVocabExamples(item.examples).length === 0
    const attemptKey = `enrich:${item.word}`
    if (isServerPreview || !needsFallback || hasAttempted(attemptKey) || enrichData) return
    setEnrichData('loading')
    const summary = [item.meaning, item.definitionEn].filter(Boolean).join(' | ')
    runOnce(attemptKey, () => enrichWord(item.word, summary))
      .then((result) => {
        if (result !== undefined) setEnrichData(result)
      })
      .catch(() => setEnrichData(null))
  }, [enrichData, hasAttempted, item.definitionEn, item.description, item.examples, item.meaning, item.word, runOnce, isServerPreview])

  const enriched = enrichData !== 'loading' ? enrichData : null
  const localExamples = normalizeVocabExamples(item.examples)
  const fallbackExamples = !localExamples.length && enriched?.examples?.length ? enriched.examples : []
  const examples = localExamples.length ? localExamples : fallbackExamples
  const descriptionText = textOrEmpty(item.description)
  const dictionary = serverPreview ? serverPreview.dictionary : dictData
  const dictEntry = typeof dictionary === 'object' ? dictionary : null
  const dictionaryStatus = dictionary === 'loading' ? '检查中…'
    : dictionary === 'error' ? '检查失败' : dictEntry ? '已生成' : '未生成'

  const saveWord = async () => {
    setSaveDrawerOpen(true)
  }

  const saveWordToNotebooks = async (notebookIds: string[]) => {
    setSaving(true)
    try {
      audioDiag('library.save_word', {
        word: item.word,
        id: item.id,
        audioUsUrl: item.audioUsUrl ?? null,
        audioUkUrl: item.audioUkUrl ?? null,
        exampleAudioUrls: normalizeVocabExamples(item.examples).map((ex) => ex.audioUrl ?? null).filter(Boolean).slice(0, 6),
        notebookCount: notebookIds.length,
      })
      await learningContentRepository.saveExpressionEntryAndSync({
        kind: 'word',
        text: item.word,
        meaning: item.meaning,
        sceneName: item.sceneName,
        corrected: item.description,
        contentSnapshot: item,
        sourceType: 'vocabulary',
        sourceId: item.id,
        notebookIds,
      })
      setSaved(true)
      toast.success(t('insight.savedToLibrary'))
    } finally {
      setSaving(false)
    }
  }

  const changeTab = useCallback((value: string) => {
    setActiveTab(value)
    if (value === 'dictionary') setDictionaryRequested(true)
  }, [])

  const { containerRef: tabTapRef, onTouchStart: onTabTapStart, onTouchEnd: onTabDoubleTap } = useDoubleTapTabSwitch(
    WORD_INSIGHT_TABS,
    activeTab,
    changeTab,
  )

  return (
    <Tabs value={activeTab} onValueChange={changeTab} className="flex h-full flex-col">
      <div className="flex shrink-0 items-center gap-2 px-5 pt-3 md:px-6">
        <div className="scrollbar-hide min-w-0 flex-1 overflow-x-auto">
        <TabsList>
          <TabsTrigger value="description">{t('insight.explanation')}</TabsTrigger>
          <TabsTrigger value="examples">{t('insight.examples')}</TabsTrigger>
          <TabsTrigger value="dictionary">
            {t('insight.dictionary')}
            {serverPreview && <span className="ml-1 text-xs">· {dictionaryStatus}</span>}
          </TabsTrigger>
        </TabsList>
        </div>
        {!hideSave && (
          <Button onClick={saveWord} disabled={saving} variant={saved ? 'secondary' : 'default'} size="icon" className="size-8 shrink-0" aria-label={saved ? t('learning.alreadyAdded') : t('learning.addToLibrary')} title={saved ? t('learning.alreadyAdded') : t('learning.addToLibrary')}>
            {saving ? <Loader2 className="size-3.5 animate-spin" /> : <BookmarkPlus className="size-3.5" />}
          </Button>
        )}
        <InsightPracticeButton item={item} unitId={practiceUnitId} />
        <InsightRegenerateButton item={item} field={activeTab} onUpdated={serverPreview?.onUpdated ?? onUpdated} serverPreview={isServerPreview} />
      </div>
      <div
        ref={tabTapRef}
        className="relative min-h-0 flex-1"
        onTouchStart={onTabTapStart}
        onTouchEnd={onTabDoubleTap}
      >
        {/* 讲解 */}
        <TabsContent value="description" className="absolute inset-0 mt-0 overflow-hidden px-5 md:px-6 data-[state=inactive]:hidden">
          <ScrollArea className="h-full">
            <div className="py-4 pr-3">
              {descriptionText ? (
                <RichText text={descriptionText} />
              ) : enriched?.memoryTip ? (
                <p className="text-sm leading-6 text-muted-foreground">{enriched.memoryTip}</p>
              ) : enrichData === 'loading' ? (
                <Skeleton className="h-16 w-full rounded-md" />
              ) : (
                <p className="text-sm text-muted-foreground">{t('insight.noExplanation')}</p>
              )}
            </div>
          </ScrollArea>
        </TabsContent>

        {/* 词典 */}
        <TabsContent value="dictionary" className="absolute inset-0 mt-0 overflow-hidden px-5 md:px-6 data-[state=inactive]:hidden">
          <ScrollArea className="h-full">
            <div className="space-y-4 py-4 pr-3">
              {dictionary === 'error' ? (
                <p className="text-sm text-muted-foreground" role="status">词典检查失败</p>
              ) : dictionary === 'loading' ? (
                <div className="space-y-2">
                  {[1, 2, 3].map((i) => <Skeleton key={i} className="h-24 w-full" />)}
                </div>
              ) : dictEntry ? (
                <ManagedDictionaryView
                  entry={dictEntry}
                  showUncommon={showUncommon}
                  onToggleUncommon={() => setShowUncommon((value) => !value)}
                />
              ) : (
                <p className="text-sm text-muted-foreground">{t('insight.noDictionary')}</p>
              )}
            </div>
          </ScrollArea>
        </TabsContent>

        {/* 例句 */}
        <TabsContent value="examples" className="absolute inset-0 mt-0 overflow-hidden px-5 md:px-6 data-[state=inactive]:hidden">
          <ScrollArea className="h-full">
            <div className="space-y-3 py-4 pr-3">
              {enrichData === 'loading' && examples.length === 0 ? (
                <div className="space-y-2">
                  {[1, 2].map((i) => <Skeleton key={i} className="h-20 w-full" />)}
                </div>
              ) : examples.length ? (
                examples.slice(0, 6).map((example, index) => {
                  const exampleKey = example.en.trim().toLowerCase()
                  const audioUrl = example.audioUrl?.trim() || exampleAudioMap[exampleKey] || null
                  const canPlay = Boolean(audioUrl) || isOnline
                  return (
                    <ExampleBlock
                      key={index}
                      en={example.en}
                      zh={example.zh}
                      note={example.note ?? undefined}
                      level={example.level}
                      audioUrl={audioUrl}
                      canPlay={canPlay}
                      loading={exampleLoadingKey === exampleKey}
                      playing={playingExampleKey === exampleKey}
                      onPlayExample={playExample}
                    />
                  )
                })
              ) : (
                <p className="rounded-md bg-muted p-4 text-sm text-muted-foreground">{t('insight.noExamples')}</p>
              )}
            </div>
          </ScrollArea>
        </TabsContent>
      </div>
      <SaveToNotebookDrawer
        entry={{ kind: 'word', text: item.word }}
        onRemoved={() => { void learningContentRepository.isExpressionSaved('word', item.word).then(setSaved) }}
        open={saveDrawerOpen}
        onOpenChange={setSaveDrawerOpen}
        onSave={saveWordToNotebooks}
      />
    </Tabs>
  )
}

function PhoneticPill({
  label,
  value,
  audioUrl,
  onPlay,
  isPlaying = false,
}: {
  label: string
  value: string
  audioUrl?: string | null
  onPlay: (url: string) => void
  isPlaying?: boolean
}) {
  const { t } = useTranslation()
  const canPlay = Boolean(audioUrl)

  if (!canPlay) {
    return (
      <span className="inline-flex h-8 items-center gap-1.5 rounded-md bg-muted px-2.5 font-ipa text-xs text-muted-foreground">
        <span className="font-sans text-[11px] font-semibold text-foreground/70">{label}</span>
        <span>{value}</span>
      </span>
    )
  }

  return (
    <button
      type="button"
      onClick={() => onPlay(audioUrl!)}
      aria-label={t('insight.pronunciation')}
      aria-pressed={isPlaying}
      className={cn(
        'inline-flex h-8 items-center gap-1.5 rounded-md bg-muted px-2.5 font-ipa text-xs text-muted-foreground transition-colors hover:text-foreground',
      )}
    >
      <span className="font-sans text-[11px] font-semibold text-foreground/70">{label}</span>
      <span>{value}</span>
      <Volume2
        className={cn('size-3.5 shrink-0', isPlaying ? 'animate-pulse text-primary' : 'text-muted-foreground')}
        aria-hidden="true"
      />
    </button>
  )
}

function ChunkInsightView({ item: original, hideSave = false, practiceUnitId, serverPreview }: InsightViewOptions & { item: ChunkInsight }) {
  const { item, onUpdated } = useInsightRegeneration(original, Boolean(serverPreview))
  const { t } = useTranslation()
  const isOnline = useOnlineStatus()
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(item.saved ?? false)
  const [saveDrawerOpen, setSaveDrawerOpen] = useState(false)
  const [activeTab, setActiveTab] = useState('description')
  const [exampleAudioMap, setExampleAudioMap] = useState<Record<string, string>>({})
  const [exampleLoadingKey, setExampleLoadingKey] = useState<string | null>(null)
  const [playingExampleKey, setPlayingExampleKey] = useState<string | null>(null)
  const { play: playCachedAudio, activeUrl: playingExampleUrl, stop: stopExampleAudio } = useCachedAudio()
  const surface = hideSave ? 'library' : 'pack'
  const playExample = useCallback(async (exampleText: string, localAudioUrl?: string | null) => {
    const key = exampleText.trim().toLowerCase()
    if (!key || exampleLoadingKey) return
    const cachedUrl = localAudioUrl?.trim() || exampleAudioMap[key] || null
    setExampleLoadingKey(key)
    try {
      audioDiag('insight.play_example', {
        surface,
        kind: 'chunk',
        text: item.text,
        url: cachedUrl,
        ensure: !cachedUrl,
      })
      if (cachedUrl) {
        setPlayingExampleKey(key)
        await playCachedAudio(cachedUrl, null, 'dictionary_example')
        return
      }
      const audioUrl = await ensurePhraseAudio(exampleText, 'us')
      setExampleAudioMap((prev) => ({ ...prev, [key]: audioUrl }))
      setPlayingExampleKey(key)
      await playCachedAudio(audioUrl, null, 'dictionary_example')
    } catch (error) {
      setPlayingExampleKey(null)
      showRequestError(error, t('learning.audioUnavailable'))
    } finally {
      setExampleLoadingKey(null)
    }
  }, [exampleAudioMap, exampleLoadingKey, item.text, playCachedAudio, surface, t])

  useEffect(() => {
    setExampleAudioMap({})
    setExampleLoadingKey(null)
    setPlayingExampleKey(null)
    stopExampleAudio()
  }, [item.text, stopExampleAudio])

  useEffect(() => {
    if (!playingExampleUrl) setPlayingExampleKey(null)
  }, [playingExampleUrl])

  useEffect(() => {
    if (hideSave) return
    learningContentRepository.isExpressionSaved('chunk', item.text).then(setSaved)
  }, [hideSave, item.text])

  const saveChunk = async () => {
    if (saved) return
    setSaveDrawerOpen(true)
  }

  const saveChunkToNotebooks = async (notebookIds: string[]) => {
    setSaving(true)
    await learningContentRepository.saveExpressionEntryAndSync({
      kind: 'chunk',
      text: item.text,
      meaning: item.meaning,
      sceneName: item.sceneName,
      contentSnapshot: item,
      sourceType: 'chunk',
      sourceId: item.id,
      notebookIds,
    })
    setSaved(true)
    toast.success(t('insight.savedToLibrary'))
    setSaving(false)
  }

  const { containerRef: tabTapRef, onTouchStart: onTabTapStart, onTouchEnd: onTabDoubleTap } = useDoubleTapTabSwitch(
    SIMPLE_INSIGHT_TABS,
    activeTab,
    setActiveTab,
  )

  return (
    <Tabs value={activeTab} onValueChange={setActiveTab} className="flex h-full flex-col">
      <div className="flex shrink-0 items-center gap-2 px-5 pt-3 md:px-6">
        <div className="scrollbar-hide min-w-0 flex-1 overflow-x-auto">
        <TabsList>
          <TabsTrigger value="description">{t('insight.explanation')}</TabsTrigger>
          <TabsTrigger value="examples">{t('insight.examples')}</TabsTrigger>
        </TabsList>
        </div>
        {!hideSave && (
          <Button onClick={saveChunk} disabled={saving} variant={saved ? 'secondary' : 'default'} size="icon" className="size-8 shrink-0" aria-label={saved ? t('learning.alreadyAdded') : t('learning.addToLibrary')} title={saved ? t('learning.alreadyAdded') : t('learning.addToLibrary')}>
            {saving ? <Loader2 className="size-3.5 animate-spin" /> : <BookmarkPlus className="size-3.5" />}
          </Button>
        )}
        <InsightPracticeButton item={item} unitId={practiceUnitId} />
        <InsightRegenerateButton item={item} field={activeTab} onUpdated={serverPreview?.onUpdated ?? onUpdated} serverPreview={Boolean(serverPreview)} />
      </div>
      <div
        ref={tabTapRef}
        className="relative min-h-0 flex-1"
        onTouchStart={onTabTapStart}
        onTouchEnd={onTabDoubleTap}
      >
        <TabsContent value="description" className="absolute inset-0 mt-0 overflow-hidden px-5 md:px-6 data-[state=inactive]:hidden">
          <ScrollArea className="h-full">
            <div className="py-4 pr-3">
              {item.description ? <RichText text={item.description} /> : <p className="text-sm text-muted-foreground">{t('insight.noExplanationShort')}</p>}
            </div>
          </ScrollArea>
        </TabsContent>
        <TabsContent value="examples" className="absolute inset-0 mt-0 overflow-hidden px-5 md:px-6 data-[state=inactive]:hidden">
          <ScrollArea className="h-full">
            <div className="space-y-3 py-4 pr-3">
              {item.examples?.length ? (
                item.examples.map((ex, i) => {
                  const exampleKey = (ex.en ?? '').trim().toLowerCase()
                  const audioUrl = ((ex as { audioUrl?: string | null }).audioUrl)?.trim()
                    || exampleAudioMap[exampleKey]
                    || null
                  return (
                    <ExampleBlock
                      key={i}
                      en={ex.en}
                      zh={ex.zh}
                      note={ex.note ?? undefined}
                      level={ex.level}
                      audioUrl={audioUrl}
                      canPlay={Boolean(audioUrl) || isOnline}
                      loading={exampleLoadingKey === exampleKey}
                      playing={playingExampleKey === exampleKey}
                      onPlayExample={playExample}
                    />
                  )
                })
              ) : (
                <p className="text-sm text-muted-foreground">{t('insight.noExamplesConfig')}</p>
              )}
            </div>
          </ScrollArea>
        </TabsContent>
      </div>
      <SaveToNotebookDrawer
        entry={{ kind: 'chunk', text: item.text }}
        onRemoved={() => { void learningContentRepository.isExpressionSaved('chunk', item.text).then(setSaved) }}
        open={saveDrawerOpen}
        onOpenChange={setSaveDrawerOpen}
        onSave={saveChunkToNotebooks}
      />
    </Tabs>
  )
}

function PatternInsightView({ item: original, hideSave = false, practiceUnitId, serverPreview }: InsightViewOptions & { item: PatternInsight }) {
  const { item, onUpdated } = useInsightRegeneration(original, Boolean(serverPreview))
  const { t } = useTranslation()
  const isOnline = useOnlineStatus()
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(item.saved ?? false)
  const [saveDrawerOpen, setSaveDrawerOpen] = useState(false)
  const slotText = useMemo(() => item.slots?.map(patternSlotLabel).filter(Boolean).join(' / '), [item.slots])
  const examples = useMemo(() => normalizeVocabExamples(item.examples), [item.examples])
  // 新版 SentencePattern 用 examples 保存例句；example 仅兼容旧数据。
  const primaryExample = item.example || examples[0]?.en
  const primaryExampleZh = examples[0]?.zh ?? item.meaning ?? ''
  const [activeTab, setActiveTab] = useState('description')
  const [exampleAudioMap, setExampleAudioMap] = useState<Record<string, string>>({})
  const [exampleLoadingKey, setExampleLoadingKey] = useState<string | null>(null)
  const [playingExampleKey, setPlayingExampleKey] = useState<string | null>(null)
  const { play: playCachedAudio, activeUrl: playingExampleUrl, stop: stopExampleAudio } = useCachedAudio()
  const surface = hideSave ? 'library' : 'pack'
  const playExample = useCallback(async (exampleText: string, localAudioUrl?: string | null) => {
    const key = exampleText.trim().toLowerCase()
    if (!key || exampleLoadingKey) return
    const cachedUrl = localAudioUrl?.trim() || exampleAudioMap[key] || null
    setExampleLoadingKey(key)
    try {
      audioDiag('insight.play_example', {
        surface,
        kind: 'pattern',
        pattern: item.pattern,
        url: cachedUrl,
        ensure: !cachedUrl,
      })
      if (cachedUrl) {
        setPlayingExampleKey(key)
        await playCachedAudio(cachedUrl, null, 'dictionary_example')
        return
      }
      const audioUrl = await ensurePhraseAudio(exampleText, 'us')
      setExampleAudioMap((prev) => ({ ...prev, [key]: audioUrl }))
      setPlayingExampleKey(key)
      await playCachedAudio(audioUrl, null, 'dictionary_example')
    } catch (error) {
      setPlayingExampleKey(null)
      showRequestError(error, t('learning.audioUnavailable'))
    } finally {
      setExampleLoadingKey(null)
    }
  }, [exampleAudioMap, exampleLoadingKey, item.pattern, playCachedAudio, surface, t])

  useEffect(() => {
    setExampleAudioMap({})
    setExampleLoadingKey(null)
    setPlayingExampleKey(null)
    stopExampleAudio()
  }, [item.pattern, stopExampleAudio])

  useEffect(() => {
    if (!playingExampleUrl) setPlayingExampleKey(null)
  }, [playingExampleUrl])

  useEffect(() => {
    if (hideSave) return
    learningContentRepository.isExpressionSaved('pattern', item.pattern).then(setSaved)
  }, [hideSave, item.pattern])

  const savePattern = async () => {
    if (saved) return
    setSaveDrawerOpen(true)
  }

  const savePatternToNotebooks = async (notebookIds: string[]) => {
    setSaving(true)
    await learningContentRepository.saveExpressionEntryAndSync({
      kind: 'pattern', text: item.pattern, meaning: item.meaning,
      sceneName: item.sceneName, corrected: item.example,
      contentSnapshot: item, sourceType: 'sentence_pattern', sourceId: item.id, notebookIds,
    })
    setSaved(true)
    toast.success(t('insight.savedToLibrary'))
    setSaving(false)
  }

  const { containerRef: tabTapRef, onTouchStart: onTabTapStart, onTouchEnd: onTabDoubleTap } = useDoubleTapTabSwitch(
    SIMPLE_INSIGHT_TABS,
    activeTab,
    setActiveTab,
  )

  return (
    <Tabs value={activeTab} onValueChange={setActiveTab} className="flex h-full flex-col">
      <div className="flex shrink-0 items-center gap-2 px-5 pt-3 md:px-6">
        <div className="scrollbar-hide min-w-0 flex-1 overflow-x-auto">
        <TabsList>
          {/* <TabsTrigger value="structure">结构</TabsTrigger> */}
          <TabsTrigger value="description">{t('insight.explanation')}</TabsTrigger>
          <TabsTrigger value="examples">{t('insight.examples')}</TabsTrigger>
        </TabsList>
        </div>
        {!hideSave && (
          <Button onClick={savePattern} disabled={saving} variant={saved ? 'secondary' : 'default'} size="icon" className="size-8 shrink-0" aria-label={saved ? t('learning.alreadyAdded') : t('learning.addToLibrary')} title={saved ? t('learning.alreadyAdded') : t('learning.addToLibrary')}>
            {saving ? <Loader2 className="size-3.5 animate-spin" /> : <BookmarkPlus className="size-3.5" />}
          </Button>
        )}
        <InsightPracticeButton item={item} unitId={practiceUnitId} />
        <InsightRegenerateButton item={item} field={activeTab} onUpdated={serverPreview?.onUpdated ?? onUpdated} serverPreview={Boolean(serverPreview)} />
      </div>
      <div
        ref={tabTapRef}
        className="relative min-h-0 flex-1"
        onTouchStart={onTabTapStart}
        onTouchEnd={onTabDoubleTap}
      >
        <TabsContent value="structure" className="absolute inset-0 mt-0 overflow-hidden px-5 md:px-6 data-[state=inactive]:hidden">
          <ScrollArea className="h-full">
            <div className="space-y-4 py-4 pr-3">
              {/* <section className="rounded-xl border border-border p-4">
                <p className="font-mono text-sm leading-relaxed text-foreground">{item.pattern}</p>
                {slotText && <p className="mt-2 text-xs text-muted-foreground">可替换部分：{slotText}</p>}
                {item.meaning && <p className="mt-1.5 text-sm text-muted-foreground">{item.meaning}</p>}
              </section> */}
              {primaryExample && (() => {
                const exampleKey = primaryExample.trim().toLowerCase()
                const audioUrl = examples[0]?.audioUrl?.trim() || exampleAudioMap[exampleKey] || null
                return (
                  <section className="space-y-3">
                    <h3 className="text-sm font-semibold text-foreground">{t('insight.exampleSentence')}</h3>
                    <ExampleBlock
                      en={primaryExample}
                      zh={primaryExampleZh}
                      level={item.difficulty}
                      audioUrl={audioUrl}
                      canPlay={Boolean(audioUrl) || isOnline}
                      loading={exampleLoadingKey === exampleKey}
                      playing={playingExampleKey === exampleKey}
                      onPlayExample={playExample}
                    />
                  </section>
                )
              })()}
            </div>
          </ScrollArea>
        </TabsContent>
        <TabsContent value="description" className="absolute inset-0 mt-0 overflow-hidden px-5 md:px-6 data-[state=inactive]:hidden">
          <ScrollArea className="h-full">
            <div className="py-4 pr-3">
              {item.description ? <RichText text={item.description} /> : <p className="text-sm text-muted-foreground">{t('insight.noExplanationShort')}</p>}
            </div>
          </ScrollArea>
        </TabsContent>
        <TabsContent value="examples" className="absolute inset-0 mt-0 overflow-hidden px-5 md:px-6 data-[state=inactive]:hidden">
          <ScrollArea className="h-full">
            <div className="space-y-3 py-4 pr-3">
              {examples.length > 0 ? (
                examples.map((ex, i) => {
                  const exampleKey = (ex.en ?? '').trim().toLowerCase()
                  const audioUrl = ex.audioUrl?.trim() || exampleAudioMap[exampleKey] || null
                  return (
                    <ExampleBlock
                      key={i}
                      en={ex.en}
                      zh={ex.zh}
                      note={ex.note ?? undefined}
                      level={ex.level}
                      audioUrl={audioUrl}
                      canPlay={Boolean(audioUrl) || isOnline}
                      loading={exampleLoadingKey === exampleKey}
                      playing={playingExampleKey === exampleKey}
                      onPlayExample={playExample}
                    />
                  )
                })
              ) : (
                <p className="text-sm text-muted-foreground">{t('insight.noExamplesConfig')}</p>
              )}
            </div>
          </ScrollArea>
        </TabsContent>
      </div>
      <SaveToNotebookDrawer
        entry={{ kind: 'pattern', text: item.pattern }}
        onRemoved={() => { void learningContentRepository.isExpressionSaved('pattern', item.pattern).then(setSaved) }}
        open={saveDrawerOpen}
        onOpenChange={setSaveDrawerOpen}
        onSave={savePatternToNotebooks}
      />
    </Tabs>
  )
}

function ExampleBlock({
  en,
  zh,
  note,
  level,
  audioUrl,
  onPlayAudio,
  onPlayExample,
  canPlay: canPlayProp,
  loading = false,
  playing = false,
}: {
  en: string
  zh?: string
  note?: string
  level?: string
  audioUrl?: string | null
  /** Legacy: play only when audioUrl already exists. */
  onPlayAudio?: (url: string) => void
  /** Ensure ENTTS when audioUrl is missing (word / chunk / pattern). */
  onPlayExample?: (exampleText: string, localAudioUrl?: string | null) => void
  canPlay?: boolean
  loading?: boolean
  playing?: boolean
}) {
  const { t } = useTranslation()
  const canPlay = canPlayProp ?? Boolean(audioUrl && (onPlayAudio || onPlayExample))
  return (
    <div className={cn('rounded-md p-3', playing ? 'bg-primary/10' : 'bg-muted/60')}>
      <div className="flex items-start gap-2">
        <p className="min-w-0 flex-1 font-english text-sm font-medium leading-relaxed text-foreground">{en}</p>
        {canPlay ? (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation()
              if (onPlayExample) {
                void onPlayExample(en, audioUrl)
                return
              }
              if (audioUrl && onPlayAudio) onPlayAudio(audioUrl)
            }}
            disabled={loading || !en.trim()}
            className={cn(
              'mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full transition-colors hover:bg-background hover:text-foreground',
              playing ? 'bg-primary/15 text-primary' : 'text-muted-foreground',
            )}
            aria-label={t('insight.playExample')}
            aria-pressed={playing}
          >
            {loading ? <Loader2 className="size-3.5 animate-spin" /> : <Volume2 className="size-3.5" />}
          </button>
        ) : null}
      </div>
      {zh && <p className="mt-1 text-xs text-muted-foreground">{zh}</p>}
      {note && <p className="mt-1 text-xs text-muted-foreground">{note}</p>}
    </div>
  )
}
