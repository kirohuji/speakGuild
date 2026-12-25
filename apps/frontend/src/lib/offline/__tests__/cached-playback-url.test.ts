import { describe, expect, it, vi } from 'vitest'

vi.mock('@capacitor/core', () => ({
  Capacitor: {
    convertFileSrc: (url: string) => url,
    isNativePlatform: () => true,
  },
}))
vi.mock('@capacitor/filesystem', () => ({
  Directory: { Data: 'DATA' },
  Filesystem: {},
}))
vi.mock('capacitor-blob-writer', () => ({ default: vi.fn() }))
vi.mock('@/lib/native', () => ({
  hasAppFilesystem: () => true,
  isElectron: () => true,
}))
vi.mock('@/lib/file-asset-reference', () => ({
  fileAssetIdFromUrl: () => null,
}))
vi.mock('../unified-storage', () => ({ localDb: {} }))
vi.mock('../sha256-worker.service', () => ({ digestBuffer: vi.fn() }))
vi.mock('../audio-playback-diag', () => ({ audioDiag: vi.fn() }))

import { isCachedPlaybackUrl } from '../asset-cache.service'

describe('isCachedPlaybackUrl', () => {
  it('accepts Capacitor mobile convertFileSrc URLs', () => {
    expect(isCachedPlaybackUrl('capacitor://localhost/_capacitor_file_/Data/offline-assets/a.mp3')).toBe(true)
    expect(isCachedPlaybackUrl('http://localhost/_capacitor_file_/Data/offline-assets/a.mp3')).toBe(true)
    expect(isCachedPlaybackUrl('https://localhost/_capacitor_file_/Data/offline-assets/a.mp3')).toBe(true)
    expect(isCachedPlaybackUrl('http://10.0.2.2:5173/_capacitor_file_/data/user/0/lourd.manyu.app/files/offline-assets/a.mp3')).toBe(true)
  })

  it('accepts Electron manyu-local filesystem URLs', () => {
    expect(isCachedPlaybackUrl('manyu-local://localhost/Data/offline-assets/a.mp3')).toBe(true)
  })

  it('accepts raw file URIs', () => {
    expect(isCachedPlaybackUrl('file:///Users/me/Data/offline-assets/a.mp3')).toBe(true)
  })

  it('rejects remote HTTPS and empty values', () => {
    expect(isCachedPlaybackUrl('https://cdn.example.com/a.mp3')).toBe(false)
    expect(isCachedPlaybackUrl('')).toBe(false)
  })
})
