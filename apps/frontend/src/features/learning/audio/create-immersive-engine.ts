import { isCapacitorMobile } from '@/lib/native'
import { ListeningQueueEngine, type ListeningQueueEngineOptions } from '../components/immersive-player/listening-queue.engine'
import { immersivePlaybackService } from '../components/immersive-player/immersive-playback.service'
import type { ImmersivePlaybackVisualState } from '../components/immersive-player/immersive-audio.transport'
import type { ImmersivePlayerExample } from '../components/immersive-player/immersive-player.types'
import { NativeImmersiveEngine } from './native-immersive-engine'

export type ImmersivePlaybackEngine = Pick<ListeningQueueEngine,
  'subscribe' | 'getState' | 'hasPlaybackLoop' | 'bindPlaylist' | 'armSession' | 'play' | 'pause' | 'resume' |
  'next' | 'prev' | 'seekTo' | 'stop' | 'updateSettings' | 'dispose'> & {
  backend: 'native' | 'legacy'
  subscribeVisualState(listener: (state: ImmersivePlaybackVisualState) => void): () => void
  refresh(): Promise<void>
  previewExample?(example: ImmersivePlayerExample): Promise<void>
  cancelExample?(): Promise<void>
  getPlayingExampleUrl?(): string | null
}

export function createImmersivePlaybackEngine(options: ListeningQueueEngineOptions): ImmersivePlaybackEngine {
  if (isCapacitorMobile()) return new NativeImmersiveEngine(options)
  return Object.assign(new ListeningQueueEngine(options), {
    backend: 'legacy' as const,
    subscribeVisualState: immersivePlaybackService.subscribeVisualState,
    refresh: async () => {},
  })
}
