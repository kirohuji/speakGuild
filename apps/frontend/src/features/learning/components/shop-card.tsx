import { showRequestError } from '@/lib/request-feedback'
import { useState, useCallback, useEffect } from 'react'
import { useTranslation } from 'react-i18next'
import { useNavigate } from 'react-router-dom'
import { Lock, ArrowRight, CheckCircle2, ChevronLeft, ChevronRight, RotateCcw, X } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Progress } from '@/components/ui/progress'
import { Spinner } from '@/components/ui/spinner'
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription,
} from '@/components/ui/dialog'
import { cn } from '@/lib/cn'
import { MarkdownRenderer } from '@/components/common/markdown-renderer'
import { learningApi, type LearningUnitSummary } from '../api/learning-api'
import { getCategoryIcon } from './category-icons'
import { UnitCover } from './unit-cover'
import { useLearningStore } from '@/stores/learning.store'
import { learningRepository } from '@/lib/offline'
import { useDailyPracticeStore } from '@/stores/daily-practice.store'
import { toast } from 'sonner'
import { displayLearningUnitLocation } from '../lib/learning-unit-display'

function packageTypeLabel(t: (key: string) => string, type?: LearningUnitSummary['packageType']) {
  if (type === 'exam') return t('learning.packageTypeExam')
  if (type === 'story') return t('learning.packageTypeStory')
  if (type === 'nqtr') return t('learning.packageTypeNqtr')
  if (type === 'course') return t('learning.packageTypeCourse')
  if (type === 'foundation') return t('learning.packageTypeFoundation')
  return t('learning.packageTypeDaily')
}

function contentModeLabel(t: (key: string) => string, mode?: LearningUnitSummary['contentMode']) {
  if (mode === 'writing') return t('learning.contentModeWriting')
  if (mode === 'reading') return t('learning.contentModeReading')
  if (mode === 'listening') return t('learning.contentModeListening')
  if (mode === 'novel') return t('learning.contentModeNovel')
  if (mode === 'story') return t('learning.contentModeStory')
  if (mode === 'nqtr') return t('learning.contentModeNqtr')
  return t('learning.contentModePractice')
}

export type ShopUnitCardUnit = LearningUnitSummary & { categoryName?: string }

interface ShopUnitDetailPanelProps {
  unit: ShopUnitCardUnit
  onEnroll?: (id: string) => Promise<boolean>
  onClose?: () => void
  /** rail=桌面右栏（可关）；dialog=弹层内嵌 */
  variant?: 'dialog' | 'rail'
  className?: string
}

/** 学习包详情：封面/介绍/CTA 固定，仅话题列表滚动 */
export function ShopUnitDetailPanel({
  unit,
  onEnroll,
  onClose,
  variant = 'dialog',
  className,
}: ShopUnitDetailPanelProps) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const [acquiring, setAcquiring] = useState(false)
  const [restarting, setRestarting] = useState(false)
  const [restartAfterDownload, setRestartAfterDownload] = useState(false)
  const [topicPage, setTopicPage] = useState(1)
  const pageSize = 6
  const Icon = (unit.isUnlocked && !unit.isLocked) ? getCategoryIcon(unit.categoryName ?? '') : Lock
  const totalTopicPages = Math.max(1, Math.ceil((unit.topics?.length ?? 0) / pageSize))
  const pagedTopics = (unit.topics ?? []).slice((topicPage - 1) * pageSize, topicPage * pageSize)
  const planUnit = useLearningStore((s) => s.myUnits.find((myUnit) => myUnit.id === unit.id))
  const isJoinedInPlan = Boolean(planUnit)
  const downloadTask = useLearningStore((s) =>
    s.downloadTasks.find((task) => task.packId === unit.id),
  )
  const installedPack = useLearningStore((s) =>
    s.downloadedPacks.find((pack) => pack.packId === unit.id && pack.status === 'installed'),
  )
  const isDownloading = downloadTask?.status === 'downloading' || downloadTask?.status === 'extracting'
  const isPackReady = Boolean(installedPack || downloadTask?.status === 'done')
  const isJoined = isJoinedInPlan && isPackReady
  const progressUnit = planUnit ?? unit
  const isCompleted = progressUnit.status === 'completed' || (progressUnit.completionPercent ?? 0) >= 100
  const displayLocation = displayLearningUnitLocation(unit.location, contentModeLabel(t, unit.contentMode))
  const downloadProgress = downloadTask?.progress ?? 0
  const downloadPercent = Math.max(0, Math.min(100, Math.round(downloadProgress)))

  useEffect(() => {
    setTopicPage(1)
    setRestartAfterDownload(false)
  }, [unit.id])

  const handleAcquire = useCallback(async () => {
    if (acquiring || !unit.isUnlocked || unit.isLocked) return
    setAcquiring(true)
    try {
      await onEnroll?.(unit.id)
    } catch {
      // 学习计划 store 已展示具体错误
    } finally {
      setAcquiring(false)
    }
  }, [unit.id, unit.isUnlocked, unit.isLocked, acquiring, onEnroll])

  const restartLearning = useCallback(async () => {
    if (restarting) return
    setRestarting(true)
    try {
      await learningApi.restartUnit(unit.id)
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

  const handleRestart = useCallback(async () => {
    if (restarting || acquiring) return
    if (installedPack) {
      await restartLearning()
      return
    }
    setAcquiring(true)
    try {
      const enrolled = await onEnroll?.(unit.id)
      if (enrolled) setRestartAfterDownload(true)
    } catch {
      // 学习计划 store 已展示具体错误
    } finally {
      setAcquiring(false)
    }
  }, [acquiring, installedPack, onEnroll, restartLearning, restarting, unit.id])

  useEffect(() => {
    if (!restartAfterDownload) return
    if (installedPack && !restarting) {
      void restartLearning().finally(() => setRestartAfterDownload(false))
      return
    }
    if (
      !acquiring
      && !isDownloading
      && downloadTask?.status !== 'queued'
      && (!downloadTask || downloadTask.status === 'error' || downloadTask.status === 'paused')
    ) {
      setRestartAfterDownload(false)
    }
  }, [acquiring, downloadTask, installedPack, isDownloading, restartAfterDownload, restartLearning, restarting])

  const goContinue = () => {
    onClose?.()
    navigate(`/learning/units/${unit.id}`)
  }

  return (
    <div className={cn('flex min-h-0 flex-1 flex-col', className)}>
      <div className={cn('flex shrink-0 gap-3 bg-muted/30 p-4', variant === 'rail' && 'relative rounded-xl')}>
        <UnitCover unit={unit} icon={Icon} className="size-20" />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge variant="secondary" className="rounded-full border-0 text-[10px] shadow-none">{packageTypeLabel(t, unit.packageType)}</Badge>
            <Badge variant="secondary" className="rounded-full border-0 text-[10px] shadow-none">{contentModeLabel(t, unit.contentMode)}</Badge>
            {isCompleted && (
              <Badge className="rounded-full border-0 bg-emerald-500/10 text-[10px] text-emerald-600 shadow-none hover:bg-emerald-500/10 dark:text-emerald-400">
                <CheckCircle2 className="mr-1 size-3" />
                {t('learning.done')}
              </Badge>
            )}
            {(!unit.isUnlocked || unit.isLocked) && <Badge variant="secondary" className="rounded-full border-0 text-[10px] shadow-none">{t('learning.locked')}</Badge>}
          </div>
          <h3 className="mt-2 line-clamp-2 text-base font-bold leading-5 text-foreground">{unit.title}</h3>
          <p className="mt-1 line-clamp-2 text-xs leading-5 text-muted-foreground">{displayLocation}</p>
          <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
            <span>{unit.vocabCount} {t('learning.vocab')}</span>
            <span>{unit.chunkCount} {t('learning.chunks')}</span>
            <span>{unit.topicCount} {t('learning.topics')}</span>
          </div>
        </div>
        {variant === 'rail' && onClose && (
          <button
            type="button"
            onClick={onClose}
            className="absolute right-2 top-2 flex size-8 items-center justify-center rounded-full bg-background/70 text-muted-foreground transition-colors hover:bg-background hover:text-foreground"
            aria-label={t('common.close')}
          >
            <X className="size-4" />
          </button>
        )}
      </div>

      {unit.description && (
        <div className="shrink-0 border-b border-border/50 px-4 py-3">
          <p className="mb-1.5 text-[11px] font-semibold tracking-wide text-muted-foreground">基本介绍</p>
          <div className={cn(variant === 'rail' ? 'max-h-28 overflow-y-auto scrollbar-hide' : 'max-h-20 overflow-hidden')}>
            <MarkdownRenderer
              content={unit.description}
              className="text-xs leading-5 text-muted-foreground [&_p]:my-0 [&_ul]:my-1 [&_ol]:my-1 [&_li]:my-0"
            />
          </div>
        </div>
      )}

      <div className="shrink-0 p-4">
        {isDownloading ? (
          <div className="flex items-center gap-3">
            <div className="h-2 flex-1 overflow-hidden rounded-full bg-muted">
              <div
                className="h-full rounded-full bg-primary transition-all duration-300"
                style={{ width: `${downloadProgress}%` }}
              />
            </div>
            <span className="w-8 shrink-0 text-right text-xs text-muted-foreground tabular-nums">{downloadPercent}%</span>
          </div>
        ) : downloadTask?.status === 'queued' ? (
          <Button className="w-full gap-2" disabled>
            <Spinner data-icon="inline-start" />
            {t('learning.waitingDownload')}
          </Button>
        ) : downloadTask?.status === 'error' ? (
          <Button className="w-full gap-2" variant="destructive" onClick={handleAcquire}>
            {t('learning.downloadFailedRetry')}
          </Button>
        ) : isCompleted ? (
          <Button className="w-full gap-2" disabled={acquiring || restarting} onClick={handleRestart}>
            {acquiring || restarting ? <Spinner data-icon="inline-start" /> : <RotateCcw className="size-4" />}
            {acquiring
              ? t('learning.downloading')
              : restarting
                ? t('learning.learnAgain')
                : isPackReady ? t('learning.learnAgain') : t('learning.redownloadPack')}
          </Button>
        ) : downloadTask?.status === 'done' || isJoined ? (
          <Button variant="secondary" className="w-full gap-2 border-0 shadow-none" onClick={goContinue}>
            <ArrowRight className="size-4" />
            {t('learning.continue')}
          </Button>
        ) : (
          <Button className="w-full gap-2" disabled={!unit.isUnlocked || unit.isLocked || acquiring} onClick={handleAcquire} data-spotlight="confirm-start">
            {acquiring ? <Spinner data-icon="inline-start" /> : <ArrowRight className="size-4" />}
            {acquiring ? t('learning.downloading') : unit.isUnlocked && !unit.isLocked ? t('learning.start') : t('learning.unlock')}
          </Button>
        )}
      </div>

      <div className="shrink-0 bg-muted/30 px-3 py-2.5">
        <div className="flex min-w-0 items-center justify-between gap-2">
          <p className="text-xs font-medium text-foreground">{t('learning.topicList')}</p>
          {totalTopicPages > 1 && (
            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                aria-label="上一页话题"
                disabled={topicPage === 1}
                onClick={() => setTopicPage((p) => Math.max(1, p - 1))}
                className="flex size-7 items-center justify-center rounded-full bg-primary/10 text-primary transition-colors hover:bg-primary/16 disabled:opacity-35"
              >
                <ChevronLeft className="size-3.5" />
              </button>
              <span className="min-w-9 text-center text-[11px] tabular-nums text-muted-foreground">{topicPage}/{totalTopicPages}</span>
              <button
                type="button"
                aria-label="下一页话题"
                disabled={topicPage === totalTopicPages}
                onClick={() => setTopicPage((p) => Math.min(totalTopicPages, p + 1))}
                className="flex size-7 items-center justify-center rounded-full bg-primary/10 text-primary transition-colors hover:bg-primary/16 disabled:opacity-35"
              >
                <ChevronRight className="size-3.5" />
              </button>
            </div>
          )}
        </div>
      </div>

      <div className="scrollbar-hide min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain px-3 py-2 pb-4">
        {pagedTopics.length > 0 ? (
          <div className="flex flex-col gap-1.5">
            {pagedTopics.map((topic, index) => (
              <div key={topic.id} className="flex min-w-0 items-center gap-2 overflow-hidden rounded-lg bg-muted/25 px-2.5 py-2.5">
                <div className="flex size-6 shrink-0 items-center justify-center rounded-full bg-primary/10 text-[11px] font-semibold leading-none text-primary">
                  {(topicPage - 1) * pageSize + index + 1}
                </div>
                <div className="min-w-0 flex-1">
                  <p className="line-clamp-1 text-sm font-medium text-foreground">{topic.title}</p>
                  <p className="mt-0.5 truncate text-[11px] leading-4 text-muted-foreground">
                    {topic.description?.trim() || '暂无说明'}
                  </p>
                </div>
                <Badge variant="outline" className="shrink-0 rounded-full text-[10px]">{topic.difficulty}</Badge>
              </div>
            ))}
          </div>
        ) : (
          <p className="py-8 text-center text-sm text-muted-foreground">{t('learning.noTopics')}</p>
        )}
      </div>
    </div>
  )
}

interface Props {
  unit: ShopUnitCardUnit
  onMemberOpen: () => void
  onEnroll?: (id: string) => Promise<boolean>
  /** 桌面：点选后由父级在右栏展示详情，不再弹 Dialog */
  onSelect?: (unit: ShopUnitCardUnit) => void
  selected?: boolean
  [key: `data-${string}`]: string | undefined
}

export function ShopCard({ unit, onMemberOpen, onEnroll, onSelect, selected, ...rest }: Props) {
  const { t } = useTranslation()
  const [detailOpen, setDetailOpen] = useState(false)
  const Icon = (unit.isUnlocked && !unit.isLocked) ? getCategoryIcon(unit.categoryName ?? '') : Lock
  const planUnit = useLearningStore((s) => s.myUnits.find((myUnit) => myUnit.id === unit.id))
  const downloadTask = useLearningStore((s) =>
    s.downloadTasks.find((task) => task.packId === unit.id),
  )
  const installedPack = useLearningStore((s) =>
    s.downloadedPacks.find((pack) => pack.packId === unit.id && pack.status === 'installed'),
  )
  const isDownloading = downloadTask?.status === 'downloading' || downloadTask?.status === 'extracting'
  const isPackReady = Boolean(installedPack || downloadTask?.status === 'done')
  const isJoined = Boolean(planUnit) && isPackReady
  const progressUnit = planUnit ?? unit
  const isCompleted = progressUnit.status === 'completed' || (progressUnit.completionPercent ?? 0) >= 100
  const displayLocation = displayLearningUnitLocation(unit.location, contentModeLabel(t, unit.contentMode))
  const downloadProgress = downloadTask?.progress ?? 0
  const useRail = Boolean(onSelect)

  return (
    <>
      <button
        type="button"
        onClick={() => {
          if (!unit.isUnlocked || unit.isLocked) { onMemberOpen(); return }
          if (onSelect) {
            onSelect(unit)
            return
          }
          setDetailOpen(true)
        }}
        className={cn(
          'flex w-full gap-3 rounded-lg p-3 text-left transition-colors',
          selected
            ? 'bg-primary/[0.08]'
            : isCompleted
              ? 'bg-muted/25 text-muted-foreground hover:bg-muted/35'
              : 'bg-muted/30 hover:bg-muted/50',
        )}
        {...rest}
      >
        <UnitCover
          unit={unit}
          icon={isCompleted ? CheckCircle2 : Icon}
          className={cn(
            isCompleted && 'from-slate-100 via-emerald-50 to-slate-100 text-emerald-600 opacity-80 dark:from-slate-900/70 dark:via-emerald-950/30 dark:to-slate-950/40',
          )}
        />
        <div className="min-w-0 flex-1 py-0.5">
          <div className="flex items-start gap-2">
            <h3 className={cn('line-clamp-1 flex-1 text-sm font-semibold leading-5', isCompleted ? 'text-muted-foreground' : 'text-foreground')}>{unit.title}</h3>
            {isCompleted && (
              <Badge variant="secondary" className="h-5 shrink-0 rounded-full border-0 px-2 text-[10px] shadow-none">
                {t('learning.done')}
              </Badge>
            )}
            {(!unit.isUnlocked || unit.isLocked) && <Lock className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />}
          </div>
          <p className="mt-0.5 line-clamp-1 text-xs text-muted-foreground">{displayLocation}</p>
          <p className="mt-1 line-clamp-2 text-xs leading-5 text-muted-foreground">
            {unit.topicCount}{t('learning.topics')} · {unit.vocabCount}{t('learning.vocab')} · {unit.chunkCount}{t('learning.chunks')}
          </p>
          {isCompleted && (
            <div className="mt-1.5 space-y-1.5">
              <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
                <span className="flex items-center gap-1.5">
                  <CheckCircle2 className="size-3.5 text-emerald-600" />
                  {t('learning.done')}
                </span>
                <span className="font-semibold tabular-nums text-foreground/75">100%</span>
              </div>
              <Progress value={100} className="h-1" />
            </div>
          )}
          <div className="mt-2 flex items-center gap-1.5">
            <Badge variant="secondary" className="h-5 rounded-full border-0 px-2 text-[10px] shadow-none">{packageTypeLabel(t, unit.packageType)}</Badge>
            <Badge variant="secondary" className="h-5 rounded-full border-0 px-2 text-[10px] shadow-none">{contentModeLabel(t, unit.contentMode)}</Badge>
            {!isCompleted && isJoined && (
              <Badge className="h-5 rounded-full border-0 bg-emerald-500/10 px-2 text-[10px] text-emerald-600 shadow-none hover:bg-emerald-500/10 dark:text-emerald-400">
                {unit.completionPercent}%
              </Badge>
            )}
          </div>
          {isDownloading && (
            <div className="mt-2 flex items-center gap-2">
              <div className="h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-muted">
                <div
                  className="h-full rounded-full bg-primary transition-all duration-300"
                  style={{ width: `${downloadProgress}%` }}
                />
              </div>
              <span className="w-8 text-right text-[10px] font-semibold tabular-nums text-muted-foreground">
                {Math.round(downloadProgress)}%
              </span>
            </div>
          )}
          {downloadTask?.status === 'queued' && (
            <p className="mt-1 text-[10px] text-muted-foreground">{t('learning.queued')}</p>
          )}
        </div>
      </button>

      {!useRail && (
        <Dialog open={detailOpen} onOpenChange={setDetailOpen}>
          <DialogContent className="flex max-h-[88dvh] w-[90vw] min-h-0 min-w-0 flex-col gap-0 overflow-hidden rounded-2xl p-0 sm:max-w-md">
            <DialogHeader className="sr-only">
              <DialogTitle>{unit.title}</DialogTitle>
              <DialogDescription>{displayLocation}</DialogDescription>
            </DialogHeader>
            <ShopUnitDetailPanel
              unit={unit}
              onEnroll={onEnroll}
              onClose={() => setDetailOpen(false)}
              variant="dialog"
            />
          </DialogContent>
        </Dialog>
      )}
    </>
  )
}
