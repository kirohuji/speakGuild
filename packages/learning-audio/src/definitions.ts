import type { PluginListenerHandle } from '@capacitor/core'

export type PlaybackSettings = {
  contentMode: 'word' | 'wordExample' | 'example'
  loopMode: 'off' | 'item' | 'all'
  speechRate: 0.75 | 1 | 1.25 | 1.5
  itemGapMs: 1000 | 2000 | 3000 | 5000
  accent: 'us' | 'uk'
  repeatCount?: 1 | 2 | 3
  autoNext?: boolean
  wordExampleGapMs?: 1000 | 2000 | 3000 | 5000
}

export const DEFAULT_PLAYBACK_SETTINGS: PlaybackSettings = {
  contentMode: 'wordExample', loopMode: 'off', speechRate: 1, itemGapMs: 2000, accent: 'us',
}

/** Continuous-session defaults: speechRate + loopMode matter; content fields are ignored natively. */
export const DEFAULT_CONTINUOUS_PLAYBACK_SETTINGS: PlaybackSettings = {
  contentMode: 'example', loopMode: 'off', speechRate: 1, itemGapMs: 1000, accent: 'us', autoNext: false,
}

export type AudioAssetDescriptor = {
  id: string
  revision: string
  sha256?: string
  fileExtension?: string
  localRelativePath?: string
  archive?: { archiveRelativePath: string; entryPath: string }
}

export type LearningEntry = {
  id: string
  sourceIndex?: number
  title: string
  meaning?: string
  exampleText?: string
  wordUsAssetId?: string
  wordUkAssetId?: string
  exampleAssetId?: string
  examples?: { assetId: string; text?: string }[]
}

/** Sentence cue for continuous (listening-pack) sessions — drives lock-screen title + remote prev/next. */
export type PlaybackCue = {
  startMs: number
  endMs: number
  text: string
  translation?: string
}

export type LearningManifestMode = 'notebook' | 'continuous'

export type LearningManifest = {
  version: 1
  id: string
  ownerId: string
  title: string
  /** Defaults to notebook when omitted (backward compatible). */
  mode?: LearningManifestMode
  /** Continuous mode only: transcript cues for Now Playing + remote skip. */
  cues?: PlaybackCue[]
  entries: LearningEntry[]
  assets: Record<string, AudioAssetDescriptor>
  /** Compatibility fields for earlier protocol-2 binaries; playback is always local. */
  allowsNetwork: false
  allowsCellular: false
}

export type TimelineSpan = { kind: 'word' | 'example' | 'gap'; startMs: number; endMs: number }

export type PlaybackSnapshot = {
  protocolVersion: 2
  engineId: string
  sessionId: string | null
  ownerId: string | null
  seq: number
  status: 'idle' | 'preparing' | 'paused' | 'playing' | 'waiting' | 'ended' | 'failed'
  desiredPlaying: boolean
  isSeeking: boolean
  previewAssetId?: string | null
  previewState?: 'preparing' | 'playing' | 'paused' | null
  itemId: string | null
  runId: string | null
  itemIndex: number
  itemCount: number
  title: string | null
  meaning: string | null
  exampleText: string | null
  positionMs: number
  durationMs: number
  spans: TimelineSpan[]
  /** Continuous mode: current cue index for UI sync. */
  cueIndex?: number | null
  activeSettings: PlaybackSettings
  pendingSettings: PlaybackSettings | null
  bufferedItemCount: number
  sleepDeadlineEpochMs: number | null
  reason: string | null
  error: { code: string; message: string } | null
}

export type PlaybackAction =
  | { type: 'play' | 'pause' | 'nextItem' | 'previousItem' | 'replayItem' | 'stop' | 'retry' }
  | { type: 'selectItem'; itemId: string }
  | { type: 'seek'; runId: string; positionMs: number }
  | { type: 'updateSettings'; settings: Partial<PlaybackSettings> }
  | { type: 'setSleepTimer'; minutes: 0 | 15 | 30 | 60 }
  | { type: 'previewExample'; assetId: string }
  | { type: 'cancelPreview' }

export interface LearningAudioPlugin {
  getCapabilities(): Promise<{
    supported: boolean
    protocolVersion: number
    nativeBuild: string
    nowPlayingMode?: 'playerAnchored' | 'scrubberLocked' | 'playerClock' | 'playerTimeline' | 'boundaryClock' | 'legacyManual'
  }>
  loadSession(input: {
    requestId: string
    manifestRelativePath: string
    initialSettings: PlaybackSettings
    startItemId?: string
    fallbackStartItemId?: string
  }): Promise<{ snapshot: PlaybackSnapshot }>
  command(input: {
    requestId: string
    sessionId: string
    action: PlaybackAction
  }): Promise<{ snapshot: PlaybackSnapshot }>
  getSnapshot(): Promise<{ snapshot: PlaybackSnapshot }>
  isPathInUse(input: { relativePath: string }): Promise<{ inUse: boolean }>
  addListener(event: 'snapshot', listener: (snapshot: PlaybackSnapshot) => void): Promise<PluginListenerHandle>
}
