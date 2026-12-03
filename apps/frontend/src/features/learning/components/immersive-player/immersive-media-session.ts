/**
 * @deprecated iOS Now Playing is owned by `@manyu/learning-audio`.
 * Capgo media-session / native-audio have been removed. Stub kept for old imports.
 */

export type ImmersiveMediaSessionHandlers = {
  play: () => void
  pause: () => void
  next: () => void
  prev: () => void
  seekTo: (seconds: number) => void
}

export async function setMediaSessionMeta(_options: {
  title?: string
  artist?: string
  album?: string
  artworkSrc?: string
}) {
  // no-op — MediaSession removed from Immersive path
}

export async function setMediaSessionPosition(_options: {
  position: number
  duration?: number
  playbackRate?: number
}) {
  // no-op
}

export async function setMediaSessionPlaying() {
  // no-op
}

export async function setMediaSessionPaused() {
  // no-op
}

export async function clearMediaSession() {
  // no-op
}

export async function ensureMediaSessionHandlers(_handlers: ImmersiveMediaSessionHandlers) {
  // no-op
}

/** Test helper */
export function resetMediaSessionForTests() {
  // no-op
}
