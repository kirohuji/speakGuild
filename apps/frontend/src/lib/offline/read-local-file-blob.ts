import { Capacitor } from '@capacitor/core'
import { Directory, Filesystem } from '@capacitor/filesystem'
import { isElectron } from '@/lib/native/platform'

function base64ToBlob(base64: string, mimeType = 'application/octet-stream'): Blob {
  const binary = atob(base64)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
  return new Blob([bytes], { type: mimeType })
}

const MANYU_FOLDER_TO_DIRECTORY: Record<string, Directory> = {
  Data: Directory.Data,
  Cache: Directory.Cache,
  Documents: Directory.Documents,
  External: Directory.External,
  Library: Directory.Library,
}

/**
 * Map `manyu-local://localhost/Data/offline-assets/x.pdf` → Filesystem `{ path, directory }`.
 * URI path is relative to userData/manyu-data; Capacitor Directory is the first segment.
 */
export function parseManyuLocalFilesystemRef(url: string): { path: string; directory: Directory } | null {
  if (!url.startsWith('manyu-local:')) return null
  try {
    const parsed = new URL(url)
    const rel = decodeURIComponent(parsed.pathname.replace(/^\/+/, ''))
    const slash = rel.indexOf('/')
    if (slash <= 0) return null
    const folder = rel.slice(0, slash)
    const path = rel.slice(slash + 1)
    const directory = MANYU_FOLDER_TO_DIRECTORY[folder]
    if (!directory || !path) return null
    return { path, directory }
  } catch {
    return null
  }
}

/**
 * Read a file under Capacitor Directory into a Blob.
 *
 * Mobile can stream via convertFileSrc + fetch. Electron live-reload pages are
 * served from http(s), where Chromium rejects fetch("manyu-local://…").
 */
export async function readLocalFileBlob(
  path: string,
  directory: Directory = Directory.Data,
  mimeType = 'application/octet-stream',
): Promise<Blob> {
  if (isElectron()) {
    const { data } = await Filesystem.readFile({ path, directory })
    if (typeof Blob !== 'undefined' && data instanceof Blob) return data
    if (typeof data === 'string') return base64ToBlob(data, mimeType)
    throw new Error(`Cannot read local file: ${path}`)
  }

  const uri = await Filesystem.getUri({ path, directory })
  const src = uri.uri.startsWith('manyu-local:')
    ? uri.uri
    : Capacitor.convertFileSrc(uri.uri)
  const response = await fetch(src)
  if (!response.ok) throw new Error(`Cannot read local file (${response.status}): ${path}`)
  return response.blob()
}

/**
 * Read bytes from a WebView-loadable local URL (manyu-local / capacitor bridge / file).
 * Prefer this for pdf.js and export — never rely on fetch(manyu-local) under live-reload.
 */
export async function readLocalUrlBlob(
  fileUrl: string,
  mimeType = 'application/octet-stream',
): Promise<Blob> {
  try {
    const response = await fetch(fileUrl)
    if (response.ok) return await response.blob()
  } catch {
    // fall through — Electron live-reload rejects manyu-local fetch
  }

  const manyu = parseManyuLocalFilesystemRef(fileUrl)
  if (manyu) return readLocalFileBlob(manyu.path, manyu.directory, mimeType)

  if (!fileUrl.startsWith('file:') && !fileUrl.startsWith('/') && !fileUrl.includes('/_capacitor_file_')) {
    throw new Error(`Cannot read local URL: ${fileUrl}`)
  }

  const candidates: Array<{ path: string; directory?: Directory }> = []
  if (fileUrl.startsWith('file://') || fileUrl.startsWith('/')) {
    candidates.push({ path: fileUrl })
  }
  const bridgeMatch = fileUrl.match(/\/_capacitor_file_(\/.+)$/)
  if (bridgeMatch?.[1]) {
    candidates.push({ path: `file://${bridgeMatch[1]}` }, { path: bridgeMatch[1] })
  }

  for (const candidate of candidates) {
    try {
      const { data } = await Filesystem.readFile(
        candidate.directory
          ? { path: candidate.path, directory: candidate.directory }
          : { path: candidate.path },
      )
      if (typeof Blob !== 'undefined' && data instanceof Blob) return data
      if (typeof data === 'string') return base64ToBlob(data, mimeType)
    } catch {
      // try next
    }
  }
  throw new Error(`Cannot read local URL: ${fileUrl}`)
}
