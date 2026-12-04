// @vitest-environment jsdom
import { StrictMode } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'

const state = vi.hoisted(() => ({ stop: vi.fn(), start: vi.fn() }))
vi.mock('@/lib/native/learning-audio-resource-lease', () => ({ stopNativeLearningAudio: state.stop }))
vi.mock('@/features/learning/components/immersive-player', () => ({
  useImmersiveSessionStore: { getState: () => ({ startSession: state.start }) },
}))
vi.mock('@/lib/request-feedback', () => ({ showRequestError: vi.fn() }))
import { ImmersivePlayerRedirect } from '../immersive-player-redirect'

beforeEach(() => { state.stop.mockReset().mockResolvedValue(undefined); state.start.mockReset() })
afterEach(cleanup)

function mount(url: string) {
  render(<StrictMode><MemoryRouter initialEntries={[url]}><Routes>
    <Route path="/learning/audio" element={<ImmersivePlayerRedirect />} />
    <Route path="/expressions/:notebookId" element={<p>原学习本</p>} />
    <Route path="/expressions" element={<p>学习本列表</p>} />
  </Routes></MemoryRouter></StrictMode>)
}

it('opens the original dialog once without stopping the native session and preserves filters', async () => {
  mount('/learning/audio?notebookId=book&reviewState=learning&search=hello&sort=oldest')
  await screen.findByText('原学习本')
  expect(state.stop).not.toHaveBeenCalled()
  expect(state.start).toHaveBeenCalledTimes(1)
  expect(state.start).toHaveBeenCalledWith({
    notebookId: 'book', absoluteIndex: 0, libraryTab: 'words', reviewState: 'learning', search: 'hello', sort: 'oldest',
  })
})

it('returns an incomplete replacement-page link to the notebook list', async () => {
  mount('/learning/audio')
  await screen.findByText('学习本列表')
  expect(state.start).not.toHaveBeenCalled()
  expect(state.stop).not.toHaveBeenCalled()
})
