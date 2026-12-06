import type { PlaybackSettings } from '@manyu/learning-audio'

/** Map listening-page speed chips onto LearningAudio's allowed speech rates. */
export function toNativeSpeechRate(rate: number): PlaybackSettings['speechRate'] {
  if (rate <= 0.875) return 0.75
  if (rate <= 1.125) return 1
  if (rate <= 1.375) return 1.25
  return 1.5
}
