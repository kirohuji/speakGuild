import { useEffect, useRef, useSyncExternalStore } from 'react'
import { Capacitor } from '@capacitor/core'
import { useLocation } from 'react-router-dom'
import { useAuth } from '@/providers/auth-provider'
import { isPracticeBgmRoute, useBgmSuppress } from '@/lib/bgm-suppress'
import { learningAudioClient } from './learning-audio.client'
import { reconcileNativeAudioReceipts } from './reconcile-native-audio-receipts'

/** Routes that own ManyuLearningAudio (must not auto-stop the native session). */
const LEARNING_AUDIO_OWNER_ROUTE_RE = /^\/(learning\/listening|learning\/audio|dev\/learning-audio|expressions)\b/

function shouldHandoffLearningAudio(pathname: string) {
  // Writing / reading / guided practice / scripts need the audio session free.
  // Listening pack continuous playback also uses LearningAudio — never stop there.
  return isPracticeBgmRoute(pathname) && !LEARNING_AUDIO_OWNER_ROUTE_RE.test(pathname)
}

/** Keeps playback ownership independent of the development/fullscreen page. */
export function LearningAudioSessionBridge() {
  const { session, isLoading } = useAuth()
  const { pathname } = useLocation()
  const snapshot = useSyncExternalStore(learningAudioClient.subscribe, learningAudioClient.getSnapshot, () => null)
  const stoppedSession = useRef<string | null>(null)
  useBgmSuppress('native-learning-audio-session', !!snapshot?.sessionId)
  useEffect(() => {
    const platform = Capacitor.getPlatform()
    if ((platform === 'ios' || platform === 'android') && Capacitor.isPluginAvailable('ManyuLearningAudio')) {
      void learningAudioClient.connect().catch(error => console.warn('[learning-audio] connect failed', error))
    }
  }, [])
  useEffect(() => {
    if (snapshot?.sessionId) void reconcileNativeAudioReceipts(snapshot.sessionId).catch(error => console.warn('[learning-audio] resource projection failed', error))
  }, [snapshot?.sessionId, snapshot?.runId])
  useEffect(() => {
    if (snapshot?.sessionId && shouldHandoffLearningAudio(pathname)) {
      // Other practice players must receive both the audio route and remote commands.
      // Stop preserves the native bookmark for the next explicit listening entry.
      void learningAudioClient.command({ type: 'stop' }).catch(error => console.warn('[learning-audio] practice handoff failed', error))
    }
  }, [pathname, snapshot?.sessionId])
  useEffect(() => {
    if (isLoading || !snapshot?.sessionId) return
    if (session?.user?.id === snapshot.ownerId) {
      stoppedSession.current = null
      return
    }
    if (stoppedSession.current === snapshot.sessionId) return
    stoppedSession.current = snapshot.sessionId
    void learningAudioClient.command({ type: 'stop' }).catch(error => console.warn('[learning-audio] account stop failed', error))
  }, [isLoading, session?.user?.id, snapshot?.ownerId, snapshot?.sessionId])
  return null
}
