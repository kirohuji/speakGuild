import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { useImmersiveSessionStore } from '@/features/learning/components/immersive-player/immersive-session.store'

export type ListeningPracticeSessionSnapshot = {
  active: boolean
  topicId: string | null
  unitId: string | null
  /** Bumped on each startSession so Host re-runs cold-start navigate once. */
  openGeneration: number
}

type ListeningPracticeSessionStore = ListeningPracticeSessionSnapshot & {
  startSession: (input: { topicId: string; unitId: string }) => void
  clearSession: () => void
}

const EMPTY_SESSION: ListeningPracticeSessionSnapshot = {
  active: false,
  topicId: null,
  unitId: null,
  openGeneration: 0,
}

export const useListeningPracticeSessionStore = create<ListeningPracticeSessionStore>()(
  persist(
    (set) => ({
      ...EMPTY_SESSION,
      startSession: (input) => {
        // Mutual exclusion with library immersive listening.
        useImmersiveSessionStore.getState().clearSession()
        set((state) => ({
          active: true,
          topicId: input.topicId,
          unitId: input.unitId,
          openGeneration: state.openGeneration + 1,
        }))
      },
      clearSession: () => set((state) => ({ ...EMPTY_SESSION, openGeneration: state.openGeneration })),
    }),
    {
      name: 'manyu-listening-practice-session',
      version: 1,
      partialize: (state) => ({
        active: state.active,
        topicId: state.topicId,
        unitId: state.unitId,
        openGeneration: state.openGeneration,
      }),
    },
  ),
)
