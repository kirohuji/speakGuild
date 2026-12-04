import { beforeEach, expect, it, vi } from 'vitest'
import type { LearningManifest, PlaybackAction, PlaybackSnapshot } from '@manyu/learning-audio'
import type { ListeningQueueEngineOptions } from '../../components/immersive-player/listening-queue.engine'
import { DEFAULT_IMMERSIVE_PLAYBACK_SETTINGS } from '../../components/immersive-player/immersive-player.store'

const state = vi.hoisted(() => ({
  snapshot: null as PlaybackSnapshot | null, manifest: null as LearningManifest | null,
  listeners: new Set<() => void>(), connect: vi.fn(), refresh: vi.fn(), load: vi.fn(), command: vi.fn(), build: vi.fn(),
  context: { active: true, notebookId: 'book', absoluteIndex: 0, libraryTab: 'words', reviewState: 'learning', search: 'hello', sort: 'oldest' },
}))
vi.mock('../learning-audio.client', () => ({ learningAudioClient: {
  connect: state.connect, refresh: state.refresh, load: state.load, commandInSession: state.command,
  getSnapshot: () => state.snapshot,
  subscribe: (listener: () => void) => { state.listeners.add(listener); return () => { state.listeners.delete(listener) } },
} }))
vi.mock('../build-session-manifest', () => ({ buildSessionManifest: state.build }))
vi.mock('../../components/immersive-player/immersive-session.store', () => ({ useImmersiveSessionStore: { getState: () => state.context } }))
vi.mock('@/lib/offline/learning-notebook.repository', () => ({ learningNotebookRepository: {} }))
import { NativeImmersiveEngine, toNativePlaybackSettings } from '../native-immersive-engine'

beforeEach(() => {
  state.listeners.clear()
  state.context.active = true
  state.context.notebookId = 'book'
  state.context.absoluteIndex = 0
  state.snapshot = null
  state.manifest = {
    version: 1, id: 'manifest', ownerId: 'owner', title: 'Book', allowsNetwork: false, allowsCellular: false,
    entries: Array.from({ length: 10000 }, (_, index) => ({ id: 'entry-' + index, sourceIndex: index, title: 'word-' + index })), assets: {},
  }
  state.connect.mockReset().mockResolvedValue(undefined)
  state.refresh.mockReset().mockResolvedValue(undefined)
  state.build.mockReset().mockImplementation(async () => ({ manifest: state.manifest, relativePath: 'manifest.json' }))
  state.load.mockReset().mockImplementation(async (_path, settings) => {
    state.snapshot = {
      protocolVersion: 2, engineId: 'engine', sessionId: 'session', ownerId: 'owner', seq: 1,
      status: 'paused', desiredPlaying: false, isSeeking: false, itemId: 'entry-0', runId: 'run',
      itemIndex: 0, itemCount: 10000, title: 'word-0', meaning: null, exampleText: null,
      positionMs: 0, durationMs: 4000, spans: [], activeSettings: settings, pendingSettings: null,
      bufferedItemCount: 3, sleepDeadlineEpochMs: null, reason: null, error: null,
    }
    state.listeners.forEach(notify => notify())
    return state.snapshot
  })
  state.command.mockReset().mockImplementation(async (_id: string, action: PlaybackAction) => {
    const snapshot = state.snapshot!
    if (action.type === 'play') { snapshot.status = 'playing'; snapshot.desiredPlaying = true }
    if (action.type === 'pause') { snapshot.status = 'paused'; snapshot.desiredPlaying = false }
    if (action.type === 'previewExample') { snapshot.previewAssetId = action.assetId; snapshot.previewState = 'playing' }
    if (action.type === 'cancelPreview') { snapshot.previewAssetId = null; snapshot.previewState = null }
    if (action.type === 'stop') { snapshot.sessionId = null; snapshot.status = 'idle' }
    state.listeners.forEach(notify => notify())
    return snapshot
  })
})

function fixture() {
  const settings = { ...DEFAULT_IMMERSIVE_PLAYBACK_SETTINGS }
  const onIndexChange = vi.fn()
  const options = {
    transport: { stop: vi.fn().mockResolvedValue(undefined), playQueue: vi.fn(), resolve: vi.fn() },
    getSettings: () => settings,
    scheduler: { delay: vi.fn(), cancel: vi.fn() }, isBackground: () => false,
    onPlayFailed: vi.fn(), onSleepEnd: vi.fn(),
  } as unknown as ListeningQueueEngineOptions
  const engine = new NativeImmersiveEngine(options)
  engine.bindPlaylist({ items: [{ id: 'vocab-0', kind: 'word', title: 'word-0', examples: [{ en: 'Example', audioUrl: 'asset://second-example' }] }],
    index: 0, total: 10000, windowOffset: 0, onIndexChange })
  return { engine, settings, options, onIndexChange }
}

it('reports an unavailable new plugin without falling back to the old audio queue', async () => {
  state.connect.mockRejectedValueOnce(new Error('plugin unavailable'))
  const { engine, options } = fixture()
  await engine.armSession()
  expect(engine.getState().status).toBe('error')
  expect(options.onPlayFailed).toHaveBeenCalled()
  expect(options.transport.playQueue).not.toHaveBeenCalled()
  expect(state.load).not.toHaveBeenCalled()
  await engine.dispose()
})

it('hands the full notebook to native and follows distant native advancement through the original UI callback', async () => {
  const { engine, options, onIndexChange } = fixture()
  await engine.armSession()
  expect(state.build).toHaveBeenCalledWith({ notebookId: 'book', type: 'word', reviewState: 'learning', search: 'hello', sort: 'oldest' }, undefined, expect.any(AbortSignal))
  expect(state.manifest?.entries).toHaveLength(10000)
  expect(engine.getState().status).toBe('paused')
  await engine.play()
  expect(state.command).toHaveBeenCalledWith('session', { type: 'play' })
  state.command.mockClear()
  state.snapshot = { ...state.snapshot!, itemId: 'entry-9000', itemIndex: 9000, seq: 2, status: 'playing', desiredPlaying: true }
  state.listeners.forEach(notify => notify())
  expect(onIndexChange).toHaveBeenCalledTimes(1)
  expect(onIndexChange).toHaveBeenCalledWith(9000)
  await engine.refresh()
  expect(state.command).not.toHaveBeenCalled()
  expect(options.scheduler.delay).not.toHaveBeenCalled()
  expect(options.transport.resolve).not.toHaveBeenCalled()
  expect(options.transport.playQueue).not.toHaveBeenCalled()
  await engine.dispose()
})

it('keeps a pause issued during preparation from turning into autoplay', async () => {
  let finish!: () => void
  state.build.mockImplementationOnce(() => new Promise(resolve => {
    finish = () => resolve({ manifest: state.manifest, relativePath: 'manifest.json' })
  }))
  const { engine } = fixture()
  const playing = engine.play()
  for (let count = 0; count < 10 && !finish; count++) await Promise.resolve()
  expect(finish).toBeTypeOf('function')
  await engine.pause()
  finish()
  await playing
  expect(state.command.mock.calls.some(([, action]) => action.type === 'play')).toBe(false)
  expect(engine.getState().status).toBe('paused')
  await engine.dispose()
})

it('preserves repeat, gap, loop and sleep settings through native commands', async () => {
  const { engine, settings } = fixture()
  await engine.armSession()
  Object.assign(settings, { repeatPerItem: 3, autoNext: false, loopQueue: true, pauseGapSeconds: 5, playExample: true, sleepTimerMinutes: 15 })
  engine.updateSettings({ repeatPerItem: 3, sleepTimerMinutes: 15 })
  await Promise.resolve(); await Promise.resolve(); await Promise.resolve()
  expect(state.command).toHaveBeenCalledWith('session', { type: 'updateSettings', settings: expect.objectContaining({
    contentMode: 'wordExample', repeatCount: 3, autoNext: false, loopMode: 'all', itemGapMs: 5000, wordExampleGapMs: 5000,
  }) })
  expect(state.command).toHaveBeenCalledWith('session', { type: 'setSleepTimer', minutes: 15 })
  expect(toNativePlaybackSettings({ ...settings, repeatPerItem: 'infinite' })).toMatchObject({ repeatCount: 1, loopMode: 'item' })
  await engine.dispose()
})

it('plays the tapped example natively and returns the main button to the original queue', async () => {
  const { engine, options } = fixture()
  await engine.armSession()
  await engine.previewExample({ en: 'Example', audioUrl: 'asset://second-example' })
  expect(state.command).toHaveBeenCalledWith('session', { type: 'previewExample', assetId: 'second-example' })
  expect(engine.getPlayingExampleUrl()).toBe('asset://second-example')
  expect(engine.getState().status).toBe('paused')
  await engine.resume()
  expect(state.command.mock.calls.slice(-2).map(([, action]) => action.type)).toEqual(['cancelPreview', 'play'])
  expect(options.transport.playQueue).not.toHaveBeenCalled()
  await engine.dispose()
})

it('reconnects after an effect remount and releases audio only when the original dialog closes', async () => {
  const { engine } = fixture()
  await engine.armSession()
  await engine.dispose()
  expect(state.command.mock.calls.some(([, action]) => action.type === 'stop')).toBe(false)
  const next = fixture().engine
  await next.armSession()
  state.context.active = false
  await next.dispose()
  expect(state.command).toHaveBeenCalledWith('session', { type: 'stop' })
})

it('passes the original selection only as a fallback so a newer native bookmark wins', async () => {
  state.context.absoluteIndex = 200
  const { engine } = fixture()
  await engine.armSession()
  expect(state.load).toHaveBeenCalledWith('manifest.json', expect.any(Object), undefined, 'entry-200')
  expect(state.command.mock.calls.some(([, action]) => action.type === 'selectItem')).toBe(false)
  await engine.dispose()
})

it('changes notebook context without letting old queue indices overwrite the new selection', async () => {
  const { engine, onIndexChange } = fixture()
  await engine.armSession()
  state.context.notebookId = 'other-book'
  engine.bindPlaylist({ items: [{ id: 'other', kind: 'word', title: 'other' }], index: 0, total: 1, onIndexChange })
  await engine.armSession()
  expect(state.build).toHaveBeenLastCalledWith(expect.objectContaining({ notebookId: 'other-book' }), undefined, expect.any(AbortSignal))
  expect(state.load).toHaveBeenCalledTimes(2)
  expect(state.command.mock.calls.some(([, action]) => action.type === 'play')).toBe(false)
  await engine.dispose()
})

it('closes an existing native session even if the dialog closes before attaching its manifest', async () => {
  await state.load('manifest.json', toNativePlaybackSettings(DEFAULT_IMMERSIVE_PLAYBACK_SETTINGS))
  const { engine } = fixture()
  state.context.active = false
  await engine.dispose()
  expect(state.command).toHaveBeenCalledWith('session', { type: 'stop' })
})
