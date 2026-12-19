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
vi.mock('@/lib/offline/user-recordings', () => ({ saveUserRecording: vi.fn(async () => `blob:level-${++recordingSeq}`) }))
vi.mock('@/lib/native/vn-voice-input', () => ({ startBestNativeVoiceInput: vi.fn(async () => null) }))

import { SentenceDecompositionCard } from '../sentence-decomposition-card'

const levels = [
  { level: 1, label: '核心', en: 'The train is late.', zh: '火车晚点。' },
  { level: 2, label: '条件', en: 'If the train is late, I will call the hotel.', zh: '如果火车晚点，我会给酒店打电话。' },
  { level: 3, label: '完整', en: 'If the train is late, I will call the hotel and reschedule my reservation.', zh: '如果火车晚点，我会给酒店打电话并更改预订。' },
]

beforeEach(() => {
  recordingSeq = 0
  playExample.mockReset()
  stopExample.mockReset()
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
