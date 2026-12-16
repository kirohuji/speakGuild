import { create } from 'zustand'

/** UI badge count for 今日任务 (sidebar / nav). Native app-icon badge stays in learning-reminder. */
interface LearningBadgeState {
  count: number
  setCount: (count: number) => void
}

export const useLearningBadgeStore = create<LearningBadgeState>((set) => ({
  count: 0,
  setCount: (count) => set({ count: Math.max(0, Math.floor(count)) }),
}))
