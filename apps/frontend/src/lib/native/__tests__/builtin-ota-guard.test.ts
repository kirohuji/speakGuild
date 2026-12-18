import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  BUILTIN_FINGERPRINT_FILENAME,
  LIVE_UPDATE_DIR_NAME,
  syncBuiltinOtaState,
} from '../../../../electron/builtin-ota-guard'

describe('syncBuiltinOtaState (Electron builtin OTA guard)', () => {
  let root: string
  let appPath: string
  let userDataPath: string
  const silentLogger = { info: vi.fn(), warn: vi.fn() }

  beforeEach(() => {
    vi.clearAllMocks()
    root = mkdtempSync(join(tmpdir(), 'manyu-ota-guard-'))
    appPath = join(root, 'app-root')
    userDataPath = join(root, 'user-data')
    mkdirSync(join(appPath, 'app'), { recursive: true })
  })

  afterEach(() => {
    rmSync(root, { recursive: true, force: true })
  })

  const writeBuiltinIndex = (html: string) => {
    writeFileSync(join(appPath, 'app', 'index.html'), html, 'utf8')
  }

  const seedOtaAndUserData = (bundleVersion = '1.0.3') => {
    const otaDir = join(userDataPath, LIVE_UPDATE_DIR_NAME, 'bundles', bundleVersion)
    const dataDir = join(userDataPath, 'manyu-data')
    mkdirSync(otaDir, { recursive: true })
    mkdirSync(dataDir, { recursive: true })
    writeFileSync(join(otaDir, 'index.html'), `<html>ota ${bundleVersion}</html>`, 'utf8')
    writeFileSync(join(dataDir, 'progress.db'), 'keep-me', 'utf8')
  }

  it('initializes fingerprint on fresh install without creating or failing on missing OTA dir', () => {
    writeBuiltinIndex('<script src="/assets/index-AAA.js"></script>')

    const res = syncBuiltinOtaState({ appPath, userDataPath, appVersion: '1.0.0', logger: silentLogger })

    expect(res.action).toBe('initialized')
    expect(existsSync(join(userDataPath, BUILTIN_FINGERPRINT_FILENAME))).toBe(true)
    expect(existsSync(join(userDataPath, LIVE_UPDATE_DIR_NAME))).toBe(false)
  })

  it('clears stale OTA on first upgrade from legacy build while preserving manyu-data', () => {
    writeBuiltinIndex('<script src="/assets/index-NEW.js"></script>')
    seedOtaAndUserData('1.0.3')

    const res = syncBuiltinOtaState({ appPath, userDataPath, appVersion: '1.0.0', logger: silentLogger })

    expect(res.action).toBe('cleared')
    expect(existsSync(join(userDataPath, LIVE_UPDATE_DIR_NAME))).toBe(false)
    expect(readFileSync(join(userDataPath, 'manyu-data', 'progress.db'), 'utf8')).toBe('keep-me')
    expect(existsSync(join(userDataPath, BUILTIN_FINGERPRINT_FILENAME))).toBe(true)
  })

  it('keeps newly downloaded OTA intact on normal relaunch when builtin is unchanged', () => {
    writeBuiltinIndex('<script src="/assets/index-AAA.js"></script>')
    const first = syncBuiltinOtaState({ appPath, userDataPath, appVersion: '1.0.0', logger: silentLogger })
    expect(first.action).toBe('initialized')

    // User subsequently downloads OTA 1.0.4.
    seedOtaAndUserData('1.0.4')

    const second = syncBuiltinOtaState({ appPath, userDataPath, appVersion: '1.0.0', logger: silentLogger })
    expect(second.action).toBe('unchanged')
    expect(existsSync(join(userDataPath, LIVE_UPDATE_DIR_NAME, 'bundles', '1.0.4', 'index.html'))).toBe(true)
  })

  it('clears stale OTA when builtin index.html changes even if appVersion stays 1.0.0', () => {
    writeBuiltinIndex('<script src="/assets/index-AAA.js"></script>')
    syncBuiltinOtaState({ appPath, userDataPath, appVersion: '1.0.0', logger: silentLogger })
    seedOtaAndUserData('1.0.3')

    // Rebuilt installer with same 1.0.0 version but new Vite entry hash.
    writeBuiltinIndex('<script src="/assets/index-BBB.js"></script>')
    const res = syncBuiltinOtaState({ appPath, userDataPath, appVersion: '1.0.0', logger: silentLogger })

    expect(res.action).toBe('cleared')
    expect(existsSync(join(userDataPath, LIVE_UPDATE_DIR_NAME))).toBe(false)
    expect(readFileSync(join(userDataPath, 'manyu-data', 'progress.db'), 'utf8')).toBe('keep-me')
  })

  it('clears stale OTA when appVersion bumps even if index.html is identical', () => {
    writeBuiltinIndex('<script src="/assets/index-AAA.js"></script>')
    syncBuiltinOtaState({ appPath, userDataPath, appVersion: '1.0.0', logger: silentLogger })
    seedOtaAndUserData('1.0.3')

    const res = syncBuiltinOtaState({ appPath, userDataPath, appVersion: '1.0.1', logger: silentLogger })

    expect(res.action).toBe('cleared')
    expect(existsSync(join(userDataPath, LIVE_UPDATE_DIR_NAME))).toBe(false)
  })

  it('skips in dev mode without removing OTA or writing fingerprint', () => {
    writeBuiltinIndex('<script src="/assets/index-AAA.js"></script>')
    seedOtaAndUserData('1.0.3')

    const res = syncBuiltinOtaState({ appPath, userDataPath, appVersion: '1.0.0', isDev: true, logger: silentLogger })

    expect(res).toEqual({ action: 'skipped', reason: 'dev' })
    expect(existsSync(join(userDataPath, LIVE_UPDATE_DIR_NAME))).toBe(true)
    expect(existsSync(join(userDataPath, BUILTIN_FINGERPRINT_FILENAME))).toBe(false)
  })

  it('skips when builtin app/index.html is missing without removing OTA', () => {
    seedOtaAndUserData('1.0.3')

    const res = syncBuiltinOtaState({ appPath, userDataPath, appVersion: '1.0.0', logger: silentLogger })

    expect(res).toEqual({ action: 'skipped', reason: 'missing-index' })
    expect(existsSync(join(userDataPath, LIVE_UPDATE_DIR_NAME))).toBe(true)
    expect(existsSync(join(userDataPath, BUILTIN_FINGERPRINT_FILENAME))).toBe(false)
  })

  it('does not overwrite fingerprint when removing OTA dir fails, and retries on next launch', () => {
    writeBuiltinIndex('<script src="/assets/index-AAA.js"></script>')
    const initial = syncBuiltinOtaState({ appPath, userDataPath, appVersion: '1.0.0', logger: silentLogger })
    expect(initial.action).toBe('initialized')
    const oldFingerprint = initial.action === 'initialized' ? initial.fingerprint : ''
    seedOtaAndUserData('1.0.3')

    writeBuiltinIndex('<script src="/assets/index-BBB.js"></script>')
    const failed = syncBuiltinOtaState({
      appPath,
      userDataPath,
      appVersion: '1.0.0',
      removeDir: () => { throw new Error('EPERM: locked') },
      logger: silentLogger,
    })

    expect(failed.action).toBe('failed')
    expect(silentLogger.warn).toHaveBeenCalled()
    expect(readFileSync(join(userDataPath, BUILTIN_FINGERPRINT_FILENAME), 'utf8')).toBe(oldFingerprint)

    // Next launch succeeds once lock is gone.
    const retried = syncBuiltinOtaState({ appPath, userDataPath, appVersion: '1.0.0', logger: silentLogger })
    expect(retried.action).toBe('cleared')
    expect(existsSync(join(userDataPath, LIVE_UPDATE_DIR_NAME))).toBe(false)
  })
})
