# Build resources

- `icon.png` — Windows / Linux / 通用窗口图标（electron-builder 默认）
- `icon-mac.png` — macOS Dock / 应用图标（视觉重心居中）
- `logo.png` — splash mark（同 `apps/frontend/public/logo.png`）
- `splash.html` — boot splash（用 `logo.png`）
- `tray-icon.ico` — Windows 托盘彩色图标
- `trayTemplate.svg` — macOS 菜单栏矢量源（书页实心 + 房子/气泡 evenodd 镂空）
- `trayTemplate.png` / `@2x` — 由 SVG 栅格，Electron Tray 使用（`node scripts/gen-tray-template.mjs`）

托盘菜单用 Electron 原生 `Tray.setContextMenu`（非自定义 HTML 浮层）。

electron-builder：Win/Linux 用 `icon.png`，macOS 用 `icon-mac.png`。
