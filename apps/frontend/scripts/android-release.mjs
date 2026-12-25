/**
 * 打 Android 正式包：读取 apps/frontend/.env 中的签名变量，关闭热更新后同步并 assembleRelease。
 */
import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const frontendRoot = join(dirname(fileURLToPath(import.meta.url)), '..')
const envFile = join(frontendRoot, '.env')
const androidDir = join(frontendRoot, 'android')

function loadEnvFile(path) {
  if (!existsSync(path)) return
  const text = readFileSync(path, 'utf8')
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const idx = trimmed.indexOf('=')
    if (idx <= 0) continue
    const key = trimmed.slice(0, idx).trim()
    const value = trimmed.slice(idx + 1).trim()
    if (!(key in process.env) || !process.env[key]) {
      process.env[key] = value
    }
  }
}

function run(command, args, cwd) {
  const result = spawnSync(command, args, {
    cwd,
    stdio: 'inherit',
    env: process.env,
    shell: process.platform === 'win32',
  })
  if (result.status !== 0) {
    process.exit(result.status ?? 1)
  }
}

loadEnvFile(envFile)

const required = [
  'ANDROID_KEYSTORE_PATH',
  'ANDROID_KEYSTORE_PASSWORD',
  'ANDROID_KEY_ALIAS',
  'ANDROID_KEY_PASSWORD',
]
const missing = required.filter((key) => !process.env[key])
if (missing.length) {
  console.error(`[android-release] missing ${missing.join(', ')} in apps/frontend/.env`)
  process.exit(1)
}
if (!existsSync(process.env.ANDROID_KEYSTORE_PATH)) {
  console.error(`[android-release] keystore not found: ${process.env.ANDROID_KEYSTORE_PATH}`)
  process.exit(1)
}

delete process.env.CAP_LIVE_RELOAD_URL

const javaHome = (process.env.ANDROID_JAVA_HOME || process.env.JAVA_HOME || '').trim()
if (!javaHome || !existsSync(join(javaHome, 'bin', process.platform === 'win32' ? 'java.exe' : 'java'))) {
  console.error('[android-release] JDK 21 not found. Set ANDROID_JAVA_HOME in apps/frontend/.env')
  process.exit(1)
}
process.env.JAVA_HOME = javaHome
process.env.ANDROID_HOME ??= process.env.ANDROID_SDK_ROOT || 'D:\\android-sdk'
process.env.ANDROID_SDK_ROOT ??= process.env.ANDROID_HOME
const nextPath = `${process.env.JAVA_HOME}\\bin;${process.env.Path || process.env.PATH || ''}`
process.env.Path = nextPath
process.env.PATH = nextPath

console.log('[android-release] applicationId=', process.env.ANDROID_APPLICATION_ID || 'lourd.manyu.app')
console.log('[android-release] alias=', process.env.ANDROID_KEY_ALIAS)
console.log('[android-release] keystore=', process.env.ANDROID_KEYSTORE_PATH)
console.log('[android-release] java=', process.env.JAVA_HOME)

run(process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm', ['build'], frontendRoot)
run(process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm', ['exec', 'cap', 'sync', 'android'], frontendRoot)
run(process.platform === 'win32' ? 'gradlew.bat' : './gradlew', ['assembleRelease'], androidDir)

const apkSrc = join(androidDir, 'app', 'build', 'outputs', 'apk', 'release', 'app-release.apk')
if (!existsSync(apkSrc)) {
  console.error('[android-release] app-release.apk not found')
  process.exit(1)
}

const outDir = join(frontendRoot, 'release')
mkdirSync(outDir, { recursive: true })
const apkDst = join(outDir, 'manyuding-release.apk')
copyFileSync(apkSrc, apkDst)
console.log('[android-release] apk=', apkDst)
