/**
 * Capacitor Filesystem for Capawesome Electron.
 * Stores under app.getPath('userData')/manyu-data/{Data|Cache|Documents|External}/...
 * getUri returns manyu-local:// URLs served by the protocol registered in
 * apps/frontend/electron/capacitor.electron.config.ts.
 */
import { app } from 'electron'
import {
  access,
  mkdir,
  readFile,
  readdir,
  rm,
  stat,
  writeFile,
  appendFile,
} from 'node:fs/promises'
import { dirname, join, normalize, relative, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'

const MARKER = '__capacitorElectronPlugin' as const

type DirectoryName = 'Data' | 'Cache' | 'Documents' | 'External' | 'Library' | string

interface PathOptions {
  path: string
  directory?: DirectoryName
  recursive?: boolean
  data?: string | Blob
  encoding?: 'utf8' | 'utf-8' | 'ascii' | 'base64'
}

function dataRoot(): string {
  return join(app.getPath('userData'), 'manyu-data')
}

function directoryFolder(directory?: DirectoryName): string {
  // Capacitor Directory enum serializes as DATA / CACHE / … (uppercase).
  switch (String(directory || 'DATA').toUpperCase()) {
    case 'CACHE':
      return 'Cache'
    case 'DOCUMENTS':
      return 'Documents'
    case 'EXTERNAL':
    case 'EXTERNAL_STORAGE':
      return 'External'
    case 'LIBRARY':
      return 'Library'
    case 'DATA':
    default:
      return 'Data'
  }
}

function resolveSafePath(options: { path: string; directory?: DirectoryName }): string {
  const root = resolve(dataRoot(), directoryFolder(options.directory))
  const cleaned = String(options.path || '')
    .replace(/^[/\\]+/, '')
    .replace(/\\/g, '/')
  const absolute = resolve(root, cleaned)
  const rel = relative(root, absolute)
  if (rel.startsWith('..') || rel.includes(`..${sep}`)) {
    throw new Error(`Filesystem path escapes sandbox: ${options.path}`)
  }
  return absolute
}

function toManyuLocalUri(absolutePath: string): string {
  const root = resolve(dataRoot())
  const rel = relative(root, absolutePath).split(sep).join('/')
  return `manyu-local://localhost/${rel.split('/').map(encodeURIComponent).join('/')}`
}

function bufferFromWriteData(data: string, encoding?: string): Buffer {
  // Match Capacitor mobile usage in this repo: binary writes are base64 strings,
  // often without an explicit encoding flag (e.g. user-recordings).
  if (encoding === 'utf8' || encoding === 'utf-8' || encoding === 'ascii') {
    return Buffer.from(data, 'utf8')
  }
  return Buffer.from(data, 'base64')
}

class FilesystemImpl {
  async load() {
    await mkdir(dataRoot(), { recursive: true })
    for (const folder of ['Data', 'Cache', 'Documents', 'External', 'Library']) {
      await mkdir(join(dataRoot(), folder), { recursive: true })
    }
  }

  async readFile(options: PathOptions) {
    const absolute = resolveSafePath(options)
    const buf = await readFile(absolute)
    if (options.encoding === 'utf8' || options.encoding === 'utf-8' || options.encoding === 'ascii') {
      return { data: buf.toString('utf8') }
    }
    return { data: buf.toString('base64') }
  }

  async writeFile(options: PathOptions) {
    const absolute = resolveSafePath(options)
    if (options.recursive !== false) {
      await mkdir(dirname(absolute), { recursive: true })
    }
    const data = options.data
    if (data == null) throw new Error('Filesystem.writeFile requires data')
    let buffer: Buffer
    if (typeof data === 'string') {
      buffer = bufferFromWriteData(data, options.encoding)
    } else {
      buffer = Buffer.from(await data.arrayBuffer())
    }
    await writeFile(absolute, buffer)
    return { uri: toManyuLocalUri(absolute) }
  }

  async appendFile(options: PathOptions) {
    const absolute = resolveSafePath(options)
    if (options.recursive !== false) {
      await mkdir(dirname(absolute), { recursive: true })
    }
    const data = options.data
    if (typeof data !== 'string') throw new Error('Filesystem.appendFile requires string data')
    await appendFile(absolute, bufferFromWriteData(data, options.encoding))
    return { uri: toManyuLocalUri(absolute) }
  }

  async deleteFile(options: PathOptions) {
    const absolute = resolveSafePath(options)
    await rm(absolute, { force: true })
  }

  async mkdir(options: PathOptions) {
    const absolute = resolveSafePath(options)
    await mkdir(absolute, { recursive: options.recursive !== false })
  }

  async rmdir(options: PathOptions) {
    const absolute = resolveSafePath(options)
    await rm(absolute, { recursive: options.recursive !== false, force: true })
  }

  async readdir(options: PathOptions) {
    const absolute = resolveSafePath(options)
    const entries = await readdir(absolute, { withFileTypes: true })
    return {
      files: entries.map((entry) => ({
        name: entry.name,
        type: entry.isDirectory() ? 'directory' : 'file',
        size: undefined as number | undefined,
        mtime: undefined as number | undefined,
        uri: toManyuLocalUri(join(absolute, entry.name)),
      })),
    }
  }

  async getUri(options: PathOptions) {
    const absolute = resolveSafePath(options)
    return { uri: toManyuLocalUri(absolute) }
  }

  async stat(options: PathOptions) {
    const absolute = resolveSafePath(options)
    const info = await stat(absolute)
    return {
      type: info.isDirectory() ? 'directory' : 'file',
      size: info.size,
      ctime: Math.floor(info.ctimeMs),
      mtime: Math.floor(info.mtimeMs),
      uri: toManyuLocalUri(absolute),
    }
  }

  async rename(options: { from: string; to: string; directory?: DirectoryName; toDirectory?: DirectoryName }) {
    const { rename: fsRename } = await import('node:fs/promises')
    const from = resolveSafePath({ path: options.from, directory: options.directory })
    const to = resolveSafePath({ path: options.to, directory: options.toDirectory ?? options.directory })
    await mkdir(dirname(to), { recursive: true })
    await fsRename(from, to)
  }

  async copy(options: { from: string; to: string; directory?: DirectoryName; toDirectory?: DirectoryName }) {
    const { copyFile } = await import('node:fs/promises')
    const from = resolveSafePath({ path: options.from, directory: options.directory })
    const to = resolveSafePath({ path: options.to, directory: options.toDirectory ?? options.directory })
    await mkdir(dirname(to), { recursive: true })
    await copyFile(from, to)
  }

  /** Used by protocol handler / diagnostics — not bridged. */
  resolvePath(options: PathOptions) {
    return resolveSafePath(options)
  }

  absoluteToFileUrl(absolutePath: string) {
    return pathToFileURL(normalize(absolutePath)).href
  }

  async exists(options: PathOptions) {
    try {
      await access(resolveSafePath(options))
      return { exists: true }
    } catch {
      return { exists: false }
    }
  }
}

;(FilesystemImpl as any)[MARKER] = {
  name: 'Filesystem',
  methods: [
    'readFile',
    'writeFile',
    'appendFile',
    'deleteFile',
    'mkdir',
    'rmdir',
    'readdir',
    'getUri',
    'stat',
    'rename',
    'copy',
  ],
}

export const Filesystem = FilesystemImpl
export { dataRoot, resolveSafePath, toManyuLocalUri, directoryFolder }
