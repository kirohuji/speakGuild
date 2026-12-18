import { getBearerToken } from '@/features/auth/client'
import { patch } from '@/lib/request'
import type { RemoteLogDevice, RemoteLogLevel } from '@/lib/remote-logger'

export interface ClientLogItem {
  ts: string
  seq: number
  level: RemoteLogLevel
  tag?: string
  message: string
  route?: string
  sessionId: string
  isCrashRecovery: boolean
  device: RemoteLogDevice
}

export interface ClientLogStreamPayload {
  userId: string
  receivedAt: string
  entries: ClientLogItem[]
}

export interface ClientLogToggleResult {
  enabled: boolean
  expiresAt: string | null
}

export type ClientLogStreamStatus = 'idle' | 'connecting' | 'connected' | 'reconnecting' | 'error'

function apiBaseUrl(): string {
  return (import.meta.env.VITE_API_BASE_URL || '/api/v1/manyu').replace(/\/$/, '')
}

export function setUserRemoteLog(userId: string, enabled: boolean): Promise<ClientLogToggleResult> {
  return patch<ClientLogToggleResult>(`/admin/client-logs/users/${encodeURIComponent(userId)}`, {
    enabled,
  })
}

export function subscribeClientLogs(
  userId: string,
  handlers: {
    onEntries: (entries: ClientLogItem[]) => void
    onStatus: (status: ClientLogStreamStatus, errorMessage?: string) => void
  },
): () => void {
  let closed = false
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null
  let controller: AbortController | null = null

  const url = `${apiBaseUrl()}/admin/client-logs/stream?userId=${encodeURIComponent(userId)}`

  const scheduleReconnect = () => {
    if (closed) return
    handlers.onStatus('reconnecting')
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null
      void connect()
    }, 2000)
  }

  const dispatchEventBlock = (block: string) => {
    const lines = block.split(/\r?\n/)
    let eventName = 'message'
    const dataLines: string[] = []
    for (const line of lines) {
      if (!line || line.startsWith(':')) continue
      if (line.startsWith('event:')) {
        eventName = line.slice(6).trim()
      } else if (line.startsWith('data:')) {
        dataLines.push(line.slice(5).trimStart())
      }
    }
    if (dataLines.length === 0) return
    const rawData = dataLines.join('\n')
    try {
      const parsed = JSON.parse(rawData)
      if (eventName === 'ready') {
        handlers.onStatus('connected')
      } else if (eventName === 'logs') {
        const payload = parsed as ClientLogStreamPayload
        if (Array.isArray(payload?.entries) && payload.entries.length > 0) {
          handlers.onEntries(payload.entries)
        }
      }
    } catch {
      // ignore malformed SSE chunk
    }
  }

  const connect = async () => {
    if (closed) return
    controller = new AbortController()
    const headers: Record<string, string> = {
      Accept: 'text/event-stream',
    }
    const token = getBearerToken()
    if (token) headers.Authorization = `Bearer ${token}`

    try {
      const res = await fetch(url, {
        method: 'GET',
        headers,
        credentials: 'include',
        signal: controller.signal,
      })

      if (res.status === 401 || res.status === 403) {
        handlers.onStatus('error', '无权限或登录已过期')
        return
      }
      if (!res.ok || !res.body) {
        scheduleReconnect()
        return
      }

      handlers.onStatus('connected')
      const reader = res.body.getReader()
      const decoder = new TextDecoder('utf-8')
      let buffer = ''

      while (!closed) {
        const { value, done } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })

        let boundary = buffer.indexOf('\n\n')
        while (boundary !== -1) {
          const block = buffer.slice(0, boundary)
          buffer = buffer.slice(boundary + 2)
          dispatchEventBlock(block)
          boundary = buffer.indexOf('\n\n')
        }
      }

      if (!closed) scheduleReconnect()
    } catch (err: any) {
      if (closed || err?.name === 'AbortError') return
      scheduleReconnect()
    }
  }

  handlers.onStatus('connecting')
  void connect()

  return () => {
    closed = true
    if (reconnectTimer) {
      clearTimeout(reconnectTimer)
      reconnectTimer = null
    }
    controller?.abort()
    controller = null
  }
}
