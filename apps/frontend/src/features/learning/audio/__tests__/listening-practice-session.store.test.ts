// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest'

const immersive = vi.hoisted(() => ({ clearSession: vi.fn() }))
vi.mock('@/features/learning/components/immersive-player/immersive-session.store', () => ({
  useImmersiveSessionStore: { getState: () => ({ clearSession: immersive.clearSession }) },
}))

import { useListeningPracticeSessionStore } from '../listening-practice-session.store'

beforeEach(() => {
  immersive.clearSession.mockReset()
  useListeningPracticeSessionStore.setState({
    active: false,
    topicId: null,
    unitId: null,
    openGeneration: 0,
  })
  localStorage.removeItem('manyu-listening-practice-session')
})

it('startSession activates topic/unit and clears immersive', () => {
  useListeningPracticeSessionStore.getState().startSession({ topicId: 'topic-1', unitId: 'unit-1' })
  const state = useListeningPracticeSessionStore.getState()
  expect(state.active).toBe(true)
  expect(state.topicId).toBe('topic-1')
  expect(state.unitId).toBe('unit-1')
  expect(state.openGeneration).toBe(1)
  expect(immersive.clearSession).toHaveBeenCalledTimes(1)
})

it('clearSession resets fields but keeps openGeneration', () => {
  useListeningPracticeSessionStore.getState().startSession({ topicId: 'topic-1', unitId: 'unit-1' })
  useListeningPracticeSessionStore.getState().clearSession()
  const state = useListeningPracticeSessionStore.getState()
  expect(state.active).toBe(false)
  expect(state.topicId).toBeNull()
  expect(state.unitId).toBeNull()
  expect(state.openGeneration).toBe(1)
})

it('partialize persists only session identity fields', () => {
  useListeningPracticeSessionStore.getState().startSession({ topicId: 'topic-2', unitId: 'unit-2' })
  const persisted = JSON.parse(localStorage.getItem('manyu-listening-practice-session') || '{}')
  expect(persisted.state).toMatchObject({
    active: true,
    topicId: 'topic-2',
    unitId: 'unit-2',
    openGeneration: 1,
  })
  expect(persisted.state.startSession).toBeUndefined()
  expect(persisted.state.clearSession).toBeUndefined()
})
