// ──────────────────────────────────────────────
// Native Bridge — 统一导出
//
// 使用方式:
//
// 1. React 组件内:
//    import { useNativeBridge } from '@/lib/native';
//    const { preferences, filesystem } = useNativeBridge();
//
// 2. 非 React 场景:
//    import { getNativeBridge } from '@/lib/native';
//    const { preferences } = getNativeBridge();
//
// 3. 平台检测:
//    import { isNative, isElectron, isCapacitorMobile, hasAppFilesystem, getPlatform } from '@/lib/native';
// ──────────────────────────────────────────────

// 平台检测
export {
  isNative,
  isIOS,
  isAndroid,
  isWeb,
  isElectron,
  isCapacitorMobile,
  hasAppFilesystem,
  getPlatform,
} from './platform';
export type { AppPlatform } from './platform';

// React Provider + Hook
export { NativeBridgeProvider, useNativeBridge, getNativeBridge } from './native-bridge.provider';

// 类型
export type {
  NativeCapabilities,
  SplashScreenAPI,
  StatusBarAPI,
  UpdaterAPI,
  PreferencesAPI,
  PushNotificationsAPI,
  FilesystemAPI,
  PushNotificationPayload,
  PushNotificationAction,
  StatusBarStyle,
  StatusBarAnimation,
  Directory,
} from './types';

// 各服务实例（直接导入可绕过 Context）
export { splashScreen } from './splash-screen';
export { statusBar } from './status-bar';
export { updater } from './updater';
export { preferences } from './preferences';
export { pushNotifications } from './push-notifications';
export { filesystem } from './filesystem';
export { revenueCat } from './revenuecat';
export type { RevenueCatAPI, RevenueCatState, RevenueCatProductKey } from './revenuecat';
export {
  REVENUECAT_PRODUCT_IDS,
  REVENUECAT_UNLIMITED_ENTITLEMENT_ID,
} from './revenuecat';
export { requestInAppReview, getInAppReviewPluginVersion } from './in-app-review';
export { promptSavePassword, readSavedPassword } from './save-password';
export { requestNativeWechatAuthCode, requestNativeWechatPay, isNativeWechatInstalled, WECHAT_NOT_INSTALLED } from './wechat';
export type { NativeWechatPayParams } from './wechat';
export { requestNativeAppleSignIn } from './apple';
export { openAppSettings } from './app-settings';
