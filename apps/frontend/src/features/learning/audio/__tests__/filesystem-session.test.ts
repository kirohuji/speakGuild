// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import type { PlaybackSettings, PlaybackSnapshot } from '@manyu/learning-audio'

const state = vi.hoisted(() => ({
  snapshot: null as PlaybackSnapshot | null,
  listener: null as ((snapshot: PlaybackSnapshot) => void) | null,
  write: vi.fn(), load: vi.fn(), command: vi.fn(), page: vi.fn(),
}))
vi.mock('@capacitor/core', () => ({ Capacitor: {
  getPlatform: () => 'ios', isNativePlatform: () => true, isPluginAvailable: () => true,
} }))
vi.mock('@manyu/learning-audio', () => ({ LearningAudio: {
  getCapabilities: async () => ({ supported: true, protocolVersion: 2, nativeBuild: 'composition-v2-original-ui' }),
  getSnapshot: async () => ({ snapshot: state.snapshot }),
  addListener: async (_event: string, listener: (snapshot: PlaybackSnapshot) => void) => {
    state.listener = listener
    return { remove: async () => undefined }
  },
  loadSession: state.load, command: state.command,
} }))
vi.mock('@capacitor/filesystem', () => ({
  Directory: { Data: 'DATA' }, Encoding: { UTF8: 'utf8' }, Filesystem: { writeFile: state.write },
}))
vi.mock('@/lib/offline/learning-notebook.repository', () => ({ learningNotebookRepository: {
  listCachedExpressionPage: state.page,
  getCached: async () => ({ name: 'Book' }),
} }))
vi.mock('@/lib/offline/unified-storage', () => ({ localDb: { list: async (table: string) => table === 'local_assets' ? [{
  id: 'word', assetId: 'word', localPath: 'offline-assets/word.mp3', status: 'ready',
}] : [] } }))
vi.mock('@/providers/auth-session', () => ({ getCurrentSessionSnapshot: () => ({ user: { id: 'owner' } }) }))

import { buildSessionManifest } from '../build-session-manifest'
import { learningAudioClient } from '../learning-audio.client'
import { stopNativeLearningAudio } from '@/lib/native/learning-audio-resource-lease'

afterEach(() => vi.unstubAllGlobals())
it('writes the offline manifest to Filesystem and sends load, play and stop without network or randomUUID', async () => {
  vi.stubGlobal('crypto', { getRandomValues: globalThis.crypto.getRandomValues.bind(globalThis.crypto) })
  const fetch = vi.fn(() => { throw new Error('Playback must not fetch audio') })
  vi.stubGlobal('fetch', fetch)
  expect(typeof crypto.randomUUID).toBe('undefined')
  state.page.mockResolvedValue({ total: 1, items: [{
    id: 'entry', kind: 'word', original: 'hello', contentSnapshot: { word: 'hello', audioUsUrl: 'asset://word' },
  }] })
  const settings: PlaybackSettings = { contentMode: 'word', loopMode: 'off', speechRate: 1, itemGapMs: 2000, accent: 'us' }
  state.snapshot = {
    protocolVersion: 2, engineId: 'engine', seq: 0, sessionId: null, status: 'idle',
  } as PlaybackSnapshot
  state.write.mockResolvedValue({ uri: 'file://manifest.json' })
  state.load.mockImplementation(async () => {
    state.snapshot = { ...state.snapshot!, seq: 1, sessionId: 'session', status: 'paused' }
    state.listener?.(state.snapshot)
    return { snapshot: state.snapshot }
  })
  state.command.mockImplementation(async ({ action }) => {
    state.snapshot = { ...state.snapshot!, seq: state.snapshot!.seq + 1,
      status: action.type === 'stop' ? 'idle' : 'playing', sessionId: action.type === 'stop' ? null : 'session' }
    state.listener?.(state.snapshot)
    return { snapshot: state.snapshot }
  })
  await learningAudioClient.connect()
  const manifest = await buildSessionManifest({ notebookId: 'book', type: 'word' })
  expect(state.write).toHaveBeenCalledWith(expect.objectContaining({ path: manifest.relativePath, directory: 'DATA' }))
  expect(manifest.manifest.entries[0].wordUsAssetId).toBe('word')
  expect(manifest.manifest.assets.word.localRelativePath).toBe('offline-assets/word.mp3')
  expect(manifest.manifest.allowsNetwork).toBe(false)
  expect(state.page).toHaveBeenCalledWith(expect.objectContaining({ limit: 100, pinAudio: false }))
  await learningAudioClient.load(manifest.relativePath, settings)
  await learningAudioClient.command({ type: 'play' })
  await stopNativeLearningAudio()
  expect(state.snapshot?.status).toBe('idle')
  const ids = [state.load.mock.calls[0][0].requestId, ...state.command.mock.calls.map(([call]) => call.requestId)]
  expect(ids).toHaveLength(3)
  expect(new Set(ids).size).toBe(3)
  expect(ids.every(id => typeof id === 'string' && id.length > 0)).toBe(true)
  expect(fetch).not.toHaveBeenCalled()
})
