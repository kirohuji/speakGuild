import { showRequestError } from '@/lib/request-feedback'
import { useEffect, useState, useCallback, useMemo, type ComponentType } from 'react'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router-dom'
import { AlertCircle, BookOpen, CheckCircle2, ChevronRight, Download, Loader2, RotateCcw, X } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Progress } from '@/components/ui/progress'
import { Button } from '@/components/ui/button'
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription,
} from '@/components/ui/dialog'
import { cn } from '@/lib/cn'
import { toast } from 'sonner'
import { learningApi, MAX_CONCURRENT_LEARNING_UNITS, type MyUnit } from '../api/learning-api'
import { learningRepository } from '@/lib/offline'
import { getCategoryIcon } from './category-icons'
import { LearningWeekTracker } from './week-tracker'
import { useLearningStore } from '@/stores/learning.store'
import { useIsMobile } from '@/hooks/use-mobile'
import { useDailyPracticeStore } from '@/stores/daily-practice.store'
import { usePackDisplayUrl } from '@/hooks/use-pack-display-url'
import { resolveFileAssetUrl } from '@/lib/file-asset-reference'
import { displayLearningUnitLocation } from '../lib/learning-unit-display'

function isLocalCoverUrl(url: string) {
  return /^(data:|blob:|file:|capacitor:|manyu-local:)/i.test(url)
    || /^https?:\/\/localhost\/_capacitor_file_/i.test(url)
}

function PlanCoverImage({
  src,
  packId,
  alt,
  icon: Icon,
}: {
  src?: string | null
  packId: string
  alt: string
  icon: ComponentType<{ className?: string }>
}) {
  const resolvedSrc = usePackDisplayUrl(src, packId)
  const remoteFallback = src ? (resolveFileAssetUrl(src) || src) : null
  const [displaySrc, setDisplaySrc] = useState<string | null>(null)
  const [imgFailed, setImgFailed] = useState(false)

  useEffect(() => {
    setDisplaySrc(resolvedSrc)
    setImgFailed(false)
  }, [resolvedSrc])

  const showCover = Boolean(displaySrc) && !imgFailed

  if (!showCover || !displaySrc) {
    return (
      <>
        <div className="absolute inset-x-0 bottom-0 h-1/2 bg-background/20" />
        <Icon className="relative size-7" />
      </>
    )
  }

  return (
    <img
      src={displaySrc}
      alt={alt}
      className="absolute inset-0 size-full object-cover"
      loading="eager"
      decoding="sync"
      onError={() => {
        const local = isLocalCoverUrl(displaySrc)
        console.warn('[MANYU_COVER] img.error', {
          packId,
          local,
          src: displaySrc.slice(0, 140),
          willFallbackRemote: local && Boolean(remoteFallback) && remoteFallback !== displaySrc,
        })
        // Local capacitor/file URL failed after paint — fall back to content URL once.
        if (local && remoteFallback && remoteFallback !== displaySrc) {
          setDisplaySrc(remoteFallback)
          return
        }
        setImgFailed(true)
      }}
    />
  )
}

interface Props {
  myUnits: MyUnit[]
  inProgress: MyUnit[]
  completed: MyUnit[]
  loading: boolean
  onGoToShop: () => void
  onQuitUnit?: (id: string) => Promise<void>
  downloadedPackIds?: string[]
  updatePackIds?: string[]
  installingPackIds?: string[]
  onDownloadUnitPack?: (id: string) => Promise<void>
  activePracticePackId?: string | null
  onSetActivePracticePack?: (unit: MyUnit) => Promise<void>
}

function completionProgressText(t: ReturnType<typeof useTranslation>['t'], unit: MyUnit) {
  const completion = unit.completion
  if (!completion) {
    return t('learning.practiceProgress', {
      done: unit.progress?.completedPracticeCount ?? 0,
      total: unit.progress?.totalPracticeCount ?? unit.topicCount ?? 0,
    })
  }
  if (completion.kind === 'novel') return t('learning.readingPercent', { percent: completion.percent })
  if (completion.kind === 'manual') {
    return completion.total > 1
      ? t('learning.readingProgress', { done: completion.completed, total: completion.total })
      : t('learning.manualCompletionHint')
  }
  const key = completion.kind === 'practice' ? 'practiceProgress'
    : completion.kind === 'reading' ? 'readingProgress'
      : completion.kind === 'writing' ? 'writingProgress'
        : 'listeningProgress'
  return t(`learning.${key}`, { done: completion.completed, total: completion.total })
}

export function MyLearningView({
  myUnits,
  inProgress,
  completed,
  loading,
  onGoToShop,
  onQuitUnit,
  downloadedPackIds = [],
  updatePackIds = [],
  installingPackIds = [],
  onDownloadUnitPack,
  activePracticePackId = null,
  onSetActivePracticePack,
}: Props) {
  const { t } = useTranslation()
  const isMobile = useIsMobile()
  const downloadedPackIdSet = useMemo(() => new Set(downloadedPackIds), [downloadedPackIds])
  const updatePackIdSet = useMemo(() => new Set(updatePackIds), [updatePackIds])
  const installingPackIdSet = useMemo(() => new Set(installingPackIds), [installingPackIds])
  const [showAllCompleted, setShowAllCompleted] = useState(false)

  if (loading && myUnits.length === 0) {
    return (
      <div className="rounded-lg bg-muted/30 px-5 py-6">
        <div className="flex items-center gap-3">
          <div className="flex size-9 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary">
            <Loader2 className="size-4 animate-spin" />
          </div>
          <div className="min-w-0 flex-1">
            <p className="text-sm font-medium text-foreground">
              {t('learning.fetchingPlan')}
            </p>
            <p className="mt-0.5 text-xs leading-5 text-muted-foreground">
              {t('learning.fetchingPlanHint')}
            </p>
          </div>
        </div>
      </div>
    )
  }

  if (myUnits.length === 0) {
    return (
      <div className="flex flex-col items-center rounded-lg bg-muted/30 px-6 py-14 text-center">
        <BookOpen className="size-10 text-muted-foreground/40" />
        <p className="mt-4 text-sm text-muted-foreground">{t('learning.notStarted')}</p>
        <Button variant="secondary" size="sm" className="mt-4 rounded-full border-0 shadow-none" onClick={(e) => { e.currentTarget.blur(); onGoToShop() }} data-spotlight="go-to-shop">
          {t('learning.goToShop')}
        </Button>
      </div>
    )
  }

  return (
    <div className="space-y-5">
      {loading && (
        <div className="flex items-center gap-2 rounded-lg bg-muted/25 px-3 py-2 text-xs text-muted-foreground">
          <Loader2 className="size-3.5 animate-spin" />
          <span>{t('learning.refreshingPlan')}</span>
        </div>
      )}
      {isMobile && <LearningWeekTracker />}

      {inProgress.length > 0 && (
        <section>
          <div className="mb-2 flex items-center justify-between px-1">
            <h2 className="text-xs font-medium text-muted-foreground">{t('learning.inProgress')}</h2>
            <span className="rounded-full bg-primary/8 px-2 py-0.5 text-[10px] font-semibold tabular-nums text-primary">
              {inProgress.length}/{MAX_CONCURRENT_LEARNING_UNITS}
            </span>
          </div>
          <div className="space-y-2" data-mobile-gesture-allow>
            {inProgress.map((unit) => (
              <InProgressUnitCard
                key={unit.id}
                unit={unit}
                isPackDownloaded={downloadedPackIdSet.has(unit.id)}
                hasPackUpdate={updatePackIdSet.has(unit.id)}
                isPackInstalling={installingPackIdSet.has(unit.id)}
                onDownloadPack={() => onDownloadUnitPack?.(unit.id)}
                onQuit={() => onQuitUnit?.(unit.id)}
                isActivePracticePack={activePracticePackId === unit.id}
                onSetActivePracticePack={() => onSetActivePracticePack?.(unit)}
              />
            ))}
          </div>
        </section>
      )}

      {completed.length > 0 && (
        <section>
          <div className="mb-2 flex items-center justify-between px-1">
            <h2 className="text-xs font-medium text-muted-foreground">{t('learning.completed')} · {completed.length}</h2>
            {completed.length > 3 && (
              <button type="button" onClick={() => setShowAllCompleted((value) => !value)} className="text-[11px] font-medium text-primary">
                {showAllCompleted ? t('learning.collapse') : t('learning.viewAll')}
              </button>
            )}
          </div>
          <div className="space-y-2.5" data-mobile-gesture-allow>
            {(showAllCompleted ? completed : completed.slice(0, 3)).map((unit) => (
              <MyUnitCard
                key={unit.id}
                unit={unit}
                isPackDownloaded={downloadedPackIdSet.has(unit.id)}
                isPackInstalling={installingPackIdSet.has(unit.id)}
                onDownloadPack={() => onDownloadUnitPack?.(unit.id)}
              />
            ))}
          </div>
        </section>
      )}
    </div>
  )
}

function InProgressUnitCard({
  unit,
  isPackDownloaded,
  hasPackUpdate,
  isPackInstalling,
  onDownloadPack,
  onQuit,
  isActivePracticePack,
  onSetActivePracticePack,
}: {
  unit: MyUnit
  isPackDownloaded: boolean
  hasPackUpdate: boolean
  isPackInstalling: boolean
  onDownloadPack?: () => Promise<void>
  onQuit?: () => Promise<void>
  isActivePracticePack: boolean
  onSetActivePracticePack?: () => Promise<void>
}) {
  const { t } = useTranslation()
  const [confirmQuit, setConfirmQuit] = useState(false)
  const [quitting, setQuitting] = useState(false)
  const [confirmSwitch, setConfirmSwitch] = useState(false)
  const [switchingPractice, setSwitchingPractice] = useState(false)
  const [markingComplete, setMarkingComplete] = useState(false)
  const Icon = getCategoryIcon(unit.categoryName)
  const needsDownload = !isPackDownloaded
  const pct = Math.max(0, Math.min(100, unit.completionPercent ?? 0))
  const manualCompletionReady = unit.completion?.kind === 'manual'
    && unit.completion.completed >= unit.completion.total
  const totalPracticeCount = unit.progress?.totalPracticeCount ?? unit.topicCount ?? 0
  const downloadTask = useLearningStore((state) => state.downloadTasks.find((task) => task.packId === unit.id))
  const isTaskError = downloadTask?.status === 'error'
  const isTaskActive = !!downloadTask && downloadTask.status !== 'done' && downloadTask.status !== 'error'
  const isPaused = downloadTask?.status === 'paused'
  const isUninstalling = downloadTask?.kind === 'uninstall' && isTaskActive
  const isPackBusy = isPackInstalling || (isTaskActive && !isPaused)
  const resumePackTask = useLearningStore((state) => state.resumePackTask)
  const showPackAction = isTaskActive || needsDownload || hasPackUpdate
  const packActionText = (() => {
    if (isTaskError) return downloadTask?.error || t('learning.downloadFailedRetry')
    if (isPaused) return downloadTask?.kind === 'uninstall' ? t('learning.packUninstallPaused') : t('learning.packDownloadPaused')
    if (isTaskActive) {
      if (downloadTask?.kind === 'uninstall') {
        const label = downloadTask.stepLabel ?? t('learning.packTaskUninstalling')
        if (
          typeof downloadTask.current === 'number'
          && typeof downloadTask.total === 'number'
          && downloadTask.total > 0
        ) {
          return `${label} ${t('learning.packTaskProgressCount', {
            current: downloadTask.current,
            total: downloadTask.total,
          })}`
        }
        return label
      }
      if (downloadTask?.status === 'queued') return t('learning.packDownloadQueued')
      return downloadTask?.stepLabel ?? t('learning.packTaskDownloading')
    }
    if (needsDownload) return t('learning.packNeedsDownload')
    return t('learning.packUpdateAvailable')
  })()

  const handleQuit = useCallback(async () => {
    if (isPackBusy) return
    setQuitting(true)
    setConfirmQuit(false)
    try {
      await onQuit?.()
    } catch (error) {
      showRequestError(error, t('learning.quitFailed'))
    } finally {
      setQuitting(false)
    }
  }, [isPackBusy, onQuit, t])

  const handleDownloadPack = useCallback(async () => {
    if (!onDownloadPack || isPackBusy) return
    try {
      await onDownloadPack()
    } catch (error) {
      showRequestError(error, t('learning.packDownloadFailed'))
    }
  }, [isPackBusy, onDownloadPack, t])

  const handleResumePackTask = useCallback(async () => {
    if (!downloadTask || downloadTask.status !== 'paused') return
    try {
      await resumePackTask(unit.id)
    } catch (error) {
      showRequestError(error, downloadTask.kind === 'uninstall' ? t('learning.resumeUninstallFailed') : t('learning.packDownloadFailed'))
    }
  }, [downloadTask, resumePackTask, t, unit.id])

  const handleSetActivePracticePack = useCallback(async () => {
    if (!onSetActivePracticePack || isActivePracticePack || switchingPractice) return
    setConfirmSwitch(false)
    setSwitchingPractice(true)
    try {
      await onSetActivePracticePack()
    } catch (error) {
      showRequestError(error, t('learning.setCurrentPracticeFailed'))
    } finally {
      setSwitchingPractice(false)
    }
  }, [isActivePracticePack, onSetActivePracticePack, switchingPractice, t])

  const handleManualComplete = useCallback(async () => {
    if (markingComplete) return
    setMarkingComplete(true)
    try {
      await learningRepository.completeUnit(unit.id)
      await useLearningStore.getState().refreshMyUnits()
      toast.success(t('learning.markCompletedDone', { title: unit.title }))
    } catch (error) {
      showRequestError(error, t('learning.markCompletedFailed'))
    } finally {
      setMarkingComplete(false)
    }
  }, [markingComplete, t, unit.id, unit.title])

  return (
    <div className="relative overflow-hidden rounded-lg bg-muted/30">
      <div className="p-3.5">
        <Link
          to={`/learning/units/${unit.id}`}
          aria-disabled={needsDownload || isPackBusy}
          onClick={(event) => {
            if (needsDownload || isPackBusy) event.preventDefault()
          }}
          className={cn(
            'flex gap-3 transition-opacity',
            (needsDownload || isPackBusy) && 'cursor-default opacity-70',
          )}
        >
          <div className="relative flex aspect-square size-[72px] shrink-0 items-center justify-center overflow-hidden rounded-md bg-gradient-to-br from-sky-100 via-emerald-50 to-amber-100 text-primary dark:from-sky-950/50 dark:via-emerald-950/30 dark:to-amber-950/40">
            <PlanCoverImage src={unit.coverImage} packId={unit.id} alt={unit.title} icon={Icon} />
          </div>

          <div className="min-w-0 flex-1">
            <div className="flex items-start gap-2">
              <div className="min-w-0 flex-1">
                <h3 className="line-clamp-1 text-sm font-semibold leading-5 text-foreground">{unit.title}</h3>
                {isPackDownloaded && totalPracticeCount > 0 && (
                  isActivePracticePack ? (
                    <span className="mt-1 inline-flex h-4 items-center gap-1 rounded-full border-0 bg-secondary px-1.5 text-[9px] font-medium leading-none text-secondary-foreground">
                      <CheckCircle2 className="size-2.5 text-primary" />
                      {t('learning.currentPracticePack')}
                    </span>
                  ) : (
                    <button
                      type="button"
                      disabled={isPackBusy || switchingPractice}
                      onClick={(event) => {
                        event.preventDefault()
                        event.stopPropagation()
                        setConfirmSwitch(true)
                      }}
                      className="mt-1 inline-flex h-4 items-center gap-1 rounded-full border-0 bg-secondary px-1.5 text-[9px] font-medium leading-none text-secondary-foreground transition-colors hover:bg-secondary/80 disabled:opacity-50"
                    >
                      {switchingPractice ? <Loader2 className="size-2.5 animate-spin" /> : <BookOpen className="size-2.5" />}
                      {t('learning.setCurrentPracticePack')}
                    </button>
                  )
                )}
              </div>
              <button type="button" disabled={isPackBusy} onClick={(e) => { e.preventDefault(); if (!isPackBusy) setConfirmQuit(true) }}
                className={cn(
                  '-mr-2 -mt-2 flex size-10 shrink-0 items-center justify-center rounded-full text-muted-foreground/50 hover:bg-red-500/10 hover:text-red-400 disabled:pointer-events-none disabled:opacity-45',
                )}>
                {isUninstalling ? <Loader2 className="size-5 animate-spin" /> : <X className="size-5" />}
              </button>
            </div>
            <p className="mt-0.5 line-clamp-1 text-xs text-muted-foreground">
              {displayLearningUnitLocation(unit.location, unit.contentMode === 'nqtr'
                ? t('learning.contentModeNqtr')
                : unit.contentMode === 'story' ? t('learning.contentModeStory') : unit.categoryName)}
            </p>
            <div className="mt-2 flex gap-3 text-[11px] text-muted-foreground">
              <span>{unit.vocabCount} {t('learning.vocab')}</span>
              <span>{unit.chunkCount} {t('learning.chunks')}</span>
              <span>{unit.topicCount} {t('learning.topics')}</span>
            </div>
            <div className={cn('mt-2 space-y-1.5', manualCompletionReady && 'pr-20')}>
              <div className="flex items-center justify-between text-[11px] text-muted-foreground">
                <span>{isPackDownloaded ? completionProgressText(t, unit) : t('learning.packNeedsDownload')}</span>
                <span className="font-semibold tabular-nums text-foreground/75">{pct}%</span>
              </div>
              <Progress value={pct} className="h-1" />
            </div>
          </div>
        </Link>

        {showPackAction && (
          <div className={cn(
            'mt-3 flex items-center justify-between gap-3 rounded-md px-3 py-2',
            isTaskError ? 'bg-destructive/10' : 'bg-muted/20',
          )}>
            <p className={cn(
              'min-w-0 flex-1 truncate text-xs',
              isTaskError ? 'text-destructive' : 'text-muted-foreground',
            )}>{packActionText}</p>
            <Button
              type="button"
              variant="ghost"
              disabled={isPackBusy || (!isPaused && !onDownloadPack)}
              onClick={isPaused ? handleResumePackTask : handleDownloadPack}
              className={cn(
                'h-8 shrink-0 rounded-full px-2',
                isTaskError
                  ? 'text-destructive hover:bg-destructive/10 hover:text-destructive'
                  : 'text-foreground hover:bg-muted hover:text-foreground',
                isPackBusy || isPaused || isTaskError ? 'min-w-14 gap-1.5' : 'w-8 px-0',
              )}
              aria-label={isTaskError ? t('learning.downloadFailedRetry') : isPaused ? packActionText : isPackBusy ? (isUninstalling ? packActionText : t('learning.packDownloading')) : t('learning.downloadPack')}
              title={isTaskError ? t('learning.downloadFailedRetry') : isPaused ? packActionText : isPackBusy ? (isUninstalling ? packActionText : t('learning.packDownloading')) : t('learning.downloadPack')}
            >
              {isTaskError ? (
                <>
                  <AlertCircle className="size-4" />
                  <span className="text-[11px] font-semibold">{t('common.retry', { defaultValue: '重试' })}</span>
                </>
              ) : isPaused ? (
                <span className="text-[11px] font-semibold">{t('common.continue')}</span>
              ) : isPackBusy ? (
                <>
                  <Loader2 className="size-4 animate-spin" />
                  <span className="text-[11px] font-semibold tabular-nums">{Math.round(downloadTask?.progress ?? 0)}%</span>
                </>
              ) : (
                <Download className="size-4" />
              )}
            </Button>
          </div>
        )}

        {manualCompletionReady && (
          <button
            type="button"
            className="absolute bottom-1 right-2.5 inline-flex h-7 items-center gap-1 rounded-full bg-transparent pl-3.5 pr-2.5 text-[11px] font-medium text-foreground active:bg-muted disabled:opacity-50"
            disabled={markingComplete || isPackBusy || needsDownload || hasPackUpdate}
            onClick={handleManualComplete}
          >
            {markingComplete ? <Loader2 className="size-3 animate-spin" /> : <CheckCircle2 className="size-3" />}
            {t('learning.markCompleted')}
          </button>
        )}

        <Dialog open={confirmSwitch} onOpenChange={setConfirmSwitch}>
          <DialogContent className="w-[90vw] rounded-2xl border-0 p-6 shadow-none sm:mx-auto sm:max-w-xs">
            <DialogHeader className="p-0">
              <DialogTitle className="text-base">{t('learning.confirmSwitchPracticePackTitle')}</DialogTitle>
              <DialogDescription className="mt-2 text-sm leading-5">
                {t('learning.confirmSwitchPracticePackDesc', { title: unit.title })}
              </DialogDescription>
            </DialogHeader>
            <div className="mt-5 flex gap-3">
              <Button variant="secondary" className="flex-1 rounded-xl border-0 shadow-none" disabled={switchingPractice} onClick={() => setConfirmSwitch(false)}>
                {t('common.cancel')}
              </Button>
              <Button className="flex-1 rounded-xl" disabled={switchingPractice} onClick={handleSetActivePracticePack}>
                {switchingPractice ? <Loader2 className="size-4 animate-spin" /> : t('learning.confirmSwitch')}
              </Button>
            </div>
          </DialogContent>
        </Dialog>

        <Dialog open={confirmQuit} onOpenChange={setConfirmQuit}>
          <DialogContent className="w-[90vw] rounded-2xl border-0 p-6 shadow-none sm:mx-auto sm:max-w-xs">
            <DialogHeader className="p-0">
              <DialogTitle className="text-base">{t('learning.quitConfirmTitle')}</DialogTitle>
              <DialogDescription className="mt-2 text-sm leading-5">
                {t('learning.quitConfirmDesc', { title: unit.title })}
              </DialogDescription>
            </DialogHeader>
            <div className="mt-5 flex gap-3">
              <Button variant="secondary" className="flex-1 rounded-xl border-0 shadow-none" disabled={quitting} onClick={() => setConfirmQuit(false)}>
                {t('common.cancel')}
              </Button>
              <Button variant="destructive" className="flex-1 rounded-xl" disabled={quitting} onClick={handleQuit}>
                {quitting ? t('learning.uninstalling') : t('learning.quitConfirm')}
              </Button>
            </div>
          </DialogContent>
        </Dialog>
      </div>
    </div>
  )
}

function MyUnitCard({
  unit,
  isPackDownloaded,
  isPackInstalling,
  onDownloadPack,
}: {
  unit: MyUnit
  isPackDownloaded: boolean
  isPackInstalling: boolean
  onDownloadPack?: () => Promise<void>
}) {
  const { t } = useTranslation()
  const pct = Math.max(0, Math.min(100, unit.completionPercent ?? 0))
  const isCompleted = unit.status === 'completed' || pct >= 100
  const Icon = isCompleted ? CheckCircle2 : getCategoryIcon(unit.categoryName)
  const [confirmRestart, setConfirmRestart] = useState(false)
  const [restarting, setRestarting] = useState(false)
  const progressText = completionProgressText(t, unit)
  const showCompletionLine = !(isCompleted && unit.completion?.kind === 'manual' && unit.completion.total <= 1)
  const downloadTask = useLearningStore((state) => state.downloadTasks.find((task) => task.packId === unit.id))
  const isPackBusy = isPackInstalling || Boolean(downloadTask && downloadTask.status !== 'done' && downloadTask.status !== 'error')
  const needsDownload = !isPackDownloaded

  const handleRestart = useCallback(async () => {
    if (restarting) return
    setRestarting(true)
    setConfirmRestart(false)
    try {
      await learningApi.restartUnit(unit.id)
      // 服务端 restart 已清空进度，这里同步清空前端本地进度，
      // 否则 mergeLocalPracticeProgress 会用本地旧数据把完成度顶回 100%。
      await learningRepository.clearPackPracticeProgress(unit.id)
      useDailyPracticeStore.getState().invalidatePlans()
      await useLearningStore.getState().refreshMyUnits()
      toast.success(t('learning.learnAgainDone', { title: unit.title }))
    } catch (error) {
      showRequestError(error, t('learning.learnAgainFailed'))
    } finally {
      setRestarting(false)
    }
  }, [restarting, t, unit.id, unit.title])

  return (
    <div
      className={cn(
        'relative flex items-center gap-3 rounded-lg p-3 transition-colors',
        isCompleted ? 'bg-muted/25 text-muted-foreground' : 'bg-muted/30',
      )}
    >
      <Link
        to={`/learning/units/${unit.id}`}
        aria-disabled={needsDownload || isPackBusy}
        onClick={(event) => {
          if (needsDownload || isPackBusy) event.preventDefault()
        }}
        className={cn(
          'flex min-w-0 flex-1 items-center gap-3',
          isCompleted && 'opacity-65',
          (needsDownload || isPackBusy) && 'cursor-default',
        )}
      >
        <div className={cn(
          'relative flex aspect-square size-[72px] shrink-0 items-center justify-center overflow-hidden rounded-md bg-gradient-to-br from-sky-100 via-emerald-50 to-amber-100 text-primary dark:from-sky-950/50 dark:via-emerald-950/30 dark:to-amber-950/40',
          isCompleted && 'from-slate-100 via-emerald-50 to-slate-100 text-emerald-600 opacity-80 dark:from-slate-900/70 dark:via-emerald-950/30 dark:to-slate-950/40',
        )}>
          <PlanCoverImage src={unit.coverImage} packId={unit.id} alt={unit.title} icon={Icon} />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-start gap-2">
            <p className={cn('line-clamp-1 flex-1 text-sm font-semibold leading-5', isCompleted ? 'text-muted-foreground' : 'text-foreground')}>{unit.title}</p>
            <Badge variant={isCompleted ? 'secondary' : 'outline'} className="h-5 shrink-0 rounded-full px-2 text-[10px]">
              {isCompleted ? t('learning.done') : `${pct}%`}
            </Badge>
          </div>
          <p className="mt-0.5 line-clamp-1 text-xs text-muted-foreground">
            {displayLearningUnitLocation(unit.location, unit.contentMode === 'nqtr'
              ? t('learning.contentModeNqtr')
              : unit.contentMode === 'story' ? t('learning.contentModeStory') : unit.categoryName)}
          </p>
          <div className="mt-2 flex gap-3 text-[11px] text-muted-foreground">
            <span>{unit.vocabCount} {t('learning.vocab')}</span>
            <span>{unit.chunkCount} {t('learning.chunks')}</span>
            <span>{unit.topicCount} {t('learning.topics')}</span>
          </div>
          {showCompletionLine ? (
            <div className={cn(
              'mt-1.5 flex items-center gap-1.5 text-[11px] text-muted-foreground',
              isCompleted && 'pr-20',
            )}>
              {isCompleted && <CheckCircle2 className="size-3.5 text-emerald-600" />}
              <span>{progressText}</span>
            </div>
          ) : (
            <div className="mt-2 space-y-1.5 pr-20">
              <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
                <span className="inline-flex min-w-0 items-center gap-1.5">
                  {/* <CheckCircle2 className="size-3.5 shrink-0 text-emerald-600" />
                  <span className="truncate">{t('learning.manualCompleted')}</span> */}
                </span>
                <span className="shrink-0 font-semibold tabular-nums text-foreground/75">100%</span>
              </div>
              <Progress value={100} className="h-1" />
            </div>
          )}
          {!isCompleted && unit.topics && unit.topics.length > 0 && (
            <div className="mt-2 flex items-center gap-1.5 text-[11px] text-muted-foreground">
              <span className="size-1 rounded-full bg-primary/40" />
              <span className="line-clamp-1">{unit.topics[0]?.title}</span>
              {unit.topics.length > 1 && <span className="shrink-0 text-muted-foreground/70">+{unit.topics.length - 1}</span>}
            </div>
          )}
          {!isCompleted && <Progress value={pct} className="mt-2 h-1" />}
        </div>
      </Link>
      {needsDownload && (
        <button
          type="button"
          disabled={isPackBusy || !onDownloadPack}
          onClick={() => void onDownloadPack?.()}
          className="absolute bottom-1 right-2.5 inline-flex h-7 items-center gap-1 rounded-full bg-transparent pl-3.5 pr-2.5 text-[11px] font-medium text-foreground active:bg-muted disabled:opacity-50"
        >
          {isPackBusy ? <Loader2 className="size-3 animate-spin" /> : <Download className="size-3" />}
          {isPackBusy ? t('learning.downloading') : t('learning.redownloadPack')}
        </button>
      )}
      {!needsDownload && isCompleted ? (
        <button
          type="button"
          disabled={restarting}
          onClick={() => setConfirmRestart(true)}
          className="absolute bottom-1 right-2.5 inline-flex h-7 items-center gap-1 rounded-full bg-transparent pl-3.5 pr-2.5 text-[11px] font-medium text-foreground active:bg-muted disabled:opacity-50"
        >
          {restarting ? <Loader2 className="size-3 animate-spin" /> : <RotateCcw className="size-3" />}
          {t('learning.learnAgain')}
        </button>
      ) : (
        <ChevronRight className="size-4 shrink-0 text-muted-foreground/70" />
      )}

      <Dialog open={confirmRestart} onOpenChange={setConfirmRestart}>
        <DialogContent className="rounded-2xl p-6 sm:mx-auto sm:max-w-xs w-[90vw]">
          <DialogHeader className="p-0">
            <DialogTitle className="text-base">{t('learning.restartConfirmTitle')}</DialogTitle>
            <DialogDescription className="mt-2 text-sm leading-5">
              {t('learning.restartConfirmDesc', { title: unit.title })}
            </DialogDescription>
          </DialogHeader>
          <div className="mt-5 flex gap-3">
            <Button variant="secondary" className="flex-1 rounded-xl border-0 shadow-none" disabled={restarting} onClick={() => setConfirmRestart(false)}>
              {t('common.cancel')}
            </Button>
            <Button className="flex-1 rounded-xl" disabled={restarting} onClick={handleRestart}>
              {restarting ? <Loader2 className="size-4 animate-spin" /> : t('learning.restartConfirm')}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  )
}
