import { showRequestError } from '@/lib/request-feedback'
import React, { useEffect, useState, useCallback, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import {
  Camera, Loader2, PencilLine, Mail, Phone, ExternalLink,
  KeyRound, ChevronRight, GraduationCap, Crown, CircleHelp, MessageSquare,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { MobileListSkeleton } from '@/components/common/mobile-page-loading'
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter,
} from '@/components/ui/dialog'
import { cn } from '@/lib/cn'
import { useAuth } from '@/providers/auth-provider'
import { useUserStore } from '@/stores/user.store'
import { NicknameEditDialog } from '@/features/profile/components/nickname-edit-dialog'
import { LearningAssessmentDialog, goalLabelMap, normalizeLearningGoals } from '@/features/profile/components/placement-assessment-dialog'
import { MobileFaqDrawer } from '@/features/profile/components/mobile-faq-drawer'
import { MembershipPurchaseDrawer } from '@/features/membership/components/membership-purchase-drawer'
import { FeedbackDialog } from '@/features/feedback/components/feedback-dialog'
import { UserAvatar } from '@/components/common/user-avatar'
import { useAccountBindingActions } from '@/features/account/use-account-binding-actions'
import { isCapacitorMobile, isIOS } from '@/lib/native'
import {
  changePassword,
  sendEmailOtp,
  verifyEmailOtp,
  sendBindPhoneOtp,
  bindPhoneNumber,
  requestEmailChange,
  confirmEmailChange,
  mapEmailChangeError,
} from '@/features/auth/api'
import { usePasswordStatus } from '@/features/auth/use-password-status'
import { useCountdown } from '@/hooks/use-countdown'

function WechatIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={cn('h-4 w-4', className)} fill="currentColor">
      <path d="M8.691 2.188C3.891 2.188 0 5.476 0 9.53c0 2.212 1.17 4.203 3.002 5.55a.59.59 0 01.213.665l-.39 1.48c-.019.07-.048.141-.048.213 0 .163.13.295.29.295a.326.326 0 00.167-.054l1.903-1.114a.864.864 0 01.717-.098 10.16 10.16 0 002.837.403c.276 0 .543-.027.811-.05-.857-2.578.157-4.972 1.932-6.446 1.703-1.415 3.883-1.98 5.853-1.838-.576-3.583-4.196-6.348-8.596-6.348zM5.785 5.991c.642 0 1.162.529 1.162 1.18a1.17 1.17 0 01-1.162 1.178A1.17 1.17 0 014.623 7.17c0-.651.52-1.18 1.162-1.18zm5.813 0c.642 0 1.162.529 1.162 1.18a1.17 1.17 0 01-1.162 1.178 1.17 1.17 0 01-1.162-1.178c0-.651.52-1.18 1.162-1.18zm5.34 2.867c-1.797-.052-3.746.512-5.28 1.786-1.72 1.428-2.687 3.72-1.78 6.22.942 2.453 3.666 4.229 6.884 4.229.826 0 1.622-.12 2.361-.336a.722.722 0 01.598.082l1.584.926a.272.272 0 00.14.045c.134 0 .24-.11.24-.245 0-.06-.023-.12-.038-.178l-.327-1.233a.49.49 0 01.177-.554C23.025 18.48 24 16.82 24 14.98c0-3.21-2.931-5.837-7.062-6.122zM14.033 13.5c.534 0 .967.44.967.982a.974.974 0 01-.967.983.974.974 0 01-.967-.983c0-.542.433-.982.967-.982zm4.835 0c.534 0 .967.44.967.982a.974.974 0 01-.967.983.974.974 0 01-.967-.983c0-.542.433-.982.967-.982z" />
    </svg>
  )
}

function AppleIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={cn('h-4 w-4', className)} fill="currentColor">
      <path d="M18.71 19.5c-.83 1.24-1.71 2.45-3.05 2.47-1.34.03-1.77-.79-3.29-.79-1.53 0-2 .77-3.27.82-1.31.05-2.3-1.32-3.14-2.53C4.25 17 2.94 12.45 4.7 9.39c.87-1.52 2.43-2.48 4.12-2.51 1.28-.02 2.5.87 3.29.87.78 0 2.26-1.07 3.8-.91.65.03 2.47.26 3.64 1.98-.09.06-2.17 1.28-2.15 3.81.03 3.02 2.65 4.03 2.68 4.04-.03.07-.42 1.44-1.38 2.83M13 3.5c.73-.83 1.94-1.46 2.94-1.5.13 1.17-.34 2.35-1.04 3.19-.69.85-1.83 1.51-2.95 1.42-.15-1.15.41-2.35 1.05-3.11z" />
    </svg>
  )
}

export function AccountTab({ desktop = false }: { desktop?: boolean }) {
  const { t } = useTranslation()
  const { session } = useAuth()
  const sessionUser = session?.user ?? null
  const profile = useUserStore((s) => s.profile)
  const linkedAccounts = useUserStore((s) => s.linkedAccounts)
  const hydrated = useUserStore((s) => s.hydrated)
  const loading = useUserStore((s) => s.loading)
  const avatarUploading = useUserStore((s) => s.avatarUploading)
  const linkingProvider = useUserStore((s) => s.linkingProvider)
  const unlinkingId = useUserStore((s) => s.unlinkingId)
  const ensureLoaded = useUserStore((s) => s.ensureLoaded)
  const refreshLinkedAccounts = useUserStore((s) => s.refreshLinkedAccounts)
  const patchCachedProfile = useUserStore((s) => s.patchProfile)
  const uploadAvatar = useUserStore((s) => s.uploadAvatar)
  const { handleLinkSocial, handleUnlink } = useAccountBindingActions()
  const [nicknameDialogOpen, setNicknameDialogOpen] = useState(false)
  const [isLoading, setIsLoading] = useState(!hydrated)
  const [sendingVerification, setSendingVerification] = useState(false)
  const [verificationSent, setVerificationSent] = useState(false)
  const [verificationDialogOpen, setVerificationDialogOpen] = useState(false)
  const [verificationOtp, setVerificationOtp] = useState('')
  const [verificationError, setVerificationError] = useState('')
  // 手机号绑定
  const [phoneBindOpen, setPhoneBindOpen] = useState(false)
  const [bindPhone, setBindPhone] = useState('')
  const [bindOtp, setBindOtp] = useState('')
  const [bindLoading, setBindLoading] = useState(false)
  const [bindError, setBindError] = useState('')
  const [bindOtpSent, setBindOtpSent] = useState(false)
  const [bindCountdown, startBindCountdown, resetBindCountdown] = useCountdown(60)
  const [passwordDialogOpen, setPasswordDialogOpen] = useState(false)
  const [currentPassword, setCurrentPassword] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [passwordLoading, setPasswordLoading] = useState(false)
  const [passwordError, setPasswordError] = useState('')
  const hasPassword = usePasswordStatus(passwordDialogOpen)
  // 修改邮箱
  const [emailDialogOpen, setEmailDialogOpen] = useState(false)
  const [newEmail, setNewEmail] = useState('')
  const [emailOtp, setEmailOtp] = useState('')
  const [emailOtpSent, setEmailOtpSent] = useState(false)
  const [emailLoading, setEmailLoading] = useState(false)
  const [emailError, setEmailError] = useState('')
  const [emailCountdown, startEmailCountdown, resetEmailCountdown] = useCountdown(60)
  const [assessmentOpen, setAssessmentOpen] = useState(false)
  const [memberOpen, setMemberOpen] = useState(false)
  const [faqOpen, setFaqOpen] = useState(false)
  const [feedbackOpen, setFeedbackOpen] = useState(false)
  const avatarInputRef = useRef<HTMLInputElement | null>(null)

  const loadData = useCallback(async () => {
    if (!hydrated) setIsLoading(true)
    await ensureLoaded(sessionUser?.id)
    setIsLoading(false)
  }, [hydrated, ensureLoaded, sessionUser?.id])

  useEffect(() => { void loadData() }, [loadData])
  useEffect(() => {
    if (hydrated && !loading) setIsLoading(false)
  }, [hydrated, loading])

  useEffect(() => {
    if (desktop || !isCapacitorMobile()) return
    const handleFocus = () => {
      void refreshLinkedAccounts()
    }
    window.addEventListener('focus', handleFocus)
    return () => window.removeEventListener('focus', handleFocus)
  }, [desktop, refreshLinkedAccounts])

  const onPickAvatar = () => avatarInputRef.current?.click()

  const onAvatarFileChange = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    if (!file) return
    event.currentTarget.value = ''
    if (!file.type.startsWith('image/')) {
      toast.error(t('profile.avatarHint'))
      return
    }
    if (file.size > 5 * 1024 * 1024) {
      toast.error(t('profile.avatarHint'))
      return
    }

    try {
      await uploadAvatar(file)
      toast.success(t('profile.avatarUpdated', { defaultValue: '头像已更新' }))
    } catch (error: any) {
      showRequestError(error, t('profile.auth.loadFailed'))
    }
  }

  const handleNicknameSaved = (name: string) => {
    patchCachedProfile({ name })
  }

  const wechatBound = linkedAccounts.some((a) => a.providerId === 'wechat')
  const appleBound = linkedAccounts.some((a) => a.providerId === 'apple')
  const wechatAccount = linkedAccounts.find((a) => a.providerId === 'wechat')
  const appleAccount = linkedAccounts.find((a) => a.providerId === 'apple')
  const showNativeSocialBinding = !desktop && isCapacitorMobile()

  const nickname = profile?.name || sessionUser?.name || t('profile.notBound')
  const phoneNumber = profile?.phoneNumber || sessionUser?.phoneNumber || null
  const normalizedBindPhone = bindPhone.replace(/\s+/g, '')
  const displayPhoneNumber = phoneNumber?.replace(/\s+/g, '') || null
  const email = profile?.email || sessionUser?.email || null
  const outputLevel = profile?.outputLevel || 'L1'
  const goalLabels = normalizeLearningGoals(profile?.learningGoals)
    .map((goal) => t(`profile.placement.goals.${goal}.label`, { defaultValue: goalLabelMap[goal] ?? goal }))
    .filter(Boolean)
  const goalSummary = goalLabels.length > 0
    ? `${outputLevel} · ${goalLabels.join(t('profile.placement.goalSeparator'))}`
    : t('profile.placement.homeSubtitle')

  const handleSendVerification = async () => {
    if (!email || sendingVerification || verificationSent) return
    setSendingVerification(true)
    setVerificationError('')
    try {
      await sendEmailOtp(email)
      setVerificationSent(true)
    } catch (error: any) {
      setVerificationError(error?.message || t('auth.sendFailed'))
    } finally {
      setSendingVerification(false)
    }
  }

  const handleVerifyEmail = async () => {
    if (!email || verificationOtp.length !== 6) {
      setVerificationError(t('auth.enterOtp'))
      return
    }

    setSendingVerification(true)
    setVerificationError('')
    try {
      await verifyEmailOtp(email, verificationOtp)
      // 后台刷新用户信息（避免 refreshSession 导致整个界面重建）
      void ensureLoaded(sessionUser?.id, { force: true })
      patchCachedProfile({ emailVerified: true })
      setVerificationDialogOpen(false)
      toast.success(t('profile.verified'))
    } catch (error: any) {
      setVerificationError(error?.response?.data?.message || error?.message || t('auth.invalidOtp'))
    } finally {
      setSendingVerification(false)
    }
  }

  const handleChangePassword = async () => {
    if (hasPassword === null) return
    if (hasPassword && !currentPassword) { setPasswordError(t('profile.auth.currentPasswordPlaceholder')); return }
    if (newPassword.length < 8) { setPasswordError(t('profile.auth.newPasswordPlaceholder')); return }
    if (newPassword !== confirmPassword) { setPasswordError(t('auth.passwordMismatch')); return }

    setPasswordLoading(true)
    setPasswordError('')
    try {
      await changePassword(hasPassword ? currentPassword : undefined, newPassword)
      setPasswordDialogOpen(false)
      toast.success(hasPassword ? t('auth.passwordChanged', { defaultValue: '密码修改成功' }) : t('auth.passwordSet'))
    } catch (error: any) {
      setPasswordError(error?.response?.data?.message || error?.message || t('account.changeFailed'))
    } finally {
      setPasswordLoading(false)
    }
  }

  const normalizedNewEmail = newEmail.trim().toLowerCase()

  const handleSendEmailChangeOtp = async () => {
    if (!normalizedNewEmail) {
      setEmailError(t('auth.enterEmail'))
      return
    }
    if (email && normalizedNewEmail === email.trim().toLowerCase()) {
      setEmailError(t('profile.emailSameAsCurrent'))
      return
    }
    setEmailLoading(true)
    setEmailError('')
    try {
      await requestEmailChange(normalizedNewEmail)
      setEmailOtpSent(true)
      startEmailCountdown()
      toast.success(t('auth.otpSent'))
    } catch (error: any) {
      setEmailError(mapEmailChangeError(error?.message, t))
    } finally {
      setEmailLoading(false)
    }
  }

  const handleConfirmEmailChange = async () => {
    if (!normalizedNewEmail) {
      setEmailError(t('auth.enterEmail'))
      return
    }
    if (emailOtp.length !== 6) {
      setEmailError(t('auth.enterOtp'))
      return
    }
    setEmailLoading(true)
    setEmailError('')
    try {
      await confirmEmailChange(normalizedNewEmail, emailOtp)
      void ensureLoaded(sessionUser?.id, { force: true })
      patchCachedProfile({ email: normalizedNewEmail, emailVerified: true })
      setEmailDialogOpen(false)
      toast.success(t('profile.changeEmailSuccess'))
    } catch (error: any) {
      setEmailError(mapEmailChangeError(error?.message, t))
    } finally {
      setEmailLoading(false)
    }
  }

  useEffect(() => {
    if (!passwordDialogOpen) return
    setCurrentPassword('')
    setNewPassword('')
    setConfirmPassword('')
    setPasswordError('')
  }, [passwordDialogOpen])

  useEffect(() => {
    if (!verificationDialogOpen) return
    setVerificationOtp('')
    setVerificationError('')
    setVerificationSent(false)
  }, [verificationDialogOpen])

  useEffect(() => {
    if (!emailDialogOpen) return
    setNewEmail('')
    setEmailOtp('')
    setEmailOtpSent(false)
    setEmailError('')
    resetEmailCountdown()
  }, [emailDialogOpen, resetEmailCountdown])

  if (isLoading) {
    return (
      <MobileListSkeleton rows={5} />
    )
  }

  return (
    <div className="space-y-3">
      <NicknameEditDialog
        open={nicknameDialogOpen}
        onOpenChange={setNicknameDialogOpen}
        currentName={nickname}
        onSaved={handleNicknameSaved}
      />

      {/* 头像 */}
      <div className="rounded-xl bg-muted/30 p-4">
        <p className="mb-3 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">{t('profile.avatar')}</p>
        <div
          className={cn(
            'flex items-center gap-4',
            avatarUploading ? 'cursor-default opacity-80' : 'cursor-pointer',
          )}
          role="button"
          tabIndex={avatarUploading ? -1 : 0}
          aria-label={t('profile.changeAvatar')}
          onClick={avatarUploading ? undefined : onPickAvatar}
          onKeyDown={(event) => {
            if (avatarUploading) return
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault()
              onPickAvatar()
            }
          }}
        >
          <input
            ref={avatarInputRef}
            type="file"
            accept="image/*"
            className="hidden"
            disabled={avatarUploading}
            onChange={onAvatarFileChange}
          />
          <button
            type="button"
            disabled={avatarUploading}
            tabIndex={-1}
            className="group relative flex-shrink-0"
          >
            <UserAvatar
              className="size-16 ring-2 ring-border ring-offset-2 ring-offset-background transition-shadow group-hover:ring-primary/50"
              fallbackClassName="bg-primary/10 text-primary"
            />
            <span className="absolute inset-0 flex items-center justify-center rounded-full bg-black/40 text-xs text-white opacity-0 transition-opacity group-hover:opacity-100">
              {avatarUploading ? (
                <Loader2 className="size-4 animate-spin" />
              ) : (
                <Camera className="size-4" />
              )}
            </span>
          </button>
          <div>
            <p className="text-sm font-medium">{t('profile.changeAvatar')}</p>
            <p className="text-xs text-muted-foreground">{t('profile.avatarHint')}</p>
            {avatarUploading && (
              <p className="mt-1 flex items-center gap-1 text-xs text-primary">
                <Loader2 className="size-3 animate-spin" />
                {t('common.uploading')}
              </p>
            )}
          </div>
        </div>
      </div>

      {/* 基本信息 */}
      <div className="overflow-hidden rounded-xl bg-muted/30">
        <p className="px-4 pt-3 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">{t('profile.basicInfo')}</p>
        <div className="divide-y divide-border/40">
          <div className="flex items-center justify-between px-4 py-3">
            <div className="flex items-center gap-3">
              <div className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-blue-500/10">
                <PencilLine className="size-4 text-blue-500" />
              </div>
              <div>
                <p className="text-sm">{t('profile.nickname')}</p>
                <p className="text-xs text-muted-foreground">{nickname}</p>
              </div>
            </div>
            <Button variant="ghost" size="sm" onClick={() => setNicknameDialogOpen(true)}>
              {t('profile.editNickname')}
            </Button>
          </div>
          <div className="flex items-center justify-between gap-2 px-4 py-3">
            <div className="flex min-w-0 items-center gap-3">
              <div className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-purple-500/10">
                <Mail className="size-4 text-purple-500" />
              </div>
              <div className="min-w-0">
                <p className="text-sm">{t('profile.email')}</p>
                <p className="truncate text-xs text-muted-foreground">{email || t('profile.notBound')}</p>
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              {!profile?.emailVerified && email && (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => setVerificationDialogOpen(true)}
                >
                  {t('profile.verify')}
                </Button>
              )}
              {email && (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => setEmailDialogOpen(true)}
                >
                  {t('profile.editEmail')}
                </Button>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* 账号绑定：仅移动端；桌面 header 账户管理 dialog 隐藏 */}
      {!desktop && (
      <div className="overflow-hidden rounded-xl bg-muted/30">
        <p className="px-4 pt-3 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">{t('profile.accountBinding')}</p>
        <div className="divide-y divide-border/40">
          <div className="flex items-center justify-between px-4 py-3">
            <div className="flex items-center gap-3">
              <div className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-emerald-500/10">
                <Phone className="size-4 text-emerald-500" />
              </div>
              <div>
                <p className="text-sm">{t('profile.phone')}</p>
                <p className="text-xs text-muted-foreground">
                  {displayPhoneNumber || t('profile.notBound')}
                </p>
              </div>
            </div>
            {phoneNumber ? (
              <Button
                variant="ghost"
                size="sm"
                disabled
                title={t('profile.phoneUnlinkUnsupported', { defaultValue: '暂不支持解绑手机号' })}
                className="cursor-not-allowed text-destructive hover:text-destructive"
              >
                {t('profile.unbind')}
              </Button>
            ) : (
              <Button variant="ghost" size="sm" className="bg-emerald-500/10 text-emerald-600 hover:bg-emerald-500/15 hover:text-emerald-600" onClick={() => setPhoneBindOpen(true)}>
                <ExternalLink className="mr-1 size-3" />
                {t('profile.bind')}
              </Button>
            )}
          </div>
          {showNativeSocialBinding && (
            <>
              <div className="flex items-center justify-between px-4 py-3">
                <div className="flex items-center gap-3">
                  <div className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-[#07C160]/15">
                    <WechatIcon className="size-4 text-[#07C160]" />
                  </div>
                  <div>
                    <p className="text-sm">{t('profile.wechat')}</p>
                    <p className="text-xs text-muted-foreground">
                      {wechatBound ? t('profile.boundPrefix') : t('profile.wechatBind')}
                    </p>
                  </div>
                </div>
                {wechatBound ? (
                  <Button variant="ghost" size="sm" className="text-destructive hover:text-destructive" disabled={unlinkingId === wechatAccount?.id} onClick={() => wechatAccount && handleUnlink(wechatAccount)}>
                    {unlinkingId === wechatAccount?.id ? <Loader2 className="size-3.5 animate-spin" /> : t('profile.unbind')}
                  </Button>
                ) : (
                  <Button variant="ghost" size="sm" className="bg-[#07C160]/10 text-[#07C160] hover:bg-[#07C160]/15 hover:text-[#07C160]" disabled={linkingProvider === 'wechat'} onClick={() => handleLinkSocial('wechat')}>
                    {linkingProvider === 'wechat' ? <Loader2 className="mr-1 size-3 animate-spin" /> : <ExternalLink className="mr-1 size-3" />}
                    {t('profile.bind')}
                  </Button>
                )}
              </div>
              {isIOS() && (
              <div className="flex items-center justify-between px-4 py-3">
                <div className="flex items-center gap-3">
                  <div className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-foreground/10">
                    <AppleIcon className="size-4 text-foreground" />
                  </div>
                  <div>
                    <p className="text-sm">{t('profile.appleId')}</p>
                    <p className="text-xs text-muted-foreground">
                      {appleBound ? t('profile.boundPrefix') : t('profile.appleIdBind')}
                    </p>
                  </div>
                </div>
                {appleBound ? (
                  <Button variant="ghost" size="sm" className="text-destructive hover:text-destructive" disabled={unlinkingId === appleAccount?.id} onClick={() => appleAccount && handleUnlink(appleAccount)}>
                    {unlinkingId === appleAccount?.id ? <Loader2 className="size-3.5 animate-spin" /> : t('profile.unbind')}
                  </Button>
                ) : (
                  <Button variant="ghost" size="sm" className="bg-foreground/10 text-foreground hover:bg-foreground/15 hover:text-foreground" disabled={linkingProvider === 'apple'} onClick={() => handleLinkSocial('apple')}>
                    {linkingProvider === 'apple' ? <Loader2 className="mr-1 size-3 animate-spin" /> : <ExternalLink className="mr-1 size-3" />}
                    {t('profile.bind')}
                  </Button>
                )}
              </div>
              )}
            </>
          )}
        </div>
      </div>
      )}

      {/* 账号安全 */}
      <div className="overflow-hidden rounded-xl bg-muted/30">
        <p className="px-4 pt-3 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">{t('profile.dangerZone')}</p>
        <div className="flex items-center justify-between px-4 py-3">
          <div className="flex items-center gap-3">
            <div className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-amber-500/10">
              <KeyRound className="size-4 text-amber-500" />
            </div>
            <div>
              <p className="text-sm">{t('profile.auth.changePassword')}</p>
              <p className="text-xs text-muted-foreground">{t('profile.auth.passwordSecurity')}</p>
            </div>
          </div>
          <Button variant="ghost" size="sm" onClick={() => setPasswordDialogOpen(true)}>
            {t('profile.auth.changePassword')}
          </Button>
        </div>
      </div>

      {/* 桌面账户 Dialog：英语评测 / 会员 / FAQ / 反馈 */}
      {desktop && (
        <div className="overflow-hidden rounded-xl bg-muted/30">
          <p className="px-4 pt-3 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
            {t('profile.serviceHelp')}
          </p>
          <div className="divide-y divide-border/40">
            <button
              type="button"
              onClick={() => setAssessmentOpen(true)}
              className="flex w-full items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-muted/40"
            >
              <div className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-blue-500/10">
                <GraduationCap className="size-4 text-blue-500" />
              </div>
              <div className="min-w-0 flex-1">
                <p className="text-sm">{t('profile.placement.homeTitle')}</p>
                <p className="truncate text-xs text-muted-foreground">{goalSummary}</p>
              </div>
              <ChevronRight className="size-4 shrink-0 text-muted-foreground/50" />
            </button>
            <button
              type="button"
              onClick={() => setMemberOpen(true)}
              className="flex w-full items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-muted/40"
            >
              <div className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-amber-500/10">
                <Crown className="size-4 text-amber-500" />
              </div>
              <div className="min-w-0 flex-1">
                <p className="text-sm">{t('nav.member')}</p>
                <p className="truncate text-xs text-muted-foreground">{t('onboarding.memberBenefitsDesc')}</p>
              </div>
              <ChevronRight className="size-4 shrink-0 text-muted-foreground/50" />
            </button>
            <button
              type="button"
              onClick={() => setFaqOpen(true)}
              className="flex w-full items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-muted/40"
            >
              <div className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-violet-500/10">
                <CircleHelp className="size-4 text-violet-500" />
              </div>
              <div className="min-w-0 flex-1">
                <p className="text-sm">{t('settings.faq')}</p>
                <p className="truncate text-xs text-muted-foreground">{t('settings.faqSubtitle')}</p>
              </div>
              <ChevronRight className="size-4 shrink-0 text-muted-foreground/50" />
            </button>
            <button
              type="button"
              onClick={() => setFeedbackOpen(true)}
              className="flex w-full items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-muted/40"
            >
              <div className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-emerald-500/10">
                <MessageSquare className="size-4 text-emerald-500" />
              </div>
              <div className="min-w-0 flex-1">
                <p className="text-sm">{t('feedback.title')}</p>
                <p className="truncate text-xs text-muted-foreground">{t('profile.auth.helpFeedbackDesc')}</p>
              </div>
              <ChevronRight className="size-4 shrink-0 text-muted-foreground/50" />
            </button>
          </div>
        </div>
      )}

      {desktop && (
        <>
          <LearningAssessmentDialog
            open={assessmentOpen}
            onOpenChange={setAssessmentOpen}
            profile={profile}
          />
          <MembershipPurchaseDrawer open={memberOpen} onOpenChange={setMemberOpen} />
          <MobileFaqDrawer
            open={faqOpen}
            onOpenChange={setFaqOpen}
            onFeedbackOpen={() => setFeedbackOpen(true)}
          />
          <FeedbackDialog open={feedbackOpen} onOpenChange={setFeedbackOpen} />
        </>
      )}

      <Dialog open={verificationDialogOpen} onOpenChange={setVerificationDialogOpen}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>{t('profile.verify')}</DialogTitle>
            <DialogDescription>{email}</DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <Input
              value={verificationOtp}
              onChange={(e) => setVerificationOtp(e.target.value.replace(/\D/g, '').slice(0, 6))}
              inputMode="numeric"
              placeholder={t('auth.otpPlaceholder')}
              autoComplete="one-time-code"
            />
            {verificationError && <p className="text-sm text-destructive">{verificationError}</p>}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={handleSendVerification} disabled={sendingVerification || verificationSent}>
              {verificationSent ? t('common.sent') : sendingVerification ? t('common.sending') : t('auth.getOtp')}
            </Button>
            <Button onClick={handleVerifyEmail} disabled={sendingVerification || verificationOtp.length !== 6}>
              {sendingVerification && <Loader2 className="mr-2 size-4 animate-spin" />}
              {t('common.confirm')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={emailDialogOpen} onOpenChange={setEmailDialogOpen}>
        <DialogContent
          className="w-[calc(100%-2rem)] max-w-sm rounded-2xl border-0 p-5 shadow-none sm:p-6"
          onOpenAutoFocus={(event) => event.preventDefault()}
        >
          <DialogHeader>
            <DialogTitle>{t('profile.changeEmail')}</DialogTitle>
            <DialogDescription>{t('profile.changeEmailDesc')}</DialogDescription>
          </DialogHeader>
          <div className="space-y-3 py-2">
            <div className="space-y-1.5">
              <Label className="text-xs text-muted-foreground">{t('profile.newEmail')}</Label>
              <Input
                value={newEmail}
                onChange={(e) => {
                  setNewEmail(e.target.value)
                  setEmailOtpSent(false)
                  resetEmailCountdown()
                }}
                type="email"
                placeholder={t('profile.newEmailPlaceholder')}
                autoComplete="email"
                className="border-0 bg-muted/45 shadow-none"
              />
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs text-muted-foreground">{t('auth.verificationCode')}</Label>
              <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-2">
                <Input
                  value={emailOtp}
                  onChange={(e) => setEmailOtp(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  inputMode="numeric"
                  placeholder={t('auth.otpPlaceholder')}
                  autoComplete="one-time-code"
                  maxLength={6}
                  className="border-0 bg-muted/45 shadow-none"
                />
                <Button
                  variant="secondary"
                  className="h-10 shrink-0 border-0 bg-muted/45 shadow-none hover:bg-muted/60"
                  disabled={emailLoading || emailCountdown > 0 || !normalizedNewEmail}
                  onClick={handleSendEmailChangeOtp}
                >
                  {emailCountdown > 0 ? `${emailCountdown}s` : emailOtpSent ? t('common.sent') : t('auth.getOtp')}
                </Button>
              </div>
            </div>
            {emailError && <p className="text-sm text-destructive">{emailError}</p>}
          </div>
          <DialogFooter className="flex-row justify-between gap-3 sm:justify-between sm:space-x-0">
            <Button variant="secondary" className="min-w-0 flex-1 border-0 shadow-none" onClick={() => setEmailDialogOpen(false)} disabled={emailLoading}>
              {t('common.cancel')}
            </Button>
            <Button
              className="min-w-0 flex-1"
              onClick={handleConfirmEmailChange}
              disabled={emailLoading || !emailOtpSent || emailOtp.length !== 6}
            >
              {emailLoading && <Loader2 className="mr-2 size-4 animate-spin" />}
              {t('common.confirm')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 手机号绑定弹窗 */}
      <Dialog open={phoneBindOpen} onOpenChange={(v) => { setPhoneBindOpen(v); if (!v) { setBindPhone(''); setBindOtp(''); setBindError(''); setBindOtpSent(false); resetBindCountdown() } }}>
        <DialogContent
          className="w-[calc(100%-2rem)] max-w-sm rounded-2xl border-0 p-5 shadow-none sm:p-6"
          onOpenAutoFocus={(event) => event.preventDefault()}
        >
          <DialogHeader>
            <DialogTitle>{t('profile.bindPhone')}</DialogTitle>
            <DialogDescription>{t('profile.bindPhoneDesc')}</DialogDescription>
          </DialogHeader>
          <div className="space-y-3 py-2">
            <div className="space-y-1.5">
              <Label className="text-xs text-muted-foreground">{t('profile.phone')}</Label>
              <Input
                value={bindPhone}
                onChange={(e) => { setBindPhone(e.target.value.replace(/\s+/g, '')); setBindOtpSent(false); resetBindCountdown() }}
                placeholder={t('profile.phonePlaceholder')}
                autoComplete="tel"
                inputMode="tel"
                className="border-0 bg-muted/45 shadow-none"
              />
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs text-muted-foreground">{t('auth.verificationCode')}</Label>
              <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-2">
                <Input
                  value={bindOtp}
                  onChange={(e) => setBindOtp(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  inputMode="numeric"
                  placeholder={t('auth.otpPlaceholder')}
                  autoComplete="one-time-code"
                  maxLength={6}
                  className="border-0 bg-muted/45 shadow-none"
                />
                <Button
                  variant="secondary"
                  className="h-10 shrink-0 border-0 bg-muted/45 shadow-none hover:bg-muted/60"
                  disabled={bindLoading || bindCountdown > 0 || !normalizedBindPhone}
                  onClick={async () => {
                    if (!normalizedBindPhone) return
                    setBindLoading(true)
                    setBindError('')
                    try {
                      await sendBindPhoneOtp(normalizedBindPhone)
                      setBindOtpSent(true)
                      startBindCountdown()
                    } catch (e: any) {
                      setBindError(e?.message || t('auth.loginFailed'))
                    } finally {
                      setBindLoading(false)
                    }
                  }}
                >
                  {bindCountdown > 0 ? `${bindCountdown}s` : bindOtpSent ? t('common.sent') : t('auth.getOtp')}
                </Button>
              </div>
            </div>
            {bindError && <p className="text-sm text-destructive">{bindError}</p>}
          </div>
          <DialogFooter className="flex-row justify-between gap-3 sm:justify-between sm:space-x-0">
            <Button variant="secondary" className="min-w-0 flex-1 border-0 shadow-none" onClick={() => setPhoneBindOpen(false)} disabled={bindLoading}>
              {t('common.cancel')}
            </Button>
            <Button
              className="min-w-0 flex-1"
              onClick={async () => {
                if (!normalizedBindPhone || bindOtp.length !== 6) return
                setBindLoading(true)
                setBindError('')
                try {
                  const result = await bindPhoneNumber(normalizedBindPhone, bindOtp)
                  const boundPhoneNumber = result?.user?.phoneNumber?.replace(/\s+/g, '') || normalizedBindPhone
                  // 后台刷新用户信息（避免 refreshSession 导致整个界面重建关闭抽屉）
                  void ensureLoaded(sessionUser?.id, { force: true })
                  patchCachedProfile({
                    phoneNumber: boundPhoneNumber,
                    phoneNumberVerified: true,
                  })
                  setPhoneBindOpen(false)
                  toast.success(t('profile.bindPhoneSuccess'))
                } catch (e: any) {
                  setBindError(e?.message || t('auth.invalidOtp'))
                } finally {
                  setBindLoading(false)
                }
              }}
              disabled={bindLoading || !bindOtpSent || !normalizedBindPhone || bindOtp.length !== 6}
            >
              {bindLoading ? <Loader2 className="mr-2 size-4 animate-spin" /> : null}
              {t('common.confirm')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={passwordDialogOpen} onOpenChange={setPasswordDialogOpen}>
        <DialogContent
          className="w-[calc(100%-2rem)] max-w-sm rounded-2xl border-0 p-5 shadow-none sm:p-6"
          onOpenAutoFocus={(event) => event.preventDefault()}
        >
          <DialogHeader>
            <DialogTitle>{hasPassword === false ? t('profile.auth.setPassword') : t('profile.auth.changePassword')}</DialogTitle>
            <DialogDescription>
              {hasPassword === false ? t('profile.auth.setPasswordDesc') : t('profile.auth.changePasswordDesc')}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 py-2">
            {hasPassword === null ? (
              <div className="flex items-center gap-2 rounded-lg bg-muted/40 px-3 py-2.5 text-sm text-muted-foreground">
                <Loader2 className="size-4 animate-spin" />
                {t('common.loading')}
              </div>
            ) : (
              <>
                {hasPassword && (
                  <div className="space-y-1.5">
                    <Label className="text-xs text-muted-foreground">{t('profile.auth.currentPassword')}</Label>
                    <Input
                      value={currentPassword}
                      onChange={(e) => setCurrentPassword(e.target.value)}
                      type="password"
                      placeholder={t('profile.auth.currentPasswordPlaceholder')}
                      autoComplete="current-password"
                      className="border-0 bg-muted/45 shadow-none"
                    />
                  </div>
                )}
                <div className="space-y-1.5">
                  <Label className="text-xs text-muted-foreground">{t('profile.auth.newPassword')}</Label>
                  <Input
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    type="password"
                    placeholder={t('profile.auth.newPasswordPlaceholder')}
                    autoComplete="new-password"
                    className="border-0 bg-muted/45 shadow-none"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label className="text-xs text-muted-foreground">{t('profile.auth.confirmPassword')}</Label>
                  <Input
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    type="password"
                    placeholder={t('profile.auth.confirmPasswordPlaceholder')}
                    autoComplete="new-password"
                    className="border-0 bg-muted/45 shadow-none"
                  />
                </div>
              </>
            )}
            {passwordError && <p className="text-sm text-destructive">{passwordError}</p>}
          </div>
          <DialogFooter className="flex-row justify-between gap-3 sm:justify-between sm:space-x-0">
            <Button variant="secondary" className="min-w-0 flex-1 border-0 shadow-none" onClick={() => setPasswordDialogOpen(false)}>{t('common.cancel')}</Button>
            <Button className="min-w-0 flex-1" onClick={handleChangePassword} disabled={passwordLoading || hasPassword === null}>
              {passwordLoading && <Loader2 className="mr-2 size-4 animate-spin" />}
              {t('common.confirm')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
