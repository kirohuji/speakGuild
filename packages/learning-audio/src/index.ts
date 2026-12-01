import { registerPlugin } from '@capacitor/core'
export * from './definitions'
import type { LearningAudioPlugin } from './definitions'

export const LearningAudio = registerPlugin<LearningAudioPlugin>('ManyuLearningAudio')
