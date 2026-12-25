import { createPortal } from 'react-dom'
import { memo, useCallback, useEffect, useMemo, useRef, useState, type TouchEvent as ReactTouchEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { Directory, Filesystem } from '@capacitor/filesystem'
import { Share } from '@capacitor/share'
import { Virtuoso, type VirtuosoHandle } from 'react-virtuoso'
import { ArrowLeft, ChevronLeft, ChevronRight, Download, Ear, Expand, FileText, FoldVertical, Headphones, Info, Loader2, Mic, Pause, Play, RotateCcw, Settings, Square, Volume2, X } from 'lucide-react'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Switch } from '@/components/ui/switch'
import { MobilePageLoading } from '@/components/common/mobile-page-loading'
import { MarkdownRenderer } from '@/components/common/markdown-renderer'
import { Slider } from '@/components/ui/slider'
import { cn } from '@/lib/cn'
import { releaseMediaElement } from '@/lib/media-playback-lifecycle'
import { isCapacitorMobile, hasAppFilesystem } from '@/lib/native'
import { startBestNativeVoiceInput, type NativeVoiceInputSession } from '@/lib/native/vn-voice-input'
import { assetCacheService, isCachedPlaybackUrl, OFFLINE_RESOURCE_MISSING } from '@/lib/offline/asset-cache.service'
import { readLocalUrlBlob } from '@/lib/offline/read-local-file-blob'
import { localDb } from '@/lib/offline/unified-storage'
import { useTopicMediaUrl } from '@/hooks/use-topic-media'
import { useIsMobile } from '@/hooks/use-mobile'
import { DesktopLearningShell, useDesktopAsideSlot } from '@/layout/desktop-learning-shell'
import { buildContinuousListeningManifest } from '../audio/build-continuous-listening-manifest'
import { learningAudioClient } from '../audio/learning-audio.client'
import { useListeningPracticeSessionStore } from '../audio/listening-practice-session.store'
import { playbackFailureMessage } from '../audio/playback-failure'
import {
  clearListeningResumePosition,
  readListeningResumePosition,
  saveListeningResumePosition,
} from '../audio/listening-resume-position'
import { toNativeSpeechRate } from '../audio/to-native-speech-rate'
import type { PlaybackSettings } from '@manyu/learning-audio'
import { MixedPlaybackSettingsDialog, type DisplayMode, type LoopMode } from '@/components/common/playback-settings-dialog'
import { useLayoutStore } from '@/stores/layout.store'
import { useLearningStore } from '@/stores/learning.store'
import { useEffectivePracticeTimer } from '@/hooks/use-effective-practice-timer'
import { getFileAssetPrivateUrl } from '@/features/file-assets/api'
import { createFileAssetReference, getFileAssetContentUrl } from '@/lib/file-asset-reference'
import { ExpressionPrepSection } from '../components/expression-prep-section'
import { PracticeVnDrawer } from '@/features/practice/components/practice-vn-drawer'
import { ListeningPaperPdfPreview } from '../components/listening-paper-pdf-preview'
import { useTopicDocument } from '../hooks/use-topic-document'
import { type ListeningTranscriptSegment, type TrainingTopicItem } from '../api/learning-api'
import { TappableText } from '@/components/common/tappable-text'
import { WordLookupDrawer } from '@/components/common/word-lookup-drawer'
import { useRecordingPlaybackUrl } from '@/hooks/use-recording-playback-url'
import { discardUserRecording, LOCAL_RECORDING_SCHEME, saveUserRecording } from '@/lib/offline/user-recordings'

type ListeningPhase = 'prepare' | 'listen'

async function resolveListeningPaperPdfUrl({
  paperPdfAssetId,
  unitId,
  failMessage,
}: {
  paperPdfAssetId: string
  unitId?: string | null
  failMessage: string
}): Promise<string> {
  const asStringUrl = (value: unknown): string | null => {
    if (typeof value === 'string' && value.trim() && value !== OFFLINE_RESOURCE_MISSING) return value.trim()
    if (value instanceof URL) return value.href
    if (value && typeof value === 'object' && typeof (value as { uri?: unknown }).uri === 'string') {
      const uri = String((value as { uri: string }).uri).trim()
      return uri && uri !== OFFLINE_RESOURCE_MISSING ? uri : null
    }
    return null
  }

  // 已安装听力包：与 useTopicMediaUrl 同构，offlineOnly 按需 materialize，不静默打 COS
  if (hasAppFilesystem() && unitId) {
    try {
      const pack = await localDb.get<any>('downloaded_packs', unitId)
      if (pack) {
        const asset = pack?.manifest?.assets?.find(
          (item: any) => item.assetId === paperPdfAssetId || item.fileAssetId === paperPdfAssetId,
        )
        const packUrl = asStringUrl(asset?.url)
          || createFileAssetReference(paperPdfAssetId)
        const local = await assetCacheService.resolve({
          url: packUrl,
          assetId: paperPdfAssetId,
          fileAssetId: paperPdfAssetId,
          sha256: asset?.sha256,
          mimeType: asset?.mimeType ?? 'application/pdf',
          role: 'listening_paper_pdf',
          offlineOnly: true,
        }).catch(() => null)
        const localUrl = asStringUrl(local)
        if (localUrl) return localUrl
        throw new Error(failMessage)
      }
    } catch (error: any) {
      if (error?.message === failMessage) throw error
      // pack lookup failed — fall through to online for non-pack sessions
    }
  }

  let url = asStringUrl(getFileAssetContentUrl(paperPdfAssetId))
  try {
    const fresh = await getFileAssetPrivateUrl(paperPdfAssetId)
    const freshUrl = asStringUrl(fresh?.url)
    if (freshUrl) url = freshUrl
  } catch {
    // keep content URL
  }
  if (!url) throw new Error(failMessage)
  return url
}

export function ListeningSessionPage() {
  const isMobile = useIsMobile()
  if (!isMobile) {
    return (
      <DesktopLearningShell section="learning" asideMode="slot">
        <ListeningSessionPageContent />
      </DesktopLearningShell>
    )
  }
  return <ListeningSessionPageContent />
}

function ListeningSessionPageContent() {
  const { t } = useTranslation()
  const isMobile = useIsMobile()
  const navigate = useNavigate()
  const { topicId } = useParams<{ topicId: string }>()
  const [searchParams] = useSearchParams()
  const unitId = searchParams.get('unitId')
  const unit = useLearningStore((state) => state.unitDetail)
  const loading = useLearningStore((state) => state.unitDetailLoading)
  const fetchUnitDetail = useLearningStore((state) => state.fetchUnitDetail)
  const setImmersiveMode = useLayoutStore((state) => state.setImmersiveMode)
  const startPracticeSession = useListeningPracticeSessionStore((s) => s.startSession)
  const clearPracticeSession = useListeningPracticeSessionStore((s) => s.clearSession)
  const [phase, setPhase] = useState<ListeningPhase>(() => {
    const session = useListeningPracticeSessionStore.getState()
    if (session.active && session.topicId === topicId && session.unitId === unitId) return 'listen'
    return 'prepare'
  })
  const [guideOpen, setGuideOpen] = useState(false)
  /** 桌面试卷全屏：挡住 Dialog 的 outside/Escape，退出只回到 Dialog 试卷视图 */
  const [paperImmersive, setPaperImmersive] = useState(false)

  useEffect(() => {
    if (!unitId || unit?.id === unitId) return
    void fetchUnitDetail(unitId)
  }, [fetchUnitDetail, unit?.id, unitId])

  // Persist hydrate may finish after first paint — flip to listen when session matches.
  useEffect(() => {
    const apply = () => {
      const session = useListeningPracticeSessionStore.getState()
      if (session.active && session.topicId === topicId && session.unitId === unitId) {
        setPhase('listen')
      }
    }
    if (useListeningPracticeSessionStore.persist.hasHydrated()) apply()
    return useListeningPracticeSessionStore.persist.onFinishHydration(apply)
  }, [topicId, unitId])

  // Immersive (or host leave) cleared the practice session — drop back to prepare.
  useEffect(() => {
    return useListeningPracticeSessionStore.subscribe((session) => {
      if (session.active) return
      setPaperImmersive(false)
      setPhase((current) => (current === 'listen' ? 'prepare' : current))
    })
  }, [])

  useEffect(() => {
    // 移动端练习全屏；桌面 Dialog 同样沉浸，避免 Header 压住弹层
    setImmersiveMode(phase === 'listen')
    return () => setImmersiveMode(false)
  }, [phase, setImmersiveMode])

  const baseTopic = useMemo(() => unit?.trainingTopics.find((item) => item.id === topicId) ?? null, [topicId, unit?.trainingTopics])
  const topic = useTopicDocument(baseTopic)
  const { touch: touchListeningTimer } = useEffectivePracticeTimer({
    enabled: Boolean(unitId && topic && unit?.contentMode === 'listening'),
    sourceId: topicId ? `learning-listening:${topicId}` : null,
    scope: 'learning',
    idlePauseMs: 3 * 60_000,
  })

  const handleStart = useCallback(() => {
    if (!topicId || !unitId) return
    startPracticeSession({ topicId, unitId })
    setPhase('listen')
  }, [startPracticeSession, topicId, unitId])

  const handleClosePlayer = useCallback(() => {
    setPaperImmersive(false)
    clearPracticeSession()
    setPhase('prepare')
  }, [clearPracticeSession])

  // 不依赖浏览器历史栈：持久化恢复/冷启动进入时没有上一页，navigate(-1) 会无响应
  const backToPackPath = unitId ? `/learning/units/${unitId}` : '/learning'
  const handleBackToPack = useCallback(() => {
    clearPracticeSession()
    navigate(backToPackPath, { replace: true })
  }, [backToPackPath, clearPracticeSession, navigate])
  const handleLeavePrepare = handleBackToPack

  if (loading && (!unit || unit.id !== unitId)) return <MobilePageLoading rows={5} minHeightClassName="min-h-[100dvh]" />

  if (!unitId || !topic || unit?.contentMode !== 'listening') {
    return (
      <div className="flex min-h-[70dvh] flex-col items-center justify-center gap-4 px-8 text-center">
        <Headphones className="size-10 text-muted-foreground/35" />
        <div>
          <p className="font-medium text-foreground">{t('learning.listeningNotFound')}</p>
          <p className="mt-1 text-sm text-muted-foreground">{t('learning.backToPackHint')}</p>
        </div>
        <Button variant="secondary" className="border-0 shadow-none" onClick={handleBackToPack}>{t('learning.backToPack')}</Button>
      </div>
    )
  }

  const openGuide = () => setGuideOpen(true)
  const prepare = (
    <ListeningPreparePage
      topic={topic}
      unitId={unit.id}
      unitTitle={unit.title}
      onBack={handleLeavePrepare}
      onOpenGuide={openGuide}
      onStart={handleStart}
    />
  )
  const player = (
    <ListeningPlayerPage
      topic={topic}
      unitId={unit.id}
      unitTitle={unit.title}
      onClose={handleClosePlayer}
      onPlaybackProgress={touchListeningTimer}
      paperImmersive={paperImmersive}
      onPaperImmersiveChange={setPaperImmersive}
    />
  )
  const guide = (
    <PracticeVnDrawer
      open={guideOpen}
      onOpenChange={setGuideOpen}
      hideToggles
      unitId={unit.id}
      topicId={topic.id}
      teachingMarkdown={topic.teachingMarkdown?.trim() || topic.description?.trim() || ''}
    />
  )

  // 移动端 / iPad：保持原全屏层，不走桌面壳与 Dialog
  if (isMobile) {
    return (
      <>
        {phase === 'prepare' ? prepare : player}
        {guide}
      </>
    )
  }

  return (
    <>
      {prepare}
      <Dialog open={phase === 'listen'} onOpenChange={(open) => { if (!open) handleClosePlayer() }}>
        <DialogContent
          className="app-surface drawer-surface left-0 top-0 !z-[10000] flex h-[100dvh] w-screen max-w-none translate-x-0 translate-y-0 flex-col gap-0 overflow-hidden rounded-none p-0 md:left-[50%] md:top-[50%] md:h-[min(84vh,780px)] md:max-w-3xl md:translate-x-[-50%] md:translate-y-[-50%] md:rounded-2xl [&>button]:hidden"
          onPointerDownOutside={(event) => {
            if (paperImmersive) event.preventDefault()
          }}
          onInteractOutside={(event) => {
            if (paperImmersive) event.preventDefault()
          }}
          onFocusOutside={(event) => {
            if (paperImmersive) event.preventDefault()
          }}
          onEscapeKeyDown={(event) => {
            if (!paperImmersive) return
            event.preventDefault()
            setPaperImmersive(false)
          }}
        >
          <DialogTitle className="sr-only">{topic.title}</DialogTitle>
          <DialogDescription className="sr-only">{t('learning.listeningPractice')}</DialogDescription>
          {phase === 'listen' ? player : null}
        </DialogContent>
      </Dialog>
      {guide}
    </>
  )
}

function ListeningHeader({
  topic,
  unitTitle,
  onBack,
  backLabel,
  onSettingsOpen,
  paperViewActive,
  onPaperViewToggle,
  onPaperImmersiveOpen,
  className,
}: {
  topic: TrainingTopicItem
  unitTitle: string
  onBack: () => void
  backLabel?: string
  onSettingsOpen?: () => void
  /** 桌面：设置左侧 Switch 切换 Dialog 内试卷视图 */
  paperViewActive?: boolean
  onPaperViewToggle?: () => void
  /** 桌面：仅试卷视图时，设置左侧放大进入整页浏览器全屏 */
  onPaperImmersiveOpen?: () => void
  className?: string
}) {
  const { t } = useTranslation()
  return (
    <header className={cn('mb-4 flex min-h-10 items-center gap-3', className)}>
      <button type="button" onClick={onBack} className="flex size-10 shrink-0 items-center justify-center rounded-full bg-muted" aria-label={backLabel ?? t('learning.backToPack')}>
        <ArrowLeft className="size-4" />
      </button>
      <div className="flex min-h-10 min-w-0 flex-1 flex-col justify-center">
        <p className="truncate text-xs text-muted-foreground">{unitTitle}</p>
        <h1 className="truncate text-lg font-semibold tracking-tight text-foreground">{topic.title}</h1>
      </div>
      <Badge variant="secondary" className="shrink-0">{topic.difficulty}</Badge>
      {onPaperViewToggle && (
        <Switch
          checked={Boolean(paperViewActive)}
          onCheckedChange={() => onPaperViewToggle()}
          aria-label={paperViewActive ? t('learning.paperViewExit') : t('learning.paperViewEnter')}
          title={paperViewActive ? t('learning.paperViewExit') : t('learning.paperViewEnter')}
        />
      )}
      {paperViewActive && onPaperImmersiveOpen && (
        <button
          type="button"
          onClick={onPaperImmersiveOpen}
          aria-label={t('learning.paperImmersive')}
          title={t('learning.paperImmersive')}
          className="flex size-10 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground transition-colors hover:bg-muted/75 hover:text-foreground"
        >
          <Expand className="size-4" />
        </button>
      )}
      {onSettingsOpen && (
        <button
          type="button"
          onClick={onSettingsOpen}
          aria-label={t('learning.playbackSettings')}
          className="flex size-10 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground transition-colors hover:bg-muted/75 hover:text-foreground"
        >
          <Settings className="size-4" />
        </button>
      )}
    </header>
  )
}

function ListeningPreparePage({ topic, unitId, unitTitle, onBack, onOpenGuide, onStart }: { topic: TrainingTopicItem; unitId?: string | null; unitTitle: string; onBack: () => void; onOpenGuide: () => void; onStart: () => void }) {
  const { t } = useTranslation()
  const isMobile = useIsMobile()
  const asideSlot = useDesktopAsideSlot()
  const supportCount = (topic.vocabularies?.length ?? 0) + (topic.activeChunks?.length ?? 0) + (topic.sentencePatterns?.length ?? 0)
  const durationMinutes = Math.max(1, Math.round(topic.suggestedDurationSec / 60))
  const visibleVocabularies = topic.vocabularies ?? []
  const visibleChunks = topic.activeChunks ?? []
  const visiblePatterns = topic.sentencePatterns ?? []
  const paperPdfAssetId = typeof topic.contentConfig?.listening?.paperPdfAssetId === 'string'
    ? topic.contentConfig.listening.paperPdfAssetId.trim()
    : ''
  const showPaperPdf = Boolean(paperPdfAssetId)
  const [previewOpen, setPreviewOpen] = useState(false)
  const [previewUrl, setPreviewUrl] = useState<string | null>(null)
  const [previewLoading, setPreviewLoading] = useState(false)
  const [exportingPdf, setExportingPdf] = useState(false)
  const [previewZoomPage, setPreviewZoomPage] = useState<number | null>(null)

  const resolvePaperPdfUrl = useCallback(
    () => resolveListeningPaperPdfUrl({
      paperPdfAssetId,
      unitId,
      failMessage: t('learning.paperPdfOpenFailed'),
    }),
    [paperPdfAssetId, t, unitId],
  )

  const openPaperPdfPreview = async () => {
    if (!paperPdfAssetId) return
    setPreviewOpen(true)
    setPreviewLoading(true)
    setPreviewUrl(null)
    try {
      const url = await resolvePaperPdfUrl()
      setPreviewUrl(url)
    } catch (error: any) {
      toast.error(error?.message || t('learning.paperPdfOpenFailed'))
      setPreviewOpen(false)
    } finally {
      setPreviewLoading(false)
    }
  }

  const exportPaperPdf = async () => {
    if (!paperPdfAssetId || exportingPdf) return
    setExportingPdf(true)
    try {
      const url = previewUrl || await resolvePaperPdfUrl()
      const filename = 'cet4-listening-paper.pdf'
      if (hasAppFilesystem()) {
        const blob = isCachedPlaybackUrl(url) || url.startsWith('blob:') || url.startsWith('data:')
          ? await readLocalUrlBlob(url, 'application/pdf')
          : await (async () => {
            const response = await fetch(url)
            if (!response.ok) throw new Error(t('learning.paperPdfOpenFailed'))
            return response.blob()
          })()
        const bytes = new Uint8Array(await blob.arrayBuffer())
        let binary = ''
        for (let index = 0; index < bytes.length; index += 1) binary += String.fromCharCode(bytes[index]!)
        const file = await Filesystem.writeFile({
          path: `exports/${filename}`,
          data: btoa(binary),
          directory: Directory.Cache,
          recursive: true,
        })
        await Share.share({
          title: t('learning.paperPdfTitle'),
          url: file.uri,
          dialogTitle: t('learning.paperPdfDownload'),
        })
      } else {
        const anchor = document.createElement('a')
        anchor.href = url
        anchor.download = filename
        anchor.rel = 'noopener'
        document.body.appendChild(anchor)
        anchor.click()
        anchor.remove()
      }
    } catch (error: any) {
      toast.error(error?.message || t('learning.paperPdfOpenFailed'))
    } finally {
      setExportingPdf(false)
    }
  }

  const prepRail = (
    <section className={cn(!isMobile && 'flex h-full min-h-0 flex-col')}>
      <div className={cn('mb-3 flex items-end justify-between gap-3 px-1', !isMobile && 'shrink-0')}>
        <div>
          <h2 className="text-base font-semibold text-foreground">{t('learning.listeningPrep')}</h2>
          <p className="mt-0.5 text-xs text-muted-foreground">{t('learning.listeningPrepHint')}</p>
        </div>
        <Badge variant="secondary" className="rounded-full border-0 text-[11px] shadow-none">
          {t('learning.supportCount', { count: supportCount })}
        </Badge>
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
      <ListeningHeader
        topic={topic}
        unitTitle={unitTitle}
        onBack={onBack}
        className={!isMobile ? 'shrink-0' : undefined}
      />

      <div className={cn('space-y-5', !isMobile && 'min-h-0 flex-1 overflow-y-auto overscroll-contain scrollbar-hide')}>
        {(topic.description?.trim() || topic.teachingMarkdown?.trim()) && (
          <section className="rounded-lg bg-muted/30 p-4">
            <div className="mb-3 flex items-center gap-2">
              <Info className="size-4 text-primary" />
              <p className="text-sm font-semibold text-foreground">{t('learning.topicDescription')}</p>
            </div>
            {topic.description?.trim() && (
              <MarkdownRenderer
                content={topic.description}
                className="text-muted-foreground prose-p:my-0 prose-ul:my-1 prose-ol:my-1"
              />
            )}
            <Button variant="outline-primary" className="mt-4 min-h-11 w-full shadow-none" size="default" onClick={onOpenGuide}>
              <Headphones className="size-4" />
              {t('practiceVn.teaching')}
            </Button>
          </section>
        )}

        {isMobile ? prepRail : desktopPrepPortal}

        <section className="rounded-lg bg-accent/[0.06] p-4">
          <div className="mb-3 flex items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <Headphones className="size-4 text-accent" />
              <p className="text-sm font-semibold text-foreground">{t('learning.listeningPractice')}</p>
            </div>
            <span className="text-right text-xs leading-5 text-muted-foreground">
              {t('learning.minutesWithCount', { count: durationMinutes })} · {t('learning.sentenceCount', { count: topic.transcript?.length ?? 0 })}
            </span>
          </div>
          {topic.promptEn?.trim() && <p className="text-lg font-semibold leading-7 text-foreground">{topic.promptEn}</p>}
          {topic.promptZh?.trim() && <p className="mt-2 text-sm leading-6 text-muted-foreground">{topic.promptZh}</p>}
          {!(topic.promptEn?.trim() || topic.promptZh?.trim()) && <p className="text-sm leading-6 text-muted-foreground">{t('learning.listeningIntro')}</p>}
          {showPaperPdf ? (
            <div className="mt-4 flex gap-3">
              <Button
                className="min-h-11 flex-1 border-0 shadow-none"
                variant="secondary"
                size="default"
                disabled={previewLoading}
                onClick={() => void openPaperPdfPreview()}
              >
                {previewLoading ? <Loader2 className="mr-1.5 size-4 animate-spin" /> : <FileText className="mr-1.5 size-4" />}
                {t('learning.paperPdfView')}
              </Button>
              <Button
                className="min-h-11 flex-1 bg-accent text-accent-foreground hover:bg-accent/85"
                size="default"
                onClick={onStart}
              >
                {t('learning.startPractice')}
                <ChevronRight className="size-4" />
              </Button>
            </div>
          ) : (
            <Button size="lg" className="mt-4 w-full bg-accent text-accent-foreground hover:bg-accent/85" onClick={onStart}>
              {t('learning.startPractice')}
              <ChevronRight className="size-4" />
            </Button>
          )}
        </section>
      </div>

      <Dialog
        open={previewOpen}
        onOpenChange={(open) => {
          // Align teaching-doc preview: first dismiss zoom, keep list preview open.
          if (!open && previewZoomPage !== null) {
            setPreviewZoomPage(null)
            return
          }
          setPreviewOpen(open)
          if (!open) {
            setPreviewUrl(null)
            setPreviewLoading(false)
            setPreviewZoomPage(null)
          }
        }}
      >
        <DialogContent
          overlayClassName="!z-[10003]"
          onEscapeKeyDown={(event) => {
            if (previewZoomPage !== null) {
              event.preventDefault()
              setPreviewZoomPage(null)
            }
          }}
          className={cn(
            'app-surface drawer-surface [&>button:last-child]:top-[calc(0.75rem+env(safe-area-inset-top,0px))] !z-[10004] flex h-[100svh] max-w-none flex-col gap-0 overflow-hidden rounded-none border-0 p-0 text-foreground sm:h-[min(92svh,900px)] sm:max-w-[min(48rem,calc(100vw-2rem))] sm:rounded-2xl',
            previewZoomPage !== null && '[&>button:last-child]:hidden',
          )}
        >
          <DialogTitle className="sr-only">{t('learning.paperPdfTitle')}</DialogTitle>
          <div className="flex shrink-0 items-center gap-3 px-4 pb-3 pr-16 pt-[calc(0.75rem+env(safe-area-inset-top,0px))]">
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-semibold">{t('learning.paperPdfTitle')}</p>
              <p className="mt-0.5 text-xs text-muted-foreground">{t('learning.paperPdfPreviewHint')}</p>
            </div>
            <span className="shrink-0 rounded-full bg-primary/10 px-3 py-1 text-xs font-semibold text-primary">PDF</span>
          </div>
          <ListeningPaperPdfPreview
            url={previewOpen ? previewUrl : null}
            loading={previewLoading}
            title={t('learning.paperPdfTitle')}
            zoomPage={previewZoomPage}
            onZoomPageChange={setPreviewZoomPage}
          />
          <div className="shrink-0 px-5 pb-[calc(1rem+env(safe-area-inset-bottom,0px))] pt-4">
            <Button
              className="h-12 w-full rounded-xl text-base font-semibold shadow-none hover:shadow-none active:shadow-none"
              onClick={() => void exportPaperPdf()}
              disabled={exportingPdf || previewLoading || !previewUrl}
            >
              {exportingPdf ? <Loader2 className="animate-spin" data-icon="inline-start" /> : <Download data-icon="inline-start" />}
              {exportingPdf ? t('learning.paperPdfExporting') : t('learning.paperPdfDownload')}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  )
}

// ── 倍速选项 ────────────────────────────────────────────────────────────────
const SPEED_OPTIONS = [0.5, 0.6, 0.8, 1, 1.2, 1.4, 1.8, 2.0] as const

function formatSpeed(rate: number) {
  return rate === 1 ? '1x' : `${rate}x`
}

type ListeningTranscriptRowProps = {
  segment: ListeningTranscriptSegment
  index: number
  isActive: boolean
  displayMode: DisplayMode
  showCurrentTranslation: boolean
  onSeek: (index: number) => void
  onWordLookup?: (word: string) => void
}

const ListeningTranscriptRow = memo(function ListeningTranscriptRow({
  segment,
  index,
  isActive,
  displayMode,
  showCurrentTranslation,
  onSeek,
  onWordLookup,
}: ListeningTranscriptRowProps) {
  const isGap = /^\[间隔/.test(String(segment.text ?? '').trim())
  const showText = displayMode === 'original' || displayMode === 'bilingual'
  const showTranslation = displayMode === 'bilingual'
    || displayMode === 'translation'
    || (displayMode === 'original' && isActive && showCurrentTranslation)
  return (
    <button
      type="button"
      data-si={index}
      onClick={() => onSeek(index)}
      className={cn(
        'mb-1.5 flex w-full gap-3 rounded-xl px-3 py-3 text-left transition-colors',
        isActive ? 'bg-primary/10' : '[@media(hover:hover)]:hover:bg-muted/60',
        isGap && !isActive && 'bg-muted/40',
      )}
    >
      <span className="min-w-0 flex-1">
        {showText && (
          <TappableText
            text={segment.text}
            onWordLookup={isGap ? undefined : onWordLookup}
            className={cn(
              'block text-lg font-medium leading-8 transition-colors',
              isGap && 'italic text-muted-foreground',
              !isGap && isActive && 'font-semibold text-primary',
              !isGap && !isActive && 'text-foreground',
            )}
          />
        )}
        {showTranslation && segment.translation && (
          <span
            className={cn(
              'block text-base leading-7 transition-colors',
              showText && 'mt-1',
              isActive ? 'text-primary/75' : 'text-muted-foreground',
            )}
          >
            {segment.translation}
          </span>
        )}
      </span>
    </button>
  )
})

/**
 * 等原生会话产生第一个 run（快照带 runId）。load 刚返回时会话处于 preparing，没有 run；
 * 超时 / 会话失败 / 被取消返回 null，调用方降级为从头播放。
 */
function waitForNativeRun(
  sessionId: string,
  isCancelled: () => boolean,
  timeoutMs = 8000,
): Promise<NonNullable<ReturnType<typeof learningAudioClient.getSnapshot>> | null> {
  const check = () => {
    const snapshot = learningAudioClient.getSnapshot()
    if (!snapshot || snapshot.sessionId !== sessionId) return { done: true, snapshot: null }
    if (snapshot.runId) return { done: true, snapshot }
    if (snapshot.status === 'failed') return { done: true, snapshot: null }
    return { done: false, snapshot: null }
  }
  const first = check()
  if (first.done) return Promise.resolve(first.snapshot)
  return new Promise((resolve) => {
    let finished = false
    let unsubscribe: () => void = () => undefined
    const finish = (value: ReturnType<typeof check>['snapshot']) => {
      if (finished) return
      finished = true
      clearTimeout(timer)
      unsubscribe()
      resolve(value)
    }
    const timer = setTimeout(() => finish(null), timeoutMs)
    unsubscribe = learningAudioClient.subscribe(() => {
      if (isCancelled()) return finish(null)
      const result = check()
      if (result.done) finish(result.snapshot)
    })
  })
}

// ── 听力学练播放页 ──────────────────────────────────────────────────────────

function ListeningPlayerPage({
  topic,
  unitId,
  unitTitle,
  onClose,
  onPlaybackProgress,
  paperImmersive = false,
  onPaperImmersiveChange,
}: {
  topic: TrainingTopicItem
  unitId?: string | null
  unitTitle: string
  onClose: () => void
  onPlaybackProgress: () => void
  paperImmersive?: boolean
  onPaperImmersiveChange?: (open: boolean) => void
}) {
  const { t } = useTranslation()
  const isMobile = useIsMobile()
  const audioRef = useRef<HTMLAudioElement>(null)
  const virtuosoRef = useRef<VirtuosoHandle>(null)
  const followActiveRef = useRef(true)
  const programmaticScrollRef = useRef(false)
  const programmaticScrollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const runIdRef = useRef<string | null>(null)
  const nativeSessionIdRef = useRef<string | null>(null)
  /** 上次播放位置已恢复（或确认无需恢复）后才允许写入，避免初始 0 覆盖已存进度 */
  const resumeReadyRef = useRef(false)
  const currentMsRef = useRef(0)
  const lastResumeSavedAtRef = useRef(0)
  const segments = topic.transcript ?? []
  const totalDurationMs = segments.length > 0 ? segments[segments.length - 1].endMs : 0
  const useNativeAudio = isCapacitorMobile() && Boolean(topic.mediaAssetId)
  const paperPdfAssetId = typeof topic.contentConfig?.listening?.paperPdfAssetId === 'string'
    ? topic.contentConfig.listening.paperPdfAssetId.trim()
    : ''
  const canUsePaperView = !isMobile && Boolean(paperPdfAssetId)

  // 音频地址：Web 直接用签名 URL；移动端离线包按 mediaAssetId 解析本地文件
  const { mediaUrl, resolving: resolvingWeb } = useTopicMediaUrl(topic, unitId)

  const [currentMs, setCurrentMs] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [intensiveMode, setIntensiveMode] = useState(false)
  const [shadowOpen, setShadowOpen] = useState(false)
  const [speedExpanded, setSpeedExpanded] = useState(false)
  const [playbackRate, setPlaybackRate] = useState(1)
  const [nativeReady, setNativeReady] = useState(false)
  const [nativeLoading, setNativeLoading] = useState(useNativeAudio)
  const [nativeError, setNativeError] = useState<string | null>(null)

  const [displayMode, setDisplayMode] = useState<DisplayMode>('bilingual')
  const [showCurrentTranslation, setShowCurrentTranslation] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [loopMode, setLoopMode] = useState<LoopMode>('1')
  const [gapSeconds, setGapSeconds] = useState(2)
  const [autoNextSentence, setAutoNextSentence] = useState(false)
  const scrubbingRef = useRef(false)
  const shadowCueEndMsRef = useRef<number | null>(null)
  const shadowResumeMsRef = useRef(0)
  const [shadowPlayingSentence, setShadowPlayingSentence] = useState(false)
  const [shadowSegmentIndex, setShadowSegmentIndex] = useState(0)
  const [paperView, setPaperView] = useState(false)
  const [paperUrl, setPaperUrl] = useState<string | null>(null)
  const [paperLoading, setPaperLoading] = useState(false)
  const [followActive, setFollowActive] = useState(true)
  const [lookupWord, setLookupWord] = useState<string | null>(null)
  const [lookupOpen, setLookupOpen] = useState(false)
  // 精听：文案/切句钉在句索引上，避免 seek 过程中 currentMs 回跳导致文字频闪
  const [intensiveIndex, setIntensiveIndex] = useState(0)
  const intensiveTouchStartX = useRef(0)
  const intensiveTouchStartY = useRef(0)
  const intensiveTouchStartAt = useRef(0)
  const intensiveTouchAxis = useRef<'pending' | 'horizontal' | 'vertical'>('pending')
  const intensiveTapHandledAt = useRef(0)
  const intensiveLoopCooldownUntil = useRef(0)
  /** 当前句已播放轮次（1-based）；切句 / 重播时重置 */
  const intensiveRoundRef = useRef(1)
  const intensiveGapTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const setPaperImmersive = useCallback((open: boolean) => {
    onPaperImmersiveChange?.(open)
  }, [onPaperImmersiveChange])

  const activeIndex = useMemo(() => {
    if (segments.length === 0) return 0
    const idx = segments.findIndex((s) => currentMs >= s.startMs && currentMs < s.endMs)
    if (idx >= 0) return idx
    for (let i = segments.length - 1; i >= 0; i--) {
      if (segments[i].startMs <= currentMs) return i
    }
    return 0
  }, [currentMs, segments])

  const activeSegment = segments[activeIndex]
  const intensiveSegment = segments[intensiveIndex] ?? activeSegment
  const navIndex = intensiveMode ? intensiveIndex : activeIndex
  const hasPrev = navIndex > 0
  const hasNext = navIndex < segments.length - 1
  const audioAvailable = useNativeAudio ? nativeReady : Boolean(mediaUrl)
  const resolving = useNativeAudio ? nativeLoading : resolvingWeb

  // iOS：LearningAudio continuous 会话（不依赖 mediaUrl 变化重载，避免 stop/load 抢 revision）
  useEffect(() => {
    if (!useNativeAudio || !topic.mediaAssetId || !unitId) return
    let cancelled = false
    setNativeLoading(true)
    setNativeError(null)
    setNativeReady(false)

    const applySnapshot = (snapshot: NonNullable<ReturnType<typeof learningAudioClient.getSnapshot>>) => {
      runIdRef.current = snapshot.runId
      if (!scrubbingRef.current) {
        setCurrentMs(snapshot.positionMs)
      }
      setPlaying(snapshot.status === 'playing' || (snapshot.desiredPlaying && snapshot.status === 'waiting'))
      onPlaybackProgress()
    }

    const unsubscribe = learningAudioClient.subscribe(() => {
      const snapshot = learningAudioClient.getSnapshot()
      const ownedSessionId = nativeSessionIdRef.current
      if (!ownedSessionId) return
      // Session torn down elsewhere (handoff / account switch) — unlock UI from stale "ready".
      if (!snapshot?.sessionId || snapshot.sessionId !== ownedSessionId) {
        nativeSessionIdRef.current = null
        runIdRef.current = null
        setNativeReady(false)
        setPlaying(false)
        return
      }
      applySnapshot(snapshot)
    })

    void (async () => {
      try {
        // Soft remount: attach existing continuous session for this topic instead of reload/stop.
        const existing = learningAudioClient.getSnapshot()
        if (existing?.sessionId && existing.itemId === topic.id) {
          if (cancelled) return
          nativeSessionIdRef.current = existing.sessionId
          applySnapshot(existing)
          resumeReadyRef.current = true
          setNativeReady(true)
          setNativeError(null)
          setNativeLoading(false)
          return
        }

        const built = await buildContinuousListeningManifest({
          unitId,
          topicId: topic.id,
          title: topic.title || unitTitle,
          mediaAssetId: topic.mediaAssetId!,
          mediaUrl: typeof mediaUrl === 'string' ? mediaUrl : null,
          cues: segments.map((segment) => ({
            startMs: segment.startMs,
            endMs: segment.endMs,
            text: segment.text,
            translation: segment.translation,
          })),
          settings: {
            speechRate: toNativeSpeechRate(playbackRate),
            // 精听循环由前端按句控制，原生会话保持整轨不循环
            loopMode: 'off',
          },
        })
        if (cancelled) return
        const snapshot = await learningAudioClient.load(built.relativePath, built.settings, topic.id)
        if (cancelled) {
          // Page remounted while load finished — keep session if practice store still owns this topic.
          const store = useListeningPracticeSessionStore.getState()
          const keepAlive = store.active && store.topicId === topic.id && store.unitId === unitId
          if (!keepAlive && snapshot.sessionId) {
            void learningAudioClient.commandInSession(snapshot.sessionId, { type: 'stop' }).catch(() => undefined)
          }
          return
        }
        nativeSessionIdRef.current = snapshot.sessionId
        applySnapshot(snapshot)
        // 新载入的会话：恢复上次播放位置（只定位，不自动播放）
        // 注意：load 返回的快照还处于 preparing，此时原生还没有 run（runId 为 null），
        // 必须等第一条带 runId 的快照出现后才能 seek，否则恢复会被静默跳过。
        const resumeMs = readListeningResumePosition(topic.id, totalDurationMs)
        if (resumeMs > 0 && snapshot.sessionId) {
          const ready = await waitForNativeRun(snapshot.sessionId, () => cancelled)
          if (cancelled) return
          if (ready?.runId) {
            try {
              const seeked = await learningAudioClient.commandInSession(snapshot.sessionId, {
                type: 'seek',
                runId: ready.runId,
                positionMs: resumeMs,
              })
              if (cancelled) return
              applySnapshot(seeked)
              // seek 命令返回的快照可能仍是定位前的位置；先按目标位置显示，
              // 避免随后把 0 当作最新进度写回、覆盖已保存的记录。
              if (seeked.positionMs < resumeMs - 500) {
                currentMsRef.current = resumeMs
                setCurrentMs(resumeMs)
              }
            } catch {
              // 定位失败则从头开始
            }
          }
        }
        resumeReadyRef.current = true
        setNativeReady(true)
        setNativeError(null)
      } catch (error) {
        if (cancelled) return
        setNativeError(playbackFailureMessage(error) || t('learning.audioUnavailable'))
        setNativeReady(false)
      } finally {
        if (!cancelled) setNativeLoading(false)
      }
    })()

    return () => {
      cancelled = true
      unsubscribe()
      const sessionId = nativeSessionIdRef.current
      nativeSessionIdRef.current = null
      const store = useListeningPracticeSessionStore.getState()
      const keepAlive = store.active && store.topicId === topic.id && store.unitId === unitId
      // Soft remount of the same active practice session must not stop native audio.
      if (sessionId && !keepAlive) {
        void learningAudioClient.commandInSession(sessionId, { type: 'stop' }).catch(() => undefined)
      }
    }
    // Intentionally omit mediaUrl: native resolves from mediaAssetId / deferred pack.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [useNativeAudio, topic.id, topic.mediaAssetId, unitId])

  // 记忆播放位置：节流写入 + 暂停/切后台/卸载时落盘
  useEffect(() => {
    currentMsRef.current = currentMs
    if (!resumeReadyRef.current) return
    const now = Date.now()
    if (now - lastResumeSavedAtRef.current < 1500) return
    lastResumeSavedAtRef.current = now
    saveListeningResumePosition(topic.id, currentMs, totalDurationMs)
  }, [currentMs, topic.id, totalDurationMs])

  useEffect(() => {
    const flush = () => {
      if (!resumeReadyRef.current) return
      saveListeningResumePosition(topic.id, currentMsRef.current, totalDurationMs)
    }
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') flush()
    }
    window.addEventListener('pagehide', flush)
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      window.removeEventListener('pagehide', flush)
      document.removeEventListener('visibilitychange', onVisibility)
      flush()
    }
  }, [topic.id, totalDurationMs])

  // Web HTML 倍速
  useEffect(() => {
    if (useNativeAudio) return
    if (audioRef.current) audioRef.current.playbackRate = playbackRate
  }, [playbackRate, useNativeAudio])

  // Native 倍速 → LearningAudio settings
  useEffect(() => {
    if (!useNativeAudio || !nativeReady || !nativeSessionIdRef.current) return
    const sessionId = nativeSessionIdRef.current
    void learningAudioClient.commandInSession(sessionId, {
      type: 'updateSettings',
      settings: { speechRate: toNativeSpeechRate(playbackRate) },
    }).catch(() => undefined)
  }, [nativeReady, playbackRate, useNativeAudio])

  const markProgrammaticScroll = useCallback(() => {
    programmaticScrollRef.current = true
    if (programmaticScrollTimerRef.current) clearTimeout(programmaticScrollTimerRef.current)
    programmaticScrollTimerRef.current = setTimeout(() => {
      programmaticScrollRef.current = false
      programmaticScrollTimerRef.current = null
    }, 900)
  }, [])

  const scrollToActiveSentence = useCallback((index: number) => {
    markProgrammaticScroll()
    virtuosoRef.current?.scrollToIndex({ index, align: 'center', behavior: 'smooth' })
  }, [markProgrammaticScroll])

  const pauseFollowActive = useCallback(() => {
    if (!followActiveRef.current) return
    followActiveRef.current = false
    setFollowActive(false)
  }, [])

  const resumeFollowActive = useCallback(() => {
    followActiveRef.current = true
    setFollowActive(true)
    scrollToActiveSentence(activeIndex)
  }, [activeIndex, scrollToActiveSentence])

  const onTranscriptScrolling = useCallback((scrolling: boolean) => {
    if (!scrolling || programmaticScrollRef.current) return
    pauseFollowActive()
  }, [pauseFollowActive])

  useEffect(() => () => {
    if (programmaticScrollTimerRef.current) clearTimeout(programmaticScrollTimerRef.current)
  }, [])

  // 高亮句滚入视口（Virtuoso）。用户手动滚动后暂停跟滚；跟读播放原句时也不要跟滚。
  useEffect(() => {
    if (!followActive || intensiveMode || shadowOpen || shadowPlayingSentence) return
    scrollToActiveSentence(activeIndex)
  }, [activeIndex, followActive, intensiveMode, scrollToActiveSentence, shadowOpen, shadowPlayingSentence])

  const onTimeUpdate = useCallback(() => {
    const audio = audioRef.current
    if (!audio) return
    onPlaybackProgress()
    if (scrubbingRef.current) return
    setCurrentMs(audio.currentTime * 1000)
  }, [onPlaybackProgress])

  // Web：元数据就绪后恢复上次位置（只定位，不自动播放）
  const onLoadedMetadata = useCallback(() => {
    const audio = audioRef.current
    if (audio) {
      const resumeMs = readListeningResumePosition(topic.id, totalDurationMs)
      if (resumeMs > 0) {
        audio.currentTime = resumeMs / 1000
        currentMsRef.current = resumeMs
        setCurrentMs(resumeMs)
      }
    }
    resumeReadyRef.current = true
  }, [topic.id, totalDurationMs])

  const onPause = useCallback(() => {
    setPlaying(false)
    if (resumeReadyRef.current) {
      saveListeningResumePosition(topic.id, currentMsRef.current, totalDurationMs)
    }
  }, [topic.id, totalDurationMs])

  const nativeCommand = useCallback(async (action: Parameters<typeof learningAudioClient.command>[0]) => {
    const sessionId = nativeSessionIdRef.current || learningAudioClient.getSnapshot()?.sessionId
    if (!sessionId) throw new Error(t('learning.audioUnavailable'))
    return learningAudioClient.commandInSession(sessionId, action)
  }, [t])

  const nativeSeekMs = useCallback(async (ms: number, andPlay = false) => {
    const runId = runIdRef.current || learningAudioClient.getSnapshot()?.runId
    if (!runId) return
    setCurrentMs(ms)
    await nativeCommand({ type: 'seek', runId, positionMs: ms })
    if (andPlay) await nativeCommand({ type: 'play' })
  }, [nativeCommand])

  const clearIntensiveGapTimer = useCallback(() => {
    if (intensiveGapTimerRef.current) {
      clearTimeout(intensiveGapTimerRef.current)
      intensiveGapTimerRef.current = null
    }
  }, [])

  const seekAndPlayMs = useCallback((ms: number) => {
    if (useNativeAudio) {
      void nativeSeekMs(ms, true).catch((error) => {
        toast.error(playbackFailureMessage(error) || t('learning.audioUnavailable'))
      })
      return
    }
    const audio = audioRef.current
    if (!audio) return
    audio.currentTime = ms / 1000
    setCurrentMs(ms)
    void audio.play()
  }, [nativeSeekMs, t, useNativeAudio])

  const pauseMainPlayback = useCallback(() => {
    clearIntensiveGapTimer()
    shadowCueEndMsRef.current = null
    setShadowPlayingSentence(false)
    if (useNativeAudio) {
      void nativeCommand({ type: 'pause' }).catch(() => undefined)
    } else {
      audioRef.current?.pause()
    }
    setPlaying(false)
  }, [clearIntensiveGapTimer, nativeCommand, useNativeAudio])

  const scheduleAfterIntensiveGap = useCallback((action: () => void) => {
    clearIntensiveGapTimer()
    const delayMs = Math.max(0, gapSeconds) * 1000
    if (delayMs <= 0) {
      action()
      return
    }
    intensiveGapTimerRef.current = setTimeout(() => {
      intensiveGapTimerRef.current = null
      action()
    }, delayMs)
  }, [clearIntensiveGapTimer, gapSeconds])

  const resetIntensiveRound = useCallback(() => {
    intensiveRoundRef.current = 1
    intensiveLoopCooldownUntil.current = Date.now() + 350
    clearIntensiveGapTimer()
  }, [clearIntensiveGapTimer])

  // 非精听：整轨播完即停（循环设置只服务精听）
  useEffect(() => {
    if (intensiveMode || !playing || segments.length === 0) return
    const last = segments[segments.length - 1]
    if (!last) return
    if (currentMs < last.endMs - 40) return
    pauseMainPlayback()
  }, [currentMs, intensiveMode, pauseMainPlayback, playing, segments])

  // 精听：按循环次数 + 间隔 + 自动下一句处理句尾
  useEffect(() => {
    if (!intensiveMode || !playing || shadowOpen || lookupOpen) return
    const segment = segments[intensiveIndex]
    if (!segment) return
    if (currentMs < segment.endMs - 40) return
    if (Date.now() < intensiveLoopCooldownUntil.current) return
    if (intensiveGapTimerRef.current) return

    intensiveLoopCooldownUntil.current = Date.now() + 350
    // 立刻停，避免连读冲进下一句
    if (useNativeAudio) {
      void nativeCommand({ type: 'pause' }).catch(() => undefined)
    } else {
      audioRef.current?.pause()
    }
    setPlaying(false)

    const maxLoops = loopMode === 'infinite' ? Number.POSITIVE_INFINITY : Number(loopMode)
    const shouldLoopAgain = loopMode === 'infinite' || intensiveRoundRef.current < maxLoops
    const canAutoNext = autoNextSentence && loopMode !== 'infinite' && intensiveIndex < segments.length - 1

    if (shouldLoopAgain) {
      intensiveRoundRef.current += 1
      scheduleAfterIntensiveGap(() => {
        intensiveLoopCooldownUntil.current = Date.now() + 350
        seekAndPlayMs(segment.startMs)
      })
      return
    }

    intensiveRoundRef.current = 1
    if (canAutoNext) {
      const nextIndex = intensiveIndex + 1
      const next = segments[nextIndex]
      scheduleAfterIntensiveGap(() => {
        if (!next) return
        setIntensiveIndex(nextIndex)
        intensiveLoopCooldownUntil.current = Date.now() + 350
        seekAndPlayMs(next.startMs)
      })
      return
    }

    // 播完停在当前句开头，方便点屏幕重播
    void (async () => {
      if (useNativeAudio) {
        await nativeSeekMs(segment.startMs, false).catch(() => undefined)
      } else if (audioRef.current) {
        audioRef.current.currentTime = segment.startMs / 1000
        setCurrentMs(segment.startMs)
      }
    })()
  }, [
    autoNextSentence,
    currentMs,
    intensiveIndex,
    intensiveMode,
    lookupOpen,
    loopMode,
    nativeCommand,
    nativeSeekMs,
    playing,
    scheduleAfterIntensiveGap,
    seekAndPlayMs,
    segments,
    shadowOpen,
    useNativeAudio,
  ])

  useEffect(() => () => {
    clearIntensiveGapTimer()
  }, [clearIntensiveGapTimer])

  const togglePlay = useCallback(() => {
    clearIntensiveGapTimer()
    if (useNativeAudio) {
      void nativeCommand({ type: playing ? 'pause' : 'play' }).catch((error) => {
        toast.error(playbackFailureMessage(error) || t('learning.audioUnavailable'))
      })
      return
    }
    const audio = audioRef.current
    if (!audio) return
    if (playing) audio.pause()
    else void audio.play()
  }, [clearIntensiveGapTimer, nativeCommand, playing, t, useNativeAudio])

  const goToPrev = useCallback(() => {
    const index = intensiveMode ? intensiveIndex : activeIndex
    if (index <= 0) return
    const prevIndex = index - 1
    const prev = segments[prevIndex]
    if (!prev) return
    if (intensiveMode) {
      setIntensiveIndex(prevIndex)
      resetIntensiveRound()
    }
    if (useNativeAudio) {
      void nativeSeekMs(prev.startMs, true)
      return
    }
    const audio = audioRef.current
    if (!audio) return
    audio.currentTime = prev.startMs / 1000
    setCurrentMs(prev.startMs)
    if (!playing) void audio.play()
  }, [activeIndex, intensiveIndex, intensiveMode, nativeSeekMs, playing, resetIntensiveRound, segments, useNativeAudio])

  const goToNext = useCallback(() => {
    const index = intensiveMode ? intensiveIndex : activeIndex
    if (index >= segments.length - 1) return
    const nextIndex = index + 1
    const next = segments[nextIndex]
    if (!next) return
    if (intensiveMode) {
      setIntensiveIndex(nextIndex)
      resetIntensiveRound()
    }
    if (useNativeAudio) {
      void nativeSeekMs(next.startMs, true)
      return
    }
    const audio = audioRef.current
    if (!audio) return
    audio.currentTime = next.startMs / 1000
    setCurrentMs(next.startMs)
    if (!playing) void audio.play()
  }, [activeIndex, intensiveIndex, intensiveMode, nativeSeekMs, playing, resetIntensiveRound, segments, useNativeAudio])

  const replayIntensiveSentence = useCallback(() => {
    const segment = segments[intensiveIndex]
    if (!segment) return
    resetIntensiveRound()
    seekAndPlayMs(segment.startMs)
  }, [intensiveIndex, resetIntensiveRound, segments, seekAndPlayMs])

  const toggleIntensiveMode = useCallback(() => {
    setIntensiveMode((wasOn) => {
      if (wasOn) {
        clearIntensiveGapTimer()
        setSettingsOpen(false)
        return false
      }
      setIntensiveIndex(activeIndex)
      intensiveRoundRef.current = 1
      intensiveLoopCooldownUntil.current = Date.now() + 350
      clearIntensiveGapTimer()
      return true
    })
  }, [activeIndex, clearIntensiveGapTimer])

  // 精听：左右滑切句；短按重播当前句（长按查词不触发）
  const onIntensiveTouchStart = useCallback((event: ReactTouchEvent) => {
    if (event.touches.length !== 1) {
      intensiveTouchAxis.current = 'vertical'
      return
    }
    intensiveTouchStartX.current = event.touches[0].clientX
    intensiveTouchStartY.current = event.touches[0].clientY
    intensiveTouchStartAt.current = Date.now()
    intensiveTouchAxis.current = 'pending'
  }, [])

  const onIntensiveTouchMove = useCallback((event: ReactTouchEvent) => {
    if (intensiveTouchAxis.current !== 'pending' || event.touches.length !== 1) return
    const deltaX = event.touches[0].clientX - intensiveTouchStartX.current
    const deltaY = event.touches[0].clientY - intensiveTouchStartY.current
    if (Math.hypot(deltaX, deltaY) < 12) return
    intensiveTouchAxis.current = Math.abs(deltaX) > Math.abs(deltaY) * 1.25 ? 'horizontal' : 'vertical'
  }, [])

  const onIntensiveTouchEnd = useCallback((event: ReactTouchEvent) => {
    const deltaX = event.changedTouches[0].clientX - intensiveTouchStartX.current
    const deltaY = event.changedTouches[0].clientY - intensiveTouchStartY.current
    const axis = intensiveTouchAxis.current
    intensiveTouchAxis.current = 'pending'

    if (axis === 'horizontal') {
      if (Math.abs(deltaX) < 64 || Math.abs(deltaX) <= Math.abs(deltaY) * 1.25) return
      if (deltaX > 0) goToPrev()
      else goToNext()
      return
    }

    // 短按且几乎未移动 → 重播；避开长按查词（~500ms）与滑动
    const elapsed = Date.now() - intensiveTouchStartAt.current
    if (axis === 'vertical' && Math.hypot(deltaX, deltaY) >= 12) return
    if (elapsed >= 350 || Math.hypot(deltaX, deltaY) >= 12) return
    if (lookupOpen) return
    intensiveTapHandledAt.current = Date.now()
    replayIntensiveSentence()
  }, [goToNext, goToPrev, lookupOpen, replayIntensiveSentence])

  const onIntensiveClick = useCallback(() => {
    // 移动端 touchend 已处理；忽略随后的合成 click，避免连播两次
    if (Date.now() - intensiveTapHandledAt.current < 500) return
    if (lookupOpen) return
    replayIntensiveSentence()
  }, [lookupOpen, replayIntensiveSentence])

  const handlePlayerBack = useCallback(() => {
    if (intensiveMode) {
      clearIntensiveGapTimer()
      setSettingsOpen(false)
      setIntensiveMode(false)
      return
    }
    onClose()
  }, [clearIntensiveGapTimer, intensiveMode, onClose])

  const seekTo = useCallback((index: number) => {
    if (index < 0 || index >= segments.length) return
    const target = segments[index].startMs
    if (useNativeAudio) {
      void nativeSeekMs(target, true)
      return
    }
    const audio = audioRef.current
    if (!audio) return
    audio.currentTime = target / 1000
    setCurrentMs(target)
    void audio.play()
  }, [nativeSeekMs, segments, useNativeAudio])

  // Drag: pause + preview UI. Commit: always seek then play.
  const handleSeekPreview = useCallback((value: number[]) => {
    const ms = value[0]
    if (!Number.isFinite(ms)) return
    if (!scrubbingRef.current) {
      scrubbingRef.current = true
      if (useNativeAudio) {
        void nativeCommand({ type: 'pause' }).catch(() => undefined)
      } else {
        audioRef.current?.pause()
      }
      setPlaying(false)
    }
    setCurrentMs(ms)
  }, [nativeCommand, useNativeAudio])

  const handleSeekCommit = useCallback((value: number[]) => {
    const ms = value[0]
    if (!Number.isFinite(ms)) return
    scrubbingRef.current = false
    shadowCueEndMsRef.current = null
    setShadowPlayingSentence(false)
    if (useNativeAudio) {
      void nativeSeekMs(ms, true).catch((error) => {
        toast.error(playbackFailureMessage(error) || t('learning.audioUnavailable'))
      })
      return
    }
    const audio = audioRef.current
    if (!audio) return
    audio.currentTime = ms / 1000
    setCurrentMs(ms)
    void audio.play()
  }, [nativeSeekMs, t, useNativeAudio])

  const openWordLookup = useCallback((word: string) => {
    const next = word.trim()
    if (!next) return
    // Pause in the same gesture (mobile + desktop) before the drawer/dialog paints.
    pauseMainPlayback()
    setLookupWord(next)
    setLookupOpen(true)
  }, [pauseMainPlayback])

  const shadowSegment = segments[shadowSegmentIndex] ?? activeSegment
  // 跟读模式下 list 高亮钉在打开 drawer 时的句子，不跟 currentMs 漂移。
  const listActiveIndex = shadowOpen ? shadowSegmentIndex : activeIndex

  const seekPausedToMs = useCallback(async (ms: number) => {
    if (useNativeAudio) {
      await nativeCommand({ type: 'pause' }).catch(() => undefined)
      await nativeSeekMs(ms, false).catch(() => undefined)
    } else {
      const audio = audioRef.current
      audio?.pause()
      if (audio) {
        audio.currentTime = ms / 1000
        setCurrentMs(ms)
      }
    }
    setPlaying(false)
  }, [nativeCommand, nativeSeekMs, useNativeAudio])

  const openShadowDrawer = useCallback(() => {
    const index = activeIndex
    const segment = segments[index]
    // Keep exit position inside this sentence so closing never snaps the list to the next cue.
    const resumeMs = segment
      ? Math.min(Math.max(currentMs, segment.startMs), Math.max(segment.startMs, segment.endMs - 120))
      : currentMs
    shadowResumeMsRef.current = resumeMs
    setShadowSegmentIndex(index)
    setShadowOpen(true)
  }, [activeIndex, currentMs, segments])

  const setShadowSentenceIndex = useCallback((index: number) => {
    if (index < 0 || index >= segments.length) return
    const segment = segments[index]
    shadowCueEndMsRef.current = null
    setShadowPlayingSentence(false)
    setShadowSegmentIndex(index)
    if (segment) {
      shadowResumeMsRef.current = segment.startMs
      setCurrentMs(segment.startMs)
      void seekPausedToMs(segment.startMs)
    }
  }, [segments, seekPausedToMs])

  const closeShadowDrawer = useCallback(() => {
    shadowCueEndMsRef.current = null
    setShadowPlayingSentence(false)
    const resumeMs = shadowResumeMsRef.current
    // Sync UI position before unlocking list highlight, then restore native/web audio head.
    setCurrentMs(resumeMs)
    setPlaying(false)
    setShadowOpen(false)
    void seekPausedToMs(resumeMs)
  }, [seekPausedToMs])

  // Open shadowing drawer → pause main continuous playback immediately.
  useEffect(() => {
    if (!shadowOpen) {
      shadowCueEndMsRef.current = null
      setShadowPlayingSentence(false)
      return
    }
    pauseMainPlayback()
  }, [pauseMainPlayback, shadowOpen])

  // Open word lookup → pause main continuous playback.
  useEffect(() => {
    if (!lookupOpen) return
    pauseMainPlayback()
  }, [lookupOpen, pauseMainPlayback])

  const playShadowSentence = useCallback(() => {
    const segment = segments[shadowSegmentIndex]
    if (!segment) return
    if (shadowPlayingSentence) {
      pauseMainPlayback()
      return
    }
    // Stop before cue end so continuous audio does not spill into the next sentence.
    shadowCueEndMsRef.current = Math.max(segment.startMs, segment.endMs - 80)
    setShadowPlayingSentence(true)
    if (useNativeAudio) {
      void nativeSeekMs(segment.startMs, true).catch((error) => {
        shadowCueEndMsRef.current = null
        setShadowPlayingSentence(false)
        toast.error(playbackFailureMessage(error) || t('learning.audioUnavailable'))
      })
      return
    }
    const audio = audioRef.current
    if (!audio) return
    audio.currentTime = segment.startMs / 1000
    setCurrentMs(segment.startMs)
    void audio.play()
  }, [nativeSeekMs, pauseMainPlayback, segments, shadowPlayingSentence, shadowSegmentIndex, t, useNativeAudio])

  // 跟读播放原句：到句末只暂停，不 seek、不推动 list。
  useEffect(() => {
    const endMs = shadowCueEndMsRef.current
    if (endMs === null || !playing) return
    if (currentMs < endMs) return
    pauseMainPlayback()
  }, [currentMs, pauseMainPlayback, playing])

  const ensurePaperUrl = useCallback(async () => {
    if (!paperPdfAssetId) return null
    if (paperUrl) return paperUrl
    setPaperLoading(true)
    try {
      const url = await resolveListeningPaperPdfUrl({
        paperPdfAssetId,
        unitId,
        failMessage: t('learning.paperPdfOpenFailed'),
      })
      setPaperUrl(url)
      return url
    } catch (error: any) {
      toast.error(error?.message || t('learning.paperPdfOpenFailed'))
      return null
    } finally {
      setPaperLoading(false)
    }
  }, [paperPdfAssetId, paperUrl, t, unitId])

  const togglePaperView = useCallback(() => {
    if (!canUsePaperView) return
    if (paperView) {
      setPaperView(false)
      setPaperImmersive(false)
      return
    }
    void (async () => {
      const url = await ensurePaperUrl()
      if (!url) return
      setIntensiveMode(false)
      setSettingsOpen(false)
      setSpeedExpanded(false)
      if (shadowOpen) closeShadowDrawer()
      setPaperView(true)
    })()
  }, [canUsePaperView, closeShadowDrawer, ensurePaperUrl, paperView, setPaperImmersive, shadowOpen])

  const openPaperImmersive = useCallback(() => {
    if (!canUsePaperView || !paperView) return
    void (async () => {
      const url = await ensurePaperUrl()
      if (!url) return
      setIntensiveMode(false)
      setSettingsOpen(false)
      setSpeedExpanded(false)
      if (shadowOpen) closeShadowDrawer()
      setPaperImmersive(true)
    })()
  }, [canUsePaperView, closeShadowDrawer, ensurePaperUrl, paperView, setPaperImmersive, shadowOpen])

  const closePaperImmersive = useCallback(() => {
    // 只关全屏，保留 Dialog + 试卷视图，继续听
    setPaperImmersive(false)
  }, [setPaperImmersive])

  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      {!useNativeAudio && mediaUrl && (
        <audio
          ref={audioRef}
          src={mediaUrl}
          onLoadedMetadata={onLoadedMetadata}
          onTimeUpdate={onTimeUpdate}
          onPlay={() => setPlaying(true)}
          onPause={onPause}
          onEnded={() => {
            setPlaying(false)
            clearListeningResumePosition(topic.id)
          }}
          preload="metadata"
          data-persistent-media
          hidden
        />
      )}

      <div className="shrink-0 px-4 pt-[calc(0.75rem+env(safe-area-inset-top,0px))]">
        <ListeningHeader
          topic={topic}
          unitTitle={unitTitle}
          onBack={handlePlayerBack}
          backLabel={intensiveMode ? t('learning.exitIntensiveListening') : undefined}
          onSettingsOpen={intensiveMode ? () => setSettingsOpen(true) : undefined}
          paperViewActive={paperView}
          onPaperViewToggle={canUsePaperView ? togglePaperView : undefined}
          onPaperImmersiveOpen={canUsePaperView && paperView ? openPaperImmersive : undefined}
        />
      </div>

      {paperView ? (
        <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
          <ListeningPaperPdfPreview
            url={paperUrl}
            loading={paperLoading}
            title={t('learning.paperPdfTitle')}
            enableZoom={false}
          />
        </div>
      ) : (
        <div className="relative flex min-h-0 flex-1 flex-col px-4">
          {!resolving && (nativeError || !audioAvailable) && (
            <p className="mb-3 flex shrink-0 items-center justify-center gap-2 rounded-xl border border-dashed px-3 py-2 text-center text-xs text-muted-foreground">
              {nativeError || t('learning.audioUnavailable')}
            </p>
          )}
          {segments.length === 0 ? (
            <p className="rounded-xl border border-dashed p-8 text-center text-sm text-muted-foreground">{t('learning.noTimestamps')}</p>
          ) : intensiveMode ? (
            <div
              className="flex h-full touch-pan-y flex-col items-start justify-start px-1 pt-2 text-left"
              data-mobile-gesture-block
              onTouchStart={onIntensiveTouchStart}
              onTouchMove={onIntensiveTouchMove}
              onTouchEnd={onIntensiveTouchEnd}
              onClick={onIntensiveClick}
            >
              <p
                className="mb-3 flex items-baseline gap-1 tabular-nums"
                aria-label={t('learning.intensiveSentenceProgress', {
                  current: intensiveIndex + 1,
                  total: segments.length,
                })}
              >
                <span className="text-lg font-bold text-foreground">{intensiveIndex + 1}</span>
                <span className="text-sm text-muted-foreground">/ {segments.length}</span>
              </p>
              {(displayMode === 'original' || displayMode === 'bilingual') && intensiveSegment?.text && (
                <TappableText
                  key={intensiveIndex}
                  text={intensiveSegment.text}
                  onWordLookup={openWordLookup}
                  className="text-lg font-medium leading-8 text-foreground"
                />
              )}
              {(displayMode === 'bilingual' || displayMode === 'translation' || (displayMode === 'original' && showCurrentTranslation)) && intensiveSegment?.translation && (
                <p key={`tr-${intensiveIndex}`} className="mt-2 text-base leading-7 text-muted-foreground">{intensiveSegment.translation}</p>
              )}
            </div>
          ) : (
            <Virtuoso
              ref={virtuosoRef}
              className="h-full min-h-0 flex-1 overscroll-contain"
              data={segments}
              increaseViewportBy={{ top: 400, bottom: 600 }}
              isScrolling={onTranscriptScrolling}
              itemContent={(index, segment) => (
                <ListeningTranscriptRow
                  segment={segment}
                  index={index}
                  isActive={listActiveIndex === index}
                  displayMode={displayMode}
                  showCurrentTranslation={showCurrentTranslation}
                  onSeek={seekTo}
                  onWordLookup={openWordLookup}
                />
              )}
            />
          )}
          {!followActive && !intensiveMode && segments.length > 0 && (
            <div className="pointer-events-none absolute bottom-3 right-4 z-10">
              <Button
                type="button"
                variant="secondary"
                size="icon"
                className="pointer-events-auto size-12 rounded-full border-0 text-primary shadow-none hover:text-primary"
                onClick={resumeFollowActive}
                aria-label={t('learning.scrollToCurrentSentence')}
                title={t('learning.scrollToCurrentSentence')}
              >
                <FoldVertical className="size-6" />
              </Button>
            </div>
          )}
        </div>
      )}

      {paperView ? (
        <ListeningPaperImmersiveBar
          currentMs={currentMs}
          totalMs={totalDurationMs}
          playing={playing}
          onPlayToggle={togglePlay}
          onSeekPreview={handleSeekPreview}
          onSeekCommit={handleSeekCommit}
          disabled={resolving || !audioAvailable}
        />
      ) : (
        <>
          {speedExpanded && audioAvailable && (
            <SpeedPanel
              rate={playbackRate}
              onRateChange={setPlaybackRate}
              currentMs={currentMs}
              totalMs={totalDurationMs}
              onSeekPreview={handleSeekPreview}
              onSeekCommit={handleSeekCommit}
            />
          )}

          <ListeningFooter
            intensiveMode={intensiveMode}
            onIntensiveToggle={toggleIntensiveMode}
            onShadowOpen={openShadowDrawer}
            playing={playing}
            onPlayToggle={togglePlay}
            onPrev={goToPrev}
            onNext={goToNext}
            hasPrev={hasPrev}
            hasNext={hasNext}
            speedExpanded={speedExpanded}
            onSpeedToggle={() => setSpeedExpanded((v) => !v)}
            playbackRate={playbackRate}
            disabled={resolving || !audioAvailable}
          />
        </>
      )}

      <MixedPlaybackSettingsDialog
        open={intensiveMode && settingsOpen}
        onOpenChange={setSettingsOpen}
        gapSeconds={gapSeconds}
        onGapSecondsChange={setGapSeconds}
        loopMode={loopMode}
        onLoopModeChange={(mode) => {
          setLoopMode(mode)
          intensiveRoundRef.current = 1
          clearIntensiveGapTimer()
        }}
        autoNextSentence={autoNextSentence}
        onAutoNextSentenceChange={setAutoNextSentence}
        displayMode={displayMode}
        onDisplayModeChange={setDisplayMode}
        showCurrentTranslation={showCurrentTranslation}
        onShowCurrentTranslationChange={setShowCurrentTranslation}
      />

      {shadowSegment && (
        <ListeningShadowDrawer
          open={shadowOpen}
          onOpenChange={(open) => {
            if (open) openShadowDrawer()
            else closeShadowDrawer()
          }}
          topicId={topic.id}
          segments={segments}
          segmentIndex={shadowSegmentIndex}
          onSegmentIndexChange={setShadowSentenceIndex}
          onPlaySentence={playShadowSentence}
          playingSentence={shadowPlayingSentence}
          playDisabled={resolving || !audioAvailable}
        />
      )}

      <WordLookupDrawer
        word={lookupWord}
        open={lookupOpen}
        onOpenChange={(open) => {
          setLookupOpen(open)
          if (!open) setLookupWord(null)
        }}
      />

      {/* 整页浏览器沉浸：盖过练习 Dialog；无 header/bottom，右下角 floating 控制 */}
      {paperImmersive && createPortal(
        <div className="app-surface fixed inset-0 z-[10050] bg-background">
          <div className="absolute inset-0 overflow-y-auto overscroll-contain">
            <ListeningPaperPdfPreview
              url={paperUrl}
              loading={paperLoading}
              title={t('learning.paperPdfTitle')}
              enableZoom={false}
              previewScaleOverride={1}
              embedInScrollParent
            />
          </div>
          <div className="pointer-events-none absolute bottom-6 right-6 z-10 flex items-center gap-2 pb-[env(safe-area-inset-bottom,0px)] pr-[env(safe-area-inset-right,0px)]">
            <div className="pointer-events-auto flex items-center gap-1 rounded-full bg-background/90 p-1.5 backdrop-blur-md">
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="size-11 rounded-full shadow-none"
                onClick={closePaperImmersive}
                aria-label={t('learning.paperImmersiveExit')}
                title={t('learning.paperImmersiveExit')}
              >
                <X className="size-4" />
              </Button>
              <Button
                type="button"
                variant="default"
                size="icon"
                className="size-11 rounded-full shadow-none"
                onClick={togglePlay}
                disabled={resolving || !audioAvailable}
                aria-label={playing ? t('learning.pause') : t('learning.play')}
                title={playing ? t('learning.pause') : t('learning.play')}
              >
                {playing ? <Pause className="size-4" /> : <Play className="size-4" />}
              </Button>
            </div>
          </div>
        </div>,
        document.body,
      )}
    </div>
  )
}

function ListeningPaperImmersiveBar({
  currentMs,
  totalMs,
  playing,
  onPlayToggle,
  onSeekPreview,
  onSeekCommit,
  disabled,
}: {
  currentMs: number
  totalMs: number
  playing: boolean
  onPlayToggle: () => void
  onSeekPreview: (value: number[]) => void
  onSeekCommit: (value: number[]) => void
  disabled: boolean
}) {
  const { t } = useTranslation()
  return (
    <div className="shrink-0 border-t border-border/60 bg-background/95 px-5 py-3 backdrop-blur-sm">
      <div className="flex items-center gap-3">
        <span className="w-10 shrink-0 text-right font-mono text-xs tabular-nums text-muted-foreground">
          {formatTime(currentMs)}
        </span>
        <Slider
          value={[currentMs]}
          max={totalMs || 1}
          step={100}
          onValueChange={onSeekPreview}
          onValueCommit={onSeekCommit}
          disabled={disabled}
          className="flex-1"
        />
        <span className="w-10 shrink-0 font-mono text-xs tabular-nums text-muted-foreground">
          {formatTime(totalMs)}
        </span>
        <Button
          variant="default"
          size="icon"
          onClick={onPlayToggle}
          disabled={disabled}
          className="size-10 shrink-0 rounded-full shadow-sm"
          aria-label={playing ? t('learning.pause') : t('learning.play')}
        >
          {playing ? <Pause className="size-4" /> : <Play className="size-4" />}
        </Button>
      </div>
    </div>
  )
}

// ── 倍速面板（Footer 上方展开） ─────────────────────────────────────────────

function SpeedPanel({
  rate,
  onRateChange,
  currentMs,
  totalMs,
  onSeekPreview,
  onSeekCommit,
}: {
  rate: number
  onRateChange: (rate: number) => void
  currentMs: number
  totalMs: number
  onSeekPreview: (value: number[]) => void
  onSeekCommit: (value: number[]) => void
}) {
  return (
    <div
      className="shrink-0 border-t border-border/60 bg-muted/10 px-5 py-3"
      data-mobile-gesture-block
    >
      {/* 第一行：倍速选项（隔一个选项显示居中圆点） */}
      <div className="flex items-center justify-between rounded-lg bg-muted px-2 py-1.5">
        {SPEED_OPTIONS.map((option, index) =>
          index % 2 === 1 ? (
            <span key={option} aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-muted-foreground/40" />
          ) : (
            <button
              key={option}
              type="button"
              onClick={() => onRateChange(option)}
              aria-pressed={rate === option}
              className={cn(
                'rounded-md px-1.5 py-1 text-xs font-medium transition-colors',
                rate === option
                  ? 'bg-background text-foreground shadow-sm'
                  : 'text-muted-foreground hover:text-foreground',
              )}
            >
              {formatSpeed(option)}
            </button>
          ),
        )}
      </div>

      {/* 第二行：进度条 + 时间 */}
      <div className="mt-3 flex items-center gap-3">
        <span className="w-10 text-right font-mono text-xs tabular-nums text-muted-foreground">
          {formatTime(currentMs)}
        </span>
        <Slider
          value={[currentMs]}
          max={totalMs || 1}
          step={100}
          onValueChange={onSeekPreview}
          onValueCommit={onSeekCommit}
          className="flex-1"
        />
        <span className="w-10 font-mono text-xs tabular-nums text-muted-foreground">
          {formatTime(totalMs)}
        </span>
      </div>
    </div>
  )
}

// ── 底部播放器栏 ─────────────────────────────────────────────────────────────

function ListeningFooter({
  intensiveMode,
  onIntensiveToggle,
  onShadowOpen,
  playing,
  onPlayToggle,
  onPrev,
  onNext,
  hasPrev,
  hasNext,
  speedExpanded,
  onSpeedToggle,
  playbackRate,
  disabled,
}: {
  intensiveMode: boolean
  onIntensiveToggle: () => void
  onShadowOpen: () => void
  playing: boolean
  onPlayToggle: () => void
  onPrev: () => void
  onNext: () => void
  hasPrev: boolean
  hasNext: boolean
  speedExpanded: boolean
  onSpeedToggle: () => void
  playbackRate: number
  disabled: boolean
}) {
  const { t } = useTranslation()
  return (
    <div className="shrink-0 border-t border-border/60 bg-muted/10 px-5 py-4 pb-[calc(1rem+env(safe-area-inset-bottom,0px))]">
      <div className="grid grid-cols-[4.5rem_1fr_3.5rem] items-center gap-3">
        {/* 左侧：精听 + 跟读 */}
        <div className="flex items-center gap-1 justify-self-start">
          <Button
            variant={intensiveMode ? 'default' : 'ghost'}
            size="icon"
            onClick={onIntensiveToggle}
            disabled={disabled}
            aria-label={t('learning.intensiveListening')}
            className="size-11 rounded-full"
          >
            <Ear className="size-5" />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            onClick={onShadowOpen}
            disabled={disabled}
            aria-label={t('learning.followRead')}
            className="size-11 rounded-full"
          >
            <Mic className="size-5" />
          </Button>
        </div>

        {/* 中间：上一句 / 播放 / 下一句 */}
        <div className="flex items-center justify-center gap-4">
          <Button
            variant="ghost"
            size="icon"
            onClick={onPrev}
            disabled={disabled || !hasPrev}
            aria-label={t('learning.prevSentence')}
            className="size-11 rounded-full border-0 bg-primary/10 text-primary shadow-none hover:bg-primary/16 hover:text-primary"
          >
            <ChevronLeft className="size-5" />
          </Button>
          <Button
            variant="default"
            size="icon"
            onClick={onPlayToggle}
            disabled={disabled}
            className="size-12 rounded-full shadow-sm"
            aria-label={playing ? t('learning.pause') : t('learning.play')}
          >
            {playing ? <Pause className="size-5" /> : <Play className="size-5" />}
          </Button>
          <Button
            variant="ghost"
            size="icon"
            onClick={onNext}
            disabled={disabled || !hasNext}
            aria-label={t('learning.nextSentence')}
            className="size-11 rounded-full border-0 bg-primary/10 text-primary shadow-none hover:bg-primary/16 hover:text-primary"
          >
            <ChevronRight className="size-5" />
          </Button>
        </div>

        {/* 右侧：倍速按钮 */}
        <Button
          variant={speedExpanded ? 'default' : 'ghost'}
          size="icon"
          onClick={onSpeedToggle}
          disabled={disabled}
          className="size-11 justify-self-end rounded-full text-xs font-semibold"
          aria-label={t('learning.playbackRateAria')}
        >
          {formatSpeed(playbackRate)}
        </Button>
      </div>
    </div>
  )
}

// ── 跟读 Dialog（按句录音 + user-recording 持久化/上传） ──

function pickRecordingMimeType() {
  if (typeof MediaRecorder === 'undefined') return ''
  return (
    ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4'].find(
      (m) => MediaRecorder.isTypeSupported(m),
    ) ?? ''
  )
}

function getMicErrorMessage(error: unknown, t: (key: string) => string) {
  if (typeof window !== 'undefined' && window.isSecureContext === false) {
    return t('practiceVn.micInsecureContext')
  }
  if (!navigator.mediaDevices?.getUserMedia) return t('practiceVn.micUnavailable')
  if (typeof MediaRecorder === 'undefined') return t('practiceVn.micRecorderUnavailable')
  const name = error instanceof DOMException ? error.name : ''
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError') return t('voice.micError')
  return t('practiceVn.micStartFailed')
}

function shadowRecordingsStorageId(topicId: string) {
  return `listening-shadow:${topicId}`
}

function ListeningShadowDrawer({
  open,
  onOpenChange,
  topicId,
  segments,
  segmentIndex,
  onSegmentIndexChange,
  onPlaySentence,
  playingSentence,
  playDisabled,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  topicId: string
  segments: ListeningTranscriptSegment[]
  segmentIndex: number
  onSegmentIndexChange: (index: number) => void
  onPlaySentence: () => void
  playingSentence: boolean
  playDisabled?: boolean
}) {
  const { t } = useTranslation()
  const segment = segments[segmentIndex]
  const [recording, setRecording] = useState(false)
  const [saving, setSaving] = useState(false)
  const [elapsed, setElapsed] = useState(0)
  const [recordings, setRecordings] = useState<Map<number, string>>(() => new Map())
  const [error, setError] = useState('')
  const [playingRecording, setPlayingRecording] = useState(false)

  const streamRef = useRef<MediaStream | null>(null)
  const recorderRef = useRef<MediaRecorder | null>(null)
  const nativeSessionRef = useRef<NativeVoiceInputSession | null>(null)
  const chunksRef = useRef<Blob[]>([])
  const recordingAudioRef = useRef<HTMLAudioElement | null>(null)
  const startedAtRef = useRef(0)
  const recordingsRef = useRef(recordings)
  const segmentIndexRef = useRef(segmentIndex)

  const recordedReference = recordings.get(segmentIndex) ?? null
  const playbackUrl = useRecordingPlaybackUrl(recordedReference)

  useEffect(() => {
    recordingsRef.current = recordings
  }, [recordings])

  useEffect(() => {
    segmentIndexRef.current = segmentIndex
  }, [segmentIndex])

  // 按话题恢复本机句→录音映射
  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const row = await localDb.get<{ id: string; byIndex?: Record<string, string> }>(
          'kv',
          shadowRecordingsStorageId(topicId),
        )
        if (cancelled) return
        const next = new Map<number, string>()
        for (const [key, value] of Object.entries(row?.byIndex ?? {})) {
          const index = Number(key)
          if (!Number.isFinite(index) || typeof value !== 'string') continue
          if (!value.startsWith(LOCAL_RECORDING_SCHEME)) continue
          next.set(index, value)
        }
        setRecordings(next)
      } catch {
        if (!cancelled) setRecordings(new Map())
      }
    })()
    return () => {
      cancelled = true
    }
  }, [topicId])

  const persistRecordings = useCallback(async (map: Map<number, string>) => {
    const byIndex: Record<string, string> = {}
    map.forEach((value, key) => {
      byIndex[String(key)] = value
    })
    await localDb.put('kv', {
      id: shadowRecordingsStorageId(topicId),
      byIndex,
      updatedAt: new Date().toISOString(),
    })
  }, [topicId])

  const commitRecording = useCallback(async (index: number, reference: string) => {
    const previous = recordingsRef.current.get(index)
    const next = new Map(recordingsRef.current)
    next.set(index, reference)
    recordingsRef.current = next
    setRecordings(next)
    try {
      await persistRecordings(next)
    } catch {
      // 录音本体已进 user-recording；映射写入失败仍可回放本会话
    }
    if (previous && previous !== reference) {
      await discardUserRecording(previous).catch(() => undefined)
    }
  }, [persistRecordings])

  const cleanupRecording = useCallback(() => {
    nativeSessionRef.current?.cancel().catch(() => undefined)
    nativeSessionRef.current = null
    streamRef.current?.getTracks().forEach((track) => track.stop())
    streamRef.current = null
    recorderRef.current = null
  }, [])

  const cleanupAudio = useCallback(() => {
    releaseMediaElement(recordingAudioRef.current)
    recordingAudioRef.current = null
    setPlayingRecording(false)
  }, [])

  useEffect(() => {
    if (!open) {
      cleanupRecording()
      cleanupAudio()
      setRecording(false)
      setSaving(false)
      setElapsed(0)
      setError('')
    }
  }, [cleanupAudio, cleanupRecording, open])

  useEffect(() => () => {
    cleanupRecording()
    cleanupAudio()
  }, [cleanupAudio, cleanupRecording])

  // 切句时停掉回放 / 原句播放
  useEffect(() => {
    cleanupAudio()
    setError('')
    setElapsed(0)
  }, [cleanupAudio, segmentIndex])

  useEffect(() => {
    if (!recording) return
    const timer = window.setInterval(() => setElapsed(Date.now() - startedAtRef.current), 200)
    return () => window.clearInterval(timer)
  }, [recording])

  const persistBlob = useCallback(async (blob: Blob, filename: string, index: number) => {
    setSaving(true)
    setError('')
    try {
      const reference = await saveUserRecording(blob, filename)
      await commitRecording(index, reference)
    } catch {
      setError(t('learning.recordSaveFailed'))
    } finally {
      setSaving(false)
      cleanupRecording()
    }
  }, [cleanupRecording, commitRecording, t])

  const startRecording = useCallback(async () => {
    if (recording || saving) return
    setError('')
    cleanupAudio()
    if (playingSentence) onPlaySentence()
    const indexAtStart = segmentIndex
    try {
      const nativeSession = await startBestNativeVoiceInput({
        language: 'en-US',
        useNativeSpeechRecognition: false,
      })
      if (nativeSession) {
        nativeSessionRef.current = nativeSession
        startedAtRef.current = Date.now()
        setElapsed(0)
        setRecording(true)
        return
      }

      if (typeof MediaRecorder === 'undefined') {
        setError(t('learning.recordUnsupported'))
        return
      }
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      streamRef.current = stream
      const mimeType = pickRecordingMimeType()
      const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined)
      chunksRef.current = []
      recorder.ondataavailable = (event) => {
        if (event.data.size > 0) chunksRef.current.push(event.data)
      }
      recorder.onstop = () => {
        const blob = new Blob(chunksRef.current, {
          type: recorder.mimeType || mimeType || 'audio/webm',
        })
        const ext = blob.type.includes('mp4') ? 'm4a' : blob.type.includes('ogg') ? 'ogg' : 'webm'
        void persistBlob(blob, `listening-${topicId}-${indexAtStart}.${ext}`, indexAtStart)
      }
      recorderRef.current = recorder
      startedAtRef.current = Date.now()
      setElapsed(0)
      setRecording(true)
      recorder.start(200)
    } catch (err) {
      setError(getMicErrorMessage(err, t))
    }
  }, [
    cleanupAudio,
    onPlaySentence,
    persistBlob,
    playingSentence,
    recording,
    saving,
    segmentIndex,
    t,
    topicId,
  ])

  const stopRecording = useCallback(async () => {
    const indexAtStop = segmentIndexRef.current
    const nativeSession = nativeSessionRef.current
    if (nativeSession) {
      nativeSessionRef.current = null
      setRecording(false)
      try {
        if (nativeSession.kind !== 'audio-recorder') {
          await nativeSession.cancel()
          throw new Error('Follow practice requires an audio recorder session')
        }
        const result = await nativeSession.stop()
        await persistBlob(result.blob, result.filename || `listening-${topicId}-${indexAtStop}.m4a`, indexAtStop)
      } catch {
        setError(t('learning.recordSaveFailed'))
        cleanupRecording()
      }
      return
    }
    recorderRef.current?.stop()
    setRecording(false)
  }, [cleanupRecording, persistBlob, t, topicId])

  const playRecording = useCallback(() => {
    if (!playbackUrl || saving) return
    if (playingRecording && recordingAudioRef.current) {
      cleanupAudio()
      return
    }
    cleanupAudio()
    if (playingSentence) onPlaySentence()
    const audio = new Audio(playbackUrl)
    recordingAudioRef.current = audio
    audio.onplay = () => setPlayingRecording(true)
    audio.onpause = () => {
      if (recordingAudioRef.current === audio) setPlayingRecording(false)
    }
    audio.onended = () => {
      if (recordingAudioRef.current === audio) {
        recordingAudioRef.current = null
        setPlayingRecording(false)
      }
    }
    void audio.play().catch(() => setPlayingRecording(false))
  }, [cleanupAudio, onPlaySentence, playbackUrl, playingRecording, playingSentence, saving])

  const busy = recording || saving
  const hasPrev = segmentIndex > 0
  const hasNext = segmentIndex < segments.length - 1

  const goToSentence = useCallback((nextIndex: number) => {
    if (busy) return
    cleanupAudio()
    if (playingSentence) onPlaySentence()
    onSegmentIndexChange(nextIndex)
  }, [busy, cleanupAudio, onPlaySentence, onSegmentIndexChange, playingSentence])

  const formatElapsed = (ms: number) => {
    const seconds = Math.floor(ms / 1000)
    return `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`
  }

  if (!segment) return null

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        overlayClassName="!z-[10001]"
        className="!z-[10001] w-[calc(100vw-2rem)] max-w-md gap-0 overflow-hidden rounded-2xl border-0 p-0"
      >
        <DialogHeader className="px-4 pb-2 pt-4 text-left">
          <div className="flex items-start justify-between gap-3 pr-8">
            <DialogTitle className="text-sm font-semibold text-foreground">{t('learning.shadowingPractice')}</DialogTitle>
            <span
              className={cn(
                'rounded px-2 py-1 text-[11px]',
                recording || saving
                  ? 'bg-rose-500/10 text-rose-700'
                  : recordedReference
                    ? 'bg-emerald-500/10 text-emerald-700'
                    : 'bg-muted text-muted-foreground',
              )}
            >
              {recording
                ? formatElapsed(elapsed)
                : saving
                  ? t('recording.saving')
                  : recordedReference
                    ? t('learning.recorded')
                    : t('learning.waitingRecord')}
            </span>
          </div>
        </DialogHeader>

        <div className="space-y-3 px-4 pb-4">
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="size-9 shrink-0 rounded-full"
              disabled={!hasPrev || busy}
              aria-label={t('learning.prevSentence')}
              onClick={() => goToSentence(segmentIndex - 1)}
            >
              <ChevronLeft className="size-4" />
            </Button>
            <p className="min-w-0 flex-1 text-center text-xs tabular-nums text-muted-foreground">
              {t('learning.intensiveSentenceProgress', {
                current: segmentIndex + 1,
                total: segments.length,
              })}
            </p>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="size-9 shrink-0 rounded-full"
              disabled={!hasNext || busy}
              aria-label={t('learning.nextSentence')}
              onClick={() => goToSentence(segmentIndex + 1)}
            >
              <ChevronRight className="size-4" />
            </Button>
          </div>

          <div className="rounded-lg bg-muted/30 p-3">
            <p className="text-lg font-semibold leading-7 text-foreground">{segment.text}</p>
            {segment.translation && (
              <p className="mt-2 text-sm leading-5 text-muted-foreground">{segment.translation}</p>
            )}
          </div>

          {error && (
            <div className="rounded-md border border-destructive/20 bg-destructive/10 px-3 py-2 text-xs text-destructive">
              {error}
            </div>
          )}

          <div className="grid grid-cols-3 gap-2">
            <Button
              type="button"
              variant="secondary"
              className="h-10 gap-1.5"
              disabled={playDisabled || busy}
              onClick={onPlaySentence}
            >
              {playingSentence ? <Pause className="size-3.5" /> : <Volume2 className="size-3.5" />}
              {t('learning.playSentence')}
            </Button>
            <Button
              type="button"
              className={cn(
                'h-10 gap-1.5',
                recording
                  ? 'bg-rose-500 text-white hover:bg-rose-500/90'
                  : 'bg-primary text-primary-foreground hover:bg-primary/90',
              )}
              disabled={saving}
              onClick={() => {
                if (recording) {
                  void stopRecording()
                  return
                }
                void startRecording()
              }}
            >
              {recording
                ? <Square className="size-3.5 fill-current" />
                : recordedReference
                  ? <RotateCcw className="size-3.5" />
                  : <Mic className="size-3.5" />}
              {recording ? t('audio.stop') : recordedReference ? t('learning.reRecord') : t('learning.record')}
            </Button>
            <Button
              type="button"
              variant="secondary"
              className="h-10 gap-1.5"
              disabled={!playbackUrl || busy}
              onClick={playRecording}
            >
              {playingRecording ? <Pause className="size-3.5" /> : <Play className="size-3.5" />}
              {t('learning.replay')}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}

function formatTime(ms: number) {
  const total = Math.max(0, Math.floor(ms / 1000))
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`
}
