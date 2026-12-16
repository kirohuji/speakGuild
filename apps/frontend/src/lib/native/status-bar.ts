// ──────────────────────────────────────────────
// StatusBar 服务 — 控制状态栏样式
// ──────────────────────────────────────────────

import { StatusBar, Style } from '@capacitor/status-bar';
import type { StatusBarAPI, StatusBarStyle } from './types';
import { isCapacitorMobile } from './platform';

class StatusBarService implements StatusBarAPI {
  async setStyle(options: { style: StatusBarStyle }): Promise<void> {
    if (!isCapacitorMobile()) return;
    await StatusBar.setStyle({ style: options.style as any });
  }

  async setBackgroundColor(options: { color: string }): Promise<void> {
    if (!isCapacitorMobile()) return;
    await StatusBar.setBackgroundColor({ color: options.color });
  }

  async show(): Promise<void> {
    if (!isCapacitorMobile()) return;
    await StatusBar.show();
  }

  async hide(): Promise<void> {
    if (!isCapacitorMobile()) return;
    await StatusBar.hide();
  }

  async getInfo(): Promise<{ visible: boolean; style: StatusBarStyle; color: string; overlays: boolean }> {
    if (!isCapacitorMobile()) return { visible: true, style: 'Dark' as StatusBarStyle, color: '#000000', overlays: false };
    return StatusBar.getInfo() as any;
  }
}

export const statusBar: StatusBarAPI = new StatusBarService();
