import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { AlertCircle, AlertTriangle, CheckCircle2, ChevronDown, ChevronLeft, ChevronRight, Loader2, RotateCw, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter,
} from '@/components/ui/dialog'
import { useOfflineSyncStore, type OfflineSyncFailure, type OfflineSyncLogEntry } from '@/stores/offline-sync.store'
import { offlineSyncService } from '@/lib/offline/offline-sync.service'
import { getCurrentSessionSnapshot } from '@/providers/auth-session'
import { cn } from '@/lib/cn'

const PAGE_SIZE = 5

function formatTime(value: string | undefined, locale: string) {
  if (!value) return ''
  return new Date(value).toLocaleString(locale, {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
}

function formatDetail(log: OfflineSyncLogEntry, t: (key: string, opts?: Record<string, unknown>) => string) {
  const detail = log.detail as {
    push?: { synced?: number; failed?: number; skipped?: number; operations?: Record<string, number> }
    pull?: { changed?: number; deleted?: number } | null
    refreshedPacks?: string[]
  } | null | undefined
  if (!detail) return null
  const parts: string[] = []
  if (detail.push) {
    const { synced = 0, failed = 0, skipped = 0 } = detail.push
    parts.push(t('settings.syncPushDetail', { synced, failed, skipped }))
  }
  if (detail.pull) {
    parts.push(t('settings.syncPullDetail', { count: (detail.pull.changed ?? 0) + (detail.pull.deleted ?? 0) }))
  }
  if (detail.refreshedPacks?.length) {
    parts.push(t('settings.syncPackUpdateDetail', { count: detail.refreshedPacks.length }))
  }
  return parts.length > 0 ? parts.join(' · ') : null
}

function readFailures(log: OfflineSyncLogEntry): { items: OfflineSyncFailure[]; total: number } {
  const detail = log.detail as { failures?: OfflineSyncFailure[]; failureTotal?: number } | null | undefined
  const items = Array.isArray(detail?.failures) ? detail.failures : []
  return { items, total: Math.max(detail?.failureTotal ?? 0, items.length) }
}

/** 失败项按数据类型分组，同一类型下逐条列出原因。 */
function FailureList({ log, locale }: { log: OfflineSyncLogEntry; locale: string }) {
  const { t } = useTranslation()
  const [expanded, setExpanded] = useState(false)
  const { items, total } = readFailures(log)
  const groups = useMemo(() => {
    const map = new Map<string, OfflineSyncFailure[]>()
    for (const item of items) map.set(item.entityType, [...(map.get(item.entityType) ?? []), item])
    return [...map.entries()]
  }, [items])
  if (items.length === 0) return null
  return (
    <div className="mt-1">
      <button
        type="button"
        className="flex items-center gap-1 text-[11px] font-medium text-muted-foreground"
        onClick={() => setExpanded((value) => !value)}
        aria-expanded={expanded}
      >
        <ChevronDown className={cn('size-3 transition-transform', expanded && 'rotate-180')} />
        {t('settings.syncFailureToggle', { count: total })}
      </button>
      {expanded && (
        <div className="mt-1.5 flex flex-col gap-2">
          {groups.map(([entityType, failures]) => (
            <div key={entityType} className="flex flex-col gap-1">
              <p className="text-[11px] font-medium text-foreground">
                {t(`settings.syncEntityTypes.${entityType}`, { defaultValue: entityType })} · {failures.length}
              </p>
              {failures.map((failure, index) => (
                <div key={`${failure.entityId}:${index}`} className="rounded-md bg-background/70 px-2 py-1.5">
                  <p className="break-words text-[11px] leading-4 text-destructive">{failure.error}</p>
                  <p className="mt-0.5 text-[10px] leading-4 text-muted-foreground">
                    {[
                      t('settings.syncFailureRetryCount', { count: failure.retryCount }),
                      failure.quarantined
                        ? t('settings.syncFailureQuarantined')
                        : failure.nextRetryAt
                          ? t('settings.syncFailureNextRetry', { time: formatTime(failure.nextRetryAt, locale) })
                          : null,
                    ].filter(Boolean).join(' · ')}
                  </p>
                </div>
              ))}
            </div>
          ))}
          {total > items.length && (
            <p className="text-[10px] text-muted-foreground">{t('settings.syncFailureMore', { count: total - items.length })}</p>
          )}
        </div>
      )}
    </div>
  )
}

interface SyncLogDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
}

export function SyncLogDialog({ open, onOpenChange }: SyncLogDialogProps) {
  const { t, i18n } = useTranslation()
  const { logs, clearLogs, isSyncing } = useOfflineSyncStore()
  const [retrying, setRetrying] = useState(false)
  const latestFinished = logs.find((log) => log.status !== 'running')
  const hasFailures = latestFinished ? readFailures(latestFinished).total > 0 : false
  const retryFailed = async () => {
    const userId = getCurrentSessionSnapshot()?.user?.id
    if (!userId || retrying || isSyncing) return
    setRetrying(true)
    toast(t('settings.syncRetryFailedStarted'))
    try {
      // retryNow：把失败项（含已暂停自动重试的）恢复为待同步并立即执行一轮
      await offlineSyncService.sync(userId, { quiet: true, retryNow: true })
    } catch (error) {
      console.warn('[sync-log] retry failed items failed:', error)
    } finally {
      setRetrying(false)
    }
  }
  const [page, setPage] = useState(1)
  const totalPages = Math.max(1, Math.ceil(logs.length / PAGE_SIZE))

  const pagedLogs = useMemo(() => {
    const start = (page - 1) * PAGE_SIZE
    return logs.slice(start, start + PAGE_SIZE)
  }, [logs, page])

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="w-[90vw] max-w-md gap-4 rounded-2xl p-5">
        <DialogHeader>
          <DialogTitle>{t('settings.syncLogTitle')}</DialogTitle>
          <DialogDescription className="text-xs">
            {t('settings.syncLogCountHint', { count: logs.length })}
          </DialogDescription>
        </DialogHeader>

        {logs.length > 0 ? (
          <div className="min-h-0 max-h-[60dvh] space-y-1.5 overflow-y-auto">
            {pagedLogs.map((log) => {
              const isPartial = log.status === 'partial'
              const isFailed = log.status === 'failed' || (!isPartial && Boolean(log.error))
              const Icon = log.status === 'running' ? Loader2 : isPartial ? AlertTriangle : isFailed ? AlertCircle : CheckCircle2
              const tone = log.status === 'running'
                ? 'bg-primary/10 text-primary'
                : isPartial
                  ? 'bg-amber-500/10 text-amber-600'
                  : isFailed
                    ? 'bg-destructive/10 text-destructive'
                    : 'bg-emerald-500/10 text-emerald-600'
              const detail = formatDetail(log, t)
              // 有逐条失败明细时，用可展开的明细代替被拼接的单行错误
              const hasFailureList = readFailures(log).items.length > 0
              return (
                <div key={log.id} className="flex items-start gap-2 rounded-lg bg-muted/40 px-2.5 py-2">
                  <div className={cn('mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-md', tone)}>
                    <Icon className={cn('size-3.5', log.status === 'running' && 'animate-spin')} />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-start justify-between gap-2">
                      <p className="min-w-0 break-words text-xs font-medium">
                        {log.status === 'running' ? t('settings.syncRunning') : log.summary}
                      </p>
                      <span className="shrink-0 text-[10px] tabular-nums text-muted-foreground/60">
                        {formatTime(log.finishedAt ?? log.startedAt, i18n.language)}
                      </span>
                    </div>
                    {((!hasFailureList && log.error) || detail) && (
                      <p className="mt-0.5 break-words text-[11px] leading-4 text-muted-foreground">
                        {hasFailureList ? detail : (log.error ?? detail)}
                      </p>
                    )}
                    <FailureList log={log} locale={i18n.language} />
                  </div>
                </div>
              )
            })}

            {totalPages > 1 && (
              <div className="flex items-center justify-between pt-2">
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-7 gap-1 border-0 bg-primary/10 px-2 text-xs text-primary shadow-none hover:bg-primary/16 hover:text-primary"
                  disabled={page <= 1}
                  onClick={() => setPage((p) => p - 1)}
                >
                  <ChevronLeft className="size-3.5" /> {t('common.prevPage')}
                </Button>
                <span className="text-xs text-muted-foreground">{page} / {totalPages}</span>
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-7 gap-1 border-0 bg-primary/10 px-2 text-xs text-primary shadow-none hover:bg-primary/16 hover:text-primary"
                  disabled={page >= totalPages}
                  onClick={() => setPage((p) => p + 1)}
                >
                  {t('common.nextPage')} <ChevronRight className="size-3.5" />
                </Button>
              </div>
            )}
          </div>
        ) : (
          <p className="py-10 text-center text-sm text-muted-foreground">{t('settings.syncEmpty')}</p>
        )}

        <DialogFooter className="gap-1 sm:justify-start">
          {hasFailures && (
            <Button
              variant="ghost"
              size="sm"
              className="gap-1.5 text-xs text-primary hover:text-primary"
              onClick={() => void retryFailed()}
              disabled={retrying || isSyncing}
            >
              <RotateCw className={cn('size-3.5', retrying && 'animate-spin')} /> {t('settings.syncRetryFailed')}
            </Button>
          )}
          <Button
            variant="ghost"
            size="sm"
            className="gap-1.5 text-xs text-destructive hover:text-destructive"
            onClick={() => { clearLogs(); onOpenChange(false) }}
            disabled={logs.length === 0}
          >
            <Trash2 className="size-3.5" /> {t('settings.clearAllLogs')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
