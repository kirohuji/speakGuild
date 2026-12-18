// ──────────────────────────────────────────────
// Updater 服务 — OTA 热更新（self-hosted / 纯手动模式）
//
// Mobile:  @capgo/capacitor-updater
// Electron:@capawesome/capacitor-live-update（self-hosted zip）
//
// 设计原则:
//   - 插件不做任何自动检查／安装；全部由 updater.checkUpdate() 一手控制
//   - 业务检查统一 POST 自有 /mobile-updates/check（platform 含 electron）
//   - 不做并行请求，不依赖插件事件做控制流决策
//
// 工作流程:
//   1. 用户触发 checkUpdate()（或 App 启动时自动调用一次）
//   2. 请求 POST /mobile-updates/check → 获取 { version, url, isMandatory }
//   3. 有新版本 → 下载 bundle
//   4. 强制更新 → 立即切包并 reload / set
//   5. 普通更新 → 仅标记下次启动生效
//   6. 启动失败未 ready → 自动回滚
// ──────────────────────────────────────────────

import { CapacitorUpdater } from '@capgo/capacitor-updater';
import { LiveUpdate } from '@capawesome/capacitor-live-update';
import { App } from '@capacitor/app';
import { getPlatform, isCapacitorMobile, isElectron } from './platform';
import type { UpdaterAPI } from './types';
import { logDiagnosticEvent } from '@/lib/remote-logger';

type UpdateInfo = { version: string; url?: string; isMandatory?: boolean; shouldNotify?: boolean };
type UpdateListener = (info: UpdateInfo) => void;
type DownloadCompleteListener = (info: { bundleId: string; version: string }) => void;
type DownloadListener = (percent: number) => void;
type StageListener = (stage: string) => void;
type FailedListener = (error: any) => void;
type PendingDownloadedUpdate = {
  version: string;
  bundleId: string;
  url?: string;
  isMandatory?: boolean;
  shouldNotify?: boolean;
};

const updateListeners: UpdateListener[] = [];
const downloadCompleteListeners: DownloadCompleteListener[] = [];
const downloadListeners: DownloadListener[] = [];
const stageListeners: StageListener[] = [];
const failedListeners: FailedListener[] = [];
const OTA_DEVICE_ID_KEY = 'manyu-ota-device-id';
const PENDING_DOWNLOADED_UPDATE_KEY = 'manyu-pending-downloaded-update';

function supportsOta(): boolean {
  return isCapacitorMobile() || isElectron();
}

function getCheckUpdateUrl() {
  const apiBase = (import.meta.env.VITE_API_BASE_URL || '/api/v1/manyu').replace(/\/$/, '');
  return `${apiBase}/mobile-updates/check`;
}

function getOrCreateOtaDeviceId() {
  const existing = localStorage.getItem(OTA_DEVICE_ID_KEY);
  if (existing) return existing;
  const id = typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  localStorage.setItem(OTA_DEVICE_ID_KEY, id);
  return id;
}

function readPendingDownloadedUpdate(): PendingDownloadedUpdate | null {
  try {
    const raw = localStorage.getItem(PENDING_DOWNLOADED_UPDATE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as PendingDownloadedUpdate;
    return parsed?.version && parsed?.bundleId ? parsed : null;
  } catch {
    return null;
  }
}

function writePendingDownloadedUpdate(update: PendingDownloadedUpdate) {
  try {
    localStorage.setItem(PENDING_DOWNLOADED_UPDATE_KEY, JSON.stringify(update));
  } catch {
    // ignore storage failures; duplicate download prevention is best-effort
  }
}

function clearPendingDownloadedUpdate() {
  try {
    localStorage.removeItem(PENDING_DOWNLOADED_UPDATE_KEY);
  } catch {
    // ignore
  }
}

function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const va = pa[i] || 0;
    const vb = pb[i] || 0;
    if (va > vb) return 1;
    if (va < vb) return -1;
  }
  return 0;
}

function isBundleAlreadyExistsError(err: unknown): boolean {
  const anyErr = err as { code?: string; message?: string; errorMessage?: string } | null;
  const blob = `${anyErr?.code ?? ''} ${anyErr?.message ?? ''} ${anyErr?.errorMessage ?? ''}`;
  return blob.includes('BUNDLE_ALREADY_EXISTS');
}

async function getNativeAppInfo() {
  try {
    const info = await App.getInfo();
    return {
      nativeVersion: info.version || undefined,
      nativeBuild: info.build || undefined,
    };
  } catch {
    // Electron: fall back to electron/package.json via Live Update
    if (isElectron()) {
      try {
        const { versionName } = await LiveUpdate.getVersionName();
        return { nativeVersion: versionName || undefined, nativeBuild: undefined };
      } catch {
        return {};
      }
    }
    return {};
  }
}

async function getNativeDeviceInfo() {
  try {
    const { Device } = await import('@capacitor/device');
    const info = await Device.getInfo();
    return {
      deviceModel: info.model || undefined,
      deviceName: info.name || undefined,
      manufacturer: info.manufacturer || undefined,
      operatingSystem: info.operatingSystem || undefined,
      osVersion: info.osVersion || undefined,
    };
  } catch {
    return {};
  }
}

class UpdaterService implements UpdaterAPI {
  private _readyNotified = false;
  private _listenersRegistered = false;
  /** 防止 checkUpdate() 重复调用 */
  private _checking = false;
  /** 记录同一次运行中已安排回退到内置包的 bundleId，保证幂等 */
  private _rollbackScheduledForBundle: string | null = null;

  private emitStage(stage: string): void {
    stageListeners.forEach((cb) => cb(stage));
  }

  /**
   * 一次性注册原生事件监听（仅用于进度上报和错误日志）。
   * 不做任何控制流决策——控制流完全在 checkUpdate() 中。
   */
  private registerListeners(): void {
    if (!supportsOta() || this._listenersRegistered) return;
    this._listenersRegistered = true;

    if (isCapacitorMobile()) {
      CapacitorUpdater.addListener('download', (state: any) => {
        const percent = state?.percent ?? 0;
        downloadListeners.forEach((cb) => cb(percent));
      });

      CapacitorUpdater.addListener('downloadComplete', (state: any) => {
        const bundleId: string = state?.bundleId ?? state?.id ?? '';
        const version: string = state?.version ?? state?.bundle?.version ?? '';
        console.log(`[Updater] 📦 Download complete: v${version} (bundle: ${bundleId})`);
        downloadCompleteListeners.forEach((cb) => cb({ bundleId, version }));
      });

      CapacitorUpdater.addListener('updateFailed', (state: any) => {
        console.error('[Updater] ❌ Update failed:', state);
        failedListeners.forEach((cb) => cb(state));
      });
    }

    if (isElectron()) {
      void LiveUpdate.addListener('downloadBundleProgress', (event) => {
        const percent = Math.round((event.progress ?? 0) * 100);
        downloadListeners.forEach((cb) => cb(percent));
      }).catch((err) => {
        console.warn('[Updater] LiveUpdate progress listener failed:', err);
      });
    }

    console.log('[Updater] Native listeners registered ✅');
  }

  /**
   * 通知插件当前 bundle 启动成功。
   * 必须在 readyTimeout / appReadyTimeout（默认 10s）内调用，否则回滚。
   */
  async notifyAppReady(): Promise<void> {
    if (!supportsOta()) return;
    if (this._readyNotified) return;

    console.log('[Updater] 🚀 notifyAppReady — confirming bundle...');
    this.registerListeners();

    try {
      if (isElectron()) {
        await LiveUpdate.ready();
      } else {
        await CapacitorUpdater.notifyAppReady();
      }
      this._readyNotified = true;
      console.log('[Updater] notifyAppReady succeeded ✅');
      logDiagnosticEvent('ota', 'notifyAppReady succeeded');
    } catch (err) {
      console.warn('[Updater] notifyAppReady failed:', err);
      logDiagnosticEvent('ota', 'notifyAppReady failed', err, 'error');
    }
  }

  /** 获取当前包版本信息 */
  async getCurrent(): Promise<{ version: string; downloaded: string; builtinVersion: string; isBuiltin: boolean }> {
    if (!supportsOta()) {
      return { version: 'web', downloaded: 'web', builtinVersion: 'web', isBuiltin: true };
    }

    try {
      if (isElectron()) {
        const [current, versionNameResult] = await Promise.all([
          LiveUpdate.getCurrentBundle(),
          LiveUpdate.getVersionName().catch(() => ({ versionName: '' })),
        ]);
        const builtin = versionNameResult.versionName || '';
        const isBuiltin = !current.bundleId || current.bundleId === 'builtin';
        const currentBundle = current.bundleId || builtin || '';
        const pending = readPendingDownloadedUpdate();
        if (pending?.version && currentBundle && compareVersions(currentBundle, pending.version) >= 0) {
          clearPendingDownloadedUpdate();
        }
        return {
          version: currentBundle,
          downloaded: currentBundle,
          builtinVersion: builtin,
          isBuiltin,
        };
      }

      const current = await CapacitorUpdater.current();
      const bundle = (current as any)?.bundle;
      const isBuiltin = !bundle?.id || bundle.id === 'builtin';
      const currentBundle = bundle?.version || (current as any)?.current || '';
      const builtin = (current as any)?.native || (current as any)?.builtin || bundle?.version || '';
      const pending = readPendingDownloadedUpdate();
      if (pending?.version && currentBundle && compareVersions(currentBundle, pending.version) >= 0) {
        clearPendingDownloadedUpdate();
      }

      return {
        version: currentBundle,
        downloaded: currentBundle,
        builtinVersion: builtin,
        isBuiltin,
      };
    } catch {
      // 首次安装或读取失败时保守视为内置包，避免误触发回退
      return { version: '', downloaded: '', builtinVersion: '', isBuiltin: true };
    }
  }

  private async downloadAndApplyElectron(data: {
    version: string;
    url: string;
    isMandatory: boolean;
    shouldNotify: boolean;
  }): Promise<void> {
    console.log(`[Updater] ⬇️ [electron] Downloading v${data.version}...`);
    this.emitStage('downloadingBundle');

    try {
      await LiveUpdate.downloadBundle({
        url: data.url,
        bundleId: data.version,
        artifactType: 'zip',
      });
    } catch (err) {
      if (!isBundleAlreadyExistsError(err)) throw err;
      console.log(`[Updater] [electron] Bundle v${data.version} already on disk — reuse`);
    }

    downloadCompleteListeners.forEach((cb) => cb({ bundleId: data.version, version: data.version }));

    if (data.isMandatory) {
      console.log(`[Updater] 🔥 [electron] Mandatory — setNext + reload: v${data.version}`);
      this.emitStage('applyingUpdate');
      await LiveUpdate.setNextBundle({ bundleId: data.version });
      this._rollbackScheduledForBundle = null;
      await LiveUpdate.reload();
      return;
    }

    console.log(`[Updater] 📦 [electron] Normal — setNextBundle: v${data.version}`);
    this.emitStage('preparingNextLaunch');
    await LiveUpdate.setNextBundle({ bundleId: data.version });
    this._rollbackScheduledForBundle = null;
    writePendingDownloadedUpdate({
      version: data.version,
      bundleId: data.version,
      url: data.url,
      isMandatory: data.isMandatory,
      shouldNotify: data.shouldNotify,
    });
  }

  private async downloadAndApplyMobile(data: {
    version: string;
    url: string;
    isMandatory: boolean;
    shouldNotify: boolean;
  }): Promise<void> {
    console.log(`[Updater] ⬇️ Downloading v${data.version}...`);
    this.emitStage('downloadingBundle');
    const bundle = await CapacitorUpdater.download({
      url: data.url,
      version: data.version,
    });

    if (data.isMandatory) {
      console.log(`[Updater] 🔥 Mandatory — applying NOW: v${data.version}`);
      logDiagnosticEvent('ota', `mandatory CapacitorUpdater.set v${data.version} id=${bundle.id}`, undefined, 'warn');
      this.emitStage('applyingUpdate');
      this._rollbackScheduledForBundle = null;
      await CapacitorUpdater.set({ id: bundle.id });
      return;
    }

    console.log(`[Updater] 📦 Normal — set as next bundle: v${data.version}`);
    logDiagnosticEvent('ota', `normal CapacitorUpdater.next v${data.version} id=${bundle.id}`);
    this.emitStage('preparingNextLaunch');
    await CapacitorUpdater.next({ id: bundle.id });
    this._rollbackScheduledForBundle = null;
    writePendingDownloadedUpdate({
      version: data.version,
      bundleId: bundle.id,
      url: data.url,
      isMandatory: data.isMandatory,
      shouldNotify: data.shouldNotify,
    });
  }

  /** 清除原生层待生效但尚未切换的 bundle（例如后台已下架） */
  private async clearPendingNativeBundle(): Promise<void> {
    if (!supportsOta()) return;
    try {
      if (isElectron()) {
        const [next, current] = await Promise.all([
          LiveUpdate.getNextBundle(),
          LiveUpdate.getCurrentBundle(),
        ]);
        const nextId = next?.bundleId ?? null;
        const currentId = current?.bundleId ?? null;
        if (!nextId || nextId === currentId) return;
        await LiveUpdate.setNextBundle({ bundleId: currentId });
        await LiveUpdate.deleteBundle({ bundleId: nextId });
        return;
      }

      const next = await CapacitorUpdater.getNextBundle();
      const nextId = next?.id;
      if (!nextId || nextId === 'builtin') return;
      const current = await CapacitorUpdater.current();
      const currentId = (current as any)?.bundle?.id;
      if (currentId && nextId === currentId) return;
      // Capgo delete() refuses active `next` unless marked error first,
      // and next({ id: currentId }) would demote current to PENDING.
      logDiagnosticEvent('ota', `clearPendingNativeBundle nextId=${nextId} currentId=${currentId ?? ''}`, undefined, 'warn');
      await CapacitorUpdater.setBundleError({ id: nextId });
      await CapacitorUpdater.delete({ id: nextId });
    } catch (err) {
      console.warn('[Updater] Failed to clear pending native bundle:', err);
    }
  }

  /** 安排下次启动/切后台时切回内置包（不立即重载，不强删正在运行的 bundle，幂等） */
  private async scheduleRollbackToBuiltin(): Promise<void> {
    if (!supportsOta()) return;
    try {
      if (isElectron()) {
        const current = await LiveUpdate.getCurrentBundle();
        const currentId = current?.bundleId ?? null;
        if (!currentId || currentId === 'builtin') return;
        if (this._rollbackScheduledForBundle === currentId) return;
        await LiveUpdate.reset();
        this._rollbackScheduledForBundle = currentId;
        console.warn(`[Updater] [electron] Current OTA v${currentId} disabled; scheduled rollback to builtin`);
        logDiagnosticEvent('ota', `scheduled electron rollback to builtin from ${currentId}`, undefined, 'warn');
        return;
      }

      const current = await CapacitorUpdater.current();
      const currentId = (current as any)?.bundle?.id;
      if (!currentId || currentId === 'builtin') return;
      if (this._rollbackScheduledForBundle === currentId) return;
      const next = await CapacitorUpdater.getNextBundle();
      if (next?.id === 'builtin') {
        this._rollbackScheduledForBundle = currentId;
        return;
      }
      await CapacitorUpdater.next({ id: 'builtin' });
      this._rollbackScheduledForBundle = currentId;
      console.warn(`[Updater] Current OTA id=${currentId} disabled; scheduled rollback to builtin`);
      logDiagnosticEvent('ota', `scheduled mobile rollback to builtin from ${currentId}`, undefined, 'warn');
    } catch (err) {
      console.warn('[Updater] Failed to schedule rollback to builtin:', err);
      logDiagnosticEvent('ota', 'scheduleRollbackToBuiltin failed', err, 'error');
    }
  }

  /** 应用待生效 bundle 并重启 Web 层；Web 或插件失败时回退 window.location.reload */
  async reload(): Promise<void> {
    logDiagnosticEvent('ota', `updater.reload called`, new Error('reload-trace').stack?.split('\n').slice(1, 4).join(' <- '), 'warn');
    if (isElectron()) {
      try {
        await LiveUpdate.reload();
        return;
      } catch (err) {
        console.warn('[Updater] LiveUpdate.reload failed, falling back to location.reload:', err);
      }
    } else if (isCapacitorMobile()) {
      try {
        await CapacitorUpdater.reload();
        return;
      } catch (err) {
        console.warn('[Updater] CapacitorUpdater.reload failed, falling back to location.reload:', err);
      }
    }
    window.location.reload();
  }

  /**
   * ★ 核心方法：手动检查并应用更新。
   *
   * 完全由调用方控制时机。调用一次 = 检查 + 下载 + 安装 一条龙。
   * 有防重入保护（_checking 锁）。
   */
  async checkUpdate(): Promise<{ newVersion?: string; url?: string; isMandatory?: boolean; shouldNotify?: boolean }> {
    if (!supportsOta()) return {};
    if (this._checking) {
      console.log('[Updater] ⏳ Already checking, skip duplicate call');
      return {};
    }

    this._checking = true;
    this.registerListeners();

    try {
      this.emitStage('checkingCurrent');
      const current = await this.getCurrent();
      this.emitStage('collectingDeviceInfo');
      const platform = getPlatform();
      const userId = localStorage.getItem('manyu-ota-user-id') || undefined;
      const deviceId = getOrCreateOtaDeviceId();
      const nativeInfo = await getNativeAppInfo();
      const deviceInfo = await getNativeDeviceInfo();

      const checkUrl = getCheckUpdateUrl();
      console.log(`[Updater] 📡 Checking update: platform=${platform}, native=${nativeInfo.nativeVersion || '-'}, current=${current.version}, device=${deviceInfo.deviceModel || '-'}, url=${checkUrl}`);
      console.log('[Updater] device snapshot', {
        platform,
        userId,
        deviceId,
        nativeVersion: nativeInfo.nativeVersion,
        nativeBuild: nativeInfo.nativeBuild,
        currentBundleVersion: current.version,
        deviceModel: deviceInfo.deviceModel,
        deviceName: deviceInfo.deviceName,
        manufacturer: deviceInfo.manufacturer,
        operatingSystem: deviceInfo.operatingSystem,
        osVersion: deviceInfo.osVersion,
      });

      this.emitStage('requestingUpdateInfo');
      const res = await fetch(checkUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          platform,
          userId,
          deviceId,
          nativeVersion: nativeInfo.nativeVersion,
          nativeBuild: nativeInfo.nativeBuild,
          currentBundleVersion: current.version,
          isBuiltin: current.isBuiltin,
          deviceModel: deviceInfo.deviceModel,
          deviceName: deviceInfo.deviceName,
          manufacturer: deviceInfo.manufacturer,
          operatingSystem: deviceInfo.operatingSystem,
          osVersion: deviceInfo.osVersion,
          channel: 'production',
        }),
      });

      if (!res.ok) {
        throw new Error(`Update check failed with HTTP ${res.status}`);
      }

      const data = await res.json();

      if (!data.version || !data.url) {
        console.log('[Updater] 📡 No update available');
        clearPendingDownloadedUpdate();
        await this.clearPendingNativeBundle();
        if (data.rollbackToBuiltin === true && !current.isBuiltin) {
          await this.scheduleRollbackToBuiltin();
        }
        this.emitStage('noUpdate');
        return {};
      }

      const isMandatory: boolean = data.isMandatory ?? false;
      const shouldNotify: boolean = data.shouldNotify ?? true;
      console.log(`[Updater] 📡 Update found: v${data.version} (mandatory=${isMandatory}, notify=${shouldNotify})`);
      this.emitStage('updateFound');

      const pendingDownloaded = readPendingDownloadedUpdate();
      if (pendingDownloaded?.version === data.version) {
        console.log(`[Updater] downloaded bundle v${data.version} is already waiting for restart`);
        this.emitStage('alreadyDownloaded');
        if (shouldNotify || isMandatory) {
          updateListeners.forEach((cb) => cb({ version: data.version, url: data.url, isMandatory, shouldNotify }));
          downloadCompleteListeners.forEach((cb) => cb({ bundleId: pendingDownloaded.bundleId, version: data.version }));
        }
        return {
          newVersion: data.version,
          url: data.url,
          isMandatory,
          shouldNotify,
        };
      }

      if (shouldNotify || isMandatory) {
        updateListeners.forEach((cb) => cb({ version: data.version, url: data.url, isMandatory, shouldNotify }));
      }

      if (isElectron()) {
        await this.downloadAndApplyElectron({
          version: data.version,
          url: data.url,
          isMandatory,
          shouldNotify,
        });
      } else {
        await this.downloadAndApplyMobile({
          version: data.version,
          url: data.url,
          isMandatory,
          shouldNotify,
        });
      }

      return {
        newVersion: data.version,
        url: data.url,
        isMandatory,
        shouldNotify,
      };
    } catch (err) {
      console.error('[Updater] checkUpdate failed:', err);
      this.emitStage('failed');
      failedListeners.forEach((cb) => cb(err));
      return {};
    } finally {
      this._checking = false;
    }
  }

  /** 获取当前平台 */
  getPlatform(): 'ios' | 'android' | 'web' | 'electron' {
    return getPlatform();
  }

  /** 注册：发现新版本回调 */
  onUpdateAvailable(callback: (info: UpdateInfo) => void): void {
    this.registerListeners();
    updateListeners.push(callback);
  }

  /** 注册：下载进度回调 (0-100) */
  onDownload(callback: (percent: number) => void): void {
    this.registerListeners();
    downloadListeners.push(callback);
  }

  /** 注册：下载完成回调 */
  onDownloadComplete(callback: (info: { bundleId: string; version: string }) => void): void {
    this.registerListeners();
    downloadCompleteListeners.push(callback);
  }

  /** 注册：更新阶段回调 */
  onStage(callback: (stage: string) => void): void {
    this.registerListeners();
    stageListeners.push(callback);
  }

  /** 注册：更新失败回调 */
  onFailed(callback: (error: any) => void): void {
    this.registerListeners();
    failedListeners.push(callback);
  }
  /** @internal */
  __resetForTests(): void {
    this._checking = false;
    this._rollbackScheduledForBundle = null;
  }
}

export const updater = new UpdaterService();
export function __resetUpdaterStateForTests(): void {
  updater.__resetForTests();
}
export type { UpdaterService, UpdateInfo };
