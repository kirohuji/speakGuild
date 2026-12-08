import { create } from 'zustand'
import { persist } from 'zustand/middleware'

const MAX_HISTORY = 10

interface SearchStore {
  history: string[]
  open: boolean
  query: string
  selectedWord: string | null
  addHistory: (keyword: string) => void
  removeHistory: (keyword: string) => void
  clearHistory: () => void
  openSearch: (seed?: string) => void
  closeSearch: () => void
  setQuery: (query: string) => void
  selectWord: (word: string) => void
  clearSelected: () => void
}

export const useSearchStore = create<SearchStore>()(
  persist(
    (set) => ({
      history: [],
      open: false,
      query: '',
      selectedWord: null,
      addHistory: (keyword) =>
        set((state) => {
          const trimmed = keyword.trim()
          if (!trimmed) return state
          const filtered = state.history.filter((h) => h !== trimmed)
          return { history: [trimmed, ...filtered].slice(0, MAX_HISTORY) }
        }),
      removeHistory: (keyword) =>
        set((state) => ({
          history: state.history.filter((h) => h !== keyword),
        })),
      clearHistory: () => set({ history: [] }),
      openSearch: (seed) =>
        set({
          open: true,
          query: seed?.trim() ?? '',
          selectedWord: null,
        }),
      closeSearch: () =>
        set({
          open: false,
          query: '',
          selectedWord: null,
        }),
      setQuery: (query) => set({ query }),
      selectWord: (word) => {
        const trimmed = word.trim()
        if (!trimmed) return
        set((state) => {
          const filtered = state.history.filter((h) => h !== trimmed)
          return {
            selectedWord: trimmed,
            query: trimmed,
            history: [trimmed, ...filtered].slice(0, MAX_HISTORY),
          }
        })
      },
      clearSelected: () => set({ selectedWord: null }),
    }),
    {
      name: 'manyu-search-history',
      partialize: (state) => ({ history: state.history }),
    },
  ),
)
