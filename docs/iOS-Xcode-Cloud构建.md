# iOS Xcode Cloud 构建

从 2027 年 4 月起，App Store 只接受用 iOS 27 SDK（Xcode 27+）构建的包。Xcode 27 只支持 Apple 芯片，所以正式包交给 Xcode Cloud 构建。开发者会员每月含 25 小时构建时长。日常开发仍可在本机用 Xcode 26 调试。

## 相关文件

- `apps/frontend/ios/App/ci_scripts/ci_post_clone.sh`：Xcode Cloud 拉完代码后自动执行，依次安装 Node 和 pnpm、安装依赖、构建前端并执行 `cap sync ios`。
- `apps/frontend/scripts/ios-cloud-env.mjs`：从本机 `.env*` 中只提取 `VITE_` 变量，编码成 `FRONTEND_ENV_BASE64`。
- `apps/frontend/ios/App/ManYuDing.xcodeproj/xcshareddata/xcschemes/ManYuDing.xcscheme`：共享 scheme。
- `apps/frontend/ios/App/ManYuDing.xcodeproj/project.xcworkspace/xcshareddata/swiftpm/Package.resolved`：Xcode Cloud 按它解析 Swift 依赖。

## 首次配置

1. 把 iOS 工程和构建脚本提交并推送到 GitHub。
2. 在 Xcode 中把 `MARKETING_VERSION` 改成一个尚未上架的新版本号并推送。Xcode Cloud 的 Build 号从 1 开始，换新版本号可以避免和旧包冲突。
3. 生成前端环境变量并复制到剪贴板：

   ```bash
   pnpm -s --filter @manyu/frontend ios:cloud-env | pbcopy
   ```

4. 用 Xcode 打开 `apps/frontend/ios/App/ManYuDing.xcodeproj`，进入 Report navigator（⌘9）→ Cloud → Get Started，选择 ManYuDing。
5. 点 Edit Workflow，按下面修改：
   - **General**：勾选 Restrict Editing，否则构建出的包不能提交审核。
   - **Environment**：Xcode 选 27.x 或 Latest Release，勾选 Clean。新增环境变量 `FRONTEND_ENV_BASE64`，粘贴第 3 步的内容，并勾选 Keep value redacted（Secret）。
   - **Start Conditions**：删掉默认的 Branch Changes 和 Pull Request Changes，改为 Manual Start，避免每次推送都消耗时长。
   - **Actions**：只保留 Archive - iOS，Scheme 选 `ManYuDing`，Deployment Preparation 选 `TestFlight and App Store`。
6. 用仓库所有者账号授权 Xcode Cloud 访问 GitHub，然后开始构建。

签名由 Xcode Cloud 自动处理，不需要上传证书。

## 日常发版

1. 在 Xcode 中提高 Version（`MARKETING_VERSION`），提交并推送。
2. 在 Xcode 的 Report navigator 或 App Store Connect 的 Xcode Cloud 页面手动启动构建。
3. 构建完成后用 TestFlight 在真机上验证，再提交审核。

注意事项：

- 改了本机 `.env.production` 里的 `VITE_` 变量后，要重新生成并更新 `FRONTEND_ENV_BASE64`。
- 增删或升级 Capacitor 插件后，执行 `cap sync ios` 并用 Xcode 打开工程，等依赖解析完成，再把 `CapApp-SPM/Package.swift` 和 `Package.resolved` 一起提交。
- `FRONTEND_ENV_BASE64` 只是 base64 编码，不要提交到仓库。如果单个变量存不下，也可以在工作流里逐个添加同名的 `VITE_` 变量。

## 首次迁移回归

工程已迁移到 UIScene 生命周期，URL Scheme 和 Universal Link 改由 `SceneDelegate.swift` 转发。第一次用 Xcode 27 出包后检查：

- 冷启动、启动页消失、前后台切换
- 微信登录和 Apple 登录
- Universal Link 在 App 已关闭和在后台两种情况下都能打开
- 内购、录音、后台音频播放、键盘弹出
- OTA 热更新
