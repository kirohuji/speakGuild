import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export const BUILTIN_FINGERPRINT_FILENAME = 'manyu-builtin-fingerprint.txt'
export const LIVE_UPDATE_DIR_NAME = 'capawesome-live-update'

export interface SyncBuiltinOtaOptions {
  appPath: string
  userDataPath: string
  appVersion: string
  isDev?: boolean
  /** Injectable for deterministic error-path testing. */
  removeDir?: (targetPath: string) => void
  logger?: Pick<Console, 'info' | 'warn'>
}

export type SyncBuiltinOtaResult =
  | { action: 'skipped'; reason: 'dev' | 'missing-index' | 'read-error'; error?: unknown }
  | { action: 'unchanged'; fingerprint: string }
  | { action: 'initialized'; fingerprint: string }
  | { action: 'cleared'; fingerprint: string }
  | { action: 'failed'; fingerprint: string; error: unknown }

function defaultRemoveDir(targetPath: string): void {
  rmSync(targetPath, { recursive: true, force: true })
}

/**
 * Ensures a newly installed/rebuilt Electron builtin web bundle is never shadowed
 * by a stale local `@capawesome/capacitor-live-update` OTA bundle, even when
 * `package.json` version stayed the same (e.g. `1.0.0`).
 *
 * Only touches `capawesome-live-update` and `manyu-builtin-fingerprint.txt`;
 * never touches `manyu-data`, `IndexedDB`, or `Local Storage`.
 */
export function syncBuiltinOtaState(options: SyncBuiltinOtaOptions): SyncBuiltinOtaResult {
  const {
    appPath,
    userDataPath,
    appVersion,
    isDev = false,
    removeDir = defaultRemoveDir,
    logger = console,
  } = options

  if (isDev) {
    return { action: 'skipped', reason: 'dev' }
  }

  const indexHtmlPath = join(appPath, 'app', 'index.html')
  if (!existsSync(indexHtmlPath)) {
    return { action: 'skipped', reason: 'missing-index' }
  }

  let indexBytes: Buffer
  try {
    indexBytes = readFileSync(indexHtmlPath)
  } catch (error) {
    logger.warn('[builtin-ota-guard] Failed to read builtin app/index.html:', error)
    return { action: 'skipped', reason: 'read-error', error }
  }

  const fingerprint = createHash('sha256')
    .update(`${appVersion}\n`)
    .update(indexBytes)
    .digest('hex')

  const fingerprintPath = join(userDataPath, BUILTIN_FINGERPRINT_FILENAME)
  let previous: string | null = null
  if (existsSync(fingerprintPath)) {
    try {
      previous = readFileSync(fingerprintPath, 'utf8').trim()
    } catch {
      previous = null
    }
  }

  if (previous === fingerprint) {
    return { action: 'unchanged', fingerprint }
  }

  const otaDir = join(userDataPath, LIVE_UPDATE_DIR_NAME)
  const hadOtaDir = existsSync(otaDir)
  if (hadOtaDir) {
    try {
      removeDir(otaDir)
    } catch (error) {
      // Do not overwrite the fingerprint on failure so the next launch retries.
      logger.warn('[builtin-ota-guard] Failed to remove stale live-update dir:', error)
      return { action: 'failed', fingerprint, error }
    }
  }

  try {
    mkdirSync(userDataPath, { recursive: true })
    writeFileSync(fingerprintPath, fingerprint, 'utf8')
  } catch (error) {
    logger.warn('[builtin-ota-guard] Failed to persist builtin fingerprint:', error)
    return { action: 'failed', fingerprint, error }
  }

  if (hadOtaDir) {
    logger.info(
      `[builtin-ota-guard] Builtin bundle changed (v${appVersion}); cleared stale OTA cache.`,
    )
    return { action: 'cleared', fingerprint }
  }

  return { action: 'initialized', fingerprint }
}
