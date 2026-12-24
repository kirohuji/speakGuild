import { lazy, Suspense, useEffect, useState } from 'react'
import { readQueryInt, readQueryText, useAdminQueryPatch } from '@/features/admin/lib/admin-query'
import { ChevronRight, Loader2, Search } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { cn } from '@/lib/cn'
import { AdminPagination } from '@/features/admin/components/admin-pagination'
import {
  getUserPracticeRecords,
  type AdminPracticeRecord,
  type AdminPracticeRecordListResult,
  type AdminPracticeRecordSource,
} from '@/features/admin/api'

const WarmupRecordDetailDialog = lazy(() =>
  import('@/features/practice/components/warmup-record-detail-dialog').then((m) => ({ default: m.WarmupRecordDetailDialog })),
)
const AdminActivityRecordDialog = lazy(() =>
  import('@/features/admin/components/admin-activity-record-dialog').then((m) => ({ default: m.AdminActivityRecordDialog })),
)

const SOURCE_FILTERS: Array<{ id: '' | AdminPracticeRecordSource; label: string }> = [
  { id: '', label: '全部' },
  { id: 'today', label: '今日练习' },
  { id: 'topic', label: '知识点练习' },
]
const ACTIVITY_FILTERS: Array<{ id: AdminPracticeRecordSource; label: string }> = [
  { id: 'writing', label: '写作' },
  { id: 'reading', label: '阅读' },
  { id: 'dialogue', label: '对话' },
]
const ACTIVITY_SOURCES = new Set<AdminPracticeRecordSource>(['writing', 'reading', 'dialogue'])

function isActivitySource(source: '' | AdminPracticeRecordSource): source is 'writing' | 'reading' | 'dialogue' {
  return ACTIVITY_SOURCES.has(source as AdminPracticeRecordSource)
}

function parseSource(value: string): '' | AdminPracticeRecordSource {
  if (value === 'today' || value === 'topic' || value === 'writing' || value === 'reading' || value === 'dialogue') return value
  return ''
}

function fmtDateTime(value?: string | Date | null) {
  if (!value) return '—'
  return new Date(value).toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
}

function sourceLabel(source: AdminPracticeRecordSource) {
  if (source === 'today') return '今日练习'
  if (source === 'topic') return '知识点练习'
  if (source === 'writing') return '写作'
  if (source === 'reading') return '阅读'
  return '对话'
}

function syncLabel(record: AdminPracticeRecord) {
  if (isActivitySource(record.source)) {
    if (record.status === 'analyzed') return '已点评'
    if (record.status === 'completed') return '已完成'
    if (record.status === 'active') return '进行中'
    return record.status || '已记录'
  }
  if (record.sync.syncStatus === 'synced') return '已同步'
  if (record.sync.localRecordingCount > 0) return '录音未上传'
  if (record.sync.missingRecordingCount > 0) return '录音缺失'
  return '待核对'
}

function itemPreview(record: AdminPracticeRecord) {
  if (record.preview) return record.preview
  const first = record.items[0]
  return first?.zh || first?.answer || first?.displayLabel || record.topicTitle
}

function todayMeta(record: AdminPracticeRecord) {
  if (record.source !== 'today') return ''
  const mode = record.runMode === 'review' ? '复习' : record.runMode === 'practice' ? '练习' : ''
  return [mode, record.runSubmissionStatus].filter(Boolean).join(' · ')
}

function activityMeta(record: AdminPracticeRecord) {
  if (!isActivitySource(record.source)) return ''
  const score = record.score != null ? `${record.score} 分` : ''
  const unit = record.source === 'dialogue' ? `${record.sync.itemCount} 轮` : `${record.sync.itemCount} 篇`
  return [unit, score].filter(Boolean).join(' · ')
}

export function UserPracticeRecordsPanel({ userId }: { userId: string }) {
  const { searchParams, updateQuery } = useAdminQueryPatch()
  const query = readQueryText(searchParams.get('pq'))
  const source = parseSource(readQueryText(searchParams.get('psource')))
  const packKey = readQueryText(searchParams.get('ppack')) || null
  const topicId = readQueryText(searchParams.get('ptopic')) || null
  const page = readQueryInt(searchParams.get('ppage'), 1)
  const pageSize = readQueryInt(searchParams.get('ppageSize'), 20)
  const [keyword, setKeyword] = useState(query)
  const [data, setData] = useState<AdminPracticeRecordListResult | null>(null)
  const [loading, setLoading] = useState(false)
  const [selected, setSelected] = useState<AdminPracticeRecord | null>(null)
  const [selectedIndex, setSelectedIndex] = useState(0)
  const [expandedPacks, setExpandedPacks] = useState<Set<string>>(new Set())
  const activityTab = isActivitySource(source)

  useEffect(() => { setKeyword(query) }, [query])

  useEffect(() => {
    setExpandedPacks(new Set())
  }, [userId, source])

  useEffect(() => {
    if (!topicId) return
    const owner = data?.groups.find((group) => group.topics.some((topic) => topic.topicId === topicId))
    const key = owner ? (owner.packId || `title:${owner.packTitle}`) : packKey
    if (!key) return
    setExpandedPacks((current) => current.has(key) ? current : new Set(current).add(key))
  }, [data?.groups, packKey, topicId])

  useEffect(() => {
    if (!query || !data?.groups.length) return
    setExpandedPacks(new Set(data.groups.map((group) => group.packId || `title:${group.packTitle}`)))
  }, [query, data?.groups])

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    void getUserPracticeRecords(userId, {
      page,
      pageSize,
      packId: packKey || undefined,
      topicId: topicId || undefined,
      keyword: query || undefined,
      source: source || undefined,
    }).then((result) => {
      if (!cancelled) setData(result)
    }).catch(() => {
      if (!cancelled) setData(null)
    }).finally(() => {
      if (!cancelled) setLoading(false)
    })
    return () => { cancelled = true }
  }, [userId, page, pageSize, packKey, topicId, query, source])

  const todayCount = data?.summary.todayCount ?? 0
  const topicCount = data?.summary.topicCount ?? 0
  const writingCount = data?.summary.writingCount ?? 0
  const readingCount = data?.summary.readingCount ?? 0
  const dialogueCount = data?.summary.dialogueCount ?? 0
  const emptyLabel = source === 'today'
    ? '还没有同步到服务器的今日练习记录'
    : source === 'topic'
      ? '还没有同步到服务器的知识点练习记录'
      : source === 'writing'
        ? '还没有写作练习记录'
        : source === 'reading'
          ? '还没有阅读练习记录'
          : source === 'dialogue'
            ? '还没有对话练习记录'
            : '还没有同步到服务器的练习记录'

  const selectTab = (next: '' | AdminPracticeRecordSource) => {
    updateQuery({ psource: next, ppack: null, ptopic: null, ppage: 1 }, { ppageSize: '20' })
  }

  const togglePack = (key: string) => {
    const expanded = expandedPacks.has(key)
    const selectedPack = packKey === key && !topicId
    setExpandedPacks((current) => {
      const next = new Set(current)
      if (expanded && selectedPack) next.delete(key)
      else next.add(key)
      return next
    })
    if (!expanded || topicId || packKey !== key) {
      updateQuery({ ppack: key, ptopic: null, ppage: 1 }, { ppageSize: '20' })
    }
  }

  return (
    <div className="flex h-[calc(88vh-11.5rem)] min-h-[420px] flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-muted-foreground">
          {activityTab
            ? '写作、阅读、对话来自学习包进阶练习，按该用户自己的服务器记录展示。'
            : '今日练习来自今日任务排程，知识点练习来自学习包话题直练。这里只显示已经同步到服务器的记录。'}
        </p>
        <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
          <Badge variant="secondary">{data?.summary.recordCount ?? 0} 条记录</Badge>
          <Badge variant="secondary">{activityTab ? `${data?.summary.itemCount ?? 0} ${source === 'dialogue' ? '轮' : '篇'}` : `${data?.summary.itemCount ?? 0} 题`}</Badge>
          {!activityTab && <Badge variant="secondary">{data?.summary.syncedRecordingCount ?? 0} 段录音已上传</Badge>}
          {(data?.summary.incompleteCount ?? 0) > 0 && (
            <Badge variant="outline" className="border-amber-500/40 text-amber-700">
              {data?.summary.incompleteCount} 条待核对
            </Badge>
          )}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-1">
        {SOURCE_FILTERS.map((filter) => {
          const count = filter.id === 'today' ? todayCount : filter.id === 'topic' ? topicCount : todayCount + topicCount
          return (
            <Button
              key={filter.id || 'all'}
              type="button"
              size="sm"
              variant={source === filter.id ? 'secondary' : 'ghost'}
              className="h-7 px-2 text-xs"
              onClick={() => selectTab(filter.id)}
            >
              {filter.label}
              <span className="tabular-nums">{count}</span>
            </Button>
          )
        })}
        <span className="mx-1.5 h-5 w-px shrink-0 bg-border" aria-hidden />
        {ACTIVITY_FILTERS.map((filter) => {
          const count = filter.id === 'writing' ? writingCount : filter.id === 'reading' ? readingCount : dialogueCount
          return (
            <Button
              key={filter.id}
              type="button"
              size="sm"
              variant={source === filter.id ? 'secondary' : 'ghost'}
              className="h-7 px-2 text-xs"
              onClick={() => selectTab(filter.id)}
            >
              {filter.label}
              <span className="tabular-nums">{count}</span>
            </Button>
          )
        })}
      </div>

      <div className="grid min-h-0 flex-1 gap-2 lg:grid-cols-[220px_minmax(0,1fr)]">
        <div className="flex min-h-0 flex-col overflow-hidden rounded-md border">
          <form
            className="flex items-center gap-1 border-b p-1.5"
            onSubmit={(event) => {
              event.preventDefault()
              updateQuery({ pq: keyword.trim(), ppage: 1 }, { ppageSize: '20' })
            }}
          >
            <div className="relative min-w-0 flex-1">
              <Search className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={keyword}
                onChange={(event) => setKeyword(event.target.value)}
                placeholder={activityTab ? '搜索学习包 / 话题 / 内容' : '搜索学习包 / 话题 / 例句'}
                className="h-7 pl-7 text-xs"
              />
            </div>
          </form>
          <div className="min-h-0 flex-1 overflow-y-auto">
            <button
              type="button"
              onClick={() => updateQuery({ ppack: null, ptopic: null, ppage: 1 }, { ppageSize: '20' })}
              className={cn('flex w-full items-center justify-between border-b px-2 py-1.5 text-left text-xs hover:bg-muted/40', !packKey && !topicId && 'bg-muted/50')}
            >
              <span className="font-medium">全部记录</span>
              <span className="tabular-nums text-muted-foreground">{data?.groups.reduce((sum, group) => sum + group.recordCount, 0) ?? 0}</span>
            </button>
            {data?.groups.map((group) => {
              const key = group.packId || `title:${group.packTitle}`
              const expanded = expandedPacks.has(key)
              return (
              <div key={key} className="border-b">
                <button
                  type="button"
                  aria-expanded={expanded}
                  onClick={() => togglePack(key)}
                  className={cn(
                    'flex w-full items-start gap-1 px-2 py-1.5 text-left hover:bg-muted/40',
                    packKey === key && !topicId && 'bg-muted/50',
                  )}
                >
                  <ChevronRight className={cn('mt-0.5 size-3.5 shrink-0 text-muted-foreground transition-transform', expanded && 'rotate-90')} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-xs font-medium">{group.packTitle}</span>
                    <span className="text-[10px] text-muted-foreground">
                      {group.topics.length} 个话题 · {group.recordCount} 条
                      {group.incompleteCount > 0 ? ` · ${group.incompleteCount} 待核对` : ''}
                    </span>
                  </span>
                </button>
                {expanded && group.topics.map((topic) => (
                  <button
                    key={topic.topicId}
                    type="button"
                    onClick={() => updateQuery({ ppack: key, ptopic: topic.topicId, ppage: 1 }, { ppageSize: '20' })}
                    className={cn(
                      'flex w-full items-center justify-between py-1 pr-2 pl-6 text-left text-[11px] hover:bg-muted/40',
                      topicId === topic.topicId && 'bg-muted/50',
                    )}
                  >
                    <span className="truncate">{topic.topicTitle}</span>
                    <span className="tabular-nums text-muted-foreground">{topic.recordCount}</span>
                  </button>
                ))}
              </div>
              )
            })}
          </div>
        </div>

        <div className="flex min-h-0 flex-col overflow-hidden rounded-md border">
          <div className="min-h-0 flex-1 overflow-y-auto">
            {loading ? (
              <div className="flex items-center justify-center py-10 text-xs text-muted-foreground">
                <Loader2 className="mr-1.5 size-3.5 animate-spin" />
                加载中
              </div>
            ) : data?.list.length ? data.list.map((record) => (
              <button
                key={record.id}
                type="button"
                onClick={() => { setSelected(record); setSelectedIndex(0) }}
                className="flex w-full flex-col gap-1 border-b px-3 py-2 text-left hover:bg-muted/40"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <p className="truncate text-sm font-medium">{record.topicTitle}</p>
                      <Badge variant={record.source === 'today' || isActivitySource(record.source) ? 'secondary' : 'outline'} className="shrink-0 text-[10px]">
                        {sourceLabel(record.source)}
                      </Badge>
                    </div>
                    <p className="truncate text-[11px] text-muted-foreground">{record.packTitle} · {itemPreview(record)}</p>
                  </div>
                  <Badge variant={record.sync.syncStatus === 'synced' ? 'secondary' : 'outline'} className="shrink-0 whitespace-nowrap">
                    {syncLabel(record)}
                  </Badge>
                </div>
                <p className="text-[11px] text-muted-foreground">
                  {activityMeta(record) || `${record.sync.itemCount} 题 · 录音 ${record.sync.syncedRecordingCount}/${record.sync.recordingCount}`}
                  {!isActivitySource(record.source) && record.sync.missingRecordingCount > 0 ? ` · 缺 ${record.sync.missingRecordingCount}` : ''}
                  {todayMeta(record) ? ` · ${todayMeta(record)}` : ''}
                  {` · ${fmtDateTime(record.updatedAt)}`}
                </p>
              </button>
            )) : (
              <p className="px-3 py-10 text-center text-xs text-muted-foreground">{emptyLabel}</p>
            )}
          </div>
          {data && data.total > 0 && (
            <div className="border-t px-2 py-1.5">
              <AdminPagination
                total={data.total}
                page={data.page}
                pageSize={data.pageSize}
                onPageChange={(nextPage) => updateQuery({ ppage: nextPage }, { ppageSize: '20' })}
                onPageSizeChange={(size) => updateQuery({ ppageSize: size, ppage: 1 }, { ppageSize: '20' })}
              />
            </div>
          )}
        </div>
      </div>

      <Suspense fallback={null}>
        <WarmupRecordDetailDialog
          open={Boolean(selected && !isActivitySource(selected.source))}
          onOpenChange={(open) => { if (!open) setSelected(null) }}
          items={selected && !isActivitySource(selected.source) ? selected.items : []}
          topicTitle={selected ? `${sourceLabel(selected.source)} · ${selected.packTitle} · ${selected.topicTitle}` : null}
          score={selected?.score}
          initialIndex={selectedIndex}
          kindLabel={selected ? sourceLabel(selected.source) : null}
          contentClassName="!z-[10002]"
          overlayClassName="!z-[10002]"
          showOverviewWaveform
        />
      </Suspense>
      <Suspense fallback={null}>
        <AdminActivityRecordDialog
          userId={userId}
          record={selected && isActivitySource(selected.source) ? selected : null}
          open={Boolean(selected && isActivitySource(selected.source))}
          onOpenChange={(open) => { if (!open) setSelected(null) }}
        />
      </Suspense>
    </div>
  )
}
