// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { DEFAULT_PLAYBACK_SETTINGS, type PlaybackSnapshot } from '@manyu/learning-audio'

const state = vi.hoisted(() => ({
  snapshot: null as PlaybackSnapshot | null,
  listeners: new Set<() => void>(),
  connect: vi.fn(), load: vi.fn(), command: vi.fn(), build: vi.fn(),
}))
vi.mock('../learning-audio.client', () => ({ learningAudioClient: {
  connect: state.connect, load: state.load, command: state.command,
  getSnapshot: () => state.snapshot,
  subscribe: (listener: () => void) => {
    state.listeners.add(listener)
    return () => { state.listeners.delete(listener) }
  },
} }))
vi.mock('../build-session-manifest', () => ({ buildSessionManifest: state.build }))
vi.mock('@/lib/bgm-suppress', () => ({ useBgmSuppress: vi.fn() }))
vi.mock('@/lib/offline/learning-notebook.repository', () => ({ learningNotebookRepository: {
  listCached: async () => ({ items: [{ id: 'book', name: 'My book', counts: { word: 2 } }] }),
} }))

import { LearningAudioDevPage } from '../learning-audio-dev-page'

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    unobserve() {}
    disconnect() {}
  })
  state.snapshot = null
  state.listeners.clear()
  state.connect.mockReset().mockResolvedValue(undefined)
  state.command.mockReset().mockResolvedValue(undefined)
  state.build.mockReset().mockResolvedValue({
    relativePath: 'native-learning-audio/manifests/test.json',
    manifest: { entries: [{ id: 'entry' }] },
  })
  state.load.mockReset().mockImplementation(async () => {
    state.snapshot = {
      protocolVersion: 2, engineId: 'engine', sessionId: 'session', ownerId: 'owner', seq: 1,
      status: 'paused', desiredPlaying: false, isSeeking: false,
      itemId: 'entry', runId: 'run', itemIndex: 0, itemCount: 1, title: 'hello', meaning: null, exampleText: null,
      positionMs: 0, durationMs: 2000, spans: [], activeSettings: DEFAULT_PLAYBACK_SETTINGS,
      pendingSettings: null, bufferedItemCount: 1, sleepDeadlineEpochMs: null, reason: null, error: null,
    }
    state.listeners.forEach(notify => notify())
    return state.snapshot
  })
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

it('keeps manual notebook selection and diagnostics in the development page', async () => {
  render(<MemoryRouter><LearningAudioDevPage /></MemoryRouter>)
  await screen.findByRole('option', { name: 'My book' })
  expect(state.build).not.toHaveBeenCalled()
  expect(screen.getByText('原生快照')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '载入学习本' }))
  await waitFor(() => expect(state.load).toHaveBeenCalledTimes(1))
})
