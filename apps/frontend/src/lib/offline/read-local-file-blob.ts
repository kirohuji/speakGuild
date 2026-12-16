import { Capacitor } from '@capacitor/core'
import { Directory, Filesystem } from '@capacitor/filesystem'
import { isElectron } from '@/lib/native/platform'

function base64ToBlob(base64: string, mimeType = 'application/octet-stream'): Blob {
  const binary = atob(base64)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
  return new Blob([bytes], { type: mimeType })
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
