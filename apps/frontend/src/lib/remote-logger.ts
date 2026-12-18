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
const IMMEDIATE_TAGS = new Set([
  'boot',
  'appReloaded',
  'updateFailed',
  'pagehide',
  'beforeunload',
  'freeze',
  'crash-recovery',
  'appState',
  'ota.snapshot',
  'ota.bundles',
  'ota.appReady',
  'ota.set',
  'ota.setNext',
  'ota.updateAvailable',
  'ota.downloadFailed',
  'bridge.call',
  'bridge.err',
  'bridge.event',
])

const IGNORED_BRIDGE_PLUGINS = new Set([
  'Console',
  'CapacitorHttp',
  'CapacitorCookies',
  'Preferences',
  'CapacitorSQLite',
  'Filesystem',
])

const TRACE_RESPONSE_PLUGINS = new Set([
  'CapacitorUpdater',
  'LiveUpdate',
  'App',
  'SplashScreen',
  'Browser',
])

const UPDATER_STACK_METHODS = new Set([
  'reload',
  'set',
  'reset',
  'next',
  'setBundleError',
  'delete',
  'download',
  'setChannel',
])

const CAPGO_ALL_EVENTS = [
  'appReloaded',
  'appReady',
  'updateFailed',
  'downloadFailed',
  'updateAvailable',
  'downloadComplete',
  'noNeedUpdate',
  'updateCheckResult',
  'set',
  'setNext',
  'breakingAvailable',
  'majorAvailable',
] as const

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
let inBridgeHook = false
let pageHidden = false
let otaSnapshotLogged = false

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
let appListenersAttached = false
let appHandles: Array<{ remove: () => Promise<void> | void }> = []
let bridgeTraceAttached = false
let restoreBridgeFns: Array<() => void> = []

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

function uptimeMs(): number {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    return Math.round(performance.now())
  }
  return -1
}

function currentHref(): string {
  if (typeof window === 'undefined') return ''
  return redactSensitiveText(window.location.href || '').slice(0, 200)
}

function currentNavType(): string {
  try {
    if (typeof performance === 'undefined' || typeof performance.getEntriesByType !== 'function') {
      return 'unknown'
    }
    const nav = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined
    return nav?.type || 'unknown'
  } catch {
    return 'unknown'
  }
}

function shortCallerStack(skip = 2, limit = 3): string {
  try {
    const raw = new Error().stack
    if (!raw) return ''
    return raw
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith('Error'))
      .slice(skip, skip + limit)
      .join(' <- ')
      .slice(0, 320)
  } catch {
    return ''
  }
}

function readCapgoWebViewSession(): string {
  try {
    const raw = localStorage.getItem('CapacitorUpdater.webViewSession')
    if (!raw) return 'none'
    const parsed = JSON.parse(raw) as { id?: string; active?: boolean; updated_at?: string }
    return JSON.stringify({
      id: typeof parsed?.id === 'string' ? parsed.id.slice(0, 24) : undefined,
      active: parsed?.active,
      updatedAt: parsed?.updated_at,
    })
  } catch {
    return 'err'
  }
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
  recordEntry('info', `visibility=${state} uptimeMs=${uptimeMs()} pageHidden=${pageHidden}`, 'visibility')
  if (state === 'hidden' && mode === 'active') {
    if (!pageHidden) {
      schedulePersist(true)
    }
    void flushQueue(true)
  }
}

const onPageHide = (event: PageTransitionEvent) => {
  pageHidden = true
  const vis = typeof document !== 'undefined' ? document.visibilityState : 'unknown'
  recordEntry(
    'info',
    `pagehide persisted=${Boolean(event.persisted)} visibility=${vis} uptimeMs=${uptimeMs()} nav=${currentNavType()} href=${currentHref()}`,
    'pagehide',
  )
  if (mode === 'active') {
    if (persistTimer) {
      clearTimeout(persistTimer)
      persistTimer = null
    }
    persistCrashBuffer(false)
    void flushQueue(true)
  }
}

const onPageShow = (event: PageTransitionEvent) => {
  pageHidden = false
  if (mode === 'active') {
    recordEntry('info', `pageshow persisted=${Boolean(event.persisted)} uptimeMs=${uptimeMs()}`, 'pageshow')
  }
}

const onBeforeUnload = () => {
  recordEntry('warn', `beforeunload uptimeMs=${uptimeMs()} href=${currentHref()}`, 'beforeunload')
  if (mode === 'active') {
    void flushQueue(true)
  }
}

const onFreeze = () => {
  recordEntry('warn', `freeze uptimeMs=${uptimeMs()}`, 'freeze')
  if (mode === 'active') {
    void flushQueue(true)
  }
}

const onDocumentResume = () => {
  if (mode === 'active') {
    recordEntry('info', `document.resume uptimeMs=${uptimeMs()}`, 'resume')
  }
}

const onWindowFocus = () => {
  if (mode === 'active') {
    recordEntry('info', `window.focus uptimeMs=${uptimeMs()}`, 'focus')
  }
}

const onWindowBlur = () => {
  if (mode === 'active') {
    recordEntry('info', `window.blur uptimeMs=${uptimeMs()}`, 'blur')
  }
}

const onRouteChange = () => {
  if (mode === 'active') {
    recordEntry('info', `route=${currentRoute()} uptimeMs=${uptimeMs()}`, 'route')
  }
}

function attachGlobalListeners(): void {
  if (globalListenersAttached || typeof window === 'undefined') return
  window.addEventListener('error', onWindowError)
  window.addEventListener('unhandledrejection', onUnhandledRejection)
  document.addEventListener('visibilitychange', onVisibilityChange)
  window.addEventListener('pagehide', onPageHide)
  window.addEventListener('pageshow', onPageShow)
  window.addEventListener('beforeunload', onBeforeUnload)
  document.addEventListener('freeze', onFreeze)
  document.addEventListener('resume', onDocumentResume)
  window.addEventListener('focus', onWindowFocus)
  window.addEventListener('blur', onWindowBlur)
  window.addEventListener('hashchange', onRouteChange)
  window.addEventListener('popstate', onRouteChange)
  globalListenersAttached = true
}

function detachGlobalListeners(): void {
  if (!globalListenersAttached || typeof window === 'undefined') return
  window.removeEventListener('error', onWindowError)
  window.removeEventListener('unhandledrejection', onUnhandledRejection)
  document.removeEventListener('visibilitychange', onVisibilityChange)
  window.removeEventListener('pagehide', onPageHide)
  window.removeEventListener('pageshow', onPageShow)
  window.removeEventListener('beforeunload', onBeforeUnload)
  document.removeEventListener('freeze', onFreeze)
  document.removeEventListener('resume', onDocumentResume)
  window.removeEventListener('focus', onWindowFocus)
  window.removeEventListener('blur', onWindowBlur)
  window.removeEventListener('hashchange', onRouteChange)
  window.removeEventListener('popstate', onRouteChange)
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
      const addAnyListener = CapacitorUpdater.addListener.bind(CapacitorUpdater) as (
        eventName: string,
        listenerFunc: (state: unknown) => void,
      ) => Promise<{ remove: () => Promise<void> | void }>

      const results = await Promise.allSettled(
        CAPGO_ALL_EVENTS.map((eventName) =>
          addAnyListener(eventName, (state: unknown) => {
            const level: RemoteLogLevel =
              eventName === 'updateFailed' || eventName === 'downloadFailed'
                ? 'error'
                : eventName === 'appReloaded' || eventName === 'breakingAvailable'
                  ? 'warn'
                  : 'info'
            const tag = eventName === 'appReloaded' || eventName === 'updateFailed' ? eventName : `ota.${eventName}`
            const msg =
              state === undefined
                ? `CapacitorUpdater ${eventName} uptimeMs=${uptimeMs()}`
                : formatMessage([`CapacitorUpdater ${eventName} uptimeMs=${uptimeMs()}`, state])
            recordEntry(level, msg, tag)
          }),
        ),
      )

      const handles: Array<{ remove: () => Promise<void> | void }> = []
      const failed: string[] = []
      results.forEach((res, idx) => {
        if (res.status === 'fulfilled') handles.push(res.value)
        else failed.push(CAPGO_ALL_EVENTS[idx])
      })

      if (mode !== 'active') {
        handles.forEach((h) => void Promise.resolve(h.remove()).catch(() => undefined))
        capgoListenersAttached = false
        return
      }
      capgoHandles = handles
      if (failed.length > 0) {
        recordEntry('warn', `capgo listener skipped: ${failed.join(',')}`, 'ota.listeners')
      }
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

function attachAppListeners(): void {
  if (appListenersAttached || (!isCapacitorMobile() && !isElectron())) return
  appListenersAttached = true
  void import('@capacitor/app')
    .then(async ({ App }) => {
      if (mode !== 'active') {
        appListenersAttached = false
        return
      }
      const results = await Promise.allSettled([
        App.addListener('appStateChange', (state) => {
          recordEntry('info', `App.appStateChange isActive=${state?.isActive} uptimeMs=${uptimeMs()}`, 'appState')
        }),
        App.addListener('pause', () => {
          recordEntry('info', `App.pause uptimeMs=${uptimeMs()}`, 'appState')
        }),
        App.addListener('resume', () => {
          recordEntry('info', `App.resume uptimeMs=${uptimeMs()}`, 'appState')
        }),
        App.addListener('appUrlOpen', (data) => {
          recordEntry('warn', formatMessage([`App.appUrlOpen uptimeMs=${uptimeMs()}`, data]), 'appState')
        }),
        App.addListener('appRestoredResult', (data) => {
          recordEntry('info', formatMessage([`App.appRestoredResult uptimeMs=${uptimeMs()}`, data]), 'appState')
        }),
      ])
      const handles: Array<{ remove: () => Promise<void> | void }> = []
      results.forEach((r) => {
        if (r.status === 'fulfilled') handles.push(r.value)
      })
      if (mode !== 'active') {
        handles.forEach((h) => void Promise.resolve(h.remove()).catch(() => undefined))
        appListenersAttached = false
        return
      }
      appHandles = handles
    })
    .catch((err) => {
      appListenersAttached = false
      warnInternal('failed to attach App listeners', err)
    })
}

function detachAppListeners(): void {
  const handles = appHandles
  appHandles = []
  appListenersAttached = false
  handles.forEach((h) => void Promise.resolve(h.remove()).catch(() => undefined))
}

function attachBridgeTrace(): void {
  if (bridgeTraceAttached || typeof window === 'undefined' || (!isCapacitorMobile() && !isElectron())) return
  const cap = (window as unknown as { Capacitor?: Record<string, unknown> }).Capacitor
  if (!cap || typeof cap !== 'object') return

  const wrapMethod = (key: 'toNative' | 'fromNative' | 'triggerEvent', factory: (orig: (...args: any[]) => any) => (...args: any[]) => any) => {
    try {
      const orig = cap[key]
      const desc = Object.getOwnPropertyDescriptor(cap, key)
      if (typeof orig !== 'function' || (desc && desc.writable === false && !desc.set)) return
      const wrapped = factory(orig as (...args: any[]) => any)
      cap[key] = wrapped
      restoreBridgeFns.push(() => {
        try {
          if (cap[key] === wrapped) cap[key] = orig
        } catch {
          // ignore
        }
      })
    } catch {
      // ignore if non-configurable
    }
  }

  wrapMethod('toNative', (orig) => function tracedToNative(this: unknown, pluginName: string, methodName: string, options: unknown, storedCallback: unknown) {
    if (mode === 'active' && !inBridgeHook && !IGNORED_BRIDGE_PLUGINS.has(pluginName)) {
      inBridgeHook = true
      try {
        const parts = [`-> ${pluginName}.${methodName} uptimeMs=${uptimeMs()}`]
        if (TRACE_RESPONSE_PLUGINS.has(pluginName) && options !== undefined && options !== null) {
          parts.push(safeSerializeArg(options).slice(0, 220))
        }
        if ((pluginName === 'CapacitorUpdater' || pluginName === 'LiveUpdate') && UPDATER_STACK_METHODS.has(methodName)) {
          const stack = shortCallerStack(2, 3)
          if (stack) parts.push(`stack=${stack}`)
        }
        recordEntry('info', redactSensitiveText(parts.join(' ')), 'bridge.call')
      } finally {
        inBridgeHook = false
      }
    }
    return orig.call(this, pluginName, methodName, options, storedCallback)
  })

  wrapMethod('fromNative', (orig) => function tracedFromNative(this: unknown, result: Record<string, unknown>) {
    if (mode === 'active' && !inBridgeHook && result && typeof result === 'object') {
      const pluginId = String(result.pluginId ?? '')
      const methodName = String(result.methodName ?? '')
      const hasError = Boolean(result.error)
      if (!IGNORED_BRIDGE_PLUGINS.has(pluginId) && (hasError || TRACE_RESPONSE_PLUGINS.has(pluginId))) {
        inBridgeHook = true
        try {
          const summary = hasError
            ? `err=${safeSerializeArg(result.error).slice(0, 240)}`
            : `ok=${String(result.success ?? true)} data=${safeSerializeArg(result.data).slice(0, 240)}`
          recordEntry(
            hasError ? 'error' : 'info',
            redactSensitiveText(`<- ${pluginId}.${methodName} uptimeMs=${uptimeMs()} ${summary}`),
            hasError ? 'bridge.err' : 'bridge.res',
          )
        } finally {
          inBridgeHook = false
        }
      }
    }
    return orig.call(this, result)
  })

  wrapMethod('triggerEvent', (orig) => function tracedTriggerEvent(this: unknown, eventName: string, target: string, eventData: unknown) {
    if (mode === 'active' && !inBridgeHook) {
      inBridgeHook = true
      try {
        const extra = eventData !== undefined ? ` data=${safeSerializeArg(eventData).slice(0, 200)}` : ''
        recordEntry(
          'info',
          redactSensitiveText(`evt ${eventName} target=${target} uptimeMs=${uptimeMs()}${extra}`),
          'bridge.event',
        )
      } finally {
        inBridgeHook = false
      }
    }
    return orig.call(this, eventName, target, eventData)
  })

  bridgeTraceAttached = true
}

function detachBridgeTrace(): void {
  const fns = restoreBridgeFns
  restoreBridgeFns = []
  bridgeTraceAttached = false
  fns.forEach((fn) => fn())
}

function captureOtaSnapshotOnce(): void {
  if (otaSnapshotLogged || !isCapacitorMobile()) return
  otaSnapshotLogged = true
  void Promise.all([
    import('@capgo/capacitor-updater'),
    import('@capacitor/app'),
    import('@capacitor/device'),
  ])
    .then(async ([{ CapacitorUpdater }, { App }, { Device }]) => {
      if (mode !== 'active') return
      const settled = async <T,>(fn: () => Promise<T>): Promise<T | { err: string }> => {
        try {
          return await fn()
        } catch (err) {
          return { err: err instanceof Error ? err.message : String(err) }
        }
      }
      const [
        pluginVersion,
        builtinVersion,
        current,
        nextBundle,
        autoUpdateEnabled,
        autoUpdateAvailable,
        channel,
        listRes,
        appInfo,
        devInfo,
      ] = await Promise.all([
        settled(() => CapacitorUpdater.getPluginVersion()),
        settled(() => CapacitorUpdater.getBuiltinVersion()),
        settled(() => CapacitorUpdater.current()),
        settled(() => CapacitorUpdater.getNextBundle()),
        settled(() => CapacitorUpdater.isAutoUpdateEnabled()),
        settled(() => CapacitorUpdater.isAutoUpdateAvailable()),
        settled(() => CapacitorUpdater.getChannel()),
        settled(() => CapacitorUpdater.list()),
        settled(() => App.getInfo()),
        settled(() => Device.getInfo()),
      ])

      if (mode !== 'active') return
      recordEntry(
        'info',
        formatMessage([
          {
            plugin: pluginVersion,
            builtin: builtinVersion,
            autoUpdate: autoUpdateEnabled,
            autoUpdateAvail: autoUpdateAvailable,
            channel,
            next:
              nextBundle && !('err' in nextBundle)
                ? { id: nextBundle.id, v: nextBundle.version, s: nextBundle.status }
                : nextBundle,
            current:
              current && !('err' in current)
                ? {
                    native: current.native,
                    id: current.bundle?.id,
                    v: current.bundle?.version,
                    s: current.bundle?.status,
                    dl: current.bundle?.downloaded,
                  }
                : current,
            app: 'err' in appInfo ? appInfo : { v: appInfo.version, b: appInfo.build, id: appInfo.id },
            dev: 'err' in devInfo ? devInfo : { model: devInfo.model, os: devInfo.osVersion },
            href: currentHref(),
            capgoSession: readCapgoWebViewSession(),
          },
        ]),
        'ota.snapshot',
      )

      if (!('err' in listRes) && Array.isArray(listRes?.bundles)) {
        const compact = listRes.bundles.map((b) => ({
          id: b.id,
          v: b.version,
          s: b.status,
          dl: b.downloaded,
        }))
        recordEntry('info', formatMessage([{ count: compact.length, bundles: compact }]), 'ota.bundles')
      }
    })
    .catch((err) => {
      warnInternal('captureOtaSnapshotOnce failed', err)
    })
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
  if (!pageHidden) {
    schedulePersist(immediate)
  }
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
  attachAppListeners()
  attachBridgeTrace()
  loadDeviceMetaOnce()
  captureOtaSnapshotOnce()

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

  const bootMeta = `platform=${getPlatform()} route=${currentRoute()} nav=${currentNavType()} vis=${typeof document !== 'undefined' ? document.visibilityState : 'unknown'} href=${currentHref()}`

  const cached = readCachedConfig()
  if (cached) {
    activate(cached.userId, cached.expiresAt)
    recordEntry('info', `boot (cached active) ${bootMeta}`, 'boot')
    return
  }

  mode = 'pending'
  wrapConsole()
  attachGlobalListeners()
  recordEntry('info', `boot (pending) ${bootMeta}`, 'boot')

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
  pageHidden = false
  otaSnapshotLogged = false
  unwrapConsole()
  detachGlobalListeners()
  detachCapgoListeners()
  detachAppListeners()
  detachBridgeTrace()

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
  inBridgeHook = false
  pageHidden = false
  otaSnapshotLogged = false
  originalConsole = null
}
