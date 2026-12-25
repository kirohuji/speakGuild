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
/** Serialize load/stop so teardown cannot bump native revision under an in-flight load. */
let sessionGate: Promise<void> = Promise.resolve()

function accept(snapshot: PlaybackSnapshot, handshake = false) {
  if (receiver.accept(snapshot, handshake)) subscribers.forEach(notify => notify())
}

function enqueueSessionOp<T>(fn: () => Promise<T>): Promise<T> {
  const run = sessionGate.then(fn, fn)
  sessionGate = run.then(() => undefined, () => undefined)
  return run
}

function isStaleCommand(error: unknown) {
  const code = (error as { code?: unknown } | null)?.code
  const message = (error as { message?: unknown } | null)?.message
  return code === 'STALE_COMMAND' || (typeof message === 'string' && message.includes('已有更新的会话操作'))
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
      const platform = Capacitor.getPlatform()
      if ((platform !== 'ios' && platform !== 'android') || !Capacitor.isPluginAvailable('ManyuLearningAudio')) {
        throw new PlaybackFailure('PLUGIN_UNAVAILABLE', '当前版本暂不支持练听力，请更新 App 后重试', 'connect')
      }
      const capabilities = await LearningAudio.getCapabilities().catch(error => { throw PlaybackFailure.from(error, 'connect.capabilities') })
      if (!capabilities.supported || capabilities.protocolVersion !== 2) {
        throw new PlaybackFailure('PLUGIN_VERSION_MISMATCH', '请更新 App，以使用新版练听力播放器', 'connect', {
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
    return enqueueSessionOp(async () => {
      const attempt = async () => {
        const result = await LearningAudio.loadSession({
          requestId: createId('learning-audio-load'),
          manifestRelativePath: relativePath,
          initialSettings,
          startItemId,
          fallbackStartItemId,
        })
        accept(result.snapshot, true)
        return result.snapshot
      }
      try {
        return await attempt()
      } catch (error) {
        const failure = PlaybackFailure.from(error, 'session.load')
        // Prior stop/teardown can still win a race once; retry once after the gate settles.
        if (!isStaleCommand(failure)) throw failure
        await new Promise((resolve) => window.setTimeout(resolve, 40))
        try {
          return await attempt()
        } catch (retryError) {
          throw PlaybackFailure.from(retryError, 'session.load')
        }
      }
    })
  },
  async command(action: PlaybackAction) {
    const sessionId = receiver.value?.sessionId
    if (!sessionId) throw new Error('请先载入学习本')
    return this.commandInSession(sessionId, action)
  },
  async commandInSession(sessionId: string, action: PlaybackAction) {
    if (action.type === 'stop') {
      return enqueueSessionOp(async () => {
        try {
          const result = await LearningAudio.command({
            requestId: createId('learning-audio-command'),
            sessionId,
            action,
          })
          accept(result.snapshot)
          return result.snapshot
        } catch (error) {
          // Session may already be gone after a newer load — treat as stopped.
          const failure = PlaybackFailure.from(error, 'command.stop')
          if (failure.code === 'STALE_SESSION' || failure.code === 'STALE_COMMAND') {
            if (receiver.value) return receiver.value
            return {
              protocolVersion: 2,
              engineId: 'stopped',
              sessionId: null,
              ownerId: null,
              seq: 0,
              status: 'idle',
              desiredPlaying: false,
              isSeeking: false,
              itemId: null,
              runId: null,
              itemIndex: 0,
              itemCount: 0,
              title: null,
              meaning: null,
              exampleText: null,
              positionMs: 0,
              durationMs: 0,
              spans: [],
              activeSettings: {
                contentMode: 'wordExample',
                loopMode: 'off',
                speechRate: 1,
                itemGapMs: 2000,
                accent: 'us',
              },
              pendingSettings: null,
              bufferedItemCount: 0,
              sleepDeadlineEpochMs: null,
              reason: 'stopped',
              error: null,
            } satisfies PlaybackSnapshot
          }
          throw failure
        }
      })
    }
    const result = await LearningAudio.command({ requestId: createId('learning-audio-command'), sessionId, action })
      .catch(error => { throw PlaybackFailure.from(error, 'command.' + action.type) })
    accept(result.snapshot)
    return result.snapshot
  },
}
