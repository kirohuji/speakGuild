// ──────────────────────────────────────────────
// 平台检测 & 环境判断工具
//
// 约定：
// - isCapacitorMobile()  — iOS/Android 专有能力（OTA、IAP、原生登录、native SQLite…）
// - hasAppFilesystem()  — 可落盘大文件（iOS/Android Filesystem 或 Electron userData）
// - isElectron()        — 桌面壳专属
// - isWeb()             — 纯浏览器（Admin / 营销站等）
// - isNative()          — Capacitor.isNativePlatform()（Electron 也为 true）；少用，勿当「有磁盘」
// ──────────────────────────────────────────────

import { Capacitor } from '@capacitor/core';

export type AppPlatform = 'ios' | 'android' | 'web' | 'electron';

/** 是否运行在 Capacitor 原生壳中（含 Electron；不含纯浏览器） */
export function isNative(): boolean {
  return Capacitor.isNativePlatform();
}

/** 获取当前平台 */
export function getPlatform(): AppPlatform {
  const platform = Capacitor.getPlatform();
  if (platform === 'ios' || platform === 'android' || platform === 'electron' || platform === 'web') {
    return platform;
  }
  // Capacitor 未知值时按 web 降级，避免门闩误开移动能力
  return 'web';
}

/** 是否为 iOS */
export function isIOS(): boolean {
  return getPlatform() === 'ios';
}

/** 是否为 Android */
export function isAndroid(): boolean {
  return getPlatform() === 'android';
}

/** 是否为纯浏览器 Web */
export function isWeb(): boolean {
  return getPlatform() === 'web';
}

/** 是否为 Capawesome / Capacitor Electron 桌面壳 */
export function isElectron(): boolean {
  return getPlatform() === 'electron';
}

/**
 * iOS / Android 真机（或模拟器）Capacitor 能力。
 * Electron 不算；勿用于大文件落盘（用 hasAppFilesystem）。
 */
export function isCapacitorMobile(): boolean {
  const platform = getPlatform();
  return platform === 'ios' || platform === 'android';
}

/**
 * 是否具备应用级磁盘文件系统（学习包 / 录音 / asset-cache）。
 * 手机原生 FS 或 Electron userData；纯 Web 为 false。
 */
export function hasAppFilesystem(): boolean {
  return isCapacitorMobile() || isElectron();
}
