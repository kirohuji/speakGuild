import { lazy, Suspense, useEffect, useState } from 'react'
import { Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import {
  getUserPracticeSession,
  getUserTopicSession,
  type AdminPracticeRecord,
  type AdminPracticeSessionDetail,
  type AdminTopicSessionDetail,
} from '@/features/admin/api'

const PracticeAnalysisPanel = lazy(() =>
  import('@/features/practice/components/practice-analysis-panel').then((m) => ({ default: m.PracticeAnalysisPanel })),
)

function previewText(value: unknown): string {
  if (value == null) return ''
  if (typeof value === 'string') return value.trim()
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  if (Array.isArray(value)) {
    return value.map((item) => previewText(item)).filter(Boolean).join('\n')
  }
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>
    return previewText(record.text ?? record.userResponse ?? record.answer ?? record.response ?? record.content ?? record.value)
  }
  return ''
}

function writingBlocks(response: Record<string, unknown>) {
  if (typeof response.text === 'string' && response.text.trim()) {
    return [{ label: '作答', text: response.text.trim() }]
  }
  if (Array.isArray(response.turns)) {
    return response.turns.map((turn: any, index: number) => ({
      label: `第 ${index + 1} 轮`,
      text: [turn?.aText, previewText(turn?.userResponse) || '未作答'].filter(Boolean).join('\n'),
    }))
  }
  if (response.answers && typeof response.answers === 'object') {
    return Object.entries(response.answers as Record<string, unknown>).map(([key, value], index) => ({
      label: `第 ${index + 1} 题`,
      text: previewText(value) || String(key),
    }))
  }
  const fallback = previewText(response)
  return fallback ? [{ label: '作答', text: fallback }] : []
}

function readingBlocks(response: Record<string, unknown>) {
  const answers = response.answers
  if (!answers || typeof answers !== 'object') return []
  if (Array.isArray(answers)) {
    return answers.map((item, index) => ({
      label: `第 ${index + 1} 题`,
      text: previewText(item) || '未作答',
    }))
  }
  return Object.entries(answers as Record<string, unknown>).map(([key, value], index) => ({
    label: `第 ${index + 1} 题`,
    text: previewText(value) || '未作答',
    key,
  }))
}

export function AdminActivityRecordDialog({
  userId,
  record,
  open,
  onOpenChange,
}: {
  userId: string
  record: AdminPracticeRecord | null
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [topicSession, setTopicSession] = useState<AdminTopicSessionDetail | null>(null)
  const [practiceSession, setPracticeSession] = useState<AdminPracticeSessionDetail | null>(null)
  const [view, setView] = useState<'replay' | 'analysis'>('replay')

  useEffect(() => {
    if (!open || !record) return
    let cancelled = false
    setLoading(true)
    setError(null)
    setTopicSession(null)
    setPracticeSession(null)
    setView('replay')

    const load = record.source === 'dialogue'
      ? getUserPracticeSession(userId, record.id).then((session) => {
          if (!cancelled) setPracticeSession(session)
        })
      : getUserTopicSession(userId, record.id).then((session) => {
          if (!cancelled) setTopicSession(session)
        })

    void load
      .catch(() => {
        if (!cancelled) setError('加载练习详情失败')
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })

    return () => { cancelled = true }
  }, [open, record, userId])

  const title = record?.source === 'reading'
    ? '阅读练习'
    : record?.source === 'writing'
      ? '写作练习'
      : '对话练习'
  const close = () => onOpenChange(false)
  const response = (topicSession?.submissions?.[0]?.response ?? {}) as Record<string, unknown>
  const blocks = record?.source === 'reading' ? readingBlocks(response) : writingBlocks(response)
  const analysis = topicSession?.analysisResult ?? practiceSession?.analysisResult ?? null
  const analysisError = topicSession?.analysisError ?? practiceSession?.analysisError ?? null
  const heading = topicSession?.topic.title || practiceSession?.topicSnapshot?.title || practiceSession?.topic?.title || record?.topicTitle
  const packTitle = topicSession?.topic.scene?.title || practiceSession?.sceneSnapshot?.title || practiceSession?.topic?.scene?.title || record?.packTitle

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        overlayClassName="!z-[10002]"
        className="!z-[10002] flex h-[min(92vh,900px)] w-[min(96vw,960px)] max-w-none flex-col gap-0 overflow-hidden p-0 sm:rounded-2xl"
      >
        <DialogTitle className="sr-only">{title}</DialogTitle>
        <div className="flex items-start justify-between gap-3 border-b px-4 py-3">
          <div className="min-w-0">
            <p className="text-xs text-muted-foreground">{title}</p>
            <h2 className="truncate text-base font-semibold">{heading || '练习详情'}</h2>
            <p className="truncate text-xs text-muted-foreground">
              {packTitle}
              {record?.status ? ` · ${record.status === 'analyzed' ? '已点评' : record.status === 'completed' ? '已完成' : record.status === 'active' ? '进行中' : record.status}` : ''}
              {record?.score != null ? ` · ${record.score} 分` : ''}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {record?.source === 'dialogue' && practiceSession?.analysisResult && (
              <Button type="button" variant="ghost" size="sm" className="h-8 text-xs" onClick={() => setView((current) => current === 'analysis' ? 'replay' : 'analysis')}>
                {view === 'analysis' ? '对话回放' : 'AI 点评'}
              </Button>
            )}
            <Button type="button" variant="ghost" size="sm" className="h-8 text-xs" onClick={close}>关闭</Button>
          </div>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
          {loading ? (
            <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
              <Loader2 className="mr-1.5 size-4 animate-spin" />
              加载中
            </div>
          ) : error ? (
            <p className="py-16 text-center text-sm text-muted-foreground">{error}</p>
          ) : record?.source === 'dialogue' && practiceSession ? (
            view === 'analysis' ? (
              practiceSession.analysisResult ? (
                <Suspense fallback={<p className="py-10 text-center text-sm text-muted-foreground">加载中</p>}>
                  <PracticeAnalysisPanel analysis={practiceSession.analysisResult} loading={false} readOnly />
                </Suspense>
              ) : (
                <p className="py-10 text-center text-sm text-muted-foreground">还没有点评结果</p>
              )
            ) : practiceSession.turns.length ? (
              <div className="space-y-3">
                {practiceSession.turns.map((turn) => (
                  <div key={turn.id} className="space-y-2 rounded-lg border px-3 py-2.5">
                    <p className="text-xs text-muted-foreground">第 {turn.round} 轮</p>
                    <p className="text-sm"><span className="text-muted-foreground">对方：</span>{turn.npcText}</p>
                    <p className="text-sm"><span className="text-muted-foreground">学员：</span>{turn.userText || '—'}</p>
                  </div>
                ))}
              </div>
            ) : (
              <p className="py-16 text-center text-sm text-muted-foreground">这次对话还没有可回放的轮次</p>
            )
          ) : topicSession ? (
            <div className="space-y-4">
              {blocks.length ? blocks.map((block) => (
                <div key={block.label} className="rounded-lg border px-3 py-2.5">
                  <p className="mb-1 text-xs text-muted-foreground">{block.label}</p>
                  <p className="whitespace-pre-wrap text-sm leading-6">{block.text}</p>
                </div>
              )) : (
                <p className="rounded-lg border px-3 py-8 text-center text-sm text-muted-foreground">这次练习还没有提交作答</p>
              )}
              {analysis && (
                <div className="rounded-lg border px-3 py-2.5">
                  <p className="mb-1 text-xs text-muted-foreground">AI 点评</p>
                  {typeof analysis.overallScore === 'number' && <p className="text-sm font-medium">{analysis.overallScore} 分</p>}
                  {typeof analysis.summary === 'string' && <p className="whitespace-pre-wrap text-sm leading-6">{analysis.summary}</p>}
                </div>
              )}
              {analysisError && <p className="text-xs text-amber-700">{analysisError}</p>}
            </div>
          ) : (
            <p className="py-16 text-center text-sm text-muted-foreground">没有找到这条练习记录</p>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}
