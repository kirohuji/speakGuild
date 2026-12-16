import { useState, useCallback, useEffect, useMemo, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { Lightbulb, Eye, Loader2, CheckCircle2, Braces, Repeat2, Play } from 'lucide-react'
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

interface PatternDrillCardProps {
  pattern: string
  patternMeaning?: string
  items: { zh?: string; en?: string; answer?: string; hint?: string; imageUrl?: string; audioUrl?: string; audioAssetId?: string }[]
  stepId: string
  groupTitle?: string
  direction?: DrillDirection
  onComplete?: (itemIndex: number, passed: boolean, score: WarmupScore) => void
  onAttempt?: (attempt: TodayCardAttempt) => void
  /** 重练轮次隐藏「我不会」按钮 */
  disableSkip?: boolean
  /** Dialog 已提供题型标签时，隐藏内�?header badge */
  hideHeader?: boolean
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

/** 高亮答案中的句型 key words */
function highlightPattern(text: string, pattern: string) {
  // Extract key words from pattern like "I'd like to [verb]..." �?highlight "I'd like to"
  const keyWords = pattern.replace(/\[.*?\]/g, '').replace(/\.{3}/g, '').trim()
  if (!keyWords || keyWords.length < 2) return text
  const idx = text.toLowerCase().indexOf(keyWords.toLowerCase())
  if (idx < 0) return text
  const before = text.slice(0, idx)
  const match = text.slice(idx, idx + keyWords.length)
  const after = text.slice(idx + keyWords.length)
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

/** 句型操练卡片：渐进式提示 + 句型高亮 */
export function PatternDrillCard({
  pattern,
  patternMeaning,
  items,
  stepId,
  groupTitle,
  direction = 'zh_to_en',
  onComplete,
  onAttempt,
  disableSkip,
  hideHeader = false,
  reviewData,
}: PatternDrillCardProps) {
  // ── 只读回顾模式：走完全相同的渲染路�?──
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

  const teachingHint = useMemo(() => {
    if (current?.hint) return current.hint
    if (!pattern || !patternMeaning) return null
    return t('practiceSession.warmupDrill.patternHint', { pattern, meaning: patternMeaning })
  }, [current?.hint, pattern, patternMeaning, t])

  const skip = useCallback(() => {
    if (!current || status === 'judging' || status === 'passed' || skipped) return
    const correctionText = expectedAnswer || ''
    setStatus('failed')
    setSkipped(true)
    setHintLevel('answer')
    setFeedback(t('practiceSession.warmupDrill.skippedHint'))
    setCorrection(correctionText)
    onComplete?.(currentIdx, false, 'miss')
    store.recordStep(stepId, { userAnswer: userInput.trim(), audioUrl, passed: false, feedback: t('practiceSession.warmupDrill.skippedHint'), correction: correctionText, hintLevel: 'answer', score: 'miss', skipped: true })
    store.recordEntry({ stepId, stepType: 'pattern_drill', zh: promptText, answer: correctionText, userAnswer: userInput.trim(), audioUrl, passed: false, feedback: t('practiceSession.warmupDrill.skippedHint'), groupTitle, displayLabel: t('todayTask.patternDrill'), score: 'miss', usedHintLevel: 3, correction: correctionText, skipped: true })
    onAttempt?.({ stepId, outcome: 'dontKnow', assistance: hintLevel === 'none' ? 'none' : 'hint', purpose: rehearsalRef.current ? 'rehearsal' : 'scheduled' })
  }, [current, currentIdx, expectedAnswer, groupTitle, hintLevel, onAttempt, onComplete, promptText, skipped, status, stepId, store, t, userInput])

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

  const submit = useCallback(async () => {
    if (!userInput.trim() || !current || status === 'judging' || skipped) return
    setStatus('judging')
    setFeedback('')
    try {
      const judgement = await practiceAiApi.judgeWarmupTurn({
        stepType: 'pattern_drill',
        direction,
        prompt: promptText,
        expectedAnswer,
        userAnswer: userInput.trim(),
        targetText: pattern,
        targetMeaning: patternMeaning,
      })
      const score = judgement.passed && hintLevel !== 'none' ? scoreFromHint(judgement.passed, hintLevel) : judgement.score
      if (judgement.passed) {
        setStatus('passed')
        setFeedback(judgement.feedback || t('practiceSession.warmupDrill.correct'))
        setHintLevel('answer')
        onComplete?.(currentIdx, true, score)
        store.recordStep(stepId, { userAnswer: userInput.trim(), audioUrl, passed: true, feedback: judgement.feedback || t('practiceSession.warmupDrill.correct'), hintLevel, score })
        store.recordEntry({ stepId, stepType: 'pattern_drill', zh: promptText, answer: expectedAnswer, userAnswer: userInput.trim(), audioUrl, passed: true, feedback: judgement.feedback || t('practiceSession.warmupDrill.correct'), groupTitle, displayLabel: t('todayTask.patternDrill'), score, usedHintLevel: hintLevelValue(hintLevel) })
        onAttempt?.({ stepId, outcome: 'correct', assistance: hintLevel === 'none' ? 'none' : 'hint', purpose: rehearsalRef.current ? 'rehearsal' : 'scheduled' })
      } else {
        setStatus('failed')
        setFeedback(judgement.feedback || t('practiceSession.tryAgain'))
        setCorrection(judgement.correction || expectedAnswer || '')
        onComplete?.(currentIdx, false, judgement.score)
        store.recordStep(stepId, { userAnswer: userInput.trim(), audioUrl, passed: false, feedback: judgement.feedback || t('practiceSession.tryAgain'), correction: judgement.correction || expectedAnswer || '', hintLevel, score: judgement.score })
        store.recordEntry({ stepId, stepType: 'pattern_drill', zh: promptText, answer: expectedAnswer, userAnswer: userInput.trim(), audioUrl, passed: false, feedback: judgement.feedback || t('practiceSession.tryAgain'), groupTitle, displayLabel: t('todayTask.patternDrill'), score: judgement.score, usedHintLevel: hintLevelValue(hintLevel), correction: judgement.correction || expectedAnswer || '' })
        onAttempt?.({ stepId, outcome: 'incorrect', assistance: hintLevel === 'none' ? 'none' : 'hint', purpose: rehearsalRef.current ? 'rehearsal' : 'scheduled' })
      }
    } catch (err: any) {
      setStatus('idle')
      setCorrection('')
      setFeedback(err?.message || t('practiceSession.warmupDrill.feedbackUnavailable'))
    }
  }, [userInput, current, status, currentIdx, pattern, onAttempt, onComplete, stepId, store, groupTitle, hintLevel, direction, promptText, expectedAnswer, patternMeaning, skipped, t])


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
  const displayFeedback = isReview && !reviewData?.passed
    ? (reviewData.skipped ? t('practiceSession.warmupDrill.skippedHint') : t('practiceSession.tryAgain'))
    : feedback

  return (
    <div className="space-y-2.5">
      {/* Header */}
      {!hideHeader && (
      <div className="flex items-center gap-2">
        <Badge variant="secondary" className="text-[10px] gap-1">
          <Braces className="size-3" />{t('todayTask.patternDrill')}
        </Badge>
        {/* {groupTitle && <Badge variant="outline" className="text-[10px]">{groupTitle}</Badge>} */}
        <span className="ml-auto text-[10px] text-muted-foreground">{currentIdx + 1}/{totalItems}</span>
      </div>
      )}

      {/* Pattern display */}
      <div className="rounded-lg bg-gradient-to-br from-violet-500/8 to-violet-500/3 px-1 py-2.5">
        <p className="text-xs text-muted-foreground">{t('practiceSession.warmupDrill.corePattern')}</p>
        <p className="mt-0.5 font-mono text-base font-bold text-violet-600 dark:text-violet-400">{pattern}</p>
        {patternMeaning && <p className="mt-0.5 text-xs text-muted-foreground">{patternMeaning}</p>}
      </div>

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

        {hintPanelOpen && (
          <div className="space-y-2 rounded-lg border-0 bg-secondary px-3 py-2.5">
            {teachingHint && (
              <p className="text-[11px] text-foreground/80">{teachingHint}</p>
            )}
            {answerVisible && current.answer && (
              <>
                {teachingHint && <Separator className="opacity-50" />}
                <div>
                  <p className="text-[10px] text-muted-foreground mb-1">{t('practiceSession.warmupDrill.referenceAnswer')}</p>
                  <p className="text-sm font-medium text-foreground">{highlightPattern(current.answer, pattern)}</p>
                  {current.zh && <p className="mt-0.5 text-[11px] text-muted-foreground">{current.zh}</p>}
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
          <p className="text-sm font-medium text-foreground">{highlightPattern(current.answer, pattern)}</p>
        </div>
      )}

      {/* Input area �?persist on success; 回顾模式 disabled */}
      <PracticeAnswerInput
        value={userInput}
        onChange={(nextValue) => { if (status !== 'passed' && !skipped) { setUserInput(nextValue); setStatus('idle'); setFeedback('') } }}
        placeholder={isZhToEn ? t('practiceSession.warmupDrill.inputPlaceholderEn', { chunk: pattern }) : t('practiceSession.warmupDrill.inputPlaceholderZh')}
        disabled={isReview || skipped || status === 'judging' || status === 'passed'}
        onEnter={isReview ? undefined : submit}
        onAudioChange={isReview ? undefined : setAudioUrl}
        recordedAudioUrl={audioUrl}
        readOnly={isReview}
        lang={isZhToEn ? 'en-US' : 'zh-CN'}
      />

      {/* 回顾模式：录音回�?*/}
      {/* Feedback */}
      {feedback && (
        <div className={cn('rounded-lg px-3 py-2', status === 'passed' ? 'bg-green-500/10' : 'bg-amber-500/10')}>
          <div className="flex items-center gap-1.5">
            {status === 'passed' ? <CheckCircle2 className="size-3.5 text-green-500" /> : null}
            <p className="text-xs font-medium">{status === 'passed' ? t('practiceSession.warmupDrill.correct') : status === 'idle' ? '本次未判定' : t('practiceSession.tryAgain')}</p>
          </div>
          <p className="mt-1 text-[11px] text-muted-foreground">{displayFeedback}</p>
          {correction && (status === 'passed' || skipped || isReview) && <p className="mt-1 text-[11px] text-blue-600 dark:text-blue-400">{highlightPattern(correction, pattern)}</p>}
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
