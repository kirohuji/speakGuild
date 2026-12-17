/** @type {import('electron-builder').Configuration} */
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
  win: {
    icon: 'assets/icon.png',
    // 安装包固定名，不带版本号：漫语町 Setup.exe
    artifactName: '${productName} Setup.${ext}',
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
    // 本机未配置 Apple Developer 证书时仍可出包；正式分发再签名公证
    identity: null,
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
