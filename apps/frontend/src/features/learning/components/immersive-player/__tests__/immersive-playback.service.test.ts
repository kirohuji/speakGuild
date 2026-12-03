import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/offline/playback-audio', () => ({
  resolvePlaybackAudio: vi.fn(async ({ url }: { url: string }) => `https://resolved.test/${url}`),
}))

vi.mock('@/lib/offline/audio-playback-diag', () => ({
  audioDiag: () => undefined,
}))

vi.mock('@/lib/tts-api', () => ({
  synthesizeAsset: vi.fn(async () => ({ url: 'https://tts.test/x.mp3', assetId: 'tts-1' })),
}))

const playMock = vi.fn(async () => undefined)
const pauseMock = vi.fn()

vi.stubGlobal('Audio', class {
  playbackRate = 1
  currentTime = 0
  duration = 4
  onended: ((ev: Event) => void) | null = null
  onerror: ((ev: Event) => void) | null = null
  play = playMock
  pause = pauseMock
  constructor(public src: string) {}
})

const { resolvePlaybackAudio } = await import('@/lib/offline/playback-audio')
const { immersivePlaybackService } = await import('../immersive-playback.service')

describe('immersivePlaybackService web transport', () => {
  beforeEach(async () => {
    playMock.mockClear()
    pauseMock.mockClear()
    vi.mocked(resolvePlaybackAudio).mockClear()
    await immersivePlaybackService.stop({ clearSession: true })
    immersivePlaybackService.clearResolveCache()
  })

  it('resolves segment audio for HTML playback', async () => {
    const url = await immersivePlaybackService.resolve({
      id: 'seg-a',
      text: 'hello',
      audioUrl: 'a.mp3',
    } as never)
    expect(url).toBe('https://resolved.test/a.mp3')
    expect(resolvePlaybackAudio).toHaveBeenCalledWith(expect.objectContaining({
      url: 'a.mp3',
      asFileUri: false,
    }))
  })

  it('arms queue without Capgo', async () => {
    await immersivePlaybackService.armQueue([
      { assetId: 'immersive:a', fileUrl: 'https://a.mp3', title: 'A', segmentId: 'a' },
    ])
    expect(immersivePlaybackService.getActiveAssetId()).toBe('immersive:a')
    expect(immersivePlaybackService.getQueueIndex()).toBe(0)
  })

  it('plays via HTMLAudioElement', async () => {
    const playPromise = immersivePlaybackService.playQueue([
      { assetId: 'immersive:a', fileUrl: 'https://a.mp3', title: 'A', segmentId: 'a' },
    ])
    await vi.waitFor(() => expect(playMock).toHaveBeenCalled())
    expect(immersivePlaybackService.getActiveAssetId()).toBe('immersive:a')
    // Complete the track so playQueue resolves.
    const media = (immersivePlaybackService as unknown as {
      // peek via subscribe
    })
    void media
    // Trigger ended through pause/stop path instead if needed
    await immersivePlaybackService.stop({ clearSession: true })
    await expect(playPromise).resolves.toBeUndefined()
  })

  it('pause and resume use HTML audio', async () => {
    const playPromise = immersivePlaybackService.playQueue([
      { assetId: 'immersive:a', fileUrl: 'https://a.mp3', title: 'A', segmentId: 'a' },
    ])
    await vi.waitFor(() => expect(playMock).toHaveBeenCalled())
    await immersivePlaybackService.pause()
    expect(pauseMock).toHaveBeenCalled()
    playMock.mockClear()
    const ok = await immersivePlaybackService.resume()
    expect(ok).toBe(true)
    expect(playMock).toHaveBeenCalled()
    await immersivePlaybackService.stop({ clearSession: true })
    await expect(playPromise).resolves.toBeUndefined()
  })
})
