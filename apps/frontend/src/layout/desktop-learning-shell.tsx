import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { BookOpen, Library, ListChecks, ShoppingBag } from 'lucide-react'
import { cn } from '@/lib/cn'
import { LearningStatsRail } from '@/features/home/components/learning-stats-rail'
import {
  type DesktopLearningSection,
  desktopLearningHref,
} from '@/features/home/desktop-learning-section'
import { isElectron } from '@/lib/native/platform'
import { useLearningBadgeStore } from '@/stores/learning-badge.store'
import { Link } from 'react-router-dom'

const NAV_ITEMS: Array<{
  section: DesktopLearningSection
  labelKey: string
  icon: typeof ListChecks
}> = [
  { section: 'today', labelKey: 'nav.todayTask', icon: ListChecks },
  { section: 'learning', labelKey: 'nav.learningPlan', icon: BookOpen },
  { section: 'shop', labelKey: 'learning.shopTitle', icon: ShoppingBag },
  { section: 'expressions', labelKey: 'nav.myLibrary', icon: Library },
]

const DesktopAsideSlotContext = createContext<HTMLElement | null>(null)

const LEFT_WIDTH_KEY = 'manyu.electron.learning-nav-width'
/** First-open default ≈ 2/3 of the previous fixed 180px rail */
const LEFT_DEFAULT = 120
const LEFT_COLLAPSED = 64
const LEFT_MIN_EXPANDED = 112
const LEFT_MAX = 280
const LEFT_COLLAPSE_AT = 108
const RIGHT_FIXED = 360
/** Keep main usable while right rail stays fixed — left nav collapses first. */
const MAIN_MIN_WITH_EXPANDED_NAV = 560

function shouldForceCollapseNav(viewportWidth = typeof window === 'undefined' ? 1280 : window.innerWidth) {
  return viewportWidth < RIGHT_FIXED + MAIN_MIN_WITH_EXPANDED_NAV + LEFT_MIN_EXPANDED
}

/** 页面把右栏自定义内容（话题 / 知识点 / 本题准备）挂到壳上的 DOM 槽位 */
export function useDesktopAsideSlot() {
  return useContext(DesktopAsideSlotContext)
}

/** @deprecated 使用 useDesktopAsideSlot */
export function useDesktopTodayAsideSlot() {
  return useDesktopAsideSlot()
}

function readStoredLeftWidth(): number {
  try {
    const raw = localStorage.getItem(LEFT_WIDTH_KEY)
    const n = raw ? Number(raw) : LEFT_DEFAULT
    if (!Number.isFinite(n)) return LEFT_DEFAULT
    if (n <= LEFT_COLLAPSE_AT) return LEFT_COLLAPSED
    return Math.min(LEFT_MAX, Math.max(LEFT_MIN_EXPANDED, Math.round(n)))
  } catch {
    return LEFT_DEFAULT
  }
}

function persistLeftWidth(width: number) {
  try {
    localStorage.setItem(LEFT_WIDTH_KEY, String(width))
  } catch {
    // ignore quota / private mode
  }
}

export function DesktopLearningShell({
  section,
  asideMode,
  children,
}: {
  section: DesktopLearningSection
  /** stats=学习统计；slot=由页面 portal 自定义内容 */
  asideMode?: 'stats' | 'slot'
  children: ReactNode
}) {
  const { t } = useTranslation()
  const todayBadgeCount = useLearningBadgeStore((s) => s.count)
  const [asideEl, setAsideEl] = useState<HTMLElement | null>(null)
  const useSlot = asideMode === 'slot'
  const electronShell = isElectron()
  const [userLeftWidth, setUserLeftWidth] = useState(() => (electronShell ? readStoredLeftWidth() : LEFT_DEFAULT))
  const [forceCollapsed, setForceCollapsed] = useState(() => (
    electronShell ? shouldForceCollapseNav() : false
  ))
  const dragRef = useRef<{ startX: number; startWidth: number } | null>(null)
  const leftWidth = electronShell && forceCollapsed ? LEFT_COLLAPSED : userLeftWidth
  const collapsed = electronShell && leftWidth <= LEFT_COLLAPSED

  const onDragStart = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    if (!electronShell || forceCollapsed) return
    event.preventDefault()
    dragRef.current = { startX: event.clientX, startWidth: userLeftWidth }
    event.currentTarget.setPointerCapture(event.pointerId)
  }, [electronShell, forceCollapsed, userLeftWidth])

  const onDragMove = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current
    if (!drag) return
    const next = drag.startWidth + (event.clientX - drag.startX)
    if (next <= LEFT_COLLAPSE_AT) {
      setUserLeftWidth(LEFT_COLLAPSED)
      return
    }
    setUserLeftWidth(Math.min(LEFT_MAX, Math.max(LEFT_MIN_EXPANDED, Math.round(next))))
  }, [])

  const onDragEnd = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current) return
    dragRef.current = null
    try {
      event.currentTarget.releasePointerCapture(event.pointerId)
    } catch {
      // already released
    }
  }, [])

  useEffect(() => {
    if (!electronShell) return
    const sync = () => setForceCollapsed(shouldForceCollapseNav())
    sync()
    window.addEventListener('resize', sync)
    return () => window.removeEventListener('resize', sync)
  }, [electronShell])

  useEffect(() => {
    if (!electronShell) return
    persistLeftWidth(userLeftWidth)
  }, [electronShell, userLeftWidth])

  return (
    <DesktopAsideSlotContext.Provider value={useSlot ? asideEl : null}>
      <div className="flex h-[calc(100dvh-3.5rem)] w-full min-h-0 justify-center">
        <div className="flex h-full w-full min-h-0 max-w-[1480px]">
          <aside
            className={cn(
              'relative flex shrink-0 flex-col border-r border-border/50 bg-transparent',
              !electronShell && 'w-[180px]',
            )}
            style={electronShell ? { width: leftWidth } : undefined}
          >
            <nav className="flex flex-1 flex-col gap-0.5 px-1.5 py-4">
              {NAV_ITEMS.map(({ section: itemSection, labelKey, icon: Icon }) => {
                const active = section === itemSection
                const showTodayBadge = itemSection === 'today' && todayBadgeCount > 0
                const badgeLabel = todayBadgeCount > 99 ? '99+' : String(todayBadgeCount)
                return (
                  <Link
                    key={itemSection}
                    to={desktopLearningHref(itemSection)}
                    title={collapsed ? t(labelKey) : undefined}
                    className={cn(
                      'relative flex items-center gap-2 py-2.5 text-[15px] font-medium transition-colors',
                      collapsed ? 'justify-center px-1.5' : 'px-2.5',
                      active
                        ? 'bg-background/54 text-foreground'
                        : 'text-muted-foreground hover:bg-muted/40 hover:text-foreground',
                    )}
                  >
                    {collapsed ? (
                      <span className="relative inline-flex shrink-0">
                        <Icon
                          className={cn('size-5', active && 'stroke-[2.35] text-primary')}
                        />
                        {showTodayBadge && (
                          <span className="absolute -right-1.5 -top-1.5 z-20 flex h-4 min-w-4 items-center justify-center rounded-full bg-destructive px-1 text-[10px] font-semibold leading-none text-destructive-foreground">
                            {badgeLabel}
                          </span>
                        )}
                      </span>
                    ) : (
                      <>
                        <Icon
                          className={cn('size-5 shrink-0', active && 'stroke-[2.35] text-primary')}
                        />
                        <span className="relative z-20 inline-flex min-w-0 max-w-full">
                          <span className="truncate">{t(labelKey)}</span>
                          {showTodayBadge && (
                            <span className="absolute right-0 top-0 z-20 flex h-4 min-w-4 -translate-y-1/2 translate-x-1/2 items-center justify-center rounded-full bg-destructive px-1 text-[10px] font-semibold leading-none text-destructive-foreground">
                              {badgeLabel}
                            </span>
                          )}
                        </span>
                      </>
                    )}
                  </Link>
                )
              })}
            </nav>

            {electronShell && !forceCollapsed && (
              <div
                role="separator"
                aria-orientation="vertical"
                aria-label={t('nav.resizeSidebar', { defaultValue: '调整侧栏宽度' })}
                onPointerDown={onDragStart}
                onPointerMove={onDragMove}
                onPointerUp={onDragEnd}
                onPointerCancel={onDragEnd}
                onDoubleClick={() => {
                  setUserLeftWidth((w) => (w <= LEFT_COLLAPSED ? LEFT_DEFAULT : LEFT_COLLAPSED))
                }}
                className="absolute inset-y-0 -right-1 z-10 w-2 cursor-col-resize touch-none"
              >
                <span className="absolute inset-y-3 left-1/2 w-px -translate-x-1/2 bg-border/70" />
              </div>
            )}
          </aside>

          <main
            className={cn(
              'flex min-h-0 min-w-0 flex-col overflow-hidden px-5 py-5',
              electronShell ? 'flex-1' : 'flex-[1.618]',
            )}
          >
            <div className="mx-auto flex h-full min-h-0 w-full max-w-[52rem] flex-col">{children}</div>
          </main>

          <aside
            className={cn(
              'flex min-h-0 flex-col border-l border-border/50 bg-transparent',
              electronShell ? 'w-[360px] shrink-0' : 'min-w-0 flex-1',
            )}
            style={electronShell ? { width: RIGHT_FIXED } : undefined}
          >
            {useSlot ? (
              <div
                ref={setAsideEl}
                className="flex min-h-0 flex-1 flex-col overflow-hidden"
              />
            ) : (
              <LearningStatsRail />
            )}
          </aside>
        </div>
      </div>
    </DesktopAsideSlotContext.Provider>
  )
}
