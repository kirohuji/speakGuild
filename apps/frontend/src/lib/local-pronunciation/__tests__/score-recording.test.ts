import { afterEach, beforeEach, expect, it, vi } from 'vitest'

vi.mock('@/lib/offline/read-local-file-blob', () => ({
  readLocalFileBlob: vi.fn(),
  readLocalUrlBlob: vi.fn(async () => new Blob(['voice'], { type: 'audio/webm' })),
}))

vi.mock('@/lib/pronunciation-eval-api', () => ({
  scorePronunciationWithCloud: vi.fn(),
}))

vi.mock('../local-pronunciation-score', () => ({
  scoreLocalRecording: vi.fn(),
  resetPronunciationScorer: vi.fn(),
}))

import { scorePronunciationWithCloud } from '@/lib/pronunciation-eval-api'
import { scoreLocalRecording } from '../local-pronunciation-score'
import { scoreDecompositionRecording } from '../score-recording'

beforeEach(() => {
  vi.mocked(scorePronunciationWithCloud).mockReset()
  vi.mocked(scoreLocalRecording).mockReset()
  vi.stubGlobal('navigator', { onLine: true })
})

afterEach(() => {
  vi.unstubAllGlobals()
})

it('uses cloud scores when Tencent evaluation succeeds', async () => {
  vi.mocked(scorePronunciationWithCloud).mockResolvedValue({
    prob: 0.81,
    words: [{ text: 'The', prob: 0.92, start: 0, end: 0.2 }],
  })

  await expect(scoreDecompositionRecording('blob:level-1', 'The train is late.')).resolves.toEqual({
    status: 'scored',
    result: {
      prob: 0.81,
      words: [{ text: 'The', prob: 0.92, start: 0, end: 0.2, omitted: false }],
    },
  })
  expect(scoreLocalRecording).not.toHaveBeenCalled()
})

it('falls back to the local model when cloud scoring fails on network', async () => {
  vi.mocked(scorePronunciationWithCloud).mockRejectedValue(Object.assign(new Error('offline'), { kind: 'network' }))
  vi.mocked(scoreLocalRecording).mockResolvedValue({
    status: 'scored',
    result: {
      prob: 0.7,
      words: [{ text: 'The', prob: 0.7, start: 0, end: 0.2 }],
    },
  })

  await expect(scoreDecompositionRecording('blob:level-1', 'The train is late.')).resolves.toEqual({
    status: 'scored',
    result: {
      prob: 0.7,
      words: [{ text: 'The', prob: 0.7, start: 0, end: 0.2 }],
    },
  })
  expect(scoreLocalRecording).toHaveBeenCalledOnce()
})

it('uses the local model while offline without contacting the cloud', async () => {
  vi.stubGlobal('navigator', { onLine: false })
  vi.mocked(scoreLocalRecording).mockResolvedValue({
    status: 'skipped',
    reason: 'model_missing',
  })

  await expect(scoreDecompositionRecording('blob:level-1', 'The train is late.')).resolves.toEqual({
    status: 'skipped',
    reason: 'model_missing',
  })
  expect(scorePronunciationWithCloud).not.toHaveBeenCalled()
  expect(scoreLocalRecording).toHaveBeenCalledOnce()
})

it('does not fall back to local scoring for unauthorized cloud errors', async () => {
  vi.mocked(scorePronunciationWithCloud).mockRejectedValue(Object.assign(new Error('sign in again'), { kind: 'unauthorized' }))

  await expect(scoreDecompositionRecording('blob:level-1', 'The train is late.')).resolves.toEqual({
    status: 'skipped',
    reason: 'score_failed',
  })
  expect(scoreLocalRecording).not.toHaveBeenCalled()
})
