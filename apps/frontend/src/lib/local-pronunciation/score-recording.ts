import { readLocalUrlBlob } from '@/lib/offline/read-local-file-blob'
import { scorePronunciationWithCloud } from '@/lib/pronunciation-eval-api'

export type PronunciationWordResult = {
  text: string
  prob: number
  start: number
  end: number
  omitted?: boolean
}

export type PronunciationScoreResult = {
  prob: number
  words: PronunciationWordResult[]
}

export type ScoreRecordingOutcome =
  | { status: 'scored'; result: PronunciationScoreResult }
  | { status: 'skipped'; reason: 'model_missing' | 'target_failed' | 'decode_failed' | 'score_failed' }

function isBrowserOffline() {
  return typeof navigator !== 'undefined' && navigator.onLine === false
}

function recordingFilename(blob: Blob) {
  if (blob.type.includes('mp4') || blob.type.includes('m4a') || blob.type.includes('aac')) return 'recording.m4a'
  if (blob.type.includes('wav')) return 'recording.wav'
  if (blob.type.includes('mpeg') || blob.type.includes('mp3')) return 'recording.mp3'
  return 'recording.webm'
}

function canFallbackToLocal(error: unknown) {
  const kind = (error as { kind?: string })?.kind
  return !kind || ['offline', 'network', 'timeout', 'server'].includes(kind)
}

async function scoreCloudRecording(audioUrl: string, sentence: string): Promise<ScoreRecordingOutcome | null> {
  if (!sentence.trim()) return null
  const blob = await readLocalUrlBlob(audioUrl)
  const result = await scorePronunciationWithCloud(blob, sentence, recordingFilename(blob))
  if (!result || !Array.isArray(result.words)) return null
  return {
    status: 'scored',
    result: {
      prob: Number(result.prob ?? 0),
      words: result.words.map((word) => ({
        text: word.text,
        prob: Number(word.prob ?? 0),
        start: Number(word.start ?? 0),
        end: Number(word.end ?? 0),
        omitted: Boolean(word.omitted),
      })),
    },
  }
}

async function scoreWithLocalFallback(audioUrl: string, sentence: string, providedTarget?: unknown): Promise<ScoreRecordingOutcome> {
  const { scoreLocalRecording } = await import('./local-pronunciation-score')
  return scoreLocalRecording(audioUrl, sentence, providedTarget)
}

export function resetPronunciationScorer() {
  void import('./local-pronunciation-score').then((mod) => mod.resetPronunciationScorer())
}

export async function scoreDecompositionRecording(audioUrl: string, sentence: string, providedTarget?: unknown): Promise<ScoreRecordingOutcome> {
  if (!isBrowserOffline()) {
    try {
      const cloud = await scoreCloudRecording(audioUrl, sentence)
      if (cloud) return cloud
    } catch (error) {
      if (!canFallbackToLocal(error) && !isBrowserOffline()) {
        return { status: 'skipped', reason: 'score_failed' }
      }
    }
  }

  try {
    return await scoreWithLocalFallback(audioUrl, sentence, providedTarget)
  } catch {
    return { status: 'skipped', reason: 'score_failed' }
  }
}

export function wordTone(word: PronunciationWordResult) {
  if (word.omitted || word.prob < 0.4) return 'low'
  if (word.prob < 0.75) return 'mid'
  return 'high'
}
