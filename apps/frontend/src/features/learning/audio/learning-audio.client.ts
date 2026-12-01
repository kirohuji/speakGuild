import { Capacitor } from '@capacitor/core'
import { LearningAudio, type PlaybackAction, type PlaybackSettings, type PlaybackSnapshot } from '@manyu/learning-audio'
import { createId } from '@/lib/offline/utils'
import { PlaybackFailure } from './playback-failure'

export class SnapshotReceiver {
  value: PlaybackSnapshot | null = null

  accept(next: PlaybackSnapshot, handshake = false): boolean {
    if (!handshake && this.value && next.engineId !== this.value.engineId) return false
    if (this.value?.engineId === next.engineId && next.seq < this.value.seq) return false
    if (!handshake && this.value?.engineId === next.engineId && next.seq === this.value.seq) return false
    this.value = next
    return true
  }
}

const receiver = new SnapshotReceiver()
const subscribers = new Set<() => void>()
let connecting: Promise<void> | null = null
let connected = false

function accept(snapshot: PlaybackSnapshot, handshake = false) {
  if (receiver.accept(snapshot, handshake)) subscribers.forEach(notify => notify())
}

export const learningAudioClient = {
  getSnapshot: () => receiver.value,
  subscribe(notify: () => void) {
    subscribers.add(notify)
    return () => { subscribers.delete(notify) }
  },
  async connect() {
    if (connected) return
    if (connecting) return connecting
    connecting = (async () => {
      if (Capacitor.getPlatform() !== 'ios' || !Capacitor.isPluginAvailable('ManyuLearningAudio')) {
        throw new PlaybackFailure('PLUGIN_UNAVAILABLE', '当前版本暂不支持练听力，请更新 iOS App 后重试', 'connect')
      }
      const capabilities = await LearningAudio.getCapabilities().catch(error => { throw PlaybackFailure.from(error, 'connect.capabilities') })
      if (!capabilities.supported || capabilities.protocolVersion !== 2) {
        throw new PlaybackFailure('PLUGIN_VERSION_MISMATCH', '请更新 iOS App，以使用新版练听力播放器', 'connect', {
          nativeBuild: capabilities.nativeBuild, protocolVersion: capabilities.protocolVersion,
        })
      }
      let handshaking = true
      const buffered: PlaybackSnapshot[] = []
      const listener = await LearningAudio.addListener('snapshot', snapshot => {
        if (handshaking) buffered.push(snapshot)
        else accept(snapshot)
      }).catch(error => { throw PlaybackFailure.from(error, 'connect.listener') })
      try {
        const result = await LearningAudio.getSnapshot().catch(error => { throw PlaybackFailure.from(error, 'connect.snapshot') })
        accept(result.snapshot, true)
        for (const snapshot of buffered) accept(snapshot)
        handshaking = false
        connected = true
        document.addEventListener('visibilitychange', () => {
          if (document.visibilityState === 'visible') void this.refresh().catch(() => undefined)
        })
      } catch (error) {
        await listener.remove()
        throw error
      }
    })().finally(() => { connecting = null })
    return connecting
  },
  async refresh() {
    const result = await LearningAudio.getSnapshot().catch(error => { throw PlaybackFailure.from(error, 'snapshot.refresh') })
    accept(result.snapshot, true)
  },
  async load(relativePath: string, initialSettings: PlaybackSettings, startItemId?: string, fallbackStartItemId?: string) {
    await this.connect()
    const result = await LearningAudio.loadSession({
      requestId: createId('learning-audio-load'), manifestRelativePath: relativePath, initialSettings, startItemId, fallbackStartItemId,
    }).catch(error => { throw PlaybackFailure.from(error, 'session.load') })
    accept(result.snapshot, true)
    return result.snapshot
  },
  async command(action: PlaybackAction) {
    const sessionId = receiver.value?.sessionId
    if (!sessionId) throw new Error('请先载入学习本')
    return this.commandInSession(sessionId, action)
  },
  async commandInSession(sessionId: string, action: PlaybackAction) {
    const result = await LearningAudio.command({ requestId: createId('learning-audio-command'), sessionId, action })
      .catch(error => { throw PlaybackFailure.from(error, 'command.' + action.type) })
    accept(result.snapshot)
    return result.snapshot
  },
}
