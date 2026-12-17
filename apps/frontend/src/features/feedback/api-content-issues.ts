import { get, post } from '@/lib/request'

export type ContentIssueSurface = 'practice' | 'insight'
export type ContentIssueAction = 'skipped' | 'regenerated' | 'rejected' | 'fix_failed'

export type PracticeIssueType =
  | 'judgment_mismatch'
  | 'bad_prompt_or_answer'
  | 'bad_audio'
  | 'broken_exercise'

export type InsightIssueType =
  | 'bad_explanation'
  | 'bad_examples'
  | 'bad_word_audio'
  | 'bad_example_audio'

export type ContentIssueType = PracticeIssueType | InsightIssueType

export interface ContentIssueResult {
  id: string
  userId?: string | null
  surface: ContentIssueSurface
  issueType: string
  status: 'pending' | 'verified' | 'rejected' | 'fixed' | 'fix_failed'
  summary?: string | null
  userNote?: string | null
  sceneId?: string | null
  topicId?: string | null
  packId?: string | null
  contentKind?: string | null
  contentId?: string | null
  itemPath?: string | null
  context?: Record<string, unknown> | null
  beforeSnapshot?: unknown
  afterSnapshot?: unknown
  verifyResult?: unknown
  errorMessage?: string | null
  fixedAt?: string | null
  createdAt: string
  updatedAt: string
  user?: { id: string; name: string; email: string } | null
}

export interface SubmitContentIssuePayload {
  surface: ContentIssueSurface
  issueType: ContentIssueType
  summary?: string
  userNote?: string
  sceneId?: string
  topicId?: string
  packId?: string
  contentKind?: string
  contentId?: string
  itemPath?: string
  context?: Record<string, unknown>
}

export interface SubmitContentIssueResponse {
  issue: ContentIssueResult
  action: ContentIssueAction
  patch?: Record<string, unknown> | null
}

export function submitContentIssue(data: SubmitContentIssuePayload) {
  return post<SubmitContentIssueResponse>('/content-issues', data, { timeout: 180_000 })
}

export function getAdminContentIssues(params?: {
  status?: string
  surface?: string
  issueType?: string
  page?: number
  pageSize?: number
}) {
  return get<{ items: ContentIssueResult[]; total: number; page: number; pageSize: number }>(
    '/admin/content-issues',
    params,
  )
}

export function getAdminContentIssue(id: string) {
  return get<ContentIssueResult>(`/admin/content-issues/${id}`)
}

export const PRACTICE_ISSUE_OPTIONS: Array<{ value: PracticeIssueType; labelKey: string; label: string }> = [
  { value: 'judgment_mismatch', labelKey: 'contentIssue.practice.judgmentMismatch', label: '判题有误' },
  { value: 'bad_prompt_or_answer', labelKey: 'contentIssue.practice.badPromptOrAnswer', label: '题干/答案错' },
  { value: 'bad_audio', labelKey: 'contentIssue.practice.badAudio', label: '音频有误' },
  { value: 'broken_exercise', labelKey: 'contentIssue.practice.brokenExercise', label: '题目损坏' },
]

export const INSIGHT_ISSUE_OPTIONS: Array<{ value: InsightIssueType; labelKey: string; label: string }> = [
  { value: 'bad_explanation', labelKey: 'contentIssue.insight.badExplanation', label: '讲解有误' },
  { value: 'bad_examples', labelKey: 'contentIssue.insight.badExamples', label: '例句有误' },
  { value: 'bad_word_audio', labelKey: 'contentIssue.insight.badWordAudio', label: '单词发音' },
  { value: 'bad_example_audio', labelKey: 'contentIssue.insight.badExampleAudio', label: '例句发音' },
]
