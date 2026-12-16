import { describe, expect, it, vi } from 'vitest'

vi.mock('@capacitor/core', () => ({
  Capacitor: { convertFileSrc: (url: string) => url },
}))

vi.mock('@/lib/native/platform', () => ({
  isElectron: () => true,
}))

const readFile = vi.fn()
vi.mock('@capacitor/filesystem', () => ({
  Directory: {
    Data: 'DATA',
    Cache: 'CACHE',
    Documents: 'DOCUMENTS',
    External: 'EXTERNAL',
    Library: 'LIBRARY',
  },
  Filesystem: {
    readFile: (...args: unknown[]) => readFile(...args),
  },
}))

import { Directory } from '@capacitor/filesystem'
import { parseManyuLocalFilesystemRef, readLocalUrlBlob } from '../read-local-file-blob'

describe('parseManyuLocalFilesystemRef', () => {
  it('maps Data segment to Directory.Data relative path', () => {
    expect(parseManyuLocalFilesystemRef('manyu-local://localhost/Data/offline-assets/paper.pdf')).toEqual({
      path: 'offline-assets/paper.pdf',
      directory: Directory.Data,
    })
  })

  it('decodes URI components in the path', () => {
    expect(parseManyuLocalFilesystemRef('manyu-local://localhost/Data/offline-assets/a%20b.pdf')).toEqual({
      path: 'offline-assets/a b.pdf',
      directory: Directory.Data,
    })
  })

  it('returns null for non-manyu URLs', () => {
    expect(parseManyuLocalFilesystemRef('capacitor://localhost/_capacitor_file_/Data/x.pdf')).toBeNull()
    expect(parseManyuLocalFilesystemRef('https://cdn.example/x.pdf')).toBeNull()
  })
})

describe('readLocalUrlBlob', () => {
  it('reads manyu-local URLs via Filesystem when fetch is unavailable', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('fetch manyu-local blocked') }))
    readFile.mockReset().mockResolvedValue({ data: btoa('%PDF-1.4') })
    const blob = await readLocalUrlBlob('manyu-local://localhost/Data/offline-assets/paper.pdf', 'application/pdf')
    expect(readFile).toHaveBeenCalledWith({
      path: 'offline-assets/paper.pdf',
      directory: Directory.Data,
    })
    expect(await blob.text()).toBe('%PDF-1.4')
    vi.unstubAllGlobals()
  })
})
