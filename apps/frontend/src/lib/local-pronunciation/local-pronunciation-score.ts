import { createScorer, to16k, type Scorer, type SentenceScore } from 'pronunciada'
import wasmUrl from 'pronunciada/pronunciada-module.wasm?url'
import { readLocalFileBlob, readLocalUrlBlob } from '@/lib/offline/read-local-file-blob'
import { englishPhonesFor } from './english-g2p'
import { PRONUNCIATION_MODEL_FILES, pronunciationModelManager } from './pronunciation-model-manager'
import type { ScoreRecordingOutcome } from './score-recording'

let scorerPromise: Promise<Scorer> | null = null

async function readModelBytes(path: string) {
  const blob = await readLocalFileBlob(path)
  return new Uint8Array(await blob.arrayBuffer())
}

async function loadScorer() {
  if (!scorerPromise) {
    scorerPromise = (async () => {
      const status = await pronunciationModelManager.getStatus()
      if (!status.nativeAvailable || !status.installed || !status.storageDirectory) throw new Error('model_missing')
      const [model, bundle] = await Promise.all([
        readModelBytes(`${status.storageDirectory}/${PRONUNCIATION_MODEL_FILES[0]}`),
        readModelBytes(`${status.storageDirectory}/${PRONUNCIATION_MODEL_FILES[1]}`),
      ])
      return createScorer({
        lang: 'en',
        model,
        bundle,
        locateFile: (name) => name.endsWith('.wasm') ? wasmUrl : name,
      })
    })().catch((error) => {
      scorerPromise = null
      throw error
    })
  }
  return scorerPromise
}

export function resetPronunciationScorer() {
  scorerPromise = null
}

async function decodeRecording(audioUrl: string) {
  const blob = await readLocalUrlBlob(audioUrl)
  const buffer = await blob.arrayBuffer()
  const context = new AudioContext()
  try {
    const decoded = await context.decodeAudioData(buffer.slice(0))
    return await to16k(decoded)
  } finally {
    await context.close().catch(() => undefined)
  }
}

function yieldToUi() {
  return new Promise<void>((resolve) => {
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => resolve())
    else setTimeout(resolve, 0)
  })
}

export async function scoreLocalRecording(audioUrl: string, sentence: string, providedTarget?: unknown): Promise<ScoreRecordingOutcome> {
  const status = await pronunciationModelManager.getStatus()
  if (!status.installed) return { status: 'skipped', reason: 'model_missing' }
  const target = providedTarget ?? englishPhonesFor(sentence)
  if (!target) return { status: 'skipped', reason: 'target_failed' }
  let samples: Float32Array
  try {
    samples = await decodeRecording(audioUrl)
  } catch {
    return { status: 'skipped', reason: 'decode_failed' }
  }
  try {
    const scorer = await loadScorer()
    await yieldToUi()
    const raw = scorer.score(samples, target as object) as SentenceScore
    return {
      status: 'scored',
      result: {
        prob: Number(raw.prob ?? 0),
        words: (raw.words ?? []).map((word) => ({
          text: word.text,
          prob: Number(word.prob ?? 0),
          start: Number(word.start ?? 0),
          end: Number(word.end ?? 0),
          omitted: Boolean((word as { omitted?: boolean }).omitted),
        })),
      },
    }
  } catch {
    return { status: 'skipped', reason: 'score_failed' }
  }
}
