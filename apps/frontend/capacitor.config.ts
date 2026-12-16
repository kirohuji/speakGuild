import type { CapacitorConfig } from '@capacitor/cli';
import { KeyboardResize } from '@capacitor/keyboard';

const liveReloadUrl = process.env.CAP_LIVE_RELOAD_URL;

const config: CapacitorConfig = {
  appId: 'lourd.manyu.app',
  appName: '漫语町',
  webDir: 'dist',

  ...(liveReloadUrl
    ? {
        server: {
          url: liveReloadUrl,
          cleartext: true,
        },
      }
    : {}),

  ios: {
    contentInset: 'never',
    scrollEnabled: false,
    // ⚠️ 必须先配置 Associated Domains 才能使 Universal Links 生效：
    // 1. 在 Xcode 中打开 ios/App/App.xcworkspace
    // 2. 选择 App Target → Signing & Capabilities → + Capability → Associated Domains
    // 3. 添加以下条目（根据实际使用的第三方服务增减）：
    //    - applinks:hope.lourd.top           (Alipay 支付回调)
    //    - applinks:hope.lourd.top           (WeChat 登录/分享)
    // 4. 运行 npx cap sync ios 同步后，cap open ios 在 Xcode 中配置
  },

  // ── Capacitor 插件配置 ──
  plugins: {
    // Splash Screen — 启动画面
    SplashScreen: {
      launchShowDuration: 3000,    // 最短显示 3 秒
      launchAutoHide: false,       // 手动调用 hide() 控制隐藏时机
      backgroundColor: '#0F172A',  // 深蓝背景
      showSpinner: false,
      androidScaleType: 'CENTER_CROP',
    },

    // Status Bar — 状态栏
    StatusBar: {
      style: 'Dark',               // iOS 默认深色状态栏文字
      backgroundColor: '#0F172A',
    },

    // Push Notifications — 推送通知
    PushNotifications: {
      presentationOptions: ['badge', 'sound', 'alert'],
    },

    // Local Notifications — 本地学习提醒
    LocalNotifications: {
      presentationOptions: ['badge', 'sound', 'banner', 'list'],
    },

    // Badge — App 图标角标
    Badge: {
      persist: true,
      autoClear: false,
    },

    CapacitorSQLite: {
      iosDatabaseLocation: 'Library/CapacitorDatabase',
      iosIsEncryption: false,
      androidIsEncryption: false,
    },

    // COS direct uploads from a WebView otherwise require the bucket's CORS
    // preflight to succeed. Native HTTP lets the existing fetch upload path
    // use NSURLSession/OkHttp instead, which is not subject to WebView CORS.
    CapacitorHttp: {
      enabled: true,
    },

    // Keyboard — 键盘行为控制（减少键盘弹出时的卡顿和布局抖动）
    Keyboard: {
      resize: KeyboardResize.None,
      resizeOnFullScreen: true,
    },

    // CapacitorWechat: {
    //   appId: 'lourd.manyu.app',  // 微信开放平台申请的 AppID
    //   universalLink: 'https://hope.lourd.top/wechat/',  // 需与微信开放平台配置的 Universal Link 一致
    // },

    CapacitorWechat: {
      appId: 'wxe24299591d2a12ec',
      universalLink: 'https://hope.lourd.top/wechat/',
    },

    SocialLogin: {
      providers: {
        apple: true,
        google: false,
        facebook: false,
        twitter: false,
      },
      logLevel: 1,
    },

    // Preferences — 键值存储 (不另需配置)
    // Filesystem — 文件系统 (不另需配置)

    // ── OTA 热更新（Capgo CapacitorUpdater，iOS/Android self-hosted）──
    CapacitorUpdater: {
      autoUpdate: 'off',                // 关闭自动检查，完全由 updater.ts 手动控制
      appReadyTimeout: 10000,           // 10 秒内必须调用 notifyAppReady，否则回滚
      autoDeleteFailed: true,           // 自动清理下载失败的包
      autoDeletePrevious: true,         // 安装成功后自动清理旧包
      // 自托管模式：指向自己的后端，阻止插件连接 Capgo 云端
      // updateUrl: 'https://hope.lourd.top:3605/api/mobile-updates',
      // statsUrl: 'https://hope.lourd.top:3605/api/mobile-updates',
    },

    // ── Electron OTA（Capawesome Live Update，self-hosted zip；不用 Cloud）──
    LiveUpdate: {
      autoUpdateStrategy: 'none',       // 关闭自动 sync，由 updater.ts 手动 downloadBundle
      readyTimeout: 10000,              // 10 秒内必须调用 ready()，否则回滚
      autoDeleteBundles: true,
    },
  },
};

export default config;
