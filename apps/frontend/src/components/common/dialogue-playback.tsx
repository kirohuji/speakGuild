import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import {
  normalizeDialogueMatch,
  parseTeachingDialogueSections,
  type TeachingDialogueItem,
  type TeachingDialogueSectionScript,
} from '@/lib/dialogue-markdown'
import {
  teachingDialogueAvatarUrl,
  teachingDialogueClip,
  teachingDialogueDisplayName,
  type TeachingDialogueConfig,
} from '@/lib/teaching-dialogue'
import { resolvePlaybackAudio } from '@/lib/offline/playback-audio'

interface TeachingDialogueContextValue {
  config: TeachingDialogueConfig | null
  sections: TeachingDialogueSectionScript[]
}

interface DialogueTimelineValue {
  playing: boolean
  revealed: number
  current: number
  clipKey: string | null
  progress: number
  items: TeachingDialogueItem[]
  start: () => void
  stop: () => void
  playClip: (item: TeachingDialogueItem, occurrence: number) => void
}

const TeachingDialogueContext = createContext<TeachingDialogueContextValue>({ config: null, sections: [] })
const DialogueTimelineContext = createContext<DialogueTimelineValue | null>(null)

export function TeachingDialogueProvider({
  markdown,
  config,
  children,
}: {
  markdown?: string | null
  config?: TeachingDialogueConfig | null
  children: ReactNode
}) {
  const value = useMemo(() => ({
    config: config ?? null,
    sections: parseTeachingDialogueSections(markdown ?? ''),
  }), [config, markdown])
  return <TeachingDialogueContext.Provider value={value}>{children}</TeachingDialogueContext.Provider>
}

export function useTeachingDialogue() {
  return useContext(TeachingDialogueContext)
}

export function useSpeakerAvatar(speaker: string) {
  const { config } = useTeachingDialogue()
  return teachingDialogueAvatarUrl(config, speaker)
}

export function useSpeakerDisplayName(speaker: string) {
  const { config } = useTeachingDialogue()
  return teachingDialogueDisplayName(config, speaker)
}

function itemKey(item: TeachingDialogueItem) {
  return `${item.kind}:${item.speaker}:${normalizeDialogueMatch(item.text)}`
}

function clipKey(item: TeachingDialogueItem, occurrence: number) {
  return `${itemKey(item)}:${occurrence}`
}

function estimateMs(text: string) {
  return Math.min(4200, Math.max(1400, text.length * 70))
}

export function DialogueTimelineProvider({
  items,
  children,
}: {
  items: TeachingDialogueItem[]
  children: ReactNode
}) {
  const { config } = useTeachingDialogue()
  const [playing, setPlaying] = useState(false)
  const [revealed, setRevealed] = useState(items.length)
  const [current, setCurrent] = useState(-1)
  const [activeClipKey, setActiveClipKey] = useState<string | null>(null)
  const [progress, setProgress] = useState(1)
  const audioRef = useRef<HTMLAudioElement | null>(null)
  const timerRef = useRef<number | null>(null)
  const rafRef = useRef<number | null>(null)
  const playingRef = useRef(false)
  const clipPlayingRef = useRef(false)
  const playGenerationRef = useRef(0)
  const itemsRef = useRef(items)
  itemsRef.current = items

  const stopProgress = useCallback(() => {
    if (rafRef.current) cancelAnimationFrame(rafRef.current)
    rafRef.current = null
  }, [])

  const watchProgress = useCallback((audio: HTMLAudioElement | null, durationMs: number, alive: () => boolean) => {
    stopProgress()
    const started = performance.now()
    const tick = () => {
      if (!alive()) return
      if (audio && Number.isFinite(audio.duration) && audio.duration > 0) {
        setProgress(Math.min(1, audio.currentTime / audio.duration))
      } else {
        setProgress(Math.min(1, (performance.now() - started) / durationMs))
      }
      const stillGoing = audio ? !audio.ended : (performance.now() - started) < durationMs
      if (stillGoing) rafRef.current = requestAnimationFrame(tick)
      else setProgress(1)
    }
    rafRef.current = requestAnimationFrame(tick)
  }, [stopProgress])

  const clearPlayback = useCallback(() => {
    playGenerationRef.current += 1
    playingRef.current = false
    clipPlayingRef.current = false
    stopProgress()
    if (timerRef.current) window.clearTimeout(timerRef.current)
    timerRef.current = null
    if (audioRef.current) {
      audioRef.current.pause()
      audioRef.current.src = ''
      audioRef.current = null
    }
  }, [stopProgress])

  const stop = useCallback(() => {
    clearPlayback()
    setPlaying(false)
    setCurrent(-1)
    setActiveClipKey(null)
    setProgress(1)
    setRevealed(itemsRef.current.length)
  }, [clearPlayback])

  const playAt = useCallback((index: number) => {
    if (!playingRef.current) return
    const list = itemsRef.current
    if (index >= list.length) {
      stop()
      return
    }
    setCurrent(index)
    setRevealed(index + 1)
    setProgress(0)
    const item = list[index]!
    const seen = list.slice(0, index).filter((entry) => itemKey(entry) === itemKey(item)).length
    const clip = teachingDialogueClip(config, item, seen)
    const durationMs = estimateMs(item.text)
    const goNext = () => {
      if (!playingRef.current) return
      playAt(index + 1)
    }
    const playFallback = () => {
      watchProgress(null, durationMs, () => playingRef.current)
      timerRef.current = window.setTimeout(goNext, durationMs)
    }
    if (clip) {
      const generation = playGenerationRef.current
      void resolvePlaybackAudio({
        url: clip.url,
        assetId: clip.assetId,
        role: 'teaching_dialogue',
      }).then((url) => {
        if (!playingRef.current || playGenerationRef.current !== generation) return
        if (!url) {
          playFallback()
          return
        }
        const audio = new Audio(url)
        audioRef.current = audio
        audio.onended = goNext
        audio.onerror = () => {
          timerRef.current = window.setTimeout(goNext, durationMs)
        }
        watchProgress(audio, durationMs, () => playingRef.current && audioRef.current === audio)
        void audio.play().catch(() => {
          playFallback()
        })
      }).catch(() => {
        if (playingRef.current && playGenerationRef.current === generation) playFallback()
      })
      return
    }
    playFallback()
  }, [config, stop, watchProgress])

  const start = useCallback(() => {
    clearPlayback()
    playingRef.current = true
    setPlaying(true)
    setActiveClipKey(null)
    setRevealed(0)
    setCurrent(-1)
    setProgress(0)
    playAt(0)
  }, [clearPlayback, playAt])

  const playClip = useCallback((item: TeachingDialogueItem, occurrence: number) => {
    const key = clipKey(item, occurrence)
    if (clipPlayingRef.current && activeClipKey === key) {
      stop()
      return
    }
    clearPlayback()
    setPlaying(false)
    setCurrent(-1)
    setRevealed(itemsRef.current.length)
    const clip = teachingDialogueClip(config, item, occurrence)
    if (!clip) {
      setActiveClipKey(null)
      setProgress(1)
      return
    }
    clipPlayingRef.current = true
    setActiveClipKey(key)
    setProgress(1)
    const generation = playGenerationRef.current
    const finish = () => {
      if (!clipPlayingRef.current || playGenerationRef.current !== generation) return
      clipPlayingRef.current = false
      stopProgress()
      setActiveClipKey(null)
      setProgress(1)
      audioRef.current = null
    }
    void resolvePlaybackAudio({
      url: clip.url,
      assetId: clip.assetId,
      role: 'teaching_dialogue',
    }).then((url) => {
      if (!clipPlayingRef.current || playGenerationRef.current !== generation) return
      if (!url) {
        finish()
        return
      }
      const audio = new Audio(url)
      audioRef.current = audio
      audio.onended = finish
      audio.onerror = finish
      void audio.play().catch(finish)
    }).catch(finish)
  }, [activeClipKey, clearPlayback, config, stop, stopProgress])

  useEffect(() => () => clearPlayback(), [clearPlayback])

  const value = useMemo(() => ({
    playing,
    revealed: playing ? revealed : items.length,
    current: playing ? current : -1,
    clipKey: activeClipKey,
    progress: (playing || activeClipKey) ? progress : 1,
    items,
    start,
    stop,
    playClip,
  }), [activeClipKey, current, items, playClip, playing, progress, revealed, start, stop])

  return <DialogueTimelineContext.Provider value={value}>{children}</DialogueTimelineContext.Provider>
}

export function useDialogueTimeline() {
  return useContext(DialogueTimelineContext)
}

export function useTimelineItemState(item: TeachingDialogueItem, occurrence: number) {
  const timeline = useDialogueTimeline()
  if (!timeline?.playing) return { visible: true, active: false }
  let seen = 0
  const index = timeline.items.findIndex((entry) => {
    if (itemKey(entry) !== itemKey(item)) return false
    if (seen === occurrence) return true
    seen += 1
    return false
  })
  if (index < 0) return { visible: true, active: false }
  return {
    visible: index < timeline.revealed,
    active: index === timeline.current,
  }
}

export function clipPlaybackKey(item: TeachingDialogueItem, occurrence: number) {
  return clipKey(item, occurrence)
}

export function occurrenceOf(items: TeachingDialogueItem[], index: number) {
  const key = itemKey(items[index]!)
  return items.slice(0, index).filter((item) => itemKey(item) === key).length
}
