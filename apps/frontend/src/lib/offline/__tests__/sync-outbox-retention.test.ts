import { beforeEach, describe, expect, it, vi } from 'vitest'
import { statisticsDb } from './statistics-sqlite.fixture'

const state = vi.hoisted(() => ({ db: null as any }))
vi.mock('../unified-storage', () => ({ localDb: new Proxy({}, { get: (_, key) => state.db[key] }) }))

import { MAX_RECORDING_RETRIES, OUTBOX_QUARANTINE_AT, isOutboxQuarantined, syncOutbox } from '../sync-outbox'

describe('outbox retention and indexed retry scheduling', () => {
  it('retains expired failures while removing old acknowledgements', async () => {
    const { store } = await statisticsDb()
    await store.put('outbox', { id: 'failed', entityType: 'daily_practice', status: 'failed', updatedAt: '2020-01-01', lastError: 'Network Error' })
    await store.put('outbox', { id: 'synced', entityType: 'daily_practice', status: 'synced', updatedAt: '2020-01-01', syncedAt: '2020-01-01' })
    await store.pruneSyncedOutbox('2099-01-01')
    expect(await store.get('outbox', 'failed')).not.toBeNull()
    expect(await store.get('outbox', 'synced')).toBeNull()
  })
  it('returns only a bounded batch of retries that are due', async () => {
    const { store } = await statisticsDb()
    await store.putMany('outbox', Array.from({ length: 150 }, (_, i) => ({ id: String(i), entityType: 'learning_activity', status: 'failed', nextRetryAt: i < 120 ? '2026-01-01' : '2099-01-01' })))
    expect(await store.listDueOutbox('2026-11-14', 100)).toHaveLength(100)
  })
})

describe('recording upload quarantine', () => {
  beforeEach(async () => {
    state.db = (await statisticsDb()).store
  })

  const enqueueRecording = (entityId = 'rec-1') => syncOutbox.enqueue({
    entityType: 'user_recording', entityId, operation: 'create', payload: { reference: `user-recording://${entityId}` },
  })

  it('quarantines a recording immediately when the local file is permanently gone', async () => {
    const item = await enqueueRecording()
    await syncOutbox.markFailed(item.id, new Error('本机录音文件缺失'))
    const row = await state.db.get('outbox', item.id)
    expect(row.status).toBe('failed')
    expect(row.nextRetryAt).toBe(OUTBOX_QUARANTINE_AT)
    expect(isOutboxQuarantined(row)).toBe(true)
    expect(row.lastError).toContain('已停止自动重试')
    expect(await syncOutbox.listPending()).toEqual([])
  })

  it('quarantines a recording on a permanent 4xx but keeps backing off on retryable statuses', async () => {
    const forbidden = await enqueueRecording('rec-403')
    await syncOutbox.markFailed(forbidden.id, Object.assign(new Error('forbidden'), { response: { status: 403 } }))
    expect(isOutboxQuarantined(await state.db.get('outbox', forbidden.id))).toBe(true)

    const throttled = await enqueueRecording('rec-429')
    await syncOutbox.markFailed(throttled.id, Object.assign(new Error('slow down'), { response: { status: 429 } }))
    const row = await state.db.get('outbox', throttled.id)
    expect(isOutboxQuarantined(row)).toBe(false)
    expect(new Date(row.nextRetryAt).getTime()).toBeGreaterThan(Date.now())
  })

  it('stops auto retrying a flaky recording after the retry cap', async () => {
    const item = await enqueueRecording()
    for (let attempt = 1; attempt < MAX_RECORDING_RETRIES; attempt += 1) {
      await syncOutbox.markFailed(item.id, new Error('Network Error'))
      expect(isOutboxQuarantined(await state.db.get('outbox', item.id))).toBe(false)
    }
    await syncOutbox.markFailed(item.id, new Error('Network Error'))
    const row = await state.db.get('outbox', item.id)
    expect(isOutboxQuarantined(row)).toBe(true)
    expect(row.retryCount).toBe(MAX_RECORDING_RETRIES)
    expect(row.lastError).toContain(`已重试 ${MAX_RECORDING_RETRIES} 次`)
  })

  it('never quarantines non-recording work such as daily practice snapshots', async () => {
    const item = await syncOutbox.enqueue({
      entityType: 'learning_activity', entityId: 'act-1', operation: 'create', payload: {},
    })
    for (let attempt = 0; attempt < MAX_RECORDING_RETRIES + 2; attempt += 1) {
      await syncOutbox.markFailed(item.id, new Error('本机录音文件缺失'))
    }
    expect(isOutboxQuarantined(await state.db.get('outbox', item.id))).toBe(false)
  })

  it('releases quarantined recordings for a manual retry with a fresh budget', async () => {
    const item = await enqueueRecording()
    await syncOutbox.markFailed(item.id, new Error('本机录音文件缺失'))
    expect(await syncOutbox.releaseQuarantined()).toBe(1)
    const row = await state.db.get('outbox', item.id)
    expect(row).toMatchObject({ status: 'pending', retryCount: 0 })
    expect(isOutboxQuarantined(row)).toBe(false)
    expect((await syncOutbox.listPending()).map((entry) => entry.id)).toEqual([item.id])
  })
})
