import type { LearningManifest, PlaybackAction, PlaybackSettings, PlaybackSnapshot } from '@manyu/learning-audio'
import type { ListeningQueueEngineOptions, ListeningQueueEngineState, PlaylistBinding } from '../components/immersive-player/listening-queue.engine'
import type { ImmersivePlaybackVisualState } from '../components/immersive-player/immersive-audio.transport'
import type { ImmersivePlaybackSettings, ImmersivePlayerExample } from '../components/immersive-player/immersive-player.types'
import { useImmersiveSessionStore } from '../components/immersive-player/immersive-session.store'
import { toLocalExpressionListRequest } from '../components/immersive-player/immersive-notebook-playlist'
import { buildSessionManifest } from './build-session-manifest'
import { learningAudioClient } from './learning-audio.client'
import { audioAssetId } from './manifest-model'
import { PlaybackFailure, reportPlaybackFailure } from './playback-failure'

export function toNativePlaybackSettings(settings: ImmersivePlaybackSettings): PlaybackSettings {
  if (!settings.playMainText && !settings.playExample) throw new Error('没有可播放的内容')
  return {
    contentMode: settings.playMainText ? (settings.playExample ? 'wordExample' : 'word') : 'example',
    loopMode: settings.repeatPerItem === 'infinite' ? 'item' : settings.loopQueue ? 'all' : 'off',
    repeatCount: settings.repeatPerItem === 'infinite' ? 1 : settings.repeatPerItem,
    autoNext: settings.autoNext,
    speechRate: settings.playbackRate,
    itemGapMs: settings.pauseGapSeconds * 1000 as PlaybackSettings['itemGapMs'],
    wordExampleGapMs: settings.pauseGapSeconds * 1000 as PlaybackSettings['wordExampleGapMs'],
    accent: settings.accent,
  }
}

let handoff: Promise<void> | null = null

/** One migration barrier: old Capgo must finish clearing its card before the new session writes one. */
async function claimNativeTransport(options: ListeningQueueEngineOptions) {
  if (!handoff) handoff = (async () => {
    await learningAudioClient.connect()
    await learningAudioClient.refresh()
    if (!learningAudioClient.getSnapshot()?.sessionId) await options.transport.stop({ clearSession: true })
  })().catch(error => { handoff = null; throw error })
  await handoff
}

/** Adapts the original dialog's controls. All audio progression and timers remain native. */
export class NativeImmersiveEngine {
  readonly backend = 'native' as const
  private binding: PlaylistBinding | null = null
  private manifest: LearningManifest | null = null
  private sessionId: string | null = null
  private preparing: Promise<void> | null = null
  private contextKey: string | null = null
  private work: AbortController | null = null
  private disposed = false
  private action = 0
  private reportedIndex = -1
  private errorKey: string | null = null
  private state: ListeningQueueEngineState = {
    status: 'idle', absoluteIndex: 0, currentItemId: null, currentSegment: null, errorMessage: null, gapActive: false,
  }
  private visual: ImmersivePlaybackVisualState = { state: 'idle', media: null }
  private listeners = new Set<(state: ListeningQueueEngineState) => void>()
  private visualListeners = new Set<(state: ImmersivePlaybackVisualState) => void>()
  private lastPreview: string | null = null
  private unsubscribe: () => void

  constructor(private options: ListeningQueueEngineOptions) {
    this.unsubscribe = learningAudioClient.subscribe(() => this.ingest())
  }

  getState() { return { ...this.state } }
  hasPlaybackLoop() { return !!this.sessionId }
  getItemSegmentSnapshot() { return [] as string[] }
  subscribe(listener: (state: ListeningQueueEngineState) => void) {
    this.listeners.add(listener); listener(this.getState())
    return () => { this.listeners.delete(listener) }
  }
  subscribeVisualState(listener: (state: ImmersivePlaybackVisualState) => void) {
    this.visualListeners.add(listener); listener(this.visual)
    return () => { this.visualListeners.delete(listener) }
  }
  getPlayingExampleUrl(): string | null {
    const assetId = learningAudioClient.getSnapshot()?.previewAssetId
    if (!assetId) return null
    const current = this.binding?.items[this.binding.index]
    return current?.examples?.find(example => example.audioUrl && audioAssetId(example.audioUrl) === assetId)?.audioUrl
      ?? (current?.exampleAudioUrl && audioAssetId(current.exampleAudioUrl) === assetId ? current.exampleAudioUrl : null)
  }
  bindPlaylist(binding: PlaylistBinding) {
    this.binding = binding
    if (this.contextKey && this.contextKey !== this.scopeKey()) {
      ++this.action
      void this.armSession()
      return
    }
    if (!this.sessionId) {
      this.state.absoluteIndex = (binding.windowOffset ?? 0) + binding.index
      this.state.currentItemId = binding.items[binding.index]?.id ?? null
    } else this.ingest()
  }

  async armSession() { await this.guard(() => this.ensureSession()) }
  async refresh() { await this.guard(async () => { await learningAudioClient.refresh(); this.ingest() }) }
  async play() {
    const action = ++this.action
    await this.guard(async () => {
      await this.ensureSession()
      if (this.disposed || action !== this.action) return
      await this.cancelExample()
      await this.send({ type: 'play' })
    })
  }
  async resume() { await this.play(); return this.state.status !== 'error' }
  async pause() {
    ++this.action
    if (!this.sessionId) { this.patch({ status: 'paused' }); return }
    await this.guard(async () => { await this.send({ type: 'pause' }) })
  }
  async next(continuePlayback = true) {
    const total = this.binding?.total ?? 0
    const index = this.state.absoluteIndex + 1
    if (index < total) await this.seekTo(index, continuePlayback)
    else if (this.options.getSettings().loopQueue) await this.seekTo(0, continuePlayback)
  }
  async prev(continuePlayback = true) {
    const index = this.state.absoluteIndex - 1
    if (index >= 0) await this.seekTo(index, continuePlayback)
    else if (this.options.getSettings().loopQueue) await this.seekTo(Math.max(0, (this.binding?.total ?? 1) - 1), continuePlayback)
  }
  async seekTo(absoluteIndex: number, continuePlayback = true) {
    const action = ++this.action
    await this.guard(async () => {
      await this.ensureSession()
      if (this.disposed || action !== this.action) return
      const entry = this.manifest?.entries.find((entry, index) => (entry.sourceIndex ?? index) === absoluteIndex)
      if (!entry) return
      await this.cancelExample()
      await this.send({ type: 'pause' })
      if (this.disposed || action !== this.action) return
      await this.send({ type: 'selectItem', itemId: entry.id })
      if (continuePlayback && !this.disposed && action === this.action) await this.send({ type: 'play' })
    })
  }
  async previewExample(example: ImmersivePlayerExample) {
    if (!example.audioUrl) return
    const action = ++this.action
    await this.guard(async () => {
      await this.ensureSession()
      if (this.disposed || action !== this.action) return
      await this.send({ type: 'previewExample', assetId: audioAssetId(example.audioUrl!) })
    })
  }
  async cancelExample() {
    if (this.sessionId && learningAudioClient.getSnapshot()?.previewAssetId) {
      await this.guard(async () => { await this.send({ type: 'cancelPreview' }) })
    }
  }
  updateSettings(partial: Partial<ImmersivePlaybackSettings>) {
    if (!this.sessionId) return
    void this.guard(async () => {
      await this.send({ type: 'updateSettings', settings: toNativePlaybackSettings(this.options.getSettings()) })
      if (partial.sleepTimerMinutes !== undefined) await this.send({ type: 'setSleepTimer', minutes: partial.sleepTimerMinutes })
    })
  }
  async stop(_options?: { clearSession?: boolean }) {
    ++this.action
    this.work?.abort()
    const id = this.sessionId
    this.sessionId = null
    this.manifest = null
    this.preparing = null
    this.contextKey = null
    if (id) await this.guard(async () => { await learningAudioClient.commandInSession(id, { type: 'stop' }) })
    else if (!useImmersiveSessionStore.getState().active) await this.guard(async () => {
      // The dialog can close before its first manifest/handshake finishes.
      await learningAudioClient.connect()
      const current = learningAudioClient.getSnapshot()?.sessionId
      if (current && !useImmersiveSessionStore.getState().active) {
        await learningAudioClient.commandInSession(current, { type: 'stop' })
      }
    })
    this.patch({ status: 'idle', gapActive: false })
  }
  async dispose() {
    this.disposed = true
    this.work?.abort()
    this.unsubscribe()
    // A WebView/effect remount reconnects to the native session without stopping it.
    // Closing the original dialog clears the session store before this cleanup.
    if (!useImmersiveSessionStore.getState().active) await this.stop({ clearSession: true })
    this.listeners.clear(); this.visualListeners.clear()
  }

  private async ensureSession() {
    const key = this.scopeKey()
    if (this.preparing && this.contextKey === key) return this.preparing
    if (this.sessionId && this.sessionId === learningAudioClient.getSnapshot()?.sessionId && this.contextKey === key) return
    this.work?.abort()
    this.contextKey = key
    const context = useImmersiveSessionStore.getState()
    const work = new AbortController()
    this.work = work
    this.patch({ status: 'loading' })
    this.preparing = (async () => {
      await claimNativeTransport(this.options)
      work.signal.throwIfAborted()
      if (!context.notebookId) throw new Error('缺少学习本')
      const prepared = await buildSessionManifest(toLocalExpressionListRequest({ ...context, notebookId: context.notebookId }), undefined, work.signal)
        .catch(error => { throw PlaybackFailure.from(error, 'manifest.export') })
      work.signal.throwIfAborted()
      const before = learningAudioClient.getSnapshot()?.sessionId
      this.manifest = prepared.manifest
      const fallback = prepared.manifest.entries.find((entry, index) => (entry.sourceIndex ?? index) === context.absoluteIndex)?.id
      const loaded = await learningAudioClient.load(prepared.relativePath, toNativePlaybackSettings(this.options.getSettings()), undefined, fallback)
      if (this.disposed || work.signal.aborted) {
        if (!useImmersiveSessionStore.getState().active && loaded.sessionId) {
          await learningAudioClient.commandInSession(loaded.sessionId, { type: 'stop' })
        }
        return
      }
      this.sessionId = loaded.sessionId
      this.ingest()
      const minutes = this.options.getSettings().sleepTimerMinutes
      if (loaded.sessionId !== before && minutes > 0) await this.send({ type: 'setSleepTimer', minutes })
    })().finally(() => {
      if (this.work === work) { this.preparing = null; this.ingest() }
    })
    return this.preparing
  }
  private async send(action: PlaybackAction) {
    if (!this.sessionId) throw new Error('收听会话尚未准备好')
    const snapshot = await learningAudioClient.commandInSession(this.sessionId, action)
    this.ingest()
    return snapshot
  }
  private ingest() {
    if (this.disposed || this.preparing || this.contextKey !== this.scopeKey()) return
    const snapshot = learningAudioClient.getSnapshot()
    if (!snapshot || !this.sessionId) return
    if (!snapshot.sessionId) {
      this.sessionId = null
      this.patch({ status: 'idle', gapActive: false })
      if (snapshot.reason === 'sleep') this.options.onSleepEnd?.()
      return
    }
    if (snapshot.sessionId !== this.sessionId) return
    const entry = this.manifest?.entries[snapshot.itemIndex]
    const absoluteIndex = entry?.sourceIndex ?? snapshot.itemIndex
    if (this.binding && absoluteIndex !== (this.binding.windowOffset ?? 0) + this.binding.index && this.reportedIndex !== absoluteIndex) {
      this.reportedIndex = absoluteIndex
      this.binding.onIndexChange(absoluteIndex)
    }
    if (this.binding && absoluteIndex === (this.binding.windowOffset ?? 0) + this.binding.index) this.reportedIndex = -1
    const status = snapshot.previewAssetId ? 'paused' : this.uiStatus(snapshot)
    const span = snapshot.spans.find(span => snapshot.positionMs >= span.startMs && snapshot.positionMs < span.endMs)
    this.patch({ status, absoluteIndex, currentItemId: snapshot.itemId, gapActive: span?.kind === 'gap', errorMessage: snapshot.error?.message ?? null })
    const error = snapshot.error
    if (error && error.code + error.message !== this.errorKey) {
      this.errorKey = error.code + error.message
      if (error.code === 'NO_PLAYABLE_AUDIO') this.options.onEmptySegments?.()
      else {
        const failure = new PlaybackFailure(error.code, error.message, 'native.playback')
        reportPlaybackFailure(failure, { sessionId: this.sessionId, itemIndex: snapshot.itemIndex, runId: snapshot.runId })
        this.options.onPlayFailed?.(failure)
      }
    } else if (!error) this.errorKey = null
  }
  private uiStatus(snapshot: PlaybackSnapshot): ListeningQueueEngineState['status'] {
    if (snapshot.status === 'preparing' || snapshot.status === 'waiting') return 'loading'
    if (snapshot.status === 'failed') return 'error'
    return snapshot.status
  }
  private patch(patch: Partial<ListeningQueueEngineState>) {
    this.state = { ...this.state, ...patch }
    this.listeners.forEach(listener => listener(this.getState()))
    const state = this.state.status === 'ended' || this.state.status === 'error' ? 'idle' : this.state.status
    const preview = this.getPlayingExampleUrl()
    if (state !== this.visual.state || preview !== this.lastPreview) {
      this.visual = { state, media: null }
      this.lastPreview = preview
      this.visualListeners.forEach(listener => listener(this.visual))
    }
  }
  private async guard(work: () => Promise<unknown>) {
    try { await work() }
    catch (error) {
      if (this.disposed || (error as { name?: string })?.name === 'AbortError') return
      const failure = PlaybackFailure.from(error, 'player')
      reportPlaybackFailure(failure, {
        sessionId: this.sessionId, itemIndex: this.state.absoluteIndex,
        secureContext: typeof window === 'undefined' ? null : window.isSecureContext,
      })
      this.patch({ status: 'error', errorMessage: failure.message })
      this.options.onPlayFailed?.(failure)
    }
  }
  private scopeKey() {
    const context = useImmersiveSessionStore.getState()
    return JSON.stringify(toLocalExpressionListRequest({ ...context, notebookId: context.notebookId ?? '' }))
  }
}
