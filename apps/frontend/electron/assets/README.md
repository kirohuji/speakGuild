# Build resources

- `icon.png` — window / taskbar / Task Manager icon (brand mark + ~10% safe margin)
- `icon.dense.png` — unpadded source crop used to regenerate `icon.png`
- `logo.png` — original brand mark for splash (same as `apps/frontend/public/logo.png`)
- `splash.html` — boot splash (uses `logo.png`)
- `tray-icon.ico` — multi-DPI tray icon (from `icon.png`)
- `tray-menu.html` + `tray-menu-preload.cjs` — compact custom tray context menu

electron-builder uses `icon.png` for Windows / macOS / Linux packaging (derives `.ico` / `.icns` as needed).
