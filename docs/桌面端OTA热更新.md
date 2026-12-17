# 桌面端 OTA 热更新（Electron）

> **核对日期**：2026-03-16  
> **范围**：Capawesome Electron 的 **MobileBundle**（前端代码包）热更新。  
> **重要区分**：与 [学习包](./离线学习与沉浸式播放器手册.md)（LearningPack）不是同一条链路；与 [移动端 OTA](./移动端OTA热更新.md) 共用后台检查／管理，执行层不同。

---

## 1. 技术栈与原则

| 项 | 说明 |
|----|------|
| 插件 | `@capawesome/capacitor-live-update`（≥ 8.5，自带 Electron 实现） |
| 实现 | `apps/frontend/src/lib/native/updater.ts`（`isElectron()` 分支） |
| 配置 | `capacitor.config.ts` → `LiveUpdate.autoUpdateStrategy: 'none'`，`readyTimeout: 10000` |
| 业务检查 | 与手机相同：`POST /mobile-updates/check`，`platform: 'electron'` |
| UI | Header → 系统设置：版本号 +「检查更新」（`app-update.store`） |
| 管理端 | Admin → 移动热更新包，平台选 **Electron / 桌面** |

设计原则：

- **不用 Capawesome Cloud**：只走 self-hosted `downloadBundle({ url, bundleId })`。
- 插件不做自动 sync；检查、下载、切包均由 `updater.checkUpdate()` 控制。
- 强制更新：`setNextBundle` + `reload()`；普通更新：仅 `setNextBundle`（下次启动生效）。
- 启动后须在 `readyTimeout` 内调用 `LiveUpdate.ready()`，否则回滚到上一可用 bundle。

与移动端差异仅在执行层：手机继续 `@capgo/capacitor-updater`；桌面走 Live Update。

---

## 2. 流程

```text
启动 / 设置页手动检查 / resume 节流检查
  → LiveUpdate.ready()（确认当前 bundle）
  → checkUpdate()
      → POST …/mobile-updates/check  (platform=electron)
         body: deviceId、nativeVersion、currentBundleVersion…
      → 无 version/url → 结束
      → LiveUpdate.downloadBundle({ url, bundleId: version, artifactType: 'zip' })
      → isMandatory=true  → setNextBundle + reload()
      → isMandatory=false → setNextBundle，下次启动生效
                           并写入 manyu-pending-downloaded-update
```

`nativeVersion` 取自 `electron/package.json` 的 `version`（经 Live Update `getVersionName` / Capacitor `App.getInfo`），用于后台 `minNativeVersion` 约束。

---

## 3. 打包并上传

### 3.1 一键命令（推荐）

在仓库根或 `apps/frontend`：

```bash
pnpm --filter @manyu/frontend ota:pack:electron
```

等价于：`pnpm build`（读 `.env.production`）→ 将 **`dist` 目录内文件**打成 `apps/frontend/dist-electron-ota.zip`。

安装包产物名（`electron-builder` `artifactName`，不含版本号）：

| 平台 | 产物 |
|------|------|
| Windows | `漫语町 Setup.exe` |
| macOS Intel | `漫语町-x64.dmg` / `漫语町-x64.zip` |
| macOS Apple Silicon | `漫语町-arm64.dmg` / `漫语町-arm64.zip` |

### 3.2 手动步骤

1. `pnpm --filter @manyu/frontend build`（产出 `apps/frontend/dist`）。
2. 将 **`dist` 内文件**打成 zip：
   - zip **根下直接是** `index.html`、`assets/` 等；
   - **不要**多套一层同名目录（错误：`dist/index.html`；正确：`index.html`）。
3. Electron Live Update **只要 zip**（不支持移动端的其他 artifact）。

### 3.3 上传到管理端

1. 打开 Admin → **移动热更新包**。
2. 新增／编辑：平台选 **Electron / 桌面**，上传上述 zip。
3. 填写 semver（与期望 bundle 版本一致，客户端用该值作 `bundleId`）、渠道、是否强制、`minNativeVersion` 等。
4. 客户端下次检查（设置页或启动约 15s 后自动）会以 `platform=electron` 拉到该包。

---

## 4. 边界：OTA vs 安装包

| 变更类型 | 怎么发 |
|----------|--------|
| 仅 Web／前端资源（页面、业务逻辑、样式） | 本文 OTA zip |
| Electron 壳、`electron/` 主进程、native 插件、Capacitor 桥接 | 需 `pnpm --filter @manyu/frontend electron:pack` 发安装包 |
| 学习包内容 | 学习包链路，不是 MobileBundle |

发安装包时请同步提高 `apps/frontend/electron/package.json` 的 `version`，以便 OTA 的 `minNativeVersion` 能拦住旧壳。

首次接入或改了 Live Update 依赖后，对桌面工程执行一次：

```bash
pnpm --filter @manyu/frontend exec cap sync @capawesome/capacitor-electron
```

### 4.1 macOS 签名与公证

本机需有 **Developer ID Application**（与 iOS 同一 Team `7JB945M6KZ`）。默认会用钥匙串里的该证书签名；`afterSign` 在提供 Apple 凭据时自动公证。

```bash
export APPLE_ID='your@email.com'
export APPLE_APP_SPECIFIC_PASSWORD='xxxx-xxxx-xxxx-xxxx'  # appleid.apple.com → App专用密码
export APPLE_TEAM_ID='7JB945M6KZ'                        # 可选，脚本有默认值

pnpm --filter @manyu/frontend electron:pack
```

| 环境变量 | 作用 |
|----------|------|
| `APPLE_ID` + `APPLE_APP_SPECIFIC_PASSWORD` | 启用公证；缺一则只签名、跳过公证 |
| `MANYU_MAC_UNSIGNED=1` | 强制不签名（本机调试） |
| `CSC_NAME` / `MANYU_MAC_IDENTITY` | 覆盖默认签名身份（SHA-1 或证书全名） |

公证完成后可对 dmg staple（可选，便于离线 Gatekeeper）：

```bash
xcrun stapler staple "apps/frontend/electron/dist/漫语町-arm64.dmg"
xcrun stapler staple "apps/frontend/electron/dist/漫语町-x64.dmg"
```

---

## 5. 验证清单

- [ ] Admin 可创建 `platform=electron` 的包并按平台筛选。
- [ ] 非 live-reload 的打包安装版：设置页显示 `v…`，检查更新可下载。
- [ ] 强制更新：下载后立刻 reload；普通更新：下次启动生效。
- [ ] 启动失败未 `ready()` 会回滚（Live Update 文档行为）。
- [ ] 手机 iOS／Android check 不受影响。

---

## 6. 相关文档

- [移动端OTA热更新](./移动端OTA热更新.md) — Capgo 手机链路
- [部署环境变量参考](./部署环境变量参考.md)
