import { defineConfig } from '@capawesome/capacitor-electron/config'
import { app, BrowserWindow, Menu, nativeImage, protocol, net } from 'electron'
import { join, normalize, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'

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

let protocolRegistered = false

function ensureManyuLocalProtocol() {
  if (protocolRegistered) return
  protocolRegistered = true
  protocol.handle('manyu-local', (request) => {
    const fileUrl = resolveManyuLocalUrl(request.url)
    if (!fileUrl) return new Response('Not found', { status: 404 })
    return net.fetch(fileUrl)
  })
}

export default defineConfig({
  window: {
    width: 1280,
    height: 800,
    minWidth: 960,
    minHeight: 640,
    backgroundColor: '#F4FAF7',
  },
  splashScreen: {
    path: 'assets/splash.html',
    width: 400,
    height: 300,
    backgroundColor: '#F4FAF7',
    minimumDurationMs: 400,
  },
  hooks: {
    beforeReady: () => {
      // Drop Electron's default File/Edit/View/Window menu before it is installed.
      Menu.setApplicationMenu(null)
    },
    windowFactory: (options: Electron.BrowserWindowConstructorOptions | undefined) => {
      const icon = resolveAppIcon()
      return new BrowserWindow({
        ...options,
        ...(icon ? { icon } : {}),
        autoHideMenuBar: true,
      })
    },
    onWindowCreated: (window) => {
      ensureManyuLocalProtocol()
      Menu.setApplicationMenu(null)
      window.removeMenu()
      const icon = resolveAppIcon()
      if (icon) window.setIcon(icon)
    },
  },
})
