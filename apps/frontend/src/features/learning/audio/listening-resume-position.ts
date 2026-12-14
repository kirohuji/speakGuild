/**
 * 听力学练「上次播放位置」本地记忆（按 topicId）。
 * 独立于练习会话 store：clearSession（退出播放器）不应丢失进度。
 */

const STORAGE_PREFIX = 'manyu-listening-resume:'
/** 距离结尾不足该值视为已听完，下次从头开始 */
const END_THRESHOLD_MS = 2000
/** 过短的进度没有恢复价值 */
const MIN_RESUME_MS = 1000

function storageKey(topicId: string) {
  return `${STORAGE_PREFIX}${topicId}`
}

export function readListeningResumePosition(topicId: string, totalDurationMs: number): number {
  try {
    const raw = window.localStorage.getItem(storageKey(topicId))
    const ms = raw == null ? 0 : Number(raw)
    if (!Number.isFinite(ms) || ms < MIN_RESUME_MS) return 0
    if (totalDurationMs > 0 && ms >= totalDurationMs - END_THRESHOLD_MS) return 0
    return Math.floor(ms)
  } catch {
    return 0
  }
}

export function saveListeningResumePosition(topicId: string, positionMs: number, totalDurationMs: number) {
  try {
    const finished = totalDurationMs > 0 && positionMs >= totalDurationMs - END_THRESHOLD_MS
    if (!Number.isFinite(positionMs) || positionMs < MIN_RESUME_MS || finished) {
      window.localStorage.removeItem(storageKey(topicId))
      return
    }
    window.localStorage.setItem(storageKey(topicId), String(Math.floor(positionMs)))
  } catch {
    // storage 不可用时静默降级为每次从头播放
  }
}

export function clearListeningResumePosition(topicId: string) {
  try {
    window.localStorage.removeItem(storageKey(topicId))
  } catch {
    // ignore
  }
}
