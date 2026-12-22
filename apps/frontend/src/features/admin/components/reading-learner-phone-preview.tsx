import { useEffect, useState, type ReactNode } from 'react'
import {
  ArrowLeft,
  BookOpen,
  BookText,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Eye,
  FileText,
  Info,
  MessageSquareText,
  Sparkles,
  TextQuote,
  X,
} from 'lucide-react'
import { MarkdownRenderer } from '@/components/common/markdown-renderer'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Textarea } from '@/components/ui/textarea'
import { WordMeaningInline } from '@/features/learning/components/word-meaning-lines'
import { cn } from '@/lib/cn'

type ReadingConfig = Record<string, any>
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
  value: ReadingConfig
  context?: PreviewContext
  onClose?: () => void
}

function knowledgeItems(items: KnowledgeItem[] | undefined, fallback: string[] | undefined): KnowledgeItem[] {
  if (items?.length) return items.filter((item) => item.title?.trim())
  return (fallback ?? []).filter(Boolean).map((title) => ({ title }))
}

export function ReadingLearnerPhonePreview({ value, context, onClose }: Props) {
  const [phase, setPhase] = useState<'prepare' | 'answer'>('prepare')
  const [guideOpen, setGuideOpen] = useState(false)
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
          {phase === 'prepare'
            ? <ReadingPreparePreview value={value} context={context} onOpenGuide={() => setGuideOpen(true)} onStart={() => setPhase('answer')} />
            : <ReadingAnswerPreview value={value} context={context} onOpenGuide={() => setGuideOpen(true)} onClose={() => setPhase('prepare')} />}
          {guideOpen && (
            <PreviewSheet title="教学文档" subtitle="查看这个话题的场景说明和表达策略。" onClose={() => setGuideOpen(false)}>
              {teachingContent
                ? <MarkdownRenderer variant="teaching" content={teachingContent} className="text-sm leading-6 prose-headings:mt-4 prose-headings:mb-2 prose-p:my-2 prose-ul:my-2 prose-li:my-1" />
                : <p className="py-8 text-center text-sm text-muted-foreground">这个话题暂时还没有配置教学文档。</p>}
            </PreviewSheet>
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

function ReadingPreparePreview({
  value,
  context,
  onOpenGuide,
  onStart,
}: Props & { onOpenGuide: () => void; onStart: () => void }) {
  const questions: any[] = value.questions ?? []
  const vocabularies = knowledgeItems(context?.vocabularyItems, context?.vocabulary)
  const chunks = knowledgeItems(context?.chunkItems, context?.chunks)
  const patterns = knowledgeItems(context?.patternItems, context?.sentencePatterns)
  const supportCount = vocabularies.length + chunks.length + patterns.length
  const durationMinutes = Math.max(1, Math.round((context?.suggestedDurationSec ?? 900) / 60))
  const defaultTab = vocabularies.length > 0 ? 'vocab' : chunks.length > 0 ? 'chunk' : 'pattern'
  const description = context?.description?.trim()
  const hasTeaching = Boolean(context?.teachingMarkdown?.trim())

  return (
    <div className="flex h-full flex-col pt-10">
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-6 pt-3">
        <header className="mb-4 flex min-h-10 items-center gap-3">
          <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-muted text-foreground" aria-hidden="true">
            <ArrowLeft className="size-4" />
          </span>
          <div className="flex min-h-10 min-w-0 flex-1 flex-col justify-center">
            <p className="truncate text-xs text-muted-foreground">{context?.unitTitle || '当前学习包'}</p>
            <h1 className="truncate text-lg font-semibold tracking-tight text-foreground">{context?.title || '未命名阅读题'}</h1>
          </div>
          <Badge variant="secondary" className="shrink-0">{context?.difficulty ?? '—'}</Badge>
        </header>

        <main className="space-y-5">
          {(description || hasTeaching) && (
            <section className="rounded-lg bg-muted/30 p-4">
              <div className="mb-2 flex items-center gap-2">
                <Info className="size-4 text-primary" />
                <p className="text-sm font-semibold text-foreground">阅读指南</p>
              </div>
              {description ? (
                <MarkdownRenderer content={description} className="text-muted-foreground prose-p:my-1" />
              ) : (
                <p className="text-sm leading-6 text-muted-foreground">先阅读教学文档，再进入阅读任务。</p>
              )}
              <Button variant="outline-primary" className="mt-4 min-h-11 w-full shadow-none" onClick={onOpenGuide}>
                <BookOpen className="size-4" />教学文档
              </Button>
            </section>
          )}

          <section>
            <div className="mb-3 flex items-end justify-between gap-3 px-1">
              <div>
                <h2 className="text-base font-semibold text-foreground">阅读准备</h2>
                <p className="mt-0.5 text-xs text-muted-foreground">先过一遍本课知识点，再开始作答</p>
              </div>
              <Badge variant="secondary" className="rounded-full border-0 text-[11px] shadow-none">{supportCount} 项支持</Badge>
            </div>
            <Tabs defaultValue={defaultTab} className="w-full">
              <TabsList className="grid h-10 w-full grid-cols-3 rounded-lg bg-muted/70 p-1">
                <TabsTrigger value="vocab" className="rounded-md text-xs">词汇 {vocabularies.length}</TabsTrigger>
                <TabsTrigger value="chunk" className="rounded-md text-xs">核心句块 {chunks.length}</TabsTrigger>
                <TabsTrigger value="pattern" className="rounded-md text-xs">句型 {patterns.length}</TabsTrigger>
              </TabsList>
              <TabsContent value="vocab" className="mt-3"><KnowledgeList items={vocabularies} kind="vocab" emptyText="这个话题暂未配置词汇" /></TabsContent>
              <TabsContent value="chunk" className="mt-3"><KnowledgeList items={chunks} kind="chunk" emptyText="这个话题暂未配置核心句块" /></TabsContent>
              <TabsContent value="pattern" className="mt-3"><KnowledgeList items={patterns} kind="pattern" emptyText="这个话题暂未配置句型" /></TabsContent>
            </Tabs>
          </section>

          <section className="rounded-lg bg-accent/[0.06] p-4">
            <div className="mb-3 flex items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <FileText className="size-4 text-accent" />
                <p className="text-sm font-semibold text-foreground">阅读练习</p>
              </div>
              <span className="text-right text-xs leading-5 text-muted-foreground">
                {durationMinutes} 分钟 · {questions.length} 题{value.wordCount ? ` · 约 ${value.wordCount} 词` : ''}
              </span>
            </div>
            {context?.promptEn?.trim() && <p className="text-lg font-semibold leading-7 text-foreground">{context.promptEn}</p>}
            {context?.promptZh?.trim() && <p className="mt-2 text-sm leading-6 text-muted-foreground">{context.promptZh}</p>}
            {!(context?.promptEn?.trim() || context?.promptZh?.trim()) && (
              <p className="text-sm leading-6 text-muted-foreground">阅读材料并完成理解题。</p>
            )}
            <Button size="lg" className="mt-4 w-full bg-accent text-accent-foreground hover:bg-accent/85" onClick={onStart}>
              开始练习<ChevronRight className="size-4" />
            </Button>
          </section>
        </main>
      </div>
    </div>
  )
}

function KnowledgeList({
  items,
  kind,
  emptyText,
}: {
  items: KnowledgeItem[]
  kind: 'vocab' | 'chunk' | 'pattern'
  emptyText: string
}) {
  const iconStyles = {
    vocab: 'bg-sky-500/10 text-sky-600 dark:text-sky-400',
    chunk: 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400',
    pattern: 'bg-violet-500/10 text-violet-600 dark:text-violet-400',
  }[kind]
  const Icon = kind === 'vocab' ? BookText : kind === 'chunk' ? MessageSquareText : TextQuote
  if (items.length === 0) return <p className="rounded-lg bg-muted/25 py-8 text-center text-sm text-muted-foreground">{emptyText}</p>
  return (
    <div className="flex flex-col gap-2">
      {items.map((item) => (
        <Card key={`${kind}-${item.title}`} className="border-0 bg-muted/30 shadow-none ring-0 dark:ring-0">
          <CardContent className="flex items-center gap-3 p-3">
            <span className={cn('flex size-9 shrink-0 items-center justify-center rounded-md', iconStyles)}><Icon className="size-4" /></span>
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-semibold text-foreground">{item.title}</p>
              <WordMeaningInline meaning={item.meaning} />
            </div>
          </CardContent>
        </Card>
      ))}
    </div>
  )
}

function ReadingAnswerPreview({
  value,
  context,
  onOpenGuide,
  onClose,
}: Props & { onOpenGuide: () => void; onClose: () => void }) {
  const questions: any[] = value.questions ?? []
  const [answers, setAnswers] = useState<Record<string, string>>({})
  const [currentQuestion, setCurrentQuestion] = useState(0)
  const [questionsCollapsed, setQuestionsCollapsed] = useState(false)
  const [submitted, setSubmitted] = useState(false)

  useEffect(() => {
    setCurrentQuestion((current) => (questions.length === 0 ? 0 : Math.min(current, questions.length - 1)))
  }, [questions.length])

  const answeredCount = questions.filter((_: any, index: number) => String(answers[String(index)] ?? '').trim()).length
  const question = questions[currentQuestion]

  return (
    <div className="relative flex h-full flex-col pt-10">
      <header className="shrink-0 px-4 pb-2.5 pt-3">
        <div className="flex items-center gap-3">
          <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary"><BookOpen className="size-4" /></span>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <Badge variant="secondary" className="h-5 px-1.5 text-[10px]">阅读练习</Badge>
              <span className="truncate text-[11px] text-muted-foreground">{context?.difficulty ?? '—'}</span>
            </div>
            <h1 className="truncate text-base font-bold leading-snug text-foreground">{context?.title || '未命名阅读题'}</h1>
            <p className="truncate text-[11px] text-muted-foreground">{context?.unitTitle || '阅读练习'}</p>
          </div>
          <Button type="button" variant="ghost" size="icon-sm" onClick={onOpenGuide} aria-label="教学文档" title="教学文档">
            <BookOpen className="size-4" />
          </Button>
          <button type="button" onClick={onClose} className="flex size-7 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground" aria-label="退出作答">
            <X className="size-3.5" />
          </button>
        </div>
      </header>

      {submitted ? (
        <main className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-5">
          <div className="rounded-xl bg-emerald-500/10 p-4 text-center text-sm text-emerald-700 dark:text-emerald-400">
            预览已提交；真实学习端将在这里显示 AI 反馈。
          </div>
          <Button variant="outline" className="mt-4 w-full" onClick={onClose}>返回准备页</Button>
        </main>
      ) : (
        <main className={cn(
          'grid min-h-0 min-w-0 flex-1 transition-[grid-template-rows] duration-300 ease-out',
          questionsCollapsed ? 'grid-rows-[minmax(0,1fr)_3rem]' : 'grid-rows-[minmax(0,1fr)_minmax(15rem,40%)]',
        )}>
          <section className="min-h-0 min-w-0 overflow-y-auto overflow-x-hidden overscroll-contain" aria-label="阅读材料">
            <article className="mx-auto w-full min-w-0 px-4 pb-6 pt-4">
              <p className="mb-3 truncate text-[11px] font-semibold uppercase tracking-[0.16em] text-primary">Passage</p>
              {value.questionMarkdown?.trim()
                ? (
                  <MarkdownRenderer
                    content={String(value.questionMarkdown)}
                    className="min-w-0 max-w-full break-words text-[16px] leading-8 prose-p:my-4 prose-p:leading-8 prose-img:my-5 prose-img:w-full prose-pre:max-w-full prose-pre:overflow-x-auto prose-table:block prose-table:max-w-full prose-table:overflow-x-auto"
                  />
                  )
                : <p className="text-sm text-muted-foreground">阅读材料会显示在这里</p>}
            </article>
          </section>

          <section className="flex min-h-0 min-w-0 flex-col overflow-hidden bg-muted/10" aria-label="理解题">
            <div className="flex min-w-0 shrink-0 items-center gap-2 px-3 py-2">
              <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto">
                {questions.map((_: any, index: number) => (
                  <button
                    key={index}
                    type="button"
                    onClick={() => { setCurrentQuestion(index); setQuestionsCollapsed(false) }}
                    className={cn(
                      'flex size-7 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold',
                      currentQuestion === index ? 'bg-primary text-primary-foreground' : answers[String(index)] ? 'bg-primary/10 text-primary' : 'bg-muted/70 text-muted-foreground',
                    )}
                  >
                    {index + 1}
                  </button>
                ))}
              </div>
              <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground">{answeredCount}/{questions.length}</span>
              <div className="flex shrink-0 items-center gap-1">
                <Button variant="ghost" size="icon-sm" disabled={currentQuestion === 0} onClick={() => setCurrentQuestion((index) => Math.max(0, index - 1))} aria-label="上一题" className="border-0 bg-primary/10 text-primary shadow-none hover:bg-primary/16 hover:text-primary">
                  <ChevronLeft className="size-4" />
                </Button>
                {currentQuestion < questions.length - 1 ? (
                  <Button variant="ghost" size="icon-sm" onClick={() => setCurrentQuestion((index) => Math.min(questions.length - 1, index + 1))} aria-label="下一题" className="border-0 bg-primary/10 text-primary shadow-none hover:bg-primary/16 hover:text-primary">
                    <ChevronRight className="size-4" />
                  </Button>
                ) : (
                  <Button size="sm" className="h-8 px-2.5" onClick={() => setSubmitted(true)} disabled={answeredCount < questions.length || questions.length === 0}>
                    <Sparkles className="size-4" />提交
                  </Button>
                )}
                <Button
                  variant="ghost"
                  size="icon-sm"
                  onClick={() => setQuestionsCollapsed((collapsed) => !collapsed)}
                  aria-label={questionsCollapsed ? '展开题目' : '收起题目'}
                  className="border-0 bg-muted/70 text-muted-foreground shadow-none hover:bg-muted hover:text-foreground"
                >
                  <ChevronDown className={cn('size-4 transition-transform duration-300', questionsCollapsed && 'rotate-180')} />
                </Button>
              </div>
            </div>
            <div className={cn(
              'min-h-0 min-w-0 flex-1 overflow-y-auto overflow-x-hidden overscroll-contain transition-opacity duration-200',
              questionsCollapsed && 'pointer-events-none opacity-0',
            )}>
              <div className="min-w-0 px-3 py-3">
                {question ? (
                  <ReadingQuestionPreview
                    index={currentQuestion}
                    question={question}
                    value={answers[String(currentQuestion)] ?? ''}
                    onChange={(next) => setAnswers((current) => ({ ...current, [String(currentQuestion)]: next }))}
                  />
                ) : (
                  <p className="rounded-lg bg-muted/30 p-8 text-center text-sm text-muted-foreground">还没有理解题</p>
                )}
              </div>
            </div>
          </section>
        </main>
      )}
    </div>
  )
}

function ReadingQuestionPreview({ index, question, value, onChange }: { index: number; question: any; value: string; onChange: (value: string) => void }) {
  const options = question.type === 'boolean' ? ['正确', '错误'] : (question.options ?? [])
  return (
    <div className="min-w-0 rounded-xl bg-muted/30 p-4">
      <div className="mb-3 flex min-w-0 items-start gap-3">
        <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-primary text-xs font-semibold text-primary-foreground">{index + 1}</span>
        <p className="min-w-0 flex-1 break-words pt-0.5 text-sm font-semibold leading-6 text-foreground">{question.prompt || '题干会显示在这里'}</p>
      </div>
      {['choice', 'boolean'].includes(question.type) ? (
        <div className="flex flex-col gap-2">
          {options.map((option: string, optionIndex: number) => (
            <button
              key={`${option}-${optionIndex}`}
              type="button"
              onClick={() => onChange(option)}
              className={cn(
                'flex min-h-12 w-full min-w-0 items-center gap-3 rounded-lg border-0 px-3 py-2.5 text-left text-sm shadow-none transition-colors',
                value === option ? 'bg-primary/10 text-foreground' : 'bg-muted/55 text-foreground hover:bg-muted/75',
              )}
            >
              <span className={cn('flex size-7 shrink-0 items-center justify-center rounded-full text-xs font-semibold', value === option ? 'bg-primary text-primary-foreground' : 'bg-muted text-muted-foreground')}>
                {question.type === 'boolean' ? (optionIndex === 0 ? '✓' : '×') : String.fromCharCode(65 + optionIndex)}
              </span>
              <span className="min-w-0 flex-1 break-words">{option || `选项 ${String.fromCharCode(65 + optionIndex)}`}</span>
            </button>
          ))}
        </div>
      ) : (
        <Textarea value={value} onChange={(event) => onChange(event.target.value)} className="min-h-28 resize-y border-0 bg-muted/55 shadow-none focus-visible:ring-0" placeholder="根据阅读材料作答…" />
      )}
    </div>
  )
}
