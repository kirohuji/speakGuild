import React, { lazy, Suspense } from 'react'
import { useTranslation } from 'react-i18next'
import { Outlet, useLocation, useNavigationType } from 'react-router-dom'
import { Bell, Loader2, WifiOff, Wrench } from 'lucide-react'
import { Header } from './header'
import { AdminHomeLink } from './admin-home-link'
import { Footer } from './footer'
import { BottomNav } from './bottom-nav'
import { AppUpdateDialog } from '@/components/common/app-update-dialog'
import { useAuth } from '@/providers/auth-provider'
import { UserAvatar } from '@/components/common/user-avatar'
import { Drawer, DrawerContent, DrawerHeader, DrawerTitle } from '@/components/ui/drawer'
import { useNotificationStore } from '@/features/notification/store'
const ProfilePage = lazy(() =>
  import('@/features/profile/pages/profile-page').then((m) => ({ default: m.ProfilePage })),
)
const NotificationListPage = lazy(() =>
  import('@/features/notification/pages/notification-list-page').then((m) => ({ default: m.NotificationListPage })),
)
import { useUserStore } from '@/stores/user.store'
import { useLayoutStore } from '@/stores/layout.store'
import { useOfflineSyncStore } from '@/stores/offline-sync.store'
import { useAppUpdateStore } from '@/stores/app-update.store'
import { cn } from '@/lib/cn'
import { useIsMobile } from '@/hooks/use-mobile'
import { isDevHost } from '@/lib/dev-host'
import { isWeb } from '@/lib/native/platform'
import { useOnlineStatus } from '@/hooks/use-online-status'
import { ImmersiveSessionHost } from '@/features/learning/components/immersive-player/immersive-session-host'
import { ListeningPracticeSessionHost } from '@/features/learning/audio/listening-practice-session-host'
import { WordSearchDrawer } from '@/components/common/word-search-drawer'

const ROUTE_SCROLL_POSITIONS_KEY = 'manyu:route-scroll-positions:v1'

function readRouteScrollPositions(): Record<string, number> {
  if (typeof window === 'undefined') return {}
  try {
    const parsed = JSON.parse(window.sessionStorage.getItem(ROUTE_SCROLL_POSITIONS_KEY) ?? '{}')
    if (!parsed || typeof parsed !== 'object') return {}
    return Object.fromEntries(
      Object.entries(parsed).filter((entry): entry is [string, number] => typeof entry[1] === 'number' && entry[1] >= 0),
    )
  } catch {
    return {}
  }
}

export function RootLayout() {
  const { t } = useTranslation()
  const location = useLocation()
  const { pathname } = location
  const navigationType = useNavigationType()
  const { session } = useAuth()
  const immersiveMode = useLayoutStore((s) => s.immersiveMode)
  const bottomNavVisible = useLayoutStore((s) => s.bottomNavVisible)
  const restoreProgress = useOfflineSyncStore((s) => s.restoreProgress)
  const isMobile = useIsMobile()
  const isAuthPage = pathname === '/auth/login' || pathname === '/auth/register'
  // 移动端 `/` 仍是沉浸首页；桌面 `/` 是学习壳，按普通内容页处理
  const isHomePage = pathname === '/' && isMobile
  const isDesktopLearningShell = !isMobile && (
    pathname === '/'
    || pathname.startsWith('/learning/units/')
    || pathname.startsWith('/learning/writing/')
    || pathname.startsWith('/learning/reading/')
    || pathname.startsWith('/learning/listening/')
    || pathname.startsWith('/practice/session/')
    || /^\/expressions\/[^/]+$/.test(pathname)
  )
  const isLearningSubPage =
    pathname.startsWith('/learning/units/') ||
    pathname.startsWith('/learning/writing/') ||
    pathname.startsWith('/learning/reading/') ||
    pathname.startsWith('/learning/listening/') ||
    pathname.startsWith('/practice/session/') ||
    pathname.startsWith('/scripts/packages/') ||
    pathname.startsWith('/scripts/player/') ||
    pathname.startsWith('/scripts/nqtr/')
  const isExpressionNotebookDetail = /^\/expressions\/[^/]+$/.test(pathname)
  const isLoggedIn = !!session
  const showBottomNav = bottomNavVisible && !immersiveMode && !isLearningSubPage
  const showMobileAvatar = isLoggedIn && isHomePage && !immersiveMode
  const [profileDrawerOpen, setProfileDrawerOpen] = React.useState(false)
  const [notificationDrawerOpen, setNotificationDrawerOpen] = React.useState(false)
  const mainRef = React.useRef<HTMLElement>(null)
  const prevPathnameRef = React.useRef(pathname)
  const scrollPositionsRef = React.useRef<Record<string, number>>(readRouteScrollPositions())
  const [scrollLocationKey, setScrollLocationKey] = React.useState(location.key)
  const [isRestoringScroll, setIsRestoringScroll] = React.useState(false)

  // Hide the outgoing paint at scrollTop=0 until the saved offset sticks.
  // State is adjusted during render so the first frame of a POP already starts
  // invisible — waiting for useLayoutEffect would still flash the top briefly.
  if (location.key !== scrollLocationKey) {
    setScrollLocationKey(location.key)
    const targetTop =
      navigationType === 'POP' ? scrollPositionsRef.current[location.key] : undefined
    setIsRestoringScroll(typeof targetTop === 'number' && targetTop > 0)
  }

  // Mobile uses this <main> as its scroll container, rather than window. The
  // browser therefore cannot restore its offset when returning from a session
  // route (the short session page also clamps the container back to zero).
  React.useEffect(() => {
    const container = mainRef.current
    if (!container) return
    const savePosition = () => {
      const maxTop = Math.max(0, container.scrollHeight - container.clientHeight)
      scrollPositionsRef.current[location.key] = Math.min(maxTop, Math.max(0, container.scrollTop))
    }
    container.addEventListener('scroll', savePosition, { passive: true })
    return () => {
      container.removeEventListener('scroll', savePosition)
      try {
        window.sessionStorage.setItem(ROUTE_SCROLL_POSITIONS_KEY, JSON.stringify(scrollPositionsRef.current))
      } catch {
        // Scroll restoration is a progressive enhancement; storage failures
        // must not affect navigation.
      }
    }
  }, [location.key])

  React.useLayoutEffect(() => {
    // Only restore browser-history returns. Fresh navigation should begin at
    // the top, while Back returns the learner to the topic they just opened.
    const container = mainRef.current
    const pathnameChanged = prevPathnameRef.current !== pathname
    prevPathnameRef.current = pathname
    if (navigationType !== 'POP') {
      setIsRestoringScroll(false)
      if (pathnameChanged && container && container.scrollTop !== 0) {
        container.scrollTop = 0
        // Cancel residual iOS momentum scroll so the next route starts steady at top.
        const prevOverflowY = container.style.overflowY
        container.style.overflowY = 'hidden'
        void container.offsetHeight
        container.style.overflowY = prevOverflowY
      }
      return
    }
    const targetTop = scrollPositionsRef.current[location.key]
    if (!container || !targetTop) {
      setIsRestoringScroll(false)
      return
    }

    let timer: number | undefined
    let attempts = 0
    let stableChecks = 0
    let lastScrollHeight = -1
    let cancelled = false
    const finishRestore = () => {
      cancelled = true
      if (timer !== undefined) window.clearTimeout(timer)
      setIsRestoringScroll(false)
    }
    const cancelRestore = () => {
      finishRestore()
    }
    const restore = () => {
      if (cancelled) return
      const currentHeight = container.scrollHeight
      container.scrollTop = targetTop
      if (currentHeight === lastScrollHeight) {
        stableChecks++
      } else {
        lastScrollHeight = currentHeight
        stableChecks = 0
      }
      // The unit detail can render asynchronously. Stop retrying once the
      // offset sticks (allowing subpixel rounding), layout height stabilizes,
      // or a short cap passes — so a shorter page never stays invisible for 2s.
      if (Math.abs(container.scrollTop - targetTop) < 2 || stableChecks >= 3 || attempts++ >= 16) {
        finishRestore()
        return
      }
      timer = window.setTimeout(restore, 50)
    }
    container.addEventListener('touchstart', cancelRestore, { passive: true, once: true })
    container.addEventListener('wheel', cancelRestore, { passive: true, once: true })
    // Apply immediately in this layout pass so reveal happens after the offset
    // is already correct whenever content height is already available.
    restore()
    return () => {
      cancelled = true
      if (timer !== undefined) window.clearTimeout(timer)
      container.removeEventListener('touchstart', cancelRestore)
      container.removeEventListener('wheel', cancelRestore)
    }
  }, [location.key, navigationType, pathname])

  return (
    <div
      className={cn(
        'flex flex-col bg-background text-foreground',
        isMobile ? 'h-dvh overflow-hidden' : 'min-h-screen overflow-visible',
        !isHomePage && !immersiveMode && 'app-surface',
      )}
    >
      {!isAuthPage && (
        <>
          {/* Frosted glass top bar for safe area */}
          {isMobile && <div className="fixed inset-x-0 top-0 z-30 h-[env(safe-area-inset-top,0px)] bg-background/70 backdrop-blur-xl" />}
          {!isMobile && !immersiveMode && <Header />}
        </>
      )}
      {!isAuthPage && isMobile && showMobileAvatar && (
        <MobileTopBar
          onNotificationOpen={() => setNotificationDrawerOpen(true)}
          onProfileOpen={() => setProfileDrawerOpen(true)}
        />
      )}
      {/* 仅冷启动 zip 快照（大数据量）时展示；普通登录增量同步不打扰 */}
      {!isAuthPage && restoreProgress?.phase === 'snapshot' && (
        <div className="pointer-events-none fixed inset-x-0 top-[calc(env(safe-area-inset-top,0px)+0.5rem)] z-40 flex justify-center px-4">
          <div className="pointer-events-auto flex max-w-md items-center gap-2 rounded-full bg-background/90 px-3 py-1.5 text-xs text-foreground shadow-sm backdrop-blur-xl">
            <Loader2 className="size-3.5 shrink-0 animate-spin text-primary" />
            <span className="min-w-0 truncate">
              {restoreProgress.message || '正在同步数据'}
            </span>
          </div>
        </div>
      )}
      <main ref={mainRef} className={cn('min-h-0 flex-1 pt-0', isMobile ? (isExpressionNotebookDetail ? 'overflow-hidden' : 'overflow-y-auto overscroll-contain') : 'overflow-visible', `${
        immersiveMode
          ? 'pb-0'
          : isAuthPage || !isLoggedIn
            ? 'pb-0'
            : isHomePage
              ? isMobile ? 'pt-0 pb-0' : 'pt-14 pb-0'
              : showBottomNav
                ? isMobile ? 'pt-[env(safe-area-inset-top,0px)] pb-[calc(5rem+env(safe-area-inset-bottom,0px))]' : 'pt-14 pb-0'
                : isMobile ? 'pt-[env(safe-area-inset-top,0px)] pb-0' : 'pt-14 pb-0'
      }`)}>
        <div
          className={cn(
            isAuthPage || isHomePage || isDesktopLearningShell || immersiveMode
              ? 'h-full max-w-none px-0 py-0'
              : cn('mx-auto max-w-[1480px]', isMobile ? 'h-full min-h-0 px-0' : 'px-4 py-6'),
            // Keep layout (and scrollHeight) intact while restoring; only hide the
            // wrong-offset paint so the learner never sees a jump from the top.
            isRestoringScroll && 'invisible pointer-events-none',
          )}
          aria-busy={isRestoringScroll || undefined}
        >
          <Outlet />
        </div>
      </main>
      {!isAuthPage && !isMobile && !immersiveMode && !isDesktopLearningShell && <Footer />}
      {!isAuthPage && showBottomNav && <BottomNav />}
      {!isAuthPage && <AppUpdateDialog />}
      {!isAuthPage && <ImmersiveSessionHost />}
      {!isAuthPage && <ListeningPracticeSessionHost />}
      {!isAuthPage && <WordSearchDrawer />}
      <Drawer open={profileDrawerOpen} onOpenChange={setProfileDrawerOpen}>
        <DrawerContent data-profile-drawer className="flex h-[88svh] flex-col rounded-t-[28px] bg-background app-surface">
          <DrawerHeader className="shrink-0 px-4 pb-1 pt-2 text-left">
            <DrawerTitle className="sr-only">{t('nav.profile')}</DrawerTitle>
          </DrawerHeader>
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-[calc(1rem+env(safe-area-inset-bottom,0px))]">
            {profileDrawerOpen && (
              <Suspense fallback={<div className="flex justify-center py-16"><Loader2 className="size-5 animate-spin text-muted-foreground" /></div>}>
                <ProfilePage />
              </Suspense>
            )}
          </div>
        </DrawerContent>
      </Drawer>
      <Drawer open={notificationDrawerOpen} onOpenChange={setNotificationDrawerOpen}>
        <DrawerContent className="flex h-[88svh] flex-col rounded-t-[28px] bg-background/98 app-surface">
          <DrawerHeader className="shrink-0 px-5 pb-3 pt-2 text-left">
            <DrawerTitle className="text-[17px] font-semibold tracking-tight">{t('notification.title')}</DrawerTitle>
          </DrawerHeader>
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-[calc(1.25rem+env(safe-area-inset-bottom,0px))]">
            {notificationDrawerOpen && (
              <Suspense fallback={<div className="flex justify-center py-16"><Loader2 className="size-5 animate-spin text-muted-foreground" /></div>}>
                <NotificationListPage compact />
              </Suspense>
            )}
          </div>
        </DrawerContent>
      </Drawer>
    </div>
  )
}

function MobileTopBar({
  onNotificationOpen,
  onProfileOpen,
}: {
  onNotificationOpen: () => void
  onProfileOpen: () => void
}) {
  const { t } = useTranslation()
  const { pathname } = useLocation()
  const { session } = useAuth()
  const unreadCount = useNotificationStore((s) => s.unreadCount)
  const ensureUserLoaded = useUserStore((s) => s.ensureLoaded)
  const isSyncing = useOfflineSyncStore((s) => s.isSyncing)
  const updateStatus = useAppUpdateStore((s) => s.status)
  const updateDialogOpen = useAppUpdateStore((s) => s.dialogOpen)
  const updateVersion = useAppUpdateStore((s) => s.version)
  const updateShouldNotify = useAppUpdateStore((s) => s.shouldNotify)
  const updateIsMandatory = useAppUpdateStore((s) => s.isMandatory)
  const openUpdateDialog = useAppUpdateStore((s) => s.openDialog)
  const isOnline = useOnlineStatus()
  const user = session?.user
  const profileActive = pathname.startsWith('/profile') || pathname.startsWith('/account')
  const showBackgroundUpdate =
    updateStatus === 'downloading' &&
    !updateDialogOpen &&
    Boolean(updateVersion) &&
    (updateShouldNotify || updateIsMandatory)

  React.useEffect(() => {
    if (user?.id) {
      void ensureUserLoaded(user.id)
    }
  }, [ensureUserLoaded, user?.id])

  return (
    <header className="fixed right-4 top-[calc(0.75rem+env(safe-area-inset-top,0px))] z-40 flex items-center gap-1 rounded-full bg-background/36 p-1 backdrop-blur-2xl">
      {showBackgroundUpdate && (
        <button
          type="button"
          onClick={openUpdateDialog}
          aria-label={t('settings.downloading2')}
          className="relative flex size-9 items-center justify-center rounded-full text-primary transition-colors hover:bg-background/45 hover:text-primary"
        >
          <Loader2 className="size-[18px] animate-spin" />
        </button>
      )}
      <button
        type="button"
        onClick={onNotificationOpen}
        aria-label={t('notification.title')}
        className="relative flex size-9 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-background/45 hover:text-foreground"
      >
        <Bell className="size-[18px]" />
        {unreadCount > 0 && (
          <span className="absolute right-0.5 top-0.5 size-2 rounded-full bg-destructive ring-2 ring-background" />
        )}
      </button>
      {isWeb() && user?.role === 'admin' && pathname === '/' && (
        <AdminHomeLink className="size-10" />
      )}
      <button
        type="button"
        onClick={onProfileOpen}
        aria-label={t('nav.profile')}
        className={cn(
          'relative block rounded-full p-0.5 transition-colors',
          profileActive ? 'bg-background/45' : 'hover:bg-background/45',
        )}
      >
        <UserAvatar className="size-8" fallbackClassName="bg-muted text-xs font-semibold text-foreground" />
        {isSyncing && (
          <span className="absolute -right-0.5 -top-0.5 flex size-4 items-center justify-center rounded-full bg-background shadow-sm ring-1 ring-border">
            <Loader2 className="size-3 animate-spin text-primary" />
          </span>
        )}
        {isDevHost && (
          <span
            className="absolute bottom-0 left-0 flex size-4 items-center justify-center rounded-full bg-amber-500 text-white shadow-sm ring-1 ring-amber-600"
            title={t('common.devHostMode')}
          >
            <Wrench className="size-2.5" />
          </span>
        )}
        {!isOnline && (
          <span
            className="absolute bottom-0 left-0 flex size-4 items-center justify-center rounded-full bg-muted-foreground/70 text-background shadow-sm ring-1 ring-border"
            title={t('common.offline')}
          >
            <WifiOff className="size-2.5" />
          </span>
        )}
      </button>
    </header>
  )
}
