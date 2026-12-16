/**
 * 将 apps/frontend/dist 内容打成 Electron OTA zip。
 * zip 根目录直接是 index.html（不要多套一层 dist/）。
 *
 * 用法（在 apps/frontend 下，或通过 npm script）：
 *   node ./scripts/ota-pack-electron.mjs
 */
import { execSync } from 'node:child_process'
import { existsSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const root = join(__dirname, '..')
const distDir = join(root, 'dist')
const outZip = join(root, 'dist-electron-ota.zip')

if (!existsSync(distDir)) {
  console.error('[ota-pack:electron] dist/ 不存在，请先执行 pnpm build')
  process.exit(1)
}

if (!existsSync(join(distDir, 'index.html'))) {
  console.error('[ota-pack:electron] dist/index.html 不存在，构建产物不完整')
  process.exit(1)
}

if (existsSync(outZip)) {
  rmSync(outZip)
}

if (process.platform === 'win32') {
  // Compress-Archive 用 dist\* 可保证 zip 根下直接是文件，而不是套一层 dist
  const ps = `Compress-Archive -Path (Join-Path '${distDir.replace(/'/g, "''")}' '*') -DestinationPath '${outZip.replace(/'/g, "''")}' -Force`
  execSync(`powershell -NoProfile -Command "${ps}"`, { stdio: 'inherit' })
} else {
  execSync('zip -r ../dist-electron-ota.zip .', { cwd: distDir, stdio: 'inherit' })
}

console.log(`[ota-pack:electron] ✅ ${outZip}`)
console.log('[ota-pack:electron] 上传到 Admin → 移动热更新包，平台选「Electron / 桌面」')
