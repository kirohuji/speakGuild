import { create } from 'zustand'
import type { PronunciationScoreResult } from '@/lib/local-pronunciation/score-recording'
import type { ContinuationResult, InitialRecallResult, RemediationResult } from './today-practice.store'

export type WarmupScore = 'strong' | 'ok' | 'weak' | 'miss'
export type WarmupHintLevel = 'none' | 'hint' | 'answer'

export interface WarmupStepState {
  userAnswer: string
  audioUrl?: string | null
  status: 'idle' | 'passed' | 'failed'
  hintLevel: WarmupHintLevel
  feedback: string
  correction: string
  score: WarmupScore
  retryCount: number
  /** 用户点了「我不会」：输入框禁用、不可提交，重新打开本卡也要保持 */
  skipped?: boolean
  retrievalFailed: boolean
  answerRevealed: boolean
}

export interface DecompositionProgress {
  levelAudios: Record<number, string>
  levelScores: Record<number, PronunciationScoreResult>
  currentIdx: number
}

export interface WarmupRecordEntry {
  stepId: string
  stepType: string
  zh: string
  answer: string
  userAnswer: string
  audioUrl?: string | null
  passed: boolean
  feedback: string
  groupTitle?: string
  displayLabel?: string
  /** 所属学习包（数据归属：练习记录必须能溯源到学习包） */
  packId?: string
  packTitle?: string
  topicTitle?: string
  levelAudios?: Record<number, string>
  /** 句子拆解逐级发音分与逐词结果，回顾和切题后用来复现词色/分数 */
  levelScores?: Record<number, PronunciationScoreResult>
  /** 未完成的句子拆解草稿，不计入作答与评估 */
  draft?: boolean
  /** 已完成后又开始重练时，暂存重练进度 */
  retryProgress?: DecompositionProgress
  currentIdx?: number
  recordId?: string
  practiceCount?: number
  score?: WarmupScore
  usedHintLevel?: 0 | 1 | 2 | 3
  retryCount?: number
  correction?: string
  /** Whether the learner explicitly chose “我不会”. */
  skipped?: boolean
  initialRecallResult?: InitialRecallResult
  continuationResult?: ContinuationResult
  remediationResult?: RemediationResult
}

/** One canonical projection for every read-only rendering of a saved answer. */
export function toWarmupReviewData(record: Partial<Pick<WarmupRecordEntry, 'userAnswer' | 'passed' | 'feedback' | 'correction' | 'audioUrl' | 'skipped'>>) {
  return {
    userAnswer: record.userAnswer || '',
    passed: Boolean(record.passed),
    feedback: record.feedback || '',
    correction: record.correction,
    audioUrl: record.audioUrl,
    skipped: record.skipped === true || record.feedback === '我不会/跳过',
  }
}

function numericRecord<T>(source?: Record<string | number, T> | null): Record<number, T> {
  if (!source) return {}
  return Object.fromEntries(Object.entries(source).map(([key, value]) => [Number(key), value]))
}

export function toDecompositionProgress(record: Pick<WarmupRecordEntry, 'levelAudios' | 'levelScores' | 'currentIdx' | 'userAnswer'>): DecompositionProgress {
  let levelAudios = numericRecord(record.levelAudios)
  if (Object.keys(levelAudios).length === 0 && record.userAnswer) {
    try {
      const parsed = JSON.parse(record.userAnswer)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) levelAudios = numericRecord(parsed)
    } catch {
      // keep empty
    }
  }
  return {
    levelAudios,
    levelScores: numericRecord(record.levelScores),
    currentIdx: record.currentIdx ?? 0,
  }
}

export function mergeDecompositionProgress(
  records: WarmupRecordEntry[],
  progress: Record<string, DecompositionProgress>,
): WarmupRecordEntry[] {
  const byStep = new Map<string, WarmupRecordEntry>(records.filter((record) => !record.draft).map((record) => [record.stepId, { ...record, retryProgress: undefined }]))
  for (const [stepId, item] of Object.entries(progress)) {
    const existing = byStep.get(stepId)
    if (existing?.passed) {
      byStep.set(stepId, { ...existing, retryProgress: item })
      continue
    }
    byStep.set(stepId, {
      stepId,
      stepType: existing?.stepType || 'sentence_decomposition',
      zh: existing?.zh || '',
      answer: existing?.answer || '',
      userAnswer: JSON.stringify(item.levelAudios),
      passed: false,
      feedback: '',
      displayLabel: existing?.displayLabel,
      packId: existing?.packId,
      packTitle: existing?.packTitle,
      topicTitle: existing?.topicTitle,
      levelAudios: item.levelAudios,
      levelScores: item.levelScores,
      currentIdx: item.currentIdx,
      draft: true,
      retryProgress: undefined,
    })
  }
  const drafts = [...byStep.values()].filter((record) => record.draft)
  const completed = records.filter((record) => !record.draft).map((record) => byStep.get(record.stepId) ?? record)
  const completedIds = new Set(completed.map((record) => record.stepId))
  return [...drafts.filter((record) => !completedIds.has(record.stepId)), ...completed]
}

export function splitDecompositionProgress(items: WarmupRecordEntry[]): {
  records: WarmupRecordEntry[]
  decompositionProgress: Record<string, DecompositionProgress>
} {
  const records: WarmupRecordEntry[] = []
  const decompositionProgress: Record<string, DecompositionProgress> = {}
  for (const item of items) {
    if (item.draft) {
      decompositionProgress[item.stepId] = toDecompositionProgress(item)
      continue
    }
    const { retryProgress, ...record } = item
    records.push(record)
    if (retryProgress) decompositionProgress[item.stepId] = {
      levelAudios: numericRecord(retryProgress.levelAudios),
      levelScores: numericRecord(retryProgress.levelScores),
      currentIdx: retryProgress.currentIdx ?? 0,
    }
  }
  return { records, decompositionProgress }
}

export function getPersistableWarmupRecords() {
  const { records, decompositionProgress } = useWarmupSessionStore.getState()
  return mergeDecompositionProgress(records, decompositionProgress)
}

interface WarmupSessionState {
  /** Per-step card state for restore on revisit */
  stepStates: Record<string, WarmupStepState>
  /** Accumulated records for final AI assessment */
  records: WarmupRecordEntry[]
  /** 句子拆解进行中的录音、评分和当前级 */
  decompositionProgress: Record<string, DecompositionProgress>
  /** Append-only UI/assessment history. Today domain truth lives in today-practice.store. */
  attemptHistory: WarmupRecordEntry[]
  /** Mark a step's state after submit */
  recordStep: (stepId: string, data: {
    userAnswer: string
    passed: boolean
    feedback: string
    correction?: string
    hintLevel?: WarmupHintLevel
    score?: WarmupScore
    audioUrl?: string | null
    skipped?: boolean
  }) => void
  /** Record a full entry for final assessment */
  recordEntry: (entry: WarmupRecordEntry) => void
  /** Patch an existing record without increasing practiceCount */
  patchRecord: (stepId: string, patch: Partial<WarmupRecordEntry>) => void
  saveDecompositionProgress: (stepId: string, progress: DecompositionProgress) => void
  clearDecompositionProgress: (stepId: string) => void
  /** Reset selected step UI states for a focused re-practice round */
  resetSteps: (stepIds: string[]) => void
  /** Clear only step UI states, keep records (used by review round) */
  resetStepStates: (stepIds: string[]) => void
  resetStepUi: (stepId: string) => void
  resetRetryCycleUi: (stepId: string) => void
  clearSessionUi: () => void
  /** Restore a previous in-progress or completed warmup session */
  hydrateSession: (records: WarmupRecordEntry[]) => void
  /** Restore previous answers as display-only step state without adding current records */
  hydrateHistoricalStepStates: (records: WarmupRecordEntry[]) => void
  /** Clear all session data */
  clearSession: () => void
  /** Get all records for assessment */
  getAssessmentRecords: () => any[]
}

export const useWarmupSessionStore = create<WarmupSessionState>((set, get) => ({
  stepStates: {},
  records: [],
  decompositionProgress: {},
  attemptHistory: [],

  recordStep: (stepId, data) => {
    set((prev) => ({
      stepStates: {
        ...prev.stepStates,
        [stepId]: {
          userAnswer: data.userAnswer,
          audioUrl: data.audioUrl ?? prev.stepStates[stepId]?.audioUrl,
          status: data.passed ? 'passed' : 'failed',
          hintLevel: data.hintLevel ?? (data.passed ? 'answer' : 'none'),
          feedback: data.feedback,
          correction: data.correction || '',
          score: data.score ?? (data.passed ? 'strong' : 'miss'),
          skipped: data.passed ? false : (data.skipped ?? prev.stepStates[stepId]?.skipped ?? false),
          retrievalFailed: !data.passed || (prev.stepStates[stepId]?.retrievalFailed ?? false),
          answerRevealed: (data.hintLevel === 'answer') && (!data.passed || Boolean(data.skipped)),
          retryCount: (prev.stepStates[stepId]?.retryCount ?? 0) + (data.passed ? 0 : 1),
        },
      },
    }))
  },

  recordEntry: (entry) => {
    set((prev) => {
      const { [entry.stepId]: _cleared, ...decompositionProgress } = prev.decompositionProgress
      return {
        // 最新作答置顶：records 整体按「最新在前」排列，存储/上传/展示直接沿用。
        records: [
          {
            ...entry,
            draft: false,
            retryProgress: undefined,
            practiceCount: (prev.records.find((record) => record.stepId === entry.stepId)?.practiceCount ?? 0) + 1,
          },
          ...prev.records.filter((record) => record.stepId !== entry.stepId),
        ],
        decompositionProgress,
        attemptHistory: [...prev.attemptHistory, entry],
      }
    })
  },

  patchRecord: (stepId, patch) => {
    set((prev) => ({
      records: prev.records.map((record) => (record.stepId === stepId ? { ...record, ...patch, draft: false } : record)),
    }))
  },

  saveDecompositionProgress: (stepId, progress) => {
    set((prev) => ({
      decompositionProgress: {
        ...prev.decompositionProgress,
        [stepId]: progress,
      },
    }))
  },

  clearDecompositionProgress: (stepId) => {
    set((prev) => {
      const { [stepId]: _removed, ...decompositionProgress } = prev.decompositionProgress
      return { decompositionProgress }
    })
  },

  resetSteps: (stepIds) => {
    const resetIds = new Set(stepIds)
    set((prev) => ({
      stepStates: Object.fromEntries(
        Object.entries(prev.stepStates).filter(([stepId]) => !resetIds.has(stepId)),
      ),
      // Business/assessment records are append-only; this API now only resets card UI.
    }))
  },

  resetStepStates: (stepIds) => {
    const resetIds = new Set(stepIds)
    set((prev) => ({
      stepStates: Object.fromEntries(
        Object.entries(prev.stepStates).filter(([stepId]) => !resetIds.has(stepId)),
      ),
    }))
  },

  resetStepUi: (stepId) => set((prev) => {
    const { [stepId]: _removed, ...stepStates } = prev.stepStates
    return { stepStates }
  }),

  resetRetryCycleUi: (stepId) => set((prev) => {
    const { [stepId]: _removed, ...stepStates } = prev.stepStates
    return { stepStates }
  }),

  clearSessionUi: () => set({ stepStates: {} }),

  hydrateSession: (items) => {
    const { records, decompositionProgress } = splitDecompositionProgress(items)
    const stepStates: Record<string, WarmupStepState> = {}
    for (const record of records) {
      const usedHintLevel = record.usedHintLevel ?? 0
      stepStates[record.stepId] = {
        userAnswer: record.userAnswer,
        audioUrl: record.audioUrl ?? null,
        status: record.passed ? 'passed' : 'failed',
        hintLevel: usedHintLevel >= 3 ? 'answer' : usedHintLevel > 0 ? 'hint' : 'none',
        feedback: record.feedback,
        correction: record.correction || '',
        score: record.score ?? (record.passed ? 'strong' : 'miss'),
        skipped: record.skipped === true || record.feedback === '我不会/跳过',
        retrievalFailed: !record.passed,
        answerRevealed: usedHintLevel >= 3,
        retryCount: record.retryCount ?? (record.passed ? 0 : 1),
      }
    }
    set({ records, decompositionProgress, stepStates, attemptHistory: [...records] })
  },

  hydrateHistoricalStepStates: (records) => {
    set((prev) => {
      const stepStates = { ...prev.stepStates }
      for (const record of records) {
        if (record.draft) continue
        if (prev.records.some((current) => current.stepId === record.stepId)) continue
        if (stepStates[record.stepId]) continue
        // 仅恢复已通过的记录；历史错题不恢复 failed 状态（避免误显示「已加入本轮错题」，本轮错题池只由本轮 records 派生）
        if (!record.passed) continue
        const usedHintLevel = record.usedHintLevel ?? 0
        stepStates[record.stepId] = {
          userAnswer: record.userAnswer,
          audioUrl: record.audioUrl ?? null,
          status: 'passed',
          hintLevel: usedHintLevel >= 3 ? 'answer' : usedHintLevel > 0 ? 'hint' : 'none',
          feedback: record.feedback,
          correction: record.correction || '',
          score: record.score ?? 'strong',
          skipped: false,
          retrievalFailed: false,
          answerRevealed: true,
          retryCount: record.retryCount ?? 0,
        }
      }
      return { stepStates }
    })
  },

  clearSession: () => set({ stepStates: {}, records: [], decompositionProgress: {}, attemptHistory: [] }),

  getAssessmentRecords: () => get().records,
}))
