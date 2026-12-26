import { useState, useEffect, useCallback } from 'react'
import { MessageSquare, CheckCircle2, XCircle, Clock, Send, Loader2, AlertTriangle, Wrench, RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Skeleton } from '@/components/ui/skeleton'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Select, SelectItem } from '@/components/ui/select'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { JsonPreview } from '@/components/common/json-preview'
import { getAllFeedbacks, notifyFeedbackStatsChanged, updateFeedback, replyFeedback } from '@/features/feedback/api'
import type { FeedbackResult } from '@/features/feedback/api'
import {
  getAdminContentIssue,
  getAdminContentIssues,
  regenerateAdminContentIssue,
  rejectAdminContentIssue,
  type ContentIssueCoords,
  type ContentIssueResult,
} from '@/features/admin/api-content-issues'
import { MarkdownEditor } from '@/components/common/markdown-editor'
import { cn } from '@/lib/cn'
import { AdminPagination } from '@/features/admin/components/admin-pagination'
import { readQueryInt, readQueryText, useAdminQueryPatch } from '@/features/admin/lib/admin-query'
import { contentReviewApi, type ContentReviewRequest } from '../api-content-reviews'

const STATUS_MAP: Record<string, { label: string; variant: 'outline' | 'secondary' | 'default' }> = {
  pending: { label: '待处理', variant: 'secondary' },
  resolved: { label: '已解决', variant: 'default' },
  closed: { label: '已关闭', variant: 'outline' },
}

const ISSUE_STATUS_MAP: Record<string, { label: string; variant: 'outline' | 'secondary' | 'default' | 'destructive' }> = {
  pending: { label: '待核实', variant: 'secondary' },
  verified: { label: '已核实', variant: 'outline' },
  rejected: { label: '未确认', variant: 'outline' },
  fixed: { label: '已修复', variant: 'default' },
  fix_failed: { label: '修复失败', variant: 'destructive' },
}

const STATUS_OPTIONS = [
  { value: 'pending', label: '待处理' },
  { value: 'resolved', label: '已解决' },
  { value: 'closed', label: '已关闭' },
]

const TYPE_MAP: Record<string, string> = {
  bug: '问题反馈', suggestion: '功能建议', other: '其他', testflight: 'TestFlight 申请',
}

const ISSUE_TYPE_MAP: Record<string, string> = {
  judgment_mismatch: '判题有误',
  bad_prompt_or_answer: '题干/答案错',
  bad_audio: '音频有误',
  broken_exercise: '题目损坏',
  bad_explanation: '讲解有误',
  bad_examples: '例句有误',
  bad_word_audio: '单词发音',
  bad_example_audio: '例句发音',
}

const PAGE_SIZES = [10, 20, 50]

const SNAPSHOT_SECTIONS = [
  { key: 'verify', title: '核实结果', field: 'verifyResult' },
  { key: 'context', title: '上报上下文', field: 'context' },
  { key: 'before', title: '修复前', field: 'beforeSnapshot' },
  { key: 'after', title: '修复后', field: 'afterSnapshot' },
] as const

function SnapshotTabs({
  issue,
}: {
  issue: ContentIssueResult
}) {
  return (
    <Tabs key={issue.id} defaultValue="verify" className="flex min-h-0 flex-1 flex-col">
      <TabsList className="h-8 w-full shrink-0 justify-start overflow-x-auto">
        {SNAPSHOT_SECTIONS.map((section) => (
          <TabsTrigger key={section.key} value={section.key} className="px-2.5 text-xs">
            {section.title}
          </TabsTrigger>
        ))}
      </TabsList>
      {SNAPSHOT_SECTIONS.map((section) => (
        <TabsContent
          key={section.key}
          value={section.key}
          className="mt-2 min-h-0 flex-1 overflow-hidden data-[state=inactive]:hidden"
        >
          <JsonPreview
            key={`${issue.id}-${section.key}-${issue.updatedAt}`}
            value={issue[section.field]}
            className="h-full"
          />
        </TabsContent>
      ))}
    </Tabs>
  )
}

const TARGET_KIND_LABEL: Record<string, string> = {
  pattern: '句型/动词形式',
  chunk: '语块',
  vocab: '词汇',
  source: '源材料',
  target: '目标表达',
}

function CoordLine({ label, value }: { label: string; value?: string | null }) {
  if (!value) return null
  return (
    <div className="flex items-start gap-3 text-sm">
      <span className="w-16 shrink-0 pt-px text-xs text-muted-foreground">{label}</span>
      <span className="min-w-0 flex-1 break-words leading-snug" title={value}>{value}</span>
    </div>
  )
}

function IssueCoordsPanel({ coords }: { coords?: ContentIssueCoords | null }) {
  if (!coords) return null
  const targetKind = coords.target?.kind ? TARGET_KIND_LABEL[coords.target.kind] || coords.target.kind : null
  const models = (coords.relatedChunkModels?.length ? coords.relatedChunkModels : coords.topicChunkModels?.slice(0, 3)) || []
  const position = [
    coords.stepType,
    coords.direction,
    coords.pipelinePath != null ? `path ${coords.pipelinePath}` : null,
    coords.promptIndex != null ? `第 ${coords.promptIndex + 1} 小题` : null,
  ].filter(Boolean).join(' · ') || null
  const targetText = [
    coords.target?.text,
    targetKind,
    coords.target?.meaning,
  ].filter(Boolean).join(' · ') || null
  const modelText = models.length
    ? models.map((m) => m.structure).join(' / ')
    : null

  return (
    <div className="space-y-1.5">
      <p className="text-xs text-muted-foreground">内容坐标</p>
      <div className="space-y-1">
        <CoordLine label="学习包" value={coords.packTitle || coords.sceneTitle} />
        <CoordLine label="话题" value={coords.topicTitle} />
        <CoordLine label="题组" value={coords.stepTitle} />
        <CoordLine label="位置" value={position} />
        <CoordLine label="目标" value={targetText} />
        <CoordLine label="题干" value={coords.promptPreview} />
        <CoordLine label="答案" value={coords.expectedPreview} />
        <CoordLine label="模型" value={modelText} />
      </div>
    </div>
  )
}

export function AdminFeedbacksPage() {
  const { searchParams, updateQuery } = useAdminQueryPatch()
  const tab = ['feedbacks', 'reviews', 'issues'].includes(searchParams.get('tab') ?? '') ? (searchParams.get('tab') as string) : 'feedbacks'
  const filter = readQueryText(searchParams.get('status'))
  const page = readQueryInt(searchParams.get('page'), 1)
  const pageSize = readQueryInt(searchParams.get('pageSize'), 20)
  const [feedbacks, setFeedbacks] = useState<(FeedbackResult & { user?: { name: string; email: string } })[]>([])
  const [loading, setLoading] = useState(true)
  const [total, setTotal] = useState(0)
  const [selected, setSelected] = useState<typeof feedbacks[0] | null>(null)
  const [replyText, setReplyText] = useState('')
  const [replying, setReplying] = useState(false)
  const [replySent, setReplySent] = useState(false)
  const [reviews, setReviews] = useState<ContentReviewRequest[]>([])
  const [reviewingId, setReviewingId] = useState<string | null>(null)

  const [issues, setIssues] = useState<ContentIssueResult[]>([])
  const [issuesLoading, setIssuesLoading] = useState(false)
  const issueFilter = readQueryText(searchParams.get('issueStatus'))
  const issueSurface = readQueryText(searchParams.get('surface'))
  const issuePage = readQueryInt(searchParams.get('issuePage'), 1)
  const issuePageSize = readQueryInt(searchParams.get('issuePageSize'), 20)
  const [issueTotal, setIssueTotal] = useState(0)
  const [selectedIssue, setSelectedIssue] = useState<ContentIssueResult | null>(null)
  const [issueDetailLoading, setIssueDetailLoading] = useState(false)
  const [issueActionLoading, setIssueActionLoading] = useState<'regenerate' | 'reject' | null>(null)

  const fetchData = useCallback(async () => {
    const data = await getAllFeedbacks({ status: filter || undefined, page, pageSize })
    setFeedbacks(data.items)
    setTotal(data.total)
    setLoading(false)
  }, [filter, page, pageSize])

  useEffect(() => { fetchData() }, [fetchData])

  const fetchReviews = useCallback(async () => {
    const data = await contentReviewApi.list({ status: 'pending', page: 1, pageSize: 20 })
    setReviews(data.items)
  }, [])

  useEffect(() => { void fetchReviews() }, [fetchReviews])

  const fetchIssues = useCallback(async () => {
    setIssuesLoading(true)
    try {
      const data = await getAdminContentIssues({
        status: issueFilter || undefined,
        surface: issueSurface || undefined,
        page: issuePage,
        pageSize: issuePageSize,
      })
      setIssues(data.items)
      setIssueTotal(data.total)
    } finally {
      setIssuesLoading(false)
    }
  }, [issueFilter, issueSurface, issuePage, issuePageSize])

  const openIssueDetail = useCallback(async (issue: ContentIssueResult) => {
    setSelectedIssue(issue)
    setIssueDetailLoading(true)
    try {
      const detail = await getAdminContentIssue(issue.id)
      setSelectedIssue(detail)
    } catch {
      // 列表项已有基础字段，详情失败时仍展示
    } finally {
      setIssueDetailLoading(false)
    }
  }, [])

  const handleIssueRegenerate = useCallback(async () => {
    if (!selectedIssue) return
    setIssueActionLoading('regenerate')
    try {
      const result = await regenerateAdminContentIssue(selectedIssue.id)
      setSelectedIssue(result.issue)
      await fetchIssues()
    } finally {
      setIssueActionLoading(null)
    }
  }, [selectedIssue, fetchIssues])

  const handleIssueReject = useCallback(async () => {
    if (!selectedIssue) return
    setIssueActionLoading('reject')
    try {
      const updated = await rejectAdminContentIssue(selectedIssue.id)
      setSelectedIssue(updated)
      await fetchIssues()
    } finally {
      setIssueActionLoading(null)
    }
  }, [selectedIssue, fetchIssues])

  useEffect(() => {
    if (tab === 'issues') void fetchIssues()
  }, [tab, fetchIssues])

  const approveReview = async (review: ContentReviewRequest) => {
    setReviewingId(review.id)
    try {
      await contentReviewApi.approve(review.id)
      await fetchReviews()
    } finally {
      setReviewingId(null)
    }
  }

  const rejectReview = async (review: ContentReviewRequest) => {
    const note = window.prompt('请输入驳回原因')?.trim()
    if (!note) return
    setReviewingId(review.id)
    try {
      await contentReviewApi.reject(review.id, note)
      await fetchReviews()
    } finally {
      setReviewingId(null)
    }
  }

  const handleStatusChange = async (id: string, status: string) => {
    await updateFeedback(id, { status })
    setSelected((prev) => prev && prev.id === id ? { ...prev, status: status as FeedbackResult['status'] } : prev)
    setFeedbacks((prev) => prev.map((fb) => fb.id === id ? { ...fb, status: status as FeedbackResult['status'] } : fb))
    notifyFeedbackStatsChanged()
  }

  const handleCriticalChange = async (id: string, isCritical: boolean) => {
    await updateFeedback(id, { status: selected?.status || 'pending', isCritical })
    setSelected((prev) => prev && prev.id === id ? { ...prev, isCritical } : prev)
    setFeedbacks((prev) => prev.map((fb) => fb.id === id ? { ...fb, isCritical } : fb))
  }

  const handleReply = async () => {
    if (!selected || !replyText.trim()) return
    setReplying(true)
    try {
      await replyFeedback(selected.id, replyText.trim())
      setReplySent(true)
      setReplyText('')
      fetchData()
    } catch {
      // 失败时保持回复框内容，用户可重试
    } finally {
      setReplying(false)
    }
  }

  const handleDialogClose = () => {
    setSelected(null)
    setReplyText('')
    setReplySent(false)
  }

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-lg font-bold">反馈管理</h1>
        <p className="text-xs text-muted-foreground">用户反馈、创作者内容审核，以及练习/洞察内容纠错修复痕迹</p>
      </div>

      <Tabs value={tab} onValueChange={(value) => updateQuery({ tab: value, page: 1, issuePage: 1 }, { tab: 'feedbacks', pageSize: '20', issuePageSize: '20' })}>
        <TabsList className="h-9 w-full justify-start overflow-x-auto bg-background/80">
          <TabsTrigger value="feedbacks" className="gap-1.5">
            <MessageSquare className="size-3.5" />
            用户反馈
          </TabsTrigger>
          <TabsTrigger value="reviews" className="gap-1.5">
            内容审核
            {reviews.length > 0 && (
              <Badge variant="secondary" className="ml-1 text-[10px]">{reviews.length}</Badge>
            )}
          </TabsTrigger>
          <TabsTrigger value="issues" className="gap-1.5">
            <Wrench className="size-3.5" />
            内容纠错
          </TabsTrigger>
        </TabsList>

        <TabsContent value="feedbacks" className="mt-4 flex flex-col gap-4">
          <div className="admin-filters flex gap-2">
            <Select value={filter} onChange={(e) => updateQuery({ status: e.target.value, page: 1 }, { pageSize: '20' })} className="w-40">
              <SelectItem value="">全部</SelectItem>
              <SelectItem value="pending">待处理</SelectItem>
              <SelectItem value="resolved">已解决</SelectItem>
              <SelectItem value="closed">已关闭</SelectItem>
            </Select>
          </div>

          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            <Card>
              <CardContent className="flex items-center gap-3 p-4">
                <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-primary/10">
                  <MessageSquare className="h-4 w-4 text-primary" />
                </div>
                <div>
                  <p className="text-xs text-muted-foreground">反馈总数</p>
                  <p className="text-lg font-bold">{total}</p>
                </div>
              </CardContent>
            </Card>
            <Card>
              <CardContent className="flex items-center gap-3 p-4">
                <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-amber-500/10">
                  <Clock className="h-4 w-4 text-amber-500" />
                </div>
                <div>
                  <p className="text-xs text-muted-foreground">待处理</p>
                  <p className="text-lg font-bold">{feedbacks.filter((f) => f.status === 'pending').length}</p>
                </div>
              </CardContent>
            </Card>
            <Card>
              <CardContent className="flex items-center gap-3 p-4">
                <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-green-500/10">
                  <CheckCircle2 className="h-4 w-4 text-green-500" />
                </div>
                <div>
                  <p className="text-xs text-muted-foreground">已解决</p>
                  <p className="text-lg font-bold">{feedbacks.filter((f) => f.status === 'resolved').length}</p>
                </div>
              </CardContent>
            </Card>
            <Card>
              <CardContent className="flex items-center gap-3 p-4">
                <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-muted">
                  <XCircle className="h-4 w-4 text-muted-foreground" />
                </div>
                <div>
                  <p className="text-xs text-muted-foreground">已关闭</p>
                  <p className="text-lg font-bold">{feedbacks.filter((f) => f.status === 'closed').length}</p>
                </div>
              </CardContent>
            </Card>
          </div>

          {loading ? (
            <div className="flex flex-col gap-3">
              {Array.from({ length: 5 }).map((_, i) => (<Skeleton key={i} className="h-24 w-full rounded-xl" />))}
            </div>
          ) : feedbacks.length === 0 ? (
            <Card>
              <CardContent className="py-12 text-center">
                <MessageSquare className="mx-auto mb-3 h-10 w-10 text-muted-foreground/30" />
                <p className="text-sm text-muted-foreground">暂无反馈</p>
              </CardContent>
            </Card>
          ) : (
            <div className="flex flex-col gap-3">
              {feedbacks.map((fb) => (
                <Card
                  key={fb.id}
                  className="cursor-pointer transition-colors hover:border-border"
                  onClick={() => setSelected(fb)}
                >
                  <CardContent className="p-4">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0 flex-1">
                        <div className="mb-1 flex items-center gap-2">
                          <Badge variant="outline" className="text-[10px]">{TYPE_MAP[fb.type] || fb.type}</Badge>
                          <Badge variant={STATUS_MAP[fb.status]?.variant || 'outline'} className="text-[10px]">
                            {STATUS_MAP[fb.status]?.label || fb.status}
                          </Badge>
                          {fb.isCritical && (
                            <Badge variant="outline" className="border-red-500/40 text-[10px] text-red-500">
                              严重
                            </Badge>
                          )}
                        </div>
                        <p className="line-clamp-2 text-sm">{fb.content}</p>
                        <p className="mt-1.5 text-[10px] text-muted-foreground">
                          {fb.user?.name || '未知用户'} · {new Date(fb.createdAt).toLocaleString('zh-CN')}
                        </p>
                      </div>
                    </div>
                  </CardContent>
                </Card>
              ))}
            </div>
          )}

          {!loading && total > 0 && (
            <div className="overflow-hidden rounded-lg border bg-card">
              <AdminPagination total={total} page={page} pageSize={pageSize} pageSizes={PAGE_SIZES}
                onPageChange={(nextPage) => updateQuery({ page: nextPage }, { pageSize: '20' })} onPageSizeChange={(size) => updateQuery({ pageSize: size, page: 1 }, { pageSize: '20' })} />
            </div>
          )}
        </TabsContent>

        <TabsContent value="reviews" className="mt-4">
          <Card>
            <CardContent className="flex flex-col gap-3 p-4">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <p className="text-sm font-semibold">内容审核</p>
                  <p className="text-xs text-muted-foreground">审核通过后将立即生成并发布对应版本</p>
                </div>
                <Badge variant={reviews.length > 0 ? 'secondary' : 'outline'}>{reviews.length} 条待审核</Badge>
              </div>
              {reviews.length === 0 ? (
                <p className="rounded-lg bg-muted/30 px-3 py-4 text-center text-xs text-muted-foreground">暂无待审核内容</p>
              ) : reviews.map((review) => (
                <div key={review.id} className="flex flex-col gap-3 rounded-lg border p-3 sm:flex-row sm:items-center">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="truncate text-sm font-medium">{review.scene.title}</p>
                      <Badge variant="outline">{review.kind === 'narrative_package' ? '剧情包' : '学习包'} v{review.requestedVersion}</Badge>
                    </div>
                    <p className="mt-1 text-xs text-muted-foreground">
                      {review.owner.name || review.owner.email} · {new Date(review.submittedAt).toLocaleString('zh-CN')}
                    </p>
                  </div>
                  <div className="flex gap-2">
                    <Button variant="outline" size="sm" disabled={reviewingId === review.id} onClick={() => void rejectReview(review)}>驳回</Button>
                    <Button size="sm" disabled={reviewingId === review.id} onClick={() => void approveReview(review)}>
                      {reviewingId === review.id && <Loader2 data-icon="inline-start" className="animate-spin" />}
                      通过并生成
                    </Button>
                  </div>
                </div>
              ))}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="issues" className="mt-4 flex flex-col gap-4">
          <div className="admin-filters flex flex-wrap gap-2">
            <Select value={issueFilter} onChange={(e) => updateQuery({ issueStatus: e.target.value, issuePage: 1 }, { issuePageSize: '20' })} className="w-36">
              <SelectItem value="">全部状态</SelectItem>
              <SelectItem value="pending">待核实</SelectItem>
              <SelectItem value="verified">已核实</SelectItem>
              <SelectItem value="rejected">未确认</SelectItem>
              <SelectItem value="fixed">已修复</SelectItem>
              <SelectItem value="fix_failed">修复失败</SelectItem>
            </Select>
            <Select value={issueSurface} onChange={(e) => updateQuery({ surface: e.target.value, issuePage: 1 }, { issuePageSize: '20' })} className="w-36">
              <SelectItem value="">全部场景</SelectItem>
              <SelectItem value="practice">练习题</SelectItem>
              <SelectItem value="insight">洞察</SelectItem>
            </Select>
          </div>

          {issuesLoading ? (
            <div className="flex flex-col gap-3">
              {Array.from({ length: 5 }).map((_, i) => (<Skeleton key={i} className="h-24 w-full rounded-xl" />))}
            </div>
          ) : issues.length === 0 ? (
            <Card>
              <CardContent className="py-12 text-center">
                <Wrench className="mx-auto mb-3 h-10 w-10 text-muted-foreground/30" />
                <p className="text-sm text-muted-foreground">暂无内容纠错记录</p>
              </CardContent>
            </Card>
          ) : (
            <div className="flex flex-col gap-3">
              {issues.map((issue) => (
                <Card
                  key={issue.id}
                  className="cursor-pointer transition-colors hover:border-border"
                  onClick={() => { void openIssueDetail(issue) }}
                >
                  <CardContent className="p-4">
                    <div className="mb-1 flex flex-wrap items-center gap-2">
                      <Badge variant="outline" className="text-[10px]">
                        {issue.surface === 'practice' ? '练习' : '洞察'}
                      </Badge>
                      <Badge variant="outline" className="text-[10px]">
                        {ISSUE_TYPE_MAP[issue.issueType] || issue.issueType}
                      </Badge>
                      <Badge variant={ISSUE_STATUS_MAP[issue.status]?.variant || 'outline'} className="text-[10px]">
                        {ISSUE_STATUS_MAP[issue.status]?.label || issue.status}
                      </Badge>
                      {issue.coords?.target?.text ? (
                        <Badge variant="secondary" className="max-w-[180px] truncate text-[10px] font-normal">
                          {issue.coords.target.text}
                        </Badge>
                      ) : null}
                    </div>
                    <p className="line-clamp-2 text-sm">
                      {issue.summary || issue.userNote || issue.coords?.stepTitle || issue.contentId || '内容纠错'}
                    </p>
                    <p className="mt-1.5 text-[10px] text-muted-foreground">
                      {issue.user?.name || issue.user?.email || '未知用户'}
                      {issue.coords?.packTitle ? ` · ${issue.coords.packTitle}` : ''}
                      {issue.coords?.topicTitle ? ` · ${issue.coords.topicTitle}` : ''}
                      {issue.coords?.pipelinePath != null ? ` · path ${issue.coords.pipelinePath}` : ''}
                      {' · '}
                      {new Date(issue.createdAt).toLocaleString('zh-CN')}
                      {issue.fixedAt ? ` · 修复于 ${new Date(issue.fixedAt).toLocaleString('zh-CN')}` : ''}
                    </p>
                  </CardContent>
                </Card>
              ))}
            </div>
          )}

          {!issuesLoading && issueTotal > 0 && (
            <div className="overflow-hidden rounded-lg border bg-card">
              <AdminPagination
                total={issueTotal}
                page={issuePage}
                pageSize={issuePageSize}
                pageSizes={PAGE_SIZES}
                onPageChange={(nextPage) => updateQuery({ issuePage: nextPage }, { issuePageSize: '20' })}
                onPageSizeChange={(size) => updateQuery({ issuePageSize: size, issuePage: 1 }, { issuePageSize: '20' })}
              />
            </div>
          )}
        </TabsContent>
      </Tabs>

      <Dialog open={!!selected} onOpenChange={(v) => { if (!v) handleDialogClose() }}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>反馈详情</DialogTitle>
          </DialogHeader>
          {selected && (
            <div className="mt-2 flex flex-col gap-4">
              <div className="flex items-center gap-2">
                <Badge variant="outline" className="text-[10px]">{TYPE_MAP[selected.type] || selected.type}</Badge>
                <Badge variant={STATUS_MAP[selected.status]?.variant || 'outline'} className="text-[10px]">
                  {STATUS_MAP[selected.status]?.label || selected.status}
                </Badge>
                {selected.isCritical && (
                  <Badge variant="outline" className="border-red-500/40 text-[10px] text-red-500">
                    严重
                  </Badge>
                )}
              </div>
              <div>
                <p className="mb-1 text-xs text-muted-foreground">用户</p>
                <p className="text-sm">{selected.user?.name || '未知'} ({selected.user?.email || '-'})</p>
              </div>
              {selected.contact && (
                <div>
                  <p className="mb-1 text-xs text-muted-foreground">联系方式</p>
                  <p className="text-sm">{selected.contact}</p>
                </div>
              )}
              <div>
                <p className="mb-1 text-xs text-muted-foreground">反馈内容</p>
                <div className="rounded-lg bg-muted/40 p-3">
                  <p className="whitespace-pre-wrap text-sm">{selected.content}</p>
                </div>
              </div>

              {selected.adminNote && (
                <div>
                  <p className="mb-1 text-xs text-muted-foreground">客服回复</p>
                  <div className="rounded-lg border border-blue-200 bg-blue-50 p-3 dark:border-blue-800 dark:bg-blue-950/20">
                    <p className="whitespace-pre-wrap text-sm">{selected.adminNote}</p>
                  </div>
                </div>
              )}

              {replySent && (
                <div className="flex items-center gap-2 rounded-lg border border-green-200 bg-green-50 px-3 py-2 dark:border-green-800 dark:bg-green-950/20">
                  <CheckCircle2 className="h-4 w-4 text-green-600 dark:text-green-400" />
                  <p className="text-xs text-green-700 dark:text-green-300">
                    回复已发送，用户将收到通知
                  </p>
                </div>
              )}

              <div className="flex flex-col gap-2">
                <p className="mb-1.5 text-xs text-muted-foreground">回复用户（支持 Markdown，将发送通知）</p>
                <MarkdownEditor
                  value={replyText}
                  onChange={setReplyText}
                  height={180}
                  placeholder="输入回复内容，支持 Markdown 格式..."
                  disabled={replying || replySent}
                />
                <Button
                  size="sm"
                  onClick={handleReply}
                  disabled={!replyText.trim() || replying || replySent}
                  className="gap-1.5"
                >
                  {replying ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
                  {replying ? '发送中...' : '发送回复'}
                </Button>
              </div>

              <div className="flex items-center gap-2 border-t border-border/60 pt-2">
                <span className="text-xs text-muted-foreground">状态</span>
                <Select
                  value={selected.status}
                  onChange={(e) => handleStatusChange(selected.id, e.target.value)}
                  className="w-28"
                >
                  {STATUS_OPTIONS.map((opt) => (
                    <SelectItem key={opt.value} value={opt.value}>{opt.label}</SelectItem>
                  ))}
                </Select>
                <Button
                  size="sm"
                  variant={selected.isCritical ? 'destructive' : 'outline'}
                  onClick={() => handleCriticalChange(selected.id, !selected.isCritical)}
                  className="gap-1.5"
                >
                  <AlertTriangle className="h-3.5 w-3.5" />
                  {selected.isCritical ? '取消严重' : '标记严重'}
                </Button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>

      <Dialog open={!!selectedIssue} onOpenChange={(v) => { if (!v) { setSelectedIssue(null); setIssueActionLoading(null) } }}>
        <DialogContent className="flex h-[90vh] max-h-[90vh] max-w-5xl flex-col overflow-hidden">
          <DialogHeader>
            <DialogTitle>内容纠错详情</DialogTitle>
          </DialogHeader>
          {selectedIssue && (
            <div className="mt-2 grid min-h-0 flex-1 gap-4 overflow-y-auto md:grid-cols-[minmax(14rem,0.62fr)_minmax(0,1.38fr)] md:overflow-hidden">
              {/* 左：坐标与操作 */}
              <div className="flex min-h-0 flex-col gap-3 overflow-y-auto pr-1 md:border-r md:border-border/60 md:pr-4">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant="outline">{selectedIssue.surface === 'practice' ? '练习' : '洞察'}</Badge>
                  <Badge variant="outline">{ISSUE_TYPE_MAP[selectedIssue.issueType] || selectedIssue.issueType}</Badge>
                  <Badge variant={ISSUE_STATUS_MAP[selectedIssue.status]?.variant || 'outline'}>
                    {ISSUE_STATUS_MAP[selectedIssue.status]?.label || selectedIssue.status}
                  </Badge>
                  {issueDetailLoading ? (
                    <span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground">
                      <Loader2 className="h-3 w-3 animate-spin" />
                      加载坐标…
                    </span>
                  ) : null}
                </div>

                <div className="space-y-1.5 text-sm">
                  <CoordLine
                    label="用户"
                    value={`${selectedIssue.user?.name || '未知'} (${selectedIssue.user?.email || '-'})`}
                  />
                  <CoordLine
                    label="时间"
                    value={new Date(selectedIssue.createdAt).toLocaleString('zh-CN')}
                  />
                  <CoordLine label="说明" value={selectedIssue.userNote || '—'} />
                </div>

                <IssueCoordsPanel coords={selectedIssue.coords} />

                {selectedIssue.errorMessage && (
                  <div className={cn('rounded-lg border p-2.5 text-xs', 'border-destructive/30 bg-destructive/5 text-destructive')}>
                    {selectedIssue.errorMessage}
                  </div>
                )}

                <div className="mt-auto flex flex-wrap items-center gap-2 pt-2">
                  <Button
                    size="sm"
                    onClick={() => { void handleIssueRegenerate() }}
                    disabled={!!issueActionLoading || issueDetailLoading}
                    className="gap-1.5"
                  >
                    {issueActionLoading === 'regenerate'
                      ? <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      : <RefreshCw className="h-3.5 w-3.5" />}
                    {issueActionLoading === 'regenerate' ? '重新生成中…' : '重新生成并写回'}
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => { void handleIssueReject() }}
                    disabled={!!issueActionLoading || selectedIssue.status === 'rejected'}
                    className="gap-1.5"
                  >
                    {issueActionLoading === 'reject'
                      ? <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      : <XCircle className="h-3.5 w-3.5" />}
                    驳回
                  </Button>
                </div>
              </div>

              {/* 右：核实与快照 */}
              <div className="flex min-h-0 flex-col overflow-hidden pl-0 md:pl-1">
                <SnapshotTabs issue={selectedIssue} />
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  )
}
