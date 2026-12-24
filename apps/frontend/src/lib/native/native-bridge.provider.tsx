// ──────────────────────────────────────────────
// NativeBridgeProvider — React Context
//
// 用法:
//   const { splashScreen, statusBar, preferences } = useNativeBridge();
//
// Provider 链位置：<ThemeProvider> → <NativeBridgeProvider> → ...
//
// 启动时序（防止首帧卡顿）：
//   Frame 0 (rAF): SplashScreen.hide + StatusBar + notifyAppReady + RevenueCat
//   +10s:         学习包更新检查
//   +15s:         OTA 更新检查
//   resume:       节流 ≥5min，OTA+5s / 学习包+8s
// ──────────────────────────────────────────────

import React, { createContext, useContext, useEffect, useRef } from 'react';
import type { NativeCapabilities } from './types';
import { isCapacitorMobile, isElectron, isIOS } from './platform';

// 静态导入所有服务实例（编译时确定，无异步开销）
import { splashScreen }   from './splash-screen';
import { statusBar }      from './status-bar';
import { updater }        from './updater';
import { preferences }    from './preferences';
import { pushNotifications } from './push-notifications';
import { filesystem }     from './filesystem';
import { revenueCat }     from './revenuecat';
import { Style } from '@capacitor/status-bar';
import { App } from '@capacitor/app';
import type { PluginListenerHandle } from '@capacitor/core';
import { useLearningStore } from '@/stores/learning.store';
import { useAppUpdateStore } from '@/stores/app-update.store';
import { isDevHost } from '@/lib/dev-host';
import { localDb } from '@/lib/offline/unified-storage';
import { logDiagnosticEvent, syncRemoteLogConfig } from '@/lib/remote-logger';
import { getCurrentSessionSnapshot } from '@/providers/auth-session';

const capabilities: NativeCapabilities = {
  splashScreen,
  statusBar,
  updater,
  preferences,
  pushNotifications,
  filesystem,
  revenueCat,
};

const NativeBridgeContext = createContext<NativeCapabilities | null>(null);

const RESUME_THROTTLE_MS = 5 * 60 * 1000; // 5 分钟
const REVENUECAT_RESUME_THROTTLE_MS = 5 * 60 * 1000;
const REMOTE_LOG_RESUME_THROTTLE_MS = 30 * 1000;

function scheduleIdleWork(task: () => void, timeout = 2_000) {
  if (typeof requestIdleCallback !== 'undefined') {
    requestIdleCallback(task, { timeout });
    return;
  }
  setTimeout(task, timeout);
}

export function NativeBridgeProvider({ children }: { children: React.ReactNode }) {
  const lastResumeCheckRef = useRef(0);
  const lastRevenueCatRefreshRef = useRef(0);
  const lastRemoteLogSyncRef = useRef(0);

  useEffect(() => {
    const mobile = isCapacitorMobile();
    const electron = isElectron();
    // OTA：iOS/Android（Capgo）与 Electron（Live Update）共用检查链路
    if (!mobile && !electron) return;

    useAppUpdateStore.getState().bindUpdaterEvents(capabilities.updater);

    // ── 首帧立即执行（ready / notifyAppReady 有 10s 超时硬要求）──
    // SplashScreen is hidden by AuthRouteGate after the first route is ready,
    // so native and web loading layers do not briefly overlap during cold start.
    void capabilities.updater.notifyAppReady().catch((err) => {
      console.warn('[NativeBridge] notifyAppReady failed:', err);
    });

    if (mobile) {
      void capabilities.statusBar.setStyle({ style: Style.Dark }).catch(() => {});
      if (isIOS()) {
        void capabilities.revenueCat.configure().catch((err) => {
          console.warn('[NativeBridge] RevenueCat configure failed:', err);
        });
      }
    }

    console.log(`[NativeBridge] initialized (${electron ? 'electron' : 'native'})`);

    // Open SQLite shortly after the first frame. User-scoped data warmup runs
    // after auth has resolved, inside AuthProvider.
    scheduleIdleWork(() => {
      void localDb.count('kv').catch((err) => {
        console.warn('[NativeBridge] offline db warmup failed:', err);
      });
    }, 3_000);

    // ── 延迟的重任务（避免竞争首帧渲染）──
    const t1 = mobile
      ? setTimeout(() => {
          logDiagnosticEvent('native', 'startup timer t1 (+10s) checkPackUpdates');
          void useLearningStore.getState().checkPackUpdates(true).catch((err) => {
            console.warn('[NativeBridge] Startup learning pack check failed:', err);
          });
        }, 10_000)
      : null;

    const t2 = setTimeout(() => {
      logDiagnosticEvent('native', 'startup timer t2 (+15s) updater.checkUpdate');
      void capabilities.updater.checkUpdate().catch((err) => {
        console.warn('[NativeBridge] Startup checkUpdate failed:', err);
      });
    }, 15_000);

    // ── App 从后台恢复：节流检查 ──
    let resumeHandle: PluginListenerHandle | null = null;
    let pauseHandle: PluginListenerHandle | null = null;
    void (async () => {
      if (mobile) {
        pauseHandle = await App.addListener('pause', () => {
          useLearningStore.getState().pauseActivePackTasks('应用已进入后台')
        })
      }

      resumeHandle = await App.addListener('resume', () => {
        const now = Date.now();

        if (now - lastRemoteLogSyncRef.current >= REMOTE_LOG_RESUME_THROTTLE_MS) {
          lastRemoteLogSyncRef.current = now;
          const uid = getCurrentSessionSnapshot()?.user?.id;
          if (uid) void syncRemoteLogConfig(uid);
        }

        if (mobile) {
          // Continue pack file GC on resume. Deferred assets stay on-demand
          // (resolve/preload / VN prepare), not bulk-materialized here.
          void import('@/lib/offline/learning-pack.service')
            .then(({ learningPackService }) => learningPackService.drainPackGcQueue())
            .catch((err) => {
              console.warn('[NativeBridge] Resume pack GC drain failed:', err)
            })

          // Subscription changes made in iOS Settings/Customer Center do not
          // necessarily trigger the SDK listener while the app is backgrounded.
          // Keep this independent from OTA's resume throttle (and dev:host's
          // early return), otherwise the membership badge can stay stale.
          if (isIOS() && now - lastRevenueCatRefreshRef.current >= REVENUECAT_RESUME_THROTTLE_MS) {
            lastRevenueCatRefreshRef.current = now;
            void (async () => {
              const before = JSON.stringify(capabilities.revenueCat.getState().customerInfo?.entitlements.active ?? {});
              await capabilities.revenueCat.refreshCustomerInfo();
              const after = JSON.stringify(capabilities.revenueCat.getState().customerInfo?.entitlements.active ?? {});
              if (before !== after) {
                const [{ syncRevenueCatMembership }, { useUserStore }] = await Promise.all([
                  import('@/features/membership/api'),
                  import('@/stores/user.store'),
                ]);
                const membership = await syncRevenueCatMembership();
                useUserStore.getState().setMembership(membership);
                window.dispatchEvent(new Event('membership-updated'));
              }
            })().catch((err) => {
              console.warn('[NativeBridge] RevenueCat resume refresh failed:', err);
            });
          }

          // ── dev:host: force SQLite reset + sync (no throttle) ──
          if (isDevHost) {
            console.log('[NativeBridge] dev:host resume — reset SQLite + sync...')
            localDb.reset()
            setTimeout(() => {
              void capabilities.updater.checkUpdate().catch((err) => {
                console.warn('[NativeBridge] dev:host checkUpdate failed:', err)
              })
            }, 2_000)
            setTimeout(() => {
              void useLearningStore.getState().checkPackUpdates(true).catch((err) => {
                console.warn('[NativeBridge] dev:host learning pack check failed:', err)
              })
            }, 4_000)
            lastResumeCheckRef.current = now
            return
          }
        }

        if (now - lastResumeCheckRef.current < RESUME_THROTTLE_MS) {
          console.log('[NativeBridge] App resumed — skipped (throttled, last check was',
            Math.round((now - lastResumeCheckRef.current) / 1000), 's ago)');
          return;
        }
        lastResumeCheckRef.current = now;
        console.log('[NativeBridge] App resumed — scheduling update check...');

        setTimeout(() => {
          void capabilities.updater.checkUpdate().catch((err) => {
            console.warn('[NativeBridge] Resume checkUpdate failed:', err);
          });
        }, 5_000);

        if (mobile) {
          setTimeout(() => {
            void useLearningStore.getState().checkPackUpdates(true).catch((err) => {
              console.warn('[NativeBridge] Resume learning pack check failed:', err);
            });
          }, 8_000);
        }
      });
    })();

    return () => {
      if (t1) clearTimeout(t1);
      clearTimeout(t2);
      pauseHandle?.remove();
      resumeHandle?.remove();
    };
  }, []);

  return (
    <NativeBridgeContext.Provider value={capabilities}>
      {children}
    </NativeBridgeContext.Provider>
  );
}

export function useNativeBridge(): NativeCapabilities {
  const ctx = useContext(NativeBridgeContext);
  // Provider 未挂载时回退到静态实例（SSR / 测试 / 非 React 场景安全）
  return ctx ?? capabilities;
}

/** 非 React 场景获取能力实例（如 request.ts 拦截器） */
export function getNativeBridge(): NativeCapabilities {
  return capabilities;
}
