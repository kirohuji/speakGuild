import { defineConfig } from '@capawesome/capacitor-electron/config'
import {
  app,
  BrowserWindow,
  Menu,
  Tray,
  ipcMain,
  nativeImage,
  protocol,
  net,
  screen,
  type NativeImage,
  type Rectangle,
} from 'electron'
import { existsSync } from 'node:fs'
import { join, normalize, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'

const SPLASH_MIN_MS = 400
const TRAY_MENU_WIDTH = 108
const TRAY_MENU_HEIGHT = 72
let tray: Tray | null = null
let trayMenuWindow: BrowserWindow | null = null
let isQuitting = false
let trayMenuIpcBound = false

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
  const iconPath = join(app.getAppPath(), 'assets', 'icon.png')
  const image = nativeImage.createFromPath(iconPath)
  return image.isEmpty() ? undefined : image
}

/** Same brand mark as window icon — multi-size ICO so Win picks a sharp DPI frame. */
function resolveTrayIcon(): NativeImage {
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

function hideTrayMenu() {
  if (!trayMenuWindow || trayMenuWindow.isDestroyed()) return
  trayMenuWindow.hide()
}

function positionTrayMenu(anchor: Rectangle) {
  if (!trayMenuWindow || trayMenuWindow.isDestroyed()) return
  const display = screen.getDisplayNearestPoint({
    x: Math.round(anchor.x + anchor.width / 2),
    y: Math.round(anchor.y + anchor.height / 2),
  })
  const work = display.workArea
  let x = Math.round(anchor.x + anchor.width / 2 - TRAY_MENU_WIDTH / 2)
  let y = Math.round(anchor.y - TRAY_MENU_HEIGHT - 6)
  // Taskbar on top: open below the tray icon.
  if (y < work.y) y = Math.round(anchor.y + anchor.height + 6)
  x = Math.min(Math.max(x, work.x + 4), work.x + work.width - TRAY_MENU_WIDTH - 4)
  y = Math.min(Math.max(y, work.y + 4), work.y + work.height - TRAY_MENU_HEIGHT - 4)
  trayMenuWindow.setBounds({
    x,
    y,
    width: TRAY_MENU_WIDTH,
    height: TRAY_MENU_HEIGHT,
  })
}

function ensureTrayMenuWindow(mainWindow: BrowserWindow) {
  if (trayMenuWindow && !trayMenuWindow.isDestroyed()) return trayMenuWindow

  trayMenuWindow = new BrowserWindow({
    width: TRAY_MENU_WIDTH,
    height: TRAY_MENU_HEIGHT,
    show: false,
    frame: false,
    transparent: true,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    focusable: true,
    hasShadow: false,
    roundedCorners: false,
    backgroundColor: '#00000000',
    webPreferences: {
      preload: join(app.getAppPath(), 'assets', 'tray-menu-preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  })
  trayMenuWindow.setMenu(null)
  trayMenuWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
  void trayMenuWindow.loadFile(join(app.getAppPath(), 'assets', 'tray-menu.html'))
  trayMenuWindow.on('blur', () => hideTrayMenu())
  trayMenuWindow.on('closed', () => {
    trayMenuWindow = null
  })

  if (!trayMenuIpcBound) {
    trayMenuIpcBound = true
    ipcMain.on('manyu-tray-menu', (_event, action: unknown) => {
      hideTrayMenu()
      if (action === 'open') {
        showMainWindow(mainWindow)
        return
      }
      if (action === 'quit') {
        isQuitting = true
        app.quit()
      }
    })
  }

  return trayMenuWindow
}

function showTrayMenu(mainWindow: BrowserWindow, anchor?: Rectangle) {
  const menu = ensureTrayMenuWindow(mainWindow)
  const bounds = anchor ?? tray?.getBounds()
  if (!bounds) return
  positionTrayMenu(bounds)
  if (!menu.isVisible()) menu.show()
  menu.focus()
}

function ensureTray(window: BrowserWindow) {
  if (tray) return

  tray = new Tray(resolveTrayIcon())
  tray.setToolTip('漫语町')
  // Native Win11 menus force large radius / padding — use a compact custom popup.
  tray.setContextMenu(null)
  tray.on('click', () => {
    hideTrayMenu()
    showMainWindow(window)
  })
  tray.on('right-click', (_event, bounds) => showTrayMenu(window, bounds))
  tray.on('double-click', () => {
    hideTrayMenu()
    showMainWindow(window)
  })

  app.once('before-quit', () => {
    isQuitting = true
    hideTrayMenu()
    if (trayMenuWindow && !trayMenuWindow.isDestroyed()) {
      trayMenuWindow.destroy()
      trayMenuWindow = null
    }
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
      window.webContents.on('before-input-event', (event, input) => {
        const key = input.key.toLowerCase()
        const openDevtools =
          input.type === 'keyDown' &&
          (key === 'f12' || (key === 'i' && input.control && input.shift))
        if (!openDevtools) return
        event.preventDefault()
        window.webContents.toggleDevTools()
      })
    },
  },
})
