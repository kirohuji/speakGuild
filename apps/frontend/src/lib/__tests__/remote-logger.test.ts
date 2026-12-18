// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  token: 'test-bearer-token' as string | null,
  platform: 'web' as 'ios' | 'android' | 'web' | 'electron',
}))

vi.mock('@/features/auth/client', () => ({
  getBearerToken: () => mocks.token,
}))

vi.mock('@/lib/native/platform', () => ({
  getPlatform: () => mocks.platform,
  isCapacitorMobile: () => mocks.platform === 'ios' || mocks.platform === 'android',
  isElectron: () => mocks.platform === 'electron',
}))

import {
  __resetRemoteLoggerForTests,
  initRemoteLogger,
  redactSensitiveText,
  stopRemoteLogger,
  syncRemoteLogConfig,
} from '../remote-logger'

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

async function flushMicrotasks() {
  for (let i = 0; i < 6; i++) {
    await Promise.resolve()
  }
}

describe('remote-logger', () => {
  const fetchMock = vi.fn()
  const baseLog = vi.fn()
  const baseInfo = vi.fn()
  const baseWarn = vi.fn()
  const baseError = vi.fn()

  beforeEach(() => {
    vi.useFakeTimers()
    localStorage.clear()
    window.location.hash = '#/'
    mocks.token = 'test-bearer-token'
    mocks.platform = 'web'

    console.log = baseLog
    console.info = baseInfo
    console.warn = baseWarn
    console.error = baseError
    baseLog.mockReset()
    baseInfo.mockReset()
    baseWarn.mockReset()
    baseError.mockReset()

    fetchMock.mockReset()
    vi.stubGlobal('fetch', fetchMock)
    __resetRemoteLoggerForTests()
  })

  afterEach(() => {
    __resetRemoteLoggerForTests()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('drops pending buffer and restores console after timeout when unconfirmed', () => {
    initRemoteLogger()
    expect(console.log).not.toBe(baseLog)

    console.log('early boot line')
    expect(localStorage.getItem('manyu-remote-log-buffer')).toBeNull()
    expect(fetchMock).not.toHaveBeenCalled()

    vi.advanceTimersByTime(15_000)
    expect(console.log).toBe(baseLog)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('flushes pending boot logs once syncRemoteLogConfig returns enabled', async () => {
    initRemoteLogger()
    console.log('before-config-ready')

    fetchMock
      .mockResolvedValueOnce(jsonResponse({ data: { enabled: true, expiresAt: new Date(Date.now() + 60_000).toISOString() } }))
      .mockResolvedValueOnce(jsonResponse({ data: { accepted: true, enabled: true, count: 2 } }))
      .mockResolvedValueOnce(jsonResponse({ data: { accepted: true, enabled: true, count: 1 } }))

    await syncRemoteLogConfig('user-1')
    await flushMicrotasks()

    const postCalls = fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST')
    expect(postCalls.length).toBeGreaterThanOrEqual(1)
    const sentMessages = postCalls.flatMap(([, init]) =>
      JSON.parse(String(init.body)).entries.map((e: { message: string }) => e.message),
    )
    expect(sentMessages.some((m) => m.includes('before-config-ready'))).toBe(true)
    expect(sentMessages.some((m) => m.includes('boot (pending)'))).toBe(true)
  })

  it('recovers and sends unclean previous session buffer on cached active boot', async () => {
    localStorage.setItem(
      'manyu-remote-log-config',
      JSON.stringify({ userId: 'user-1', enabled: true, expiresAt: Date.now() + 60_000 }),
    )
    localStorage.setItem(
      'manyu-remote-log-buffer',
      JSON.stringify({
        userId: 'user-1',
        sessionId: 'old-sess',
        active: true,
        device: { platform: 'ios', bundleVersion: '1.0.9' },
        entries: [{ ts: '2026-12-18T00:00:00.000Z', seq: 0, level: 'warn', message: 'last-breath' }],
      }),
    )

    fetchMock.mockResolvedValue(jsonResponse({ data: { accepted: true, enabled: true, count: 1 } }))

    initRemoteLogger()
    await flushMicrotasks()

    const postBodies = fetchMock.mock.calls
      .filter(([, init]) => init?.method === 'POST')
      .map(([, init]) => JSON.parse(String(init.body)))

    const recovery = postBodies.find((b) => b.isCrashRecovery === true)
    expect(recovery).toBeDefined()
    expect(recovery.sessionId).toBe('old-sess')
    expect(recovery.entries[0].message).toBe('last-breath')

    // After pagehide, buffer should be marked inactive
    window.dispatchEvent(new Event('pagehide'))
    const persisted = JSON.parse(localStorage.getItem('manyu-remote-log-buffer') || '{}')
    expect(persisted.active).toBe(false)
  })

  it('skips capturing completely on admin hash routes', async () => {
    window.location.hash = '#/admin/users'
    localStorage.setItem(
      'manyu-remote-log-config',
      JSON.stringify({ userId: 'admin-1', enabled: true, expiresAt: Date.now() + 60_000 }),
    )

    initRemoteLogger()
    expect(console.log).toBe(baseLog)
    await syncRemoteLogConfig('admin-1')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('redacts sensitive values and stops without recursion when server disables logging', async () => {
    expect(redactSensitiveText('Bearer secret.jwt.val password=123 token="abc"')).toBe(
      'Bearer [REDACTED] password=[REDACTED] token="[REDACTED]"',
    )

    localStorage.setItem(
      'manyu-remote-log-config',
      JSON.stringify({ userId: 'user-1', enabled: true, expiresAt: Date.now() + 60_000 }),
    )
    fetchMock.mockResolvedValue(jsonResponse({ data: { accepted: false, enabled: false, count: 0 } }))

    initRemoteLogger()
    await flushMicrotasks()

    expect(console.log).toBe(baseLog)
    expect(localStorage.getItem('manyu-remote-log-config')).toBeNull()

    stopRemoteLogger(true)
    expect(fetchMock.mock.calls.length).toBeLessThanOrEqual(2)
  })
})
