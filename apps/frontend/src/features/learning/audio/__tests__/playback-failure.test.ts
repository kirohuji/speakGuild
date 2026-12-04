import { afterEach, expect, it, vi } from 'vitest'
import { PlaybackFailure, playbackFailureMessage, reportPlaybackFailure } from '../playback-failure'

afterEach(() => vi.restoreAllMocks())
it('keeps the actionable message and code from a plain Capacitor rejection', () => {
  const failure = PlaybackFailure.from({ code: 'ASSET_UNAVAILABLE', message: '音频未缓存' }, 'session.load')
  expect(failure).toMatchObject({ code: 'ASSET_UNAVAILABLE', stage: 'session.load', message: '音频未缓存' })
  expect(playbackFailureMessage(failure)).toBe('音频未缓存')
})
it('preserves cancellation so closing a dialog does not become a playback failure', () => {
  const failure = PlaybackFailure.from(new DOMException('cancelled', 'AbortError'), 'manifest.export')
  expect(failure.name).toBe('AbortError')
})
it('logs the original stage and code on one searchable console line', () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => undefined)
  const failure = new PlaybackFailure('PLUGIN_VERSION_MISMATCH', '请更新 iOS App', 'connect', { protocolVersion: 1 })
  reportPlaybackFailure(failure, { itemIndex: 0 })
  const message = log.mock.calls[0][0] as string
  expect(message).toContain('[MANYU_LEARNING_AUDIO] failure ')
  expect(JSON.parse(message.slice(message.indexOf('{')))).toMatchObject({
    stage: 'connect', code: 'PLUGIN_VERSION_MISMATCH', message: '请更新 iOS App', protocolVersion: 1, itemIndex: 0,
  })
})
