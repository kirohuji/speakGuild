// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useWarmupSessionStore } from '@/stores/warmup-session.store'

const playExample = vi.fn()
const stopExample = vi.fn()
let recordingSeq = 0

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('@/hooks/use-cached-audio', () => ({ useCachedAudio: () => ({ play: playExample, stop: stopExample }) }))
vi.mock('@/hooks/use-recording-playback-url', () => ({ useRecordingPlaybackUrl: (src?: string | null) => src ?? undefined }))
vi.mock('@/lib/native/vn-voice-input', () => ({ startBestNativeVoiceInput: vi.fn(async () => null) }))
vi.mock('@/lib/offline/user-recordings', () => ({
  saveUserRecording: vi.fn(async () => `blob:level-${++recordingSeq}`),
  resolveLocalRecording: vi.fn(async (reference: string) => reference),
}))
vi.mock('@/lib/local-pronunciation/score-recording', () => ({
  scoreDecompositionRecording: vi.fn(async () => ({ status: 'skipped', reason: 'score_failed' })),
  wordTone: (word: { omitted?: boolean; prob: number }) => word.omitted || word.prob < 0.4 ? 'low' : word.prob < 0.75 ? 'mid' : 'high',
}))
vi.mock('@/components/common/audio-line-waveform', () => ({ AudioLineWaveform: () => <div data-testid="line-waveform" /> }))

import { SentenceDecompositionCard } from '../sentence-decomposition-card'
import { scoreDecompositionRecording } from '@/lib/local-pronunciation/score-recording'

const levels = [
  { level: 1, label: '核心', en: 'The train is late.', zh: '火车晚点。' },
  { level: 2, label: '条件', en: 'If the train is late, I will call the hotel.', zh: '如果火车晚点，我会给酒店打电话。' },
  { level: 3, label: '完整', en: 'If the train is late, I will call the hotel and reschedule my reservation.', zh: '如果火车晚点，我会给酒店打电话并更改预订。' },
]

beforeEach(() => {
  recordingSeq = 0
  playExample.mockReset()
  stopExample.mockReset()
  vi.mocked(scoreDecompositionRecording).mockReset()
  vi.mocked(scoreDecompositionRecording).mockResolvedValue({ status: 'skipped', reason: 'score_failed' })
  useWarmupSessionStore.getState().clearSession()
  Object.defineProperty(HTMLMediaElement.prototype, 'paused', {
    configurable: true,
    get() { return this.dataset.paused !== 'false' },
  })
  HTMLMediaElement.prototype.play = vi.fn(function play(this: HTMLMediaElement) {
    this.dataset.paused = 'false'
    this.dispatchEvent(new Event('play'))
    return Promise.resolve()
  })
  HTMLMediaElement.prototype.pause = vi.fn(function pause(this: HTMLMediaElement) {
    this.dataset.paused = 'true'
    this.dispatchEvent(new Event('pause'))
  })
  class FakeMediaRecorder {
    state = 'inactive'
    mimeType = 'audio/webm'
    ondataavailable: ((event: { data: Blob }) => void) | null = null
    onstop: (() => void) | null = null
    start() { this.state = 'recording' }
    stop() {
      this.state = 'inactive'
      this.ondataavailable?.({ data: new Blob(['voice']) })
      this.onstop?.()
    }
    static isTypeSupported() { return true }
  }
  vi.stubGlobal('MediaRecorder', FakeMediaRecorder)
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: { getUserMedia: vi.fn(async () => ({ getTracks: () => [{ stop() {} }] })) },
  })
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  useWarmupSessionStore.getState().clearSession()
})

async function recordCurrentLevel() {
  fireEvent.click(screen.getByRole('button', { name: /practiceSession.decomp.record|practiceSession.decomp.reRecord/ }))
  fireEvent.click(await screen.findByRole('button', { name: /practiceSession.decomp.stop/ }))
  await screen.findByRole('button', { name: /vnSettings.playbackRecording/ })
}

it('starts at the first level for a new question', () => {
  render(<SentenceDecompositionCard title="拆解" levels={levels} stepId="sd-1" />)
  expect(screen.getByText('The train is late.')).toBeTruthy()
  expect(screen.queryByText('If the train is late, I will call the hotel and reschedule my reservation.')).toBeNull()
  expect(screen.getByRole('button', { name: /practiceSession.decomp.record/ })).toBeTruthy()
})

it('shows the full summary and hides recording after finishing and remounting', () => {
  const { unmount } = render(<SentenceDecompositionCard title="拆解" levels={levels} stepId="sd-1" />)
  fireEvent.click(screen.getByRole('button', { name: /practiceSession.decomp.nextLevel/ }))
  fireEvent.click(screen.getByRole('button', { name: /practiceSession.decomp.nextLevel/ }))
  fireEvent.click(screen.getByRole('button', { name: /practiceSession.decomp.complete/ }))
  expect(screen.getByText('If the train is late, I will call the hotel.')).toBeTruthy()
  unmount()

  render(<SentenceDecompositionCard title="拆解" levels={levels} stepId="sd-1" />)
  expect(screen.getByText('The train is late.')).toBeTruthy()
  expect(screen.getByText('If the train is late, I will call the hotel.')).toBeTruthy()
  expect(screen.getByText('If the train is late, I will call the hotel and reschedule my reservation.')).toBeTruthy()
  expect(screen.queryByRole('button', { name: /practiceSession.decomp.record/ })).toBeNull()
  expect(screen.queryByRole('button', { name: /practiceSession.decomp.nextLevel/ })).toBeNull()
  expect(screen.getByRole('button', { name: /practiceSession.warmupDrill.retryCurrent/ })).toBeTruthy()
})

it('opens reviewData directly on the read-only summary', () => {
  render(
    <SentenceDecompositionCard
      title="拆解"
      levels={levels}
      stepId="sd-review"
      reviewData={{ levelAudios: null }}
    />,
  )
  expect(screen.getByText('The train is late.')).toBeTruthy()
  expect(screen.getByText('If the train is late, I will call the hotel.')).toBeTruthy()
  expect(screen.queryByRole('button', { name: /practiceSession.decomp.record/ })).toBeNull()
  expect(screen.queryByRole('button', { name: /practiceSession.warmupDrill.retryCurrent/ })).toBeNull()
  expect(screen.getByRole('button', { name: /practiceSession.decomp.previousLevel/ })).toBeTruthy()
  expect(screen.getByText('practiceSession.sentenceDecomposition')).toBeTruthy()
  expect(screen.getByText('3/3')).toBeTruthy()
})

it('returns to the first level after retrying a completed question', () => {
  render(<SentenceDecompositionCard title="拆解" levels={levels} stepId="sd-1" />)
  fireEvent.click(screen.getByRole('button', { name: /practiceSession.decomp.nextLevel/ }))
  fireEvent.click(screen.getByRole('button', { name: /practiceSession.decomp.nextLevel/ }))
  fireEvent.click(screen.getByRole('button', { name: /practiceSession.decomp.complete/ }))

  fireEvent.click(screen.getByRole('button', { name: /practiceSession.warmupDrill.retryCurrent/ }))

  expect(screen.getByText('The train is late.')).toBeTruthy()
  expect(screen.queryByText('If the train is late, I will call the hotel and reschedule my reservation.')).toBeNull()
  expect(screen.getByRole('button', { name: /practiceSession.decomp.record/ })).toBeTruthy()
  expect(screen.getByText('1/3')).toBeTruthy()
  expect(useWarmupSessionStore.getState().stepStates['sd-1']).toBeUndefined()
})

it('hides the card header when the page already provides one', () => {
  render(<SentenceDecompositionCard title="拆解" levels={levels} stepId="sd-hide" hideHeader />)
  fireEvent.click(screen.getByRole('button', { name: /practiceSession.decomp.nextLevel/ }))
  fireEvent.click(screen.getByRole('button', { name: /practiceSession.decomp.nextLevel/ }))
  fireEvent.click(screen.getByRole('button', { name: /practiceSession.decomp.complete/ }))
  expect(screen.queryByText('practiceSession.sentenceDecomposition')).toBeNull()
  expect(screen.getByText('The train is late.')).toBeTruthy()
  expect(screen.getByRole('button', { name: /practiceSession.warmupDrill.retryCurrent/ })).toBeTruthy()
})

it('keeps recording when cloud scoring fails and shows the score hint', async () => {
  render(<SentenceDecompositionCard title="拆解" levels={levels} stepId="sd-score-failed" />)
  await recordCurrentLevel()
  expect(await screen.findByText('practiceSession.decomp.scoreFailed')).toBeTruthy()
  expect(screen.getByTestId('line-waveform')).toBeTruthy()
  expect(screen.queryByText('practiceSession.decomp.scoring')).toBeNull()
})

it('colors scored words and shows the sentence score after local scoring', async () => {
  vi.mocked(scoreDecompositionRecording).mockResolvedValue({
    status: 'scored',
    result: {
      prob: 0.81,
      words: [
        { text: 'The', prob: 0.92, start: 0, end: 0.2 },
        { text: 'train', prob: 0.55, start: 0.2, end: 0.5 },
        { text: 'is', prob: 0.2, start: 0.5, end: 0.7, omitted: true },
        { text: 'late.', prob: 0.88, start: 0.7, end: 1 },
      ],
    },
  })
  render(<SentenceDecompositionCard title="拆解" levels={levels} stepId="sd-score" />)
  await recordCurrentLevel()
  await waitFor(() => {
    expect(screen.getByText('The').className).toContain('text-emerald-600')
  })
  expect(screen.getByText('practiceSession.decomp.sentenceScore')).toBeTruthy()
  expect(screen.queryByText('practiceSession.decomp.scoring')).toBeNull()
  const words = ['The', 'train', 'is', 'late.'].map((text) => screen.getByText(text))
  expect(words[0].className).toContain('text-emerald-600')
  expect(words[1].className).toContain('text-amber-600')
  expect(words[2].className).toContain('text-red-500')
  expect(words[3].className).toContain('text-emerald-600')
  expect(screen.getByTestId('line-waveform')).toBeTruthy()
})

it('keeps the original sentence capitalization after scoring', async () => {
  vi.mocked(scoreDecompositionRecording).mockResolvedValue({
    status: 'scored',
    result: {
      prob: 0.81,
      words: [
        { text: 'the', prob: 0.92, start: 0, end: 0.2 },
        { text: 'train', prob: 0.55, start: 0.2, end: 0.5 },
        { text: 'is', prob: 0.2, start: 0.5, end: 0.7, omitted: true },
        { text: 'late', prob: 0.88, start: 0.7, end: 1 },
      ],
    },
  })
  render(<SentenceDecompositionCard title="拆解" levels={levels} stepId="sd-case" />)
  await recordCurrentLevel()
  expect(await screen.findByText('The')).toBeTruthy()
  expect(screen.getByText('late.')).toBeTruthy()
  expect(screen.queryByText('the')).toBeNull()
})

it('scans scored word colors along the sentence while the recording plays', async () => {
  vi.mocked(scoreDecompositionRecording).mockResolvedValue({
    status: 'scored',
    result: {
      prob: 0.81,
      words: [
        { text: 'The', prob: 0.92, start: 0, end: 0.2 },
        { text: 'train', prob: 0.55, start: 0.2, end: 0.5 },
        { text: 'is', prob: 0.2, start: 0.5, end: 0.7, omitted: true },
        { text: 'late.', prob: 0.88, start: 0.7, end: 1 },
      ],
    },
  })
  render(<SentenceDecompositionCard title="拆解" levels={levels} stepId="sd-scan" />)
  await recordCurrentLevel()
  await waitFor(() => {
    expect(screen.getByText('late.').className).toContain('text-emerald-600')
  })

  fireEvent.click(screen.getByRole('button', { name: /vnSettings.playbackRecording/ }))
  const audio = document.querySelector('audio') as HTMLAudioElement
  Object.defineProperty(audio, 'currentTime', { configurable: true, writable: true, value: 0.3 })
  fireEvent.timeUpdate(audio)

  expect(screen.getByText('The').className).toContain('text-emerald-600')
  const trainParts = screen.getAllByText('train')
  expect(trainParts.some((node) => node.className.includes('text-amber-600'))).toBe(true)
  expect(trainParts.some((node) => node.className.includes('text-foreground/35'))).toBe(true)
  expect(trainParts.every((node) => !node.className.includes('bg-primary/15'))).toBe(true)
  expect(screen.getByText('is').className).toContain('text-foreground/35')
  expect(screen.getByText('late.').className).toContain('text-foreground/35')
})

it('lets a submitted summary go back to previous levels in read-only mode', () => {
  render(<SentenceDecompositionCard title="拆解" levels={levels} stepId="sd-back" />)
  fireEvent.click(screen.getByRole('button', { name: /practiceSession.decomp.nextLevel/ }))
  fireEvent.click(screen.getByRole('button', { name: /practiceSession.decomp.nextLevel/ }))
  fireEvent.click(screen.getByRole('button', { name: /practiceSession.decomp.complete/ }))

  fireEvent.click(screen.getByRole('button', { name: /practiceSession.decomp.previousLevel/ }))
  expect(screen.getByText('If the train is late, I will call the hotel and reschedule my reservation.')).toBeTruthy()
  expect(screen.queryByRole('button', { name: /practiceSession.decomp.record/ })).toBeNull()
  expect(screen.getByText('3/3')).toBeTruthy()

  fireEvent.click(screen.getByRole('button', { name: /practiceSession.decomp.complete/ }))
  expect(screen.getByText('The train is late.')).toBeTruthy()
  expect(screen.getByRole('button', { name: /practiceSession.warmupDrill.retryCurrent/ })).toBeTruthy()
})

it('resets the playback button after moving to the next level', async () => {
  render(<SentenceDecompositionCard title="拆解" levels={levels} stepId="sd-play" />)
  await recordCurrentLevel()
  fireEvent.click(screen.getByRole('button', { name: /vnSettings.playbackRecording/ }))
  expect(screen.getByRole('button', { name: /vnSettings.pausePlayback/ })).toBeTruthy()

  fireEvent.click(screen.getByRole('button', { name: /practiceSession.decomp.nextLevel/ }))
  await recordCurrentLevel()
  expect(screen.getByRole('button', { name: /vnSettings.playbackRecording/ })).toBeTruthy()
  expect(screen.queryByRole('button', { name: /vnSettings.pausePlayback/ })).toBeNull()
})

const scoredLevel1 = {
  status: 'scored' as const,
  result: {
    prob: 0.81,
    words: [
      { text: 'The', prob: 0.92, start: 0, end: 0.2 },
      { text: 'train', prob: 0.55, start: 0.2, end: 0.5 },
      { text: 'is', prob: 0.2, start: 0.5, end: 0.7, omitted: true },
      { text: 'late.', prob: 0.88, start: 0.7, end: 1 },
    ],
  },
}

it('restores recordings, word colors and sentence score after leaving and coming back', async () => {
  vi.mocked(scoreDecompositionRecording).mockResolvedValue(scoredLevel1)
  const { unmount } = render(<SentenceDecompositionCard title="拆解" levels={levels} stepId="sd-restore" />)
  await recordCurrentLevel()
  await waitFor(() => {
    expect(screen.getByText('The').className).toContain('text-emerald-600')
  })
  fireEvent.click(screen.getByRole('button', { name: /practiceSession.decomp.nextLevel/ }))
  expect(screen.getByText('If the train is late, I will call the hotel.')).toBeTruthy()
  unmount()

  render(<SentenceDecompositionCard title="拆解" levels={levels} stepId="sd-restore" />)
  expect(screen.getByText('If the train is late, I will call the hotel.')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: /practiceSession.decomp.previousLevel/ }))
  expect(screen.getByRole('button', { name: /vnSettings.playbackRecording/ })).toBeTruthy()
  expect(screen.getByText('The').className).toContain('text-emerald-600')
  expect(screen.getByText('practiceSession.decomp.sentenceScore')).toBeTruthy()
  expect(useWarmupSessionStore.getState().decompositionProgress['sd-restore']?.levelAudios[0]).toBeTruthy()
})

it('restores scored review after finishing, leaving and coming back', async () => {
  vi.mocked(scoreDecompositionRecording).mockResolvedValue(scoredLevel1)
  const { unmount } = render(<SentenceDecompositionCard title="拆解" levels={levels} stepId="sd-history" />)
  await recordCurrentLevel()
  await waitFor(() => {
    expect(screen.getByText('late.').className).toContain('text-emerald-600')
  })
  fireEvent.click(screen.getByRole('button', { name: /practiceSession.decomp.nextLevel/ }))
  fireEvent.click(screen.getByRole('button', { name: /practiceSession.decomp.nextLevel/ }))
  fireEvent.click(screen.getByRole('button', { name: /practiceSession.decomp.complete/ }))
  unmount()

  render(<SentenceDecompositionCard title="拆解" levels={levels} stepId="sd-history" />)
  expect(screen.getByText('The').className).toContain('text-emerald-600')
  fireEvent.click(screen.getByRole('button', { name: /practiceSession.decomp.previousLevel/ }))
  fireEvent.click(screen.getByRole('button', { name: /practiceSession.decomp.previousLevel/ }))
  fireEvent.click(screen.getByRole('button', { name: /practiceSession.decomp.previousLevel/ }))
  expect(screen.getByText('1/3')).toBeTruthy()
  expect(screen.getByText('practiceSession.decomp.sentenceScore')).toBeTruthy()
  expect(screen.getByRole('button', { name: /vnSettings.playbackRecording/ })).toBeTruthy()
  expect(useWarmupSessionStore.getState().records.find((record) => record.stepId === 'sd-history')?.levelScores?.[0]?.prob).toBe(0.81)
})

it('keeps a late score in history after the question is already completed', async () => {
  let resolveScore: ((value: typeof scoredLevel1) => void) | undefined
  vi.mocked(scoreDecompositionRecording).mockImplementation(() => new Promise((resolve) => {
    resolveScore = resolve
  }))
  const { unmount } = render(<SentenceDecompositionCard title="拆解" levels={levels} stepId="sd-late" />)
  await recordCurrentLevel()
  fireEvent.click(screen.getByRole('button', { name: /practiceSession.decomp.nextLevel/ }))
  fireEvent.click(screen.getByRole('button', { name: /practiceSession.decomp.nextLevel/ }))
  fireEvent.click(screen.getByRole('button', { name: /practiceSession.decomp.complete/ }))
  resolveScore?.(scoredLevel1)
  await waitFor(() => {
    expect(useWarmupSessionStore.getState().records.find((record) => record.stepId === 'sd-late')?.levelScores?.[0]?.prob).toBe(0.81)
  })
  unmount()

  render(<SentenceDecompositionCard title="拆解" levels={levels} stepId="sd-late" />)
  expect(screen.getByText('The').className).toContain('text-emerald-600')
})

it('opens reviewData with saved pronunciation scores', () => {
  render(
    <SentenceDecompositionCard
      title="拆解"
      levels={levels}
      stepId="sd-review-score"
      reviewData={{
        levelAudios: { 0: 'blob:saved' },
        levelScores: { 0: scoredLevel1.result },
      }}
    />,
  )
  expect(screen.getByText('The').className).toContain('text-emerald-600')
  expect(screen.queryByText('practiceSession.decomp.sentenceScore')).toBeNull()
  expect(screen.queryByTestId('line-waveform')).toBeNull()
})

it('keeps overview waveforms off unless the admin review asks for them', () => {
  render(
    <SentenceDecompositionCard
      title="拆解"
      levels={levels}
      stepId="sd-review-wave"
      reviewData={{
        levelAudios: { 0: 'blob:l1', 1: 'blob:l2', 2: 'blob:l3' },
        levelScores: {
          0: scoredLevel1.result,
          1: scoredLevel1.result,
          2: scoredLevel1.result,
        },
      }}
    />,
  )
  expect(screen.queryByTestId('line-waveform')).toBeNull()
})

it('shows a recorded waveform under each overview sentence in admin review', () => {
  render(
    <SentenceDecompositionCard
      title="拆解"
      levels={levels}
      stepId="sd-admin-wave"
      showOverviewWaveform
      reviewData={{
        levelAudios: { 0: 'blob:l1', 1: 'blob:l2', 2: 'blob:l3' },
        levelScores: {
          0: scoredLevel1.result,
          1: scoredLevel1.result,
          2: scoredLevel1.result,
        },
      }}
    />,
  )
  expect(screen.getAllByTestId('line-waveform')).toHaveLength(3)
})

it('plays only one overview recording at a time without native mute or speed controls', async () => {
  render(<SentenceDecompositionCard title="拆解" levels={levels} stepId="sd-overview" />)
  await recordCurrentLevel()
  fireEvent.click(screen.getByRole('button', { name: /practiceSession.decomp.nextLevel/ }))
  await recordCurrentLevel()
  fireEvent.click(screen.getByRole('button', { name: /practiceSession.decomp.nextLevel/ }))
  await recordCurrentLevel()
  fireEvent.click(screen.getByRole('button', { name: /practiceSession.decomp.complete/ }))

  const players = Array.from(document.querySelectorAll('audio'))
  expect(players).toHaveLength(3)
  for (const player of players) {
    expect(player.hasAttribute('controls')).toBe(false)
  }
  expect(screen.queryByRole('button', { name: /mute|unmute|playback speed|倍速|静音/i })).toBeNull()

  const playButtons = screen.getAllByRole('button', { name: /vnSettings.playbackRecording/ })
  expect(playButtons).toHaveLength(3)
  fireEvent.click(playButtons[0])
  expect(screen.getAllByRole('button', { name: /vnSettings.pausePlayback/ })).toHaveLength(1)
  fireEvent.click(screen.getAllByRole('button', { name: /vnSettings.playbackRecording/ })[0])
  await waitFor(() => {
    expect(players[0].paused).toBe(true)
    expect(players[1].paused).toBe(false)
    expect(screen.getAllByRole('button', { name: /vnSettings.pausePlayback/ })).toHaveLength(1)
  })
})
