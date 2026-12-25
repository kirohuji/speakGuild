/**
 * 打 Android 正式包：
 * - 只读取 ANDROID_* 签名变量，避免把 .env 里的本地 VITE_ 地址注入生产构建
 * - 前端生产地址以 apps/frontend/.env.production 为准
 */
import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const frontendRoot = join(dirname(fileURLToPath(import.meta.url)), '..')
const envFile = join(frontendRoot, '.env')
const productionEnvFile = join(frontendRoot, '.env.production')
const androidDir = join(frontendRoot, 'android')
const PRODUCTION_API_ORIGIN = 'https://manyuding.yingyudatech.com'

function parseEnvFile(path) {
  if (!existsSync(path)) return {}
  const parsed = {}
  const text = readFileSync(path, 'utf8')
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const idx = trimmed.indexOf('=')
    if (idx <= 0) continue
    parsed[trimmed.slice(0, idx).trim()] = trimmed.slice(idx + 1).trim()
  }
  return parsed
}

function loadAndroidEnv(path) {
  const parsed = parseEnvFile(path)
  for (const [key, value] of Object.entries(parsed)) {
    if (!key.startsWith('ANDROID_')) continue
    if (!(key in process.env) || !process.env[key]) {
      process.env[key] = value
    }
  }
}

function stripViteEnv() {
  for (const key of Object.keys(process.env)) {
    if (key.startsWith('VITE_')) {
      delete process.env[key]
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

function assertProductionBundle() {
  const assetsDir = join(frontendRoot, 'dist', 'assets')
  if (!existsSync(assetsDir)) {
    console.error('[android-release] dist/assets not found after build')
    process.exit(1)
  }

  let productionHits = 0
  let localhostApiHits = 0
  for (const name of readdirSync(assetsDir)) {
    if (!name.endsWith('.js')) continue
    const text = readFileSync(join(assetsDir, name), 'utf8')
    productionHits += text.split(PRODUCTION_API_ORIGIN).length - 1
    localhostApiHits += text.split('http://localhost:3001/api').length - 1
  }

  if (productionHits === 0) {
    console.error(`[android-release] production API origin missing: ${PRODUCTION_API_ORIGIN}`)
    process.exit(1)
  }
  if (localhostApiHits > 0) {
    console.error('[android-release] production bundle still contains http://localhost:3001/api')
    process.exit(1)
  }
}

loadAndroidEnv(envFile)
loadAndroidEnv(productionEnvFile)

const required = [
  'ANDROID_KEYSTORE_PATH',
  'ANDROID_KEYSTORE_PASSWORD',
  'ANDROID_KEY_ALIAS',
  'ANDROID_KEY_PASSWORD',
]
const missing = required.filter((key) => !process.env[key])
if (missing.length) {
  console.error(`[android-release] missing ${missing.join(', ')} in apps/frontend/.env or .env.production`)
  process.exit(1)
}
if (!existsSync(process.env.ANDROID_KEYSTORE_PATH)) {
  console.error(`[android-release] keystore not found: ${process.env.ANDROID_KEYSTORE_PATH}`)
  process.exit(1)
}

const productionEnv = parseEnvFile(productionEnvFile)
if (productionEnv.VITE_API_BASE_URL !== `${PRODUCTION_API_ORIGIN}/api/v1/manyu`) {
  console.error('[android-release] .env.production VITE_API_BASE_URL is not the production HTTPS API')
  process.exit(1)
}

delete process.env.CAP_LIVE_RELOAD_URL
stripViteEnv()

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
console.log('[android-release] api=', productionEnv.VITE_API_BASE_URL)

run(process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm', ['build'], frontendRoot)
assertProductionBundle()
run(process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm', ['exec', 'cap', 'sync', 'android'], frontendRoot)
run(process.platform === 'win32' ? 'gradlew.bat' : './gradlew', ['assembleRelease'], androidDir)

const apkSrc = join(androidDir, 'app', 'build', 'outputs', 'apk', 'release', 'app-release.apk')
if (!existsSync(apkSrc)) {
  console.error('[android-release] app-release.apk not found')
  process.exit(1)
}

const outDir = join(frontendRoot, 'release')
mkdirSync(outDir, { recursive: true })
const apkDst = join(outDir, '漫语町.apk')
copyFileSync(apkSrc, apkDst)
console.log('[android-release] apk=', apkDst)
