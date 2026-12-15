import { discardUserRecording, LOCAL_RECORDING_SCHEME } from '@/lib/offline/user-recordings'
import { useRecordingPlaybackUrl } from '@/hooks/use-recording-playback-url'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Loader2, Mic, Square, Play, Pause } from 'lucide-react'
import { cn } from '@/lib/cn'
import { startBestNativeVoiceInput, type NativeVoiceInputSession } from '@/lib/native/vn-voice-input'
import { usePreferencesStore } from '@/stores/preferences.store'
import { persistPracticeVoiceAfterTranscription } from '@/features/practice/lib/practice-voice-persist'
import {
  getVoiceInputFeedbackText,
  getVoiceMicErrorMessage,
  normalizeVoiceInputText,
  pickVoiceRecordingMimeType,
  type VoiceInputStatus,
} from '@/lib/voice-input-feedback'

interface PracticeAnswerInputProps {
  value: string
  onChange: (value: string) => void
  placeholder?: string
  disabled?: boolean
  onEnter?: () => void
  onAudioChange?: (audioUrl: string | null) => void
  /** Restores playback when moving between questions or opening a review. */
  recordedAudioUrl?: string | null
  /** Removes the record action while keeping the answer and playback visible. */
  readOnly?: boolean
  /** 语音识别语言，默认 en-US；中文输入时传 zh-CN */
  lang?: string
}

export function PracticeAnswerInput({
  value,
  onChange,
  placeholder = '输入回答…',
  disabled,
  onEnter,
  onAudioChange,
  recordedAudioUrl,
  readOnly = false,
  lang = 'en-US',
}: PracticeAnswerInputProps) {
  const { t } = useTranslation()
  const nativeSpeechRecognitionEnabled = usePreferencesStore((s) => s.nativeSpeechRecognitionEnabled)
  const localSttEnabled = usePreferencesStore((s) => s.localSttEnabled)
  const [voiceStatus, setVoiceStatus] = useState<VoiceInputStatus>('idle')
  const [voiceError, setVoiceError] = useState('')
  const [elapsed, setElapsed] = useState(0)
  const [audioUrl, setAudioUrl] = useState<string | null>(null)
  const [isPlaying, setIsPlaying] = useState(false)
  const nativeVoiceSessionRef = useRef<NativeVoiceInputSession | null>(null)
  const mediaRecorderRef = useRef<MediaRecorder | null>(null)
  const chunksRef = useRef<Blob[]>([])
  const streamRef = useRef<MediaStream | null>(null)
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const audioRef = useRef<HTMLAudioElement | null>(null)
  const audioUrlRef = useRef<string | null>(null)
  const voiceGenerationRef = useRef(0)
  const disabledRef = useRef(disabled)
  disabledRef.current = disabled
  // Prefer an in-flight local blob for playback only. Never publish blob: to the
  // parent — typed answers can still be submitted while STT/save runs, and a
  // temporary URL in warmup records permanently blocks cloud sync.
  const playbackSource = audioUrl?.startsWith('blob:')
    ? audioUrl
    : (recordedAudioUrl === undefined ? audioUrl : recordedAudioUrl)
  const playbackUrl = useRecordingPlaybackUrl(playbackSource)

  const cleanupRecording = useCallback(() => {
    nativeVoiceSessionRef.current?.cancel().catch(() => undefined)
    nativeVoiceSessionRef.current = null
    streamRef.current?.getTracks().forEach((track) => track.stop())
    streamRef.current = null
    mediaRecorderRef.current = null
    if (timerRef.current) {
      clearInterval(timerRef.current)
      timerRef.current = null
    }
  }, [])

  const invalidateVoiceCapture = useCallback(() => {
    voiceGenerationRef.current += 1
    const recorder = mediaRecorderRef.current
    if (recorder) {
      recorder.ondataavailable = null
      recorder.onstop = null
      if (recorder.state === 'recording') {
        try { recorder.stop() } catch { /* already inactive */ }
      }
    }
    cleanupRecording()
  }, [cleanupRecording])

  useEffect(() => () => {
    invalidateVoiceCapture()
    if (audioRef.current) { audioRef.current.pause(); audioRef.current = null }
    if (!onAudioChange && audioUrlRef.current?.startsWith('blob:')) URL.revokeObjectURL(audioUrlRef.current)
  }, [invalidateVoiceCapture, onAudioChange])

  // 「我不会」、判分中、已通过都会锁住输入。锁住时必须丢掉进行中的录音，
  // 否则麦克风会一直开着，停录按钮也被禁用，无法再关掉。
  useLayoutEffect(() => {
    if (!disabled) return
    invalidateVoiceCapture()
    setVoiceStatus('idle')
    setElapsed(0)
    setVoiceError('')
  }, [disabled, invalidateVoiceCapture])

  const setRecordedAudioUrl = useCallback((nextUrl: string | null) => {
    const previousUrl = audioUrlRef.current
    if (previousUrl?.startsWith('blob:') && previousUrl !== nextUrl) URL.revokeObjectURL(previousUrl)
    audioUrlRef.current = nextUrl
    setAudioUrl(nextUrl)
    // Parents persist answers into outbox. Only durable refs (or clear) may leave this component.
    if (nextUrl == null
      || nextUrl.startsWith(LOCAL_RECORDING_SCHEME)
      || nextUrl.startsWith('asset://')
      || nextUrl.startsWith('data:')) {
      onAudioChange?.(nextUrl)
    }
  }, [onAudioChange])

  useEffect(() => {
    if (voiceStatus !== 'recording') return
    const startedAt = Date.now()
    timerRef.current = setInterval(() => {
      setElapsed(Date.now() - startedAt)
    }, 200)
    return () => {
      if (timerRef.current) {
        clearInterval(timerRef.current)
        timerRef.current = null
      }
    }
  }, [voiceStatus])

  const isCaptureCurrent = useCallback((generation: number) => {
    return generation === voiceGenerationRef.current && !disabledRef.current
  }, [])

  const processAudioBlob = useCallback(async (blob: Blob, filename: string, generation: number) => {
    if (!isCaptureCurrent(generation)) return
    setVoiceStatus('processing')
    // Playback-only until STT succeeds — never enqueue upload on recognition failure.
    const playbackUrl = URL.createObjectURL(blob)
    setRecordedAudioUrl(playbackUrl)
    const result = await persistPracticeVoiceAfterTranscription({
      blob,
      filename,
      lang,
      isCurrent: () => isCaptureCurrent(generation),
    })
    if (!isCaptureCurrent(generation) || result.status === 'stale') return

    if (result.status === 'persisted') {
      setRecordedAudioUrl(result.reference)
      onChange(result.text)
      setVoiceError('')
      setVoiceStatus('idle')
      return
    }

    // Keep blob for optional replay; parent must not hold a durable ref.
    onAudioChange?.(null)
    if (result.status === 'empty') setVoiceError(t('profile.placement.voiceNoContent'))
    else if (result.status === 'save_failed') setVoiceError(t('recording.saveFailed'))
    else setVoiceError(t('recording.transcriptionFailedSaved'))
    setVoiceStatus('idle')
  }, [isCaptureCurrent, lang, onAudioChange, onChange, setRecordedAudioUrl, t])

  const startRecording = useCallback(async () => {
    if (disabled || voiceStatus !== 'idle') return
    invalidateVoiceCapture()
    const generation = voiceGenerationRef.current
    setVoiceError('')
    setElapsed(0)
    // Replacing a durable recording that was never submitted would orphan the upload queue.
    const previous = audioUrlRef.current
    if (previous?.startsWith(LOCAL_RECORDING_SCHEME)) {
      void discardUserRecording(previous)
    }
    if (previous) setRecordedAudioUrl(null)
    if (audioRef.current) { audioRef.current.pause(); setIsPlaying(false) }

    try {
      const nativeSession = await startBestNativeVoiceInput({
        requireRecording: true,
        language: lang,
        useNativeSpeechRecognition: !onAudioChange && nativeSpeechRecognitionEnabled && !localSttEnabled,
        onPartial: (partialText) => {
          if (!isCaptureCurrent(generation)) return
          const text = normalizeVoiceInputText(partialText)
          if (text) onChange(text)
        },
      })

      if (!isCaptureCurrent(generation)) {
        await nativeSession?.cancel().catch(() => undefined)
        return
      }

      if (nativeSession) {
        nativeVoiceSessionRef.current = nativeSession
        setVoiceStatus('recording')
        return
      }

      const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      if (!isCaptureCurrent(generation)) {
        stream.getTracks().forEach((track) => track.stop())
        return
      }
      streamRef.current = stream
      const mimeType = pickVoiceRecordingMimeType()
      const mediaRecorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined)
      chunksRef.current = []

      mediaRecorder.ondataavailable = (event) => {
        if (event.data.size > 0) chunksRef.current.push(event.data)
      }

      mediaRecorder.onstop = async () => {
        if (!isCaptureCurrent(generation)) {
          stream.getTracks().forEach((track) => track.stop())
          return
        }
        stream.getTracks().forEach((track) => track.stop())
        streamRef.current = null
        if (timerRef.current) {
          clearInterval(timerRef.current)
          timerRef.current = null
        }
        const ext = mimeType.includes('ogg') ? 'ogg' : mimeType.includes('mp4') ? 'mp4' : 'webm'
        const blob = new Blob(chunksRef.current, { type: mediaRecorder.mimeType || mimeType || 'audio/webm' })
        await processAudioBlob(blob, `practice-answer.${ext}`, generation)
      }

      mediaRecorderRef.current = mediaRecorder
      mediaRecorder.start(200)
      if (!isCaptureCurrent(generation)) {
        invalidateVoiceCapture()
        return
      }
      setVoiceStatus('recording')
    } catch (error) {
      if (generation !== voiceGenerationRef.current) return
      cleanupRecording()
      if (disabledRef.current) return
      setVoiceError(getVoiceMicErrorMessage(error, t))
      setVoiceStatus('idle')
    }
  }, [cleanupRecording, disabled, invalidateVoiceCapture, isCaptureCurrent, lang, localSttEnabled, nativeSpeechRecognitionEnabled, onAudioChange, onChange, processAudioBlob, setRecordedAudioUrl, t, voiceStatus])

  const stopRecording = useCallback(async () => {
    const generation = voiceGenerationRef.current
    const nativeSession = nativeVoiceSessionRef.current
    if (nativeSession) {
      nativeVoiceSessionRef.current = null
      setVoiceStatus('processing')
      try {
        if (nativeSession.kind === 'speech') {
          const result = await nativeSession.stop()
          if (!isCaptureCurrent(generation)) return
          const text = normalizeVoiceInputText(result.text)
          if (text) {
            onChange(text)
            setVoiceError('')
          } else {
            setVoiceError(t('profile.placement.voiceNoContent'))
          }
          setVoiceStatus('idle')
          return
        }

        const result = await nativeSession.stop()
        if (!isCaptureCurrent(generation)) return
        await processAudioBlob(result.blob, result.filename, generation)
      } catch {
        if (!isCaptureCurrent(generation)) return
        setVoiceError(t('profile.placement.voiceFailed'))
        setVoiceStatus('idle')
      }
      return
    }

    if (mediaRecorderRef.current?.state === 'recording') {
      mediaRecorderRef.current.stop()
      mediaRecorderRef.current = null
    }
  }, [isCaptureCurrent, onChange, processAudioBlob, t])

  const isRecording = voiceStatus === 'recording'
  const isProcessing = voiceStatus === 'processing'
  const voiceFeedbackText = getVoiceInputFeedbackText({
    t,
    status: voiceStatus,
    elapsed,
    error: voiceError,
  })

  const togglePlay = useCallback(() => {
    const audio = audioRef.current
    if (!audio) return
    if (audio.paused) {
      audio.play().catch(() => {})
      setIsPlaying(true)
    } else {
      audio.pause()
      setIsPlaying(false)
    }
  }, [])

  return (
    <div className={cn(
      'relative mx-1 rounded-xl bg-background/70 ring-1 ring-border/45',
      disabled && !readOnly && 'opacity-75',
    )}>
      <div className="p-1.5">
        <textarea
          rows={2}
          data-practice-answer-input=""
          value={value}
          onChange={(event) => onChange(event.target.value)}
          placeholder={placeholder}
          aria-label={placeholder}
          disabled={disabled || isProcessing}
          readOnly={readOnly}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault()
              onEnter?.()
            }
          }}
          className="block min-h-[112px] w-full resize-none rounded-lg border-0 bg-transparent px-3 pb-[3.75rem] pt-3 text-base leading-6 text-foreground outline-none placeholder:text-muted-foreground disabled:cursor-not-allowed"
        />
      </div>

      <div className="absolute inset-x-1.5 bottom-1.5 flex items-end justify-between gap-2">
        <p
          aria-live="polite"
          className={cn('order-2 min-w-0 flex-1 break-words pb-1 text-xs leading-4 text-muted-foreground', voiceError && 'text-destructive')}
        >
          {voiceFeedbackText}
        </p>

        {!readOnly && <button
          type="button"
          disabled={disabled || isProcessing}
          onClick={isRecording ? stopRecording : startRecording}
          className={cn(
            'order-1 flex size-11 shrink-0 items-center justify-center rounded-xl transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 focus-visible:ring-offset-1 disabled:cursor-not-allowed disabled:opacity-45',
            isRecording
              ? 'bg-rose-500 text-white'
              : voiceError
                ? 'bg-destructive/10 text-destructive'
                : 'bg-muted/75 text-muted-foreground hover:bg-muted hover:text-foreground',
          )}
          aria-label={isRecording ? t('profile.placement.voiceStop') : t('profile.placement.voiceButton')}
          title={voiceStatus === 'idle' && !voiceError ? t('profile.placement.voiceIdle') : voiceFeedbackText}
        >
          {isProcessing ? (
            <Loader2 className="size-5 animate-spin" />
          ) : isRecording ? (
            <Square className="size-5 fill-current" />
          ) : (
            <Mic className="size-5" />
          )}
        </button>}

        {playbackUrl && voiceStatus === 'idle' && (
          <button
            type="button"
            onClick={togglePlay}
            className="order-3 flex size-11 shrink-0 items-center justify-center rounded-xl bg-muted text-muted-foreground transition-colors hover:bg-primary/10 hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 focus-visible:ring-offset-1"
            aria-label={isPlaying ? t('vnSettings.pausePlayback') : t('vnSettings.playbackRecording')}
            title={isPlaying ? t('vnSettings.pausePlayback') : t('vnSettings.playbackRecording')}
          >
            {isPlaying ? <Pause className="size-5" /> : <Play className="ml-0.5 size-5" />}
          </button>
        )}
      </div>

      {playbackUrl && voiceStatus === 'idle' && (
        // biome-ignore lint/a11y/useMediaCaption: short self-recording replay
        <audio
          ref={audioRef}
          src={playbackUrl}
          onEnded={() => setIsPlaying(false)}
          onPause={() => setIsPlaying(false)}
          onPlay={() => setIsPlaying(true)}
          preload="auto"
          className="hidden"
        />
      )}
    </div>
  )
}
