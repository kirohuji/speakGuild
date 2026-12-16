// ──────────────────────────────────────────────
// SplashScreen 服务 — 控制原生启动画面
// ──────────────────────────────────────────────

import { SplashScreen } from '@capacitor/splash-screen';
import type { SplashScreenAPI } from './types';
import { isCapacitorMobile } from './platform';

class SplashScreenService implements SplashScreenAPI {
  async show(): Promise<void> {
    if (!isCapacitorMobile()) return;
    await SplashScreen.show({ autoHide: false, fadeInDuration: 200 });
  }

  async hide(options?: { fadeOutDuration?: number }): Promise<void> {
    if (!isCapacitorMobile()) return;
    await SplashScreen.hide({ fadeOutDuration: options?.fadeOutDuration ?? 300 });
    console.log('[NativeBridge] SplashScreen hidden');
  }
}

export const splashScreen: SplashScreenAPI = new SplashScreenService();
