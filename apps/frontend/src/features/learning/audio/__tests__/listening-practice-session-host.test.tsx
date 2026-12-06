// @vitest-environment jsdom
import { StrictMode, useEffect } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { cleanup, render, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom'

const audio = vi.hoisted(() => ({
  getSnapshot: vi.fn(() => null as { sessionId: string } | null),
  commandInSession: vi.fn(async () => undefined),
}))

vi.mock('../learning-audio.client', () => ({
  learningAudioClient: {
    getSnapshot: () => audio.getSnapshot(),
    commandInSession: (...args: unknown[]) => audio.commandInSession(...args),
  },
}))

vi.mock('@/features/learning/components/immersive-player/immersive-session.store', () => ({
  useImmersiveSessionStore: { getState: () => ({ clearSession: vi.fn() }) },
}))

import { ListeningPracticeSessionHost } from '../listening-practice-session-host'
import { useListeningPracticeSessionStore } from '../listening-practice-session.store'

function LocationProbe({ leaveTo }: { leaveTo?: string }) {
  const location = useLocation()
  const navigate = useNavigate()
  useEffect(() => {
    if (!leaveTo) return
    if (!location.pathname.startsWith('/learning/listening/')) return
    navigate(leaveTo, { replace: true })
  }, [leaveTo, location.pathname, navigate])
  return <p>{`${location.pathname}${location.search}`}</p>
}

function mount(initial: string, leaveTo?: string) {
  return render(
    <StrictMode>
      <MemoryRouter initialEntries={[initial]}>
        <ListeningPracticeSessionHost />
        <Routes>
          <Route path="*" element={<LocationProbe leaveTo={leaveTo} />} />
        </Routes>
      </MemoryRouter>
    </StrictMode>,
  )
}

beforeEach(() => {
  audio.getSnapshot.mockReset().mockReturnValue(null)
  audio.commandInSession.mockReset().mockResolvedValue(undefined)
  useListeningPracticeSessionStore.setState({
    active: false,
    topicId: null,
    unitId: null,
    openGeneration: 0,
  })
  localStorage.removeItem('manyu-listening-practice-session')
  useListeningPracticeSessionStore.persist.rehydrate()
})

afterEach(cleanup)

it('navigates to the active listening route after hydrate', async () => {
  useListeningPracticeSessionStore.setState({
    active: true,
    topicId: 'topic-9',
    unitId: 'unit-9',
    openGeneration: 2,
  })
  const view = mount('/today')
  await waitFor(() => {
    expect(view.getByText('/learning/listening/topic-9?unitId=unit-9')).toBeTruthy()
  })
})

it('does not navigate when session is inactive', async () => {
  useListeningPracticeSessionStore.setState({
    active: false,
    topicId: 'topic-9',
    unitId: 'unit-9',
    openGeneration: 2,
  })
  const view = mount('/today')
  await waitFor(() => {
    expect(view.getByText('/today')).toBeTruthy()
  })
})

it('clears session when leaving listening routes after restore', async () => {
  useListeningPracticeSessionStore.setState({
    active: true,
    topicId: 'topic-9',
    unitId: 'unit-9',
    openGeneration: 2,
  })
  audio.getSnapshot.mockReturnValue({ sessionId: 'session-1' })

  mount('/learning/listening/topic-9?unitId=unit-9', '/learning/units/unit-9')

  await waitFor(() => {
    expect(useListeningPracticeSessionStore.getState().active).toBe(false)
  })
  expect(audio.commandInSession).toHaveBeenCalledWith('session-1', { type: 'stop' })
})
