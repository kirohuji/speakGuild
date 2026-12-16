/**
 * Opt-in audio playback diagnostics.
 *
 * Off by default (including Electron / Capacitor live-reload).
 * Enable in DevTools: localStorage.setItem('MANYU_AUDIO_DIAG', '1') then reload.
 * Console filter: MANYU_AUDIO_DIAG
 */

export const AUDIO_DIAG_PREFIX = '[MANYU_AUDIO_DIAG]'
const STORAGE_KEY = 'MANYU_AUDIO_DIAG'

export function isAudioDiagEnabled(): boolean {
  if (typeof window === 'undefined') return false
  try {
    return window.localStorage.getItem(STORAGE_KEY) === '1'
  } catch {
    return false
  }
}

function shorten(url: string | null | undefined, max = 120): string | null {
  if (!url) return null
  if (url.length <= max) return url
  return `${url.slice(0, max)}…`
}

function hostOf(url: string | null | undefined): string | null {
  if (!url) return null
  try {
    if (url.startsWith('asset://')) return 'asset://'
    if (url.startsWith('capacitor://') || url.startsWith('file:')) return 'local'
    return new URL(url.startsWith('//') ? `https:${url}` : url).host
  } catch {
    return 'unparsed'
  }
}

export function audioDiag(step: string, data?: Record<string, unknown>) {
  if (!isAudioDiagEnabled()) return
  const safe = data
    ? Object.fromEntries(
      Object.entries(data).map(([key, value]) => {
        if (typeof value === 'string' && (key.toLowerCase().includes('url') || key === 'resolved')) {
          return [key, shorten(value)]
        }
        return [key, value]
      }),
    )
    : undefined
  if (safe === undefined) console.log(`${AUDIO_DIAG_PREFIX} ${step}`)
  else console.log(`${AUDIO_DIAG_PREFIX} ${step}`, { ...safe, host: hostOf(typeof data?.url === 'string' ? data.url : typeof data?.requestedUrl === 'string' ? data.requestedUrl : null) })
}
