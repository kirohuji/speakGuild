/**
 * electron-builder / @electron/get 只认环境变量镜像，不认 .npmrc 的 electron_mirror。
 * 未设置时默认走 npmmirror，避免直连 GitHub 卡住。
 */
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')

// 公证凭据放在 apps/frontend/.env，不进仓库。已有的 shell 环境变量优先。
const frontendEnv = join(root, '..', '.env')
if (existsSync(frontendEnv)) {
  process.loadEnvFile(frontendEnv)
}

process.env.ELECTRON_MIRROR ??= 'https://npmmirror.com/mirrors/electron/'
process.env.ELECTRON_BUILDER_BINARIES_MIRROR ??=
  'https://npmmirror.com/mirrors/electron-builder-binaries/'
// Avoid ~/Library/Caches/electron-builder when it is root-owned (EACCES on icon tooling).
process.env.ELECTRON_BUILDER_CACHE ??= join(root, '.cache', 'electron-builder')
// Same Apple team as iOS (DEVELOPMENT_TEAM / APPLE_TEAM_ID).
process.env.APPLE_TEAM_ID ??= '7JB945M6KZ'

console.log('[electron-builder] ELECTRON_MIRROR=', process.env.ELECTRON_MIRROR)
console.log(
  '[electron-builder] ELECTRON_BUILDER_BINARIES_MIRROR=',
  process.env.ELECTRON_BUILDER_BINARIES_MIRROR,
)
console.log(
  '[electron-builder] ELECTRON_BUILDER_CACHE=',
  process.env.ELECTRON_BUILDER_CACHE,
)
console.log(
  '[electron-builder] mac unsigned=',
  process.env.MANYU_MAC_UNSIGNED === '1',
)
console.log(
  '[electron-builder] notarize creds=',
  Boolean(process.env.APPLE_ID && process.env.APPLE_APP_SPECIFIC_PASSWORD),
)

const result = spawnSync(
  process.platform === 'win32' ? 'npx.cmd' : 'npx',
  ['electron-builder', '--config', 'electron-builder.config.js', ...process.argv.slice(2)],
  {
    cwd: root,
    stdio: 'inherit',
    env: process.env,
    shell: process.platform === 'win32',
  },
)

process.exit(result.status ?? 1)
