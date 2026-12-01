import { describe, expect, it } from 'vitest'
import type { PlaybackSnapshot } from '@manyu/learning-audio'
import { SnapshotReceiver } from '../learning-audio.client'

function snapshot(engineId: string, seq: number, sessionId = 's'): PlaybackSnapshot {
  return { engineId, seq, sessionId } as PlaybackSnapshot
}
describe('native snapshot ordering', () => {
  it('rejects old command responses and duplicate progress events', () => {
    const receiver = new SnapshotReceiver()
    expect(receiver.accept(snapshot('a', 10), true)).toBe(true)
    expect(receiver.accept(snapshot('a', 9))).toBe(false)
    expect(receiver.accept(snapshot('a', 10))).toBe(false)
    expect(receiver.accept(snapshot('a', 11, 'new-session'))).toBe(true)
    expect(receiver.accept(snapshot('a', 10, 'old-session'))).toBe(false)
    expect(receiver.value?.sessionId).toBe('new-session')
  })
  it('accepts a new native instance only through a reconnect handshake', () => {
    const receiver = new SnapshotReceiver()
    receiver.accept(snapshot('a', 100), true)
    expect(receiver.accept(snapshot('b', 1))).toBe(false)
    expect(receiver.accept(snapshot('b', 1), true)).toBe(true)
    expect(receiver.accept(snapshot('a', 101))).toBe(false)
    expect(receiver.value?.engineId).toBe('b')
  })
})
