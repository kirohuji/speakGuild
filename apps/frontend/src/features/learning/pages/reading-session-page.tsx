import { showRequestError } from '@/lib/request-feedback'
import { createPortal } from 'react-dom'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { ArrowLeft, BookOpen, CheckCircle2, ChevronDown, ChevronLeft, ChevronRight, ClipboardCheck, FileText, Info, Loader2, RotateCcw, Sparkles, X } from 'lucide-react'
import { toast } from 'sonner'
import { MarkdownRenderer } from '@/components/common/markdown-renderer'
import { MobilePageLoading } from '@/components/common/mobile-page-loading'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { Textarea } from '@/components/ui/textarea'
import { Switch } from '@/components/ui/switch'
import { PracticeVnDrawer } from '@/features/practice/components/practice-vn-drawer'
import { useTopicDocument } from '../hooks/use-topic-document'
import { cn } from '@/lib/cn'
import { useIsMobile } from '@/hooks/use-mobile'
import { DesktopLearningShell, useDesktopAsideSlot } from '@/layout/desktop-learning-shell'
import { useLayoutStore } from '@/stores/layout.store'
import { useLearningStore } from '@/stores/learning.store'
import { useEffectivePracticeTimer } from '@/hooks/use-effective-practice-timer'
import { ExpressionPrepSection } from '../components/expression-prep-section'
import { cacheReadingSession, clearReadingDraft, finalizeCachedReadingSession, getCachedReadingSession, getReadingDraft, saveReadingDraft } from '@/lib/offline/reading-draft.repository'
import { learningApi, type TrainingTopicItem } from '../api/learning-api'

type ReadingPhase = 'prepare' | 'answer'
type ReadingView = 'answer' | 'analysis'

export function ReadingSessionPage() {
  const isMobile = useIsMobile()
  if (!isMobile) {
    return (
      <DesktopLearningShell section="learning" asideMode="slot">
        <ReadingSessionPageContent />
      </DesktopLearningShell>
    )
  }
  return <ReadingSessionPageContent />
}

function ReadingSessionPageContent() {
  const { t } = useTranslation()
  const isMobile = useIsMobile()
  const navigate = useNavigate()
  const { topicId } = useParams<{ topicId: string }>()
  const [searchParams, setSearchParams] = useSearchParams()
  const unitId = searchParams.get('unitId')
  // 不依赖浏览器历史栈：持久化恢复/冷启动进入时没有上一页
  const backToPack = () => navigate(unitId ? `/learning/units/${unitId}` : '/learning', { replace: true })
  const unit = useLearningStore((state) => state.unitDetail)
  const loading = useLearningStore((state) => state.unitDetailLoading)
  const fetchUnitDetail = useLearningStore((state) => state.fetchUnitDetail)
  const setImmersiveMode = useLayoutStore((state) => state.setImmersiveMode)
  const [phase, setPhase] = useState<ReadingPhase>(() => searchParams.get('mode') === 'answer' ? 'answer' : 'prepare')
  const [answerView, setAnswerView] = useState<ReadingView>('answer')
  const [guideOpen, setGuideOpen] = useState(false)

  useEffect(() => {
    if (!unitId || unit?.id === unitId) return
    void fetchUnitDetail(unitId)
  }, [fetchUnitDetail, unit?.id, unitId])

  useEffect(() => {
    if (searchParams.get('mode') === 'answer') setPhase('answer')
  }, [topicId, searchParams])

  useEffect(() => {
    setAnswerView('answer')
  }, [topicId])

  useEffect(() => {
    setImmersiveMode(phase === 'answer')
    return () => setImmersiveMode(false)
  }, [phase, setImmersiveMode])

  const enterAnswer = useCallback(() => {
    setAnswerView('answer')
    setPhase('answer')
    setSearchParams((current) => {
      const next = new URLSearchParams(current)
      next.set('mode', 'answer')
      return next
    }, { replace: true })
  }, [setSearchParams])

  const exitAnswer = useCallback(() => {
    setAnswerView('answer')
    setPhase('prepare')
    setSearchParams((current) => {
      const next = new URLSearchParams(current)
      next.delete('mode')
      return next
    }, { replace: true })
  }, [setSearchParams])

  const baseTopic = useMemo(() => unit?.trainingTopics.find((item) => item.id === topicId) ?? null, [topicId, unit?.trainingTopics])
  const topic = useTopicDocument(baseTopic)
  useEffectivePracticeTimer({
    enabled: Boolean(unitId && topic && unit?.contentMode === 'reading'),
    sourceId: topicId ? `learning-reading:${topicId}` : null,
    scope: 'learning',
    idlePauseMs: 3 * 60_000,
  })

  if (loading && (!unit || unit.id !== unitId)) return <MobilePageLoading rows={5} minHeightClassName="min-h-[100dvh]" />

  if (!unitId || !topic || unit?.contentMode !== 'reading') {
    return <div className="flex min-h-[70dvh] flex-col items-center justify-center gap-4 px-8 text-center"><BookOpen className="size-10 text-muted-foreground/35" /><div><p className="font-medium">{t('learning.readingNotFound')}</p><p className="mt-1 text-sm text-muted-foreground">{t('learning.backToPackHint')}</p></div><Button variant="secondary" className="border-0 shadow-none" onClick={backToPack}>{t('learning.backToPack')}</Button></div>
  }

  const openGuide = () => setGuideOpen(true)
  const prepare = (
    <ReadingPreparePage topic={topic} unitTitle={unit.title} onBack={backToPack} onOpenGuide={openGuide} onStart={enterAnswer} />
  )
  const answerProps = {
    topic,
    unitTitle: unit.title,
    onClose: exitAnswer,
    onOpenGuide: openGuide,
    onViewModeChange: setAnswerView,
  }
  const guide = (
    <PracticeVnDrawer open={guideOpen} onOpenChange={setGuideOpen} hideToggles unitId={unitId} topicId={topic.id} teachingMarkdown={topic.teachingMarkdown?.trim() || topic.description?.trim() || ''} />
  )

  // 移动端 / iPad：保持原全屏层，不走桌面壳与 Dialog
  if (isMobile) {
    return (
      <>
        {phase === 'prepare' ? prepare : <ReadingAnswerPage key={topic.id} {...answerProps} />}
        {guide}
      </>
    )
  }

  const analysisOpen = answerView === 'analysis'

  return (
    <>
      {prepare}
      <Dialog open={phase === 'answer'} onOpenChange={(open) => { if (!open) exitAnswer() }}>
        <DialogContent
          className={cn(
            'app-surface drawer-surface left-0 top-0 !z-[10000] flex h-[100dvh] w-screen max-w-none translate-x-0 translate-y-0 flex-col gap-0 overflow-hidden rounded-none p-0 md:left-[50%] md:top-[50%] md:translate-x-[-50%] md:translate-y-[-50%] md:rounded-2xl [&>button]:hidden',
            analysisOpen
              ? 'md:h-[min(84vh,780px)] md:max-w-4xl'
              : 'md:h-[min(88vh,820px)] md:max-w-5xl',
          )}
        >
          <DialogTitle className="sr-only">{topic.title}</DialogTitle>
          <DialogDescription className="sr-only">{t('learning.readingPractice')}</DialogDescription>
          {phase === 'answer' ? <ReadingAnswerPage key={topic.id} {...answerProps} embedded /> : null}
        </DialogContent>
      </Dialog>
      {guide}
    </>
  )
}

function ReadingPreparePage({ topic, unitTitle, onBack, onOpenGuide, onStart }: { topic: TrainingTopicItem; unitTitle: string; onBack: () => void; onOpenGuide: () => void; onStart: () => void }) {
  const { t } = useTranslation()
  const isMobile = useIsMobile()
  const asideSlot = useDesktopAsideSlot()
  const config = topic.contentConfig?.reading ?? {}
  const questions: any[] = config.questions ?? []
  const supportCount = (topic.vocabularies?.length ?? 0) + (topic.activeChunks?.length ?? 0) + (topic.sentencePatterns?.length ?? 0)
  const durationMinutes = Math.max(1, Math.round(topic.suggestedDurationSec / 60))
  const visibleVocabularies = topic.vocabularies ?? []
  const visibleChunks = topic.activeChunks ?? []
  const visiblePatterns = topic.sentencePatterns ?? []

  const prepRail = (
    <section className={cn(!isMobile && 'flex h-full min-h-0 flex-col')}>
      <div className={cn('mb-3 flex items-end justify-between gap-3 px-1', !isMobile && 'shrink-0')}>
        <div>
          <h2 className="text-base font-semibold text-foreground">{t('learning.readingPrep')}</h2>
          <p className="mt-0.5 text-xs text-muted-foreground">{t('learning.readingPrepHint')}</p>
        </div>
        <Badge variant="secondary" className="rounded-full border-0 text-[11px] shadow-none">{t('learning.supportCount', { count: supportCount })}</Badge>
      </div>
      <div className={cn(!isMobile && 'min-h-0 flex-1 overflow-y-auto overscroll-contain scrollbar-hide')}>
        <ExpressionPrepSection
          vocabularies={visibleVocabularies}
          chunks={visibleChunks}
          patterns={visiblePatterns}
          sceneName={unitTitle}
          defaultTab={visibleVocabularies.length > 0 ? 'vocab' : visibleChunks.length > 0 ? 'chunk' : 'pattern'}
          collapsible={false}
        />
      </div>
    </section>
  )
  const desktopPrepPortal = !isMobile && asideSlot
    ? createPortal(
      <div className="flex h-full min-h-0 flex-col px-4 py-4">{prepRail}</div>,
      asideSlot,
    )
    : null

  return (
    <div className={cn(isMobile ? 'mx-auto max-w-2xl px-4 pb-24 pt-3 md:pt-4' : 'flex h-full min-h-0 flex-col')}>
      <ReadingHeader topic={topic} unitTitle={unitTitle} onBack={onBack} className={!isMobile ? 'shrink-0' : undefined} />
      <div className={cn('space-y-5', !isMobile && 'min-h-0 flex-1 overflow-y-auto overscroll-contain scrollbar-hide')}>
        {(topic.description?.trim() || topic.teachingMarkdown?.trim()) && (
          <section className="rounded-lg bg-muted/30 p-4">
            <div className="mb-3 flex items-center gap-2"><Info className="size-4 text-primary" /><p className="text-sm font-semibold text-foreground">{t('learning.readingGuide')}</p></div>
            {topic.description?.trim() && <MarkdownRenderer content={topic.description} className="text-muted-foreground prose-p:my-0 prose-ul:my-1 prose-ol:my-1" />}
            <Button variant="outline-primary" className="mt-4 min-h-11 w-full shadow-none" onClick={onOpenGuide}><BookOpen className="size-4" />{t('practiceVn.teaching')}</Button>
          </section>
        )}

        {isMobile ? prepRail : desktopPrepPortal}

        <section className="rounded-lg bg-accent/[0.06] p-4">
          <div className="mb-3 flex items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <FileText className="size-4 text-accent" />
              <p className="text-sm font-semibold text-foreground">{t('learning.readingPractice')}</p>
            </div>
            <span className="text-right text-xs leading-5 text-muted-foreground">
              {t('learning.minutesWithCount', { count: durationMinutes })} · {t('learning.questionCountLabel', { count: questions.length })}{config.wordCount ? ` · ${t('learning.estimatedWords', { count: config.wordCount })}` : ''}
            </span>
          </div>
          {topic.promptEn?.trim() && <p className="text-lg font-semibold leading-7 text-foreground">{topic.promptEn}</p>}
          {topic.promptZh?.trim() && <p className="mt-2 text-sm leading-6 text-muted-foreground">{topic.promptZh}</p>}
          {!(topic.promptEn?.trim() || topic.promptZh?.trim()) && <p className="text-sm leading-6 text-muted-foreground">{t('learning.readingIntro')}</p>}
          <Button size="lg" className="mt-4 w-full bg-accent text-accent-foreground hover:bg-accent/85" onClick={onStart}>{t('learning.startPractice')}<ChevronRight className="size-4" /></Button>
        </section>
      </div>
    </div>
  )
}

function ReadingHeader({ topic, unitTitle, onBack, className }: { topic: TrainingTopicItem; unitTitle: string; onBack: () => void; className?: string }) {
  const { t } = useTranslation()
  return <header className={cn('mb-4 flex min-h-10 items-center gap-3', className)}><button type="button" onClick={onBack} className="flex size-10 shrink-0 items-center justify-center rounded-full bg-muted" aria-label={t('learning.backToPack')}><ArrowLeft className="size-4" /></button><div className="min-w-0 flex-1"><p className="truncate text-xs text-muted-foreground">{unitTitle}</p><h1 className="truncate text-lg font-semibold tracking-tight">{topic.title}</h1></div><Badge variant="secondary">{topic.difficulty}</Badge></header>
}

export type ReadingReviewSnapshot = {
  answers: Record<string, string>
  analysis: Record<string, any> | null
  analysisError?: string | null
  hideRetry?: boolean
}

/** 历史练习回看：只读练习壳 + Switch，不启 session/草稿。 */
export function ReadingSessionReview({
  topic,
  unitTitle,
  review,
  onClose,
}: {
  topic: TrainingTopicItem
  unitTitle: string
  review: ReadingReviewSnapshot
  onClose: () => void
}) {
  const isMobile = useIsMobile()
  return (
    <ReadingAnswerPage
      topic={topic}
      unitTitle={unitTitle}
      onClose={onClose}
      review={{ ...review, hideRetry: review.hideRetry ?? true }}
      embedded={!isMobile}
    />
  )
}

function ReadingAnswerPage({
  topic,
  unitTitle,
  onClose,
  onOpenGuide,
  onViewModeChange,
  review,
  embedded = false,
}: {
  topic: TrainingTopicItem
  unitTitle: string
  onClose: () => void
  onOpenGuide?: () => void
  onViewModeChange?: (view: ReadingView) => void
  review?: ReadingReviewSnapshot
  /** 桌面 Dialog 内嵌：填满容器，不用 fixed 全屏壳 */
  embedded?: boolean
}) {
  const { t } = useTranslation()
  const isReview = Boolean(review)
  const config = topic.contentConfig?.reading ?? {}
  const questions: any[] = config.questions ?? []
  const [answers, setAnswers] = useState<Record<string, string>>(review?.answers ?? {})
  const [sessionId, setSessionId] = useState<string | null>(null)
  const [analysisResult, setAnalysisResult] = useState<Record<string, any> | null>(review?.analysis ?? null)
  const [analysisError, setAnalysisError] = useState<string | null>(review?.analysisError ?? null)
  const [saving, setSaving] = useState(false)
  const [currentQuestion, setCurrentQuestion] = useState(0)
  const [questionsCollapsed, setQuestionsCollapsed] = useState(false)
  const [view, setView] = useState<ReadingView>(isReview ? 'analysis' : 'answer')
  const answersRef = useRef(answers)
  const sessionIdRef = useRef<string | null>(null)
  const draftTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const draftSavingRef = useRef<Promise<void>>(Promise.resolve())
  const finalizedRef = useRef(false)
  const answeredCount = questions.filter((_: any, index: number) => String(answers[String(index)] ?? '').trim()).length
  const question = questions[currentQuestion]
  const hasCompletedAttempt = Boolean(analysisResult || analysisError) || isReview
  const hideRetry = Boolean(review?.hideRetry)
  const splitLayout = embedded

  useEffect(() => { answersRef.current = answers }, [answers])
  useEffect(() => { sessionIdRef.current = sessionId }, [sessionId])
  useEffect(() => { onViewModeChange?.(view) }, [onViewModeChange, view])

  const flushDraft = (nextAnswers = answersRef.current) => {
    if (isReview) return Promise.resolve()
    const activeSessionId = sessionIdRef.current
    if (!activeSessionId || finalizedRef.current) return Promise.resolve()
    const snapshot = { ...nextAnswers }
    draftSavingRef.current = draftSavingRef.current.then(() => saveReadingDraft(topic.id, activeSessionId, snapshot))
    return draftSavingRef.current
  }

  const scheduleDraftSave = (nextAnswers: Record<string, string>) => {
    if (isReview) return
    if (draftTimerRef.current) clearTimeout(draftTimerRef.current)
    draftTimerRef.current = setTimeout(() => { void flushDraft(nextAnswers) }, 600)
  }

  useEffect(() => {
    if (isReview) return
    let cancelled = false
    void (async () => {
      try {
        const latest = await learningApi.getLatestTopicSession(topic.id)
        if (cancelled) return
        if (latest?.status === 'active') {
          setSessionId(latest.id)
          await cacheReadingSession(topic.id, latest.id)
          const localAnswers = await getReadingDraft(latest.id)
          if (!cancelled) setAnswers(localAnswers ?? latest.submissions?.[0]?.response?.answers ?? {})
        } else if (latest?.status === 'analyzed') {
          setSessionId(latest.id)
          setAnswers(latest.submissions?.[0]?.response?.answers ?? {})
          setAnalysisResult(latest.analysisResult ?? null)
          setAnalysisError(latest.analysisError ?? null)
          setView('analysis')
        } else {
          const created = await learningApi.startTopicSession(topic.id)
          await cacheReadingSession(topic.id, created.id)
          if (!cancelled) setSessionId(created.id)
        }
      } catch {
        const cached = await getCachedReadingSession(topic.id).catch(() => null)
        if (!cancelled && cached) {
          setSessionId(cached.sessionId)
          setAnswers(cached.answers)
        }
      }
    })()
    return () => {
      cancelled = true
      if (draftTimerRef.current) clearTimeout(draftTimerRef.current)
      void flushDraft()
    }
  }, [isReview, topic.id])

  const startNewAttempt = async () => {
    if (saving) return
    setSaving(true)
    try {
      const created = await learningApi.startTopicSession(topic.id)
      await cacheReadingSession(topic.id, created.id)
      finalizedRef.current = false
      setSessionId(created.id)
      setAnswers({})
      setCurrentQuestion(0)
      setAnalysisResult(null)
      setAnalysisError(null)
      setView('answer')
    } catch (error: any) {
      showRequestError(error, t('learning.submitFailed'))
    } finally { setSaving(false) }
  }

  const submit = async () => {
    if (!sessionId || saving) return
    setSaving(true)
    try {
      if (draftTimerRef.current) clearTimeout(draftTimerRef.current)
      await flushDraft()
      finalizedRef.current = true
      await learningApi.saveTopicSubmission(topic.id, {
        response: { answers },
        status: 'submitted',
        sessionId,
      })
      await learningApi.completeTopicSession(topic.id, sessionId)
      const result = await learningApi.analyzeTopicSession(topic.id, sessionId)
      await clearReadingDraft(sessionId)
      await finalizeCachedReadingSession(sessionId)
      setAnalysisResult(result.analysis ?? null)
      setAnalysisError(result.error ?? null)
      setView('analysis')
      toast.success(t('learning.aiEvaluationDone'))
    } catch (error: any) {
      finalizedRef.current = false
      showRequestError(error, t('learning.submitFailed'))
    } finally { setSaving(false) }
  }

  return (
    <div
      className={cn(
        'app-surface drawer-surface flex flex-col overflow-hidden text-foreground',
        embedded ? 'h-full min-h-0 w-full' : 'fixed inset-0 z-[10000] h-[100dvh] w-full max-w-[100vw] pt-safe',
      )}
    >
      <header className="shrink-0 px-4 pb-2.5 pt-3 sm:px-6 sm:pt-4">
        <div className={cn('mx-auto flex w-full min-w-0 items-center gap-3', embedded ? 'max-w-none' : 'max-w-3xl')}>
          <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary"><BookOpen className="size-4" /></span>
          <div className="min-w-0 flex-1"><div className="flex items-center gap-2"><Badge variant="secondary" className="h-5 px-1.5 text-[10px]">{t('learning.readingPractice')}</Badge><span className="truncate text-[11px] text-muted-foreground">{topic.difficulty}</span></div><h1 className="truncate text-base font-bold leading-snug">{topic.title}</h1><p className="truncate text-[11px] text-muted-foreground">{unitTitle}</p></div>
          {hasCompletedAttempt && (
            <div className="flex shrink-0 items-center gap-1.5 rounded-full bg-muted/30 py-1 pl-2 pr-1">
              <Sparkles className={cn('size-3.5 transition-colors', view === 'analysis' ? 'text-primary' : 'text-muted-foreground')} />
              <Switch
                checked={view === 'analysis'}
                onCheckedChange={(checked) => setView(checked ? 'analysis' : 'answer')}
                aria-label={t('learning.toggleAiReview')}
                title={view === 'analysis' ? t('learning.viewQuestions') : t('learning.viewAiReview')}
              />
              {!hideRetry && (
                <button type="button" onClick={() => void startNewAttempt()} disabled={saving} title={t('learning.retryPractice')} className="flex size-6 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-50" aria-label={t('learning.retryPractice')}><RotateCcw className="size-3.5" /></button>
              )}
            </div>
          )}
          {onOpenGuide && (
            <Button type="button" variant="ghost" size="icon-sm" onClick={onOpenGuide} title={t('learning.viewGuide')} aria-label={t('learning.guide')}>
              <BookOpen className="size-4" />
            </Button>
          )}
          <button type="button" onClick={onClose} className="flex size-7 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground" aria-label={t('learning.exitAnswering')}><X className="size-3.5" /></button>
        </div>
      </header>
      {view === 'analysis' && hasCompletedAttempt ? (
        <ReadingAnalysisPanel analysis={analysisResult} error={analysisError} onClose={onClose} embedded={embedded} />
      ) : (
        <main className={cn(
          'min-h-0 min-w-0 flex-1',
          splitLayout
            ? 'grid grid-cols-[minmax(0,1.15fr)_minmax(18rem,0.85fr)]'
            : cn(
              'grid transition-[grid-template-rows] duration-300 ease-out',
              questionsCollapsed
                ? 'grid-rows-[minmax(0,1fr)_3rem]'
                : 'grid-rows-[minmax(0,1fr)_minmax(15rem,40dvh)]',
            ),
        )}>
          <section className={cn('min-h-0 min-w-0 overflow-y-auto overflow-x-hidden overscroll-contain', splitLayout && 'border-r border-border/50')} aria-label={t('learning.readingArticle')}>
            <article className={cn('mx-auto w-full min-w-0 pb-6 pt-4', splitLayout ? 'max-w-none px-6' : 'max-w-3xl px-4 sm:px-6')}>
              <div className="mb-3 flex min-w-0 items-center justify-between gap-3">
                <p className="min-w-0 truncate text-[11px] font-semibold uppercase tracking-[0.16em] text-primary">{t('learning.readingPassage')}</p>
              </div>
              <MarkdownRenderer
                content={String(config.questionMarkdown ?? '')}
                className="min-w-0 max-w-full break-words text-[16px] leading-8 prose-p:my-4 prose-p:leading-8 prose-img:my-5 prose-img:w-full prose-pre:max-w-full prose-pre:overflow-x-auto prose-table:block prose-table:max-w-full prose-table:overflow-x-auto"
              />
            </article>
          </section>

          <section className="flex min-h-0 min-w-0 flex-col overflow-hidden bg-muted/10" aria-label={t('learning.readingQuestions')}>
            <div className={cn('mx-auto flex w-full min-w-0 shrink-0 items-center gap-2 py-2', splitLayout ? 'max-w-none px-4' : 'max-w-3xl px-4')}>
              <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto">
                {questions.map((_: any, index: number) => (
                  <button
                    key={index}
                    type="button"
                    onClick={() => setCurrentQuestion(index)}
                    className={cn(
                      'flex size-7 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold',
                      currentQuestion === index
                        ? 'bg-primary text-primary-foreground'
                        : answers[String(index)]
                          ? 'bg-primary/10 text-primary'
                          : 'bg-muted/70 text-muted-foreground',
                    )}
                    aria-label={t('learning.questionNumberAria', { number: index + 1 })}
                  >
                    {index + 1}
                  </button>
                ))}
              </div>
              <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground">{answeredCount}/{questions.length}</span>
              <div className="flex shrink-0 items-center gap-1">
                <Button
                  variant="ghost"
                  size="icon-sm"
                  disabled={currentQuestion === 0}
                  onClick={() => setCurrentQuestion((index) => Math.max(0, index - 1))}
                  aria-label={t('learning.prevQuestion')}
                  className="border-0 bg-primary/10 text-primary shadow-none hover:bg-primary/16 hover:text-primary"
                >
                  <ChevronLeft className="size-4" />
                </Button>
                {currentQuestion < questions.length - 1 ? (
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    onClick={() => setCurrentQuestion((index) => Math.min(questions.length - 1, index + 1))}
                    aria-label={t('learning.nextQuestion')}
                    className="border-0 bg-primary/10 text-primary shadow-none hover:bg-primary/16 hover:text-primary"
                  >
                    <ChevronRight className="size-4" />
                  </Button>
                ) : !isReview ? (
                  <Button
                    size="sm"
                    className="h-8 px-2.5"
                    onClick={submit}
                    disabled={saving || hasCompletedAttempt || answeredCount < questions.length || questions.length === 0 || !sessionId}
                  >
                    {saving ? <Loader2 className="size-4 animate-spin" /> : <ClipboardCheck className="size-4" />}
                    {t('learning.submitEvaluation')}
                  </Button>
                ) : null}
                {!splitLayout && (
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    onClick={() => setQuestionsCollapsed((collapsed) => !collapsed)}
                    aria-label={t(questionsCollapsed ? 'learning.expandQuestions' : 'learning.collapseQuestions')}
                    title={t(questionsCollapsed ? 'learning.expandQuestions' : 'learning.collapseQuestions')}
                    className="border-0 bg-muted/70 text-muted-foreground shadow-none hover:bg-muted hover:text-foreground"
                  >
                    <ChevronDown className={cn('size-4 transition-transform duration-300', questionsCollapsed && 'rotate-180')} />
                  </Button>
                )}
              </div>
            </div>
            <div className={cn(
              'min-h-0 min-w-0 flex-1 overflow-y-auto overflow-x-hidden overscroll-contain transition-opacity duration-200',
              !splitLayout && questionsCollapsed && 'pointer-events-none opacity-0',
            )}>
              <div className={cn('mx-auto w-full min-w-0 py-3', splitLayout ? 'max-w-none px-4 pb-6' : 'max-w-3xl px-4 pb-[calc(1.5rem+env(safe-area-inset-bottom,0px))]')}>
                {question
                  ? (
                    <ReadingQuestion
                      index={currentQuestion}
                      question={question}
                      value={answers[String(currentQuestion)] ?? ''}
                      readOnly={hasCompletedAttempt}
                      onChange={(value) => setAnswers((current) => {
                        const next = { ...current, [String(currentQuestion)]: value }
                        scheduleDraftSave(next)
                        return next
                      })}
                    />
                    )
                  : <p className="rounded-lg bg-muted/30 p-8 text-center text-sm text-muted-foreground">{t('learning.noComprehensionQuestions')}</p>}
              </div>
            </div>
          </section>
        </main>
      )}
    </div>
  )
}

function ReadingQuestion({ index, question, value, onChange, readOnly = false }: { index: number; question: any; value: string; onChange: (value: string) => void; readOnly?: boolean }) {
  const { t } = useTranslation()
  // 判断题提交值保持「正确/错误」稳定，避免换语言后草稿与评分对不上；界面文案走 i18n
  const options: Array<{ value: string; label: string }> = question.type === 'boolean'
    ? [
        { value: '正确', label: t('learning.booleanTrue') },
        { value: '错误', label: t('learning.booleanFalse') },
      ]
    : (question.options ?? []).map((option: string) => ({ value: option, label: option }))
  return (
    <div className="min-w-0 rounded-xl bg-muted/30 p-4">
      <div className="mb-3 flex min-w-0 items-start gap-3">
        <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-primary text-xs font-semibold text-primary-foreground">{index + 1}</span>
        <p className="min-w-0 flex-1 break-words pt-0.5 text-sm font-semibold leading-6 text-foreground">{question.prompt}</p>
      </div>
      {['choice', 'boolean'].includes(question.type) ? (
        <div className="flex flex-col gap-2">
          {options.map((option, optionIndex) => (
            <button
              key={`${option.value}-${optionIndex}`}
              type="button"
              disabled={readOnly}
              onClick={() => onChange(option.value)}
              className={cn(
                'flex min-h-12 w-full min-w-0 items-center gap-3 rounded-lg border-0 px-3 py-2.5 text-left text-sm shadow-none transition-colors',
                value === option.value ? 'bg-primary/10 text-foreground' : 'bg-muted/55 text-foreground hover:bg-muted/75',
              )}
            >
              <span className={cn(
                'flex size-7 shrink-0 items-center justify-center rounded-full text-xs font-semibold',
                value === option.value ? 'bg-primary text-primary-foreground' : 'bg-muted text-muted-foreground',
              )}
              >
                {question.type === 'boolean' ? (optionIndex === 0 ? '✓' : '×') : String.fromCharCode(65 + optionIndex)}
              </span>
              <span className="min-w-0 flex-1 break-words">{option.label}</span>
            </button>
          ))}
        </div>
      ) : (
        <Textarea
          value={value}
          onChange={(event) => onChange(event.target.value)}
          readOnly={readOnly}
          className="min-h-28 resize-y border-0 bg-muted/55 shadow-none focus-visible:ring-0"
          placeholder={t('learning.readingAnswerPlaceholder')}
        />
      )}
    </div>
  )
}

function ReadingAnalysisPanel({ analysis, error, onClose, embedded = false }: { analysis: Record<string, any> | null; error?: string | null; onClose: () => void; embedded?: boolean }) {
  const { t } = useTranslation()
  if (!analysis) {
    return (
      <main className="flex flex-1 flex-col items-center justify-center gap-4 p-8">
        {error ? <X className="size-8 text-destructive" /> : <Loader2 className="size-8 animate-spin text-muted-foreground" />}
        <div className="max-w-sm text-center">
          <p className="text-sm font-medium text-foreground">{error ? t('learning.aiReviewPending') : t('learning.aiReviewLoading')}</p>
          {error && <p className="mt-1 text-xs leading-5 text-muted-foreground">{error}</p>}
          {error && <p className="mt-3 text-xs leading-5 text-muted-foreground">{t('learning.aiReviewPendingHint')}</p>}
        </div>
      </main>
    )
  }
  const score = analysis.overallScore ?? 0
  const qByQ = (analysis.questionByQuestion ?? []) as any[]
  const strengths = (analysis.strengths ?? []) as string[]
  const improvements = (analysis.improvements ?? []) as string[]

  return (
    <main className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
      <div className={cn('mx-auto flex flex-col gap-3 px-4 py-5', embedded ? 'max-w-none px-6 pb-6' : 'max-w-2xl pb-[calc(2rem+env(safe-area-inset-bottom,0px))]')}>
        <section className="flex items-center gap-4 rounded-xl bg-muted/20 p-5">
          <div className={cn('flex size-[72px] shrink-0 flex-col items-center justify-center rounded-xl bg-background/50', score >= 80 ? 'text-green-600' : score >= 60 ? 'text-amber-600' : 'text-destructive')}>
            <span className="text-3xl font-bold leading-none">{score}</span>
            <span className="mt-1 text-[10px] font-medium">{t('learning.totalScore')}</span>
          </div>
          <div className="min-w-0">
            {analysis.summary && <p className="text-sm leading-6 text-foreground">{analysis.summary}</p>}
          </div>
        </section>
        {qByQ.length > 0 && (
          <section className="rounded-xl bg-muted/20 p-4">
            <h3 className="mb-3 flex items-center gap-2 text-sm font-semibold"><Sparkles className="size-4 text-primary" />{t('learning.questionByQuestion')}</h3>
            <div className="flex flex-col gap-3">
              {qByQ.map((item: any) => (
                <div key={item.index} className="rounded-lg bg-background/50 p-3">
                  <div className="flex items-start gap-2">
                    {item.isCorrect ? <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-green-500" /> : <X className="mt-0.5 size-4 shrink-0 text-destructive" />}
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-foreground">{t('learning.questionNumberShort', { number: item.index })}</p>
                      {item.comment && <p className="mt-1 text-xs text-muted-foreground">{item.comment}</p>}
                      {item.evidenceMatch && <p className="mt-0.5 text-[11px] text-muted-foreground/70">{item.evidenceMatch}</p>}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </section>
        )}
        <section className="rounded-xl bg-muted/20 p-4">
          {strengths.length > 0 && (
            <div className="mb-3">
              <h3 className="mb-2 text-sm font-semibold text-green-700 dark:text-green-400">{t('learning.strengthsTitle')}</h3>
              <ul className="flex flex-col gap-1">{strengths.map((s: string) => <li key={s} className="text-xs text-muted-foreground">→ {s}</li>)}</ul>
            </div>
          )}
          {improvements.length > 0 && (
            <div>
              <h3 className="mb-2 text-sm font-semibold text-amber-700 dark:text-amber-400">{t('learning.improvementsTitle')}</h3>
              <ul className="flex flex-col gap-1">{improvements.map((s: string) => <li key={s} className="text-xs text-muted-foreground">→ {s}</li>)}</ul>
            </div>
          )}
        </section>
        {analysis.nextStepSuggestion && (
          <section className="rounded-xl bg-primary/[0.06] p-4">
            <h3 className="mb-1 text-sm font-semibold text-primary">{t('learning.nextStepSuggestion')}</h3>
            <p className="text-sm leading-6 text-muted-foreground">{analysis.nextStepSuggestion}</p>
          </section>
        )}
        <Button variant="secondary" className="w-full border-0 shadow-none" onClick={onClose}>{t('learning.backToPack')}</Button>
      </div>
    </main>
  )
}
