import { useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { cn } from '@/lib/cn'
import { readLocalUrlBlob } from '@/lib/offline/read-local-file-blob'

export type LineWaveformMarker = { start: number; end: number; tone?: 'high' | 'mid' | 'low'; text?: string }

type AudioLineWaveformProps = {
  audioUrl: string
  currentTime?: number
  playing?: boolean
  audioRef?: RefObject<HTMLAudioElement | null>
  markers?: LineWaveformMarker[]
  className?: string
}

export type WaveformLabel = LineWaveformMarker & { leftPct: number }

export function envelopeFromSamples(samples: Float32Array, buckets: number) {
  const size = Math.max(1, Math.floor(samples.length / buckets))
  const points: number[] = []
  for (let i = 0; i < buckets; i++) {
    let peak = 0
    const start = i * size
    const end = Math.min(samples.length, start + size)
    for (let j = start; j < end; j++) peak = Math.max(peak, Math.abs(samples[j] ?? 0))
    points.push(peak)
  }
  return points
}

/** Place word labels on the recording timeline using each word's start/end. */
export function layoutWaveformLabels(markers: LineWaveformMarker[], duration: number): WaveformLabel[] {
  if (!(duration > 0)) return []
  const labeled = markers.filter(marker => marker.text?.trim())
  return labeled.map((marker, index) => {
    const text = marker.text!.trim()
    const timed = marker.end > marker.start
    const center = timed ? (marker.start + marker.end) / 2 : duration * ((index + 0.5) / labeled.length)
    const leftPct = Math.max(0, Math.min(100, (center / duration) * 100))
    return { ...marker, text, leftPct }
  })
}

function toneClass(tone?: LineWaveformMarker['tone']) {
  if (tone === 'low') return 'text-red-500'
  if (tone === 'mid') return 'text-amber-600'
  if (tone === 'high') return 'text-emerald-600'
  return 'text-muted-foreground'
}

export function AudioLineWaveform({
  audioUrl,
  currentTime = 0,
  playing = false,
  audioRef,
  markers = [],
  className,
}: AudioLineWaveformProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const playheadRef = useRef<HTMLDivElement>(null)
  const currentTimeRef = useRef(currentTime)
  const playingRef = useRef(playing)
  const [envelope, setEnvelope] = useState<number[]>([])
  const [duration, setDuration] = useState(0)
  currentTimeRef.current = currentTime
  playingRef.current = playing

  useEffect(() => {
    let cancelled = false
    setEnvelope([])
    setDuration(0)
    if (!audioUrl || typeof AudioContext === 'undefined') return
    const context = new AudioContext()
    void readLocalUrlBlob(audioUrl)
      .then(blob => blob.arrayBuffer())
      .then(buffer => context.decodeAudioData(buffer.slice(0)))
      .then((decoded) => {
        if (cancelled) return
        const channel = decoded.getChannelData(0)
        setDuration(decoded.duration)
        setEnvelope(envelopeFromSamples(channel, Math.max(48, Math.floor(decoded.duration * 60))))
      })
      .catch(() => undefined)
      .finally(() => { void context.close().catch(() => undefined) })
    return () => { cancelled = true }
  }, [audioUrl])

  const labels = useMemo(() => layoutWaveformLabels(markers, duration), [duration, markers])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas || !envelope.length || !duration) return

    const readTime = () => {
      if (playingRef.current && audioRef?.current) return audioRef.current.currentTime
      return currentTimeRef.current
    }

    const draw = (time: number) => {
      const width = canvas.clientWidth || 280
      const height = canvas.clientHeight || 16
      const ratio = window.devicePixelRatio || 1
      const nextWidth = Math.floor(width * ratio)
      const nextHeight = Math.floor(height * ratio)
      if (canvas.width !== nextWidth || canvas.height !== nextHeight) {
        canvas.width = nextWidth
        canvas.height = nextHeight
      }
      const ctx = canvas.getContext('2d')
      if (!ctx) return
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0)
      ctx.clearRect(0, 0, width, height)
      for (const marker of markers) {
        const x = (marker.start / duration) * width
        const w = Math.max(2, ((marker.end - marker.start) / duration) * width)
        ctx.fillStyle = marker.tone === 'low' ? 'rgba(239,68,68,0.10)' : marker.tone === 'mid' ? 'rgba(245,158,11,0.10)' : 'rgba(16,185,129,0.08)'
        ctx.fillRect(x, 0, w, height)
      }
      ctx.beginPath()
      envelope.forEach((value, index) => {
        const x = (index / Math.max(1, envelope.length - 1)) * width
        const y = height - 1 - value * (height - 2)
        if (index === 0) ctx.moveTo(x, y)
        else ctx.lineTo(x, y)
      })
      ctx.strokeStyle = 'rgba(37,99,235,0.9)'
      ctx.lineWidth = 1
      ctx.stroke()
      if (time > 0) {
        const played = Math.max(0, Math.min(width, (time / duration) * width))
        ctx.save()
        ctx.beginPath()
        ctx.rect(0, 0, played, height)
        ctx.clip()
        ctx.beginPath()
        envelope.forEach((value, index) => {
          const x = (index / Math.max(1, envelope.length - 1)) * width
          const y = height - 1 - value * (height - 2)
          if (index === 0) ctx.moveTo(x, y)
          else ctx.lineTo(x, y)
        })
        ctx.strokeStyle = 'rgba(37,99,235,1)'
        ctx.lineWidth = 1.25
        ctx.stroke()
        ctx.restore()
      }

      const playhead = playheadRef.current
      if (playhead) {
        const pct = Math.max(0, Math.min(100, (time / duration) * 100))
        playhead.style.left = `${pct}%`
        playhead.style.opacity = time > 0 || playingRef.current ? '1' : '0'
      }
    }

    let raf = 0
    const tick = () => {
      draw(readTime())
      if (playingRef.current) raf = requestAnimationFrame(tick)
    }
    tick()
    return () => cancelAnimationFrame(raf)
  }, [audioRef, duration, envelope, markers, playing])

  if (!envelope.length) return null
  return (
    <div className={cn('relative mt-1.5 w-full', className)}>
      {labels.length > 0 && (
        <div className="relative h-2.5 w-full">
          {labels.map((label, index) => (
            <span
              key={`${label.text}-${index}`}
              className={cn('absolute -translate-x-1/2 whitespace-nowrap text-[8px] leading-none', toneClass(label.tone))}
              style={{ left: `${label.leftPct}%` }}
            >
              {label.text}
            </span>
          ))}
        </div>
      )}
      <canvas ref={canvasRef} className="h-4 w-full" aria-hidden />
      <div
        ref={playheadRef}
        aria-hidden
        className="pointer-events-none absolute inset-y-0 w-0.5 -translate-x-1/2 rounded-full bg-red-500 opacity-0"
      />
    </div>
  )
}
