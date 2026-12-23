import i18n from '@/lib/i18n'
import { checkInRepository } from '@/lib/offline/check-in.repository'
import { useHomeStore } from '@/stores/home.store'
import { getOutboxVersion, subscribeOutboxChanged } from '@/lib/offline/storage-events'
import { waitForActivityWrites } from '@/stores/practice-activity.store'
import { useLearningStatisticsStore } from '@/stores/learning-statistics.store'
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { authClient, clearBearerToken } from '@/features/auth/client'
import { isSocialAccountPasswordNotSet } from '@/features/auth/login-error'
import { revokeOtherSessions } from '@/features/auth/api'
import { useConfigStore } from '@/stores/config.store'
import { useFeatureFlagsStore } from '@/stores/feature-flags.store'
import { useNotificationStore } from '@/features/notification/store'
import { useUserStore } from '@/stores/user.store'
import { offlineStorageService, offlineSyncService, scriptRepository } from '@/lib/offline'
import { cancelLearningReminders, refreshLearningBadgeFromTodayRun, registerLearningReminderActions, rescheduleLearningReminder } from '@/lib/native/learning-reminder'
import { revenueCat, isCapacitorMobile } from '@/lib/native'
import { useOfflineSyncStore } from '@/stores/offline-sync.store'
import { useSearchStore } from '@/stores/search.store'
import { flushPracticeActivityRecords, usePracticeActivityStore } from '@/stores/practice-activity.store'
import { activateAccountLearningPreferences } from '@/stores/preferences.store'
import { useThemePresetStore } from '@/stores/theme-preset.store'
import { useDailyPracticeStore } from '@/stores/daily-practice.store'
import { useLearningStore, waitForCheckInCacheWrites } from '@/stores/learning.store'
import { isManagementHashRoute, useManagementHashRoute } from '@/hooks/use-management-route'
import { setCurrentSessionSnapshot } from '@/providers/auth-session'
import { AccountDataIsolationError, prepareAccountData, clearAccountDataForLogout } from '@/lib/offline/account-data-ownership'
import { serializeNotebookWrite } from '@/lib/offline/notebook-mutations'
import { syncRemoteLogConfig, stopRemoteLogger } from '@/lib/remote-logger'
import { toast } from 'sonner'

const OTA_USER_ID_KEY = 'manyu-ota-user-id'
const AUTH_SESSION_CACHE_KEY = 'manyu-auth-session-cache'
const OFFLINE_DATA_OWNER_KEY = 'manyu-offline-data-owner'

/**
 * App 前台同步 Hook
 *
 * 性能策略（针对 Capacitor 端卡顿）：
 *   - 首次同步延迟 8 秒，让首屏完全渲染后再执行
 *   - 使用 requestIdleCallback 确保不阻塞用户交互
 *   - visibility 切回前台时至少间隔 30 秒才再次同步
 *   - 学习包更新检查由 NativeBridgeProvider 统一管理，此处不再重复触发
 */
function useAppForegroundSync(userId: string | undefined, enabled: boolean) {
  const lastSyncRef = useRef(0)
  const initialSyncDoneRef = useRef(false)

  useEffect(() => {
    if (!userId || !enabled) return

    void registerLearningReminderActions().catch((error) => {
      console.warn('[learning-reminder] action listener failed:', error)
    })

    const doSync = () => {
      if (document.visibilityState !== 'visible' || !navigator.onLine) return
      const now = Date.now()
      // 30 秒内不重复同步
      if (now - lastSyncRef.current < 30_000) return
      lastSyncRef.current = now

      void offlineSyncService.sync(userId, { quiet: true, automatic: true }).catch((error) => {
        console.warn('[offline-sync] foreground sync failed:', error)
      })
      void rescheduleLearningReminder().catch((error) => {
        console.warn('[learning-reminder] reschedule failed:', error)
      })
      void refreshLearningBadgeFromTodayRun().catch((error) => {
        console.warn('[learning-badge] refresh failed:', error)
      })
    }

    // ★ 首次同步延迟 8 秒，使用 requestIdleCallback 降级
    if (!initialSyncDoneRef.current) {
      initialSyncDoneRef.current = true
      const scheduleInitialSync = () => {
        doSync()
      }
      if (typeof requestIdleCallback !== 'undefined') {
        const timeoutId = setTimeout(scheduleInitialSync, 13_000) // fallback 保底
        requestIdleCallback(() => {
          clearTimeout(timeoutId)
          scheduleInitialSync()
        }, { timeout: 8000 })
      } else {
        setTimeout(scheduleInitialSync, 8000)
      }
    }

    // 从后台切回前台时也同步（已有 30s 节流）
    const onVisible = () => {
      if (document.visibilityState === 'visible') doSync()
    }
    document.addEventListener('visibilitychange', onVisible)
    let queueDirty = true
    let checkingPending = false
    const unsubscribeOutbox = subscribeOutboxChanged(() => { queueDirty = true })
    const onOnline = async () => {
      if (!queueDirty || checkingPending || document.visibilityState !== 'visible' || !navigator.onLine) return
      const revision = getOutboxVersion()
      checkingPending = true
      try {
        const pending = await offlineSyncService.syncPending(userId)
        if (pending !== undefined) queueDirty = pending || revision !== getOutboxVersion()
      } catch { /* retry on a later eligible interval */ }
      finally { checkingPending = false }
    }
    const pendingTimer = setInterval(() => { void onOnline() }, 30_000)
    window.addEventListener('online', onOnline)
    return () => {
      clearInterval(pendingTimer)
      unsubscribeOutbox()
      window.removeEventListener('online', onOnline)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [enabled, userId])
}

interface SessionUser {
  id: string
  email: string
  name: string
  image?: string
  username?: string
  phoneNumber?: string
  phoneNumberVerified?: boolean
  emailVerified?: boolean
  role?: 'user' | 'creator' | 'admin'
}

interface Session {
  user: SessionUser
  expiresAt: Date
  token: string
}

type SessionPayload = Session | null

function readCachedSession(): SessionPayload {
  if (typeof window === 'undefined') return null
  try {
    const raw = localStorage.getItem(AUTH_SESSION_CACHE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<Session>
    if (!parsed?.user?.id) return null
    return parsed as Session
  } catch {
    return null
  }
}

function writeCachedSession(session: SessionPayload) {
  if (typeof window === 'undefined') return
  try {
    if (session?.user?.id) {
      localStorage.setItem(AUTH_SESSION_CACHE_KEY, JSON.stringify(session))
    } else {
      localStorage.removeItem(AUTH_SESSION_CACHE_KEY)
    }
  } catch {
    // ignore storage quota/private mode errors
  }
}

function getOfflineDataOwner() {
  try {
    return localStorage.getItem(OFFLINE_DATA_OWNER_KEY)
  } catch {
    return null
  }
}

function setOfflineDataOwner(userId: string | null) {
  try {
    if (userId) localStorage.setItem(OFFLINE_DATA_OWNER_KEY, userId)
    else localStorage.removeItem(OFFLINE_DATA_OWNER_KEY)
  } catch {
    // Private mode/storage errors must not interrupt authentication.
  }
}

async function clearUserScopedClientData(options: { preservePersistentData?: boolean } = {}) {
  offlineSyncService.pauseForAccountReset()
  useHomeStore.getState().resetCheckIn()
  await offlineSyncService.waitForIdle()
  if (!options.preservePersistentData) usePracticeActivityStore.getState().reset()
  await waitForActivityWrites().catch(() => undefined)
  useLearningStatisticsStore.getState().reset()
  useDailyPracticeStore.getState().reset()
  useLearningStore.getState().resetUserState()
  await waitForCheckInCacheWrites().catch(() => undefined)
  await checkInRepository.waitForWrites()
  if (!options.preservePersistentData) {
    await serializeNotebookWrite(() => offlineStorageService.clearUserData())
  }
  useLearningStatisticsStore.getState().reset()
  useOfflineSyncStore.getState().reset()
  useSearchStore.getState().clearHistory()
  useThemePresetStore.getState().reset()
  activateAccountLearningPreferences(null)
  await cancelLearningReminders().catch((error) => {
    console.warn('[learning-reminder] cancel on account switch failed:', error)
  })
}

function startBackgroundLoginRestore(userId: string) {
  useOfflineSyncStore.getState().setLoginRestorePending(true)
  void offlineSyncService.sync(userId, { quiet: true, automatic: true })
    .catch((error) => {
      console.warn('[auth] background offline restore failed; retained local data:', error)
    })
    .finally(() => {
      useOfflineSyncStore.getState().setLoginRestorePending(false)
    })
  void Promise.all([
    scriptRepository.refreshMyRecords(),
    scriptRepository.refreshMyWorks(),
  ]).catch((error) => {
    console.warn('[auth] script cache refresh failed; will retry on page open:', error)
  })
}

async function prepareOfflineDataForUser(userId: string) {
  try {
    const ownerId = getOfflineDataOwner()
    offlineSyncService.pauseForAccountReset()
    useHomeStore.getState().resetCheckIn()
    await offlineSyncService.waitForIdle()
    await useDailyPracticeStore.getState().waitForPendingWrites()
    await waitForActivityWrites()
    await waitForCheckInCacheWrites()
    await checkInRepository.waitForWrites()
    await serializeNotebookWrite(async () => undefined)
    const { reused, archiveId } = await prepareAccountData(userId, { ownerId, cachedUserId: readCachedSession()?.user.id ?? null }, () => clearUserScopedClientData())
    if (archiveId) toast(i18n.t('offlineSync.legacyDataArchived'))
    activateAccountLearningPreferences(userId, { migrateCurrentDeviceValues: reused })
    setOfflineDataOwner(userId)
    offlineSyncService.resumeForAccount()
    if (reused) {
      await flushPracticeActivityRecords().catch((error) => {
        console.warn('[auth] flush practice activity failed:', error)
      })
    }
    // Foreground sync is deliberately throttled and may have already run for a
    // previous account. Rebuild native notifications immediately for this one.
    void rescheduleLearningReminder().catch((error) => {
      console.warn('[learning-reminder] reschedule on account switch failed:', error)
    })
  } catch (error) {
    console.error('[auth] prepareOfflineDataForUser failed:', error)
    throw error instanceof AccountDataIsolationError ? error : new AccountDataIsolationError(error)
  }
}

function credentialErrorMessage(
  error: { code?: string; message?: string; data?: { code?: string; message?: string } } | null | undefined,
  fallback: string,
  socialPasswordNotSet: string,
) {
  if (isSocialAccountPasswordNotSet(error)) {
    return socialPasswordNotSet
  }
  const code = String(error?.code || error?.data?.code || '').toUpperCase()
  const message = String(error?.message || error?.data?.message || '')
  const lower = message.toLowerCase()
  if (
    code === 'INVALID_EMAIL_OR_PASSWORD' ||
    code === 'USER_NOT_FOUND' ||
    lower.includes('invalid email or password') ||
    lower.includes('invalid email') ||
    lower.includes('user not found')
  ) {
    return fallback
  }
  return ''
}

function attachLoginErrorCode(message: string, source: { code?: string; data?: { code?: string } } | null | undefined) {
  const error = new Error(message) as Error & { code?: string }
  error.code = source?.code || source?.data?.code
  return error
}

function normalizeSessionResponse(raw: unknown): SessionPayload {
  if (!raw || typeof raw !== 'object') return null

  const direct = raw as Partial<Session>
  if (direct.user?.id) {
    return direct as Session
  }

  const wrapped = (raw as { data?: unknown }).data
  if (wrapped && typeof wrapped === 'object') {
    const maybeSession = wrapped as Partial<Session>
    if (maybeSession.user?.id) {
      return maybeSession as Session
    }
  }

  return null
}

interface AuthContextValue {
  session: Session | null
  isLoading: boolean
  isAuthenticated: boolean
  refreshSession: (options?: { revokeOtherSessions?: boolean; allowCacheFallback?: boolean }) => Promise<Session | null>
  signIn: (email: string, password: string) => Promise<void>
  signUp: (email: string, password: string, name: string) => Promise<void>
  signOut: (options?: { forceOffline?: boolean }) => Promise<void>
}

const AuthContext = createContext<AuthContextValue | null>(null)

export function AuthProvider({ children }: { children: ReactNode }) {
  const { t } = useTranslation()
  const [session, setSession] = useState<Session | null>(null)
  const [isLoading, setIsLoading] = useState(true)
  const managementRoute = useManagementHashRoute()

  // Listen for 401 events from request interceptor (token expired/invalid)
  // so we can clear session and let AuthRouteGate redirect to login
  useEffect(() => {
    const handleUnauthorized = () => {
      const ownerId = session?.user.id ?? getOfflineDataOwner()
      if (ownerId) setOfflineDataOwner(ownerId)
      setCurrentSessionSnapshot(null)
      writeCachedSession(null)
      localStorage.removeItem(OTA_USER_ID_KEY)
      stopRemoteLogger(true)
      setSession(null)
      useUserStore.getState().reset()
      // The token is no longer usable, so an upload cannot be guaranteed here.
      // Keep the user-owned local journal for the same account to resume
      // after re-authentication; a different account clears it before loading.
      void clearUserScopedClientData({ preservePersistentData: true })
    }
    window.addEventListener('auth:unauthorized', handleUnauthorized)
    return () => window.removeEventListener('auth:unauthorized', handleUnauthorized)
  }, [])

  useAppForegroundSync(session?.user?.id, !managementRoute)

  const fetchSession = async (options: { allowCacheFallback?: boolean } = {}): Promise<Session | null> => {
    try {
      let timeout: ReturnType<typeof setTimeout> | undefined
      const raw = await Promise.race([
        authClient.getSession(),
        new Promise<never>((_, reject) => { timeout = setTimeout(() => reject(new Error('Session refresh timed out')), 5000) }),
      ]).finally(() => clearTimeout(timeout))
      const nextSession = normalizeSessionResponse(raw)
      if (nextSession?.user?.id && !isManagementHashRoute()) {
        await prepareOfflineDataForUser(nextSession.user.id)
        // Mark restore pending before exposing the session so TodayTaskPage can
        // wait, then sync in the background so login itself is not blocked.
        useOfflineSyncStore.getState().setLoginRestorePending(true)
      }
      setCurrentSessionSnapshot(nextSession)
      setSession(nextSession)
      writeCachedSession(nextSession)
      if (nextSession?.user?.id && !isManagementHashRoute()) startBackgroundLoginRestore(nextSession.user.id)

      if (nextSession?.user?.id) {
        localStorage.setItem(OTA_USER_ID_KEY, nextSession.user.id)
        void syncRemoteLogConfig(nextSession.user.id)
        // 用户信息：先本地快照回显，再后台拉远程覆盖（离线时静默失败）
        if (!isManagementHashRoute()) void useUserStore.getState().ensureLoaded(nextSession.user.id)
      } else {
        localStorage.removeItem(OTA_USER_ID_KEY)
        stopRemoteLogger(true)
        useUserStore.getState().reset()
      }

      return nextSession
    } catch (error) {
      if (error instanceof AccountDataIsolationError) {
        setCurrentSessionSnapshot(null)
        setSession(null)
        throw error
      }
      const cached = options.allowCacheFallback === false ? null : readCachedSession()
      if (cached?.user?.id) {
        if (!isManagementHashRoute()) {
          try { await prepareOfflineDataForUser(cached.user.id) }
          catch (prepareError) { setCurrentSessionSnapshot(null); setSession(null); throw prepareError }
        }
        setCurrentSessionSnapshot(cached)
        setSession(cached)
        if (!isManagementHashRoute()) startBackgroundLoginRestore(cached.user.id)
        localStorage.setItem(OTA_USER_ID_KEY, cached.user.id)
        void syncRemoteLogConfig(cached.user.id)
        if (!isManagementHashRoute()) void useUserStore.getState().ensureLoaded(cached.user.id)
        console.warn('[auth] session refresh failed; using cached session:', error)
        return cached
      }

      setCurrentSessionSnapshot(null)
      writeCachedSession(null)
      setSession(null)
      localStorage.removeItem(OTA_USER_ID_KEY)
      useConfigStore.getState().clearConfig()
      useUserStore.getState().reset()
      return null
    } finally {
      setIsLoading(false)
      // 拉取公开功能开关（无鉴权，失败不影响主流程）
      void useFeatureFlagsStore.getState().fetchFlags()
    }
  }

  useEffect(() => {
    void fetchSession().catch(error => {
      console.warn('[auth] account data preparation failed:', error)
      if (error instanceof AccountDataIsolationError) toast.error(error.message)
    })
  }, [])

  useEffect(() => {
    const notifications = useNotificationStore.getState()
    if (session?.user?.id) {
      notifications.initSocket(session.user.id)
      void notifications.fetchUnreadCount()
    } else {
      notifications.disconnect()
    }

    return () => {
      useNotificationStore.getState().disconnect()
    }
  }, [session?.user?.id])

  useEffect(() => {
    if (!isCapacitorMobile()) return

    if (session?.user?.id) {
      void revenueCat.identify(session.user.id).catch((error) => {
        console.warn('[RevenueCat] identify failed:', error)
      })
    } else {
      void revenueCat.reset().catch((error) => {
        console.warn('[RevenueCat] reset failed:', error)
      })
    }
  }, [session?.user?.id])

  const refreshSession = async (options?: { revokeOtherSessions?: boolean; allowCacheFallback?: boolean }) => {
    setIsLoading(true)
    const nextSession = await fetchSession({ allowCacheFallback: options?.allowCacheFallback })
    if (options?.revokeOtherSessions && nextSession?.user?.id) {
      await revokeOtherSessions().catch((error) => {
        console.warn('[auth] revoke other sessions failed:', error)
      })
    }
    return nextSession
  }

  const signIn = async (email: string, password: string) => {
    setIsLoading(true)
    try {
      const result = await authClient.signIn.email({ email, password })
      const invalidCredentials = t('auth.invalidCredentials')
      const socialPasswordNotSet = t('auth.socialLoginPasswordNotSet')
      const rejected = credentialErrorMessage(result?.error, invalidCredentials, socialPasswordNotSet)
      if (result?.error) {
        throw attachLoginErrorCode(rejected || result.error.message || invalidCredentials, result.error)
      }
      const nextSession = await refreshSession({ revokeOtherSessions: true, allowCacheFallback: false })
      if (!nextSession?.user?.id) {
        throw new Error(invalidCredentials)
      }
    } catch (err: any) {
      const invalidCredentials = t('auth.invalidCredentials')
      const socialPasswordNotSet = t('auth.socialLoginPasswordNotSet')
      const msg = credentialErrorMessage(err, invalidCredentials, socialPasswordNotSet) || err?.message || t('auth.loginFailed')
      setIsLoading(false)
      throw attachLoginErrorCode(msg, err)
    }
  }

  const signUp = async (email: string, password: string, name: string) => {
    setIsLoading(true)
    try {
      const result = await authClient.signUp.email({ email, password, name })
      if (result?.error) {
        const error = new Error(result.error.message || t('auth.registerFailedRetry')) as Error & { code?: string; data?: unknown }
        error.code = result.error.code
        error.data = result.error
        throw error
      }
      const nextSession = await refreshSession({ allowCacheFallback: false })
      if (!nextSession?.user?.id) {
        throw new Error(t('auth.registerFailedRetry'))
      }
    } catch (err: any) {
      setIsLoading(false)
      throw err
    }
  }

  const signOut = async (options?: { forceOffline?: boolean }) => {
    const force = Boolean(options?.forceOffline)
    if (!managementRoute && !navigator.onLine && !force) {
      throw new Error(t('learningNotebooks.offlineLogoutBlocked'))
    }
    // User-scoped local storage is removed on logout. Do not make logout a
    // destructive path for an interrupted Today run or any queued practice data.
    if (session?.user.id && !managementRoute && !force) {
      // 答题入队是异步的。先等这条链路写完本地事实，再把未交付的历史补进队列并上传。
      const { useDailyPracticeStore } = await import('@/stores/daily-practice.store')
      await useDailyPracticeStore.getState().waitForPendingWrites()
      await flushPracticeActivityRecords()
      const syncResult = await offlineSyncService.sync(session.user.id, {
        quiet: true,
        durability: 'push',
      })
      if (syncResult.offline || syncResult.push.failed > 0 || (syncResult.push.remaining ?? 0) > 0) {
        throw new Error(t('learningNotebooks.syncLogoutBlocked', {
          defaultValue: '仍有数据未能同步（例如其他设备已修改导致冲突），请处理后再退出，或确认放弃未同步修改后强制退出',
        }))
      }
    }
    await authClient.signOut().catch((error) => {
      console.warn('[auth] signOut request failed, clearing local session anyway:', error)
    })
    if (isCapacitorMobile()) {
      await revenueCat.reset().catch((error) => {
        console.warn('[RevenueCat] logout reset failed:', error)
      })
    }
    setSession(null)
    setCurrentSessionSnapshot(null)
    if (managementRoute) await clearUserScopedClientData({ preservePersistentData: true })
    else {
      await clearAccountDataForLogout(() => clearUserScopedClientData())
      setOfflineDataOwner(null)
    }
    clearBearerToken()
    stopRemoteLogger(true)
    useUserStore.getState().reset()
    localStorage.removeItem(OTA_USER_ID_KEY)
    writeCachedSession(null)
    setSession(null)
    setCurrentSessionSnapshot(null)
  }

  return (
    <AuthContext.Provider
      value={{
        session,
        isLoading,
        isAuthenticated: !!session,
        refreshSession,
        signIn,
        signUp,
        signOut,
      }}
    >
      {children}
    </AuthContext.Provider>
  )
}

export function useAuth() {
  const context = useContext(AuthContext)
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider')
  }
  return context
}
