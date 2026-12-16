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
  // 安装包固定名，不带版本号：漫语町 Setup.exe
  artifactName: '${productName} Setup.${ext}',
  win: {
    icon: 'assets/icon.png',
  },
  mac: {
    icon: 'assets/icon.png',
  },
  linux: {
    icon: 'assets/icon.png',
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
