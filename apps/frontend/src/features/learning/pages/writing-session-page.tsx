import { showRequestError } from '@/lib/request-feedback'
import { createPortal } from 'react-dom'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { AlertTriangle, ArrowLeft, BadgeCheck, BarChart3, BookOpen, BookText, BookmarkPlus, ChevronDown, ChevronLeft, ChevronRight, ClipboardPenLine, FilePenLine, Info, Languages, Lightbulb, ListMusic, Loader2, MessageCircle, MessageSquareText, PenLine, RotateCcw, Save, Search, Sparkles, TextQuote, Volume2, X } from 'lucide-react'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { Progress } from '@/components/ui/progress'
import { Drawer, DrawerContent, DrawerHeader, DrawerTitle } from '@/components/ui/drawer'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { MobilePageLoading } from '@/components/common/mobile-page-loading'
import { MarkdownRenderer } from '@/components/common/markdown-renderer'
import { MarkdownContent } from '@/features/system/components/markdown-content'
import { cn } from '@/lib/cn'
import { extractCoreUsage } from '@/lib/markdown-utils'
import { useIsMobile } from '@/hooks/use-mobile'
import { DesktopLearningShell, useDesktopAsideSlot } from '@/layout/desktop-learning-shell'
import { useLayoutStore } from '@/stores/layout.store'
import { useLearningStore } from '@/stores/learning.store'
import { PracticeVnDrawer } from '@/features/practice/components/practice-vn-drawer'
import { LearningInsightDialog, type LearningInsightItem } from '@/features/practice/components/learning-insight-dialog'
import { SaveToNotebookDrawer } from '@/features/expression/components/save-to-notebook-drawer'
import { learningContentRepository } from '@/lib/offline'
import { type TrainingTopicItem } from '../api/learning-api'
import { withoutWritingRequirements, WritingTaskCard } from '../components/writing-task-card'
import { WordMeaningInline } from '../components/word-meaning-lines'
import { patternSlotDescription, patternSlotLabel } from '../lib/pattern-slot'
import { useTopicSession, type TopicSessionReviewSnapshot } from '../hooks/use-topic-session'
import { Switch } from '@/components/ui/switch'
import { AssessmentAnswerInput } from '@/features/profile/components/placement-assessment-dialog'
import { resolveFileAssetUrl } from '@/lib/file-asset-reference'
import { useKeyboard } from '@/providers/keyboard-provider'
import { useEffectivePracticeTimer } from '@/hooks/use-effective-practice-timer'
import { useTopicDocument } from '../hooks/use-topic-document'

type WritingPhase = 'prepare' | 'write'

/** 历史练习回看：按 genre 挂载只读练习壳 + Switch，隐藏重试。 */
export function WritingSessionReview({
  topic,
  unitTitle,
  review,
  onClose,
}: {
  topic: TrainingTopicItem
  unitTitle: string
  review: TopicSessionReviewSnapshot
  onClose: () => void
}) {
  const genre = topic.contentConfig?.writing?.genre
  const shared = { topic, unitTitle, onClose, review, hideRetry: true as const }
  if (genre === 'dialogue') return <DialogueEditor {...shared} />
  if (genre === 'translation') return <TranslationEditor {...shared} />
  return <WritingEditor {...shared} />
}

export function WritingSessionPage() {
  const isMobile = useIsMobile()
  if (!isMobile) {
    return (
      <DesktopLearningShell section="learning" asideMode="slot">
        <WritingSessionPageContent />
      </DesktopLearningShell>
    )
  }
  return <WritingSessionPageContent />
}

function WritingSessionPageContent() {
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
  const [phase, setPhase] = useState<WritingPhase>(() => searchParams.get('mode') === 'write' ? 'write' : 'prepare')
  const [writeView, setWriteView] = useState<'editor' | 'analysis'>('editor')
  const [guideOpen, setGuideOpen] = useState(false)

  useEffect(() => {
    if (!unitId || unit?.id === unitId) return
    void fetchUnitDetail(unitId)
  }, [fetchUnitDetail, unit?.id, unitId])

  // 互译题目列表切主题时带 mode=write，保持练习态不退回准备页
  useEffect(() => {
    if (searchParams.get('mode') === 'write') setPhase('write')
  }, [topicId, searchParams])

  // 切题 / 退出练习时回到练习态宽度
  useEffect(() => {
    setWriteView('editor')
  }, [topicId])

  useEffect(() => {
    setImmersiveMode(phase === 'write')
    return () => setImmersiveMode(false)
  }, [phase, setImmersiveMode])

  const enterWrite = useCallback(() => {
    setWriteView('editor')
    setPhase('write')
    setSearchParams((current) => {
      const next = new URLSearchParams(current)
      next.set('mode', 'write')
      return next
    }, { replace: true })
  }, [setSearchParams])

  const exitWrite = useCallback(() => {
    setWriteView('editor')
    setPhase('prepare')
    setSearchParams((current) => {
      const next = new URLSearchParams(current)
      next.delete('mode')
      return next
    }, { replace: true })
  }, [setSearchParams])

  const baseTopic = useMemo(
    () => unit?.trainingTopics.find((item) => item.id === topicId) ?? null,
    [topicId, unit?.trainingTopics],
  )
  const topic = useTopicDocument(baseTopic)
  useEffectivePracticeTimer({
    enabled: Boolean(unitId && topic && unit?.contentMode === 'writing'),
    sourceId: topicId ? `learning-writing:${topicId}` : null,
    scope: 'learning',
    idlePauseMs: 3 * 60_000,
  })

  const isDialogue = useMemo(
    () => topic?.contentConfig?.writing?.genre === 'dialogue',
    [topic?.contentConfig?.writing?.genre],
  )
  const isTranslation = useMemo(
    () => topic?.contentConfig?.writing?.genre === 'translation',
    [topic?.contentConfig?.writing?.genre],
  )

  if (loading && (!unit || unit.id !== unitId)) {
    return <MobilePageLoading rows={5} minHeightClassName="min-h-[100dvh]" />
  }

  if (!unitId || !topic || unit?.contentMode !== 'writing') {
    return (
      <div className="flex min-h-[70dvh] flex-col items-center justify-center gap-4 px-8 text-center">
        <FilePenLine className="size-10 text-muted-foreground/35" />
        <div>
          <p className="font-medium text-foreground">{t('learning.writingNotFound')}</p>
          <p className="mt-1 text-sm text-muted-foreground">{t('learning.backToPackHint')}</p>
        </div>
        <Button variant="secondary" className="border-0 shadow-none" onClick={backToPack}>{t('learning.backToPack')}</Button>
      </div>
    )
  }

  const openGuide = () => setGuideOpen(true)
  const prepare = (
    <WritingPreparePage
      topic={topic}
      unitTitle={unit.title}
      onBack={backToPack}
      onOpenGuide={openGuide}
      onStart={enterWrite}
    />
  )
  const editorProps = {
    topic,
    unitTitle: unit.title,
    onClose: exitWrite,
    onOpenGuide: openGuide,
    onViewModeChange: setWriteView,
  }
  const translationProps = {
    ...editorProps,
    unitId: unitId!,
    unitTopics: unit.trainingTopics,
  }

  // 移动端 / iPad：保持原全屏层，不走桌面壳与 Dialog
  if (isMobile) {
    return (
      <>
        {phase === 'prepare' ? prepare : isDialogue ? (
          <DialogueEditor key={topic.id} {...editorProps} />
        ) : isTranslation ? (
          <TranslationEditor key={topic.id} {...translationProps} />
        ) : (
          <WritingEditor key={topic.id} {...editorProps} />
        )}
        <WritingGuide open={guideOpen} onOpenChange={setGuideOpen} topic={topic} unitId={unitId} />
      </>
    )
  }

  const desktopEditor = isDialogue
    ? <DialogueEditor key={topic.id} {...editorProps} embedded />
    : isTranslation
      ? <TranslationEditor key={topic.id} {...translationProps} embedded />
      : <WritingEditor key={topic.id} {...editorProps} embedded />

  const analysisOpen = writeView === 'analysis'

  return (
    <>
      {prepare}
      <Dialog open={phase === 'write'} onOpenChange={(open) => { if (!open) exitWrite() }}>
        <DialogContent
          className={cn(
            'app-surface drawer-surface left-0 top-0 !z-[10000] flex h-[100dvh] w-screen max-w-none translate-x-0 translate-y-0 flex-col gap-0 overflow-hidden rounded-none p-0 md:left-[50%] md:top-[50%] md:translate-x-[-50%] md:translate-y-[-50%] md:rounded-2xl [&>button]:hidden',
            // 练习保持原宽度；评分结果加宽以便左右布局
            analysisOpen
              ? 'md:h-[min(84vh,780px)] md:max-w-4xl'
              : 'md:h-[min(76vh,680px)] md:max-w-3xl',
          )}
        >
          <DialogTitle className="sr-only">{topic.title}</DialogTitle>
          <DialogDescription className="sr-only">{t('learning.writingPractice')}</DialogDescription>
          {desktopEditor}
        </DialogContent>
      </Dialog>
      <WritingGuide open={guideOpen} onOpenChange={setGuideOpen} topic={topic} unitId={unitId} />
    </>
  )
}

function WritingPreparePage({
  topic,
  unitTitle,
  onBack,
  onOpenGuide,
  onStart,
}: {
  topic: TrainingTopicItem
  unitTitle: string
  onBack: () => void
  onOpenGuide: () => void
  onStart: () => void
}) {
  const { t } = useTranslation()
  const isMobile = useIsMobile()
  const asideSlot = useDesktopAsideSlot()
  const config = topic.contentConfig?.writing ?? {}
  const requirements: string[] = config.requirements ?? []
  const hasDraft = Boolean(String(topic.latestSubmission?.response?.text ?? '').trim())
  const visibleVocabularies = topic.vocabularies ?? []
  const visibleChunks = topic.activeChunks ?? []
  const visiblePatterns = topic.sentencePatterns ?? []
  const [insightOpen, setInsightOpen] = useState(false)
  const [insightKind, setInsightKind] = useState<WritingKnowledgeItem['kind']>('vocab')
  const [insightIndex, setInsightIndex] = useState(0)
  const [saveDrawerOpen, setSaveDrawerOpen] = useState(false)
  const [pendingSave, setPendingSave] = useState<WritingKnowledgeItem | null>(null)
  const [collectedTexts, setCollectedTexts] = useState<Set<string>>(new Set())

  useEffect(() => {
    let cancelled = false
    void Promise.all([
      learningContentRepository.listExpressionTexts('word'),
      learningContentRepository.listExpressionTexts('chunk'),
      learningContentRepository.listExpressionTexts('pattern'),
    ]).then((groups) => {
      if (!cancelled) setCollectedTexts(new Set(groups.flat()))
    })
    return () => { cancelled = true }
  }, [])

  const insightItems = useMemo<Record<WritingKnowledgeItem['kind'], LearningInsightItem[]>>(() => ({
    vocab: visibleVocabularies.map((item) => ({ ...item, kind: 'word' as const, sceneName: unitTitle })),
    chunk: visibleChunks.map((item) => ({ ...item, kind: 'chunk' as const, sceneName: unitTitle })),
    pattern: visiblePatterns.map((item, index) => ({
      ...item,
      id: item.id ?? `pattern-${index}`,
      kind: 'pattern' as const,
      sceneName: unitTitle,
    })),
  }), [unitTitle, visibleChunks, visiblePatterns, visibleVocabularies])

  const openInsight = (item: WritingKnowledgeItem) => {
    const items = insightItems[item.kind]
    setInsightKind(item.kind)
    setInsightIndex(Math.max(0, items.findIndex((candidate) => candidate.id === item.id)))
    setInsightOpen(true)
  }

  const requestSave = (item: WritingKnowledgeItem) => {
    setPendingSave(item)
    setSaveDrawerOpen(true)
  }

  const savePendingToNotebooks = async (notebookIds: string[]) => {
    if (!pendingSave) return
    const isVocab = pendingSave.kind === 'vocab'
    const text = isVocab ? pendingSave.word : pendingSave.kind === 'chunk' ? pendingSave.text : pendingSave.pattern
    await learningContentRepository.saveExpressionEntryAndSync({
      kind: isVocab ? 'word' : pendingSave.kind,
      text,
      meaning: pendingSave.meaning,
      sceneName: unitTitle,
      contentSnapshot: pendingSave,
      sourceType: isVocab ? 'vocabulary' : pendingSave.kind === 'chunk' ? 'chunk' : 'sentence_pattern',
      sourceId: pendingSave.id,
      notebookIds,
    })
    setCollectedTexts((current) => new Set([...current, text]))
    setPendingSave(null)
    toast.success(t('learning.addedToLibrary'))
  }

  const prepRail = (
    <section className={cn(!isMobile && 'flex h-full min-h-0 flex-col')}>
      <div className={cn('mb-3 flex items-end justify-between gap-3 px-1', !isMobile && 'shrink-0')}>
        <div>
          <h2 className="text-base font-semibold text-foreground">{t('learning.writingPrep')}</h2>
          <p className="mt-0.5 text-xs text-muted-foreground">{t('learning.writingPrepHint')}</p>
        </div>
        <Badge variant="secondary" className="rounded-full border-0 text-[11px] shadow-none">
          {t('learning.supportCount', { count: visibleVocabularies.length + visibleChunks.length + visiblePatterns.length })}
        </Badge>
      </div>

      <div className={cn(!isMobile && 'min-h-0 flex-1 overflow-y-auto overscroll-contain scrollbar-hide')}>
        <Tabs defaultValue={visibleVocabularies.length > 0 ? 'vocab' : visibleChunks.length > 0 ? 'chunk' : 'pattern'} className="w-full" data-mobile-route-swipe>
          <TabsList className="grid h-10 w-full grid-cols-3 rounded-lg bg-muted/70 p-1">
            <TabsTrigger value="vocab" className="rounded-md text-xs">
              {t('learning.vocab')} {visibleVocabularies.length}
            </TabsTrigger>
            <TabsTrigger value="chunk" className="rounded-md text-xs">
              {t('learning.coreChunks')} {visibleChunks.length}
            </TabsTrigger>
            <TabsTrigger value="pattern" className="rounded-md text-xs">
              {t('learning.patterns')} {visiblePatterns.length}
            </TabsTrigger>
          </TabsList>
          <TabsContent value="vocab" className="mt-3" data-mobile-gesture-allow>
            <WritingKnowledgeList
              items={visibleVocabularies.map((item) => ({ ...item, kind: 'vocab' as const, title: item.word, subtitle: item.meaning }))}
              emptyText={t('learning.noTopicVocab')}
              collectedTexts={collectedTexts}
              onInspect={openInsight}
              onCollect={requestSave}
            />
          </TabsContent>
          <TabsContent value="chunk" className="mt-3" data-mobile-gesture-allow>
            <WritingKnowledgeList
              items={visibleChunks.map((item) => ({ ...item, kind: 'chunk' as const, title: item.text, subtitle: item.meaning }))}
              emptyText={t('learning.noTopicChunks')}
              collectedTexts={collectedTexts}
              onInspect={openInsight}
              onCollect={requestSave}
            />
          </TabsContent>
          <TabsContent value="pattern" className="mt-3" data-mobile-gesture-allow>
            <WritingKnowledgeList
              items={visiblePatterns.map((item, index) => ({ ...item, kind: 'pattern' as const, id: item.id ?? `pattern-${index}`, title: item.pattern, subtitle: item.meaning }))}
              emptyText={t('learning.noTopicPatterns')}
              collectedTexts={collectedTexts}
              onInspect={openInsight}
              onCollect={requestSave}
            />
          </TabsContent>
        </Tabs>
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
      <header className={cn('mb-4 flex min-h-10 items-center gap-3', !isMobile ? 'shrink-0' : 'md:hidden')}>
        <button
          type="button"
          onClick={onBack}
          className="flex size-10 shrink-0 items-center justify-center rounded-full bg-muted text-foreground"
          aria-label={t('learning.backToPack')}
        >
          <ArrowLeft className="size-4" />
        </button>
        <div className="flex min-h-10 min-w-0 flex-1 flex-col justify-center">
          <p className="truncate text-xs text-muted-foreground">{unitTitle}</p>
          <h1 className="truncate text-lg font-semibold tracking-tight text-foreground">{topic.title}</h1>
        </div>
        <Badge variant="secondary" className="shrink-0">{topic.difficulty}</Badge>
      </header>
      {isMobile && (
        <header className="mb-4 hidden items-center gap-3 md:flex">
          <Button variant="ghost" size="icon" onClick={onBack}>
            <ArrowLeft className="size-5" />
          </Button>
          <div className="flex-1">
            <p className="text-xs text-muted-foreground">{unitTitle}</p>
            <h1 className="text-lg font-bold text-foreground">{topic.title}</h1>
          </div>
          <Badge variant="secondary">{topic.difficulty}</Badge>
        </header>
      )}

      <div className={cn('space-y-5', !isMobile && 'min-h-0 flex-1 overflow-y-auto overscroll-contain scrollbar-hide')}>
        {(topic.description?.trim() || topic.teachingMarkdown?.trim()) && (
          <section className="rounded-lg bg-muted/30 p-4">
            <div className="mb-3 flex items-center gap-2">
              <Info className="size-4 text-primary" />
              <p className="text-sm font-semibold text-foreground">{t('learning.topicDescription')}</p>
            </div>
            {topic.description?.trim() ? (
              <MarkdownRenderer
                content={topic.description}
                className="text-muted-foreground prose-p:my-0 prose-ul:my-1 prose-ol:my-1"
              />
            ) : (
              <p className="text-sm leading-6 text-muted-foreground">{t('learning.readGuideFirst')}</p>
            )}
            <Button variant="outline-primary" className="mt-4 min-h-11 w-full shadow-none" size="default" onClick={onOpenGuide}>
              <BookOpen className="size-4" />{t('practiceVn.teaching')}
            </Button>
          </section>
        )}

        {isMobile ? prepRail : desktopPrepPortal}

        <WritingTaskCard
          questionMarkdown={config.genre === 'translation' ? undefined : config.questionMarkdown}
          promptEn={topic.promptEn}
          promptZh={topic.promptZh}
          requirements={requirements}
          genre={config.genre}
          hasDraft={hasDraft}
          onStart={onStart}
        />
      </div>
      <LearningInsightDialog
        items={insightItems[insightKind]}
        index={Math.min(insightIndex, Math.max(insightItems[insightKind].length - 1, 0))}
        open={insightOpen}
        onOpenChange={setInsightOpen}
        onIndexChange={setInsightIndex}
      />
      <SaveToNotebookDrawer
        entry={pendingSave ? { kind: pendingSave.kind === 'vocab' ? 'word' : pendingSave.kind, text: pendingSave.kind === 'vocab' ? pendingSave.word : pendingSave.kind === 'chunk' ? pendingSave.text : pendingSave.pattern } : null}
        onRemoved={() => { void Promise.all((['word', 'chunk', 'pattern'] as const).map(kind => learningContentRepository.listExpressionTexts(kind))).then(groups => setCollectedTexts(new Set(groups.flat()))) }}
        open={saveDrawerOpen}
        onOpenChange={setSaveDrawerOpen}
        onSave={savePendingToNotebooks}
      />
    </div>
  )
}

type WritingKnowledgeItem =
  | (NonNullable<TrainingTopicItem['vocabularies']>[number] & { kind: 'vocab'; title: string; subtitle: string })
  | (TrainingTopicItem['activeChunks'][number] & { kind: 'chunk'; title: string; subtitle: string })
  | (NonNullable<TrainingTopicItem['sentencePatterns']>[number] & { kind: 'pattern'; id: string; title: string; subtitle: string })

function WritingKnowledgeList({
  items,
  emptyText,
  collectedTexts,
  onInspect,
  onCollect,
}: {
  items: WritingKnowledgeItem[]
  emptyText: string
  collectedTexts: Set<string>
  onInspect: (item: WritingKnowledgeItem) => void
  onCollect: (item: WritingKnowledgeItem) => void
}) {
  const [expandedId, setExpandedId] = useState<string | null>(null)

  if (items.length === 0) {
    return <p className="rounded-lg bg-muted/25 py-8 text-center text-sm text-muted-foreground">{emptyText}</p>
  }

  return (
    <div className="space-y-2">
      {items.map((item) => (
        <Card key={item.id} className={cn('border-0 bg-muted/30 shadow-none ring-0 transition-colors dark:ring-0', expandedId === item.id && 'bg-primary/[0.06]')}>
          <CardContent className="p-0">
            <button
              type="button"
              className="flex w-full items-center gap-3 p-3 text-left"
              onClick={() => setExpandedId((current) => current === item.id ? null : item.id)}
              aria-expanded={expandedId === item.id}
            >
              <WritingKnowledgeIcon kind={item.kind} />
              <div className="min-w-0 flex-1">
                <div className="flex min-w-0 items-center gap-2">
                  <p className="truncate text-sm font-semibold text-foreground">{item.title}</p>
                  {item.kind === 'vocab' && item.partOfSpeech && <Badge variant="secondary" className="h-5 shrink-0 rounded-full px-2 text-[10px]">{item.partOfSpeech}</Badge>}
                </div>
                <WordMeaningInline meaning={item.subtitle} />
              </div>
              <ChevronRight className={cn('size-4 shrink-0 text-muted-foreground transition-transform', expandedId === item.id && 'rotate-90')} />
            </button>
            {expandedId === item.id && (
              <WritingKnowledgeDetail
                item={item}
                collected={collectedTexts.has(item.kind === 'vocab' ? item.word : item.kind === 'chunk' ? item.text : item.pattern)}
                onInspect={() => onInspect(item)}
                onCollect={() => onCollect(item)}
              />
            )}
          </CardContent>
        </Card>
      ))}
    </div>
  )
}

function WritingKnowledgeIcon({ kind }: { kind: WritingKnowledgeItem['kind'] }) {
  const styles = {
    vocab: 'bg-sky-500/10 text-sky-600 dark:text-sky-400',
    chunk: 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400',
    pattern: 'bg-violet-500/10 text-violet-600 dark:text-violet-400',
  }[kind]
  const Icon = kind === 'vocab' ? BookText : kind === 'chunk' ? MessageSquareText : TextQuote
  return <span className={cn('flex size-9 shrink-0 items-center justify-center rounded-md', styles)}><Icon className="size-4" /></span>
}

function WritingKnowledgeDetail({
  item,
  collected,
  onInspect,
  onCollect,
}: {
  item: WritingKnowledgeItem
  collected: boolean
  onInspect: () => void
  onCollect: () => void
}) {
  if (item.kind === 'pattern') {
    return (
      <div className="px-3 pb-3 pt-2">
        {item.description && (
          <div className="mb-3 line-clamp-3 text-xs leading-5 text-muted-foreground [&_h1]:text-sm [&_h2]:text-xs [&_h3]:text-xs [&_h4]:hidden [&_h5]:hidden [&_h6]:hidden [&_p]:my-0">
            <MarkdownContent content={extractCoreUsage(item.description)} />
          </div>
        )}
        {item.example && (
          <div className="mb-3 rounded-md bg-muted/45 p-2.5">
            <p className="text-xs font-medium leading-5 text-foreground">{item.example}</p>
            {item.topicTitle && <p className="mt-1 text-[11px] leading-4 text-muted-foreground">{item.topicTitle}</p>}
          </div>
        )}
        {item.slots.length > 0 && (
          <div className="mb-3 flex flex-wrap gap-1.5">
            {item.slots.map((slot, index) => <Badge key={index} title={patternSlotDescription(slot)} variant="secondary" className="rounded-full px-2 text-[10px]">{patternSlotLabel(slot)}</Badge>)}
          </div>
        )}
        <WritingKnowledgeActions collected={collected} onInspect={onInspect} onCollect={onCollect} />
      </div>
    )
  }

  const description = item.description?.trim()
  const fallbackUsage = item.kind === 'vocab' ? item.definitionEn?.trim() : null
  const example = item.examples?.[0]

  return (
    <div className="px-3 pb-3 pt-2">
      {description ? (
        <div className="mb-3 line-clamp-3 text-xs leading-5 text-muted-foreground [&_h1]:text-sm [&_h2]:text-xs [&_h3]:text-xs [&_h4]:hidden [&_h5]:hidden [&_h6]:hidden [&_p]:my-0">
          <MarkdownContent content={extractCoreUsage(description)} />
        </div>
      ) : fallbackUsage ? (
        <p className="mb-3 text-xs leading-5 text-muted-foreground">{fallbackUsage}</p>
      ) : null}
      {example && (
        <div className="mb-3 rounded-md bg-muted/45 p-2.5">
          <p className="text-xs font-medium leading-5 text-foreground">{example.en}</p>
          {example.zh && <p className="mt-1 text-[11px] leading-4 text-muted-foreground">{example.zh}</p>}
          {example.note && <p className="mt-1 text-[11px] leading-4 text-muted-foreground">{example.note}</p>}
        </div>
      )}
      <WritingKnowledgeActions collected={collected} onInspect={onInspect} onCollect={onCollect} />
    </div>
  )
}

function WritingKnowledgeActions({
  collected,
  onInspect,
  onCollect,
}: {
  collected: boolean
  onInspect: () => void
  onCollect: () => void
}) {
  const { t } = useTranslation()
  return (
    <div className="flex gap-2">
      <Button size="sm" variant="secondary" className="h-8 flex-1 gap-1.5 border-0 text-xs shadow-none" onClick={onInspect}>
        <Search className="size-3.5" /> {t('learning.view')}
      </Button>
      <Button size="sm" variant={collected ? 'secondary' : 'default'} className="h-8 flex-1 gap-1.5 text-xs" onClick={onCollect}>
        <BookmarkPlus className="size-3.5" /> {collected ? t('learning.alreadyAdded') : t('learning.addToLibrary')}
      </Button>
    </div>
  )
}

/**
 * textarea 没有可靠的原生 caret 屏幕坐标 API，只能用镜像 div 量一次位置。
 * 这不是「画假光标」，只是测量；真光标仍是系统的。
 * 性能：debounce 300ms + 仅 focus/click 触发，单次离屏 DOM 测量后立即移除。
 */
const TEXTAREA_CARET_MIRROR_PROPS = [
  'direction', 'boxSizing', 'width',
  'borderTopWidth', 'borderRightWidth', 'borderBottomWidth', 'borderLeftWidth', 'borderStyle',
  'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft',
  'fontStyle', 'fontVariant', 'fontWeight', 'fontStretch', 'fontSize', 'fontSizeAdjust',
  'lineHeight', 'fontFamily', 'textAlign', 'textTransform', 'textIndent',
  'textDecoration', 'letterSpacing', 'wordSpacing', 'tabSize', 'MozTabSize',
  'whiteSpace', 'wordBreak', 'overflowWrap',
] as const

function getTextareaCaretCoordinates(textarea: HTMLTextAreaElement, position: number) {
  const computed = window.getComputedStyle(textarea)
  const mirror = document.createElement('div')
  mirror.setAttribute('aria-hidden', 'true')
  const style = mirror.style
  style.position = 'absolute'
  style.visibility = 'hidden'
  style.overflow = 'hidden'
  style.top = '0'
  style.left = '-9999px'
  for (const prop of TEXTAREA_CARET_MIRROR_PROPS) {
    style[prop as any] = (computed as any)[prop]
  }
  // 宽度对齐可视内容区；高度必须 auto，否则长文测量会被裁切导致 top 偏小、越滚越高。
  style.width = `${textarea.clientWidth}px`
  style.height = 'auto'
  style.whiteSpace = 'pre-wrap'
  style.overflowWrap = 'break-word'

  mirror.textContent = textarea.value.slice(0, position)
  const marker = document.createElement('span')
  marker.textContent = '|'
  mirror.appendChild(marker)
  document.body.appendChild(mirror)

  const top = marker.offsetTop + (Number.parseFloat(computed.borderTopWidth) || 0)
  const height = marker.offsetHeight || Number.parseFloat(computed.fontSize) || 17
  document.body.removeChild(mirror)
  return { top, height }
}

function resolveWritingTextarea(target: HTMLElement | null) {
  if (!target) return null
  if (target instanceof HTMLTextAreaElement) return target
  return target.querySelector('textarea')
}

let writingCaretScrollTimer: number | undefined

/**
 * 键盘就绪后把光标行滚进安全区。
 * 普通写作必须让 textarea 自己滚（定高 + overflow），不能靠外层被长文撑开，
 * 否则光标已在「盒子」里会早退，表现为点底部无反应。
 */
function scheduleWritingInputSafeScroll(
  target: HTMLElement | null,
  scrollRegionSelector = '[data-writing-scroll-region]',
) {
  window.clearTimeout(writingCaretScrollTimer)

  const run = (attempt: number) => {
    const textarea = resolveWritingTextarea(target)
    const anchor = textarea ?? target
    const scrollRegion = anchor?.closest<HTMLElement>(scrollRegionSelector)
    if (!anchor || !scrollRegion) return

    const keyboardHeight =
      Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--keyboard-height')) || 0
    // 键盘已打开但高度尚未写入时再等一轮，避免按 0 高度误判「已在安全区」。
    if (document.body.dataset.keyboardOpen === 'true' && keyboardHeight < 1 && attempt < 2) {
      writingCaretScrollTimer = window.setTimeout(() => run(attempt + 1), 180)
      return
    }

    const regionRect = scrollRegion.getBoundingClientRect()
    const safeBottom = Math.min(regionRect.bottom, window.innerHeight - keyboardHeight) - 12
    const safeTop = regionRect.top + 12

    if (textarea) {
      const caret = getTextareaCaretCoordinates(textarea, textarea.selectionEnd)
      const textareaRect = textarea.getBoundingClientRect()
      const caretInViewTop = caret.top - textarea.scrollTop
      const caretScreenTop = textareaRect.top + caretInViewTop
      const caretScreenBottom = caretScreenTop + caret.height
      const maxInner = Math.max(0, textarea.scrollHeight - textarea.clientHeight)

      // textarea 可视底边还要被键盘裁切
      const clippedBottomInView = Math.min(textarea.clientHeight, safeBottom - textareaRect.top) - 8
      const clippedTopInView = Math.max(0, safeTop - textareaRect.top) + 8

      const outOfScreen = caretScreenBottom > safeBottom + 1 || caretScreenTop < safeTop - 1
      const outOfTextareaBand =
        maxInner > 0 && (caretInViewTop > clippedBottomInView || caretInViewTop < clippedTopInView)

      if (!outOfScreen && !outOfTextareaBand) return

      // 直接按内容坐标对齐：把光标行放到裁切可视区中部偏下，比累加 delta 更稳。
      if (maxInner > 0) {
        const avail = Math.max(caret.height + 24, clippedBottomInView - clippedTopInView)
        const targetInView = clippedTopInView + Math.min(avail * 0.62, avail - caret.height - 8)
        textarea.scrollTop = Math.max(0, Math.min(maxInner, caret.top - targetInView))
        return
      }

      // 外层兜底（短气泡 / 尚未定高时）
      if (caretScreenBottom > safeBottom) {
        scrollRegion.scrollBy({ top: caretScreenBottom - safeBottom, behavior: 'auto' })
      } else if (caretScreenTop < safeTop) {
        scrollRegion.scrollBy({ top: caretScreenTop - safeTop, behavior: 'auto' })
      }
      return
    }

    const targetRect = anchor.getBoundingClientRect()
    if (targetRect.bottom > safeBottom) {
      scrollRegion.scrollBy({ top: targetRect.bottom - safeBottom, behavior: 'auto' })
    }
  }

  writingCaretScrollTimer = window.setTimeout(() => run(0), 320)
}

function WritingEditor({
  topic,
  unitTitle,
  onClose,
  onOpenGuide,
  onViewModeChange,
  review,
  hideRetry = false,
  embedded = false,
}: {
  topic: TrainingTopicItem
  unitTitle: string
  onClose: () => void
  onOpenGuide?: () => void
  onViewModeChange?: (view: 'editor' | 'analysis') => void
  review?: TopicSessionReviewSnapshot
  hideRetry?: boolean
  /** 桌面 Dialog 内嵌：填满容器，不用 fixed 全屏壳 */
  embedded?: boolean
}) {
  const { t } = useTranslation()
  const config = topic.contentConfig?.writing ?? {}
  const editorPrompt = withoutWritingRequirements(String(config.questionMarkdown ?? ''))
  const requirements: string[] = config.requirements ?? []
  const [text, setText] = useState('')
  const [view, setView] = useState<'editor' | 'analysis'>(review ? 'analysis' : 'editor')
  const [taskOpen, setTaskOpen] = useState(false)
  const [supportOpen, setSupportOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const wordCount = text.trim() ? text.trim().split(/\s+/).length : 0
  const restore = useCallback((response: Record<string, unknown>) => setText(String(response.text ?? '')), [])
  const session = useTopicSession(topic.id, restore, { review })
  const response = useMemo(() => ({ text }), [text])

  useEffect(() => {
    if (session.readOnly) setView('analysis')
  }, [session.readOnly])

  useEffect(() => {
    onViewModeChange?.(view)
  }, [onViewModeChange, view])

  useEffect(() => {
    if (!session.sessionId || session.readOnly) return
    const timer = window.setTimeout(() => { void session.saveDraft(response) }, 600)
    return () => window.clearTimeout(timer)
  }, [response, session])

  const save = async (submit = false) => {
    setSaving(true)
    try {
      if (submit) {
        const result = await session.submit(response)
        setView('analysis')
        if (result.error) toast.error(t('learning.aiReviewPending'))
        else toast.success(t('learning.aiEvaluationDone'))
      } else {
        await session.saveDraft(response)
        toast.success(t('learning.draftSaved'))
      }
    } catch (error: any) { showRequestError(error, t('learning.saveFailed')) } finally { setSaving(false) }
  }

  // focus 时 selection 可能未落到点击处，兼听 click；不听 select，避免打字时反复测量滚动。
  const scheduleCaretScroll = () => {
    scheduleWritingInputSafeScroll(textareaRef.current)
  }

  return (
    <div
      {...(!embedded ? { 'data-keyboard-overlay': 'writing' as const } : {})}
      data-writing-compose
      className={cn(
        'app-surface drawer-surface flex flex-col overflow-hidden',
        embedded ? 'h-full min-h-0 w-full' : 'fixed inset-0 z-[10000] h-[100dvh] w-screen pt-safe',
      )}
    >
      <header data-writing-compose-header className="shrink-0 px-4 pb-2.5 pt-3 sm:px-6 sm:pt-4">
        <div className="mx-auto flex w-full max-w-3xl min-w-0 items-center gap-3">
          <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary"><FilePenLine className="size-4" /></span>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <Badge variant="secondary" className="h-5 px-1.5 text-[10px]">{t('learning.writingPractice')}</Badge>
              <span data-writing-compose-meta className="truncate text-[11px] text-muted-foreground">{topic.difficulty}</span>
            </div>
            <h1 className="truncate text-base font-bold leading-snug text-foreground">{topic.title}</h1>
            <p data-writing-compose-meta className="truncate text-[11px] text-muted-foreground">{unitTitle}</p>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {session.readOnly && <WritingReviewControls view={view} onViewChange={setView} hideRetry={hideRetry} onRetry={() => void session.startNewAttempt().then(() => { setText(''); setView('editor') })} />}
            <Button type="button" variant="ghost" size="icon-sm" onClick={() => setTaskOpen(true)} aria-label={t('learning.writingTaskTitle')} title={t('learning.writingTaskTitle')}>
              <FilePenLine className="size-4" />
            </Button>
            {onOpenGuide && (
              <Button type="button" variant="ghost" size="icon-sm" onClick={onOpenGuide} aria-label={t('learning.guide')} title={t('learning.guide')}>
                <BookOpen className="size-4" />
              </Button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="flex size-8 shrink-0 items-center justify-center rounded-full bg-background/60 text-muted-foreground transition-colors hover:bg-background hover:text-foreground"
              aria-label={t('learning.exitEdit')}
            >
              <X className="size-4" />
            </button>
          </div>
        </div>
      </header>

      {session.readOnly && view === 'analysis' ? (
        <main className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
          <div className={cn(
            'mx-auto w-full px-4 py-5',
            embedded ? 'max-w-none px-6 pb-6' : 'max-w-2xl pb-[calc(2rem+env(safe-area-inset-bottom,0px))]',
          )}>
            <WritingAnalysisPanel analysis={session.analysis} error={session.analysisError} onRetry={hideRetry ? undefined : session.retryAnalysis} />
          </div>
        </main>
      ) : (
      // 定高 flex 链 + textarea 内滚（与互译一致）。若 min-h-full 被长文撑开，外层滚、内层 maxInner=0，底部点击会早退无反应。
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden" data-writing-scroll-region>
        <div className="mx-auto flex min-h-0 w-full max-w-3xl flex-1 flex-col px-5 pb-4 pt-5 sm:px-8 sm:pt-7">
          {(config.referenceExplanation || config.referenceAnswer) && <button type="button" onClick={() => setSupportOpen(true)} className="mt-3 w-fit shrink-0 text-xs font-medium text-primary transition-opacity hover:opacity-70">{t('learning.seeWritingSupport')}</button>}

          <div className="flex min-h-0 flex-1 flex-col pt-3" data-writing-editor>
            <textarea
              ref={textareaRef}
              data-writing-caret-scroll
              value={text}
              onChange={(event) => setText(event.target.value)}
              readOnly={session.readOnly}
              onFocus={scheduleCaretScroll}
              onClick={scheduleCaretScroll}
              className="m-0 min-h-0 w-full flex-1 resize-none overflow-y-auto overscroll-contain appearance-none rounded-none border-0 bg-transparent p-0 text-[17px] leading-8 text-foreground shadow-none outline-none ring-0 placeholder:text-muted-foreground/45 focus:border-0 focus:outline-none focus:ring-0"
              placeholder={t('learning.writingPlaceholder')}
              autoCapitalize="sentences"
              autoCorrect="on"
              spellCheck
            />
          </div>
        </div>
      </div>
      )}

      <footer className="shrink-0 bg-muted/10 px-4 py-3 backdrop-blur-xl pb-safe" data-writing-footer>
        <div className="mx-auto flex max-w-3xl items-center gap-3">
          <div className="min-w-0 flex-1">
            <p data-writing-footer-meta className="truncate text-xs text-muted-foreground">{({ message: t('learning.genreMessage'), journal: t('learning.genreJournal'), email: t('learning.genreEmail'), paragraph: t('learning.genreParagraph'), essay: t('learning.genreEssay'), dialogue: t('learning.genreDialogue'), translation: t('learning.genreTranslation') } as Record<string, string>)[config.genre ?? ''] || config.genre || t('learning.freeWriting')}</p>
            <p data-writing-footer-count className={cn('mt-0.5 text-xs tabular-nums text-muted-foreground', config.minWords && wordCount < config.minWords && 'text-amber-600')}>
              {config.minWords
                ? t('learning.wordCountWithTarget', { count: wordCount, min: config.minWords, max: config.maxWords ?? '∞' })
                : t('learning.wordCount', { count: wordCount })}
            </p>
          </div>
          <Button variant="ghost" size="sm" onClick={() => save(false)} disabled={saving || session.readOnly || !text.trim() || !session.ready} className="shrink-0 gap-1.5" aria-label={t('learning.save')}>
            <Save className="size-4" /><span data-writing-footer-label>{t('learning.save')}</span>
          </Button>
          <Button size="sm" onClick={() => save(true)} disabled={saving || session.readOnly || !text.trim() || !session.sessionId} className="shrink-0 gap-1.5 rounded-full px-4" aria-label={t('learning.submitFeedback')}>
            {saving ? <Loader2 className="size-4 animate-spin" /> : <Sparkles className="size-4" />}<span data-writing-footer-label>{t('learning.submitFeedback')}</span>
          </Button>
        </div>
      </footer>
      <WritingSupportDrawer open={supportOpen} onOpenChange={setSupportOpen} explanation={String(config.referenceExplanation ?? '')} referenceAnswer={String(config.referenceAnswer ?? '')} hasAttempt={wordCount >= 3} />
      <Drawer open={taskOpen} onOpenChange={setTaskOpen}>
        <DrawerContent className="max-h-[82dvh] rounded-t-[28px] border-0 bg-background !z-[10001]" overlayClassName="!z-[10001]">
          <DrawerHeader className="px-5 pb-2 pt-5"><DrawerTitle>{t('learning.writingTaskTitle')}</DrawerTitle></DrawerHeader>
          <div className="min-h-0 overflow-y-auto overscroll-contain px-5 pb-[calc(1.5rem+env(safe-area-inset-bottom,0px))]">
            <MarkdownRenderer content={editorPrompt} className="text-[15px] leading-7 prose-headings:mb-3 prose-headings:mt-5 prose-headings:text-foreground prose-p:my-3 prose-p:leading-7 prose-li:my-1 prose-img:my-4 prose-img:w-full prose-img:object-contain" />
            {requirements.length > 0 && <section className="mt-6 border-t border-border/60 pt-5"><h3 className="text-lg font-semibold leading-7 text-foreground">{t('learning.writingRequirements')}</h3><div className="mt-3 space-y-2">{requirements.map((item, index) => <div key={item} className="flex items-center gap-3 rounded-lg bg-muted/30 p-3"><span className="flex size-9 shrink-0 items-center justify-center rounded-md bg-emerald-500/10 text-emerald-600 dark:text-emerald-400"><ClipboardPenLine className="size-4" /></span><div className="min-w-0 flex-1"><p className="text-[11px] text-muted-foreground">{t('learning.requirementNumber', { number: index + 1 })}</p><p className="mt-0.5 text-[15px] leading-7 text-foreground/85">{item}</p></div></div>)}</div></section>}
          </div>
        </DrawerContent>
      </Drawer>
    </div>
  )
}

// ─── Translation Editor ───────────────────────────────────

type TranslationSegment = { id: string; source: string; reference?: string; hint?: string; referenceExplanation?: string }

/** 互译一题一主题：列表展示原文句子，便于在同包主题间快切 */
function translationTopicLabel(item: TrainingTopicItem) {
  const writing = item.contentConfig?.writing ?? {}
  const segments = Array.isArray(writing.segments) ? writing.segments : []
  const firstSource = String(segments[0]?.source ?? '').trim()
  if (firstSource) return firstSource
  const sourceText = String(writing.sourceText ?? '').trim()
  if (sourceText) return sourceText
  return item.title
}

function isWritingTopicDone(item: TrainingTopicItem) {
  const status = item.latestSubmission?.status
  return status === 'reviewed' || status === 'completed' || status === 'submitted'
}

function TranslationEditor({
  topic,
  unitTitle,
  onClose,
  onOpenGuide,
  onViewModeChange,
  review,
  hideRetry = false,
  embedded = false,
  unitId,
  unitTopics = [],
}: {
  topic: TrainingTopicItem
  unitTitle: string
  onClose: () => void
  onOpenGuide?: () => void
  onViewModeChange?: (view: 'editor' | 'analysis') => void
  review?: TopicSessionReviewSnapshot
  hideRetry?: boolean
  embedded?: boolean
  unitId?: string
  unitTopics?: TrainingTopicItem[]
}) {
  const { t } = useTranslation()
  const isMobile = useIsMobile()
  const navigate = useNavigate()
  const config = topic.contentConfig?.writing ?? {}
  const direction = config.direction === 'en_to_zh' ? 'en_to_zh' : 'zh_to_en'
  const scope = config.scope === 'article' ? 'article' : 'sentence'
  // 练习态：同包其他互译主题（一题一主题）；回看多段文时仍用段落列表
  const topicPlaylist = useMemo(() => {
    if (review || !unitId) return []
    const translations = unitTopics.filter((item) => item.contentConfig?.writing?.genre === 'translation')
    return translations.length > 0 ? translations : unitTopics
  }, [review, unitId, unitTopics])
  const useTopicPlaylist = topicPlaylist.length > 0
  const listTitle = useTopicPlaylist
    ? t('todayTask.questionList')
    : scope === 'article' ? t('learning.segmentList') : t('learning.sentenceList')
  const segments: TranslationSegment[] = useMemo(() => {
    const configured = Array.isArray(config.segments) ? config.segments : []
    if (configured.length) return configured.map((segment: any, index: number) => ({ id: String(segment.id || `s${index + 1}`), source: String(segment.source ?? ''), reference: String(segment.reference ?? ''), hint: String(segment.hint ?? ''), referenceExplanation: String(segment.referenceExplanation ?? '') }))
    const source = String(config.sourceText ?? '').trim()
    return source ? [{ id: 's1', source, reference: '', hint: '', referenceExplanation: '' }] : []
  }, [config.segments, config.sourceText])
  const [answers, setAnswers] = useState<Record<string, string>>({})
  const [recordedAudios, setRecordedAudios] = useState<Record<string, string>>({})
  const recordedAudiosRef = useRef<Record<string, string>>({})
  const [activeIndex, setActiveIndex] = useState(0)
  const [hintOpen, setHintOpen] = useState(false)
  const [supportOpen, setSupportOpen] = useState(false)
  const [listOpen, setListOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  const [view, setView] = useState<'editor' | 'analysis'>(review ? 'analysis' : 'editor')
  const translationInputRef = useRef<HTMLTextAreaElement>(null)
  const restore = useCallback((saved: Record<string, unknown>) => {
    const values = saved.answers
    if (!Array.isArray(values)) {
      setAnswers({})
      setRecordedAudios({})
      setActiveIndex(0)
      return
    }
    setAnswers(Object.fromEntries(values.map((item: any) => [String(item.segmentId), String(item.text ?? '')])))
    setRecordedAudios(Object.fromEntries(
      values
        .filter((item: any) => typeof item?.audioUrl === 'string' && item.audioUrl)
        .map((item: any) => [String(item.segmentId), item.audioUrl]),
    ))
    setActiveIndex(0)
  }, [])
  const session = useTopicSession(topic.id, restore, { review })

  useEffect(() => {
    if (session.readOnly) setView('analysis')
  }, [session.readOnly])

  useEffect(() => {
    onViewModeChange?.(view)
  }, [onViewModeChange, view])

  const answeredCount = segments.filter((segment) => (answers[segment.id] ?? '').trim()).length
  const active = segments[Math.min(activeIndex, Math.max(segments.length - 1, 0))]
  const response = useMemo(() => ({ direction, scope, answers: segments.map((segment) => ({
    segmentId: segment.id,
    text: answers[segment.id] ?? '',
    audioUrl: recordedAudios[segment.id] ?? null,
  })) }), [answers, direction, recordedAudios, scope, segments])
  useEffect(() => {
    if (!session.sessionId || session.readOnly || !answeredCount) return
    const timer = window.setTimeout(() => { void session.saveDraft(response) }, 600)
    return () => window.clearTimeout(timer)
  }, [answeredCount, response, session])
  const save = async (submit = false) => {
    if (!submit && !answeredCount) return
    setSaving(true)
    try {
      if (!submit) {
        await session.saveDraft(response)
        toast.success(t('learning.draftSaved'))
        return
      }
      const result = await session.submit(response)
      if (result.error) toast.error(t('learning.aiReviewPending'))
      else toast.success(t('learning.aiEvaluationDone'))
    } catch (error: any) {
      showRequestError(error, t('learning.saveFailed'))
    } finally {
      setSaving(false)
    }
  }

  const selectSegment = (index: number) => {
    setActiveIndex(index)
    setHintOpen(false)
    setListOpen(false)
  }

  const selectTopic = (nextTopicId: string) => {
    if (!unitId || nextTopicId === topic.id) {
      setListOpen(false)
      return
    }
    setListOpen(false)
    navigate(`/learning/writing/${nextTopicId}?unitId=${unitId}&mode=write`, { replace: true })
  }

  const playlistIndex = useMemo(
    () => topicPlaylist.findIndex((item) => item.id === topic.id),
    [topic.id, topicPlaylist],
  )
  const nextPlaylistTopic = useMemo(() => {
    if (!useTopicPlaylist || playlistIndex < 0) return null
    return topicPlaylist[playlistIndex + 1] ?? null
  }, [playlistIndex, topicPlaylist, useTopicPlaylist])

  const setSegmentRecording = useCallback((segmentId: string, url: string | null) => {
    setRecordedAudios((current) => {
      const previous = current[segmentId]
      if (previous?.startsWith('blob:') && previous !== url) URL.revokeObjectURL(previous)
      if (!url) {
        const { [segmentId]: _, ...remaining } = current
        return remaining
      }
      return { ...current, [segmentId]: url }
    })
  }, [])

  useEffect(() => {
    recordedAudiosRef.current = recordedAudios
  }, [recordedAudios])

  useEffect(() => () => {
    Object.values(recordedAudiosRef.current).forEach((url) => {
      if (url.startsWith('blob:')) URL.revokeObjectURL(url)
    })
  }, [])

  // CSS 负责缩壳与分区；长译文按光标滚进安全区（兼听 click；不听 select，避免打字抖动）。
  const scheduleTranslationCaretScroll = () => {
    scheduleWritingInputSafeScroll(translationInputRef.current, '[data-writing-translation-answer-scroll]')
  }

  const sourceLanguage = direction === 'zh_to_en' ? t('learning.sourceZh') : t('learning.sourceEn')
  const answerLanguage = direction === 'zh_to_en' ? t('learning.answerWriteEn') : t('learning.answerWriteZh')

  return (
    <div
      {...(!embedded ? { 'data-keyboard-overlay': 'writing' as const } : {})}
      data-writing-translation
      className={cn(
        'app-surface drawer-surface flex flex-col overflow-hidden',
        embedded ? 'h-full min-h-0 w-full' : 'fixed inset-0 z-[10000] h-[100dvh] w-screen pt-safe',
      )}
    >
      <header data-writing-translation-header className="shrink-0 px-4 pb-2.5 pt-3 sm:px-6 sm:pt-4">
        <div className={cn('mx-auto flex items-center gap-3', !isMobile ? 'max-w-none' : 'max-w-3xl')}>
          <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary"><Languages className="size-4" /></span>
          <div className="min-w-0 flex-1"><div className="flex items-center gap-2"><Badge variant="secondary" className="h-5 px-1.5 text-[10px]">{direction === 'zh_to_en' ? t('learning.zhToEnBadge') : t('learning.enToZhBadge')}</Badge><span data-writing-translation-meta className="truncate text-[11px] text-muted-foreground">{topic.difficulty}</span></div><h1 className="truncate text-base font-bold leading-snug text-foreground">{config.sourceTitle || topic.title}</h1><p data-writing-translation-meta className="truncate text-[11px] text-muted-foreground">{unitTitle}</p></div>
          <div className="flex shrink-0 items-center gap-1">
            {session.readOnly && <WritingReviewControls view={view} onViewChange={setView} hideRetry={hideRetry} onRetry={() => void session.startNewAttempt().then(() => { setAnswers({}); setRecordedAudios({}); setActiveIndex(0); setView('editor') })} />}
            {nextPlaylistTopic && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-8 gap-1 px-2.5 text-primary"
                onClick={() => selectTopic(nextPlaylistTopic.id)}
                aria-label={t('learning.nextQuestion')}
                title={t('learning.nextQuestion')}
              >
                {t('learning.nextQuestion')}
                <ChevronRight className="size-4" />
              </Button>
            )}
            {onOpenGuide && <Button type="button" variant="ghost" size="icon-sm" onClick={onOpenGuide} aria-label={t('learning.viewGuide')} title={t('learning.viewGuide')}><BookOpen className="size-4" /></Button>}
            <button type="button" onClick={onClose} className="flex size-7 shrink-0 items-center justify-center rounded-full bg-background/60 text-muted-foreground" aria-label={t('learning.exitTranslation')}><X className="size-3.5" /></button>
          </div>
        </div>
      </header>

      {session.readOnly && view === 'analysis' ? (
        <main className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
          <div className={cn(
            'mx-auto w-full px-4 py-5',
            isMobile ? 'max-w-3xl pb-safe' : 'max-w-none px-6 pb-6',
          )}>
            <WritingAnalysisPanel
              analysis={session.analysis}
              error={session.analysisError}
              onRetry={hideRetry ? undefined : session.retryAnalysis}
              onNext={nextPlaylistTopic ? () => selectTopic(nextPlaylistTopic.id) : undefined}
            />
          </div>
        </main>
      ) : (
        <main
          data-writing-translation-main
          className={cn(
            'grid min-h-0 flex-1',
            // Dialog 内不能用 55dvh / 20rem 硬下限，否则会把原文区挤没
            embedded
              ? 'grid-rows-[minmax(0,0.9fr)_minmax(0,1.1fr)]'
              : 'grid-rows-[minmax(0,1fr)_minmax(20rem,55dvh)]',
          )}
          data-writing-scroll-region
        >
          <section data-writing-translation-source className="min-h-0 overflow-y-auto overscroll-contain" aria-label={sourceLanguage}>
            <article data-writing-translation-source-content className="mx-auto flex min-h-full w-full max-w-3xl flex-col justify-center px-5 py-6 sm:px-8">
              <p className="mb-3 text-[11px] font-semibold uppercase tracking-[0.16em] text-primary">{sourceLanguage}</p>
              <p className="text-[16px] leading-8 text-foreground">{active?.source || t('learning.noSourceContent')}</p>
            </article>
          </section>

          <section className="flex min-h-0 flex-col bg-muted/10" aria-label={answerLanguage}>
            <div data-writing-translation-nav className="mx-auto flex w-full max-w-3xl shrink-0 items-center gap-2 px-4 py-2">
              <Button variant="ghost" size="sm" className="h-8 border-0 bg-primary/10 px-2.5 text-primary shadow-none hover:bg-primary/16 hover:text-primary" disabled={activeIndex === 0} onClick={() => selectSegment(activeIndex - 1)}><ChevronLeft className="size-4" />{scope === 'article' ? t('learning.prevParagraph') : t('learning.prevSentence')}</Button>
              <span className="min-w-0 flex-1 truncate text-center text-xs tabular-nums text-muted-foreground">{t('learning.completedCount', { count: answeredCount, total: segments.length })}</span>
              <div className="flex shrink-0 items-center gap-1.5">
                {activeIndex < segments.length - 1 ? <Button variant="ghost" size="sm" className="h-8 border-0 bg-primary/10 px-2.5 text-primary shadow-none hover:bg-primary/16 hover:text-primary" onClick={() => selectSegment(activeIndex + 1)}>{scope === 'article' ? t('learning.nextParagraph') : t('learning.nextSentence')}<ChevronRight className="size-4" /></Button> : <Button size="sm" className="h-8 px-3" onClick={() => save(true)} disabled={saving || !session.sessionId || answeredCount !== segments.length || !segments.length}>{saving ? <Loader2 className="size-4 animate-spin" /> : <Sparkles className="size-4" />}{t('learning.submitShort')}</Button>}
                {(useTopicPlaylist ? topicPlaylist.length > 1 : segments.length > 1) && (
                  <Button variant="ghost" size="icon" className="size-8" onClick={() => setListOpen(true)} title={listTitle}><ListMusic className="size-4" /></Button>
                )}
              </div>
            </div>
            <div data-writing-translation-answer-scroll className="min-h-0 flex-1 overflow-y-auto overscroll-contain"><div data-writing-translation-input className="mx-auto flex min-h-full w-full max-w-3xl flex-col px-5 py-4 sm:px-8"><div className="mb-3 flex shrink-0 items-center justify-between gap-3"><p className="text-[11px] font-semibold uppercase tracking-[0.16em] text-primary">{answerLanguage}</p><Button type="button" size="sm" variant="ghost" onClick={() => setHintOpen(true)} disabled={!active?.hint} className="h-7 shrink-0 gap-1 px-2 text-primary" aria-label={t('learning.hint')}><Lightbulb className="size-3.5" />{t('learning.hint')}</Button></div><div className="relative min-h-[132px] flex-1"><textarea ref={translationInputRef} data-writing-caret-scroll data-writing-translation-textarea value={active ? answers[active.id] ?? '' : ''} onChange={(event) => active && setAnswers((current) => ({ ...current, [active.id]: event.target.value }))} readOnly={session.readOnly} onFocus={scheduleTranslationCaretScroll} onClick={scheduleTranslationCaretScroll} className={cn('min-h-[132px] w-full flex-1 resize-y bg-transparent p-0 text-[16px] leading-8 text-foreground outline-none placeholder:text-muted-foreground/45 focus:ring-0', direction === 'zh_to_en' && (!session.readOnly || (active && recordedAudios[active.id])) && 'pb-16')} placeholder={direction === 'zh_to_en' ? t('learning.translationPlaceholderEn') : t('learning.translationPlaceholderZh')} autoCapitalize="sentences" autoCorrect="on" spellCheck={direction === 'zh_to_en'} />{direction === 'zh_to_en' && active && (!session.readOnly || recordedAudios[active.id]) && <div className="absolute inset-x-0 bottom-0"><AssessmentAnswerInput key={active.id} hideTextarea value={answers[active.id] ?? ''} onChange={(text) => setAnswers((current) => ({ ...current, [active.id]: text }))} disabled={session.readOnly} readOnly={session.readOnly} recordedAudioUrl={recordedAudios[active.id] ?? null} onRecordedAudioUrlChange={(url) => setSegmentRecording(active.id, url)} /></div>}</div></div></div>
          </section>
        </main>
      )}

      <WritingSupportDrawer open={supportOpen} onOpenChange={setSupportOpen} explanation={String(active?.referenceExplanation ?? '')} referenceAnswer={String(active?.reference ?? '')} hasAttempt={Boolean(active && answers[active.id]?.trim())} />

      {(() => {
        const hintBody = (
          <div className={cn(
            'min-h-0 overflow-y-auto overscroll-contain px-5',
            isMobile ? 'pb-[calc(1.5rem+env(safe-area-inset-bottom,0px))]' : 'pb-5',
          )}>
            {active?.hint
              ? <MarkdownRenderer content={active.hint} className="text-sm leading-7 text-muted-foreground prose-headings:mt-4 prose-headings:mb-2 prose-p:my-2 prose-ul:my-2 prose-li:my-1" />
              : <p className="text-sm leading-7 text-muted-foreground">{t('learning.noWritingSupport')}</p>}
            {(active?.referenceExplanation || active?.reference) && (
              <Button
                type="button"
                variant="link"
                className="mt-3 h-auto px-0 text-primary"
                onClick={() => { setHintOpen(false); setSupportOpen(true) }}
              >
                {t('learning.stillStuckSeeSample')}
              </Button>
            )}
          </div>
        )

        // 提示：移动 Drawer / 桌面 Dialog（对齐互译列表）
        if (isMobile) {
          return (
            <Drawer open={hintOpen} onOpenChange={setHintOpen}>
              <DrawerContent className="max-h-[82dvh] rounded-t-[28px] border-0 bg-background !z-[10001]" overlayClassName="!z-[10001]">
                <DrawerHeader className="px-5 pb-2 pt-5">
                  <DrawerTitle>{t('learning.hint')}</DrawerTitle>
                </DrawerHeader>
                {hintBody}
              </DrawerContent>
            </Drawer>
          )
        }

        return (
          <Dialog open={hintOpen} onOpenChange={setHintOpen}>
            <DialogContent
              overlayClassName="!z-[10001]"
              className="!z-[10001] flex max-h-[min(72vh,560px)] max-w-lg flex-col gap-0 overflow-hidden p-0 sm:rounded-2xl"
            >
              <div className="relative z-10 flex shrink-0 items-center justify-between gap-3 border-b border-border/60 bg-background px-5 py-3 pr-14">
                <DialogTitle className="min-w-0 truncate text-lg">{t('learning.hint')}</DialogTitle>
              </div>
              {hintBody}
            </DialogContent>
          </Dialog>
        )
      })()}

      {(() => {
        const listItems = useTopicPlaylist
          ? topicPlaylist.map((item, index) => {
              const isCurrent = item.id === topic.id
              const isDone = isWritingTopicDone(item)
              const statusLabel = isCurrent
                ? t('todayTask.current')
                : isDone
                  ? t('todayTask.completed')
                  : t('todayTask.pendingItems')
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => selectTopic(item.id)}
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
                  <span className="line-clamp-2 min-w-0 overflow-hidden break-all leading-5 [overflow-wrap:anywhere]">
                    {translationTopicLabel(item)}
                  </span>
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
            })
          : segments.map((segment, index) => {
              const isCurrent = index === activeIndex
              const isDone = Boolean((answers[segment.id] ?? '').trim())
              const statusLabel = isCurrent
                ? t('todayTask.current')
                : isDone
                  ? t('todayTask.completed')
                  : t('todayTask.pendingItems')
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
                  <span className="line-clamp-2 min-w-0 overflow-hidden break-all leading-5 [overflow-wrap:anywhere]">
                    {segment.source}
                  </span>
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
            })

        const listInner = (
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-8 pt-2">
            <div className="w-full min-w-0 space-y-1 overflow-hidden">
              {listItems}
            </div>
          </div>
        )

        // 主题/段落列表：移动 Drawer / 桌面 Dialog（对齐热身 & 今日任务）
        if (isMobile) {
          return (
            <Drawer open={listOpen} onOpenChange={setListOpen}>
              <DrawerContent showHandle={false} className="flex h-[100dvh] flex-col rounded-none pt-safe !z-[10001]" overlayClassName="!z-[10001]">
                <div className="flex shrink-0 items-center justify-between px-5 pb-2 pt-1">
                  <DrawerTitle className="text-lg">{listTitle}</DrawerTitle>
                  <button
                    type="button"
                    onClick={() => setListOpen(false)}
                    className="flex size-8 items-center justify-center rounded-full bg-muted text-muted-foreground"
                  >
                    <ChevronDown className="size-5" />
                  </button>
                </div>
                {listInner}
              </DrawerContent>
            </Drawer>
          )
        }

        return (
          <Dialog open={listOpen} onOpenChange={setListOpen}>
            <DialogContent
              overlayClassName="!z-[10001]"
              className="!z-[10001] flex h-[min(80vh,720px)] max-w-lg flex-col gap-0 overflow-hidden p-0 sm:rounded-2xl"
            >
              <div className="relative z-10 flex shrink-0 items-center justify-between gap-3 border-b border-border/60 bg-background px-5 py-3 pr-14">
                <DialogTitle className="min-w-0 truncate text-lg">{listTitle}</DialogTitle>
              </div>
              {listInner}
            </DialogContent>
          </Dialog>
        )
      })()}
    </div>
  )
}

// ─── Dialogue Editor ──────────────────────────────────────

function scrollDialogueInputIntoSafeArea(
  wrap: HTMLElement | null,
  availableHeight: number,
) {
  const region = wrap?.closest<HTMLElement>('[data-writing-scroll-region]')
  if (!wrap || !region) return
  const wrapRect = wrap.getBoundingClientRect()
  const regionRect = region.getBoundingClientRect()
  const safeBottom = Math.min(regionRect.bottom, availableHeight) - 12
  const safeTop = regionRect.top + 12
  if (wrapRect.bottom > safeBottom + 1) {
    region.scrollBy({ top: wrapRect.bottom - safeBottom, behavior: 'auto' })
  } else if (wrapRect.top < safeTop - 1) {
    region.scrollBy({ top: wrapRect.top - safeTop, behavior: 'auto' })
  }
}

function DialogueEditor({
  topic,
  unitTitle,
  onClose,
  onOpenGuide,
  onViewModeChange,
  review,
  hideRetry = false,
  embedded = false,
}: {
  topic: TrainingTopicItem
  unitTitle: string
  onClose: () => void
  onOpenGuide?: () => void
  onViewModeChange?: (view: 'editor' | 'analysis') => void
  review?: TopicSessionReviewSnapshot
  hideRetry?: boolean
  embedded?: boolean
}) {
  const { t } = useTranslation()
  const keyboard = useKeyboard()
  const config = topic.contentConfig?.writing ?? {}
  const turns: Array<{ aText: string; hint: string; referenceAnswer?: string; referenceExplanation?: string; aAudioUrl?: string; referenceAudioUrl?: string }> = config.turns ?? []

  const [currentIndex, setCurrentIndex] = useState(0)
  const [responses, setResponses] = useState<Record<number, string>>({})
  const [recordedAudios, setRecordedAudios] = useState<Record<number, string>>({})
  const recordedAudiosRef = useRef<Record<number, string>>({})
  const promptAudioRef = useRef<HTMLAudioElement | null>(null)
  const shellRef = useRef<HTMLDivElement>(null)
  const inputWrapRef = useRef<HTMLDivElement>(null)
  const [showHint, setShowHint] = useState(true)
  const [saving, setSaving] = useState(false)
  const [view, setView] = useState<'editor' | 'analysis'>(review ? 'analysis' : 'editor')
  const [supportOpen, setSupportOpen] = useState(false)
  const restore = useCallback((saved: Record<string, unknown>) => {
    const savedTurns = saved.turns
    if (!Array.isArray(savedTurns)) {
      setResponses({})
      setRecordedAudios({})
      setCurrentIndex(0)
      return
    }
    const next: Record<number, string> = {}
    const nextAudios: Record<number, string> = {}
    savedTurns.forEach((turn: any, index: number) => {
      if (turn?.userResponse) next[index] = String(turn.userResponse)
      if (turn?.userAudioUrl) nextAudios[index] = String(turn.userAudioUrl)
    })
    setResponses(next)
    setRecordedAudios(nextAudios)
    setCurrentIndex(0)
  }, [])
  const session = useTopicSession(topic.id, restore, { review })

  useEffect(() => {
    if (session.readOnly) setView('analysis')
  }, [session.readOnly])

  useEffect(() => {
    onViewModeChange?.(view)
  }, [onViewModeChange, view])

  // 键盘打开：inline !important 缩壳（压过 writing 全局 100dvh !important）。桌面 Dialog 内嵌不需要。
  useEffect(() => {
    const shell = shellRef.current
    if (!shell || embedded) return
    if (keyboard.open) {
      shell.style.setProperty('height', `${keyboard.availableHeight}px`, 'important')
      shell.style.setProperty('max-height', `${keyboard.availableHeight}px`, 'important')
      shell.style.setProperty('bottom', 'auto', 'important')
      shell.dataset.keyboardActive = 'true'
      return
    }
    shell.style.removeProperty('height')
    shell.style.removeProperty('max-height')
    shell.style.removeProperty('bottom')
    delete shell.dataset.keyboardActive
  }, [embedded, keyboard.open, keyboard.availableHeight])

  // footer / 语音条卸掉后再滚，保证输入框落在键盘上方安全区。
  useEffect(() => {
    if (!keyboard.open) return
    const timer = window.setTimeout(() => {
      scrollDialogueInputIntoSafeArea(inputWrapRef.current, keyboard.availableHeight)
    }, 120)
    return () => window.clearTimeout(timer)
  }, [keyboard.open, keyboard.availableHeight, currentIndex])

  const focusInput = () => {
    const available = keyboard.open ? keyboard.availableHeight : window.innerHeight
    window.setTimeout(() => {
      scrollDialogueInputIntoSafeArea(inputWrapRef.current, available)
    }, keyboard.open ? 40 : 320)
  }

  const currentTurn = turns[currentIndex]
  const currentResponse = responses[currentIndex] ?? ''
  const answeredCount = turns.filter((_, i) => (responses[i] ?? '').trim()).length
  const allAnswered = answeredCount === turns.length
  const responseTurns = useMemo(() => turns.map((turn, index) => ({
    aText: turn.aText,
    hint: turn.hint,
    userResponse: responses[index] ?? '',
    userAudioUrl: recordedAudios[index] ?? null,
  })), [recordedAudios, responses, turns])
  const response = useMemo(() => ({ turns: responseTurns }), [responseTurns])
  useEffect(() => {
    if (!session.sessionId || session.readOnly || !answeredCount) return
    const timer = window.setTimeout(() => { void session.saveDraft(response) }, 600)
    return () => window.clearTimeout(timer)
  }, [answeredCount, response, session])

  const save = async (submit = false) => {
    setSaving(true)
    try {
      if (submit) {
        const result = await session.submit(response)
        if (result.error) toast.error(t('learning.aiReviewPending'))
        else toast.success(t('learning.aiEvaluationDone'))
      } else {
        await session.saveDraft(response)
        toast.success(t('learning.draftSaved'))
      }
    } catch (error: any) { showRequestError(error, t('learning.saveFailed')) } finally { setSaving(false) }
  }

  const goToTurn = (index: number) => {
    if (index < 0 || index >= turns.length) return
    promptAudioRef.current?.pause()
    promptAudioRef.current = null
    setCurrentIndex(index)
    setShowHint(true)
  }

  const playPromptAudio = (url: string) => {
    promptAudioRef.current?.pause()
    const audio = new Audio(resolveFileAssetUrl(url))
    promptAudioRef.current = audio
    audio.onended = () => {
      if (promptAudioRef.current === audio) promptAudioRef.current = null
    }
    audio.play().catch(() => {
      if (promptAudioRef.current === audio) promptAudioRef.current = null
    })
  }

  const setTurnRecording = useCallback((index: number, url: string | null) => {
    setRecordedAudios((current) => {
      const previous = current[index]
      if (previous?.startsWith('blob:') && previous !== url) URL.revokeObjectURL(previous)
      if (!url) {
        const { [index]: _, ...remaining } = current
        return remaining
      }
      return { ...current, [index]: url }
    })
  }, [])

  useEffect(() => {
    recordedAudiosRef.current = recordedAudios
  }, [recordedAudios])

  useEffect(() => () => {
    Object.values(recordedAudiosRef.current).forEach((url) => {
      if (url.startsWith('blob:')) URL.revokeObjectURL(url)
    })
  }, [])

  useEffect(() => () => {
    promptAudioRef.current?.pause()
    promptAudioRef.current = null
  }, [])

  const keyboardComposing = keyboard.open

  return (
    <div
      ref={shellRef}
      {...(!embedded ? { 'data-keyboard-overlay': 'writing' as const } : {})}
      data-writing-dialogue
      className={cn(
        'app-surface drawer-surface flex flex-col overflow-hidden',
        embedded ? 'h-full min-h-0 w-full' : 'fixed inset-x-0 top-0 z-[10000] h-[100dvh] w-screen pt-safe',
      )}
    >
      {/* Header — 与段落/论文一致：键盘时只收紧 padding、隐藏 meta，保留图标/徽章/标题/操作 */}
      <header
        className={cn(
          'shrink-0 transition-[padding] duration-200',
          keyboardComposing ? 'px-4 py-2 sm:px-6' : 'px-4 pb-2.5 pt-3 sm:px-6 sm:pt-4',
        )}
      >
        <div className="mx-auto flex w-full max-w-3xl min-w-0 items-center gap-3">
          <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
            <MessageCircle className="size-4" />
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <Badge variant="secondary" className="h-5 px-1.5 text-[10px]">{t('learning.conversationWriting')}</Badge>
              {!keyboardComposing && <span className="truncate text-[11px] text-muted-foreground">{topic.difficulty}</span>}
            </div>
            <h1 className="truncate text-base font-bold leading-snug text-foreground">{topic.title}</h1>
            {!keyboardComposing && <p className="truncate text-[11px] text-muted-foreground">{unitTitle}</p>}
          </div>
          <div className="flex items-center gap-1">
            {session.readOnly && <WritingReviewControls view={view} onViewChange={setView} hideRetry={hideRetry} onRetry={() => void session.startNewAttempt().then(() => { setResponses({}); setCurrentIndex(0); setView('editor') })} />}
            {onOpenGuide && (
              <Button type="button" variant="ghost" size="icon" className="size-8" onClick={onOpenGuide} title={t('learning.viewGuide')}>
                <BookOpen className="size-4" />
              </Button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="flex size-8 shrink-0 items-center justify-center rounded-full bg-background/60 text-muted-foreground transition-colors hover:bg-background hover:text-foreground"
              aria-label={t('learning.exitEdit')}
            >
              <X className="size-4" />
            </button>
          </div>
        </div>
      </header>

      {/* Switch 的两侧都是完整页面；评估不再堆在对话作答的底部。 */}
      {session.readOnly && view === 'analysis' ? (
        <main className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
          <div className={cn(
            'mx-auto w-full px-4 py-5',
            embedded ? 'max-w-none px-6 pb-6' : 'max-w-2xl pb-[calc(2rem+env(safe-area-inset-bottom,0px))]',
          )}>
            <WritingAnalysisPanel analysis={session.analysis} error={session.analysisError} onRetry={hideRetry ? undefined : session.retryAnalysis} />
          </div>
        </main>
      ) : <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain" data-writing-scroll-region>
        <div className="mx-auto flex min-h-full w-full max-w-2xl flex-col px-5 pb-8 pt-5 sm:px-8 sm:pt-7">
          {/* Situation banner */}
          {config.situation && (
            <div className="mb-5 rounded-lg bg-sky-50/60 px-3 py-2 text-sm leading-relaxed dark:bg-sky-950/20">
              <span className="font-medium text-sky-600 dark:text-sky-400">📍 </span>
              {config.situation}
            </div>
          )}

          {/* Current turn — conversation style */}
          {currentTurn && (
            <div className="flex-1 py-5">
              {/* A's message bubble */}
              <div className="flex items-start gap-2.5">
                <span className="mt-1 shrink-0 rounded-full bg-primary/10 px-2.5 py-0.5 text-xs font-semibold text-primary">A</span>
                <div className="max-w-[85%] rounded-2xl rounded-tl-md bg-muted/50 px-4 py-3 text-[15px] leading-relaxed">
                  <div className="flex items-start gap-2">
                    <span className="min-w-0 flex-1">{currentTurn.aText}</span>
                    {currentTurn.aAudioUrl && <button type="button" onClick={() => playPromptAudio(currentTurn.aAudioUrl!)} className="mt-0.5 shrink-0 text-primary/75 transition-colors hover:text-primary" aria-label="播放 A 的台词"><Volume2 className="size-4" /></button>}
                  </div>
                </div>
              </div>

              {/* Collapsible hint */}
              <div className="ml-9 mt-2">
                {!showHint ? (
                  <button
                    type="button"
                    onClick={() => setShowHint(true)}
                    className="rounded-full bg-muted px-3 py-1.5 text-xs text-muted-foreground transition-colors hover:bg-muted/70 hover:text-foreground"
                  >
                    {t('learning.viewHint')}
                  </button>
                ) : (
                  <div className="rounded-xl bg-muted/60 p-3">
                    <div className="flex items-center justify-between gap-2">
                      <p className="text-xs font-medium text-foreground">{t('learning.writingHintTitle')}</p>
                      <button
                        type="button"
                        onClick={() => setShowHint(false)}
                        className="text-xs text-muted-foreground hover:text-foreground"
                      >
                        {t('learning.collapse')}
                      </button>
                    </div>
                    <MarkdownRenderer content={currentTurn.hint} className="mt-1.5 text-sm leading-relaxed text-muted-foreground prose-p:my-1.5 prose-ul:my-1.5 prose-li:my-0.5" />
                    {(currentTurn.referenceExplanation || currentTurn.referenceAnswer) && <button type="button" onClick={() => setSupportOpen(true)} className="mt-2 text-xs font-medium text-primary underline-offset-2 hover:underline">{t('learning.stillStuckSeeSample')}</button>}
                  </div>
                )}
              </div>

              {/* B 输入：原生 textarea；键盘打开时隐藏语音条，把空间留给输入（与加麦克风前一致） */}
              <div ref={inputWrapRef} data-writing-block-scroll className="ml-9 mt-4">
                <div className="flex items-start gap-2.5">
                  <span className="mt-1 shrink-0 rounded-full bg-emerald-500/10 px-2.5 py-0.5 text-xs font-semibold text-emerald-600 dark:text-emerald-400">B</span>
                  <div className="min-w-0 flex-1">
                    <div className="relative">
                      <textarea
                      value={currentResponse}
                      onChange={(event) => setResponses((current) => ({ ...current, [currentIndex]: event.target.value }))}
                      readOnly={session.readOnly}
                      onFocus={focusInput}
                      onClick={focusInput}
                      className={cn(
                        'block min-h-[140px] w-full resize-none rounded-2xl rounded-tl-md border-0 bg-muted/40 p-4 text-[16px] leading-7 text-foreground outline-none ring-0 placeholder:text-muted-foreground/45 focus:bg-background focus:ring-0',
                        !keyboardComposing && (!session.readOnly || recordedAudios[currentIndex]) && 'pb-16',
                      )}
                      placeholder={t('learning.dialogueReplyPlaceholder')}
                      autoCapitalize="sentences"
                      autoCorrect="on"
                      spellCheck
                      />
                      {!keyboardComposing && (!session.readOnly || recordedAudios[currentIndex]) && (
                        <div className="absolute inset-x-1.5 bottom-1.5">
                          <AssessmentAnswerInput
                            key={currentIndex}
                            hideTextarea
                            value={currentResponse}
                            onChange={(text) => setResponses((current) => ({ ...current, [currentIndex]: text }))}
                            disabled={session.readOnly}
                            readOnly={session.readOnly}
                            recordedAudioUrl={recordedAudios[currentIndex] ?? null}
                            onRecordedAudioUrlChange={(url) => setTurnRecording(currentIndex, url)}
                          />
                        </div>
                      )}
                    </div>
                    {currentResponse.trim() && (
                      <p className="mt-1.5 text-right text-xs tabular-nums text-muted-foreground">
                        {t('learning.wordCount', { count: currentResponse.trim().split(/\s+/).length })}
                      </p>
                    )}
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Turn progress dots — 键盘打开时隐藏，避免占输入空间 */}
          {turns.length > 1 && !keyboardComposing && (
            <div className="mt-4 bg-muted/20 py-4">
              <div className="flex items-center justify-center gap-2">
                {turns.map((_, i) => {
                  const isAnswered = (responses[i] ?? '').trim()
                  const isCurrent = i === currentIndex
                  return (
                    <button
                      key={i}
                      type="button"
                      onClick={() => goToTurn(i)}
                      className={cn(
                        'flex size-8 items-center justify-center rounded-full text-xs font-medium transition-colors',
                        isCurrent && 'bg-primary text-primary-foreground shadow-sm',
                        !isCurrent && isAnswered && 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-400',
                        !isCurrent && !isAnswered && 'bg-muted text-muted-foreground hover:bg-muted/70',
                      )}
                    >
                      {i + 1}
                    </button>
                  )
                })}
              </div>
              <p className="mt-2 text-center text-xs text-muted-foreground">
                {t('learning.turnsFilled', { count: answeredCount, total: turns.length })}
              </p>
            </div>
          )}

        </div>
      </div>}

      {/* Footer — 键盘打开时直接不渲染，避免与 CSS 抢优先级 */}
      {!(session.readOnly && hideRetry) && !keyboardComposing && (
      <footer className="shrink-0 bg-muted/10 px-4 py-3 backdrop-blur-xl pb-safe" data-writing-footer>
        <div className="mx-auto flex max-w-2xl items-center gap-3">
          {session.readOnly ? (
            <Button size="lg" onClick={() => void session.startNewAttempt().then(() => { setResponses({}); setCurrentIndex(0); setView('editor') })} className="w-full gap-1.5 rounded-full">
              <RotateCcw className="size-4" />{t('learning.retryPractice')}
            </Button>
          ) : (
            <>
              {turns.length > 1 && (
                <Button type="button" size="lg" variant="ghost" onClick={() => goToTurn(currentIndex - 1)} disabled={saving || currentIndex === 0} className="shrink-0 gap-1.5 rounded-full border-0 bg-primary/10 px-4 text-primary shadow-none hover:bg-primary/16 hover:text-primary">
                  <ChevronLeft className="size-4" />{t('learning.previousTurn', { defaultValue: '上一轮' })}
                </Button>
              )}
              <Button size="lg" onClick={() => save(true)} disabled={saving || !allAnswered || !session.sessionId} className="min-w-0 flex-1 gap-1.5 rounded-full">
                {saving ? <Loader2 className="size-4 animate-spin" /> : <BadgeCheck className="size-4" />}{t('learning.submitFeedback')}
              </Button>
              {turns.length > 1 && (
                <Button type="button" size="lg" variant="ghost" onClick={() => goToTurn(currentIndex + 1)} disabled={saving || currentIndex === turns.length - 1} className="shrink-0 gap-1.5 rounded-full border-0 bg-primary/10 px-4 text-primary shadow-none hover:bg-primary/16 hover:text-primary">
                  {t('learning.nextTurn', { defaultValue: '下一轮' })}<ChevronRight className="size-4" />
                </Button>
              )}
            </>
          )}
        </div>
      </footer>
      )}
      <WritingSupportDrawer open={supportOpen} onOpenChange={setSupportOpen} explanation={String(currentTurn?.referenceExplanation ?? '')} referenceAnswer={String(currentTurn?.referenceAnswer ?? '')} referenceAudioUrl={currentTurn?.referenceAudioUrl} hasAttempt={Boolean(currentResponse.trim())} />
    </div>
  )
}

function WritingGuide({ open, onOpenChange, topic, unitId }: { open: boolean; onOpenChange: (open: boolean) => void; topic: TrainingTopicItem; unitId: string }) {
  return (
    <PracticeVnDrawer
      open={open}
      onOpenChange={onOpenChange}
      hideToggles
      unitId={unitId}
      topicId={topic.id}
      teachingMarkdown={topic.teachingMarkdown?.trim() || topic.description?.trim() || ''}
    />
  )
}

/** Progressive help: strategy first, model answer only after an explicit second step. */
function WritingSupportDrawer({
  open, onOpenChange, explanation, referenceAnswer, referenceAudioUrl, hasAttempt,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  explanation: string
  referenceAnswer: string
  referenceAudioUrl?: string
  hasAttempt: boolean
}) {
  const { t } = useTranslation()
  const isMobile = useIsMobile()
  const [showAnswer, setShowAnswer] = useState(false)
  useEffect(() => { if (!open) setShowAnswer(false) }, [open])

  const body = (
    <div className={cn(
      'min-h-0 overflow-y-auto px-5',
      isMobile ? 'pb-[calc(1.25rem+env(safe-area-inset-bottom,0px))]' : 'pb-5',
    )}>
      {!showAnswer ? <>
        <p className="mb-4 text-sm leading-6 text-muted-foreground"></p>
        {explanation
          ? <MarkdownRenderer content={explanation} className="text-sm leading-6 prose-headings:mt-4 prose-headings:mb-2 prose-p:my-2 prose-ul:my-2 prose-li:my-1" />
          : <p className="py-5 text-sm text-muted-foreground">{t('learning.noWritingSupport')}</p>}
        {referenceAnswer && (
          <div className="mt-5">
            <Button variant="secondary" className="w-full border-0 shadow-none" onClick={() => setShowAnswer(true)}>
              {hasAttempt ? t('learning.viewReferenceAfterTry') : t('learning.viewReferenceAnyway')}
            </Button>
            <p className="mt-2 text-center text-[11px] leading-5 text-muted-foreground">{t('learning.writingSupportHint')}</p>
          </div>
        )}
      </> : <>
        <button type="button" onClick={() => setShowAnswer(false)} className="mb-3 text-xs font-medium text-primary">{t('learning.backToWritingSupport')}</button>
        <p className="mb-3 text-sm leading-6 text-muted-foreground"></p>
        <MarkdownRenderer content={referenceAnswer} className="text-[15px] leading-7 prose-p:my-3 prose-headings:my-3" />
        {referenceAudioUrl && <audio controls src={resolveFileAssetUrl(referenceAudioUrl)} className="mt-4 h-9 w-full" />}
      </>}
    </div>
  )

  if (isMobile) {
    return (
      <Drawer open={open} onOpenChange={onOpenChange}>
        <DrawerContent className="max-h-[82dvh] rounded-t-[28px] border-0 bg-background !z-[10001]" overlayClassName="!z-[10001]">
          <DrawerHeader className="px-5 pb-2 pt-3 text-left">
            <DrawerTitle className="text-base">{t('learning.writingSupportTitle')}</DrawerTitle>
          </DrawerHeader>
          {body}
        </DrawerContent>
      </Drawer>
    )
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        overlayClassName="!z-[10001]"
        className="!z-[10001] flex max-h-[min(72vh,560px)] max-w-lg flex-col gap-0 overflow-hidden p-0 sm:rounded-2xl"
      >
        <div className="relative z-10 flex shrink-0 items-center justify-between gap-3 border-b border-border/60 bg-background px-5 py-3 pr-14">
          <DialogTitle className="min-w-0 truncate text-base">{t('learning.writingSupportTitle')}</DialogTitle>
        </div>
        {body}
      </DialogContent>
    </Dialog>
  )
}

function WritingReviewControls({
  view,
  onViewChange,
  onRetry,
  hideRetry = false,
}: {
  view: 'editor' | 'analysis'
  onViewChange: (view: 'editor' | 'analysis') => void
  onRetry: () => void
  hideRetry?: boolean
}) {
  const { t } = useTranslation()
  return (
    <div className="flex shrink-0 items-center gap-1.5">
      <Sparkles className={cn('size-3.5 transition-colors', view === 'analysis' ? 'text-primary' : 'text-muted-foreground')} />
      <Switch checked={view === 'analysis'} onCheckedChange={(checked) => onViewChange(checked ? 'analysis' : 'editor')} aria-label={t('learning.toggleAiReview')} title={view === 'analysis' ? t('learning.viewAnswer') : t('learning.viewAiReview')} />
      {!hideRetry && (
        <button type="button" onClick={onRetry} title={t('learning.retryPractice')} className="flex size-6 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground" aria-label={t('learning.retryPractice')}>
          <RotateCcw className="size-3.5" />
        </button>
      )}
    </div>
  )
}

type WritingCorrection = { type?: string; original?: string; correction?: string; explanation?: string }
type WritingSegmentFeedback = { segmentId?: string; label?: string; score?: number; comment?: string; suggestion?: string; acceptableExpression?: string }

function compactFeedbackText(value?: string | null) {
  return String(value ?? '').replace(/\s+/g, '').toLowerCase()
}

function correctionMatchesSegment(correction: WritingCorrection, segment: WritingSegmentFeedback) {
  const original = compactFeedbackText(correction.original)
  if (original.length < 4) return false
  return [segment.comment, segment.suggestion, segment.acceptableExpression].some((text) => compactFeedbackText(text).includes(original))
}

type CorrectionDiffOp = { type: 'equal' | 'delete' | 'insert'; text: string }

function tokenizeCorrectionText(text: string) {
  return text.match(/\s+|[A-Za-z0-9]+(?:'[A-Za-z]+)?|[\u3400-\u9fff]|[^\s]/g) ?? [text]
}

function diffCorrectionTokens(original: string, correction: string): CorrectionDiffOp[] {
  const source = tokenizeCorrectionText(original)
  const target = tokenizeCorrectionText(correction)
  const rows = source.length
  const cols = target.length
  const dp = Array.from({ length: rows + 1 }, () => Array<number>(cols + 1).fill(0))

  for (let i = rows - 1; i >= 0; i -= 1) {
    for (let j = cols - 1; j >= 0; j -= 1) {
      dp[i][j] = source[i] === target[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1])
    }
  }

  const ops: CorrectionDiffOp[] = []
  const push = (type: CorrectionDiffOp['type'], text: string) => {
    const last = ops[ops.length - 1]
    if (last?.type === type) last.text += text
    else ops.push({ type, text })
  }

  let i = 0
  let j = 0
  while (i < rows && j < cols) {
    if (source[i] === target[j]) {
      push('equal', source[i])
      i += 1
      j += 1
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      push('delete', source[i])
      i += 1
    } else {
      push('insert', target[j])
      j += 1
    }
  }
  while (i < rows) {
    push('delete', source[i])
    i += 1
  }
  while (j < cols) {
    push('insert', target[j])
    j += 1
  }
  return ops
}

function isCorrectionPunctuation(text: string) {
  return /^[\s.,!?;:'"“”‘’、，。！？；：…—-]+$/.test(text)
}

function isWholeCorrectionRewrite(original: string, _correction: string, ops: CorrectionDiffOp[]) {
  const originalChars = compactFeedbackText(original).length
  if (originalChars === 0) return true
  const keptChars = ops
    .filter((op) => op.type === 'equal')
    .reduce((sum, op) => sum + compactFeedbackText(op.text).length, 0)
  return keptChars / originalChars < 0.4
}

function WritingCorrectionDiff({ original, correction }: { original: string; correction: string }) {
  if (original === correction) {
    return <p className="text-sm leading-6 text-foreground">{correction}</p>
  }

  const ops = diffCorrectionTokens(original, correction)
  if (isWholeCorrectionRewrite(original, correction, ops)) {
    return (
      <p className="text-sm leading-6">
        <span className="text-destructive line-through">{original}</span>
        <span className="text-muted-foreground"> → </span>
        <span className="text-[15px] font-bold text-success">{correction}</span>
      </p>
    )
  }

  return (
    <p className="whitespace-pre-wrap break-words text-sm leading-6 text-foreground">
      {ops.map((op, index) => {
        if (op.type === 'delete') {
          return <span key={`${op.type}-${index}`} className="text-destructive line-through">{op.text}</span>
        }
        if (op.type === 'insert') {
          return (
            <span
              key={`${op.type}-${index}`}
              className={cn('font-bold text-success', isCorrectionPunctuation(op.text) ? 'text-base' : 'text-[15px]')}
            >
              {op.text}
            </span>
          )
        }
        return <span key={`${op.type}-${index}`}>{op.text}</span>
      })}
    </p>
  )
}

function WritingCorrectionRows({ items }: { items: WritingCorrection[] }) {
  return (
    <div className="flex flex-col divide-y divide-border/50">
      {items.map((item, index) => (
        <div key={`${item.original}-${index}`} className="py-2 first:pt-0 last:pb-0">
          {item.type ? <p className="text-[10px] text-muted-foreground">{item.type}</p> : null}
          <WritingCorrectionDiff original={item.original ?? ''} correction={item.correction ?? ''} />
          {item.explanation ? <p className="mt-0.5 text-xs leading-5 text-muted-foreground">{item.explanation}</p> : null}
        </div>
      ))}
    </div>
  )
}

function WritingAnalysisPanel({
  analysis,
  error,
  onRetry,
  onNext,
}: {
  analysis: Record<string, any> | null
  error?: string | null
  onRetry?: () => Promise<{ analysis: any; error?: string | null }>
  onNext?: () => void
}) {
  const { t } = useTranslation()
  const isMobile = useIsMobile()
  const [retrying, setRetrying] = useState(false)

  const retry = async () => {
    if (!onRetry || retrying) return
    setRetrying(true)
    try {
      const result = await onRetry()
      if (result.error) toast.error(t('learning.aiReviewPending'))
      else toast.success(t('learning.aiEvaluationDone'))
    } catch (retryError: any) {
      toast.error(retryError?.message || t('learning.submitFailed'))
    } finally {
      setRetrying(false)
    }
  }

  if (!analysis) {
    return (
      <section className={cn(
        'mx-auto flex flex-col items-center gap-4 rounded-xl bg-muted/20 px-6 text-center',
        isMobile ? 'max-w-lg py-12' : 'max-w-xl py-16',
      )}>
        <span className="flex size-12 items-center justify-center rounded-xl bg-background/50 text-destructive">
          {error ? <AlertTriangle className="size-6" /> : <Loader2 className="size-6 animate-spin" />}
        </span>
        <div className="flex flex-col gap-1.5">
          <p className="font-semibold text-foreground">{error ? t('learning.aiReviewPending') : t('learning.aiReviewLoading')}</p>
          <p className="text-sm leading-6 text-muted-foreground">{error || t('learning.aiReviewPendingHint')}</p>
        </div>
        {error && onRetry && (
          <Button type="button" onClick={() => void retry()} disabled={retrying}>
            {retrying ? <Loader2 data-icon="inline-start" className="animate-spin" /> : <RotateCcw data-icon="inline-start" />}
            {t('learning.retryAiEvaluation')}
          </Button>
        )}
      </section>
    )
  }

  const score = analysis.overallScore ?? 0
  const dimensions = (analysis.dimensions ?? []) as Array<{ key?: string; label?: string; score?: number; comment?: string }>
  const corrections = ((analysis.corrections ?? []) as WritingCorrection[]).filter((item) => item.original && item.correction)
  const segmentFeedback = (analysis.segmentFeedback ?? []) as WritingSegmentFeedback[]
  const matchedCorrectionIndexes = new Set<number>()
  const segmentCorrections = segmentFeedback.map((segment) => {
    const nested: WritingCorrection[] = []
    corrections.forEach((correction, index) => {
      if (matchedCorrectionIndexes.has(index) || !correctionMatchesSegment(correction, segment)) return
      matchedCorrectionIndexes.add(index)
      nested.push(correction)
    })
    return nested
  })
  const leftoverCorrections = corrections.filter((_, index) => !matchedCorrectionIndexes.has(index))
  const scoreTone = score >= 80 ? 'text-emerald-600 dark:text-emerald-400' : score >= 60 ? 'text-amber-600 dark:text-amber-400' : 'text-rose-600 dark:text-rose-400'

  const scoreSummary = (
    <section className={cn(
      'flex rounded-xl bg-muted/20',
      isMobile ? 'items-center gap-4 p-5' : 'flex-col gap-5 p-6',
    )}>
      <div className={cn(
        'flex shrink-0 flex-col items-center justify-center rounded-xl bg-background/50',
        scoreTone,
        isMobile ? 'size-[72px]' : 'mx-auto size-[112px]',
      )}>
        <span className={cn('font-bold leading-none tabular-nums', isMobile ? 'text-3xl' : 'text-5xl')}>{score}</span>
        <span className="mt-1 text-[10px] font-medium">{t('learning.totalScore')}</span>
      </div>
      <div className="min-w-0 flex-1">
        {analysis.summary
          ? <p className={cn('whitespace-pre-wrap break-words text-foreground', isMobile ? 'text-sm leading-6' : 'text-[15px] leading-7')}>{analysis.summary}</p>
          : <p className="text-sm text-muted-foreground">{t('learning.writingReviewDone')}</p>}
      </div>
      {onNext && !isMobile && (
        <Button type="button" onClick={onNext} className="w-full gap-1.5 rounded-full">
          {t('learning.nextQuestion')}
          <ChevronRight className="size-4" />
        </Button>
      )}
    </section>
  )

  const detailSections = (
    <div className={cn('flex flex-col', isMobile ? 'gap-3' : 'gap-4')}>
      {dimensions.length > 0 && (
        <section className={cn('rounded-xl bg-muted/20', isMobile ? 'p-3' : 'p-4')}>
          <h3 className="mb-2 flex items-center gap-2 text-sm font-semibold"><BarChart3 className="size-4 text-primary" />{t('learning.writingDimensions')}</h3>
          <div className="flex flex-col gap-2.5">
            {dimensions.map((item, index) => (
              <div key={item.key ?? index} className="grid min-w-0 grid-cols-[4.5rem_minmax(0,1fr)_1.75rem] items-center gap-x-2 gap-y-0.5">
                <span className="truncate text-xs font-medium leading-none text-foreground">{item.label || t('learning.dimensionNumber', { number: index + 1 })}</span>
                <Progress value={item.score ?? 0} className="h-1" />
                <span className="text-right text-xs font-semibold leading-none tabular-nums text-primary">{item.score ?? 0}</span>
                {item.comment ? <p className="col-start-2 col-span-2 text-xs leading-5 text-muted-foreground">{item.comment}</p> : null}
              </div>
            ))}
          </div>
        </section>
      )}

      {segmentFeedback.length > 0 && (
        <section className={cn('rounded-xl bg-muted/20', isMobile ? 'p-3' : 'p-4')}>
          <h3 className="mb-2 flex items-center gap-2 text-sm font-semibold"><Sparkles className="size-4 text-primary" />{t('learning.segmentFeedback')}</h3>
          <div className="flex flex-col divide-y divide-border/50">
            {segmentFeedback.map((item, index) => {
              const nested = segmentCorrections[index] ?? []
              return (
                <div key={item.segmentId ?? index} className="py-2.5 first:pt-0 last:pb-0">
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-semibold">{item.label || t('learning.segmentNumber', { number: index + 1 })}</span>
                    {typeof item.score === 'number' ? <span className="ml-auto text-xs font-semibold tabular-nums text-primary">{t('learning.scorePoints', { score: item.score })}</span> : null}
                  </div>
                  {item.comment ? <p className="mt-1 whitespace-pre-wrap break-words text-sm leading-6 text-muted-foreground">{item.comment}</p> : null}
                  {nested.length > 0 ? <div className="mt-2"><WritingCorrectionRows items={nested} /></div> : null}
                  {nested.length === 0 && item.acceptableExpression ? <p className="mt-1 whitespace-pre-wrap break-words text-xs leading-5 text-primary">{t('learning.referencePrefix', { text: item.acceptableExpression })}</p> : null}
                </div>
              )
            })}
          </div>
          {leftoverCorrections.length > 0 ? (
            <div className="mt-3 border-t border-border/50 pt-3">
              <WritingCorrectionRows items={leftoverCorrections} />
            </div>
          ) : null}
        </section>
      )}

      {segmentFeedback.length === 0 && corrections.length > 0 && (
        <section className={cn('rounded-xl bg-muted/20', isMobile ? 'p-3' : 'p-4')}>
          <h3 className="mb-2 flex items-center gap-2 text-sm font-semibold"><PenLine className="size-4 text-primary" />{t('learning.writingCorrections')}</h3>
          <WritingCorrectionRows items={corrections} />
        </section>
      )}
    </div>
  )

  if (isMobile) {
    return (
      <div className="mx-auto flex w-full max-w-2xl flex-col gap-3 pb-4">
        {scoreSummary}
        {detailSections}
      </div>
    )
  }

  // 桌面评分：左栏总分与建议，右栏细节
  return (
    <div className="grid w-full grid-cols-[minmax(240px,0.85fr)_minmax(0,1.35fr)] items-start gap-5 pb-4">
      <div className="sticky top-0">{scoreSummary}</div>
      {detailSections}
    </div>
  )
}
