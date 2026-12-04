import { audioDiag } from '@/lib/offline/audio-playback-diag'
import { resolvePlaybackAudio } from '@/lib/offline/playback-audio'
import { synthesizeAsset } from '@/lib/tts-api'
import { usePreferencesStore } from '@/stores/preferences.store'
import type { PlaybackSegment } from './immersive-player.types'
import type {
  ImmersiveAudioTransport,
  ImmersiveNativeEvent,
  ImmersivePlaybackVisualState,
  MediaMetadataLabels,
  QueuePlayItem,
} from './immersive-audio.transport'
import {
  immersiveLog,
  normalizeImmersivePlaybackRate,
} from './immersive-audio.transport'

export type {
  ImmersiveAudioTransport,
  ImmersiveNativeEvent,
  ImmersivePlaybackVisualState,
  MediaMetadataLabels,
  QueuePlayItem,
}

let nativeEventHandler: ((event: ImmersiveNativeEvent) => void) | null = null

let queueItems: QueuePlayItem[] = []
let queueIndex = -1
let activeAssetId: string | null = null
let playEpoch = 0
let activePlaybackRate = 1
let lastKnownPosition = 0
let lastKnownDuration = 0
let trackWaiter: { assetId: string; resolve: () => void; reject: (error: Error) => void } | null = null

/** @deprecated Capgo artwork path removed; kept for test imports. */
export function resetImmersiveArtworkCacheForTests() {}

let htmlAudio: HTMLAudioElement | null = null

const resolveCache = new Map<string, Promise<string | null>>()

let visualState: ImmersivePlaybackVisualState = { state: 'idle', media: null }
const visualStateListeners = new Set<(state: ImmersivePlaybackVisualState) => void>()

function publishVisualState(state: ImmersivePlaybackVisualState) {
  visualState = state
  visualStateListeners.forEach((listener) => listener(state))
}

function segmentCacheKey(segment: PlaybackSegment) {
  return `${segment.id}:${segment.audioUrl ?? ''}`
}

function emitNativeEvent(event: ImmersiveNativeEvent) {
  immersiveLog('native.event', event as unknown as Record<string, unknown>)
  nativeEventHandler?.(event)
}

function settleTrack(error?: Error) {
  const waiter = trackWaiter
  if (!waiter) return
  trackWaiter = null
  if (error) waiter.reject(error)
  else waiter.resolve()
}

/** Prefetch no-op — LearningAudio owns iOS Now Playing artwork. */
export async function warmupImmersiveArtwork(): Promise<string | null> {
  return null
}

async function resolveSegmentUrl(segment: PlaybackSegment, allowTts: boolean): Promise<string | null> {
  // HTMLAudioElement in WebView needs a WebView-readable URL, not file://.
  const asFileUri = false
  if (segment.audioUrl?.trim()) {
    const key = segmentCacheKey(segment)
    const cached = resolveCache.get(key)
    if (cached) return cached

    const pending = (async () => {
      audioDiag('immersive.resolve', {
        segmentId: segment.id,
        url: segment.audioUrl,
        asFileUri,
      })
      immersiveLog('resolve', { segmentId: segment.id, asFileUri, hasUrl: true })
      return resolvePlaybackAudio({ url: segment.audioUrl!, role: 'immersive_audio', asFileUri })
    })()
    resolveCache.set(key, pending)
    try {
      return await pending
    } catch (error) {
      resolveCache.delete(key)
      throw error
    }
  }

  if (!allowTts) {
    immersiveLog('resolve.skip_tts', { segmentId: segment.id })
    return null
  }

  const { ttsBackend } = usePreferencesStore.getState()
  const result = await synthesizeAsset({
    text: segment.text,
    provider: ttsBackend.provider,
    model: ttsBackend.model,
    voiceId: ttsBackend.voiceId,
    params: ttsBackend.params,
    bizType: 'immersive_player',
    bizId: segment.id,
  })
  audioDiag('immersive.resolve_tts', {
    segmentId: segment.id,
    url: result.url,
    assetId: result.assetId,
    asFileUri,
  })
  immersiveLog('resolve.tts', { segmentId: segment.id, assetId: result.assetId })
  return resolvePlaybackAudio({
    url: result.url,
    assetId: result.assetId,
    role: 'immersive_audio',
    asFileUri,
  })
}

async function playWebQueue(items: QueuePlayItem[], startIndex: number, playbackRate: number) {
  const item = items[startIndex]
  if (!item) throw new Error('Empty queue')
  queueItems = items
  queueIndex = startIndex
  activeAssetId = item.assetId
  activePlaybackRate = playbackRate

  if (htmlAudio) {
    htmlAudio.pause()
    htmlAudio.onended = null
    htmlAudio.onerror = null
  }

  const audio = new Audio(item.fileUrl)
  htmlAudio = audio
  audio.playbackRate = playbackRate
  publishVisualState({ state: 'loading', media: audio })

  const completion = new Promise<void>((resolve, reject) => {
    trackWaiter = {
      assetId: item.assetId,
      resolve: () => {
        trackWaiter = null
        resolve()
      },
      reject: (error) => {
        trackWaiter = null
        reject(error)
      },
    }
    audio.onended = () => {
      immersiveLog('web.complete', { assetId: item.assetId })
      emitNativeEvent({ type: 'complete', assetId: item.assetId })
      publishVisualState({ state: 'idle', media: null })
      activeAssetId = null
      settleTrack()
    }
    audio.onerror = () => {
      settleTrack(new Error('Audio playback failed'))
    }
  })

  immersiveLog('web.play', { assetId: item.assetId, index: startIndex })
  await audio.play()
  publishVisualState({ state: 'playing', media: audio })
  await completion
}

async function playWebAdjacent(delta: 1 | -1): Promise<boolean> {
  const nextIndex = queueIndex + delta
  if (nextIndex < 0 || nextIndex >= queueItems.length) return false
  const epoch = playEpoch
  await playWebQueue(queueItems, nextIndex, activePlaybackRate)
  return epoch === playEpoch
}

function createTransport(): ImmersiveAudioTransport {
  return {
    async resolve(segment, options) {
      return resolveSegmentUrl(segment, options?.allowTts !== false)
    },

    async armQueue(items, options) {
      const startIndex = options?.startIndex ?? 0
      if (!items.length || startIndex < 0 || startIndex >= items.length) {
        throw new Error('Invalid armQueue items/startIndex')
      }

      queueItems = items
      queueIndex = startIndex
      const start = items[startIndex]
      immersiveLog('lockscreen.arm', {
        count: items.length,
        startIndex,
        assetId: start.assetId,
      })
      activeAssetId = start.assetId
      lastKnownPosition = 0
      lastKnownDuration = 0
      publishVisualState({ state: 'paused', media: null })
    },

    async preArmCard(item) {
      immersiveLog('preArmCard.skip', { assetId: item.assetId, note: 'LearningAudio_owns_ios_np' })
    },

    async playQueue(items, options) {
      const startIndex = options?.startIndex ?? 0
      const playbackRate = normalizeImmersivePlaybackRate(options?.playbackRate)
      ++playEpoch
      activePlaybackRate = playbackRate
      settleTrack()

      if (!items.length || startIndex < 0 || startIndex >= items.length) {
        throw new Error('Invalid playQueue items/startIndex')
      }

      queueItems = items
      queueIndex = startIndex
      immersiveLog('playQueue', {
        count: items.length,
        startIndex,
        assetId: items[startIndex].assetId,
        playbackRate,
      })
      await playWebQueue(items, startIndex, playbackRate)
    },

    async queueNext() {
      const nextIndex = queueIndex + 1
      if (nextIndex >= queueItems.length) {
        immersiveLog('queueNext.eof', { queueIndex, count: queueItems.length })
        return false
      }
      immersiveLog('queueNext', { from: queueIndex, to: nextIndex })
      ++playEpoch
      return playWebAdjacent(1)
    },

    async queuePrevious() {
      const prevIndex = queueIndex - 1
      if (prevIndex < 0) {
        immersiveLog('queuePrevious.bof', { queueIndex })
        return false
      }
      immersiveLog('queuePrevious', { from: queueIndex, to: prevIndex })
      ++playEpoch
      return playWebAdjacent(-1)
    },

    async pause() {
      immersiveLog('transport.pause.enter', {
        assetId: activeAssetId,
        queueIndex,
        jsPosition: lastKnownPosition,
        jsDuration: lastKnownDuration,
        visualState: visualState.state,
      })
      if (htmlAudio) {
        lastKnownPosition = htmlAudio.currentTime
        lastKnownDuration = Number.isFinite(htmlAudio.duration) ? htmlAudio.duration : lastKnownDuration
        htmlAudio.pause()
        immersiveLog('transport.pause.webDone', {
          assetId: activeAssetId,
          player: lastKnownPosition,
          duration: lastKnownDuration,
        })
      }
      publishVisualState({ state: 'paused', media: htmlAudio })
    },

    async resume() {
      immersiveLog('transport.resume.enter', {
        assetId: activeAssetId,
        queueIndex,
        jsPosition: lastKnownPosition,
        jsDuration: lastKnownDuration,
        visualState: visualState.state,
      })
      if (visualState.state === 'playing') {
        immersiveLog('transport.resume.skip', { reason: 'already_playing', assetId: activeAssetId })
        return true
      }
      if (!htmlAudio) return false
      try {
        await htmlAudio.play()
      } catch {
        return false
      }
      publishVisualState({ state: 'playing', media: htmlAudio })
      return true
    },

    async stop(options) {
      immersiveLog('stop', { clearSession: options?.clearSession !== false, assetId: activeAssetId })
      playEpoch += 1
      settleTrack()
      if (htmlAudio) {
        htmlAudio.pause()
        htmlAudio.onended = null
        htmlAudio.onerror = null
        htmlAudio = null
      }
      activeAssetId = null
      lastKnownPosition = 0
      lastKnownDuration = 0
      if (options?.clearSession !== false) {
        queueItems = []
        queueIndex = -1
      }
      publishVisualState({ state: 'idle', media: null })
    },

    async setRate(playbackRate) {
      activePlaybackRate = normalizeImmersivePlaybackRate(playbackRate)
      immersiveLog('setRate', { playbackRate: activePlaybackRate, assetId: activeAssetId })
      if (htmlAudio) htmlAudio.playbackRate = activePlaybackRate
    },

    async seekTo(seconds: number) {
      if (!Number.isFinite(seconds)) return
      immersiveLog('seekTo', { seconds, assetId: activeAssetId, duration: lastKnownDuration })
      if (!htmlAudio) return
      const duration = Number.isFinite(htmlAudio.duration) ? htmlAudio.duration : 0
      const clamped = duration > 0 ? Math.min(Math.max(0, seconds), duration) : Math.max(0, seconds)
      htmlAudio.currentTime = clamped
      lastKnownPosition = clamped
      lastKnownDuration = duration > 0 ? duration : lastKnownDuration
    },

    hasResumableAsset() {
      return Boolean(activeAssetId || htmlAudio)
    },

    getActiveAssetId() {
      return activeAssetId
    },

    getQueueIndex() {
      return queueIndex
    },

    setNativeEventHandler(handler) {
      nativeEventHandler = handler
    },

    clearResolveCache() {
      resolveCache.clear()
    },

    async clearSession() {
      immersiveLog('clearSession')
      playEpoch += 1
      settleTrack()
      activeAssetId = null
      queueItems = []
      queueIndex = -1
      lastKnownPosition = 0
      lastKnownDuration = 0
      if (htmlAudio) {
        htmlAudio.pause()
        htmlAudio.onended = null
        htmlAudio.onerror = null
        htmlAudio = null
      }
      publishVisualState({ state: 'idle', media: null })
    },

    subscribeVisualState(listener) {
      visualStateListeners.add(listener)
      listener(visualState)
      return () => {
        visualStateListeners.delete(listener)
      }
    },
  }
}

export const immersivePlaybackService: ImmersiveAudioTransport = createTransport()
