import { Capacitor } from '@capacitor/core'
import { createId } from '../offline/utils'

export async function assertLearningAudioPathNotInUse(relativePath: string): Promise<void> {
  const platform = Capacitor.getPlatform?.()
  if ((platform !== 'ios' && platform !== 'android') || !Capacitor.isPluginAvailable?.('ManyuLearningAudio')) return
  const { LearningAudio } = await import('@manyu/learning-audio')
  const { inUse } = await LearningAudio.isPathInUse({ relativePath })
  if (inUse) throw new Error('该资源正在用于练听力，请先结束收听')
}

export async function stopNativeLearningAudio(): Promise<void> {
  const platform = Capacitor.getPlatform?.()
  if ((platform !== 'ios' && platform !== 'android') || !Capacitor.isPluginAvailable?.('ManyuLearningAudio')) return
  const { LearningAudio } = await import('@manyu/learning-audio')
  const { snapshot } = await LearningAudio.getSnapshot()
  if (snapshot.sessionId) {
    try {
      await LearningAudio.command({ requestId: createId('learning-audio-stop'), sessionId: snapshot.sessionId, action: { type: 'stop' } })
    } catch (error) {
      // The auth bridge can finish the same stop while this request is in flight.
      if ((await LearningAudio.getSnapshot()).snapshot.sessionId) throw error
    }
  }
}
