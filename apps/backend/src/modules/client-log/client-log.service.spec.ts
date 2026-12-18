import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import {
  ClientLogService,
  MAX_CLIENT_LOG_BATCH_BYTES,
  MAX_CLIENT_LOG_ENTRIES,
  MAX_CLIENT_LOG_MESSAGE_LENGTH,
  type ClientLogStreamEvent,
} from './client-log.service';

describe('ClientLogService', () => {
  it('defaults to disabled and honors TTL expiration', () => {
    const service = new ClientLogService();
    const t0 = 1_700_000_000_000;

    assert.deepEqual(service.getConfig('u1', t0), {
      enabled: false,
      expiresAt: null,
    });

    const enabled = service.setUserEnabled('u1', true, 60_000, t0);
    assert.equal(enabled.enabled, true);
    assert.equal(enabled.expiresAt, new Date(t0 + 60_000).toISOString());
    assert.equal(service.isEnabled('u1', t0 + 30_000), true);
    assert.equal(service.isEnabled('u1', t0 + 60_000), false);
    assert.deepEqual(service.getConfig('u1', t0 + 60_000), {
      enabled: false,
      expiresAt: null,
    });
  });

  it('rejects ingest when user is disabled', () => {
    const service = new ClientLogService();
    const received: ClientLogStreamEvent[] = [];
    const unsubscribe = service.subscribeUser('u1', (e) => received.push(e));

    const res = service.ingest('u1', {
      sessionId: 's1',
      entries: [{ level: 'info', message: 'hello' }],
    });

    assert.deepEqual(res, { accepted: false, enabled: false, count: 0 });
    assert.equal(received.length, 0);
    unsubscribe();
  });

  it('redacts secrets, truncates messages, and enforces entry/byte caps', () => {
    const service = new ClientLogService();
    const t0 = 1_700_000_000_000;
    service.setUserEnabled('u1', true, 60_000, t0);

    const received: ClientLogStreamEvent[] = [];
    const unsubscribe = service.subscribeUser('u1', (e) => received.push(e));

    const longMsg = `Authorization: Bearer abc.def.ghi password=supersecret token="tok_123" ${'x'.repeat(2000)}`;
    const manyEntries = Array.from({ length: MAX_CLIENT_LOG_ENTRIES + 20 }, (_, i) => ({
      level: 'info' as const,
      seq: i,
      message: i === 0 ? longMsg : 'y'.repeat(900),
    }));

    const res = service.ingest(
      'u1',
      {
        sessionId: 'sess-1',
        isCrashRecovery: true,
        device: { platform: 'ios', deviceModel: 'iPhone16,1' },
        entries: manyEntries,
      },
      t0,
    );

    assert.equal(res.accepted, true);
    assert.equal(res.enabled, true);
    assert.ok(res.count > 0 && res.count < MAX_CLIENT_LOG_ENTRIES);
    assert.equal(received.length, 1);

    const totalBytes = received[0].entries.reduce(
      (sum, entry) => sum + Buffer.byteLength(JSON.stringify(entry), 'utf8'),
      0,
    );
    assert.ok(totalBytes <= MAX_CLIENT_LOG_BATCH_BYTES);

    const first = received[0].entries[0];
    assert.ok(first.message.length <= MAX_CLIENT_LOG_MESSAGE_LENGTH);
    assert.ok(!first.message.includes('abc.def.ghi'));
    assert.ok(!first.message.includes('supersecret'));
    assert.ok(!first.message.includes('tok_123'));
    assert.equal(first.isCrashRecovery, true);
    assert.equal(first.device.platform, 'ios');

    unsubscribe();
  });

  it('isolates SSE subscribers by userId', () => {
    const service = new ClientLogService();
    const t0 = 1_700_000_000_000;
    service.setUserEnabled('u1', true, 60_000, t0);
    service.setUserEnabled('u2', true, 60_000, t0);

    const u1Events: ClientLogStreamEvent[] = [];
    const u2Events: ClientLogStreamEvent[] = [];
    const unsub1 = service.subscribeUser('u1', (e) => u1Events.push(e));
    const unsub2 = service.subscribeUser('u2', (e) => u2Events.push(e));

    service.ingest('u1', { sessionId: 's1', entries: [{ level: 'warn', message: 'only-u1' }] }, t0);
    service.ingest('u2', { sessionId: 's2', entries: [{ level: 'error', message: 'only-u2' }] }, t0);

    assert.equal(u1Events.length, 1);
    assert.equal(u1Events[0].entries[0].message, 'only-u1');
    assert.equal(u2Events.length, 1);
    assert.equal(u2Events[0].entries[0].message, 'only-u2');

    unsub1();
    unsub2();
  });
});
