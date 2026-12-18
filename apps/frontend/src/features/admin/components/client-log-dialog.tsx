import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Copy,
  Download,
  Loader2,
  Play,
  Search,
  Square,
  Terminal,
  Trash2,
} from 'lucide-react'
import { toast } from 'sonner'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { Select } from '@/components/ui/select'
import { cn } from '@/lib/cn'
import type { RemoteLogLevel } from '@/lib/remote-logger'
import {
  setUserRemoteLog,
  subscribeClientLogs,
  type ClientLogItem,
  type ClientLogStreamStatus,
} from '@/features/admin/api-client-logs'

const MAX_DISPLAY_LOGS = 5000
const ALL_LEVELS: RemoteLogLevel[] = ['log', 'info', 'warn', 'error']
const OTA_RELOAD_TAGS = new Set([
  'boot',
  'ota',
  'ota.set',
  'appReloaded',
  'updateFailed',
  'crash-recovery',
  'pagehide',
])
const OTA_RELOAD_REGEX =
  /updater|capacitorupdater|notifyappready|checkrevert|reload|revert|bundle|pagehide|unclean restart/i

type QuickPreset = 'all' | 'errors' | 'ota'

interface ClientLogDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  user: {
    id: string
    name?: string | null
    email: string
  }
}

function shortSession(sessionId: string): string {
  return sessionId.length > 8 ? sessionId.slice(0, 8) : sessionId
}

function formatTime(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  const hh = String(date.getHours()).padStart(2, '0')
  const mm = String(date.getMinutes()).padStart(2, '0')
  const ss = String(date.getSeconds()).padStart(2, '0')
  const ms = String(date.getMilliseconds()).padStart(3, '0')
  return `${hh}:${mm}:${ss}.${ms}`
}

function formatDeviceLabel(entry: ClientLogItem): string {
  const parts: string[] = []
  if (entry.device.platform) parts.push(entry.device.platform)
  if (entry.device.deviceModel) parts.push(entry.device.deviceModel)
  if (entry.device.bundleVersion) parts.push(`ota:${entry.device.bundleVersion}`)
  else if (entry.device.nativeVersion) parts.push(`v${entry.device.nativeVersion}`)
  return parts.join(' ') || 'unknown'
}

function formatEntryLine(entry: ClientLogItem): string {
  const level = entry.level.toUpperCase().padEnd(5, ' ')
  const tag = entry.tag ? ` [${entry.tag}]` : ''
  const crash = entry.isCrashRecovery ? ' [CRASH_RECOVERY]' : ''
  const device = formatDeviceLabel(entry)
  const route = entry.route ? ` (${entry.route})` : ''
  return `${entry.ts} [${level}] [${device} #${shortSession(entry.sessionId)}:${entry.seq}]${crash}${tag} ${entry.message}${route}`
}

function isOtaOrReload(entry: ClientLogItem): boolean {
  if (entry.isCrashRecovery) return true
  if (entry.tag && OTA_RELOAD_TAGS.has(entry.tag)) return true
  return OTA_RELOAD_REGEX.test(entry.message)
}

function levelBadgeClass(level: RemoteLogLevel): string {
  switch (level) {
    case 'error':
      return 'text-red-400'
    case 'warn':
      return 'text-amber-300'
    case 'info':
      return 'text-sky-300'
    default:
      return 'text-zinc-400'
  }
}

export function ClientLogDialog({ open, onOpenChange, user }: ClientLogDialogProps) {
  const [monitoring, setMonitoring] = useState(false)
  const [toggling, setToggling] = useState(false)
  const [status, setStatus] = useState<ClientLogStreamStatus>('idle')
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const [logs, setLogs] = useState<ClientLogItem[]>([])

  const [levels, setLevels] = useState<Set<RemoteLogLevel>>(() => new Set(ALL_LEVELS))
  const [preset, setPreset] = useState<QuickPreset>('all')
  const [sessionFilter, setSessionFilter] = useState('')
  const [keyword, setKeyword] = useState('')
  const [autoScroll, setAutoScroll] = useState(true)
  const [exportFilteredOnly, setExportFilteredOnly] = useState(true)

  const unsubscribeRef = useRef<(() => void) | null>(null)
  const monitoringRef = useRef(false)
  const userIdRef = useRef(user.id)
  const scrollRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    userIdRef.current = user.id
  }, [user.id])

  const teardownStream = useCallback(() => {
    unsubscribeRef.current?.()
    unsubscribeRef.current = null
  }, [])

  const stopMonitoring = useCallback(async (notifyServer = true) => {
    const wasMonitoring = monitoringRef.current
    monitoringRef.current = false
    teardownStream()
    setMonitoring(false)
    setStatus('idle')
    setErrorMessage(null)

    if (notifyServer && wasMonitoring) {
      try {
        await setUserRemoteLog(userIdRef.current, false)
      } catch {
        // best-effort; backend TTL will auto-expire
      }
    }
  }, [teardownStream])

  const startMonitoring = async () => {
    if (toggling) return
    setToggling(true)
    setErrorMessage(null)
    try {
      teardownStream()
      setLogs([])
      setSessionFilter('')
      await setUserRemoteLog(user.id, true)
      monitoringRef.current = true
      setMonitoring(true)

      unsubscribeRef.current = subscribeClientLogs(user.id, {
        onStatus: (nextStatus, msg) => {
          setStatus(nextStatus)
          if (msg) setErrorMessage(msg)
        },
        onEntries: (incoming) => {
          setLogs((prev) => {
            const merged = prev.concat(incoming)
            return merged.length > MAX_DISPLAY_LOGS
              ? merged.slice(merged.length - MAX_DISPLAY_LOGS)
              : merged
          })
        },
      })
    } catch (err: any) {
      monitoringRef.current = false
      setMonitoring(false)
      setStatus('error')
      const msg = err?.message || '开启监控失败'
      setErrorMessage(msg)
      toast.error(msg)
    } finally {
      setToggling(false)
    }
  }

  // Stop monitoring automatically when dialog closes or unmounts
  useEffect(() => {
    if (!open && monitoringRef.current) {
      void stopMonitoring(true)
    }
  }, [open, stopMonitoring])

  useEffect(() => {
    return () => {
      if (monitoringRef.current) {
        teardownStream()
        monitoringRef.current = false
        void setUserRemoteLog(userIdRef.current, false).catch(() => undefined)
      }
    }
  }, [teardownStream])

  const sessionOptions = useMemo(() => {
    const map = new Map<string, string>()
    for (const entry of logs) {
      const existing = map.get(entry.sessionId)
      const label = `${formatDeviceLabel(entry)} · #${shortSession(entry.sessionId)}`
      if (!existing || label.length > existing.length) {
        map.set(entry.sessionId, label)
      }
    }
    return Array.from(map.entries()).map(([id, label]) => ({ id, label }))
  }, [logs])

  const filteredLogs = useMemo(() => {
    const q = keyword.trim().toLowerCase()
    return logs.filter((entry) => {
      if (preset === 'errors' && entry.level !== 'error') return false
      if (preset === 'ota' && !isOtaOrReload(entry)) return false
      if (preset === 'all' && !levels.has(entry.level)) return false
      if (sessionFilter && entry.sessionId !== sessionFilter) return false
      if (q) {
        const hay = `${entry.tag ?? ''} ${entry.message} ${entry.route ?? ''}`.toLowerCase()
        if (!hay.includes(q)) return false
      }
      return true
    })
  }, [logs, preset, levels, sessionFilter, keyword])

  const hasActiveFilter =
    preset !== 'all' ||
    levels.size !== ALL_LEVELS.length ||
    Boolean(sessionFilter) ||
    Boolean(keyword.trim())

  useEffect(() => {
    if (!autoScroll) return
    const el = scrollRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [filteredLogs.length, autoScroll])

  const toggleLevel = (level: RemoteLogLevel) => {
    setPreset('all')
    setLevels((prev) => {
      const next = new Set(prev)
      if (next.has(level)) next.delete(level)
      else next.add(level)
      return next
    })
  }

  const getExportEntries = () =>
    hasActiveFilter && exportFilteredOnly ? filteredLogs : logs

  const handleCopy = async () => {
    const target = getExportEntries()
    if (target.length === 0) {
      toast.info('暂无可复制的日志')
      return
    }
    try {
      await navigator.clipboard.writeText(target.map(formatEntryLine).join('\n'))
      toast.success(`已复制 ${target.length} 条日志`)
    } catch {
      toast.error('复制失败，请检查浏览器剪贴板权限')
    }
  }

  const handleDownload = () => {
    const target = getExportEntries()
    if (target.length === 0) {
      toast.info('暂无可下载的日志')
      return
    }
    const text = target.map(formatEntryLine).join('\n')
    const blob = new Blob([text], { type: 'text/plain;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
    const safeUser = (user.email || user.id).replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 32)
    const a = document.createElement('a')
    a.href = url
    a.download = `client-log-${safeUser}-${stamp}.log`
    document.body.appendChild(a)
    a.click()
    a.remove()
    URL.revokeObjectURL(url)
  }

  const statusMeta = (() => {
    if (!monitoring) return { dot: 'bg-zinc-400', label: '未开启' }
    switch (status) {
      case 'connected':
        return { dot: 'bg-emerald-500 animate-pulse', label: '监控中（实时）' }
      case 'connecting':
        return { dot: 'bg-sky-500 animate-pulse', label: '连接中...' }
      case 'reconnecting':
        return { dot: 'bg-amber-500 animate-pulse', label: '重连中...' }
      case 'error':
        return { dot: 'bg-red-500', label: errorMessage || '连接异常' }
      default:
        return { dot: 'bg-zinc-400', label: '未开启' }
    }
  })()

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex h-[85vh] max-w-5xl flex-col gap-3 overflow-hidden p-5">
        <DialogHeader className="shrink-0">
          <div className="flex flex-wrap items-center justify-between gap-2 pr-6">
            <div>
              <DialogTitle className="flex items-center gap-2 text-base">
                <Terminal className="h-4 w-4 text-primary" />
                实时客户端日志
              </DialogTitle>
              <DialogDescription className="mt-0.5 text-xs">
                目标用户：{user.name || '未命名'}（{user.email}）· 仅内存转发不落盘，关闭弹窗自动停止；该用户登录的所有设备均会上报（自动排除后台页面）。
              </DialogDescription>
            </div>
            <div className="flex items-center gap-2">
              <Badge variant="outline" className="gap-1.5 text-xs font-normal">
                <span className={cn('inline-block h-2 w-2 rounded-full', statusMeta.dot)} />
                {statusMeta.label}
              </Badge>
              {monitoring ? (
                <Button
                  size="sm"
                  variant="destructive"
                  className="h-8 gap-1.5"
                  onClick={() => void stopMonitoring(true)}
                  disabled={toggling}
                >
                  <Square className="h-3.5 w-3.5" />
                  停止监控
                </Button>
              ) : (
                <Button
                  size="sm"
                  className="h-8 gap-1.5"
                  onClick={() => void startMonitoring()}
                  disabled={toggling}
                >
                  {toggling ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}
                  开始监控
                </Button>
              )}
            </div>
          </div>
        </DialogHeader>

        {/* 过滤栏 */}
        <div className="flex shrink-0 flex-wrap items-center gap-2 rounded-lg border bg-muted/30 px-3 py-2">
          <div className="flex items-center gap-1">
            {([
              { key: 'all', label: '全部' },
              { key: 'errors', label: '仅错误' },
              { key: 'ota', label: 'OTA / 重启' },
            ] as const).map((item) => (
              <Button
                key={item.key}
                type="button"
                size="sm"
                variant={preset === item.key ? 'default' : 'ghost'}
                className="h-7 px-2 text-xs"
                onClick={() => {
                  setPreset(item.key)
                  if (item.key === 'all') setLevels(new Set(ALL_LEVELS))
                }}
              >
                {item.label}
              </Button>
            ))}
          </div>

          <div className="h-4 w-px bg-border" />

          <div className="flex items-center gap-1">
            {ALL_LEVELS.map((lvl) => {
              const active = preset === 'all' && levels.has(lvl)
              return (
                <button
                  key={lvl}
                  type="button"
                  onClick={() => toggleLevel(lvl)}
                  className={cn(
                    'rounded border px-1.5 py-0.5 font-mono text-[11px] uppercase transition-colors',
                    active
                      ? lvl === 'error'
                        ? 'border-red-500/40 bg-red-500/15 text-red-600 dark:text-red-400'
                        : lvl === 'warn'
                          ? 'border-amber-500/40 bg-amber-500/15 text-amber-700 dark:text-amber-300'
                          : lvl === 'info'
                            ? 'border-sky-500/40 bg-sky-500/15 text-sky-700 dark:text-sky-300'
                            : 'border-border bg-background text-foreground'
                      : 'border-transparent text-muted-foreground hover:bg-muted',
                  )}
                >
                  {lvl}
                </button>
              )
            })}
          </div>

          <Select
            className="h-7 w-48 text-xs"
            value={sessionFilter}
            onChange={(e) => setSessionFilter(e.target.value)}
            aria-label="按设备或会话过滤"
          >
            <option value="">全部设备 / 会话（{sessionOptions.length}）</option>
            {sessionOptions.map((opt) => (
              <option key={opt.id} value={opt.id}>
                {opt.label}
              </option>
            ))}
          </Select>

          <div className="relative min-w-[160px] flex-1">
            <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              className="h-7 pl-7 text-xs"
              placeholder="关键词过滤（如 Updater / sync）"
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
            />
          </div>
        </div>

        {/* 终端日志区域 */}
        <div
          ref={scrollRef}
          className="min-h-0 flex-1 overflow-y-auto rounded-lg border bg-zinc-950 p-3 font-mono text-xs leading-relaxed text-zinc-100"
        >
          {filteredLogs.length === 0 ? (
            <div className="flex h-full flex-col items-center justify-center gap-1.5 text-zinc-500">
              <p>
                {monitoring
                  ? '等待设备上报日志… 请在移动端打开或切回前台触发拉取。'
                  : '点击右上角“开始监控”后，打开该用户登录的设备即可实时查看日志。'}
              </p>
              {hasActiveFilter && logs.length > 0 && (
                <p className="text-[11px]">当前已收到 {logs.length} 条日志，但均被过滤条件隐藏。</p>
              )}
            </div>
          ) : (
            filteredLogs.map((entry, idx) => {
              const prev = idx > 0 ? filteredLogs[idx - 1] : null
              const sessionChanged = !prev || prev.sessionId !== entry.sessionId
              return (
                <React.Fragment key={`${entry.sessionId}-${entry.seq}-${idx}`}>
                  {sessionChanged && (
                    <div
                      className={cn(
                        'my-2 flex items-center gap-2 text-[11px] text-zinc-400',
                        idx === 0 && 'mt-0',
                      )}
                    >
                      <div className="h-px flex-1 bg-zinc-800" />
                      <span className="shrink-0">
                        会话 #{shortSession(entry.sessionId)} · {formatDeviceLabel(entry)}
                      </span>
                      {entry.isCrashRecovery && (
                        <span className="shrink-0 rounded bg-orange-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-orange-300">
                          异常重启补传
                        </span>
                      )}
                      <div className="h-px flex-1 bg-zinc-800" />
                    </div>
                  )}
                  <div
                    className={cn(
                      'flex gap-2 whitespace-pre-wrap break-all rounded px-1 py-0.5 hover:bg-zinc-900/80',
                      entry.level === 'error' && 'bg-red-950/35',
                      entry.level === 'warn' && 'bg-amber-950/20',
                    )}
                  >
                    <span className="shrink-0 text-zinc-500">{formatTime(entry.ts)}</span>
                    <span className={cn('w-11 shrink-0 uppercase', levelBadgeClass(entry.level))}>
                      {entry.level}
                    </span>
                    {entry.tag && (
                      <span className="shrink-0 text-emerald-400">[{entry.tag}]</span>
                    )}
                    <span className="min-w-0 flex-1 text-zinc-100">{entry.message}</span>
                  </div>
                </React.Fragment>
              )
            })
          )}
        </div>

        {/* 底部操作栏 */}
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
          <div className="flex items-center gap-3">
            <span>
              显示 {filteredLogs.length} / 共 {logs.length} 条
              {logs.length >= MAX_DISPLAY_LOGS ? '（已达上限，自动滚动裁剪）' : ''}
            </span>
            <label className="flex cursor-pointer items-center gap-1.5 select-none">
              <input
                type="checkbox"
                checked={autoScroll}
                onChange={(e) => setAutoScroll(e.target.checked)}
              />
              自动滚底
            </label>
            {hasActiveFilter && (
              <label className="flex cursor-pointer items-center gap-1.5 select-none">
                <input
                  type="checkbox"
                  checked={exportFilteredOnly}
                  onChange={(e) => setExportFilteredOnly(e.target.checked)}
                />
                仅导出筛选结果
              </label>
            )}
          </div>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="h-7 gap-1 px-2 text-xs"
              onClick={() => setLogs([])}
              disabled={logs.length === 0}
            >
              <Trash2 className="h-3.5 w-3.5" />
              清空
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-7 gap-1 px-2.5 text-xs"
              onClick={() => void handleCopy()}
              disabled={logs.length === 0}
            >
              <Copy className="h-3.5 w-3.5" />
              复制
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-7 gap-1 px-2.5 text-xs"
              onClick={handleDownload}
              disabled={logs.length === 0}
            >
              <Download className="h-3.5 w-3.5" />
              下载 .log
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
