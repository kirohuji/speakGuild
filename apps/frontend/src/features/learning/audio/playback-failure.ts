/** Preserves Capacitor's plain-object errors as well as JavaScript exceptions. */
export class PlaybackFailure extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly stage: string,
    public readonly details?: Record<string, unknown>,
  ) { super(message); this.name = 'PlaybackFailure' }

  static from(error: unknown, stage: string): PlaybackFailure {
    if (error instanceof PlaybackFailure) return error
    const value = error as { code?: unknown; message?: unknown; name?: unknown } | null
    const code = typeof value?.code === 'string' ? value.code : typeof value?.name === 'string' ? value.name : 'PLAYBACK_FAILED'
    const message = typeof value?.message === 'string' ? value.message : typeof error === 'string' ? error : '音频播放失败，请重试'
    const failure = new PlaybackFailure(code, message, stage)
    if (value?.name === 'AbortError') failure.name = 'AbortError'
    return failure
  }
}

export function playbackFailureMessage(error: unknown): string {
  return PlaybackFailure.from(error, 'player').message
}

export function reportPlaybackFailure(error: PlaybackFailure, context: Record<string, unknown>) {
  // One line is visible in WebView/Xcode logs, rather than an unexpanded object or Sentry breadcrumb alone.
  console.error('[MANYU_LEARNING_AUDIO] failure ' + JSON.stringify({
    stage: error.stage, code: error.code, message: error.message, ...error.details, ...context,
  }))
}
