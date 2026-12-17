import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Bug, CheckCircle2, Lightbulb, Loader2, Send, type LucideIcon } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Textarea } from '@/components/ui/textarea'
import { cn } from '@/lib/cn'
import { showRequestError } from '@/lib/request-feedback'
import { submitFeedback } from '@/features/feedback/api'
import {
  INSIGHT_ISSUE_OPTIONS,
  PRACTICE_ISSUE_OPTIONS,
  submitContentIssue,
  type ContentIssueAction,
  type ContentIssueSurface,
  type ContentIssueType,
  type SubmitContentIssuePayload,
  type SubmitContentIssueResponse,
} from '@/features/feedback/api-content-issues'

type TopType = 'bug' | 'suggestion'

interface ContentIssueDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  surface: ContentIssueSurface
  /** 提交纠错所需的坐标与上下文；建议类可不完整 */
  buildPayload: (issueType: ContentIssueType, userNote?: string) => SubmitContentIssuePayload
  onResolved?: (result: SubmitContentIssueResponse) => void
}

const TOP_OPTIONS: Array<{ value: TopType; labelKey: string; label: string; Icon: LucideIcon }> = [
  { value: 'bug', labelKey: 'feedback.typeBug', label: '问题反馈', Icon: Bug },
  { value: 'suggestion', labelKey: 'feedback.typeSuggestion', label: '功能建议', Icon: Lightbulb },
]

export function ContentIssueDialog({
  open,
  onOpenChange,
  surface,
  buildPayload,
  onResolved,
}: ContentIssueDialogProps) {
  const { t } = useTranslation()
  const [topType, setTopType] = useState<TopType>('bug')
  const [issueType, setIssueType] = useState<ContentIssueType | ''>('')
  const [content, setContent] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [submitted, setSubmitted] = useState(false)
  const [lastAction, setLastAction] = useState<ContentIssueAction | null>(null)

  const issueOptions = useMemo(
    () => (surface === 'practice' ? PRACTICE_ISSUE_OPTIONS : INSIGHT_ISSUE_OPTIONS),
    [surface],
  )

  const canSubmit = topType === 'suggestion'
    ? Boolean(content.trim()) && !submitting
    : Boolean(issueType) && !submitting

  const resetLater = () => {
    setTimeout(() => {
      setSubmitted(false)
      setTopType('bug')
      setIssueType('')
      setContent('')
      setLastAction(null)
    }, 300)
  }

  const handleClose = () => {
    onOpenChange(false)
    resetLater()
  }

  const handleSubmit = async () => {
    if (!canSubmit) return
    setSubmitting(true)
    try {
      if (topType === 'suggestion') {
        await submitFeedback({
          type: 'suggestion',
          content: `[${surface}] ${content.trim()}`,
        })
        setLastAction(null)
        setSubmitted(true)
        toast.success(t('contentIssue.suggestionThanks', { defaultValue: '感谢建议，我们会认真查看' }))
        return
      }

      const payload = buildPayload(issueType as ContentIssueType, content.trim() || undefined)
      const result = await submitContentIssue(payload)
      setLastAction(result.action)
      setSubmitted(true)

      if (result.action === 'skipped') {
        toast.success(t('contentIssue.fixedAndSkipped', { defaultValue: '已核实并修复题目，本题已计为完成' }))
      } else if (result.action === 'regenerated') {
        toast.success(t('contentIssue.fixedAndRegenerated', { defaultValue: '已核实并重新生成内容' }))
      } else if (result.action === 'rejected') {
        toast.message(t('contentIssue.rejected', { defaultValue: '未确认内容错误，请再试或补充说明' }))
      } else {
        toast.error(t('contentIssue.fixFailed', { defaultValue: '核实通过但修复失败，已记录问题' }))
      }

      onResolved?.(result)
    } catch (error) {
      showRequestError(error, t('contentIssue.submitFailed', { defaultValue: '提交失败，请稍后重试' }))
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={(v) => !v && handleClose()}>
      <DialogContent
        overlayClassName="!z-[10002]"
        className="!z-[10002] max-h-[calc(100dvh-2rem-env(safe-area-inset-top,0px)-env(safe-area-inset-bottom,0px))] w-[calc(100%-2rem)] max-w-md overflow-y-auto rounded-2xl border-0 p-5 shadow-none sm:p-6"
        onOpenAutoFocus={(event) => event.preventDefault()}
      >
        <DialogHeader>
          <DialogTitle>
            {t('contentIssue.title', { defaultValue: '内容纠错' })}
          </DialogTitle>
          {!submitted && (
            <DialogDescription>
              {surface === 'practice'
                ? t('contentIssue.descPractice', { defaultValue: '反馈练习题问题；核实后会修复题库并可将本题计为完成' })
                : t('contentIssue.descInsight', { defaultValue: '反馈讲解/例句等问题；核实后会重新生成并更新' })}
            </DialogDescription>
          )}
        </DialogHeader>

        {submitted ? (
          <div className="flex flex-col items-center py-8 text-center">
            <CheckCircle2 className="mb-3 h-14 w-14 text-success" />
            <p className="text-lg font-medium">
              {t('feedback.thanks', { defaultValue: '感谢您的反馈' })}
            </p>
            <p className="mt-1 text-sm text-muted-foreground">
              {lastAction === 'skipped'
                ? t('contentIssue.resultSkipped', { defaultValue: '题目已修复，本题已计为完成' })
                : lastAction === 'regenerated'
                  ? t('contentIssue.resultRegenerated', { defaultValue: '内容已重新生成' })
                  : lastAction === 'rejected'
                    ? t('contentIssue.resultRejected', { defaultValue: '暂未确认内容错误，记录已保存' })
                    : lastAction === 'fix_failed'
                      ? t('contentIssue.resultFixFailed', { defaultValue: '修复未完成，管理员可在后台跟进' })
                      : t('feedback.thanksLoggedIn', { defaultValue: '我们会认真查看您的反馈' })}
            </p>
            <Button variant="secondary" size="sm" className="mt-5 border-0 shadow-none" onClick={handleClose}>
              {t('common.close', { defaultValue: '关闭' })}
            </Button>
          </div>
        ) : (
          <div className="flex flex-col gap-4">
            <div>
              <label className="mb-1.5 block text-sm font-medium">
                {t('feedback.type', { defaultValue: '反馈类型' })}
              </label>
              <div role="radiogroup" className="grid grid-cols-2 gap-2">
                {TOP_OPTIONS.map(({ value, labelKey, label, Icon }) => {
                  const selected = topType === value
                  return (
                    <button
                      key={value}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      onClick={() => {
                        setTopType(value)
                        if (value === 'suggestion') setIssueType('')
                      }}
                      className={cn(
                        'flex min-h-12 flex-col items-center justify-center gap-1 rounded-lg border-0 px-2 py-2 text-center text-xs font-medium shadow-none transition-colors',
                        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2',
                        selected
                          ? 'bg-primary/10 text-primary'
                          : 'bg-muted/45 text-muted-foreground hover:bg-muted/60 hover:text-foreground',
                      )}
                    >
                      <Icon className="h-4 w-4" />
                      <span className="leading-tight">{t(labelKey, { defaultValue: label })}</span>
                    </button>
                  )
                })}
              </div>
            </div>

            {topType === 'bug' ? (
              <div>
                <label className="mb-1.5 block text-sm font-medium">
                  {t('contentIssue.problemType', { defaultValue: '问题类型' })} <span className="text-destructive">*</span>
                </label>
                <div role="radiogroup" className="grid grid-cols-2 gap-2">
                  {issueOptions.map((option) => {
                    const selected = issueType === option.value
                    return (
                      <button
                        key={option.value}
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        onClick={() => setIssueType(option.value)}
                        className={cn(
                          'min-h-11 rounded-lg border-0 px-2 py-2.5 text-center text-sm font-medium shadow-none transition-colors',
                          'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2',
                          selected
                            ? 'bg-primary/10 text-primary'
                            : 'bg-muted/45 text-foreground hover:bg-muted/60',
                        )}
                      >
                        {t(option.labelKey, { defaultValue: option.label })}
                      </button>
                    )
                  })}
                </div>
                <div className="mt-3">
                  <label className="mb-1.5 block text-sm font-medium">
                    {t('contentIssue.extraNote', { defaultValue: '补充说明（选填）' })}
                  </label>
                  <Textarea
                    className="min-h-[80px] resize-none border-0 bg-muted/45 shadow-none"
                    placeholder={t('contentIssue.extraNotePlaceholder', { defaultValue: '可补充你遇到的具体情况…' })}
                    value={content}
                    onChange={(e) => setContent(e.target.value)}
                  />
                </div>
              </div>
            ) : (
              <div>
                <label className="mb-1.5 block text-sm font-medium">
                  {t('feedback.content', { defaultValue: '反馈内容' })} <span className="text-destructive">*</span>
                </label>
                <Textarea
                  className="min-h-[120px] resize-none border-0 bg-muted/45 shadow-none"
                  placeholder={t('feedback.contentPlaceholder', { defaultValue: '请描述您的意见或遇到的问题...' })}
                  value={content}
                  onChange={(e) => setContent(e.target.value)}
                />
              </div>
            )}

            <Button onClick={() => void handleSubmit()} disabled={!canSubmit} className="w-full gap-2">
              {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
              {submitting
                ? t('common.submitting', { defaultValue: '提交中...' })
                : t('feedback.submit', { defaultValue: '提交反馈' })}
            </Button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}
