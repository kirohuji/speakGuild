import { sentenceBuildingPrompts } from '../lib/warmup-reference'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowLeft, BookOpen, CheckCircle2, ChevronDown, ChevronLeft, ChevronRight, Lightbulb, ListMusic, Loader2, Siren } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { Drawer, DrawerContent, DrawerTitle } from '@/components/ui/drawer'
import { Progress } from '@/components/ui/progress'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Switch } from '@/components/ui/switch'
import { cn } from '@/lib/cn'
import { useIsMobile } from '@/hooks/use-mobile'
import {
  usePracticeDesktopAnswerFocus,
  usePracticeDesktopHotkeys,
} from '../lib/use-practice-desktop-hotkeys'
import { preloadWarmupLocalJudge, type WarmupReferencePreloadInput } from '@/lib/local-ai/warmup-local-judge'
import { isAndroid, isIOS } from '@/lib/native'
import { practiceRepository } from '@/lib/offline'
import { createWarmupPracticeItemId, dailyPracticeRepository, type DailyPracticeCandidate } from '@/lib/offline/daily-practice.repository'
import { useAuth } from '@/providers/auth-provider'
import { usePreferencesStore } from '@/stores/preferences.store'
import { getPersistableWarmupRecords, useWarmupSessionStore, type WarmupRecordEntry, type WarmupScore } from '@/stores/warmup-session.store'
import { toast } from 'sonner'
import { ChunkOutputDrillCard } from './chunk-output-drill-card'
import { PatternDrillCard } from './pattern-drill-card'
import { SentenceDecompositionCard } from './sentence-decomposition-card'
import { VocabOutputCard } from './vocab-output-card'
import { ContentIssueDialog } from '@/features/feedback/components/content-issue-dialog'
import {
  getMyContentIssueReportKeys,
  type ContentIssueType,
  type SubmitContentIssuePayload,
  type SubmitContentIssueResponse,
} from '@/features/feedback/api-content-issues'
import {
  buildContentIssueReportKey,
  loadReportedContentIssueKeys,
  markContentIssueReported,
  mergeReportedContentIssueKeys,
} from '@/features/feedback/lib/content-issue-report-key'

/** Interactive guided warmup — uses ChunkOutputDrillCard and VocabOutputCard */
function getWarmupStepStatusLabel(params: {
  isPassiveStep: boolean
  score?: WarmupScore
  isDone: boolean
  t: (key: string) => string
}) {
  if (params.isPassiveStep) return params.t('practiceSession.warmupStatus.reading')

  switch (params.score) {
    case 'strong':
      return params.t('practiceSession.warmupStatus.strong')
    case 'ok':
      return params.t('practiceSession.warmupStatus.ok')
    case 'weak':
      return params.t('practiceSession.warmupStatus.weak')
    case 'miss':
      return params.t('practiceSession.warmupStatus.miss')
    default:
      return params.isDone
        ? params.t('practiceSession.warmupStatus.done')
        : params.t('practiceSession.warmupStatus.pending')
  }
}

export function GuidedWarmupPhase({
  packId,
  topicId,
  topicTitle,
  warmupItems,
  sessionId,
  onBack,
  onComplete,
}: {
  packId?: string
  topicId: string
  topicTitle: string
  warmupItems: any[]
  /** A filtered knowledge-point session keeps its progress separate from the full topic. */
  sessionId?: string
  onBack: () => void
  onComplete: () => void
}) {
  const { t } = useTranslation()
  const isMobile = useIsMobile()
  const { session } = useAuth()
  const isAdmin = session?.user?.role === 'admin'
  const storageKey = `guided-progress:${sessionId ?? topicId}`
  const sessionStorageKey = `guided-session:${sessionId ?? topicId}`
  const [warmupRunSeed, setWarmupRunSeed] = useState(() => {
    try {
      const existing = localStorage.getItem(sessionStorageKey)
      if (existing) return existing
      const next = String(Date.now())
      localStorage.setItem(sessionStorageKey, next)
      return next
    } catch {
      return String(Date.now())
    }
  })
  const recordStorageKey = `guided-warmup:${sessionId ?? topicId}:${warmupRunSeed}:records`
  const localAiWarmupJudgeEnabled = usePreferencesStore((s) => s.localAiWarmupJudgeEnabled)

  // ── Store (must be before flatSteps) ──
  const warmupStore = useWarmupSessionStore()
  const hydrateWarmupSession = useWarmupSessionStore((s) => s.hydrateSession)
  const hydrateHistoricalStepStates = useWarmupSessionStore((s) => s.hydrateHistoricalStepStates)
  const clearWarmupSession = useWarmupSessionStore((s) => s.clearSession)
  const [assessing, setAssessing] = useState(false)
  const [lastAssessment, setLastAssessment] = useState<{ score: number; feedback: string } | null>(null)
  const [reviewRoundStarted, setReviewRoundStarted] = useState(false)
  const [reviewRoundFinished, setReviewRoundFinished] = useState(false)
  const [reviewRunNonce, setReviewRunNonce] = useState(0)
  // 重练轮实时标记（用 ref 避免重建 flatSteps 触发重排）
  const reviewActiveRef = useRef(false)
  reviewActiveRef.current = reviewRoundStarted && !reviewRoundFinished
  const localAiPreloadKeyRef = useRef<string | null>(null)
  const warmupSessionSkipSaveRef = useRef<string | null>(null)

  // ── Flatten all warmup items into individual steps ──
  interface FlatStep {
    id: string
    itemId: string
    type: string
    label: string
    candidate: DailyPracticeCandidate | null
    render: () => React.ReactNode
  }
type SimplePromptItem = { zh?: string; en?: string; answer?: string; hint?: string; imageUrl?: string; audioUrl?: string; audioAssetId?: string }
type VocabPromptItem = { vocabId: string; promptZh: string; targetWords?: string[]; suggestedAnswer?: string; hint?: string }

function getSimplePromptReference(prompt: SimplePromptItem, direction: 'zh_to_en' | 'en_to_zh' = 'zh_to_en') {
  const looksEnglish = (text?: string) => /[A-Za-z]/.test(text ?? '')
  const isLegacyEnToZhItem = direction === 'en_to_zh' && !prompt.en && looksEnglish(prompt.answer) && Boolean(prompt.zh)
  const promptText = direction === 'zh_to_en'
    ? (prompt.zh ?? prompt.en ?? '')
    : (prompt.en ?? (isLegacyEnToZhItem ? prompt.answer : prompt.zh) ?? prompt.answer ?? '')
  const expectedAnswer = direction === 'zh_to_en'
    ? (prompt.answer ?? '')
    : (prompt.en ? (prompt.answer ?? prompt.zh ?? '') : (isLegacyEnToZhItem ? prompt.zh ?? '' : prompt.answer ?? prompt.zh ?? ''))
  return { promptText, expectedAnswer }
}

  const buildWarmupReferencePreloads = useCallback((items: any[]): WarmupReferencePreloadInput[] => {
    const references: WarmupReferencePreloadInput[] = []
    for (const item of items) {
      if (item.type === 'chunk_substitution') {
        ;((item.items ?? []) as SimplePromptItem[]).forEach((prompt) => {
          const direction = item.direction ?? 'zh_to_en'
          const ref = getSimplePromptReference(prompt, direction)
          references.push({
            stepType: 'chunk_substitution',
            direction,
            prompt: ref.promptText,
            expectedAnswer: ref.expectedAnswer,
          })
        })
      } else if (item.type === 'vocab_drill') {
        ;((item.vocabs ?? []) as VocabPromptItem[]).forEach((prompt) => {
          const direction = item.direction ?? 'zh_to_en'
          references.push({
            stepType: 'vocab_drill',
            direction,
            prompt: direction === 'zh_to_en' ? prompt.promptZh : (prompt.suggestedAnswer ?? prompt.promptZh),
            expectedAnswer: direction === 'zh_to_en' ? prompt.suggestedAnswer : prompt.promptZh,
          })
        })
      } else if (item.type === 'vocab_sentence_building') {
        for (const pattern of item.patterns ?? []) {
          ;(sentenceBuildingPrompts<SimplePromptItem>(pattern)).forEach((prompt) => {
            const direction = item.direction ?? 'zh_to_en'
            const ref = getSimplePromptReference(prompt, direction)
            references.push({
              stepType: 'vocab_sentence_building',
              direction,
              prompt: ref.promptText,
              expectedAnswer: ref.expectedAnswer,
            })
          })
        }
      } else if (item.type === 'pattern_drill') {
        ;((item.items ?? []) as SimplePromptItem[]).forEach((prompt) => {
          const direction = item.direction ?? 'zh_to_en'
          const ref = getSimplePromptReference(prompt, direction)
          references.push({
            stepType: 'pattern_drill',
            direction,
            prompt: ref.promptText,
            expectedAnswer: ref.expectedAnswer,
          })
        })
      }
    }
    return references
  }, [])

  const shuffleSteps = useCallback((steps: FlatStep[], seed: string) => {
    const shuffled = [...steps]
    let state = 2166136261
    for (let i = 0; i < seed.length; i += 1) {
      state ^= seed.charCodeAt(i)
      state = Math.imul(state, 16777619)
    }
    const random = () => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0
      return state / 4294967296
    }
    for (let i = shuffled.length - 1; i > 0; i -= 1) {
      const j = Math.floor(random() * (i + 1))
      ;[shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]]
    }
    return shuffled
  }, [])

  const flatSteps = useMemo<FlatStep[]>(() => {
    const steps: FlatStep[] = []
    const makeStep = (params: {
      item: any
      type: string
      prompt: any
      promptIndex: number
      pattern?: any
      patternIndex?: number
      label: string
      displayLabel: string
      headerContent: string
      render: (localStepId: string) => ReactNode
    }) => {
      const origin = params.item.__practiceContext ?? { packId, topicId, topicTitle }
      const itemId = createWarmupPracticeItemId({
        packId: origin.packId || 'unknown-pack',
        topicId: origin.topicId,
        type: params.type,
        item: params.item,
        prompt: params.prompt,
        pattern: params.pattern,
      })
      const candidate: DailyPracticeCandidate | null = packId ? {
        itemId,
        packId: origin.packId,
        packTitle: '',
        topicId: origin.topicId,
        topicTitle: origin.topicTitle,
        type: params.type,
        item: params.item,
        prompt: params.prompt,
        promptIndex: params.promptIndex,
        patternIndex: params.patternIndex,
        label: params.label,
        displayLabel: params.displayLabel,
        headerContent: params.headerContent,
      } : null

      steps.push({
        id: itemId,
        itemId,
        type: params.type,
        label: params.label,
        candidate,
        render: () => params.render(itemId),
      })
    }

    for (const item of warmupItems) {
      if (item.type === 'chunk_substitution') {
        const dirLabel = item.direction === 'en_to_zh' ? t('practiceSession.directionEnToZh') : t('practiceSession.directionZhToEn')
        ;((item.items ?? []) as SimplePromptItem[]).forEach((sub, subIdx) => {
          const ref = getSimplePromptReference(sub, item.direction ?? 'zh_to_en')
          makeStep({
            item,
            type: 'chunk_substitution',
            prompt: sub,
            promptIndex: subIdx,
            label: `${item.title} (${dirLabel})`,
            displayLabel: item.kind === 'word' ? t('todayTask.wordSubstitution') : t('todayTask.chunkSubstitution'),
            headerContent: item.chunk || ref.promptText || item.title || '',
            render: (stepId) => (
              <ChunkOutputDrillCard
                chunk={{ text: item.chunk, meaning: item.chunkMeaning || '', description: null }}
                items={[sub]}
                stepId={stepId}
                direction={item.direction ?? 'zh_to_en'}
                kind={item.kind ?? 'chunk'}
                groupTitle={item.title}
                disableSkip={reviewActiveRef.current}
                onComplete={(_subIdx, passed, score) => { if (reviewActiveRef.current && !passed) return; markDone(stepId, score, passed) }}
              />
            ),
          })
        })
      } else if (item.type === 'vocab_drill') {
        ;((item.vocabs ?? []) as VocabPromptItem[]).forEach((v, vIdx) => {
          makeStep({
            item,
            type: 'vocab_drill',
            prompt: v,
            promptIndex: vIdx,
            label: `${item.title}: ${v.targetWords?.join(', ') || v.promptZh?.slice(0, 20)}`,
            displayLabel: t('todayTask.vocabDrill'),
            headerContent: v.targetWords?.join(', ') || v.promptZh || item.title || '',
            render: (stepId) => (
              <VocabOutputCard
                title={item.title}
                stepId={stepId}
                direction={item.direction ?? 'zh_to_en'}
                vocabs={[v]}
                disableSkip={reviewActiveRef.current}
                onComplete={(_idx, passed, score) => { if (reviewActiveRef.current && !passed) return; markDone(stepId, score, passed) }}
              />
            ),
          })
        })
      } else if (item.type === 'vocab_sentence_building') {
        for (const [patternIndex, pattern] of (item.patterns ?? []).entries()) {
          ;(sentenceBuildingPrompts<SimplePromptItem>(pattern)).forEach((sub, subIdx) => {
            const ref = getSimplePromptReference(sub, item.direction ?? 'zh_to_en')
            makeStep({
              item,
              type: 'vocab_sentence_building',
              prompt: { ...sub, pattern },
              pattern,
              promptIndex: subIdx,
              patternIndex,
              label: item.vocabWord,
              displayLabel: t('todayTask.vocabSentenceBuilding'),
              headerContent: item.vocabWord || pattern.chunk || ref.promptText || '',
              render: (flatId) => (
                <ChunkOutputDrillCard
                  chunk={{ text: pattern.chunk || item.vocabWord, meaning: item.vocabMeaning || '' }}
                  items={[sub]}
                  stepId={flatId}
                  stepType="vocab_sentence_building"
                  requiredWords={item.vocabWord ? [item.vocabWord] : undefined}
                  direction={item.direction ?? 'zh_to_en'}
                  kind="word"
                  groupTitle={item.vocabWord}
                  disableSkip={reviewActiveRef.current}
                  onComplete={(_subIdx, passed, score) => { if (reviewActiveRef.current && !passed) return; markDone(flatId, score, passed) }}
                />
              ),
            })
          })
        }
      } else if (item.type === 'sentence_decomposition') {
        const title = item.title || t('todayTask.sentenceDecomposition')
        makeStep({
          item,
          type: 'sentence_decomposition',
          prompt: { levels: item.levels, fullSentence: item.fullSentence },
          promptIndex: 0,
          label: title,
          displayLabel: t('todayTask.sentenceDecomposition'),
          headerContent: item.levels?.[0]?.en || item.fullSentence || title,
          render: (stepId) => (
            <SentenceDecompositionCard
              title={title}
              levels={item.levels}
              stepId={stepId}
              onComplete={(_passed, score) => markDone(stepId, score)}
            />
          ),
        })
      } else if (item.type === 'pattern_drill') {
        const dirLabel = item.direction === 'en_to_zh' ? t('practiceSession.directionEnToZh') : t('practiceSession.directionZhToEn')
        ;((item.items ?? []) as SimplePromptItem[]).forEach((sub, subIdx) => {
          const ref = getSimplePromptReference(sub, item.direction ?? 'zh_to_en')
          makeStep({
            item,
            type: 'pattern_drill',
            prompt: sub,
            promptIndex: subIdx,
            label: `${item.title} (${dirLabel})`,
            displayLabel: t('todayTask.patternDrill'),
            headerContent: item.pattern || ref.promptText || item.title || '',
            render: (stepId) => (
              <PatternDrillCard
                pattern={item.pattern}
                patternMeaning={item.patternMeaning}
                items={[sub]}
                stepId={stepId}
                direction={item.direction ?? 'zh_to_en'}
                groupTitle={item.title}
                disableSkip={reviewActiveRef.current}
                onComplete={(_subIdx, passed, score) => { if (reviewActiveRef.current && !passed) return; markDone(stepId, score, passed) }}
              />
            ),
          })
        })
      }
    }
    return shuffleSteps(steps, warmupRunSeed)
  }, [packId, shuffleSteps, t, topicId, topicTitle, warmupItems, warmupRunSeed])

  const totalSteps = flatSteps.length
  const warmupReferencePreloads = useMemo(() => buildWarmupReferencePreloads(warmupItems), [buildWarmupReferencePreloads, warmupItems])
  const guidedItemIds = useMemo(() => flatSteps
    .map((step) => step.candidate?.itemId)
    .filter((itemId): itemId is string => Boolean(itemId)), [flatSteps])
  const guidedSyncChainRef = useRef(Promise.resolve())

  const enqueueGuidedSnapshot = useCallback((records = getPersistableWarmupRecords()) => {
    if (!packId || guidedItemIds.length === 0 || records.length === 0) return guidedSyncChainRef.current
    guidedSyncChainRef.current = guidedSyncChainRef.current.catch(() => undefined).then(async () => {
      await dailyPracticeRepository.syncAdHocRun({
        packId,
        topicId,
        topicTitle,
        itemIds: guidedItemIds,
        records,
        clientRunKey: sessionId,
        localWarmupRecordId: recordStorageKey,
      })
    }).catch(() => undefined)
    return guidedSyncChainRef.current
  }, [guidedItemIds, packId, recordStorageKey, sessionId, topicId, topicTitle])

  useEffect(() => {
    if (totalSteps === 0) return
    warmupSessionSkipSaveRef.current = recordStorageKey
    let cancelled = false
    void practiceRepository.getLocalWarmupRecord(recordStorageKey).then((record) => {
      if (cancelled) return
      const rawRecords = record?.items ?? []
      const stepIds = new Set(flatSteps.map((step) => step.id))
      const currentRecords = Array.isArray(rawRecords) ? (rawRecords as WarmupRecordEntry[])
        .filter((record) => stepIds.has(record.stepId))
        : []
      if (currentRecords.length > 0) {
        hydrateWarmupSession(currentRecords)
        setPassedIds(new Set(
          currentRecords.filter((record) => record.passed && !record.draft).map((record) => record.stepId),
        ))
      } else {
        clearWarmupSession()
        setPassedIds(new Set())
      }
      const missingStepIds = flatSteps
        .map((step) => step.id)
        .filter((stepId) => !currentRecords.some((record) => record.stepId === stepId))
      if (missingStepIds.length === 0) return
      void practiceRepository.getLatestWarmupEntriesByStepIds(missingStepIds, recordStorageKey).then((records) => {
        if (!cancelled && records.length > 0) hydrateHistoricalStepStates(records)
      })
    }).catch(() => {
      clearWarmupSession()
    })
    return () => { cancelled = true }
  }, [clearWarmupSession, flatSteps, hydrateHistoricalStepStates, hydrateWarmupSession, recordStorageKey, totalSteps])

  useEffect(() => {
    if (totalSteps === 0) return
    if (warmupSessionSkipSaveRef.current === recordStorageKey) {
      warmupSessionSkipSaveRef.current = null
      return
    }
    guidedSyncChainRef.current = guidedSyncChainRef.current.catch(() => undefined).then(async () => {
      const persistable = getPersistableWarmupRecords()
      if (persistable.length === 0) return
      await dailyPracticeRepository.persistGuidedWarmup({
        localWarmupRecordId: recordStorageKey,
        topicId,
        topicTitle,
        packId: packId ?? null,
        clientRunId: dailyPracticeRepository.guidedClientRunId(sessionId, topicId),
        records: persistable,
      })
      if (!packId || guidedItemIds.length === 0) return
      await dailyPracticeRepository.syncAdHocRun({
        packId,
        topicId,
        topicTitle,
        itemIds: guidedItemIds,
        records: persistable,
        clientRunKey: sessionId,
        localWarmupRecordId: recordStorageKey,
      })
    }).catch(() => undefined)
  }, [guidedItemIds, packId, recordStorageKey, sessionId, topicId, topicTitle, totalSteps, warmupStore.decompositionProgress, warmupStore.records])

  useEffect(() => {
    if (!localAiWarmupJudgeEnabled) return
    const preloadKey = warmupReferencePreloads
      .map((item) => `${item.stepType}:${item.direction ?? ''}:${item.prompt}:${item.expectedAnswer ?? ''}`)
      .join('|')
    if (localAiPreloadKeyRef.current === preloadKey) return
    localAiPreloadKeyRef.current = preloadKey
    void preloadWarmupLocalJudge(warmupReferencePreloads, {
      source: 'guided_warmup',
      packId: packId ?? null,
      topicId,
    })
      .then((result) => {
        if (isAdmin && (result?.computedCount ?? 0) > 0) toast.success(`本地 AI 预加载成功 · ${result?.computedCount ?? warmupReferencePreloads.length} 题`)
      })
      .catch((error) => {
        console.warn('[warmup-local-judge] preload failed:', error)
        if (isAdmin) toast.warning(`本地 AI 预加载失败：${error instanceof Error ? error.message : String(error)}`)
      })
  }, [isAdmin, localAiWarmupJudgeEnabled, packId, topicId, warmupReferencePreloads])

  const [doneIds, setDoneIds] = useState<Set<string>>(() => {
    try {
      const raw = localStorage.getItem(storageKey)
      if (raw) return new Set<string>(JSON.parse(raw) as string[])
      return new Set<string>()
    } catch { return new Set<string>() }
  })
  // 绿题集合：自动下一题只认答对；doneIds 仍包含答错（列表进度用）
  const [passedIds, setPassedIds] = useState<Set<string>>(() => new Set())

  const persistDone = useCallback((ids: Set<string>) => {
    try { localStorage.setItem(storageKey, JSON.stringify([...ids])) } catch {}
  }, [storageKey])

  const markDone = useCallback((stepId: string, score: WarmupScore = 'strong', passed = true) => {
    const candidate = flatSteps.find((step) => step.id === stepId)?.candidate
    setDoneIds(prev => {
      const next = new Set(prev)
      next.add(stepId)
      persistDone(next)
      return next
    })
    if (passed) {
      setPassedIds((prev) => {
        if (prev.has(stepId)) return prev
        const next = new Set(prev)
        next.add(stepId)
        return next
      })
    }
    guidedSyncChainRef.current = guidedSyncChainRef.current.catch(() => undefined).then(async () => {
      // 只有通过才写 SM-2 进度（不会/答错不消耗新题池）；作答原文无论对错都入队。
      const clientRunId = dailyPracticeRepository.guidedClientRunId(sessionId, topicId)
      if (candidate && passed) await dailyPracticeRepository.completeAdHocItem(candidate, score, undefined, clientRunId)
      const records = getPersistableWarmupRecords()
      if (records.length === 0) return
      await dailyPracticeRepository.persistGuidedWarmup({
        localWarmupRecordId: recordStorageKey,
        topicId,
        topicTitle,
        packId: packId ?? null,
        clientRunId,
        records,
      })
      if (!packId || guidedItemIds.length === 0) return
      await dailyPracticeRepository.syncAdHocRun({
        packId,
        topicId,
        topicTitle,
        itemIds: guidedItemIds,
        records,
        clientRunKey: sessionId,
        localWarmupRecordId: recordStorageKey,
      })
    }).catch(() => undefined)
  }, [flatSteps, guidedItemIds, packId, persistDone, recordStorageKey, sessionId, topicId, topicTitle])

  const doneCount = doneIds.size
  const allDone = totalSteps > 0 && doneCount >= totalSteps
  const latestRecords = warmupStore.records
  const weakRecords = latestRecords.filter((record) => record.score === 'weak' || record.score === 'miss')
  const stableRecords = latestRecords.filter((record) => record.score === 'strong' || record.score === 'ok')
  const scoreSummary = useMemo(() => ({
    strong: latestRecords.filter((record) => record.score === 'strong').length,
    ok: latestRecords.filter((record) => record.score === 'ok').length,
    weak: latestRecords.filter((record) => record.score === 'weak').length,
    miss: latestRecords.filter((record) => record.score === 'miss').length,
  }), [latestRecords])
  const carryIntoSceneRecords = useMemo(() => {
    const candidates = stableRecords.length > 0 ? stableRecords : latestRecords
    return candidates.slice(0, 3)
  }, [latestRecords, stableRecords])
  const weakStepIds = useMemo(() => new Set(weakRecords.map((record) => record.stepId)), [weakRecords])
  const needsReviewRound = allDone && weakStepIds.size > 0 && !reviewRoundStarted && !reviewRoundFinished

  // ── Reset for re-practice ──
  const resetForRepractice = useCallback(() => {
    const nextSession = String(Date.now())
    try { localStorage.setItem(sessionStorageKey, nextSession) } catch {}
    setWarmupRunSeed(nextSession)
    setCurrentIdx(0)
    positionRestoredRef.current = false
    setDoneIds(new Set())
    setPassedIds(new Set())
    try { localStorage.removeItem(storageKey) } catch {}
    clearWarmupSession()
    setLastAssessment(null)
    setReviewRoundStarted(false)
    setReviewRoundFinished(false)
    setReviewRunNonce(0)
  }, [clearWarmupSession, sessionStorageKey, storageKey])

  const startWeakReviewRound = useCallback(() => {
    if (weakStepIds.size === 0) return
    setReviewRoundStarted(true)
    setReviewRoundFinished(false)
    setReviewRunNonce((value) => value + 1)
    setDoneIds(prev => {
      const next = new Set([...prev].filter((id) => !weakStepIds.has(id)))
      persistDone(next)
      return next
    })
    setPassedIds((prev) => new Set([...prev].filter((id) => !weakStepIds.has(id))))
    warmupStore.resetSteps([...weakStepIds])
    const firstWeakIndex = flatSteps.findIndex((step) => weakStepIds.has(step.id))
    setCurrentIdx(firstWeakIndex >= 0 ? firstWeakIndex : 0)
  }, [flatSteps, persistDone, warmupStore, weakStepIds])

  // ── AI assess when all done ──
  useEffect(() => {
    if (allDone && reviewRoundStarted && !reviewRoundFinished) {
      setReviewRoundFinished(true)
    }
  }, [allDone, reviewRoundFinished, reviewRoundStarted])

  useEffect(() => {
    if (allDone && !needsReviewRound && !assessing && !lastAssessment) {
      const records = getPersistableWarmupRecords()
      if (records.length === 0) return
      setAssessing(true)
      // 每题作答已经入队；这里只查漏补缺。记录、attempt、队列都已同步时 syncAdHocRun 会跳过。
      const finish = () => {
        const rankValues = records.map((record) => record.score === 'strong' ? 3 : record.score === 'ok' ? 2 : record.score === 'weak' ? 1 : 0).filter((rank) => rank > 0)
        const localScore = rankValues.length > 0 ? Math.round(rankValues.reduce((a, b) => a + b, 0) / rankValues.length / 3 * 100) : 0
        setLastAssessment({ score: localScore, feedback: t('practiceSession.warmupSummary.completedAssessment', { title: topicTitle, count: records.length }) })
        setAssessing(false)
      }
      void enqueueGuidedSnapshot(records).finally(finish)
    }
  }, [allDone, enqueueGuidedSnapshot, needsReviewRound, t, topicTitle, assessing, lastAssessment])

  // ── Carousel state ──
  const positionStorageKey = `guided-session:${sessionId ?? topicId}:position:${warmupRunSeed}`
  const [currentIdx, setCurrentIdx] = useState(() => {
    try {
      const raw = localStorage.getItem(positionStorageKey)
      if (!raw) return 0
      const saved = JSON.parse(raw) as { id?: string; index?: number }
      if (typeof saved.index === 'number' && saved.index >= 0) return saved.index
    } catch {
      // Ignore unreadable saved positions and start from the first question.
    }
    return 0
  })
  const positionRestoredRef = useRef(false)

  useEffect(() => {
    if (flatSteps.length === 0 || positionRestoredRef.current) return
    positionRestoredRef.current = true
    try {
      const raw = localStorage.getItem(positionStorageKey)
      if (!raw) {
        setCurrentIdx((prev) => Math.min(prev, flatSteps.length - 1))
        return
      }
      const saved = JSON.parse(raw) as { id?: string; index?: number }
      const byId = saved.id ? flatSteps.findIndex((step) => step.id === saved.id) : -1
      if (byId >= 0) {
        setCurrentIdx(byId)
        return
      }
      const fallback = typeof saved.index === 'number' ? saved.index : 0
      setCurrentIdx(Math.max(0, Math.min(flatSteps.length - 1, fallback)))
    } catch {
      setCurrentIdx(0)
    }
  }, [flatSteps, positionStorageKey])

  useEffect(() => {
    if (!positionRestoredRef.current || flatSteps.length === 0) return
    const step = flatSteps[currentIdx]
    if (!step) return
    try {
      localStorage.setItem(positionStorageKey, JSON.stringify({ id: step.id, index: currentIdx }))
    } catch {
      // Position restore is best-effort when storage is unavailable.
    }
  }, [currentIdx, flatSteps, positionStorageKey])
  const gotoPrev = useCallback(() => {
    // 用户主动回退是在回看内容，取消自动下一题及其尚未结束的倒计时。
    setAutoNextEnabled(false)
    setCurrentIdx(prev => Math.max(0, prev - 1))
  }, [])
  const gotoNext = useCallback(() => setCurrentIdx(prev => Math.min(totalSteps - 1, prev + 1)), [totalSteps])
  const hasPrev = currentIdx > 0
  const hasNext = currentIdx < totalSteps - 1
  const currentStepId = flatSteps[currentIdx]?.id
  // 与今日任务一致：答对才自动下一题。卡片已通过也算，避免进度集合被刷新清掉后开关失效。
  const currentStepPassed = currentStepId
    ? passedIds.has(currentStepId) || warmupStore.stepStates[currentStepId]?.status === 'passed'
    : false
  const [playlistOpen, setPlaylistOpen] = useState(false)
  const [autoNextEnabled, setAutoNextEnabled] = useState(false)
  const [contentIssueOpen, setContentIssueOpen] = useState(false)
  const [reportedIssueKeys, setReportedIssueKeys] = useState<Set<string>>(() => new Set())

  useEffect(() => {
    const userId = session?.user?.id
    if (!userId) {
      setReportedIssueKeys(new Set())
      return
    }
    const local = loadReportedContentIssueKeys(userId)
    setReportedIssueKeys(local)
    void getMyContentIssueReportKeys({ topicId, surface: 'practice' })
      .then((res) => {
        setReportedIssueKeys(mergeReportedContentIssueKeys(userId, res.keys || []))
      })
      .catch(() => undefined)
  }, [session?.user?.id, topicId])

  const buildPracticeIssuePayload = useCallback((issueType: ContentIssueType, userNote?: string): SubmitContentIssuePayload => {
    const current = flatSteps[currentIdx]
    const candidate = current?.candidate
    const prompt = candidate?.prompt as Record<string, unknown> | undefined
    const item = candidate?.item as Record<string, unknown> | undefined
    const expectedAnswer = String(prompt?.answer ?? prompt?.en ?? prompt?.suggestedAnswer ?? '')
    const targetText = String(candidate?.headerContent || item?.chunk || item?.vocabWord || item?.pattern || '')
    return {
      surface: 'practice',
      issueType,
      userNote,
      summary: candidate?.displayLabel || candidate?.label || current?.label,
      packId: candidate?.packId || packId,
      topicId: candidate?.topicId || topicId,
      contentKind: 'pipeline_item',
      contentId: item?.id ? String(item.id) : current?.itemId,
      // itemPath 留给真实 pipeline 路径（stepIndex.itemIndex）；promptIndex 只放 context
      itemPath: undefined,
      context: {
        stepType: candidate?.type || current?.type,
        itemId: current?.itemId,
        prompt: prompt?.zh ?? prompt?.promptZh ?? prompt?.prompt,
        expectedAnswer,
        targetText,
        requiredWords: Array.isArray((prompt as any)?.targetWords) ? (prompt as any).targetWords : undefined,
        direction: item?.direction,
        promptIndex: candidate?.promptIndex,
        en: prompt?.en,
        zh: prompt?.zh ?? prompt?.promptZh,
      },
    }
  }, [currentIdx, flatSteps, packId, topicId])

  const currentReportKey = useMemo(() => {
    const current = flatSteps[currentIdx]
    const candidate = current?.candidate
    const item = candidate?.item as Record<string, unknown> | undefined
    return buildContentIssueReportKey({
      surface: 'practice',
      topicId: candidate?.topicId || topicId,
      contentId: item?.id ? String(item.id) : current?.itemId,
      promptIndex: typeof candidate?.promptIndex === 'number' ? candidate.promptIndex : null,
    })
  }, [currentIdx, flatSteps, topicId])

  const currentIssueReported = reportedIssueKeys.has(currentReportKey)

  const handlePracticeIssueResolved = useCallback((result: SubmitContentIssueResponse) => {
    const userId = session?.user?.id
    const key = result.reportKey || currentReportKey
    if (userId && key && result.action !== 'rejected') {
      markContentIssueReported(userId, key)
      setReportedIssueKeys((prev) => {
        const next = new Set(prev)
        next.add(key)
        return next
      })
    }
    if (result.action !== 'skipped' && result.action !== 'already_reported' && !result.alreadyReported) return
    const current = flatSteps[currentIdx]
    if (!current) return
    markDone(current.id, 'ok', true)
    if (currentIdx < totalSteps - 1) {
      setCurrentIdx((prev) => Math.min(totalSteps - 1, prev + 1))
    }
  }, [currentIdx, currentReportKey, flatSteps, markDone, session?.user?.id, totalSteps])

  useEffect(() => {
    if (!autoNextEnabled || !hasNext || allDone || !currentStepPassed) return
    const timer = window.setTimeout(() => {
      setCurrentIdx((prev) => Math.min(totalSteps - 1, prev + 1))
    }, 2000)
    return () => window.clearTimeout(timer)
  }, [allDone, autoNextEnabled, currentIdx, currentStepPassed, hasNext, totalSteps])

  usePracticeDesktopHotkeys({
    enabled: !isMobile && !allDone && !needsReviewRound && totalSteps > 0,
    hasPrev,
    hasNext,
    onPrev: gotoPrev,
    onNext: gotoNext,
  })
  usePracticeDesktopAnswerFocus({
    enabled: !isMobile && !allDone && !needsReviewRound && totalSteps > 0,
    stepKey: currentStepId ? `${currentStepId}:${reviewRunNonce}` : null,
  })

  if (totalSteps === 0) {
    return (
      <div className="mx-auto flex max-w-2xl flex-col px-4 pb-24 pt-[calc(1rem+env(safe-area-inset-top,0px))]">
        <div className="mb-4 flex items-center gap-3">
          <Button variant="ghost" size="icon" onClick={onBack}><ArrowLeft className="size-5" /></Button>
          <div className="flex-1"><p className="text-xs text-muted-foreground">{t('practiceSession.warmupTitle')}</p><h1 className="text-lg font-bold text-foreground">{topicTitle}</h1></div>
        </div>
        <div className="flex flex-col items-center gap-4 py-16 text-center">
          <p className="text-muted-foreground">{t('practiceSession.noWarmupHint')}</p>
          <Button onClick={onComplete}>{t('practiceSession.startPractice')}</Button>
        </div>
      </div>
    )
  }

  if (needsReviewRound) {
    return (
      <div className="mx-auto flex max-w-2xl flex-col px-4 pb-24 pt-[calc(1rem+env(safe-area-inset-top,0px))]">
        <div className="mb-4 flex items-center gap-3">
          <Button variant="ghost" size="icon" onClick={onBack}><ArrowLeft className="size-5" /></Button>
          <div className="flex-1"><p className="text-xs text-muted-foreground">{t('practiceSession.warmupTitle')}</p><h1 className="text-lg font-bold text-foreground">{topicTitle}</h1></div>
        </div>
        <div className="flex flex-col items-center gap-4 py-10 text-center">
          <div className="flex size-12 items-center justify-center rounded-full bg-amber-500/12 text-amber-600">
            <Lightbulb className="size-6" />
          </div>
          <div className="space-y-1">
            <p className="text-base font-semibold text-foreground">{t('practiceSession.warmupSummary.needReviewTitle', { count: weakStepIds.size })}</p>
            <p className="text-sm leading-6 text-muted-foreground">{t('practiceSession.warmupSummary.needReviewDesc')}</p>
          </div>
          <div className="w-full max-w-sm space-y-2 rounded-xl border bg-card p-3 text-left">
            {weakRecords.slice(0, 5).map((record) => (
              <div key={record.stepId} className="flex items-start gap-2 rounded-lg bg-muted/45 px-3 py-2">
                <Badge variant={record.score === 'miss' ? 'destructive' : 'secondary'} className="mt-0.5 shrink-0 text-[10px]">
                  {record.score}
                </Badge>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-xs font-medium text-foreground">{record.zh}</p>
                  <p className="truncate text-[11px] text-muted-foreground">{record.answer}</p>
                </div>
              </div>
            ))}
            {weakRecords.length > 5 && (
              <p className="px-1 text-[11px] text-muted-foreground">{t('practiceSession.warmupSummary.moreInReview', { count: weakRecords.length - 5 })}</p>
            )}
          </div>
          <div className="flex w-full max-w-sm gap-3">
            <Button variant="outline" className="flex-1" onClick={resetForRepractice}>{t('practiceSession.warmupSummary.retryAll')}</Button>
            <Button className="flex-1" onClick={startWeakReviewRound}>{t('practiceSession.warmupSummary.startWrongReview')}</Button>
          </div>
        </div>
      </div>
    )
  }

  if (allDone) {
    return (
      <div className="mx-auto flex max-w-2xl flex-col px-4 pb-24 pt-[calc(1rem+env(safe-area-inset-top,0px))]">
        <div className="mb-4 flex items-center gap-3">
          <Button variant="ghost" size="icon" onClick={onBack}><ArrowLeft className="size-5" /></Button>
          <div className="flex-1"><p className="text-xs text-muted-foreground">{t('practiceSession.warmupTitle')}</p><h1 className="text-lg font-bold text-foreground">{topicTitle}</h1></div>
        </div>
        <div className="space-y-4 py-4">
          <div className="rounded-xl bg-primary/[0.06] p-4">
            <div className="flex items-start gap-3">
              <div className="flex size-11 shrink-0 items-center justify-center rounded-full bg-green-500/12 text-green-600">
                <CheckCircle2 className="size-5" />
              </div>
              <div className="min-w-0 flex-1">
                <p className="text-base font-semibold text-foreground">{t('practiceSession.warmupSummary.title')}</p>
                <p className="mt-1 text-sm leading-6 text-muted-foreground">
                  {t('practiceSession.warmupSummary.desc')}
                </p>
              </div>
            </div>
            <div className="mt-4 grid grid-cols-3 gap-2">
              <WarmupSummaryMetric label={t('practiceSession.warmupSummary.metricDone')} value={`${doneCount}/${totalSteps}`} />
              <WarmupSummaryMetric label={t('practiceSession.warmupSummary.metricSteady')} value={`${scoreSummary.strong + scoreSummary.ok}`} />
              <WarmupSummaryMetric label={t('practiceSession.warmupSummary.metricWeak')} value={`${scoreSummary.weak + scoreSummary.miss}`} />
            </div>
          </div>

          {assessing ? (
            <div className="flex items-center justify-center gap-2 rounded-xl border bg-card px-4 py-3 text-sm text-muted-foreground">
              <Loader2 className="size-4 animate-spin" /> {t('practiceSession.warmupSummary.assessing')}
            </div>
          ) : lastAssessment ? (
            <div className="rounded-xl border bg-card px-4 py-3 text-left space-y-2">
              <div className="flex items-center gap-2">
                <Badge variant={lastAssessment.score >= 80 ? 'default' : 'secondary'} className="text-sm px-2">
                  {t('practiceSession.warmupSummary.scorePoints', { score: lastAssessment.score })}
                </Badge>
                <span className="text-xs text-muted-foreground">{t('practiceSession.warmupSummary.overall')}</span>
              </div>
              <p className="text-sm text-foreground">{lastAssessment.feedback}</p>
            </div>
          ) : null}

          {carryIntoSceneRecords.length > 0 && (
            <div className="rounded-xl border bg-card p-4">
              <div className="mb-3 flex items-center gap-2">
                <BookOpen className="size-4 text-primary" />
                <p className="text-sm font-semibold text-foreground">{t('practiceSession.warmupSummary.keepInMind')}</p>
              </div>
              <div className="space-y-2">
                {carryIntoSceneRecords.map((record) => (
                  <WarmupRecordRow key={record.stepId} record={record} />
                ))}
              </div>
            </div>
          )}

          {weakRecords.length > 0 ? (
            <div className="rounded-xl border border-amber-500/25 bg-amber-500/[0.06] p-4">
              <div className="mb-3 flex items-center gap-2">
                <Lightbulb className="size-4 text-amber-600" />
                <p className="text-sm font-semibold text-foreground">{t('practiceSession.warmupSummary.stillWeak')}</p>
              </div>
              <div className="space-y-2">
                {weakRecords.slice(0, 3).map((record) => (
                  <WarmupRecordRow key={record.stepId} record={record} tone="weak" />
                ))}
                {weakRecords.length > 3 && (
                  <p className="px-1 text-[11px] text-muted-foreground">{t('practiceSession.warmupSummary.moreWeakItems', { count: weakRecords.length - 3 })}</p>
                )}
              </div>
            </div>
          ) : (
            <div className="rounded-xl border bg-card px-4 py-3 text-sm leading-6 text-muted-foreground">
              {t('practiceSession.warmupSummary.noWeakItems')}
            </div>
          )}

          <div className="grid gap-2">
            {weakStepIds.size > 0 && (
              <Button className="min-h-11" onClick={startWeakReviewRound}>
                {t('practiceSession.warmupSummary.practiceWeakOnly')}
              </Button>
            )}
            <Button variant="outline" className="min-h-11" onClick={resetForRepractice}>
              {t('practiceSession.warmupSummary.retryAll')}
            </Button>
            <Button variant="ghost" className="min-h-10 text-muted-foreground" onClick={onBack}>
              {t('practiceSession.warmupSummary.backToPrep')}
            </Button>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden pt-[calc(1rem+env(safe-area-inset-top,0px))]">
      {/* Header */}
      <div data-keyboard-practice-header className="mb-4 grid shrink-0 grid-cols-[minmax(0,1fr)_2.25rem] items-start gap-3 px-4">
        <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 gap-y-2">
          <p className="min-w-0 truncate text-xs text-muted-foreground">{t('practiceSession.warmupTitle')} · {currentIdx + 1}/{totalSteps}</p>
          <div className="flex h-8 shrink-0 items-center gap-1">
            <div className="flex h-8 items-center gap-1.5 rounded-full bg-muted/50 px-2 text-[11px] font-medium text-muted-foreground">
              <span>{t('todayTask.autoNext')}</span>
              <Switch
                checked={autoNextEnabled}
                onCheckedChange={setAutoNextEnabled}
                disabled={totalSteps <= 1}
                className="origin-right scale-90"
                aria-label={t('todayTask.autoNext')}
              />
            </div>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="size-8 shrink-0"
              onClick={() => setContentIssueOpen(true)}
              disabled={currentIssueReported}
              aria-label={currentIssueReported
                ? t('contentIssue.reportedHint', { defaultValue: '已提交纠错' })
                : t('contentIssue.title', { defaultValue: '内容纠错' })}
              title={currentIssueReported
                ? t('contentIssue.reportedHint', { defaultValue: '已提交纠错' })
                : t('contentIssue.title', { defaultValue: '内容纠错' })}
            >
              <Siren className="size-4" />
            </Button>
          </div>
          <h1 data-keyboard-practice-title className="col-span-2 line-clamp-2 break-words text-lg font-bold leading-snug text-foreground">{topicTitle}</h1>
          <p data-keyboard-practice-title className="col-span-2 line-clamp-2 break-words text-xs text-muted-foreground/70">{flatSteps[currentIdx]?.label ?? ''}</p>
        </div>
        <Button variant="ghost" size="icon" onClick={onBack} className="size-8"><ChevronDown className="size-5" /></Button>
      </div>
      <Progress data-keyboard-practice-progress value={((currentIdx + 1) / totalSteps) * 100} className="mb-4 h-1.5 shrink-0 px-4" />

      {/* Current card — scrollable */}
      <div className="min-h-0 min-w-0 flex-1 overscroll-contain overflow-x-hidden overflow-y-auto px-4 pb-4">
        {currentIssueReported && (
          <div className="mb-3 flex items-center gap-2 rounded-lg bg-muted/50 px-3 py-2 text-xs text-muted-foreground">
            <Siren className="size-3.5 shrink-0 opacity-50" />
            <span>{t('contentIssue.reportedLocked', { defaultValue: '本题已报错处理，仅可查看' })}</span>
          </div>
        )}
        <div
          key={`${flatSteps[currentIdx]?.id}:${reviewRunNonce}`}
          className={cn(currentIssueReported && 'pointer-events-none select-none opacity-80')}
        >
          {flatSteps[currentIdx]?.render() ?? null}
        </div>
      </div>

      {/* Bottom nav — fixed at bottom like LearningInsightDialog */}
      <div data-keyboard-practice-footer className={cn('flex shrink-0 items-center justify-between gap-3 border-t border-border/60 bg-muted/10 px-4 py-3', (isIOS() || isAndroid()) && 'pb-safe')}>
        <Button variant="ghost" size="sm" onClick={gotoPrev} disabled={!hasPrev} className="gap-1 border-0 bg-primary/10 text-primary shadow-none hover:bg-primary/16 hover:text-primary">
          <ChevronLeft className="size-4" /> {t('insight.prev')}
        </Button>
        <span className="text-xs text-muted-foreground">
          {currentIdx + 1} / {totalSteps}
        </span>
        <div className="flex items-center gap-1.5">
          <Button variant="ghost" size="sm" onClick={gotoNext} disabled={!hasNext} className="gap-1 border-0 bg-primary/10 text-primary shadow-none hover:bg-primary/16 hover:text-primary">
            {t('insight.next')} <ChevronRight className="size-4" />
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            onClick={(event) => {
              event.currentTarget.blur()
              setPlaylistOpen(true)
            }}
            title={t('practiceSession.warmupSummary.list')}
          >
            <ListMusic className="size-4" />
          </Button>
        </div>
      </div>

      {/* 题目列表：移动 Drawer / 桌面 Dialog */}
      {(() => {
        const playlistInner = (
          <ScrollArea className={cn('min-h-0 min-w-0 max-w-full flex-1 overflow-x-hidden px-4 pb-8 pt-2', isMobile && (isIOS() || isAndroid()) && 'pb-safe')}>
            <div className="w-full max-w-full min-w-0 space-y-1 overflow-hidden">
              {flatSteps.map((step, i) => {
                const isDone = doneIds.has(step.id)
                const isCurrent = i === currentIdx
                const isPassiveStep = step.type === 'sentence_decomposition'
                const score = warmupStore.stepStates[step.id]?.score
                const statusLabel = getWarmupStepStatusLabel({ isPassiveStep, score, isDone, t })
                return (
                  <button
                    key={step.id}
                    type="button"
                    onClick={() => { setCurrentIdx(i); setPlaylistOpen(false) }}
                    className={cn(
                      'grid w-full max-w-full min-w-0 grid-cols-[1.25rem_minmax(0,1fr)_auto] items-center gap-2.5 overflow-hidden rounded-lg px-2.5 py-2 text-left text-sm transition-colors',
                      isCurrent ? 'bg-primary/10 text-primary' : 'hover:bg-muted',
                    )}
                  >
                    <span className={cn(
                      'flex size-5 shrink-0 items-center justify-center rounded-full text-[10px] font-medium',
                      isCurrent ? 'bg-primary/15 text-primary' : 'bg-muted text-muted-foreground',
                    )}>
                      {isPassiveStep ? <BookOpen className="size-3" /> : i + 1}
                    </span>
                    <span className="line-clamp-2 min-w-0 max-w-full overflow-hidden break-all leading-5 [overflow-wrap:anywhere]">
                      {step.label}
                    </span>
                    <span className={cn(
                      'max-w-[4.5rem] shrink-0 truncate rounded-full px-2 py-0.5 text-[10px] font-medium',
                      isPassiveStep
                        ? 'bg-muted text-muted-foreground'
                        : score === 'strong'
                          ? 'bg-primary/10 text-primary'
                          : score === 'ok'
                            ? 'bg-primary/10 text-primary/80'
                            : score === 'weak'
                              ? 'bg-amber-500/10 text-amber-700 dark:text-amber-300'
                              : score === 'miss'
                                ? 'bg-destructive/10 text-destructive'
                                : isDone
                                  ? 'bg-muted text-muted-foreground'
                                  : 'bg-muted/60 text-muted-foreground',
                    )}>
                      {statusLabel}
                    </span>
                  </button>
                )
              })}
            </div>
          </ScrollArea>
        )

        if (isMobile) {
          return (
            <Drawer open={playlistOpen} onOpenChange={setPlaylistOpen}>
              <DrawerContent showHandle={false} className="h-[80dvh] w-full max-w-full overflow-hidden rounded-t-2xl !z-[10001]" overlayClassName="!z-[10001]">
                <div className="flex min-w-0 items-center justify-between gap-3 px-5 pb-2 pt-3">
                  <DrawerTitle className="min-w-0 truncate text-lg">{t('todayTask.questionList')}</DrawerTitle>
                  <button
                    type="button"
                    onClick={() => setPlaylistOpen(false)}
                    className="flex size-8 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground transition-colors hover:bg-muted/80 hover:text-foreground"
                  >
                    <ChevronDown className="size-5" />
                  </button>
                </div>
                {playlistInner}
              </DrawerContent>
            </Drawer>
          )
        }

        return (
          <Dialog open={playlistOpen} onOpenChange={setPlaylistOpen}>
            <DialogContent
              overlayClassName="!z-[10001]"
              className="!z-[10001] flex h-[min(80vh,720px)] max-w-lg flex-col gap-0 overflow-hidden p-0 sm:rounded-2xl"
            >
              <div className="relative z-10 flex shrink-0 items-center justify-between gap-3 border-b border-border/60 bg-background px-5 py-3 pr-14">
                <DialogTitle className="min-w-0 truncate text-lg">{t('todayTask.questionList')}</DialogTitle>
              </div>
              {playlistInner}
            </DialogContent>
          </Dialog>
        )
      })()}

      <ContentIssueDialog
        open={contentIssueOpen}
        onOpenChange={setContentIssueOpen}
        surface="practice"
        buildPayload={buildPracticeIssuePayload}
        onResolved={handlePracticeIssueResolved}
      />
    </div>
  )
}

function WarmupSummaryMetric({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg bg-background/70 px-3 py-2 text-center">
      <p className="text-[11px] text-muted-foreground">{label}</p>
      <p className="mt-0.5 text-sm font-semibold text-foreground">{value}</p>
    </div>
  )
}

function WarmupRecordRow({
  record,
  tone = 'default',
}: {
  record: WarmupRecordEntry
  tone?: 'default' | 'weak'
}) {
  const { t } = useTranslation()
  const score = record.score ?? (record.passed ? 'ok' : 'miss')
  const scoreLabel: Record<WarmupScore, string> = {
    strong: t('practiceSession.warmupStatus.strong'),
    ok: t('practiceSession.warmupStatus.ok'),
    weak: t('practiceSession.warmupStatus.weak'),
    miss: t('practiceSession.warmupStatus.miss'),
  }
  const title = record.groupTitle || record.answer || record.zh
  const subtitle = record.groupTitle ? record.answer || record.zh : record.zh

  return (
    <div className={cn(
      'flex items-start gap-2 rounded-lg px-3 py-2 text-left',
      tone === 'weak' ? 'bg-background/70' : 'bg-muted/45',
    )}>
      <Badge
        variant={score === 'miss' ? 'destructive' : score === 'weak' ? 'secondary' : 'outline'}
        className="mt-0.5 shrink-0 text-[10px]"
      >
        {scoreLabel[score]}
      </Badge>
      <div className="min-w-0 flex-1">
        <p className="truncate text-xs font-medium text-foreground">{title}</p>
        {subtitle && subtitle !== title && (
          <p className="mt-0.5 truncate text-[11px] text-muted-foreground">{subtitle}</p>
        )}
      </div>
    </div>
  )
}
