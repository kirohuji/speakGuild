import { useState, useCallback, useEffect, useMemo, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { Lightbulb, Eye, Loader2, CheckCircle2, Repeat2, Play } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Separator } from '@/components/ui/separator'
import { cn } from '@/lib/cn'
import { practiceAiApi, type DrillDirection } from '../api/english-practice-api'
import { useWarmupSessionStore, type WarmupScore } from '@/stores/warmup-session.store'
import type { TodayCardAttempt } from '@/stores/today-practice.store'
import { PracticeAnswerInput } from './practice-answer-input'
import { useCachedImage } from '@/hooks/use-cached-image'
import { useCachedAudio } from '@/hooks/use-cached-audio'
import { useIsMobile } from '@/hooks/use-mobile'
import { usePracticeToggleHintHotkey } from '../lib/use-practice-desktop-hotkeys'

type DrillStatus = 'idle' | 'judging' | 'passed' | 'failed'
type HintLevel = 'none' | 'hint' | 'answer'

interface ChunkOutputDrillCardProps {
  chunk: { text: string; meaning?: string; description?: string | null }
  items: { zh?: string; en?: string; answer?: string; hint?: string; imageUrl?: string; audioUrl?: string; audioAssetId?: string }[]
  stepId: string
  stepType?: 'chunk_substitution' | 'vocab_sentence_building'
  requiredWords?: string[]
  groupTitle?: string
  direction?: DrillDirection
  kind?: 'chunk' | 'word'
  onComplete?: (itemIndex: number, passed: boolean, score: WarmupScore) => void
  onAttempt?: (attempt: TodayCardAttempt) => void
  /** @deprecated V2.5.1 retry 允许「我还是不会」；仅非 Today 场景保留。 */
  disableSkip?: boolean
  /** 只读回顾模式：传入已保存的练习数�?*/
  reviewData?: {
    userAnswer: string
    passed: boolean
    feedback: string
    correction?: string
    audioUrl?: string | null
    skipped?: boolean
  } | null
}

/** 在文本中高亮目标�?句块 */
function highlightChunk(text: string, target: string) {
  if (!target) return text
  const idx = text.toLowerCase().indexOf(target.toLowerCase())
  if (idx < 0) return text
  const before = text.slice(0, idx)
  const match = text.slice(idx, idx + target.length)
  const after = text.slice(idx + target.length)
  return <>{before}<mark className="rounded bg-primary/20 px-0.5 text-primary font-semibold">{match}</mark>{after}</>
}

function scoreFromHint(passed: boolean, hintLevel: HintLevel): WarmupScore {
  if (!passed) return 'miss'
  if (hintLevel === 'answer') return 'weak'
  if (hintLevel === 'hint') return 'ok'
  return 'strong'
}

function hintLevelValue(hintLevel: HintLevel): 0 | 1 | 2 | 3 {
  if (hintLevel === 'answer') return 3
  if (hintLevel === 'hint') return 1
  return 0
}

/** Chunk 输出热身卡片 �?渐进式提�?+ 高亮教学 */
export function ChunkOutputDrillCard({
  chunk,
  items,
  stepId,
  stepType = 'chunk_substitution',
  groupTitle,
  direction = 'zh_to_en',
  kind = 'chunk',
  onComplete,
  onAttempt,
  disableSkip,
  reviewData,
  requiredWords,
}: ChunkOutputDrillCardProps) {
  // ── 只读回顾模式：走完全相同的渲染路径，仅初始化状态 + 禁用交互 ──
  const isReview = !!reviewData
  const { t } = useTranslation()
  const isMobile = useIsMobile()

  const store = useWarmupSessionStore()
  const saved = isReview ? undefined : store.stepStates[stepId]
  const [currentIdx, setCurrentIdx] = useState(0)
  const [userInput, setUserInput] = useState(isReview ? (reviewData?.userAnswer ?? '') : (saved?.userAnswer ?? ''))
  const [status, setStatus] = useState<DrillStatus>(isReview ? (reviewData?.passed ? 'passed' : 'failed') : (saved?.status ?? 'idle'))
  const [skipped, setSkipped] = useState(isReview ? false : (saved?.skipped ?? false))
  const [feedback, setFeedback] = useState(isReview ? (reviewData?.feedback ?? '') : (saved?.feedback ?? ''))
  const [correction, setCorrection] = useState(isReview ? (reviewData?.correction ?? '') : (saved?.correction ?? ''))
  const [hintLevel, setHintLevel] = useState<HintLevel>(isReview ? 'answer' : (saved?.hintLevel ?? 'none'))
  const [audioUrl, setAudioUrl] = useState<string | null>(isReview ? (reviewData?.audioUrl ?? null) : (saved?.audioUrl ?? null))
  const rehearsalRef = useRef(false)

  const toggleHint = useCallback(() => {
    if (isReview || status === 'judging' || status === 'passed' || skipped) return
    setHintLevel((prev) => (prev === 'none' ? 'hint' : 'none'))
  }, [isReview, skipped, status])
  usePracticeToggleHintHotkey(!isReview && !isMobile, toggleHint)

  const current = items[currentIdx]
  const { resolvedUrl: cachedImageUrl } = useCachedImage(current.imageUrl)
  const exerciseAudio = useCachedAudio()
  const totalItems = items.length
  const isZhToEn = direction === 'zh_to_en'
  const looksEnglish = (text?: string) => /[A-Za-z]/.test(text ?? '')
  const isLegacyEnToZhItem = !isZhToEn && !current.en && looksEnglish(current.answer) && Boolean(current.zh)
  const promptText = isZhToEn
    ? (current.zh ?? current.en ?? '')
    : (current.en ?? (isLegacyEnToZhItem ? current.answer : current.zh) ?? current.answer ?? '')
  const expectedAnswer = isZhToEn
    ? (current.answer ?? '')
    : (current.en ? (current.answer ?? current.zh ?? '') : (isLegacyEnToZhItem ? current.zh ?? '' : current.answer ?? current.zh ?? ''))
  const typeLabel = stepType === 'vocab_sentence_building'
    ? t('todayTask.vocabSentenceBuilding')
    : kind === 'word'
      ? t('todayTask.wordSubstitution')
      : t('todayTask.chunkSubstitution')
  const displayFeedback = isReview && !reviewData?.passed
    ? (reviewData.skipped ? t('practiceSession.warmupDrill.skippedHint') : t('practiceSession.tryAgain'))
    : feedback

  // ── 教学提示（优先使用题目配置的 hint�?──
  const teachingHint = useMemo(() => {
    if (current?.hint) return current.hint
    if (!chunk.text || !chunk.meaning) return null
    if (kind === 'word') return t('practiceSession.warmupDrill.wordHint', { word: chunk.text, meaning: chunk.meaning })
    return t('practiceSession.warmupDrill.chunkHint', { chunk: chunk.text, meaning: chunk.meaning })
  }, [current?.hint, chunk.text, chunk.meaning, kind, t])

  const skip = useCallback(() => {
    if (!current || status === 'judging' || status === 'passed') return
    const correctionText = expectedAnswer || ''
    setStatus('failed')
    setSkipped(true)
    setHintLevel('answer')
    setFeedback(t('practiceSession.warmupDrill.skippedHint'))
    setCorrection(correctionText)
    onComplete?.(currentIdx, false, 'miss')
    store.recordStep(stepId, { userAnswer: userInput.trim(), audioUrl, passed: false, feedback: t('practiceSession.warmupDrill.skippedHint'), correction: correctionText, hintLevel: 'answer', score: 'miss', skipped: true })
    store.recordEntry({ stepId, stepType, zh: promptText, answer: correctionText, userAnswer: userInput.trim(), audioUrl, passed: false, feedback: t('practiceSession.warmupDrill.skippedHint'), groupTitle, displayLabel: typeLabel, score: 'miss', usedHintLevel: 3, correction: correctionText, skipped: true })
    onAttempt?.({ stepId, outcome: 'dontKnow', assistance: hintLevel === 'none' ? 'none' : 'hint', purpose: rehearsalRef.current ? 'rehearsal' : 'scheduled' })
  }, [current, currentIdx, expectedAnswer, groupTitle, hintLevel, onAttempt, onComplete, promptText, status, stepId, stepType, store, t, typeLabel, userInput])

  const retryCurrent = useCallback(() => {
    if (isReview || status === 'judging') return
    setUserInput('')
    setStatus('idle')
    setSkipped(false)
    setFeedback('')
    setCorrection('')
    setHintLevel('none')
    setAudioUrl(null)
    store.resetSteps([stepId])
    rehearsalRef.current = true
  }, [isReview, status, stepId, store])

  // ── 提交判断 ──
  const submit = useCallback(async () => {
    if (!userInput.trim() || !current || status === 'judging') return
    setStatus('judging')
    setFeedback('')
    try {
      const judgement = await practiceAiApi.judgeWarmupTurn({
        stepType,
        direction,
        prompt: promptText,
        expectedAnswer,
        userAnswer: userInput.trim(),
        targetText: isZhToEn ? chunk.text : undefined,
        targetMeaning: chunk.meaning,
        requiredWords: isZhToEn ? requiredWords : undefined,
      })
      const score = judgement.passed && hintLevel !== 'none' ? scoreFromHint(judgement.passed, hintLevel) : judgement.score
      if (judgement.passed) {
        setStatus('passed')
        setFeedback(judgement.feedback || t('practiceSession.warmupDrill.correct'))
        setHintLevel('answer') // 自动显示答案
        onComplete?.(currentIdx, true, score)
        store.recordStep(stepId, { userAnswer: userInput.trim(), audioUrl, passed: true, feedback: judgement.feedback || t('practiceSession.warmupDrill.correct'), hintLevel, score })
        store.recordEntry({ stepId, stepType, zh: promptText, answer: expectedAnswer, userAnswer: userInput.trim(), audioUrl, passed: true, feedback: judgement.feedback || t('practiceSession.warmupDrill.correct'), groupTitle, displayLabel: typeLabel, score, usedHintLevel: hintLevelValue(hintLevel) })
        onAttempt?.({ stepId, outcome: 'correct', assistance: hintLevel === 'none' ? 'none' : 'hint', purpose: rehearsalRef.current ? 'rehearsal' : 'scheduled' })
      } else {
        setStatus('failed')
        setFeedback(judgement.feedback || t('practiceSession.tryAgain'))
        setCorrection(judgement.correction || expectedAnswer || '')
        onComplete?.(currentIdx, false, judgement.score)
        store.recordStep(stepId, { userAnswer: userInput.trim(), audioUrl, passed: false, feedback: judgement.feedback || t('practiceSession.tryAgain'), correction: judgement.correction || expectedAnswer || '', hintLevel, score: judgement.score })
        store.recordEntry({ stepId, stepType, zh: promptText, answer: expectedAnswer, userAnswer: userInput.trim(), audioUrl, passed: false, feedback: judgement.feedback || t('practiceSession.tryAgain'), groupTitle, displayLabel: typeLabel, score: judgement.score, usedHintLevel: hintLevelValue(hintLevel), correction: judgement.correction || expectedAnswer || '' })
        onAttempt?.({ stepId, outcome: 'incorrect', assistance: hintLevel === 'none' ? 'none' : 'hint', purpose: rehearsalRef.current ? 'rehearsal' : 'scheduled' })
      }
    } catch (err: any) {
      setStatus('idle')
      setCorrection('')
      setFeedback(err?.message || t('practiceSession.warmupDrill.feedbackUnavailable'))
    }
  }, [userInput, current, status, currentIdx, isZhToEn, onAttempt, onComplete, stepId, stepType, store, groupTitle, hintLevel, direction, promptText, expectedAnswer, chunk.text, chunk.meaning, requiredWords, typeLabel, t])


  if (!current) return null

  const promptLabel = isZhToEn ? t('practiceSession.warmupDrill.sayInEnglish') : t('practiceSession.warmupDrill.sayInChinese')
  const displayText = promptText
  const answerVisible = status === 'passed' || skipped || hintLevel === 'answer'
  const hintPanelOpen = answerVisible || hintLevel === 'hint'
  const hintButtonLabel = answerVisible
    ? t('practiceSession.warmupDrill.hideAnswer')
    : hintLevel === 'hint'
      ? t('practiceSession.warmupDrill.hideHint')
      : t('practiceSession.warmupDrill.hint')

  return (
    <div className="space-y-2.5">
      {/* Header */}
      <div className="flex items-center gap-2">
        <Badge variant="secondary" className="gap-1 text-[10px]">
          <Repeat2 className="size-3" />
          {typeLabel}
        </Badge>
        {/* {groupTitle && <Badge variant="outline" className="text-[10px]">{groupTitle}</Badge>} */}
        <span className="ml-auto text-[10px] text-muted-foreground">{currentIdx + 1}/{totalItems}</span>
      </div>

      {/* Chunk display — highlighted target */}
      {kind === 'word' && (
      <div className="flex items-baseline gap-2 rounded-lg bg-gradient-to-br from-primary/8 to-primary/3 px-3 py-2.5">
        {/* <p className="text-xs text-muted-foreground">{kind === 'word' ? '必须使用这个词汇' : '必须使用这个句块'}</p> */}
        <p className="text-base font-bold text-primary">{chunk.text}</p>
        {chunk.meaning && (
          <p className="text-xs text-muted-foreground">{chunk.meaning}</p>
        )}
      </div>
      )}

      {/* Item image */}
      {cachedImageUrl && (
        <div className="overflow-hidden rounded-lg">
          <img
            src={cachedImageUrl}
            alt={t('practiceSession.warmupDrill.questionImage')}
            className="w-full h-41 object-cover bg-muted/10"
            loading="lazy"
          />
        </div>
      )}

      {/* Task prompt */}
      <div className="rounded-lg bg-muted/20 px-3 py-2.5">
        <p className="text-xs text-muted-foreground">{promptLabel}</p>
        <div className="mt-0.5 flex items-start gap-2">
          <p className="min-w-0 flex-1 text-base font-semibold text-foreground">{displayText}</p>
          {(current.audioUrl || current.audioAssetId) && (
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              className="size-8 shrink-0 rounded-full"
              title={t('practiceSession.warmupDrill.playAudio')}
              onClick={() => exerciseAudio.play(current.audioUrl, current.audioAssetId, 'warmup_audio')}
            >
              <Play className="size-3.5" />
            </Button>
          )}
        </div>
        {/* {isZhToEn && (
          <p className="mt-1 text-[11px] text-muted-foreground">
            重点不是背参考答案，而是把上面的固定表达套进新句子里�?
          </p>
        )} */}
      </div>

      {/* Progressive hints */}
      {!isReview && (
      <div className="space-y-2">
        <div className="flex items-center justify-between rounded-full bg-muted/35 px-2 py-1.5">
          <Button
            size="sm"
            variant="ghost"
            className="h-8 gap-1.5 rounded-full px-3 text-xs"
            onClick={toggleHint}
            disabled={status === 'judging' || status === 'passed'}
            title={!isMobile ? 'Alt+T' : undefined}
          >
            <Lightbulb className="size-3.5" />
            {hintButtonLabel}
            {!isMobile && <span className="text-[10px] text-muted-foreground">Alt+T</span>}
          </Button>
          {!disableSkip && !skipped && (
          <button
            type="button"
            onClick={skip}
            disabled={status === 'judging' || status === 'passed'}
            className="rounded-full px-3 py-1.5 text-[11px] text-muted-foreground disabled:pointer-events-none disabled:opacity-45"
          >
            {t('practiceSession.warmupDrill.dontKnow')}
          </button>
          )}
        </div>

        {/* Hint panel */}
        {hintPanelOpen && (
          <div className="space-y-2 rounded-lg border-0 bg-secondary px-3 py-2.5">
            {/* Teaching hint */}
            {teachingHint && (
              <p className="text-[11px] text-foreground/80">{teachingHint}</p>
            )}
            {/* Full answer with highlight */}
            {answerVisible && current.answer && (
              <>
                {teachingHint && <Separator className="opacity-50" />}
                <div>
                  <p className="text-[10px] text-muted-foreground mb-1">{t('practiceSession.warmupDrill.referenceAnswer')}</p>
                  <p className="text-sm font-medium text-foreground">
                    {highlightChunk(current.answer, chunk.text)}
                  </p>
                  {promptText && <p className="mt-0.5 text-[11px] text-muted-foreground">{promptText}</p>}
                </div>
              </>
            )}
          </div>
        )}
      </div>
      )}

      {/* 回顾模式：直接展示参考答�?*/}
      {isReview && current.answer && (
        <div className="rounded-lg border-0 bg-muted/30 px-3 py-2.5">
          <p className="text-[10px] text-muted-foreground mb-1">{t('practiceSession.warmupDrill.referenceAnswer')}</p>
          <p className="text-sm font-medium text-foreground">
            {highlightChunk(current.answer, chunk.text)}
          </p>
        </div>
      )}

      {/* Input area �?persist on success; 回顾模式 disabled */}
      <PracticeAnswerInput
        value={userInput}
        onChange={(nextValue) => { if (status !== 'passed' && !skipped) { setUserInput(nextValue); setStatus('idle'); setFeedback('') } }}
        placeholder={isZhToEn ? t('practiceSession.warmupDrill.inputPlaceholderEn', { chunk: chunk.text }) : t('practiceSession.warmupDrill.inputPlaceholderZh')}
        disabled={isReview || skipped || status === 'judging' || status === 'passed'}
        onEnter={isReview ? undefined : submit}
        onAudioChange={isReview ? undefined : setAudioUrl}
        recordedAudioUrl={audioUrl}
        readOnly={isReview}
        lang={isZhToEn ? 'en-US' : 'zh-CN'}
      />

      {/* 回顾模式：录音回放按�?*/}
      {/* Feedback */}
      {feedback && (
        <div className={cn('rounded-lg px-3 py-2', status === 'passed' ? 'bg-green-500/10' : 'bg-amber-500/10')}>
          <div className="flex items-center gap-1.5">
            {status === 'passed' ? <CheckCircle2 className="size-3.5 text-green-500" /> : null}
            <p className="text-xs font-medium">{status === 'passed' ? t('practiceSession.warmupDrill.correct') : status === 'idle' ? '本次未判定' : t('practiceSession.tryAgain')}</p>
          </div>
          <p className="mt-1 text-[11px] text-muted-foreground">{displayFeedback}</p>
          {correction && (status === 'passed' || skipped || isReview) && (
            <p className="mt-1 text-[11px] text-blue-600 dark:text-blue-400">{highlightChunk(correction, chunk.text)}</p>
          )}
        </div>
      )}
      {status === 'failed' && (
        <p className="text-center text-[11px] text-muted-foreground">{t('practiceSession.warmupDrill.failedHint')}</p>
      )}

      {/* Submit �?回顾模式隐藏 */}
      {!isReview && (
      <div className="space-y-2">
        {status === 'passed' ? (
          <Button className="min-h-9 w-full gap-1.5 rounded-xl border-0 bg-foreground/10 text-foreground shadow-none hover:bg-foreground/15 hover:text-foreground" size="sm" variant="ghost" onClick={retryCurrent}>
            <Repeat2 className="size-3.5" />
            {t('practiceSession.warmupDrill.retryCurrent')}
          </Button>
        ) : (
          <Button
            className="min-h-11 w-full rounded-xl"
            onClick={submit}
            disabled={status === 'judging' || !userInput.trim() || skipped}
          >
            {status === 'judging' ? <Loader2 className="mr-1.5 size-4 animate-spin" /> : null}
            {status === 'judging' ? t('practiceSession.warmupDrill.judging') : t('practiceSession.submit')}
          </Button>
        )}
      </div>
      )}
    </div>
  )
}
