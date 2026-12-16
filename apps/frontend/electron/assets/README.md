# Build resources

- `icon.png` — app / window / installer icon (synced from `apps/frontend/public/logo.png`)
- `splash.html` — boot splash

electron-builder uses `icon.png` for Windows / macOS / Linux packaging (derives `.ico` / `.icns` as needed).

When updating the brand mark, copy the new file over `icon.png` (or replace `public/logo.png` and copy again).
