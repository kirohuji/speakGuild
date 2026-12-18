import { defineConfig } from '@capawesome/capacitor-electron/config'
import {
  app,
  BrowserWindow,
  Menu,
  Tray,
  nativeImage,
  protocol,
  net,
  type NativeImage,
} from 'electron'
import { existsSync } from 'node:fs'
import { join, normalize, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { syncBuiltinOtaState } from './builtin-ota-guard.js'

const SPLASH_MIN_MS = 400
let tray: Tray | null = null
let isQuitting = false

function manyuDataRoot() {
  return join(app.getPath('userData'), 'manyu-data')
}

function resolveManyuLocalUrl(requestUrl: string): string | null {
  try {
    const parsed = new URL(requestUrl)
    if (parsed.protocol !== 'manyu-local:') return null
    const rel = decodeURIComponent(parsed.pathname.replace(/^\/+/, ''))
    const root = resolve(manyuDataRoot())
    const absolute = resolve(root, rel)
    if (!(absolute.startsWith(root + sep) || absolute === root)) return null
    return pathToFileURL(normalize(absolute)).href
  } catch {
    return null
  }
}

function resolveAppIcon() {
  const assets = join(app.getAppPath(), 'assets')
  const candidates =
    process.platform === 'darwin'
      ? [join(assets, 'icon-mac.png'), join(assets, 'icon.png')]
      : [join(assets, 'icon.png')]
  for (const iconPath of candidates) {
    const image = nativeImage.createFromPath(iconPath)
    if (!image.isEmpty()) return image
  }
  return undefined
}

/**
 * Tray / menu-bar icon.
 * - macOS: template from logo — book fill solid, town/bubble cut out; ~22pt (~10% inset)
 * - Windows: multi-size colorful ICO
 */
function resolveTrayIcon(): NativeImage {
  if (process.platform === 'darwin') {
    const assets = join(app.getAppPath(), 'assets')
    const template1x = join(assets, 'trayTemplate.png')
    const template2x = join(assets, 'trayTemplate@2x.png')
    if (existsSync(template1x)) {
      const img = nativeImage.createFromPath(template1x)
      if (!img.isEmpty()) {
        if (existsSync(template2x)) {
          const hi = nativeImage.createFromPath(template2x)
          if (!hi.isEmpty()) {
            img.addRepresentation({
              scaleFactor: 2.0,
              buffer: hi.toPNG(),
            })
          }
        }
        img.setTemplateImage(true)
        return img
      }
    }
  }

  const icoPath = join(app.getAppPath(), 'assets', 'tray-icon.ico')
  if (existsSync(icoPath)) {
    const ico = nativeImage.createFromPath(icoPath)
    if (!ico.isEmpty()) return ico
  }
  const appIcon = resolveAppIcon()
  return appIcon && !appIcon.isEmpty()
    ? appIcon.resize({ width: 32, height: 32, quality: 'best' })
    : nativeImage.createEmpty()
}

function showMainWindow(window: BrowserWindow) {
  if (window.isDestroyed()) return
  if (window.isMinimized()) window.restore()
  window.show()
  window.focus()
}

function ensureTray(window: BrowserWindow) {
  if (tray) return

  tray = new Tray(resolveTrayIcon())
  tray.setToolTip('漫语町')
  tray.setContextMenu(
    Menu.buildFromTemplate([
      {
        label: '打开漫语町',
        click: () => showMainWindow(window),
      },
      { type: 'separator' },
      {
        label: '退出漫语町',
        click: () => {
          isQuitting = true
          app.quit()
        },
      },
    ]),
  )
  // Win/Linux: left-click opens app; right-click uses native context menu.
  // macOS: clicking the menu-bar icon shows the native context menu.
  if (process.platform !== 'darwin') {
    tray.on('click', () => showMainWindow(window))
    tray.on('double-click', () => showMainWindow(window))
  }

  app.once('before-quit', () => {
    isQuitting = true
    if (tray) {
      tray.destroy()
      tray = null
    }
  })
}

let protocolRegistered = false
let splashWindow: BrowserWindow | null = null
let splashShownAt = 0

function ensureManyuLocalProtocol() {
  if (protocolRegistered) return
  protocolRegistered = true
  protocol.handle('manyu-local', (request) => {
    const fileUrl = resolveManyuLocalUrl(request.url)
    if (!fileUrl) return new Response('Not found', { status: 404 })
    return net.fetch(fileUrl)
  })
}

function ensureBorderlessSplash() {
  if (splashWindow && !splashWindow.isDestroyed()) return

  // Capawesome splash is an opaque frameless window — Windows still draws a
  // DWM border around it. A transparent splash avoids that chrome.
  splashWindow = new BrowserWindow({
    width: 180,
    height: 180,
    frame: false,
    transparent: true,
    hasShadow: false,
    resizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    center: true,
    show: false,
    backgroundColor: '#00000000',
    roundedCorners: true,
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  })
  splashWindow.setMenu(null)
  splashWindow.webContents.on('will-navigate', (event) => event.preventDefault())
  splashWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  splashShownAt = Date.now()
  void splashWindow.loadFile(join(app.getAppPath(), 'assets', 'splash.html')).then(() => {
    if (splashWindow && !splashWindow.isDestroyed()) splashWindow.showInactive()
  })
}

function dismissBorderlessSplash() {
  const splash = splashWindow
  splashWindow = null
  if (!splash || splash.isDestroyed()) return

  const remaining = Math.max(0, SPLASH_MIN_MS - (Date.now() - splashShownAt))
  const close = () => {
    if (!splash.isDestroyed()) splash.close()
  }
  if (remaining > 0) setTimeout(close, remaining)
  else close()
}

/** Capawesome defaults block zip.js blob workers, Google Fonts, and COS images.
 *  Production script-src must allow jeep-sqlite WASM + Capawesome inline boot. */
const ELECTRON_CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval' blob:",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "img-src 'self' data: blob: https: http: manyu-local:",
  "font-src 'self' data: https://fonts.gstatic.com",
  "media-src 'self' blob: https: http: manyu-local:",
  "connect-src 'self' https: wss: http: ws:",
  "worker-src 'self' blob:",
  "child-src 'self' blob:",
  "object-src 'none'",
  "frame-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
].join('; ')

const ELECTRON_DEV_CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' 'unsafe-eval' blob:",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "img-src 'self' data: blob: https: http: manyu-local:",
  "font-src 'self' data: https://fonts.gstatic.com",
  "media-src 'self' blob: https: http: manyu-local:",
  "connect-src 'self' https: wss: ws: http:",
  "worker-src 'self' blob:",
  "child-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
].join('; ')

export default defineConfig({
  window: {
    width: 1280,
    height: 800,
    minWidth: 960,
    minHeight: 640,
    backgroundColor: '#F4FAF7',
  },
  csp: {
    policy: ELECTRON_CSP,
    devPolicy: ELECTRON_DEV_CSP,
  },
  // Built-in splash keeps a Windows border; we draw a transparent one instead.
  splashScreen: {
    enabled: false,
  },
  hooks: {
    beforeReady: () => {
      try {
        syncBuiltinOtaState({
          appPath: app.getAppPath(),
          userDataPath: app.getPath('userData'),
          appVersion: app.getVersion(),
          isDev: Boolean(
            process.env.CAPACITOR_ELECTRON_DEV_SERVER_URL || process.env.CAP_LIVE_RELOAD_URL,
          ),
        })
      } catch (error) {
        console.warn('[builtin-ota-guard] Unexpected error during startup check:', error)
      }
      // Drop Electron's default File/Edit/View/Window menu before it is installed.
      Menu.setApplicationMenu(null)
    },
    windowFactory: (options) => {
      ensureBorderlessSplash()
      const icon = resolveAppIcon()
      return new BrowserWindow({
        ...options,
        ...(icon ? { icon } : {}),
        frame: true,
        autoHideMenuBar: true,
        roundedCorners: false,
      })
    },
    onWindowCreated: (window) => {
      ensureManyuLocalProtocol()
      Menu.setApplicationMenu(null)
      window.removeMenu()
      const icon = resolveAppIcon()
      if (icon) window.setIcon(icon)
      ensureTray(window)

      // Close button hides to tray; real quit only from tray menu.
      window.on('close', (event) => {
        if (isQuitting) return
        event.preventDefault()
        window.hide()
      })

      window.once('ready-to-show', () => {
        dismissBorderlessSplash()
      })

      // Default app menu is removed, so wire DevTools shortcuts ourselves.
      // Win: F12 / Ctrl+Shift+I · Mac: F12 / ⌘⌥I / Ctrl+Shift+I
      window.webContents.on('before-input-event', (event, input) => {
        const key = input.key.toLowerCase()
        const openDevtools =
          input.type === 'keyDown' &&
          (key === 'f12' ||
            (key === 'i' && input.control && input.shift) ||
            (key === 'i' && input.meta && input.alt))
        if (!openDevtools) return
        event.preventDefault()
        window.webContents.toggleDevTools()
      })
    },
  },
})
