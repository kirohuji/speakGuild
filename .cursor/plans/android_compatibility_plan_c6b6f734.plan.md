---
name: Android compatibility plan
overview: 按你定的范围，把安卓需要单独处理的地方补齐：微信登录与 queries、会员走手机支付宝/微信、OTA 分平台、版本号对齐、系统返回键；听力播放先沿用现有网页播放器，本轮不写原生播放器。
todos:
  - id: wechat-login-android
    content: 安卓打开微信登录/绑定入口，补 WXEntryActivity、WXPayEntryActivity 和 Manifest 注册
    status: pending
  - id: wechat-queries
    content: AndroidManifest 增加微信和支付宝的 queries
    status: pending
  - id: android-pay
    content: 会员：iOS 继续 RevenueCat，安卓改手机支付宝 WAP + 微信 APP 支付，网页保持原逻辑
    status: pending
  - id: ota-split
    content: OTA 按 ios/android 分开发布和筛选，即使 zip 相同也分开管理
    status: pending
  - id: version-align
    content: 安卓 versionName/versionCode 对齐 iOS 1.0.2 / 1
    status: pending
  - id: android-back
    content: 安卓系统返回键：先关弹层，再返回上一页，首页再退出
    status: pending
isProject: false
---

# 安卓兼容补齐计划

本轮做：微信登录、微信 queries、安卓会员手机支付、OTA 分平台管理、版本号对齐、系统返回键。  
本轮不做：底部安全区、远程推送/FCM、安卓原生听力播放器。

学习提醒继续用现有本地通知，不需要 Firebase 接口。

## 现状

- 安卓工程已接入，`@capacitor/android@8.3.1`，debug APK 已能打出。
- 微信登录底层已支持手机 App，但入口被 `isIOS()` 挡住。
- 会员页把所有手机 App 都当成 RevenueCat；安卓会误走 Google/Apple 内购。
- 现有支付宝是电脑网页支付 `alipay.trade.page.pay`，微信是扫码 `transactions_native`，不适合手机。
- OTA 后端已按 `platform` 分记录，客户端也会上报平台；后台默认仍偏 iOS。
- iOS 版本 `1.0.2`，安卓仍是 `1.0` / `versionCode 1`。
- 代码里没有处理安卓系统返回键。

```mermaid
flowchart TD
  androidApp[AndroidApp]
  wechatLogin[WeChatLogin]
  memberPay[MembershipPay]
  localReminder[LocalLearningReminder]
  otaCheck[OTACheck]
  playback[ListeningPlayback]

  androidApp --> wechatLogin
  androidApp --> memberPay
  androidApp --> localReminder
  androidApp --> otaCheck
  androidApp --> playback

  wechatLogin --> wechatSdk[CapacitorWechat plus WXEntryActivity]
  memberPay --> alipayWap[Alipay WAP]
  memberPay --> wechatAppPay[WeChat APP Pay]
  localReminder --> localNotifications[LocalNotifications]
  otaCheck --> androidBundle[Android OTA bundle]
  playback --> htmlAudio[Existing HTML audio and ListeningQueueEngine]
```

## 1. 微信登录：安卓可用

改入口，Apple 继续仅 iOS：

- [apps/frontend/src/features/auth/pages/login-page.tsx](apps/frontend/src/features/auth/pages/login-page.tsx)：手机 App 显示微信；Apple 仍 `isIOS()`
- [apps/frontend/src/features/account/pages/account-page.tsx](apps/frontend/src/features/account/pages/account-page.tsx)
- [apps/frontend/src/features/profile/components/account-tab.tsx](apps/frontend/src/features/profile/components/account-tab.tsx)

补安卓微信回调，包名必须是 `lourd.manyu.app.wxapi`：

- 新建 `apps/frontend/android/app/src/main/java/lourd/manyu/app/wxapi/WXEntryActivity.java`
- 新建 `WXPayEntryActivity.java`，支付回调也要用
- 两者继承 `ee.forgr.plugin.capacitor_wechat.WechatResponseActivity`
- 在 [apps/frontend/android/app/src/main/AndroidManifest.xml](apps/frontend/android/app/src/main/AndroidManifest.xml) 注册这两个 Activity

[apps/frontend/src/lib/native/wechat.ts](apps/frontend/src/lib/native/wechat.ts) 可继续共用。安卓不依赖 Universal Link，但现有 `initialize({ appId, universalLink })` 可以保留。

微信开放平台需要你这边登记安卓应用：包名 `lourd.manyu.app`、应用签名。没登记时，代码改完也无法真正登录。

## 2. 微信 queries

当前合并后的 Manifest 只有 Play Billing 的 `<queries>`，没有微信。Android 11+ 上 `isInstalled()` 可能误判未安装。

在应用 Manifest 增加：

```xml
<queries>
  <package android:name="com.tencent.mm" />
  <package android:name="com.eg.android.AlipayGphone" />
</queries>
```

支付宝包名一并声明，后面唤起支付宝要用。

## 3. 安卓播放：本轮不实现，结论如下

现成可用，不必先自己写原生播放器。

- 听力练习页：非 iOS 已走 HTML `<audio>`，见 [listening-session-page.tsx](apps/frontend/src/features/learning/pages/listening-session-page.tsx) 的 `useNativeAudio = isIOS() && ...`
- 沉浸式听读：非 iOS 已走 `ListeningQueueEngine`，见 [create-immersive-engine.ts](apps/frontend/src/features/learning/audio/create-immersive-engine.ts)
- iOS 原生插件 `@manyu/learning-audio` 只有 Swift 实现，没有 Android 代码

建议：

1. 第一版安卓继续用现有网页播放器，先真机确认能播、能跟句、能计学习时长。
2. 不新写一套播放器。网页这条链路已经覆盖前台练习。
3. 以后如果必须后台连播、锁屏控制，再单独做 Android 原生插件，对齐 iOS 的 `ManyuLearningAudio` 协议。那是后续专项，不挡这轮。

网页播放器的限制：切到后台或锁屏后，系统可能暂停 WebView 音频。前台练习不受影响。

## 4. 会员：iOS 继续内购，安卓走手机支付宝/微信

支付分流：

- iOS：继续 RevenueCat / App Store
- Android：走支付宝 + 微信，不初始化 RevenueCat
- Web / Electron：继续现有电脑支付

前端：

- [member-page.tsx](apps/frontend/src/features/membership/pages/member-page.tsx) 把 `isNativeApp = isCapacitorMobile()` 拆成 iOS 内购、安卓打开现有支付弹窗
- 安卓隐藏「恢复购买 / 管理订阅」
- 若用户已有 Apple 自动续费，安卓也要拦住支付宝/微信，避免重复扣费
- [native-bridge.provider.tsx](apps/frontend/src/lib/native/native-bridge.provider.tsx) 仅 iOS 配置 RevenueCat

后端按客户端场景出不同支付参数，网页逻辑保持不变：

- 支付宝安卓：`alipay.trade.wap.pay`，返回可唤起支付宝的 `payUrl`
- 微信安卓：APP 支付下单，返回 `partnerId / prepayId / nonceStr / timeStamp / package / sign`
- 网页：支付宝继续 `page.pay`，微信继续 Native 扫码

前端安卓支付动作：

- 支付宝：打开 WAP 链接，必要时跳出到支付宝 App
- 微信：调用已有插件 `CapacitorWechat.sendPaymentRequest(...)`
- 支付返回后轮询 [getOrderStatus](apps/frontend/src/features/membership/api.ts)，不要只靠现在的模拟确认按钮

需要你准备的商户配置：支付宝开通手机网站支付；微信商户号绑定开放平台移动应用，并开通 APP 支付。`WECHAT_PAY_APP_ID` 需与移动应用 AppID 一致。

## 5. 学习提醒：确认即可，不接远程推送

你说的内置提醒就是本地通知，项目里已经有：

- [learning-reminder.ts](apps/frontend/src/lib/native/learning-reminder.ts) 用 `@capacitor/local-notifications`
- 安卓 Manifest 已合并 `POST_NOTIFICATIONS`、`RECEIVE_BOOT_COMPLETED`、`WAKE_LOCK`
- 不需要 Firebase，也不需要服务端推送接口

本轮不改这条链路。真机上打开学习提醒，确认能弹出即可。远程 Push 继续搁置。

## 6. OTA：安卓和 iOS 分开管理

现有能力已经按平台分开：

- 客户端 [updater.ts](apps/frontend/src/lib/native/updater.ts) 上报 `getPlatform()`
- 后台唯一键是 `version + platform + channel`
- 管理页已有 Android 选项

本轮补齐：

- 发布时即使 zip 相同，也分别建 `ios`、`android` 两条记录
- 后台默认筛选不要写死成只看 iOS
- 如有移动端打包脚本，补一份和现有 `cap:zip` 对应的安卓发布说明
- [apps/backend/src/main.ts](apps/backend/src/main.ts) 里缺省 `platform || 'ios'` 保持兼容旧客户端即可，安卓客户端会自己带 `android`

## 7. 版本号对齐

对齐到 iOS 当前值：

- iOS：`MARKETING_VERSION = 1.0.2`，`CURRENT_PROJECT_VERSION = 1`
- 安卓：[apps/frontend/android/app/build.gradle](apps/frontend/android/app/build.gradle) 改为 `versionName "1.0.2"`，`versionCode 1`

之后发原生包时两边一起改。

## 8. 系统返回键

返回键就是安卓底部或手势的系统返回。现在没监听，练习全屏、抽屉打开时，按返回可能直接把 App 退出。

在手机端加一层处理，建议挂在 [native-bridge.provider.tsx](apps/frontend/src/lib/native/native-bridge.provider.tsx) 或单独 hook：

1. 有打开的 Dialog / Drawer / 练习全屏：先关掉最上层
2. 否则如果路由能后退：返回上一页
3. 已在首页或主入口：再按一次退出 App

只在 `isAndroid()` 生效，不影响 iOS。

## 建议实施顺序

1. 微信 queries、WXEntryActivity、登录/绑定入口
2. 版本号对齐
3. 系统返回键
4. 安卓会员支付分流和手机支付参数
5. OTA 分平台发布约定
6. 真机验收：微信登录、学习提醒、听力网页播放、返回键、支付跳转

## 需要你配合的外部配置

- 微信开放平台：安卓包名和签名
- 微信支付：开通 APP 支付，商户号绑定该移动应用
- 支付宝：开通手机网站支付
- 真机安装微信和支付宝后再测登录与支付
