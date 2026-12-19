import { resolveLocalRecording, saveUserRecording } from '@/lib/offline/user-recordings'
import { useRecordingPlaybackUrl } from '@/hooks/use-recording-playback-url'
import { getFileAssetContentUrl, parseFileAssetContentUrl, parseFileAssetReference } from '@/lib/file-asset-reference'
import { RecordingAudio } from '@/components/common/recording-audio'
import { AudioLineWaveform } from '@/components/common/audio-line-waveform'
import { scoreDecompositionRecording, wordTone, type PronunciationScoreResult, type PronunciationWordResult } from '@/lib/local-pronunciation/score-recording'
import { cn } from '@/lib/cn'
import { useState, useCallback, useRef, useMemo, useEffect, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronLeft, ChevronRight, Mic, Square, Play, Pause, Repeat2, Split } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Progress } from '@/components/ui/progress'
import { startBestNativeVoiceInput, type NativeVoiceInputSession } from '@/lib/native/vn-voice-input'
import { useWarmupSessionStore, type DecompositionProgress, type WarmupScore } from '@/stores/warmup-session.store'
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

function toScoreMap(source?: Record<number, PronunciationScoreResult> | null) {
  if (!source) return new Map<number, PronunciationScoreResult>()
  return new Map(Object.entries(source).map(([key, value]) => [Number(key), value]))
}

function toAudioRecord(source: Map<number, { audioUrl: string }>) {
  const next: Record<number, string> = {}
  source.forEach((value, key) => { next[key] = value.audioUrl })
  return next
}

function toScoreRecord(source: Map<number, PronunciationScoreResult>) {
  const next: Record<number, PronunciationScoreResult> = {}
  source.forEach((value, key) => { next[key] = value })
  return next
}

/** Admin recordings are stored as asset:// and redirect to COS without CORS. */
function adminWaveformDecodeUrl(audioUrl: string) {
  const reference = parseFileAssetContentUrl(audioUrl) ?? parseFileAssetReference(audioUrl)
  if (!reference) return audioUrl
  const url = new URL(getFileAssetContentUrl(reference.assetId, reference.suffix), 'http://manyu.local')
  url.searchParams.set('inline', '1')
  return url.toString()
}

function DecompositionRecordedWaveform({
  audioReference,
  currentTime = 0,
  playing = false,
  audioRef,
  words,
}: {
  audioReference?: string | null
  currentTime?: number
  playing?: boolean
  audioRef?: RefObject<HTMLAudioElement | null>
  words?: PronunciationWordResult[]
}) {
  const playbackUrl = useRecordingPlaybackUrl(audioReference)
  const audioUrl = playbackUrl ? adminWaveformDecodeUrl(playbackUrl) : ''
  if (!audioUrl) return null
  return (
    <AudioLineWaveform
      audioUrl={audioUrl}
      currentTime={currentTime}
      playing={playing}
      audioRef={audioRef}
      markers={words?.map((word) => ({ start: word.start, end: word.end, tone: wordTone(word), text: word.text }))}
    />
  )
}

function restoreSentenceWordForms(sentence: string, words: PronunciationWordResult[]) {
  let cursor = 0
  return words.map((word) => {
    const needle = word.text.replace(/[^A-Za-z0-9']+/g, '')
    if (!needle) return word
    const slice = sentence.slice(cursor)
    const index = slice.toLowerCase().indexOf(needle.toLowerCase())
    if (index < 0) return word
    const start = cursor + index
    let end = start + needle.length
    while (end < sentence.length && /[^A-Za-z0-9'\s]/.test(sentence[end] ?? '')) end += 1
    cursor = end
    return { ...word, text: sentence.slice(start, end) }
  })
}

function wordScanProgress(word: PronunciationWordResult, time: number) {
  if (!(time > 0) || time <= word.start) return 0
  const end = Math.max(word.end, word.start + 0.04)
  if (time >= end) return 1
  return (time - word.start) / (end - word.start)
}

function toneTextClass(tone: ReturnType<typeof wordTone>) {
  if (tone === 'high') return 'text-emerald-600'
  if (tone === 'mid') return 'text-amber-600'
  return 'text-red-500'
}

function ScoredSentence({
  sentence,
  words,
  playbackTime,
  scanning,
  className,
}: {
  sentence: string
  words?: PronunciationWordResult[]
  playbackTime: number
  scanning: boolean
  className?: string
}) {
  if (!words?.length) {
    return <p className={className}>{sentence}</p>
  }
  const displayWords = restoreSentenceWordForms(sentence, words)
  return (
    <p className={className}>
      {displayWords.map((word, index) => {
        const tone = wordTone(word)
        const colorClass = toneTextClass(tone)
        const progress = scanning ? wordScanProgress(word, playbackTime) : 1
        return (
          <span key={`${word.text}-${index}`}>
            {progress >= 1 ? (
              <span className={colorClass}>{word.text}</span>
            ) : progress <= 0 ? (
              <span className="text-foreground/35">{word.text}</span>
            ) : (
              <span className="relative inline-block">
                <span className="text-foreground/35">{word.text}</span>
                <span
                  aria-hidden
                  className={cn('absolute inset-y-0 left-0 overflow-hidden whitespace-nowrap', colorClass)}
                  style={{ width: `${Math.round(progress * 1000) / 10}%` }}
                >
                  {word.text}
                </span>
              </span>
            )}
            {index < displayWords.length - 1 ? ' ' : ''}
          </span>
        )
      })}
    </p>
  )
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
    /** 每级发音分与逐词结果 */
    levelScores?: Record<number, PronunciationScoreResult> | null
  } | null
  /** 后台练习记录总览：在每级句子下展示录音音波图 */
  showOverviewWaveform?: boolean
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
  showOverviewWaveform = false,
}: SentenceDecompositionCardProps) {
  const { t } = useTranslation()
  const store = useWarmupSessionStore()
  const saved = store.stepStates[stepId]
  const savedRecord = store.records.find((record) => record.stepId === stepId)
  const savedProgress = store.decompositionProgress[stepId]
  const completed = saved?.status === 'passed'
  // 已完成或外部回顾：只读，并直接落到全部句子总览。重练后 store 会清掉 completed，不再从旧记录回填。
  const isReview = !!reviewData || completed
  const restoredAudios = useMemo(() => {
    if (reviewData) return toAudioMap(reviewData.levelAudios)
    if (completed) {
      const source = savedRecord?.levelAudios
        ?? parseLevelAudios(saved?.userAnswer)
        ?? parseLevelAudios(savedRecord?.userAnswer)
      return toAudioMap(source)
    }
    return toAudioMap(savedProgress?.levelAudios)
  }, [completed, reviewData, saved?.userAnswer, savedProgress, savedRecord])
  const restoredScores = useMemo(() => {
    if (reviewData) return toScoreMap(reviewData.levelScores)
    if (completed) return toScoreMap(savedRecord?.levelScores)
    return toScoreMap(savedProgress?.levelScores)
  }, [completed, reviewData, savedProgress, savedRecord])

  const totalLevels = levels.length
  const [currentIdx, setCurrentIdx] = useState(() => (
    isReview ? levels.length : (savedProgress?.currentIdx ?? 0)
  ))
  const [reviewingFromSummary, setReviewingFromSummary] = useState(false)
  const readOnly = isReview || reviewingFromSummary

  const current = levels[currentIdx]
  const exerciseAudio = useCachedAudio()
  const overviewAudioRefs = useRef(new Map<number, HTMLAudioElement>())
  const overviewWaveformRefs = useRef(new Map<number, { current: HTMLAudioElement | null }>())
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
  const [levelScores, setLevelScores] = useState<Map<number, PronunciationScoreResult>>(() => restoredScores)
  const [scoreHint, setScoreHint] = useState('')
  const [playbackTime, setPlaybackTime] = useState(0)
  const [isPlaying, setIsPlaying] = useState(false)
  const [overviewPlaybackTime, setOverviewPlaybackTime] = useState(0)
  const nativeSessionRef = useRef<NativeVoiceInputSession | null>(null)
  const mediaRecorderRef = useRef<MediaRecorder | null>(null)
  const chunksRef = useRef<Blob[]>([])
  const streamRef = useRef<MediaStream | null>(null)
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const audioRef = useRef<HTMLAudioElement | null>(null)
  const levelRecordingsRef = useRef(levelRecordings)
  const levelScoresRef = useRef(levelScores)
  const currentIdxRef = useRef(currentIdx)
  const rehearsalRef = useRef(false)
  const mountedRef = useRef(true)

  const persistDecomposition = useCallback((
    recordings: Map<number, { audioUrl: string }>,
    scores: Map<number, PronunciationScoreResult>,
    idx: number,
  ) => {
    if (reviewData) return
    if (recordings.size === 0 && scores.size === 0) return
    const session = useWarmupSessionStore.getState()
    const levelAudioObj = toAudioRecord(recordings)
    const levelScoreObj = toScoreRecord(scores)
    if (session.stepStates[stepId]?.status === 'passed') {
      session.patchRecord(stepId, {
        levelAudios: levelAudioObj,
        levelScores: levelScoreObj,
        userAnswer: JSON.stringify(levelAudioObj),
      })
      return
    }
    const progress: DecompositionProgress = {
      levelAudios: levelAudioObj,
      levelScores: levelScoreObj,
      currentIdx: idx,
    }
    session.saveDecompositionProgress(stepId, progress)
  }, [reviewData, stepId])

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
      setOverviewPlaybackTime(0)
    }
  }, [exerciseAudio.stop])

  const overviewWaveformRef = (idx: number) => {
    let ref = overviewWaveformRefs.current.get(idx)
    if (!ref) {
      ref = { current: null }
      overviewWaveformRefs.current.set(idx, ref)
    }
    return ref
  }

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
      setOverviewPlaybackTime(0)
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
      setReviewingFromSummary(false)
      // 保存记录到 warmup store（levels 数据存入 correction 字段）
      if (!isReview) {
        const finalSentence = levels[totalLevels - 1].en
        const levelAudioObj = toAudioRecord(levelRecordingsRef.current)
        const levelScoreObj = toScoreRecord(levelScoresRef.current)
        const levelsData = JSON.stringify(levels)
        store.recordStep(stepId, { userAnswer: JSON.stringify(levelAudioObj), passed: true, feedback: '', score: 'strong', correction: levelsData })
        store.recordEntry({ stepId, stepType: 'sentence_decomposition', zh: title, answer: finalSentence, userAnswer: JSON.stringify(levelAudioObj), passed: true, feedback: '', displayLabel: t('todayTask.sentenceDecomposition'), score: 'strong', correction: levelsData, levelAudios: levelAudioObj, levelScores: levelScoreObj })
        onComplete?.(true, 'strong')
        onAttempt?.({ stepId, outcome: 'correct', assistance: 'none', purpose: rehearsalRef.current ? 'rehearsal' : 'scheduled' })
        return
      }
      onComplete?.(true, 'strong')
      onAttempt?.({ stepId, outcome: 'correct', assistance: 'none', purpose: rehearsalRef.current ? 'rehearsal' : 'scheduled' })
    }
  }, [currentIdx, totalLevels, onAttempt, onComplete, isReview, store, stepId, title, levels, t])

  const goBack = useCallback(() => {
    if (currentIdx > 0) {
      setCurrentIdx(prev => prev - 1)
    }
  }, [currentIdx])

  const saveLevelRecording = useCallback((levelIndex: number, audioUrl: string) => {
    const nextRecordings = new Map(levelRecordingsRef.current)
    const previous = nextRecordings.get(levelIndex)?.audioUrl
    if (previous && previous !== audioUrl) URL.revokeObjectURL(previous)
    nextRecordings.set(levelIndex, { audioUrl })
    levelRecordingsRef.current = nextRecordings
    const nextScores = new Map(levelScoresRef.current)
    nextScores.delete(levelIndex)
    levelScoresRef.current = nextScores
    setLevelRecordings(nextRecordings)
    setLevelScores(nextScores)
    persistDecomposition(nextRecordings, nextScores, currentIdxRef.current)
  }, [persistDecomposition])

  const scoreSavedRecording = useCallback(async (levelIndex: number, audioUrl: string, sentence: string) => {
    if (mountedRef.current) setScoreHint('')
    try {
      const playable = await resolveLocalRecording(audioUrl)
      const outcome = await scoreDecompositionRecording(playable, sentence)
      if (outcome.status === 'scored') {
        const nextScores = new Map(levelScoresRef.current).set(levelIndex, outcome.result)
        levelScoresRef.current = nextScores
        persistDecomposition(levelRecordingsRef.current, nextScores, currentIdxRef.current)
        if (mountedRef.current) setLevelScores(nextScores)
        return
      }
      if (!mountedRef.current) return
      if (outcome.reason === 'model_missing') setScoreHint(t('practiceSession.decomp.modelMissing'))
      else if (outcome.reason === 'target_failed') setScoreHint(t('practiceSession.decomp.targetFailed'))
      else setScoreHint(t('practiceSession.decomp.scoreFailed'))
    } catch {
      if (mountedRef.current) setScoreHint('')
    }
  }, [persistDecomposition, t])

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
    store.clearDecompositionProgress(stepId)
    pauseOverviewAudios()
    setLevelRecordings(new Map())
    setLevelScores(new Map())
    levelRecordingsRef.current = new Map()
    levelScoresRef.current = new Map()
    setScoreHint('')
    setCurrentIdx(0)
    setRecordingError('')
    setRecordingElapsed(0)
    setReviewingFromSummary(false)
    rehearsalRef.current = true
  }, [cleanupRecording, pauseOverviewAudios, recordingStatus, reviewData, stepId, store])

  useEffect(() => {
    levelRecordingsRef.current = levelRecordings
  }, [levelRecordings])

  useEffect(() => {
    levelScoresRef.current = levelScores
  }, [levelScores])

  useEffect(() => {
    currentIdxRef.current = currentIdx
    if (!isReview && !reviewData) {
      persistDecomposition(levelRecordingsRef.current, levelScoresRef.current, currentIdx)
    }
  }, [currentIdx, isReview, persistDecomposition, reviewData])

  // 会话 hydrate 可能晚于首屏：若本题其实已完成且用户还停在第 1 级，落到总览。
  useEffect(() => {
    if (isReview) {
      setCurrentIdx((idx) => (idx === 0 ? totalLevels : idx))
    } else if (savedProgress) {
      setCurrentIdx((idx) => (idx === 0 && savedProgress.currentIdx > 0 ? savedProgress.currentIdx : idx))
    }
    if (restoredAudios.size > 0) {
      setLevelRecordings((prev) => (prev.size > 0 ? prev : restoredAudios))
    }
    if (restoredScores.size > 0) {
      setLevelScores((prev) => (prev.size > 0 ? prev : restoredScores))
    }
  }, [isReview, restoredAudios, restoredScores, savedProgress, totalLevels])

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      cleanupRecording()
      levelRecordingsRef.current.forEach((recording) => {
        if (recording.audioUrl.startsWith('blob:')) URL.revokeObjectURL(recording.audioUrl)
      })
    }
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
            const levelScore = levelScores.get(idx)
            const scanningLevel = playing && Boolean(levelScore?.words.length)
            return (
              <div key={`${level.level}-${idx}`} className="rounded-lg bg-muted/20 px-3 py-2.5">
                <div className="flex items-start justify-between gap-3">
                  <div className={showOverviewWaveform ? 'min-w-0 flex-1' : 'min-w-0'}>
                    <p className="text-[10px] font-medium text-muted-foreground">
                      第 {level.level} 级 · {level.label}
                    </p>
                    <ScoredSentence
                      sentence={level.en}
                      words={levelScore?.words}
                      playbackTime={playing ? overviewPlaybackTime : 0}
                      scanning={scanningLevel}
                      className="mt-0.5 text-base font-bold leading-relaxed text-foreground"
                    />
                    {showOverviewWaveform && audioUrl && (
                      <DecompositionRecordedWaveform
                        audioReference={audioUrl}
                        currentTime={playing ? overviewPlaybackTime : 0}
                        playing={playing}
                        audioRef={overviewWaveformRef(idx)}
                        words={levelScore?.words}
                      />
                    )}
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
                      if (showOverviewWaveform) overviewWaveformRef(idx).current = node
                    }}
                    src={audioUrl}
                    preload="metadata"
                    className="hidden"
                    onEnded={() => {
                      setOverviewPlayingIdx((current) => (current === idx ? null : current))
                      setOverviewPlaybackTime(0)
                    }}
                    onPause={() => setOverviewPlayingIdx((current) => (current === idx ? null : current))}
                    onPlay={() => {
                      exerciseAudio.stop()
                      pauseOverviewAudios(idx)
                      setOverviewPlayingIdx(idx)
                    }}
                    onTimeUpdate={(event) => {
                      if (overviewPlayingIdx === idx || !event.currentTarget.paused) {
                        setOverviewPlaybackTime(event.currentTarget.currentTime)
                      }
                    }}
                  />
                )}
              </div>
            )
          })}
        </div>
        <div className="flex gap-2">
          <Button
            className="min-h-9 flex-1 gap-1.5 rounded-xl border-0 bg-primary/10 text-primary shadow-none hover:bg-primary/16 hover:text-primary"
            size="sm"
            variant="ghost"
            onClick={() => {
              pauseOverviewAudios()
              setReviewingFromSummary(true)
              setCurrentIdx(Math.max(0, totalLevels - 1))
            }}
            disabled={totalLevels === 0}
          >
            <ChevronLeft className="size-3.5" />
            {t('practiceSession.decomp.previousLevel')}
          </Button>
          {!reviewData && (
            <Button className="min-h-9 flex-1 gap-1.5 rounded-xl border-0 bg-foreground/10 text-foreground shadow-none hover:bg-foreground/15 hover:text-foreground" size="sm" variant="ghost" onClick={retryCurrent}>
              <Repeat2 className="size-3.5" />
              {t('practiceSession.warmupDrill.retryCurrent')}
            </Button>
          )}
        </div>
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
  const scanningCurrent = Boolean(currentScore?.words.length) && (isPlaying || playbackTime > 0)
  const renderCurrentLine = () => {
    if (currentScore?.words.length) {
      return (
        <ScoredSentence
          sentence={current.en}
          words={currentScore.words}
          playbackTime={playbackTime}
          scanning={scanningCurrent}
          className="text-lg font-bold leading-relaxed text-foreground"
        />
      )
    }
    if (!current.highlight) {
      return <p className="text-lg font-bold text-foreground">{current.en}</p>
    }
    // 在句子中标记 highlight 部分
    const idx = current.en.toLowerCase().indexOf(current.highlight.toLowerCase())
    if (idx < 0) return <p className="text-base font-semibold text-foreground">{current.en}</p>
    const before = current.en.slice(0, idx)
    const match = current.en.slice(idx, idx + current.highlight.length)
    const after = current.en.slice(idx + current.highlight.length)
    return (
      <p className="text-lg font-bold text-foreground">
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
                playing={isPlaying}
                audioRef={audioRef}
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
        {currentScore && (
          <p className="mt-2 text-right text-xs text-muted-foreground">
            {t('practiceSession.decomp.sentenceScore', { score: Math.round(currentScore.prob * 100) })}
          </p>
        )}
      </div>

      {/* ── 录音 & 回放（回顾模式只显示回放）── */}
      <div className="flex items-center gap-2">
        {!readOnly && recordingStatus === 'idle' && (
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
        {!readOnly && recordingStatus === 'recording' && (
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
            <span className="text-[11px] text-muted-foreground">{readOnly ? t('practiceSession.warmupDrill.audioPlayback') : ''}</span>
          </>
        )}
      </div>
      {recordingError && <p role="alert" className="text-xs text-destructive">{recordingError}</p>}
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
