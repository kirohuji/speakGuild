import { useEffect, useMemo, useState, type ReactNode } from 'react'
import {
  ArrowLeft,
  BookOpen,
  BookText,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Eye,
  FilePenLine,
  Info,
  Languages,
  Lightbulb,
  ListMusic,
  MessageCircle,
  MessageSquareText,
  Save,
  Sparkles,
  TextQuote,
  X,
} from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { MarkdownRenderer } from '@/components/common/markdown-renderer'
import { withoutWritingRequirements, WritingTaskCard } from '@/features/learning/components/writing-task-card'
import { WordMeaningInline } from '@/features/learning/components/word-meaning-lines'
import { cn } from '@/lib/cn'

type WritingConfig = Record<string, any>
type DialogueTurn = { aText: string; hint: string }
type TranslationSegment = { id: string; source: string; hint?: string; reference?: string; referenceExplanation?: string }
type KnowledgeItem = { title: string; meaning?: string | null; description?: string | null }
type PreviewContext = {
  title?: string
  description?: string
  promptEn?: string
  promptZh?: string
  difficulty?: string
  suggestedDurationSec?: number
  unitTitle?: string
  teachingMarkdown?: string
  vocabulary?: string[]
  chunks?: string[]
  sentencePatterns?: string[]
  vocabularyItems?: KnowledgeItem[]
  chunkItems?: KnowledgeItem[]
  patternItems?: KnowledgeItem[]
}

type Props = {
  value: WritingConfig
  context?: PreviewContext
  isDialogue: boolean
  isTranslation: boolean
  turns: DialogueTurn[]
  onClose?: () => void
}

const GENRE_LABELS: Record<string, string> = {
  message: '消息',
  journal: '日记',
  email: '邮件',
  paragraph: '短段落',
  essay: '议论文',
  dialogue: '对话',
  translation: '中英互译',
}

export function WritingLearnerPhonePreview({ value, context, isDialogue, isTranslation, turns, onClose }: Props) {
  const [normalPhase, setNormalPhase] = useState<'task' | 'write'>('task')
  const [draftText, setDraftText] = useState('')
  const [guideOpen, setGuideOpen] = useState(false)
  const hasDraft = Boolean(draftText.trim())
  const teachingContent = context?.teachingMarkdown?.trim() || context?.description?.trim() || ''

  return (
    <aside className="flex h-full min-h-0 min-w-0 flex-col">
      <div className="mb-1.5 flex shrink-0 items-center justify-between px-0.5">
        <div className="flex items-center gap-1.5"><Eye className="size-3.5 text-primary" /><p className="text-xs font-semibold">考生视图</p></div>
        <div className="flex items-center gap-1">
          <Badge variant="secondary" className="h-5 px-1.5 text-[10px]">本地交互预览</Badge>
          {onClose && (
            <button type="button" onClick={onClose} className="flex size-6 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground" aria-label="收起考生视图">
              <X className="size-3.5" />
            </button>
          )}
        </div>
      </div>
      <div className="mx-auto flex min-h-0 w-full max-w-[360px] flex-1 flex-col rounded-[2.2rem] bg-zinc-950 p-1.5 shadow-[0_18px_45px_-20px_rgba(0,0,0,0.65)] ring-1 ring-black/20 dark:ring-white/15">
        <div className="relative min-h-0 flex-1 overflow-hidden rounded-[1.85rem] bg-[#fffefb] dark:bg-background">
          <div className="absolute left-1/2 top-2 z-10 h-6 w-24 -translate-x-1/2 rounded-full bg-zinc-950" aria-hidden="true" />
          {isTranslation ? (
            <TranslationMobilePreview value={value} context={context} />
          ) : isDialogue ? (
            <DialogueMobilePreview value={value} context={context} turns={turns} />
          ) : (
            <>
              {normalPhase === 'write' ? (
                <WritingMobilePreview
                  value={value}
                  context={context}
                  text={draftText}
                  onTextChange={setDraftText}
                  onOpenGuide={() => setGuideOpen(true)}
                  onClose={() => setNormalPhase('task')}
                />
              ) : (
                <WritingPreparePreview
                  value={value}
                  context={context}
                  hasDraft={hasDraft}
                  onOpenGuide={() => setGuideOpen(true)}
                  onStart={() => setNormalPhase('write')}
                />
              )}
              {guideOpen && (
                <PreviewSheet title="教学文档" subtitle="查看这个话题的场景说明和表达策略。" onClose={() => setGuideOpen(false)}>
                  {teachingContent
                    ? <MarkdownRenderer variant="teaching" content={teachingContent} className="text-sm leading-6 prose-headings:mt-4 prose-headings:mb-2 prose-p:my-2 prose-ul:my-2 prose-li:my-1" />
                    : <p className="py-8 text-center text-sm text-muted-foreground">这个话题暂时还没有配置教学文档。</p>}
                </PreviewSheet>
              )}
            </>
          )}
        </div>
      </div>
      <p className="mt-1.5 shrink-0 text-center text-[10px] text-muted-foreground">iPhone 视口 · 输入仅在此预览中保留，不会保存或调用 AI</p>
    </aside>
  )
}

function PreviewSheet({
  title,
  subtitle,
  onClose,
  children,
}: {
  title: string
  subtitle?: string
  onClose: () => void
  children: ReactNode
}) {
  return (
    <div className="absolute inset-0 z-20">
      <button type="button" className="absolute inset-0 bg-black/40" aria-label={`关闭${title}`} onClick={onClose} />
      <div className="absolute inset-x-0 bottom-0 flex max-h-[82%] flex-col rounded-t-[28px] bg-background">
        <div className="mx-auto mt-2 h-1 w-10 rounded-full bg-muted-foreground/25" />
        <div className="flex items-start justify-between gap-3 px-5 pb-2 pt-3">
          <div className="min-w-0">
            <p className="text-base font-semibold">{title}</p>
            {subtitle && <p className="mt-1 text-xs text-muted-foreground">{subtitle}</p>}
          </div>
          <button type="button" onClick={onClose} className="flex size-8 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground" aria-label={`关闭${title}`}>
            <X className="size-4" />
          </button>
        </div>
        <div className="min-h-0 overflow-y-auto overscroll-contain px-5 pb-6">{children}</div>
      </div>
    </div>
  )
}

function knowledgeItems(items: KnowledgeItem[] | undefined, fallback: string[] | undefined): KnowledgeItem[] {
  if (items?.length) return items.filter((item) => item.title?.trim())
  return (fallback ?? []).filter(Boolean).map((title) => ({ title }))
}

function WritingPreparePreview({
  value,
  context,
  hasDraft,
  onOpenGuide,
  onStart,
}: Pick<Props, 'value' | 'context'> & { hasDraft: boolean; onOpenGuide: () => void; onStart: () => void }) {
  const vocabularies = knowledgeItems(context?.vocabularyItems, context?.vocabulary)
  const chunks = knowledgeItems(context?.chunkItems, context?.chunks)
  const patterns = knowledgeItems(context?.patternItems, context?.sentencePatterns)
  const supportCount = vocabularies.length + chunks.length + patterns.length
  const durationMinutes = Math.max(1, Math.round((context?.suggestedDurationSec ?? 900) / 60))
  const defaultTab = vocabularies.length > 0 ? 'vocab' : chunks.length > 0 ? 'chunk' : 'pattern'
  const description = context?.description?.trim()
  const hasTeaching = Boolean(context?.teachingMarkdown?.trim())
  const requirements: string[] = Array.isArray(value.requirements) ? value.requirements : []

  return (
    <div className="flex h-full flex-col pt-10">
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-6 pt-3">
        <header className="mb-4 flex min-h-10 items-center gap-3">
          <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-muted text-foreground" aria-hidden="true">
            <ArrowLeft className="size-4" />
          </span>
          <div className="flex min-h-10 min-w-0 flex-1 flex-col justify-center">
            <p className="truncate text-xs text-muted-foreground">{context?.unitTitle || '当前学习包'}</p>
            <h1 className="truncate text-lg font-semibold tracking-tight text-foreground">{context?.title || '未命名写作题'}</h1>
          </div>
          <Badge variant="secondary" className="shrink-0">{context?.difficulty ?? '—'}</Badge>
        </header>

        <div className="space-y-5">
          {(description || hasTeaching) && (
            <section className="rounded-lg bg-muted/30 p-4">
              <div className="mb-3 flex items-center gap-2">
                <Info className="size-4 text-primary" />
                <p className="text-sm font-semibold text-foreground">话题说明</p>
              </div>
              {description ? (
                <MarkdownRenderer
                  content={description}
                  className="text-muted-foreground prose-p:my-0 prose-ul:my-1 prose-ol:my-1"
                />
              ) : (
                <p className="text-sm leading-6 text-muted-foreground">先阅读教学文档，再进入写作任务。</p>
              )}
              <Button variant="outline-primary" className="mt-4 min-h-11 w-full shadow-none" size="default" onClick={onOpenGuide}>
                <BookOpen className="size-4" />教学文档
              </Button>
            </section>
          )}

          <section>
            <div className="mb-3 flex items-end justify-between gap-3 px-1">
              <div>
                <h2 className="text-base font-semibold text-foreground">本体准备</h2>
                <p className="mt-0.5 text-xs text-muted-foreground">写作时可以使用的词汇、句块与句型</p>
              </div>
              <Badge variant="secondary" className="rounded-full border-0 text-[11px] shadow-none">{supportCount} 项</Badge>
            </div>
            <Tabs defaultValue={defaultTab} className="w-full">
              <TabsList className="grid h-10 w-full grid-cols-3 rounded-lg bg-muted/70 p-1">
                <TabsTrigger value="vocab" className="rounded-md text-xs">词汇 {vocabularies.length}</TabsTrigger>
                <TabsTrigger value="chunk" className="rounded-md text-xs">核心句块 {chunks.length}</TabsTrigger>
                <TabsTrigger value="pattern" className="rounded-md text-xs">句型 {patterns.length}</TabsTrigger>
              </TabsList>
              <TabsContent value="vocab" className="mt-3">
                <PreviewKnowledgeList items={vocabularies} kind="vocab" emptyText="这个话题暂未配置词汇" />
              </TabsContent>
              <TabsContent value="chunk" className="mt-3">
                <PreviewKnowledgeList items={chunks} kind="chunk" emptyText="这个话题暂未配置核心句块" />
              </TabsContent>
              <TabsContent value="pattern" className="mt-3">
                <PreviewKnowledgeList items={patterns} kind="pattern" emptyText="这个话题暂未配置句型" />
              </TabsContent>
            </Tabs>
          </section>

          <WritingTaskCard
            questionMarkdown={value.questionMarkdown}
            promptEn={context?.promptEn}
            promptZh={context?.promptZh}
            requirements={requirements}
            genre={value.genre}
            minWords={value.minWords}
            maxWords={value.maxWords}
            durationMinutes={durationMinutes}
            hasDraft={hasDraft}
            onStart={onStart}
          />
        </div>
      </div>
    </div>
  )
}

function PreviewKnowledgeList({
  items,
  kind,
  emptyText,
}: {
  items: KnowledgeItem[]
  kind: 'vocab' | 'chunk' | 'pattern'
  emptyText: string
}) {
  const [expandedId, setExpandedId] = useState<string | null>(null)
  const iconStyles = {
    vocab: 'bg-sky-500/10 text-sky-600 dark:text-sky-400',
    chunk: 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400',
    pattern: 'bg-violet-500/10 text-violet-600 dark:text-violet-400',
  }[kind]
  const Icon = kind === 'vocab' ? BookText : kind === 'chunk' ? MessageSquareText : TextQuote

  if (items.length === 0) {
    return <p className="rounded-lg bg-muted/25 py-8 text-center text-sm text-muted-foreground">{emptyText}</p>
  }

  return (
    <div className="space-y-2">
      {items.map((item) => {
        const id = `${kind}-${item.title}`
        const expanded = expandedId === id
        return (
          <Card key={id} className={cn('border-0 bg-muted/30 shadow-none ring-0 transition-colors dark:ring-0', expanded && 'bg-primary/[0.06]')}>
            <CardContent className="p-0">
              <button
                type="button"
                className="flex w-full items-center gap-3 p-3 text-left"
                onClick={() => setExpandedId((current) => current === id ? null : id)}
                aria-expanded={expanded}
              >
                <span className={cn('flex size-9 shrink-0 items-center justify-center rounded-md', iconStyles)}><Icon className="size-4" /></span>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-semibold text-foreground">{item.title}</p>
                  <WordMeaningInline meaning={item.meaning} />
                </div>
                <ChevronRight className={cn('size-4 shrink-0 text-muted-foreground transition-transform', expanded && 'rotate-90')} />
              </button>
              {expanded && (
                <div className="px-3 pb-3 pt-2">
                  {item.description?.trim() ? (
                    <p className="line-clamp-3 text-xs leading-5 text-muted-foreground">{item.description.trim()}</p>
                  ) : item.meaning?.trim() ? (
                    <p className="text-xs leading-5 text-muted-foreground">{item.meaning.trim()}</p>
                  ) : (
                    <p className="text-xs leading-5 text-muted-foreground">预览中展示已绑定条目，学习端还可查看详情并加入学习库。</p>
                  )}
                </div>
              )}
            </CardContent>
          </Card>
        )
      })}
    </div>
  )
}

function WritingMobilePreview({
  value,
  context,
  text,
  onTextChange,
  onOpenGuide,
  onClose,
}: Pick<Props, 'value' | 'context'> & {
  text: string
  onTextChange: (text: string) => void
  onOpenGuide: () => void
  onClose: () => void
}) {
  const [saved, setSaved] = useState(false)
  const [submitted, setSubmitted] = useState(false)
  const [taskOpen, setTaskOpen] = useState(false)
  const [supportOpen, setSupportOpen] = useState(false)
  const [showAnswer, setShowAnswer] = useState(false)
  const wordCount = text.trim() ? text.trim().split(/\s+/).length : 0
  const requirements: string[] = Array.isArray(value.requirements) ? value.requirements : []
  const explanation = String(value.referenceExplanation ?? '').trim()
  const referenceAnswer = String(value.referenceAnswer ?? '').trim()
  const unitTitle = context?.unitTitle || '写作练习'
  const genreLabel = GENRE_LABELS[value.genre ?? ''] || value.genre || '自由写作'

  useEffect(() => { if (!supportOpen) setShowAnswer(false) }, [supportOpen])

  return (
    <div className="relative flex h-full flex-col pt-10">
      <header className="shrink-0 px-4 pb-2.5 pt-3">
        <div className="flex items-center gap-3">
          <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary"><FilePenLine className="size-4" /></span>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <Badge variant="secondary" className="h-5 px-1.5 text-[10px]">写作练习</Badge>
              <span className="truncate text-[11px] text-muted-foreground">{context?.difficulty ?? '—'}</span>
            </div>
            <h1 className="truncate text-base font-bold leading-snug text-foreground">{context?.title || '未命名写作题'}</h1>
            <p className="truncate text-[11px] text-muted-foreground">{unitTitle}</p>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <Button type="button" variant="ghost" size="icon-sm" onClick={() => setTaskOpen(true)} aria-label="练习题目" title="练习题目">
              <FilePenLine className="size-4" />
            </Button>
            <Button type="button" variant="ghost" size="icon-sm" onClick={onOpenGuide} aria-label="指南" title="指南">
              <BookOpen className="size-4" />
            </Button>
            <button type="button" onClick={onClose} className="flex size-8 shrink-0 items-center justify-center rounded-full bg-background/60 text-muted-foreground transition-colors hover:bg-background hover:text-foreground" aria-label="退出编辑">
              <X className="size-4" />
            </button>
          </div>
        </div>
      </header>

      {submitted ? (
        <main className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
          <div className="mx-auto w-full px-4 py-5">
            <p className="rounded-lg bg-emerald-500/10 px-3 py-2 text-center text-xs text-emerald-700 dark:text-emerald-400">预览已提交；真实学习端将在这里显示 AI 反馈。</p>
            <p className="mt-4 whitespace-pre-wrap text-[15px] leading-7 text-foreground">{text}</p>
          </div>
        </main>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          <div className="mx-auto flex min-h-0 w-full max-w-3xl flex-1 flex-col px-5 pb-4 pt-5">
            {(explanation || referenceAnswer) && (
              <button type="button" onClick={() => setSupportOpen(true)} className="mt-3 w-fit shrink-0 text-xs font-medium text-primary transition-opacity hover:opacity-70">
                没有思路？先看写作思路
              </button>
            )}
            <div className="flex min-h-0 flex-1 flex-col pt-3">
              <textarea
                value={text}
                onChange={(event) => { onTextChange(event.target.value); setSaved(false) }}
                className="m-0 min-h-0 w-full flex-1 resize-none overflow-y-auto overscroll-contain appearance-none rounded-none border-0 bg-transparent p-0 text-[17px] leading-8 text-foreground shadow-none outline-none ring-0 placeholder:text-muted-foreground/45 focus:border-0 focus:outline-none focus:ring-0"
                placeholder="开始写作…"
                autoCapitalize="sentences"
                autoCorrect="on"
                spellCheck
              />
              {saved && <p className="mt-3 text-xs text-emerald-600 dark:text-emerald-400">草稿已在本地预览中保存</p>}
            </div>
          </div>
        </div>
      )}

      <footer className="shrink-0 bg-muted/10 px-4 py-3 backdrop-blur-xl">
        <div className="mx-auto flex max-w-3xl items-center gap-3">
          <div className="min-w-0 flex-1">
            <p className="truncate text-xs text-muted-foreground">{genreLabel}</p>
            <p className={cn('mt-0.5 text-xs tabular-nums text-muted-foreground', value.minWords && wordCount < value.minWords && 'text-amber-600')}>
              {value.minWords ? `${wordCount} 词 · 目标 ${value.minWords}–${value.maxWords ?? '∞'}` : `${wordCount} 词`}
            </p>
          </div>
          <Button variant="ghost" size="sm" onClick={() => setSaved(true)} disabled={!text.trim() || submitted} className="shrink-0 gap-1.5"><Save className="size-4" />保存</Button>
          <Button size="sm" disabled={!text.trim() || submitted} onClick={() => setSubmitted(true)} className="shrink-0 gap-1.5 rounded-full px-4"><Sparkles className="size-4" />提交反馈</Button>
        </div>
      </footer>

      {supportOpen && (
        <PreviewSheet title={showAnswer ? '参考表达' : '写作思路'} onClose={() => setSupportOpen(false)}>
          {!showAnswer ? (
            <>
              {explanation
                ? <MarkdownRenderer content={explanation} className="text-sm leading-6 prose-headings:mt-4 prose-headings:mb-2 prose-p:my-2 prose-ul:my-2 prose-li:my-1" />
                : <p className="py-5 text-sm text-muted-foreground">这道题暂时没有补充思路。</p>}
              {referenceAnswer && (
                <div className="mt-5">
                  <Button variant="secondary" className="w-full border-0 shadow-none" onClick={() => setShowAnswer(true)}>
                    {wordCount >= 3 ? '我已尝试，查看参考表达' : '仍然没有思路，查看参考表达'}
                  </Button>
                  <p className="mt-2 text-center text-[11px] leading-5 text-muted-foreground">建议先写一个起步句；查看后请用自己的内容重写。</p>
                </div>
              )}
            </>
          ) : (
            <>
              <button type="button" onClick={() => setShowAnswer(false)} className="mb-3 text-xs font-medium text-primary">← 返回写作思路</button>
              <MarkdownRenderer content={referenceAnswer} className="text-[15px] leading-7 prose-p:my-3 prose-headings:my-3" />
            </>
          )}
        </PreviewSheet>
      )}

      {taskOpen && (
        <PreviewSheet title="练习题目" onClose={() => setTaskOpen(false)}>
          <MarkdownRenderer content={withoutWritingRequirements(value.questionMarkdown)} className="text-[15px] leading-7 prose-headings:mb-3 prose-headings:mt-5 prose-headings:text-foreground prose-p:my-3 prose-p:leading-7 prose-li:my-1 prose-img:my-4 prose-img:w-full prose-img:object-contain" />
          {requirements.length > 0 && (
            <section className="mt-6 border-t border-border/60 pt-5">
              <h2 className="text-base font-semibold text-foreground">写作要求</h2>
              <div className="mt-3 space-y-2">
                {requirements.map((item, index) => (
                  <div key={`${item}-${index}`} className="flex items-center gap-3 rounded-lg bg-muted/30 p-3">
                    <span className="flex size-9 shrink-0 items-center justify-center rounded-md bg-emerald-500/10 text-emerald-600 dark:text-emerald-400"><CheckCircle2 className="size-4" /></span>
                    <div className="min-w-0 flex-1">
                      <p className="text-[11px] text-muted-foreground">要求 {index + 1}</p>
                      <p className="mt-0.5 text-sm font-medium leading-5 text-foreground">{item}</p>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}
        </PreviewSheet>
      )}
    </div>
  )
}

function TranslationMobilePreview({ value, context }: Pick<Props, 'value' | 'context'>) {
  const direction = value.direction === 'en_to_zh' ? 'en_to_zh' : 'zh_to_en'
  const scope = value.scope === 'article' ? 'article' : 'sentence'
  const segments: TranslationSegment[] = useMemo(() => {
    const configured = Array.isArray(value.segments) ? value.segments : []
    if (configured.length) {
      return configured.map((segment: any, index: number) => ({
        id: String(segment.id || `s${index + 1}`),
        source: String(segment.source ?? ''),
        hint: String(segment.hint ?? ''),
        reference: String(segment.reference ?? ''),
        referenceExplanation: String(segment.referenceExplanation ?? ''),
      }))
    }
    const source = String(value.sourceText ?? '').trim()
    return source ? [{ id: 's1', source, hint: '', reference: '', referenceExplanation: '' }] : []
  }, [value.segments, value.sourceText])

  const [answers, setAnswers] = useState<Record<string, string>>({})
  const [activeIndex, setActiveIndex] = useState(0)
  const [hintOpen, setHintOpen] = useState(false)
  const [supportOpen, setSupportOpen] = useState(false)
  const [showReference, setShowReference] = useState(false)
  const [listOpen, setListOpen] = useState(false)
  const [submitted, setSubmitted] = useState(false)

  useEffect(() => {
    setActiveIndex((current) => (segments.length === 0 ? 0 : Math.min(current, segments.length - 1)))
  }, [segments.length])

  const answeredCount = segments.filter((segment) => (answers[segment.id] ?? '').trim()).length
  const active = segments[activeIndex]
  const sourceLanguage = direction === 'zh_to_en' ? '中文原文' : 'English source'
  const answerLanguage = direction === 'zh_to_en' ? 'Write in English' : '用中文翻译'
  const unitLabel = scope === 'article' ? '段' : '句'

  const selectSegment = (index: number) => {
    setActiveIndex(index)
    setHintOpen(false)
    setSupportOpen(false)
    setShowReference(false)
    setListOpen(false)
  }

  const resetPreview = () => {
    setAnswers({})
    setActiveIndex(0)
    setHintOpen(false)
    setSupportOpen(false)
    setShowReference(false)
    setListOpen(false)
    setSubmitted(false)
  }

  return (
    <div className="relative flex h-full flex-col pt-10">
      <header className="shrink-0 px-4 pb-2.5 pt-3">
        <div className="flex items-center gap-3">
          <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary"><Languages className="size-4" /></span>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <Badge variant="secondary" className="h-5 px-1.5 text-[10px]">{direction === 'zh_to_en' ? '中译英' : '英译中'}</Badge>
              <span className="truncate text-[11px] text-muted-foreground">{context?.difficulty ?? '—'}</span>
            </div>
            <h1 className="truncate text-base font-bold leading-snug text-foreground">{value.sourceTitle || context?.title || '未命名翻译题'}</h1>
            <p className="truncate text-[11px] text-muted-foreground">写作练习</p>
          </div>
          <div className="flex items-center gap-1">
            <Button type="button" variant="ghost" size="icon" className="size-7" title="教学指引" aria-label="教学指引"><BookOpen className="size-4" /></Button>
            <button type="button" onClick={resetPreview} className="flex size-7 shrink-0 items-center justify-center rounded-full bg-background/60 text-muted-foreground" aria-label="重置预览"><X className="size-3.5" /></button>
          </div>
        </div>
      </header>

      <main className="grid min-h-0 flex-1 grid-rows-[minmax(0,1fr)_minmax(16rem,55%)]">
        <section className="min-h-0 overflow-y-auto overscroll-contain" aria-label={sourceLanguage}>
          <article className="mx-auto flex min-h-full w-full flex-col justify-center px-5 py-6">
            <p className="mb-3 text-[11px] font-semibold uppercase tracking-[0.16em] text-primary">{sourceLanguage}</p>
            <p className="text-[16px] leading-8 text-foreground">{active?.source || '暂无原文内容'}</p>
          </article>
        </section>

        <section className="flex min-h-0 flex-col bg-muted/10" aria-label={answerLanguage}>
          <div className="flex shrink-0 items-center gap-2 px-3 py-2">
            <Button variant="ghost" size="sm" className="h-8 border-0 bg-primary/10 px-2.5 text-primary shadow-none hover:bg-primary/16 hover:text-primary" disabled={activeIndex === 0 || segments.length === 0} onClick={() => selectSegment(activeIndex - 1)}>
              <ChevronLeft className="size-4" />上一{unitLabel}
            </Button>
            <span className="min-w-0 flex-1 truncate text-center text-xs tabular-nums text-muted-foreground">{answeredCount}/{segments.length} 已完成</span>
            <div className="flex shrink-0 items-center gap-1.5">
              {activeIndex < segments.length - 1 ? (
                <Button variant="ghost" size="sm" className="h-8 border-0 bg-primary/10 px-2.5 text-primary shadow-none hover:bg-primary/16 hover:text-primary" onClick={() => selectSegment(activeIndex + 1)}>
                  下一{unitLabel}<ChevronRight className="size-4" />
                </Button>
              ) : (
                <Button
                  size="sm"
                  className="h-8 px-3"
                  disabled={answeredCount !== segments.length || !segments.length}
                  onClick={() => setSubmitted(true)}
                >
                  <Sparkles className="size-4" />提交
                </Button>
              )}
              {segments.length > 1 && (
                <Button variant="ghost" size="icon" className="size-8" onClick={() => setListOpen(true)} title={scope === 'article' ? '段落列表' : '句子列表'}>
                  <ListMusic className="size-4" />
                </Button>
              )}
            </div>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
            <div className="px-5 py-4">
              <div className="mb-3 flex items-center justify-between gap-3">
                <p className="text-[11px] font-semibold uppercase tracking-[0.16em] text-primary">{answerLanguage}</p>
                <Button type="button" size="sm" variant="ghost" className="h-7 shrink-0 gap-1 px-2 text-primary" disabled={!active?.hint} onClick={() => setHintOpen(true)}><Lightbulb className="size-3.5" />提示</Button>
              </div>
              <textarea
                value={active ? answers[active.id] ?? '' : ''}
                onChange={(event) => {
                  if (!active) return
                  setAnswers((current) => ({ ...current, [active.id]: event.target.value }))
                  setSubmitted(false)
                }}
                className="min-h-[132px] w-full resize-y bg-transparent p-0 text-[16px] leading-8 text-foreground outline-none placeholder:text-muted-foreground/45 focus:ring-0"
                placeholder={direction === 'zh_to_en' ? 'Write your English translation here…' : '在这里写下中文译文…'}
                autoCapitalize="sentences"
                autoCorrect="on"
                spellCheck={direction === 'zh_to_en'}
              />
              {submitted && (
                <p className="mt-3 rounded-lg bg-emerald-500/10 px-3 py-2 text-center text-xs text-emerald-700 dark:text-emerald-400">
                  预览已提交；真实学习端将在这里显示 AI 反馈。
                </p>
              )}
            </div>
          </div>
        </section>
      </main>

      {hintOpen && active?.hint && (
        <div className="absolute inset-0 z-20">
          <button type="button" className="absolute inset-0 bg-black/40" aria-label="关闭提示" onClick={() => setHintOpen(false)} />
          <div className="absolute inset-x-0 bottom-0 flex max-h-[82%] flex-col rounded-t-[28px] bg-background">
            <div className="mx-auto mt-2 h-1 w-10 rounded-full bg-muted-foreground/25" />
            <div className="px-5 pb-2 pt-4">
              <p className="text-lg font-semibold">提示</p>
            </div>
            <div className="min-h-0 overflow-y-auto px-5 pb-6">
              <MarkdownRenderer content={active.hint} className="text-sm leading-7 text-muted-foreground prose-headings:mt-4 prose-headings:mb-2 prose-p:my-2 prose-ul:my-2 prose-li:my-1" />
              {(active.referenceExplanation || active.reference) && (
                <button
                  type="button"
                  className="mt-3 text-sm font-medium text-primary"
                  onClick={() => { setHintOpen(false); setSupportOpen(true); setShowReference(false) }}
                >
                  还是卡住了？看范文
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {supportOpen && active && (
        <div className="absolute inset-0 z-20">
          <button type="button" className="absolute inset-0 bg-black/40" aria-label="关闭范文" onClick={() => { setSupportOpen(false); setShowReference(false) }} />
          <div className="absolute inset-x-0 bottom-0 flex max-h-[82%] flex-col rounded-t-[28px] bg-background">
            <div className="mx-auto mt-2 h-1 w-10 rounded-full bg-muted-foreground/25" />
            <div className="px-5 pb-2 pt-3">
              <p className="text-base font-semibold">{showReference ? '参考译文' : '写法与范文'}</p>
            </div>
            <div className="min-h-0 overflow-y-auto px-5 pb-6">
              {!showReference ? (
                <>
                  {active.referenceExplanation
                    ? <MarkdownRenderer content={active.referenceExplanation} className="text-sm leading-6 prose-headings:mt-4 prose-headings:mb-2 prose-p:my-2 prose-ul:my-2 prose-li:my-1" />
                    : <p className="py-5 text-sm text-muted-foreground">暂无写法说明</p>}
                  {active.reference && (
                    <div className="mt-5">
                      <Button variant="secondary" className="w-full border-0 shadow-none" onClick={() => setShowReference(true)}>
                        {(answers[active.id] ?? '').trim() ? '试过之后再看参考译文' : '仍要查看参考译文'}
                      </Button>
                    </div>
                  )}
                </>
              ) : (
                <>
                  <button type="button" onClick={() => setShowReference(false)} className="mb-3 text-xs font-medium text-primary">返回写法说明</button>
                  <MarkdownRenderer content={active.reference} className="text-[15px] leading-7 prose-p:my-3 prose-headings:my-3" />
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {listOpen && (
        <div className="absolute inset-0 z-20 flex flex-col bg-background pt-10">
          <div className="flex items-center justify-between px-5 py-3">
            <p className="text-lg font-semibold">{scope === 'article' ? '段落列表' : '句子列表'}</p>
            <button type="button" onClick={() => setListOpen(false)} className="flex size-8 items-center justify-center rounded-full bg-muted text-muted-foreground">
              <ChevronDown className="size-5" />
            </button>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-8 pt-2">
            <div className="space-y-1">
              {segments.map((segment, index) => {
                const isCurrent = activeIndex === index
                const isDone = Boolean((answers[segment.id] ?? '').trim())
                const statusLabel = isCurrent ? '当前' : isDone ? '已完成' : '待完成'
                return (
                  <button
                    key={segment.id}
                    type="button"
                    onClick={() => selectSegment(index)}
                    className={cn(
                      'grid w-full min-w-0 grid-cols-[1.25rem_minmax(0,1fr)_auto] items-center gap-2.5 overflow-hidden rounded-lg px-2.5 py-2 text-left text-sm transition-colors',
                      isCurrent ? 'bg-primary/10 text-primary' : 'text-foreground hover:bg-muted',
                    )}
                  >
                    <span className={cn(
                      'flex size-5 shrink-0 items-center justify-center rounded-full text-[10px] font-medium',
                      isCurrent ? 'bg-primary/15 text-primary' : 'bg-muted text-muted-foreground',
                    )}>
                      {index + 1}
                    </span>
                    <span className="line-clamp-2 min-w-0 overflow-hidden break-all leading-5">{segment.source || '（原文）'}</span>
                    <span className={cn(
                      'max-w-[4.5rem] shrink-0 truncate rounded-full px-2 py-0.5 text-[10px] font-medium',
                      isCurrent
                        ? 'bg-primary/15 text-primary'
                        : isDone
                          ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                          : 'bg-muted text-muted-foreground',
                    )}>
                      {statusLabel}
                    </span>
                  </button>
                )
              })}
              {segments.length === 0 && <p className="px-3 py-8 text-center text-sm text-muted-foreground">还没有原文段落</p>}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

function DialogueMobilePreview({ value, context, turns }: Pick<Props, 'value' | 'context' | 'turns'>) {
  const [currentIndex, setCurrentIndex] = useState(0)
  const [responses, setResponses] = useState<Record<number, string>>({})
  const [showHint, setShowHint] = useState(true)
  const [submitted, setSubmitted] = useState(false)
  const currentTurn = turns[currentIndex]
  const answeredCount = turns.filter((_, index) => responses[index]?.trim()).length
  const allAnswered = turns.length > 0 && answeredCount === turns.length

  const selectTurn = (index: number) => { setCurrentIndex(index); setShowHint(true); setSubmitted(false) }
  const resetPreview = () => { setCurrentIndex(0); setResponses({}); setShowHint(true); setSubmitted(false) }

  return (
    <div className="flex h-full flex-col pt-10">
      <header className="shrink-0 px-4 pb-2.5 pt-3">
        <div className="flex items-center gap-3">
          <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary"><MessageCircle className="size-4" /></span>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2"><Badge variant="secondary" className="h-5 px-1.5 text-[10px]">对话写作</Badge><span className="truncate text-[11px] text-muted-foreground">{context?.difficulty ?? '—'}</span></div>
            <h1 className="truncate text-base font-bold leading-snug text-foreground">{context?.title || '未命名写作题'}</h1>
            <p className="truncate text-[11px] text-muted-foreground">写作练习</p>
          </div>
          <div className="flex items-center gap-1">
            <Button type="button" variant="ghost" size="icon" className="size-8" title="教学指引"><BookOpen className="size-4" /></Button>
            <button type="button" onClick={resetPreview} className="flex size-8 shrink-0 items-center justify-center rounded-full bg-background/60 text-muted-foreground transition-colors hover:bg-background hover:text-foreground" aria-label="重置预览"><X className="size-4" /></button>
          </div>
        </div>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        <div className="mx-auto flex min-h-full w-full max-w-2xl flex-col px-5 pb-8 pt-5">
          {value.situation && <div className="mb-5 rounded-lg bg-sky-50/60 px-3 py-2 text-sm leading-relaxed dark:bg-sky-950/20"><span className="font-medium text-sky-600 dark:text-sky-400">📍 </span>{value.situation}</div>}
          {currentTurn && (
            <div className="flex-1 py-5">
              <div className="flex items-start gap-2.5">
                <span className="mt-1 shrink-0 rounded-full bg-primary/10 px-2.5 py-0.5 text-xs font-semibold text-primary">A</span>
                <div className="max-w-[85%] rounded-2xl rounded-tl-md bg-muted/50 px-4 py-3 text-[15px] leading-relaxed">{currentTurn.aText || 'A 的台词会显示在这里'}</div>
              </div>
              <div className="ml-9 mt-2">
                {!showHint ? (
                  <button type="button" onClick={() => setShowHint(true)} className="rounded-full bg-muted px-3 py-1.5 text-xs text-muted-foreground transition-colors hover:bg-muted/70 hover:text-foreground">
                    查看提示
                  </button>
                ) : (
                  <div className="rounded-xl bg-muted/60 p-3">
                    <div className="flex items-center justify-between gap-2">
                      <p className="text-xs font-medium text-foreground">写作提示</p>
                      <button type="button" onClick={() => setShowHint(false)} className="text-xs text-muted-foreground hover:text-foreground">收起</button>
                    </div>
                    <MarkdownRenderer content={currentTurn.hint || '提示会显示在这里'} className="mt-1.5 text-sm leading-relaxed text-muted-foreground prose-p:my-1.5 prose-ul:my-1.5 prose-li:my-0.5" />
                  </div>
                )}
              </div>
              <div className="ml-9 mt-4">
                <div className="flex items-start gap-2.5">
                  <span className="mt-1 shrink-0 rounded-full bg-emerald-500/10 px-2.5 py-0.5 text-xs font-semibold text-emerald-600 dark:text-emerald-400">B</span>
                  <div className="flex-1">
                    <textarea
                      value={responses[currentIndex] ?? ''}
                      onChange={(event) => { setResponses({ ...responses, [currentIndex]: event.target.value }); setSubmitted(false) }}
                      className="min-h-[140px] w-full resize-none rounded-2xl rounded-tl-md border-0 bg-muted/40 p-4 text-[16px] leading-7 text-foreground outline-none ring-0 placeholder:text-muted-foreground/45 focus:bg-background focus:ring-0"
                      placeholder="用英语写下 B 的回复…"
                      autoCapitalize="sentences"
                      autoCorrect="on"
                      spellCheck
                    />
                    {responses[currentIndex]?.trim() && <p className="mt-1.5 text-right text-xs tabular-nums text-muted-foreground">{responses[currentIndex].trim().split(/\s+/).length} 词</p>}
                  </div>
                </div>
              </div>
            </div>
          )}
          {turns.length > 1 && (
            <div className="mt-4 bg-muted/20 py-4">
              <div className="flex items-center justify-center gap-2">
                {turns.map((_, index) => {
                  const answered = responses[index]?.trim()
                  return (
                    <button
                      key={index}
                      type="button"
                      onClick={() => selectTurn(index)}
                      className={cn(
                        'flex size-8 items-center justify-center rounded-full text-xs font-medium transition-colors',
                        index === currentIndex && 'bg-primary text-primary-foreground shadow-sm',
                        index !== currentIndex && answered && 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-400',
                        index !== currentIndex && !answered && 'bg-muted text-muted-foreground hover:bg-muted/70',
                      )}
                    >
                      {index + 1}
                    </button>
                  )
                })}
              </div>
              <p className="mt-2 text-center text-xs text-muted-foreground">{answeredCount}/{turns.length} 轮已填写</p>
            </div>
          )}
          {submitted && <p className="mt-4 rounded-lg bg-emerald-500/10 px-3 py-2 text-center text-xs text-emerald-700 dark:text-emerald-400">预览已提交；真实学习端将在这里显示 AI 反馈。</p>}
        </div>
      </div>
      <footer className="shrink-0 bg-muted/10 px-4 py-3 backdrop-blur-xl">
        <div className="mx-auto flex max-w-2xl items-center gap-3">
          {turns.length > 1 && (
            <Button type="button" size="lg" variant="ghost" onClick={() => selectTurn(currentIndex - 1)} disabled={currentIndex === 0} className="shrink-0 gap-1.5 rounded-full border-0 bg-primary/10 px-4 text-primary shadow-none hover:bg-primary/16 hover:text-primary">
              <ChevronLeft className="size-4" />上一轮
            </Button>
          )}
          <Button size="lg" disabled={!allAnswered} onClick={() => setSubmitted(true)} className="min-w-0 flex-1 gap-1.5 rounded-full"><Sparkles className="size-4" />提交反馈</Button>
          {turns.length > 1 && (
            <Button type="button" size="lg" variant="ghost" onClick={() => selectTurn(currentIndex + 1)} disabled={currentIndex === turns.length - 1} className="shrink-0 gap-1.5 rounded-full border-0 bg-primary/10 px-4 text-primary shadow-none hover:bg-primary/16 hover:text-primary">
              下一轮<ChevronRight className="size-4" />
            </Button>
          )}
        </div>
      </footer>
    </div>
  )
}
