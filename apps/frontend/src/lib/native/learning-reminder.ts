import { isCapacitorMobile } from '@/lib/native/platform'
import { Capacitor } from '@capacitor/core'
import { LocalNotifications } from '@capacitor/local-notifications'
import { Badge } from '@capawesome/capacitor-badge'
import { localDb } from '@/lib/offline/unified-storage'
import { useLearningBadgeStore } from '@/stores/learning-badge.store'
import { usePreferencesStore } from '@/stores/preferences.store'

const REMINDER_WINDOW_DAYS = 7
const CANCEL_WINDOW_DAYS = 14
const REMINDER_ID_BASE = 730_000

let actionListenerRegistered = false
let reminderScheduleGeneration = 0
// Local notification IDs are shared across all accounts. Serialize mutation of
// that ID range so a stale request can clean up its own write before the next
// account schedules a replacement.
let reminderScheduleTail: Promise<void> = Promise.resolve()

export interface LearningReminderTestResult {
  scheduled: boolean
  platform: string
  permissionBefore?: string
  permissionAfter?: string
  scheduledAt?: string
  pendingIds?: number[]
  error?: string
}

function isNativeRuntime() {
  return isCapacitorMobile()
}

function dateKey(date: Date) {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

function dayIndex(date: Date) {
  return Math.floor(new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime() / 86_400_000)
}

function reminderId(date: Date) {
  return REMINDER_ID_BASE + dayIndex(date)
}

function parseReminderTime(value: string): { hour: number; minute: number } | null {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(value)
  if (!match) return null
  return { hour: Number(match[1]), minute: Number(match[2]) }
}

function scheduleDate(offsetDays: number, time: { hour: number; minute: number }) {
  const date = new Date()
  date.setDate(date.getDate() + offsetDays)
  date.setHours(time.hour, time.minute, 0, 0)
  return date
}

async function hasStudyActivity(date: Date): Promise<boolean> {
  const key = dateKey(date)
  const record = await localDb.get<{ count?: number }>('daily_activity', `daily:${key}`)
  return Number(record?.count ?? 0) > 0
}

async function ensureBadgePermission(): Promise<boolean> {
  const supported = await Badge.isSupported().catch(() => ({ isSupported: false }))
  if (!supported.isSupported) return false
  const current = await Badge.checkPermissions().catch(() => ({ display: 'granted' as const }))
  if (current.display === 'granted') return true
  const requested = await Badge.requestPermissions().catch(() => current)
  return requested.display === 'granted'
}

async function ensurePermission(): Promise<boolean> {
  const current = await LocalNotifications.checkPermissions()
  if (current.display === 'granted') return true
  const requested = await LocalNotifications.requestPermissions()
  return requested.display === 'granted'
}

async function cancelRollingReminders() {
  if (!isNativeRuntime()) return
  const now = new Date()
  const notifications = Array.from({ length: CANCEL_WINDOW_DAYS }, (_, index) => {
    const date = new Date(now)
    date.setDate(now.getDate() + index)
    return { id: reminderId(date) }
  })
  await LocalNotifications.cancel({ notifications }).catch(() => undefined)
}

function withReminderScheduleLock<T>(work: () => Promise<T>): Promise<T> {
  const previous = reminderScheduleTail
  let release: (() => void) | undefined
  reminderScheduleTail = new Promise<void>((resolve) => {
    release = resolve
  })
  return previous.then(work).finally(() => release?.())
}

/** Cancel every notification owned by the rolling learning-reminder window. */
export async function cancelLearningReminders(): Promise<void> {
  reminderScheduleGeneration += 1
  await withReminderScheduleLock(() => cancelRollingReminders())
}

export async function rescheduleLearningReminder(): Promise<boolean> {
  if (!isNativeRuntime()) return false

  const generation = ++reminderScheduleGeneration
  const { learningReminderEnabled, learningReminderTime } = usePreferencesStore.getState()
  return withReminderScheduleLock(async () => {
    await cancelRollingReminders()
    if (generation !== reminderScheduleGeneration) return false
    if (!learningReminderEnabled) return true

    const time = parseReminderTime(learningReminderTime)
    if (!time) return false
    if (!await ensurePermission()) return false
    if (generation !== reminderScheduleGeneration) return false

    const now = new Date()
    const notifications = []
    for (let offset = 0; offset < REMINDER_WINDOW_DAYS; offset++) {
      const at = scheduleDate(offset, time)
      if (at <= now) continue
      if (await hasStudyActivity(at)) continue
      notifications.push({
        id: reminderId(at),
        title: '今天还没练习英语',
        body: '来完成今日任务，保持表达手感。',
        sound: 'default',
        interruptionLevel: 'active',
        schedule: { at },
        extra: { route: '/today' },
      })
    }

    if (generation !== reminderScheduleGeneration || notifications.length === 0) return generation === reminderScheduleGeneration
    await LocalNotifications.schedule({ notifications })
    // schedule() is asynchronous. A switch may have invalidated this request
    // while the native bridge was writing it; remove that stale write before
    // releasing the ID range to the next request.
    if (generation !== reminderScheduleGeneration) {
      await cancelRollingReminders()
      return false
    }
    return true
  })
}

export async function cancelTodayLearningReminder() {
  if (!isNativeRuntime()) return
  await LocalNotifications.cancel({ notifications: [{ id: reminderId(new Date()) }] }).catch(() => undefined)
}

async function setNativeAppIconBadge(count: number): Promise<boolean> {
  if (!isNativeRuntime()) return false
  if (!await ensureBadgePermission()) return false
  await Badge.set({ count: Math.max(0, Math.floor(count)) })
  return true
}

let badgeRefreshGeneration = 0
let badgeRefreshTail: Promise<boolean> = Promise.resolve(false)

/** 唯一角标入口：复习优先，清零后才显示今日学习；串行写入防止旧请求覆盖。 */
export function refreshLearningBadgeFromTodayRun(): Promise<boolean> {
  const generation = ++badgeRefreshGeneration
  const refresh = badgeRefreshTail.catch(() => false).then(async () => {
    if (generation !== badgeRefreshGeneration) return false
    const { dailyPracticeRepository } = await import('@/lib/offline/daily-practice.repository')
    const reviewCount = await dailyPracticeRepository.getReviewDebtCount()
    let count = reviewCount
    if (reviewCount === 0) {
      // 只预览计划，不创建 run、不改变当前队列，也不触发嵌套角标刷新。
      const plan = await dailyPracticeRepository.buildTodayPlan(undefined, undefined, 'practice', { readOnly: true, scheduleOnly: true })
      const facts = await dailyPracticeRepository.getRunFacts(plan.runId)
      const attempted = new Set(facts?.attemptedItemIds ?? [])
      count = new Set(plan.scheduledItemIds.filter((id) => !attempted.has(id))).size
    }
    if (generation !== badgeRefreshGeneration) return false
    const next = Math.max(0, Math.floor(count))
    useLearningBadgeStore.getState().setCount(next)
    // iOS/Android app-icon badge only; desktop shows count on 今日任务 nav.
    if (!isNativeRuntime()) return true
    return setNativeAppIconBadge(next)
  })
  badgeRefreshTail = refresh
  return refresh
}

export async function scheduleLearningReminderTestNotification(delaySeconds = 5): Promise<LearningReminderTestResult> {
  const platform = Capacitor.getPlatform()
  if (!isNativeRuntime()) return { scheduled: false, platform }

  if (!LocalNotifications?.checkPermissions || !LocalNotifications?.schedule) {
    return { scheduled: false, platform, error: 'LocalNotifications plugin is not available' }
  }
  const before = await LocalNotifications.checkPermissions()
  const after = before.display === 'granted' ? before : await LocalNotifications.requestPermissions()
  if (after.display !== 'granted') {
    return {
      scheduled: false,
      platform,
      permissionBefore: before.display,
      permissionAfter: after.display,
    }
  }

  await registerLearningReminderActions()
  const at = new Date(Date.now() + Math.max(1, delaySeconds) * 1000)
  await LocalNotifications.schedule({
    notifications: [{
      id: REMINDER_ID_BASE - 1,
      title: '学习提醒测试',
      body: '本地通知可以正常使用。',
      sound: 'default',
      interruptionLevel: 'active',
      schedule: { at },
      extra: { route: '/today' },
    }],
  })
  const pending = await LocalNotifications.getPending().catch(() => null)
  const pendingIds = pending?.notifications?.map((item) => item.id) ?? []
  return {
    scheduled: true,
    platform,
    permissionBefore: before.display,
    permissionAfter: after.display,
    scheduledAt: at.toISOString(),
    pendingIds,
  }
}

export async function registerLearningReminderActions() {
  if (!isNativeRuntime() || actionListenerRegistered) return
  actionListenerRegistered = true
  await LocalNotifications.addListener('localNotificationActionPerformed', (event) => {
    const route = event.notification.extra?.route
    if (typeof route === 'string' && route.startsWith('/')) {
      window.location.hash = route
    }
  })
}
