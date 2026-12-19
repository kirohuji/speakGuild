import { resolveLocalRecording, saveUserRecording } from '@/lib/offline/user-recordings'
import { useRecordingPlaybackUrl } from '@/hooks/use-recording-playback-url'
import { RecordingAudio } from '@/components/common/recording-audio'
import { AudioLineWaveform } from '@/components/common/audio-line-waveform'
import { scoreDecompositionRecording, wordTone, type PronunciationScoreResult } from '@/lib/local-pronunciation/score-recording'
import { cn } from '@/lib/cn'
import { useState, useCallback, useRef, useMemo, useEffect } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronLeft, ChevronRight, Mic, Square, Play, Pause, Repeat2, Split } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Progress } from '@/components/ui/progress'
import { startBestNativeVoiceInput, type NativeVoiceInputSession } from '@/lib/native/vn-voice-input'
import { useWarmupSessionStore, type WarmupScore } from '@/stores/warmup-session.store'
import type { TodayCardAttempt } from '@/stores/today-practice.store'
import { useCachedAudio } from '@/hooks/use-cached-audio'

function parseLevelAudios(raw?: string | Record<number, string> | null): Record<number, string> | null {
  if (!raw) return null
  if (typeof raw === 'object') return raw
  try {
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    return parsed as Record<number, string>
  } catch {
    return null
  }
}

function toAudioMap(source?: Record<number, string> | null) {
  if (!source) return new Map<number, { audioUrl: string }>()
  return new Map(Object.entries(source).map(([key, value]) => [Number(key), { audioUrl: value }]))
}

interface DecompositionLevel {
  level: number
  label: string
  en: string
  zh: string
  highlight?: string
  hint?: string
  audioUrl?: string
  audioAssetId?: string
}

interface SentenceDecompositionCardProps {
  title: string
  levels: DecompositionLevel[]
  stepId: string
  onComplete?: (passed: boolean, score: WarmupScore) => void
  onAttempt?: (attempt: TodayCardAttempt) => void
  /** Dialog 已提供题型标签时，隐藏内部 header badge */
  hideHeader?: boolean
  /** 只读回顾模式 */
  reviewData?: {
    /** 每级的录音 URL，JSON 序列化的 Record<levelIndex, audioUrl> */
    levelAudios?: Record<number, string> | null
  } | null
}

/** 长句拆解 — 从简单句逐级扩展到复杂长句 */
export function SentenceDecompositionCard({
  title,
  levels,
  stepId,
  onComplete,
  onAttempt,
  hideHeader = false,
  reviewData,
}: SentenceDecompositionCardProps) {
  const { t } = useTranslation()
  const store = useWarmupSessionStore()
  const saved = store.stepStates[stepId]
  const savedRecord = store.records.find((record) => record.stepId === stepId)
  const completed = saved?.status === 'passed'
  // 已完成或外部回顾：只读，并直接落到全部句子总览。重练后 store 会清掉 completed，不再从旧记录回填。
  const isReview = !!reviewData || completed
  const restoredAudios = useMemo(() => {
    if (!reviewData && !completed) return new Map<number, { audioUrl: string }>()
    const source = reviewData?.levelAudios
      ?? savedRecord?.levelAudios
      ?? parseLevelAudios(saved?.userAnswer)
      ?? parseLevelAudios(savedRecord?.userAnswer)
    return toAudioMap(source)
  }, [completed, reviewData, saved?.userAnswer, savedRecord])

  const totalLevels = levels.length
  const [currentIdx, setCurrentIdx] = useState(() => (isReview ? levels.length : 0))

  const current = levels[currentIdx]
  const exerciseAudio = useCachedAudio()
  const overviewAudioRefs = useRef(new Map<number, HTMLAudioElement>())
  const [overviewPlayingIdx, setOverviewPlayingIdx] = useState<number | null>(null)
  const previous = currentIdx > 0 ? levels[currentIdx - 1] : null
  const isDone = currentIdx >= totalLevels
  const isFirst = currentIdx === 0
  const isLast = currentIdx === totalLevels - 1

  // ── 录音 & 回放（每级独立，暂不需要转写识别）──
  const [recordingStatus, setRecordingStatus] = useState<'idle' | 'recording' | 'saving'>('idle')
  const [recordingError, setRecordingError] = useState('')
  const [recordingElapsed, setRecordingElapsed] = useState(0)
  const [levelRecordings, setLevelRecordings] = useState<Map<number, { audioUrl: string }>>(() => restoredAudios)
  const [levelScores, setLevelScores] = useState<Map<number, PronunciationScoreResult>>(new Map())
  const [scoreHint, setScoreHint] = useState('')
  const [scoring, setScoring] = useState(false)
  const [playbackTime, setPlaybackTime] = useState(0)
  const [isPlaying, setIsPlaying] = useState(false)
  const nativeSessionRef = useRef<NativeVoiceInputSession | null>(null)
  const mediaRecorderRef = useRef<MediaRecorder | null>(null)
  const chunksRef = useRef<Blob[]>([])
  const streamRef = useRef<MediaStream | null>(null)
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const audioRef = useRef<HTMLAudioElement | null>(null)
  const levelRecordingsRef = useRef(levelRecordings)
  const rehearsalRef = useRef(false)

  const stopLevelPlayback = useCallback(() => {
    audioRef.current?.pause()
    setIsPlaying(false)
    exerciseAudio.stop()
  }, [exerciseAudio.stop])

  const pauseOverviewAudios = useCallback((exceptIdx?: number) => {
    overviewAudioRefs.current.forEach((audio, idx) => {
      if (idx !== exceptIdx) audio.pause()
    })
    if (exceptIdx === undefined) {
      exerciseAudio.stop()
      setOverviewPlayingIdx(null)
    }
  }, [exerciseAudio.stop])

  const toggleOverviewPlay = useCallback((idx: number) => {
    const audio = overviewAudioRefs.current.get(idx)
    if (!audio) return
    if (audio.paused) {
      exerciseAudio.stop()
      pauseOverviewAudios(idx)
      audio.play().catch(() => {})
      setOverviewPlayingIdx(idx)
    } else {
      audio.pause()
      setOverviewPlayingIdx(null)
    }
  }, [exerciseAudio.stop, pauseOverviewAudios])

  const togglePlay = useCallback(() => {
    const audio = audioRef.current
    if (!audio) return
    if (audio.paused) {
      exerciseAudio.stop()
      audio.play().catch(() => {})
      setIsPlaying(true)
    } else {
      audio.pause()
      setIsPlaying(false)
    }
  }, [exerciseAudio.stop])

  const advance = useCallback(() => {
    if (currentIdx < totalLevels - 1) {
      setCurrentIdx(prev => prev + 1)
    } else {
      setCurrentIdx(totalLevels)
      // 保存记录到 warmup store（levels 数据存入 correction 字段）
      if (!isReview) {
        const finalSentence = levels[totalLevels - 1].en
        const levelAudioObj: Record<number, string> = {}
        levelRecordings.forEach((v, k) => { levelAudioObj[k] = v.audioUrl })
        const levelsData = JSON.stringify(levels)
        store.recordStep(stepId, { userAnswer: JSON.stringify(levelAudioObj), passed: true, feedback: '', score: 'strong', correction: levelsData })
        store.recordEntry({ stepId, stepType: 'sentence_decomposition', zh: title, answer: finalSentence, userAnswer: JSON.stringify(levelAudioObj), passed: true, feedback: '', displayLabel: t('todayTask.sentenceDecomposition'), score: 'strong', correction: levelsData, levelAudios: levelAudioObj })
        onComplete?.(true, 'strong')
        onAttempt?.({ stepId, outcome: 'correct', assistance: 'none', purpose: rehearsalRef.current ? 'rehearsal' : 'scheduled' })
        return
      }
      onComplete?.(true, 'strong')
      onAttempt?.({ stepId, outcome: 'correct', assistance: 'none', purpose: rehearsalRef.current ? 'rehearsal' : 'scheduled' })
    }
  }, [currentIdx, totalLevels, onAttempt, onComplete, isReview, store, stepId, title, levels, levelRecordings, t])

  const goBack = useCallback(() => {
    if (currentIdx > 0) {
      setCurrentIdx(prev => prev - 1)
    }
  }, [currentIdx])

  const saveLevelRecording = useCallback((levelIndex: number, audioUrl: string) => {
    setLevelRecordings((prev) => {
      const previous = prev.get(levelIndex)?.audioUrl
      if (previous && previous !== audioUrl) URL.revokeObjectURL(previous)
      const next = new Map(prev)
      next.set(levelIndex, { audioUrl })
      return next
    })
    setLevelScores((prev) => {
      if (!prev.has(levelIndex)) return prev
      const next = new Map(prev)
      next.delete(levelIndex)
      return next
    })
  }, [])

  const scoreSavedRecording = useCallback(async (levelIndex: number, audioUrl: string, sentence: string) => {
    setScoring(true)
    setScoreHint('')
    try {
      const playable = await resolveLocalRecording(audioUrl)
      const outcome = await scoreDecompositionRecording(playable, sentence)
      if (outcome.status === 'scored') {
        setLevelScores((prev) => new Map(prev).set(levelIndex, outcome.result))
        return
      }
      if (outcome.reason === 'model_missing') setScoreHint(t('practiceSession.decomp.modelMissing'))
      else if (outcome.reason === 'target_failed') setScoreHint(t('practiceSession.decomp.targetFailed'))
      else setScoreHint(t('practiceSession.decomp.scoreFailed'))
    } catch {
      setScoreHint('')
    } finally {
      setScoring(false)
    }
  }, [t])

  const cleanupRecording = useCallback(() => {
    nativeSessionRef.current?.cancel().catch(() => undefined)
    nativeSessionRef.current = null
    streamRef.current?.getTracks().forEach((t) => t.stop())
    streamRef.current = null
    mediaRecorderRef.current = null
    if (timerRef.current) { clearInterval(timerRef.current); timerRef.current = null }
  }, [])

  const retryCurrent = useCallback(() => {
    if (reviewData || recordingStatus !== 'idle') return
    cleanupRecording()
    store.resetSteps([stepId])
    pauseOverviewAudios()
    setLevelRecordings(new Map())
    setLevelScores(new Map())
    setScoreHint('')
    setCurrentIdx(0)
    setRecordingError('')
    setRecordingElapsed(0)
    rehearsalRef.current = true
  }, [cleanupRecording, pauseOverviewAudios, recordingStatus, reviewData, stepId, store])

  useEffect(() => {
    levelRecordingsRef.current = levelRecordings
  }, [levelRecordings])

  // 会话 hydrate 可能晚于首屏：若本题其实已完成且用户还停在第 1 级，落到总览。
  useEffect(() => {
    if (!isReview) return
    setCurrentIdx((idx) => (idx === 0 ? totalLevels : idx))
    if (restoredAudios.size > 0) {
      setLevelRecordings((prev) => (prev.size > 0 ? prev : restoredAudios))
    }
  }, [isReview, restoredAudios, totalLevels])

  useEffect(() => () => {
    cleanupRecording()
    levelRecordingsRef.current.forEach((recording) => URL.revokeObjectURL(recording.audioUrl))
  }, [cleanupRecording])

  const startRecording = useCallback(async () => {
    if (recordingStatus !== 'idle') return
    cleanupRecording()
    if (audioRef.current) { audioRef.current.pause(); setIsPlaying(false) }
    setRecordingElapsed(0)

    try {
      // 原生录音（仅取音频 blob，不用 speech 识别）
      const nativeSession = await startBestNativeVoiceInput({
        language: 'en-US',
        useNativeSpeechRecognition: false,
      })
      if (nativeSession) {
        nativeSessionRef.current = nativeSession
        setRecordingStatus('recording')
        const startedAt = Date.now()
        timerRef.current = setInterval(() => setRecordingElapsed(Date.now() - startedAt), 200)
        return
      }

      const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      streamRef.current = stream
      const mimeType = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4']
        .find((m) => MediaRecorder.isTypeSupported(m)) ?? ''
      const mr = new MediaRecorder(stream, mimeType ? { mimeType } : undefined)
      chunksRef.current = []

      mr.ondataavailable = (e) => { if (e.data.size > 0) chunksRef.current.push(e.data) }
      mr.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop())
        streamRef.current = null
        if (timerRef.current) { clearInterval(timerRef.current); timerRef.current = null }
        const blob = new Blob(chunksRef.current, { type: mr.mimeType || mimeType || 'audio/webm' })
        setRecordingStatus('saving')
        try {
          const saved = await saveUserRecording(blob)
          saveLevelRecording(currentIdx, saved)
          setRecordingError('')
          void scoreSavedRecording(currentIdx, saved, levels[currentIdx]?.en ?? '')
        }
        catch { setRecordingError(t('recording.saveFailed')) }
        finally { setRecordingStatus('idle') }
      }

      mediaRecorderRef.current = mr
      mr.start(200)
      setRecordingStatus('recording')
      const startedAt = Date.now()
      timerRef.current = setInterval(() => setRecordingElapsed(Date.now() - startedAt), 200)
    } catch {
      setRecordingStatus('idle')
    }
  }, [recordingStatus, cleanupRecording, currentIdx, levels, saveLevelRecording, scoreSavedRecording, t])

  const stopRecording = useCallback(() => {
    const ns = nativeSessionRef.current
    if (ns) {
      nativeSessionRef.current = null
      // 原生录音：speech 类型无音频 blob，跳过；audio 类型获取 blob 保存
      if (ns.kind !== 'speech') {
        setRecordingStatus('saving')
        ns.stop().then(async result => {
          const saved = await saveUserRecording(result.blob, result.filename)
          saveLevelRecording(currentIdx, saved)
          setRecordingError('')
          void scoreSavedRecording(currentIdx, saved, levels[currentIdx]?.en ?? '')
        }).catch(() => setRecordingError(t('recording.saveFailed'))).finally(() => setRecordingStatus('idle'))
      }
      return
    }
    if (mediaRecorderRef.current?.state === 'recording') {
      mediaRecorderRef.current.stop()
      mediaRecorderRef.current = null
    }
  }, [currentIdx, levels, saveLevelRecording, scoreSavedRecording, t])

  // 切级后播放按钮要回到未播放；上一句录音不能带到下一级。
  useEffect(() => {
    stopLevelPlayback()
    setPlaybackTime(0)
    setScoreHint('')
  }, [currentIdx, stopLevelPlayback])

  const formatElapsed = (ms: number) => {
    const s = Math.floor(ms / 1000)
    return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`
  }

  // 切换 level 时加载该级的录音（回顾模式优先用 reviewData）
  const displayAudioReference = (isReview ? restoredAudios : levelRecordings).get(currentIdx)?.audioUrl
    ?? levelRecordings.get(currentIdx)?.audioUrl
    ?? null

  const displayAudioUrl = useRecordingPlaybackUrl(displayAudioReference)

  const doneLevelAudios = restoredAudios.size > 0 ? restoredAudios : levelRecordings

  const header = !hideHeader ? (
    <div className="flex items-center gap-2">
      <Badge variant="secondary" className="gap-1 border-0 text-[10px] shadow-none">
        <Split className="size-3" />
        {t('practiceSession.sentenceDecomposition')}
      </Badge>
      <Badge variant="outline" className="border-0 bg-muted/50 text-[10px] shadow-none">{title}</Badge>
      <span className="ml-auto text-[10px] text-muted-foreground">
        {isDone ? totalLevels : current?.level}/{totalLevels}
      </span>
    </div>
  ) : null

  // 全部完成
  if (isDone) {
    return (
      <div className="space-y-2.5">
        {header}
        <Progress value={100} className="h-1" />
        <div className="space-y-2">
          {levels.map((level, idx) => {
            const audioUrl = doneLevelAudios.get(idx)?.audioUrl ?? null
            const playing = overviewPlayingIdx === idx
            return (
              <div key={`${level.level}-${idx}`} className="rounded-lg bg-muted/20 px-3 py-2.5">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-[10px] font-medium text-muted-foreground">
                      第 {level.level} 级 · {level.label}
                    </p>
                    <p className="mt-0.5 text-sm font-medium leading-relaxed text-foreground">{level.en}</p>
                    <p className="mt-0.5 text-[11px] text-muted-foreground">{level.zh}</p>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    {(level.audioUrl || level.audioAssetId) && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        className="size-8 rounded-full"
                        title={t('practiceSession.warmupDrill.playAudio')}
                        onClick={() => {
                          pauseOverviewAudios()
                          void exerciseAudio.play(level.audioUrl, level.audioAssetId, 'warmup_audio')
                        }}
                      >
                        <Play className="size-3.5" />
                      </Button>
                    )}
                    {audioUrl && (
                      <button
                        type="button"
                        onClick={() => toggleOverviewPlay(idx)}
                        aria-label={playing ? t('vnSettings.pausePlayback') : t('vnSettings.playbackRecording')}
                        title={playing ? t('vnSettings.pausePlayback') : t('vnSettings.playbackRecording')}
                        className="flex size-8 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground transition-colors hover:bg-primary/10 hover:text-primary"
                      >
                        {playing ? <Pause className="size-3.5" /> : <Play className="size-3.5 ml-0.5" />}
                      </button>
                    )}
                  </div>
                </div>
                {audioUrl && (
                  // biome-ignore lint/a11y/useMediaCaption: short self-recording replay
                  <RecordingAudio
                    ref={(node) => {
                      if (node) overviewAudioRefs.current.set(idx, node)
                      else overviewAudioRefs.current.delete(idx)
                    }}
                    src={audioUrl}
                    preload="metadata"
                    className="hidden"
                    onEnded={() => setOverviewPlayingIdx((current) => (current === idx ? null : current))}
                    onPause={() => setOverviewPlayingIdx((current) => (current === idx ? null : current))}
                    onPlay={() => {
                      exerciseAudio.stop()
                      pauseOverviewAudios(idx)
                      setOverviewPlayingIdx(idx)
                    }}
                  />
                )}
              </div>
            )
          })}
        </div>
        {!reviewData && (
          <Button className="min-h-9 w-full gap-1.5 rounded-xl border-0 bg-foreground/10 text-foreground shadow-none hover:bg-foreground/15 hover:text-foreground" size="sm" variant="ghost" onClick={retryCurrent}>
            <Repeat2 className="size-3.5" />
            {t('practiceSession.warmupDrill.retryCurrent')}
          </Button>
        )}
      </div>
    )
  }

  if (!current) return null

  // 构建上一级展示文字（高亮当前新增部分）
  const renderPreviousLine = previous ? (
    <div className="rounded-lg bg-muted/20 px-3 py-2.5">
      <p className="text-[10px] text-muted-foreground mb-0.5">{t('practiceSession.previousLevel')}</p>
      <p className="text-sm text-foreground/60">{previous.en}</p>
      <p className="text-[11px] text-muted-foreground/60 mt-0.5">{previous.zh}</p>
    </div>
  ) : null

  // 构建本级展示文字（高亮部分用 primary 色标记）
  const currentScore = levelScores.get(currentIdx)
  const renderCurrentLine = () => {
    if (currentScore?.words.length) {
      return (
        <p className="text-base font-semibold leading-relaxed text-foreground">
          {currentScore.words.map((word, index) => (
            <span
              key={`${word.text}-${index}`}
              className={cn(
                'mr-1',
                wordTone(word) === 'high' && 'text-emerald-600',
                wordTone(word) === 'mid' && 'text-amber-600',
                wordTone(word) === 'low' && 'text-red-500',
              )}
            >
              {word.text}
            </span>
          ))}
        </p>
      )
    }
    if (!current.highlight) {
      return <p className="text-base font-semibold text-foreground">{current.en}</p>
    }
    // 在句子中标记 highlight 部分
    const idx = current.en.toLowerCase().indexOf(current.highlight.toLowerCase())
    if (idx < 0) return <p className="text-base font-semibold text-foreground">{current.en}</p>
    const before = current.en.slice(0, idx)
    const match = current.en.slice(idx, idx + current.highlight.length)
    const after = current.en.slice(idx + current.highlight.length)
    return (
      <p className="text-base font-semibold text-foreground">
        {before}
        <span className="rounded bg-primary/15 px-0.5 text-primary font-bold">{match}</span>
        {after}
      </p>
    )
  }

  return (
    <div className="space-y-2.5">
      {header}

      {/* Progress */}
      <Progress value={(current.level / totalLevels) * 100} className="h-1" />

      {/* 当前层级标签 */}
      <p className="text-xs font-medium text-foreground/70">
        {t('practiceSession.currentLevel', { n: current.level, label: current.label })}
      </p>

      {/* 上一级 */}
      {renderPreviousLine}

      {/* 本级 — 高亮新增 */}
      <div className="rounded-lg bg-primary/[0.04] px-3 py-2.5">
        <div className="flex items-start gap-2">
          <div className="min-w-0 flex-1">
            {renderCurrentLine()}
            {displayAudioUrl && recordingStatus === 'idle' && (
              <AudioLineWaveform
                audioUrl={displayAudioUrl}
                currentTime={playbackTime}
                markers={currentScore?.words.map((word) => ({ start: word.start, end: word.end, tone: wordTone(word), text: word.text }))}
              />
            )}
          </div>
          {(current.audioUrl || current.audioAssetId) && (
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              className="size-8 shrink-0 rounded-full"
              title={t('practiceSession.warmupDrill.playAudio')}
              onClick={() => {
                audioRef.current?.pause()
                setIsPlaying(false)
                void exerciseAudio.play(current.audioUrl, current.audioAssetId, 'warmup_audio')
              }}
            >
              <Play className="size-3.5" />
            </Button>
          )}
        </div>
        <p className="mt-1.5 text-sm text-muted-foreground">{current.zh}</p>
        {current.hint && (
          <p className="mt-1 text-[11px] text-primary/70">{current.hint}</p>
        )}
      </div>

      {/* ── 录音 & 回放（回顾模式只显示回放）── */}
      <div className="flex items-center gap-2">
        {!isReview && recordingStatus === 'idle' && (
          <Button
            variant="ghost"
            size="sm"
            onClick={startRecording}
            className="gap-1.5 rounded-full border-0 bg-muted/75 text-muted-foreground shadow-none hover:bg-muted hover:text-foreground"
          >
            <Mic className="size-3.5" />
            {displayAudioUrl ? t('practiceSession.decomp.reRecord') : t('practiceSession.decomp.record')}
          </Button>
        )}
        {!isReview && recordingStatus === 'recording' && (
          <>
            <Button
              variant="destructive"
              size="sm"
              onClick={stopRecording}
              className="gap-1.5 rounded-full"
            >
              <Square className="size-3.5 fill-current" />
              {t('practiceSession.decomp.stop')}
            </Button>
            <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <span className="size-1.5 animate-pulse rounded-full bg-red-500" />
              {formatElapsed(recordingElapsed)}
            </span>
          </>
        )}
        {displayAudioUrl && recordingStatus === 'idle' && (
          <>
            <button
              type="button"
              onClick={togglePlay}
              aria-label={isPlaying ? t('vnSettings.pausePlayback') : t('vnSettings.playbackRecording')}
              title={isPlaying ? t('vnSettings.pausePlayback') : t('vnSettings.playbackRecording')}
              className="flex size-8 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground transition-colors hover:bg-primary/10 hover:text-primary"
            >
              {isPlaying ? <Pause className="size-3.5" /> : <Play className="size-3.5 ml-0.5" />}
            </button>
            {/* biome-ignore lint/a11y/useMediaCaption: short self-recording replay */}
            <audio
              ref={audioRef}
              src={displayAudioUrl}
              onEnded={() => { setIsPlaying(false); setPlaybackTime(0) }}
              onPause={() => setIsPlaying(false)}
              onPlay={() => setIsPlaying(true)}
              onTimeUpdate={(event) => setPlaybackTime(event.currentTarget.currentTime)}
              preload="auto"
            />
            <span className="text-[11px] text-muted-foreground">{isReview ? t('practiceSession.warmupDrill.audioPlayback') : ''}</span>
          </>
        )}
      </div>
      {currentScore && (
        <p className="text-xs text-muted-foreground">
          {t('practiceSession.decomp.sentenceScore', { score: Math.round(currentScore.prob * 100) })}
        </p>
      )}
      {recordingError && <p role="alert" className="text-xs text-destructive">{recordingError}</p>}
      {recordingStatus === 'saving' && <p className="text-xs text-muted-foreground">{t('recording.saving')}</p>}
      {scoring && <p className="text-xs text-muted-foreground">{t('practiceSession.decomp.scoring')}</p>}
      {scoreHint && <p className="text-xs text-muted-foreground">{scoreHint}</p>}
      {/* Navigation: 上一级 / 下一级 */}
      <div className="flex gap-2">
        <Button
          size="default"
          variant="ghost"
          className="min-h-11 flex-1 gap-1.5 border-0 bg-primary/10 text-sm text-primary shadow-none hover:bg-primary/16 hover:text-primary"
          onClick={goBack}
          disabled={isFirst}
        >
          <ChevronLeft className="size-4" />
          {t('practiceSession.decomp.previousLevel')}
        </Button>
        <Button
          size="default"
          variant="ghost"
          className="min-h-11 flex-1 gap-1.5 border-0 bg-primary/10 text-sm text-primary shadow-none hover:bg-primary/16 hover:text-primary"
          onClick={advance}
          disabled={recordingStatus !== 'idle'}
        >
          {isLast ? t('practiceSession.decomp.complete') : t('practiceSession.decomp.nextLevel')}
          <ChevronRight className="size-4" />
        </Button>
      </div>
    </div>
  )
}
