import { getBearerToken } from '@/features/auth/client'
import { isManagementHashRoute } from '@/hooks/use-management-route'
import { getPlatform, isCapacitorMobile, isElectron } from '@/lib/native/platform'

export type RemoteLogLevel = 'log' | 'info' | 'warn' | 'error'

export interface RemoteLogDevice {
  platform?: string
  deviceId?: string
  deviceModel?: string
  osVersion?: string
  nativeVersion?: string
  nativeBuild?: string
  bundleVersion?: string
}

export interface RemoteLogEntry {
  ts: string
  seq: number
  level: RemoteLogLevel
  tag?: string
  message: string
  route?: string
}

interface CachedRemoteLogConfig {
  userId: string
  enabled: boolean
  expiresAt: number
}

interface PersistedCrashBuffer {
  userId: string
  sessionId: string
  active: boolean
  device: RemoteLogDevice
  entries: RemoteLogEntry[]
}

const CONFIG_STORAGE_KEY = 'manyu-remote-log-config'
const BUFFER_STORAGE_KEY = 'manyu-remote-log-buffer'
const OTA_DEVICE_ID_KEY = 'manyu-ota-device-id'

const PENDING_MAX_ENTRIES = 60
const PENDING_TIMEOUT_MS = 15_000
const RING_MAX_ENTRIES = 100
const RING_MAX_BYTES = 48 * 1024
const FLUSH_INTERVAL_MS = 500
const FLUSH_BATCH_SIZE = 10
const PERSIST_THROTTLE_MS = 500
const MAX_MESSAGE_LENGTH = 1024
const IMMEDIATE_TAGS = new Set(['boot', 'appReloaded', 'updateFailed', 'pagehide', 'crash-recovery'])

const BEARER_PATTERN = /\bBearer\s+[A-Za-z0-9._~+/=-]+/gi
const SECRET_KV_PATTERN =
  /((?:authorization|set-cookie|cookie|password|passwd|secret|access[_-]?token|refresh[_-]?token|id[_-]?token|api[_-]?key|token)["']?\s*[:=]\s*["']?)([^"'\s,;}\]]+)/gi

type LoggerMode = 'idle' | 'pending' | 'active' | 'disabled'

let mode: LoggerMode = 'idle'
let installed = false
let sessionId = ''
let seq = 0
let activeUserId: string | null = null
let activeExpiresAt: number | null = null
let deviceMeta: RemoteLogDevice = {}
let deviceMetaLoading = false
let deviceMetaLoaded = false
let crashRecoveryChecked = false
let inHook = false

let pendingEntries: RemoteLogEntry[] = []
let pendingTimer: ReturnType<typeof setTimeout> | null = null
let sendQueue: RemoteLogEntry[] = []
let flushTimer: ReturnType<typeof setTimeout> | null = null
let flushing = false
let ringEntries: RemoteLogEntry[] = []
let persistTimer: ReturnType<typeof setTimeout> | null = null

let originalConsole: Record<RemoteLogLevel, (...args: unknown[]) => void> | null = null
let consoleWrapped = false
let globalListenersAttached = false
let capgoListenersAttached = false
let capgoHandles: Array<{ remove: () => Promise<void> | void }> = []

function apiBaseUrl(): string {
  return (import.meta.env.VITE_API_BASE_URL || '/api/v1/manyu').replace(/\/$/, '')
}

function createId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

function getOrReadDeviceId(): string | undefined {
  try {
    const existing = localStorage.getItem(OTA_DEVICE_ID_KEY)
    if (existing) return existing
    const id = createId()
    localStorage.setItem(OTA_DEVICE_ID_KEY, id)
    return id
  } catch {
    return undefined
  }
}

function currentRoute(): string {
  if (typeof window === 'undefined') return ''
  return window.location.hash || window.location.pathname || ''
}

export function redactSensitiveText(input: string): string {
  return input
    .replace(BEARER_PATTERN, 'Bearer [REDACTED]')
    .replace(SECRET_KV_PATTERN, '$1[REDACTED]')
}

function safeSerializeArg(value: unknown): string {
  if (typeof value === 'string') return value
  if (value === null) return 'null'
  if (value === undefined) return 'undefined'
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') {
    return String(value)
  }
  if (value instanceof Error) {
    const stackLines = value.stack ? value.stack.split('\n').slice(0, 3).join(' | ') : ''
    return stackLines || `${value.name}: ${value.message}`
  }
  try {
    const seen = new WeakSet<object>()
    return JSON.stringify(value, (_key, current) => {
      if (typeof current === 'bigint') return current.toString()
      if (current instanceof Error) return `${current.name}: ${current.message}`
      if (current && typeof current === 'object') {
        if (seen.has(current)) return '[Circular]'
        seen.add(current)
      }
      return current
    })
  } catch {
    return Object.prototype.toString.call(value)
  }
}

function formatMessage(args: unknown[]): string {
  const joined = args.map(safeSerializeArg).join(' ')
  const redacted = redactSensitiveText(joined)
  if (redacted.length <= MAX_MESSAGE_LENGTH) return redacted
  return `${redacted.slice(0, MAX_MESSAGE_LENGTH - 3)}...`
}

function warnInternal(message: string, err?: unknown): void {
  const fn = originalConsole?.warn ?? console.warn
  try {
    if (err !== undefined) fn(`[remote-logger] ${message}`, err)
    else fn(`[remote-logger] ${message}`)
  } catch {
    // ignore
  }
}

function authHeaders(extra?: Record<string, string>): Record<string, string> {
  const headers: Record<string, string> = { ...extra }
  const token = getBearerToken()
  if (token) headers.Authorization = `Bearer ${token}`
  return headers
}

function readCachedConfig(): CachedRemoteLogConfig | null {
  try {
    const raw = localStorage.getItem(CONFIG_STORAGE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<CachedRemoteLogConfig>
    if (
      typeof parsed?.userId === 'string' &&
      parsed.userId &&
      parsed.enabled === true &&
      typeof parsed.expiresAt === 'number' &&
      parsed.expiresAt > Date.now()
    ) {
      return { userId: parsed.userId, enabled: true, expiresAt: parsed.expiresAt }
    }
    return null
  } catch {
    return null
  }
}

function writeCachedConfig(config: CachedRemoteLogConfig): void {
  try {
    localStorage.setItem(CONFIG_STORAGE_KEY, JSON.stringify(config))
  } catch {
    // ignore storage quota errors
  }
}

function clearCachedConfig(): void {
  try {
    localStorage.removeItem(CONFIG_STORAGE_KEY)
  } catch {
    // ignore
  }
}

function readCrashBuffer(): PersistedCrashBuffer | null {
  try {
    const raw = localStorage.getItem(BUFFER_STORAGE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<PersistedCrashBuffer>
    if (
      typeof parsed?.userId === 'string' &&
      typeof parsed?.sessionId === 'string' &&
      typeof parsed?.active === 'boolean' &&
      Array.isArray(parsed?.entries)
    ) {
      return {
        userId: parsed.userId,
        sessionId: parsed.sessionId,
        active: parsed.active,
        device: parsed.device && typeof parsed.device === 'object' ? parsed.device : {},
        entries: parsed.entries,
      }
    }
    return null
  } catch {
    return null
  }
}

function clearCrashBuffer(): void {
  try {
    localStorage.removeItem(BUFFER_STORAGE_KEY)
  } catch {
    // ignore
  }
}

function persistCrashBuffer(active: boolean): void {
  if (!activeUserId) return
  try {
    const kept = ringEntries.slice(-RING_MAX_ENTRIES)
    const payload: PersistedCrashBuffer = {
      userId: activeUserId,
      sessionId,
      active,
      device: deviceMeta,
      entries: kept,
    }
    let serialized = JSON.stringify(payload)
    while (serialized.length > RING_MAX_BYTES && payload.entries.length > 1) {
      payload.entries = payload.entries.slice(Math.ceil(payload.entries.length / 4))
      serialized = JSON.stringify(payload)
    }
    localStorage.setItem(BUFFER_STORAGE_KEY, serialized)
  } catch {
    // ignore quota errors
  }
}

function schedulePersist(immediate = false): void {
  if (mode !== 'active') return
  if (immediate) {
    if (persistTimer) {
      clearTimeout(persistTimer)
      persistTimer = null
    }
    persistCrashBuffer(true)
    return
  }
  if (persistTimer) return
  persistTimer = setTimeout(() => {
    persistTimer = null
    persistCrashBuffer(true)
  }, PERSIST_THROTTLE_MS)
}

function wrapConsole(): void {
  if (consoleWrapped || typeof console === 'undefined') return
  originalConsole = {
    log: console.log,
    info: console.info,
    warn: console.warn,
    error: console.error,
  }
  const levels: RemoteLogLevel[] = ['log', 'info', 'warn', 'error']
  for (const level of levels) {
    const orig = originalConsole[level]
    console[level] = (...args: unknown[]) => {
      orig.apply(console, args)
      if (inHook || (mode !== 'pending' && mode !== 'active')) return
      inHook = true
      try {
        recordEntry(level, formatMessage(args))
      } finally {
        inHook = false
      }
    }
  }
  consoleWrapped = true
}

function unwrapConsole(): void {
  if (!consoleWrapped || !originalConsole) return
  console.log = originalConsole.log
  console.info = originalConsole.info
  console.warn = originalConsole.warn
  console.error = originalConsole.error
  consoleWrapped = false
}

const onWindowError = (event: ErrorEvent) => {
  const detail = event.error ? safeSerializeArg(event.error) : event.message || 'Unknown error'
  const loc = event.filename ? ` (${event.filename}:${event.lineno}:${event.colno})` : ''
  recordEntry('error', redactSensitiveText(`${detail}${loc}`).slice(0, MAX_MESSAGE_LENGTH), 'window.error')
}

const onUnhandledRejection = (event: PromiseRejectionEvent) => {
  recordEntry('error', formatMessage([event.reason]), 'unhandledrejection')
}

const onVisibilityChange = () => {
  const state = typeof document !== 'undefined' ? document.visibilityState : 'unknown'
  recordEntry('info', `visibility=${state}`, 'visibility')
  if (state === 'hidden' && mode === 'active') {
    schedulePersist(true)
    void flushQueue(true)
  }
}

const onPageHide = (event: PageTransitionEvent) => {
  recordEntry('info', `pagehide persisted=${Boolean(event.persisted)}`, 'pagehide')
  if (mode === 'active') {
    if (persistTimer) {
      clearTimeout(persistTimer)
      persistTimer = null
    }
    persistCrashBuffer(false)
    void flushQueue(true)
  }
}

function attachGlobalListeners(): void {
  if (globalListenersAttached || typeof window === 'undefined') return
  window.addEventListener('error', onWindowError)
  window.addEventListener('unhandledrejection', onUnhandledRejection)
  document.addEventListener('visibilitychange', onVisibilityChange)
  window.addEventListener('pagehide', onPageHide)
  globalListenersAttached = true
}

function detachGlobalListeners(): void {
  if (!globalListenersAttached || typeof window === 'undefined') return
  window.removeEventListener('error', onWindowError)
  window.removeEventListener('unhandledrejection', onUnhandledRejection)
  document.removeEventListener('visibilitychange', onVisibilityChange)
  window.removeEventListener('pagehide', onPageHide)
  globalListenersAttached = false
}

function attachCapgoListeners(): void {
  if (capgoListenersAttached || !isCapacitorMobile()) return
  capgoListenersAttached = true
  void import('@capgo/capacitor-updater')
    .then(async ({ CapacitorUpdater }) => {
      if (mode !== 'active') {
        capgoListenersAttached = false
        return
      }
      const handles = await Promise.all([
        CapacitorUpdater.addListener('appReloaded', () => {
          recordEntry('warn', 'CapacitorUpdater appReloaded', 'appReloaded')
        }),
        CapacitorUpdater.addListener('updateFailed', (state: unknown) => {
          recordEntry('error', formatMessage(['CapacitorUpdater updateFailed', state]), 'updateFailed')
        }),
        CapacitorUpdater.addListener('set', (state: unknown) => {
          recordEntry('info', formatMessage(['CapacitorUpdater set', state]), 'ota.set')
        }),
      ])
      if (mode !== 'active') {
        handles.forEach((h) => void Promise.resolve(h.remove()).catch(() => undefined))
        capgoListenersAttached = false
        return
      }
      capgoHandles = handles
    })
    .catch((err) => {
      capgoListenersAttached = false
      warnInternal('failed to attach CapacitorUpdater listeners', err)
    })
}

function detachCapgoListeners(): void {
  const handles = capgoHandles
  capgoHandles = []
  capgoListenersAttached = false
  handles.forEach((h) => void Promise.resolve(h.remove()).catch(() => undefined))
}

function loadDeviceMetaOnce(): void {
  if (deviceMetaLoaded || deviceMetaLoading) return
  deviceMetaLoading = true
  deviceMeta = {
    platform: getPlatform(),
    deviceId: getOrReadDeviceId(),
  }

  const tasks: Promise<void>[] = []

  if (isCapacitorMobile() || isElectron()) {
    tasks.push(
      import('@capacitor/app')
        .then(({ App }) => App.getInfo())
        .then((info) => {
          if (info.version) deviceMeta.nativeVersion = info.version
          if (info.build) deviceMeta.nativeBuild = info.build
        })
        .catch(() => undefined),
    )
    tasks.push(
      import('@capacitor/device')
        .then(({ Device }) => Device.getInfo())
        .then((info) => {
          if (info.model) deviceMeta.deviceModel = info.model
          if (info.osVersion) deviceMeta.osVersion = info.osVersion
        })
        .catch(() => undefined),
    )
  }

  if (isCapacitorMobile()) {
    tasks.push(
      import('@capgo/capacitor-updater')
        .then(({ CapacitorUpdater }) => CapacitorUpdater.current())
        .then((cur: any) => {
          const version = cur?.bundle?.version || cur?.current || cur?.native
          if (version) deviceMeta.bundleVersion = String(version)
        })
        .catch(() => undefined),
    )
  } else if (isElectron()) {
    tasks.push(
      import('@capawesome/capacitor-live-update')
        .then(({ LiveUpdate }) => LiveUpdate.getCurrentBundle())
        .then((cur) => {
          if (cur?.bundleId) deviceMeta.bundleVersion = cur.bundleId
        })
        .catch(() => undefined),
    )
  }

  void Promise.allSettled(tasks).finally(() => {
    deviceMetaLoading = false
    deviceMetaLoaded = true
    if (mode === 'active') {
      schedulePersist(false)
    }
  })
}

function scheduleFlush(immediate = false): void {
  if (mode !== 'active' || sendQueue.length === 0) return
  if (immediate || sendQueue.length >= FLUSH_BATCH_SIZE) {
    if (flushTimer) {
      clearTimeout(flushTimer)
      flushTimer = null
    }
    void flushQueue(immediate)
    return
  }
  if (flushTimer) return
  flushTimer = setTimeout(() => {
    flushTimer = null
    void flushQueue(false)
  }, FLUSH_INTERVAL_MS)
}

async function sendBatch(
  targetSessionId: string,
  entries: RemoteLogEntry[],
  isCrashRecovery: boolean,
  device: RemoteLogDevice,
  keepalive: boolean,
): Promise<void> {
  if (entries.length === 0) return
  try {
    const res = await fetch(`${apiBaseUrl()}/client-logs`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      credentials: 'include',
      keepalive,
      body: JSON.stringify({
        sessionId: targetSessionId,
        isCrashRecovery,
        device,
        entries,
      }),
    })
    if (res.status === 401 || res.status === 403) {
      stopRemoteLogger(true)
      return
    }
    if (!res.ok) return
    const json = await res.json().catch(() => null)
    const payload = json?.data ?? json
    if (payload && payload.enabled === false) {
      stopRemoteLogger(true)
    }
  } catch (err) {
    warnInternal('flush failed', err)
  }
}

async function flushQueue(keepalive = false): Promise<void> {
  if (sendQueue.length === 0) return
  if (flushing && !keepalive) return
  if (activeExpiresAt && Date.now() > activeExpiresAt) {
    stopRemoteLogger(true)
    return
  }

  const batch = sendQueue.splice(0, 100)
  flushing = true
  try {
    await sendBatch(sessionId, batch, false, { ...deviceMeta }, keepalive)
  } finally {
    flushing = false
    if (mode === 'active' && sendQueue.length > 0 && !flushTimer) {
      scheduleFlush(false)
    }
  }
}

function checkAndRecoverPreviousSession(userId: string): { unclean: boolean; previousSessionId?: string } {
  if (crashRecoveryChecked) return { unclean: false }
  crashRecoveryChecked = true

  const prev = readCrashBuffer()
  if (!prev || prev.sessionId === sessionId) return { unclean: false }

  if (prev.active && prev.userId === userId && prev.entries.length > 0) {
    clearCrashBuffer()
    void sendBatch(prev.sessionId, prev.entries, true, prev.device, true)
    return { unclean: true, previousSessionId: prev.sessionId }
  }

  clearCrashBuffer()
  return { unclean: false }
}

function recordEntry(level: RemoteLogLevel, message: string, tag?: string): void {
  if (isManagementHashRoute()) return
  if (mode !== 'pending' && mode !== 'active') return

  const entry: RemoteLogEntry = {
    ts: new Date().toISOString(),
    seq: seq++,
    level,
    tag,
    message,
    route: currentRoute(),
  }

  if (mode === 'pending') {
    pendingEntries.push(entry)
    if (pendingEntries.length > PENDING_MAX_ENTRIES) {
      pendingEntries.shift()
    }
    return
  }

  ringEntries.push(entry)
  if (ringEntries.length > RING_MAX_ENTRIES) {
    ringEntries.shift()
  }
  sendQueue.push(entry)

  const immediate = level === 'error' || (tag !== undefined && IMMEDIATE_TAGS.has(tag))
  schedulePersist(immediate)
  scheduleFlush(immediate)
}

function activate(userId: string, expiresAt: number): void {
  if (isManagementHashRoute()) return
  if (pendingTimer) {
    clearTimeout(pendingTimer)
    pendingTimer = null
  }

  const wasActiveSameUser = mode === 'active' && activeUserId === userId
  activeUserId = userId
  activeExpiresAt = expiresAt

  if (wasActiveSameUser) return

  const recovered = checkAndRecoverPreviousSession(userId)

  mode = 'active'
  if (!sessionId) sessionId = createId()
  wrapConsole()
  attachGlobalListeners()
  attachCapgoListeners()
  loadDeviceMetaOnce()

  if (pendingEntries.length > 0) {
    for (const entry of pendingEntries) {
      ringEntries.push(entry)
      sendQueue.push(entry)
    }
    if (ringEntries.length > RING_MAX_ENTRIES) {
      ringEntries = ringEntries.slice(-RING_MAX_ENTRIES)
    }
    pendingEntries = []
  }

  if (recovered.unclean) {
    recordEntry(
      'warn',
      `Detected unclean restart (previous session ${recovered.previousSessionId}, no pagehide)`,
      'crash-recovery',
    )
  }

  schedulePersist(true)
  scheduleFlush(true)
}

/**
 * Call synchronously at the very top of main.tsx before React mounts.
 */
export function initRemoteLogger(): void {
  if (installed || typeof window === 'undefined') return
  installed = true
  sessionId = createId()
  deviceMeta = {
    platform: getPlatform(),
  }

  if (isManagementHashRoute()) {
    mode = 'disabled'
    return
  }

  const cached = readCachedConfig()
  if (cached) {
    activate(cached.userId, cached.expiresAt)
    recordEntry('info', `boot (cached active) platform=${getPlatform()} route=${currentRoute()}`, 'boot')
    return
  }

  mode = 'pending'
  wrapConsole()
  attachGlobalListeners()
  recordEntry('info', `boot (pending) platform=${getPlatform()} route=${currentRoute()}`, 'boot')

  pendingTimer = setTimeout(() => {
    pendingTimer = null
    if (mode === 'pending') {
      stopRemoteLogger(false)
    }
  }, PENDING_TIMEOUT_MS)
}

/**
 * Sync remote log toggle for the authenticated user (called on login/session load and resume).
 */
export async function syncRemoteLogConfig(userId: string | null): Promise<void> {
  if (typeof window === 'undefined' || isManagementHashRoute()) return

  if (!userId) {
    stopRemoteLogger(true)
    return
  }

  if (activeUserId && activeUserId !== userId) {
    stopRemoteLogger(true)
  }

  try {
    const res = await fetch(`${apiBaseUrl()}/client-logs/config`, {
      method: 'GET',
      headers: authHeaders(),
      credentials: 'include',
    })
    if (res.status === 401 || res.status === 403) {
      stopRemoteLogger(true)
      return
    }
    if (!res.ok) return

    const json = await res.json().catch(() => null)
    const payload = json?.data ?? json
    if (payload?.enabled === true) {
      const expiresAt =
        typeof payload.expiresAt === 'string' && !Number.isNaN(Date.parse(payload.expiresAt))
          ? Date.parse(payload.expiresAt)
          : Date.now() + 2 * 60 * 60 * 1000
      writeCachedConfig({ userId, enabled: true, expiresAt })
      activate(userId, expiresAt)
      logDiagnosticEvent('config', `remote logging enabled (expires ${new Date(expiresAt).toISOString()})`)
    } else {
      stopRemoteLogger(true)
    }
  } catch (err) {
    warnInternal('syncRemoteLogConfig failed', err)
  }
}

/**
 * Stop capturing and optionally clear cached toggle & crash recovery buffer.
 */
export function stopRemoteLogger(clearCache = false): void {
  if (pendingTimer) {
    clearTimeout(pendingTimer)
    pendingTimer = null
  }
  if (flushTimer) {
    clearTimeout(flushTimer)
    flushTimer = null
  }
  if (persistTimer) {
    clearTimeout(persistTimer)
    persistTimer = null
  }

  mode = 'disabled'
  pendingEntries = []
  sendQueue = []
  ringEntries = []
  activeUserId = null
  activeExpiresAt = null
  unwrapConsole()
  detachGlobalListeners()
  detachCapgoListeners()

  if (clearCache) {
    clearCachedConfig()
    clearCrashBuffer()
  }
}

/**
 * Emit a lightweight structured diagnostic event (no-op when disabled).
 */
export function logDiagnosticEvent(
  tag: string,
  message: string,
  extra?: unknown,
  level: RemoteLogLevel = 'info',
): void {
  if (mode !== 'pending' && mode !== 'active') return
  const text = extra !== undefined ? formatMessage([message, extra]) : formatMessage([message])
  recordEntry(level, text, tag)
}

/** @internal */
export function __resetRemoteLoggerForTests(): void {
  stopRemoteLogger(true)
  mode = 'idle'
  installed = false
  sessionId = ''
  seq = 0
  deviceMeta = {}
  deviceMetaLoading = false
  deviceMetaLoaded = false
  crashRecoveryChecked = false
  flushing = false
  inHook = false
  originalConsole = null
}
