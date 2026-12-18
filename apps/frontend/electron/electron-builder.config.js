/** @type {import('electron-builder').Configuration} */
const unsigned = process.env.MANYU_MAC_UNSIGNED === '1'

// electron-builder: omit "Developer ID Application:" prefix (it adds it).
const macIdentity =
  process.env.CSC_NAME || process.env.MANYU_MAC_IDENTITY || 'yd zheng (7JB945M6KZ)'

module.exports = {
  appId: 'lourd.manyu.app',
  productName: '漫语町',
  directories: {
    output: 'dist',
    buildResources: 'assets',
  },
  // Prefer assets/icon.png; electron-builder derives .ico/.icns as needed.
  icon: 'assets/icon.png',
  // Electron 本体下载镜像（builder 二进制仍靠 ELECTRON_BUILDER_BINARIES_MIRROR）
  electronDownload: {
    mirror: 'https://npmmirror.com/mirrors/electron/',
  },
  afterSign: unsigned ? undefined : 'scripts/notarize.cjs',
  win: {
    icon: 'assets/icon.png',
    // 安装包固定名，不带版本号：漫语町 Setup.exe
    artifactName: '${productName} Setup.${ext}',
  },
  // 多步安装向导：可选安装目录、桌面/开始菜单快捷方式（oneClick 下无法改盘符）
  nsis: {
    oneClick: false,
    perMachine: false,
    allowToChangeInstallationDirectory: true,
    allowElevation: true,
    createDesktopShortcut: true,
    createStartMenuShortcut: true,
    shortcutName: '漫语町',
    deleteAppDataOnUninstall: false,
  },
  mac: {
    // mac 专用：视觉重心居中；Win/Linux 仍用 assets/icon.png
    icon: 'assets/icon-mac.png',
    category: 'public.app-category.education',
    // 同时出 Intel (x64) 与 Apple Silicon (arm64)；文件名带架构以免混用
    target: [
      { target: 'dmg', arch: ['x64', 'arm64'] },
      { target: 'zip', arch: ['x64', 'arm64'] },
    ],
    // 漫语町-x64.dmg（Intel）/ 漫语町-arm64.dmg（Apple Silicon）
    artifactName: '${productName}-${arch}.${ext}',
    // MANYU_MAC_UNSIGNED=1 → 跳过签名（本机无证书时）
    identity: unsigned ? null : macIdentity,
    hardenedRuntime: !unsigned,
    gatekeeperAssess: false,
    // 公证只走 afterSign（scripts/notarize.cjs）。这里关掉 builder 内置公证，避免同一份 .app 送审两次。
    notarize: false,
    entitlements: 'entitlements.mac.plist',
    entitlementsInherit: 'entitlements.mac.plist',
  },
  linux: {
    icon: 'assets/icon.png',
    artifactName: '${productName}-${arch}.${ext}',
  },
  files: [
    'build/**/*',
    'app/**/*',
    'generated/**/*',
    // `assets` is also the electron-builder `buildResources` directory, whose
    // contents are NOT packaged by default. Include it explicitly so the
    // splash screen (and any other runtime assets) ship in the app.
    'assets/**/*',
    'package.json',
    // Platform runtime + plugins, prepared by `capacitor-electron vendor`.
    { from: 'vendor/node_modules', to: 'node_modules' },
  ],
};
