import { lazy, Suspense, useEffect } from 'react'
import { HashRouter, Navigate, Routes, Route, useLocation } from 'react-router-dom'
import { HelmetProvider } from 'react-helmet-async'
import { Toaster } from 'sonner'
import { ThemeProvider } from '@/providers/theme-provider'
import { NativeBridgeProvider } from '@/lib/native'
import { isWeb, isCapacitorMobile, isElectron } from '@/lib/native/platform'
import { KeyboardProvider } from '@/providers/keyboard-provider'
import { AuthProvider } from '@/providers/auth-provider'
import { StartupWarmupProvider } from '@/providers/startup-warmup-provider'
import { ThemePresetProvider } from '@/providers/theme-preset-provider'
import { AuthRouteGate } from '@/providers/auth-route-guard'
import { OnboardingProvider } from '@/providers/onboarding-provider'
import { MobileGestureProvider } from '@/providers/mobile-gesture-provider'
import { AndroidBackButtonHandler } from '@/providers/android-back-button'
import { RootLayout } from '@/layout/root-layout'
import { AlipayReturn } from '@/features/membership/components/alipay-return'
import { ErrorBoundary } from '@/components/common/error-boundary'
import { CellularDownloadConfirmDialog } from '@/components/common/cellular-download-confirm-dialog'
import { BgmRouteSuppressor } from '@/components/common/bgm-route-suppressor'
import { installMediaPlaybackTracking, stopTransientMediaPlayback } from '@/lib/media-playback-lifecycle'
import { ScriptVideoTaskMonitor } from '@/features/scripts/components/script-video-task-monitor'
import { LearningAudioSessionBridge } from '@/features/learning/audio/learning-audio-session-bridge'
import { nativeLearningAudioDevEnabled } from '@/features/learning/audio/config'
// ── 首屏必需：静态导入 ──
import { EnglishHomePage } from '@/features/home/pages/english-home-page'
import { DesktopLegacyLearningRedirect } from '@/features/home/components/desktop-section-redirect'
import { LearningPlanPage } from '@/features/learning/pages/learning-plan-page'
import { TodayTaskPage } from '@/features/learning/pages/today-task-page'
import { LearningUnitPage } from '@/features/learning/pages/learning-unit-page'
import { AccountPage } from '@/features/account/pages/account-page'
import { NotificationDetailPage } from '@/features/notification/pages/notification-detail-page'
import { FeedbackPage } from '@/features/feedback/pages/feedback-page'
import { LoginPage } from '@/features/auth/pages/login-page'
import { RegisterPage } from '@/features/auth/pages/register-page'
import { ForgotPasswordPage } from '@/features/auth/pages/forgot-password-page'

// ── 非首屏页面：懒加载 ──
const AdminRoutes = lazy(() => import('@/routes/admin-routes'))
const ProfilePage = lazy(() => import('@/features/profile/pages/profile-page').then(m => ({ default: m.ProfilePage })))
const MemberPage = lazy(() => import('@/features/membership/pages/member-page').then(m => ({ default: m.MemberPage })))
const NotificationListPage = lazy(() => import('@/features/notification/pages/notification-list-page').then(m => ({ default: m.NotificationListPage })))
const PracticeSessionPage = lazy(() => import('@/features/practice/pages/practice-session-page').then(m => ({ default: m.PracticeSessionPage })))
const WritingSessionPage = lazy(() => import('@/features/learning/pages/writing-session-page').then(m => ({ default: m.WritingSessionPage })))
const ReadingSessionPage = lazy(() => import('@/features/learning/pages/reading-session-page').then(m => ({ default: m.ReadingSessionPage })))
const ListeningSessionPage = lazy(() => import('@/features/learning/pages/listening-session-page').then(m => ({ default: m.ListeningSessionPage })))
const LearningReaderPage = lazy(() => import('@/features/learning/pages/learning-reader-page').then(m => ({ default: m.LearningReaderPage })))
const ExpressionLibraryPage = lazy(() => import('@/features/expression/pages/expression-library-page').then(m => ({ default: m.ExpressionLibraryPage })))
const LearningNotebooksPage = lazy(() => import('@/features/expression/pages/learning-notebooks-page').then(m => ({ default: m.LearningNotebooksPage })))
const AchievementHallPage = lazy(() => import('@/features/achievement/pages/achievement-hall-page').then(m => ({ default: m.AchievementHallPage })))
const LeaderboardPage = lazy(() => import('@/features/leaderboard/pages/leaderboard-page').then(m => ({ default: m.LeaderboardPage })))
const InvitePage = lazy(() => import('@/features/referral/pages/invite-page').then(m => ({ default: m.InvitePage })))
const PortalPage = lazy(() => import('@/features/portal/pages/portal-page').then(m => ({ default: m.PortalPage })))
const CompanyPage = lazy(() => import('@/features/company/pages/company-page').then(m => ({ default: m.CompanyPage })))
const MarketingPage = lazy(() => import('@/features/system/pages/marketing-page').then(m => ({ default: m.MarketingPage })))
const SupportPage = lazy(() => import('@/features/system/pages/support-page').then(m => ({ default: m.SupportPage })))
const TestflightPage = lazy(() => import('@/features/system/pages/testflight-page').then(m => ({ default: m.TestflightPage })))
const SystemTermsPage = lazy(() => import('@/features/system/pages/system-terms-page').then(m => ({ default: m.SystemTermsPage })))
const SystemPrivacyPage = lazy(() => import('@/features/system/pages/system-privacy-page').then(m => ({ default: m.SystemPrivacyPage })))
const SystemChildrenPrivacyPage = lazy(() => import('@/features/system/pages/system-children-page').then(m => ({ default: m.SystemChildrenPrivacyPage })))
const SystemPermissionsPage = lazy(() => import('@/features/system/pages/system-permissions-page').then(m => ({ default: m.SystemPermissionsPage })))
const SystemSdkListPage = lazy(() => import('@/features/system/pages/system-sdk-list-page').then(m => ({ default: m.SystemSdkListPage })))
const SystemCollectInfoPage = lazy(() => import('@/features/system/pages/system-collect-info-page').then(m => ({ default: m.SystemCollectInfoPage })))
const SystemContactPage = lazy(() => import('@/features/system/pages/system-contact-page').then(m => ({ default: m.SystemContactPage })))
const SystemPrivacyConcisePage = lazy(() => import('@/features/system/pages/system-privacy-concise-page').then(m => ({ default: m.SystemPrivacyConcisePage })))
const SystemIcpPage = lazy(() => import('@/features/system/pages/system-icp-page').then(m => ({ default: m.SystemIcpPage })))
const ScriptCenterPage = lazy(() => import('@/features/scripts/pages/script-center-page').then(m => ({ default: m.ScriptCenterPage })))
const ScriptPackagePage = lazy(() => import('@/features/scripts/pages/script-package-page').then(m => ({ default: m.ScriptPackagePage })))
const ScriptEpisodePage = lazy(() => import('@/features/scripts/pages/script-episode-page').then(m => ({ default: m.ScriptEpisodePage })))
const ScriptPlayerPage = lazy(() => import('@/features/scripts/pages/script-player-page').then(m => ({ default: m.ScriptPlayerPage })))
const NqtrPlayPage = lazy(() => import('@/features/nqtr/pages/nqtr-play-page').then(m => ({ default: m.NqtrPlayPage })))
const ImmersivePlayerRedirect = lazy(() => import('@/features/learning/audio/immersive-player-redirect').then(m => ({ default: m.ImmersivePlayerRedirect })))
const LearningAudioDevPage = lazy(() => import('@/features/learning/audio/learning-audio-dev-page').then(m => ({ default: m.LearningAudioDevPage })))

function PageLoader() {
  return <div className="flex min-h-[100dvh] items-center justify-center bg-background text-sm text-muted-foreground">Loading...</div>
}

/** Stops transient voice, TTS, and recording playback on route/app lifecycle changes. */
function MediaPlaybackLifecycle() {
  const location = useLocation()

  useEffect(() => {
    installMediaPlaybackTracking()
    const stopWhenHidden = () => {
      if (document.visibilityState === 'hidden') stopTransientMediaPlayback()
    }
    document.addEventListener('visibilitychange', stopWhenHidden)
    window.addEventListener('pagehide', stopTransientMediaPlayback)
    return () => {
      document.removeEventListener('visibilitychange', stopWhenHidden)
      window.removeEventListener('pagehide', stopTransientMediaPlayback)
    }
  }, [])

  useEffect(() => {
    stopTransientMediaPlayback()
  }, [location.key])

  return null
}

function LearningClientProviders({ children }: { children: React.ReactNode }) {
  const location = useLocation()
  if (location.pathname.startsWith('/admin')) return <>{children}</>
  return (
    <StartupWarmupProvider>
      <MobileGestureProvider>
        <OnboardingProvider>
          <ScriptVideoTaskMonitor />
          {children}
        </OnboardingProvider>
      </MobileGestureProvider>
    </StartupWarmupProvider>
  )
}

export default function App() {
  return (
    <HelmetProvider>
      <ThemeProvider attribute="class" defaultTheme="system" enableSystem>
        <NativeBridgeProvider>
          <KeyboardProvider>
          <AuthProvider>
            <ThemePresetProvider>
            <HashRouter>
            <AndroidBackButtonHandler />
            <LearningAudioSessionBridge />
            <BgmRouteSuppressor />
            <MediaPlaybackLifecycle />
            <CellularDownloadConfirmDialog />
            <LearningClientProviders>
            <AuthRouteGate>
              <Suspense fallback={<PageLoader />}>
              <ErrorBoundary>
              <AlipayReturn />
              <Routes>
              {/* ── Web 独有：后台管理 — Capacitor 端不注册 ── */}
              {isWeb() && <Route path="/admin/*" element={<AdminRoutes />} />}

              {/* 用户端 — RootLayout */}
              <Route element={<RootLayout />}>
                {/* 首屏静态 */}
                <Route path="/" element={<EnglishHomePage />} />
                <Route path="/learning" element={<DesktopLegacyLearningRedirect><LearningPlanPage /></DesktopLegacyLearningRedirect>} />
                <Route path="/learning/units/:unitId" element={<LearningUnitPage />} />
                <Route path="/learning/units/:unitId/read" element={<LearningReaderPage />} />
                <Route path="/today" element={<DesktopLegacyLearningRedirect><TodayTaskPage /></DesktopLegacyLearningRedirect>} />
                <Route path="/scripts" element={<ScriptCenterPage />} />
                <Route path="/scripts/packages/:packageId" element={<ScriptPackagePage />} />
                <Route path="/scripts/packages/:packageId/episodes/:episodeId" element={<ScriptEpisodePage />} />
                <Route path="/scripts/player/:episodeId" element={<ScriptPlayerPage />} />
                <Route path="/scripts/nqtr/:packageId" element={<NqtrPlayPage />} />
                <Route path="/profile" element={<ProfilePage />} />
                <Route path="/account" element={isCapacitorMobile() || isElectron() ? <AccountPage /> : <Navigate to="/" replace />} />
                <Route path="/member" element={<MemberPage />} />
                <Route path="/notifications" element={<NotificationListPage />} />
                <Route path="/notifications/:id" element={<NotificationDetailPage />} />
                <Route path="/feedback" element={<FeedbackPage />} />

                {/* 重页面懒加载 */}
                <Route path="/practice/session/:topicId" element={<PracticeSessionPage />} />
                <Route path="/learning/writing/:topicId" element={<WritingSessionPage />} />
                <Route path="/learning/reading/:topicId" element={<ReadingSessionPage />} />
                <Route path="/learning/listening/:topicId" element={<ListeningSessionPage />} />
                <Route path="/learning/audio" element={<ImmersivePlayerRedirect />} />
                <Route path="/expressions" element={<DesktopLegacyLearningRedirect><LearningNotebooksPage /></DesktopLegacyLearningRedirect>} />
                <Route path="/expressions/:notebookId" element={<ExpressionLibraryPage />} />
                {nativeLearningAudioDevEnabled && <Route path="/dev/learning-audio" element={<LearningAudioDevPage />} />}
                <Route path="/growth" element={<AchievementHallPage />} />
                <Route path="/achievements" element={<AchievementHallPage />} />
                <Route path="/leaderboard" element={<LeaderboardPage />} />
                <Route path="/invite" element={<InvitePage />} />

                {/* 系统文档 — 懒加载 */}
                <Route path="/system/privacy-children" element={<SystemChildrenPrivacyPage />} />
                <Route path="/system/permissions" element={<SystemPermissionsPage />} />
                <Route path="/system/sdk-list" element={<SystemSdkListPage />} />
                <Route path="/system/collect-info" element={<SystemCollectInfoPage />} />
                <Route path="/system/privacy-concise" element={<SystemPrivacyConcisePage />} />
                <Route path="/system/icp" element={<SystemIcpPage />} />
                <Route path="/system/contact" element={<SystemContactPage />} />
                <Route path="/system/marketing" element={<MarketingPage />} />
              </Route>

              {/* ── Web 独有：PC/官网页 — Capacitor 端不注册 ── */}
              {isWeb() && <Route path="/portal" element={<PortalPage />} />}
              {isWeb() && <Route path="/company" element={<CompanyPage />} />}
              {isWeb() && <Route path="/marketing" element={<MarketingPage />} />}
              <Route path="/support" element={<SupportPage />} />
              <Route path="/testflight" element={<TestflightPage />} />
              {/* 隐私政策 / 服务条款 — 与 Marketing、Support 共用官网 Header */}
              <Route path="/system/privacy" element={<SystemPrivacyPage />} />
              <Route path="/system/terms" element={<SystemTermsPage />} />

              {/* 认证页 — 静态（登录是高频入口） */}
              <Route path="/auth/login" element={<LoginPage />} />
              <Route path="/auth/register" element={<RegisterPage />} />
              <Route path="/auth/forgot-password" element={<ForgotPasswordPage />} />
            </Routes>
            </ErrorBoundary>
            </Suspense>
          </AuthRouteGate>
          </LearningClientProviders>
        </HashRouter>
          <Toaster
            position="top-center"
            theme="system"
            visibleToasts={1}
            gap={8}
            offset="calc(0.75rem + var(--safe-area-inset-top))"
            toastOptions={{
              duration: 1000,
              unstyled: true,
              classNames: {
                toast: 'flex w-[calc(100vw-2rem)] max-w-sm items-center gap-2.5 rounded-2xl bg-background px-4 py-3 text-foreground',
                content: 'min-w-0 flex-1',
                icon: 'shrink-0 text-current',
                title: 'text-sm font-semibold text-foreground',
                description: 'text-xs text-muted-foreground',
                success: '',
                error: '',
                warning: '',
                info: 'text-foreground',
              },
            }}
          />
          </ThemePresetProvider>
      </AuthProvider>
      </KeyboardProvider>
      </NativeBridgeProvider>
    </ThemeProvider>
    </HelmetProvider>
  )
}
