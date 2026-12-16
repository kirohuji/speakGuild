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
