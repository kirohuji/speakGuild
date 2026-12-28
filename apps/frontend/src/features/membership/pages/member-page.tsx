import { showRequestError } from '@/lib/request-feedback'
import React, { useEffect, useState, useCallback, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { Check, X, Crown, Star, Zap, Shield, ChevronLeft, Sparkles, Loader2, QrCode, ExternalLink, Monitor, /* Gift */ RefreshCw, Settings } from 'lucide-react'
import { useLocation, useNavigate } from 'react-router-dom'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { Separator } from '@/components/ui/separator'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@/components/ui/dialog'
import {
  getMemberPlans,
  getCurrentMembership,
  getMemberBenefits,
  getMembershipPurchases,
  syncRevenueCatMembership,
  createOrder,
  getOrderStatus,
  mockPayConfirm,
  type MemberPlan,
  type CurrentMembership,
  type MemberBenefit,
  type MembershipPurchase,
  type OrderResult,
  type OrderStatus,
} from '@/features/membership/api'
import {
  readMemberCatalogCache,
  writeMemberCatalogCache,
  sameMemberBenefits,
  sameMemberPlans,
} from '@/features/membership/member-catalog-cache'
// import { pointsApi } from '@/features/points/api' // 积分抵扣（暂时停用），恢复时取消注释
import { cn } from '@/lib/cn'
import { revenueCat, REVENUECAT_PRODUCT_IDS, REVENUECAT_UNLIMITED_ENTITLEMENT_ID, isAndroid, isIOS, requestNativeWechatPay, isNativeWechatInstalled, WECHAT_NOT_INSTALLED } from '@/lib/native'
import { Alipay } from '@/lib/native/alipay'
import { App } from '@capacitor/app'
import { Capacitor } from '@capacitor/core'
import { QRCodeSVG } from 'qrcode.react'
import { useRevenueCat } from '@/hooks/use-revenuecat'
import { useUserStore } from '@/stores/user.store'
import { useAuth } from '@/providers/auth-provider'
import { AlipayLogo, WechatPayLogo } from '@/features/membership/components/payment-brand-icons'

const planIcons: Record<string, React.ComponentType<{ className?: string }>> = {
  free: Star,
  standard: Crown,
}

const FALLBACK_BENEFIT_COUNT = 7

function isMockPayResult(result: OrderResult | null) {
  if (!result) return false
  if (result.qrCode?.startsWith('wechat://mock-pay?')) return true
  if (result.payUrl?.startsWith('/api/pay/mock-alipay?')) return true
  return result.appPay?.partnerId === 'mock_mch' || Boolean(result.appPay?.prepayId?.startsWith('mock_prepay_'))
}

async function pollOrderStatus(orderNo: string, attempts: number, signal?: AbortSignal) {
  let latest: OrderStatus | undefined
  for (let attempt = 0; attempt < attempts && !signal?.aborted; attempt += 1) {
    latest = await getOrderStatus(orderNo)
    if (latest.status !== 'pending') break
    if (attempt + 1 < attempts && !signal?.aborted) {
      await new Promise((resolve) => setTimeout(resolve, 1500))
    }
  }
  return signal?.aborted ? undefined : latest
}

export function MemberPage({ compact = false, returnOrderNo }: { compact?: boolean; returnOrderNo?: string } = {}) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const { pathname, search } = useLocation()
  const setCachedMembership = useUserStore((s) => s.setMembership)
  const cachedMembership = useUserStore((s) => s.membership)
  const [plans, setPlans] = useState<MemberPlan[]>(() => readMemberCatalogCache()?.plans ?? [])
  const [current, setCurrent] = useState<CurrentMembership | null>(cachedMembership)
  const [benefits, setBenefits] = useState<MemberBenefit[]>(() => readMemberCatalogCache()?.benefits ?? [])
  /** True until the first network catalog response arrives (skeleton only when cache miss). */
  const [isLoading, setIsLoading] = useState(() => {
    const cached = readMemberCatalogCache()
    return !(cached?.plans?.length || cached?.benefits?.length)
  })
  const [billingCycle, setBillingCycle] = useState<'monthly' | 'yearly'>('yearly')
  const [subscriptionAction, setSubscriptionAction] = useState<'restore' | 'manage' | null>(null)
  const [purchaseLoading, setPurchaseLoading] = useState(false)
  const [purchasePage, setPurchasePage] = useState(1)
  const [purchaseRefreshToken, setPurchaseRefreshToken] = useState(0)
  const [purchaseRecords, setPurchaseRecords] = useState<{ list: MembershipPurchase[]; total: number; pageSize: number } | null>(null)
  const [purchaseListLoading, setPurchaseListLoading] = useState(true)
  const { session } = useAuth()
  const purchaseInFlightRef = useRef(false)
  const revenueCatState = useRevenueCat()

  const isIosIap = isIOS()
  const isAndroidApp = isAndroid()
  const isRevenueCatUnlimited = isIosIap && revenueCatState.hasUnlimited
  const isAdmin = current?.level === 'admin'
  // Backend remains the authority for protected features. Before its first
  // response, retain the SDK state only to avoid a misleading initial flash.
  const hasActiveMembership = !!current?.isActive || (!current && isRevenueCatUnlimited)
  const selectedProductId = billingCycle === 'yearly' ? REVENUECAT_PRODUCT_IDS.yearly : REVENUECAT_PRODUCT_IDS.monthly
  const expiryDate = current?.expiredAt ? new Date(current.expiredAt).toLocaleDateString() : ''
  /** Web/Electron/Android must not open alipay/wechat while App Store auto-renew is still on. */
  const isAppleAutoRenewing = !!(
    !isIosIap &&
    current?.isActive &&
    current.rcProductId &&
    current.autoRenew === true
  )
  const membershipStatusText = isAdmin
    ? t('member.adminAllFeaturesUnlocked')
    : hasActiveMembership && current?.billingIssueAt && current?.expiredAt
      ? t('member.billingIssueUntil', { date: expiryDate })
      : hasActiveMembership && current?.pendingProductId === REVENUECAT_PRODUCT_IDS.monthly && current?.expiredAt
        ? t('member.scheduledMonthlyUntil', { date: expiryDate })
        : hasActiveMembership && current?.autoRenew === false && current?.expiredAt
          ? t('member.subscriptionCancelledUntil', { date: expiryDate })
          : current?.expiredAt
            ? `${expiryDate} ${t('member.expiresSuffix')}`
            : t('member.upgradeExperience')

  // 支付弹窗
  const [payOpen, setPayOpen] = useState(false)
  const [payPlan, setPayPlan] = useState<MemberPlan | null>(null)
  const [payResult, setPayResult] = useState<OrderResult | null>(null)
  const [payLoading, setPayLoading] = useState(false)
  const [payError, setPayError] = useState<string | null>(null)
  const [returnStatus, setReturnStatus] = useState<string | null>(null)
  const [returnCheck, setReturnCheck] = useState(0)
  // ── 积分抵扣（暂时停用）──
  // const [pointsBalance, setPointsBalance] = useState(0)
  // const [usePoints, setUsePoints] = useState(false)
  const selectedPayPrice = payPlan
    ? billingCycle === 'yearly' && payPlan.yearlyPrice
      ? payPlan.yearlyPrice
      : payPlan.price
    : 0
  // 积分抵扣（暂时停用）：usePoints ? Math.min(pointsBalance, selectedPayPrice) : 0
  const appliedPoints = 0
  const checkoutAmount = selectedPayPrice - appliedPoints
  const yearlyOriginalPrice = payPlan ? payPlan.price * 12 : 0
  const yearlySaving = billingCycle === 'yearly' ? Math.max(0, yearlyOriginalPrice - selectedPayPrice) : 0
  const yearlyDiscount = yearlyOriginalPrice > 0
    ? (selectedPayPrice / yearlyOriginalPrice * 10).toFixed(1)
    : '10.0'

  useEffect(() => {
    let cancelled = false
    setPurchaseListLoading(true)
    getMembershipPurchases({ page: purchasePage, pageSize: 6 })
      .then((result) => { if (!cancelled) setPurchaseRecords(result) })
      .catch(() => { if (!cancelled) setPurchaseRecords({ list: [], total: 0, pageSize: 6 }) })
      .finally(() => { if (!cancelled) setPurchaseListLoading(false) })
    return () => { cancelled = true }
  }, [purchasePage, purchaseRefreshToken])

  useEffect(() => {
    let cancelled = false

    Promise.allSettled([
      getMemberPlans(),
      getCurrentMembership(),
      getMemberBenefits(),
      // pointsApi.getBalance(), // 积分抵扣（暂时停用）
    ]).then(
      ([plansRes, curRes, benRes]) => {
        if (cancelled) return
        const nextPlans = plansRes.status === 'fulfilled' ? plansRes.value : null
        if (curRes.status === 'fulfilled') {
          setCurrent(curRes.value)
          setCachedMembership(curRes.value)
        }
        // if (ptsRes.status === 'fulfilled') setPointsBalance(ptsRes.value.points) // 积分抵扣（暂时停用）
        const nextBenefits =
          benRes.status === 'fulfilled' && benRes.value.length > 0
            ? benRes.value
            : ([
                { benefitId: '1', name: t('member.fallbackBenefit1'), freeSupport: t('member.fallbackFree1'), standardSupport: t('member.unlimitedQuota'), advancedSupport: t('member.unlimitedQuota') },
                { benefitId: '2', name: t('member.fallbackBenefit2'), freeSupport: t('member.fallbackFree2'), standardSupport: t('member.unlimitedQuota'), advancedSupport: t('member.unlimitedQuota') },
                { benefitId: '3', name: t('member.fallbackBenefit3'), freeSupport: t('member.fallbackFree3'), standardSupport: t('member.allTopics'), advancedSupport: t('member.allTopics') },
                { benefitId: '4', name: t('member.fallbackBenefit4'), freeSupport: t('member.fallbackFree4'), standardSupport: t('member.fullAccess'), advancedSupport: t('member.fullAccess') },
                { benefitId: '5', name: t('member.fallbackBenefit5'), freeSupport: t('member.fallbackFree5'), standardSupport: t('member.allThemes'), advancedSupport: t('member.allThemes') },
                { benefitId: '6', name: t('member.fallbackBenefit6'), freeSupport: false, standardSupport: true, advancedSupport: true },
                { benefitId: '7', name: t('member.fallbackBenefit7'), freeSupport: false, standardSupport: true, advancedSupport: true },
              ] satisfies MemberBenefit[])

        // Keep previous references when payload is unchanged to avoid layout flicker.
        setPlans((prev) => (nextPlans && !sameMemberPlans(prev, nextPlans) ? nextPlans : prev))
        setBenefits((prev) => (sameMemberBenefits(prev, nextBenefits) ? prev : nextBenefits))

        writeMemberCatalogCache({
          plans: nextPlans ?? readMemberCatalogCache()?.plans ?? [],
          benefits: nextBenefits,
        })
        setIsLoading(false)
      }
    )
    return () => { cancelled = true }
    // Mount-only bootstrap; reopen keeps the drawer content mounted.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [setCachedMembership])

  const refreshMembership = useCallback(async (retryUntilActive = false) => {
    let latest: CurrentMembership | null = null
    const attempts = retryUntilActive ? 5 : 1

    for (let attempt = 0; attempt < attempts; attempt += 1) {
      latest = await getCurrentMembership()
      setCurrent(latest)
      setCachedMembership(latest)
      if (!retryUntilActive || latest.isActive || latest.level === 'admin') break
      await new Promise((resolve) => setTimeout(resolve, 1200))
    }

    setPurchaseRefreshToken((token) => token + 1)
    return latest
  }, [setCachedMembership])

  const handleUpgrade = useCallback(async (plan: MemberPlan) => {
    if (isIosIap) {
      if (purchaseInFlightRef.current) return
      if (!session?.user.id) {
        toast.error(t('auth.loginPrompt'))
        return
      }
      purchaseInFlightRef.current = true
      setPurchaseLoading(true)
      try {
        await revenueCat.identify(session.user.id)
        // The visible 月付/年付 choice must be the package that StoreKit purchases.
        await revenueCat.purchasePackage(billingCycle)
        const synced = await syncRevenueCatMembership()
        setCurrent(synced)
        setCachedMembership(synced)
        setPurchaseRefreshToken((token) => token + 1)
        if (!synced.isActive) {
          toast.message(t('member.purchasePending'))
          return
        }
        toast.success(t('member.purchaseUpdated'))
      } catch (err: any) {
        if (err?.userCancelled || err?.code === 'PURCHASE_CANCELLED_ERROR') return
        showRequestError(err, t('member.purchaseFailed'))
      } finally {
        purchaseInFlightRef.current = false
        setPurchaseLoading(false)
      }
      return
    }

    if (
      current?.isActive &&
      current.rcProductId &&
      current.autoRenew === true
    ) {
      toast.message(t('member.appleAutoRenewBlockToast'))
      return
    }

    setPayPlan(plan)
    setPayResult(null)
    setPayError(null)
    setPayOpen(true)
  }, [billingCycle, current?.autoRenew, current?.isActive, current?.rcProductId, isIosIap, session?.user.id, setCachedMembership, t])

  useEffect(() => {
    const onMembershipUpdated = () => { void refreshMembership().catch(() => null) }
    window.addEventListener('membership-updated', onMembershipUpdated)
    return () => window.removeEventListener('membership-updated', onMembershipUpdated)
  }, [refreshMembership])

  const handleRestorePurchases = useCallback(async () => {
    setSubscriptionAction('restore')
    try {
      if (!session?.user.id) throw new Error(t('auth.loginPrompt'))
      await revenueCat.identify(session.user.id)
      const restored = await revenueCatState.restorePurchases()
      const restoredActive = !!restored?.entitlements.active[REVENUECAT_UNLIMITED_ENTITLEMENT_ID]?.isActive
      const synced = await syncRevenueCatMembership()
      setCurrent(synced)
      setCachedMembership(synced)
      setPurchaseRefreshToken((token) => token + 1)
      if (restoredActive && synced.isActive) toast.success(t('member.purchaseRestored'))
      else if (restoredActive) toast.message(t('member.purchasePending'))
      else toast.message(t('member.noPurchaseRestored'))
    } catch (err: any) {
      if (err?.userCancelled || err?.code === 'PURCHASE_CANCELLED_ERROR') return
      showRequestError(err, t('member.restoreFailed'))
    } finally {
      setSubscriptionAction(null)
    }
  }, [revenueCatState, session?.user.id, setCachedMembership, t])

  const handleManageSubscription = useCallback(async () => {
    setSubscriptionAction('manage')
    let customerCenterOpened = false
    try {
      if (!session?.user.id) throw new Error(t('auth.loginPrompt'))
      await revenueCat.identify(session.user.id)
      await revenueCatState.presentCustomerCenter()
      customerCenterOpened = true
      const synced = await syncRevenueCatMembership()
      setCurrent(synced)
      setCachedMembership(synced)
      if (!synced.isActive && current?.isActive) toast.message(t('member.subscriptionUpdatePending'))
    } catch (err: any) {
      if (customerCenterOpened) toast.message(t('member.subscriptionUpdatePending'))
      else showRequestError(err, t('member.manageSubUnavailable'))
    } finally {
      setSubscriptionAction(null)
    }
  }, [current?.isActive, revenueCatState, session?.user.id, setCachedMembership, t])

  const waitForPaidOrder = useCallback(async (orderNo: string, attempts = 20, signal?: AbortSignal) => {
    const status = await pollOrderStatus(orderNo, attempts, signal)
    if (status?.status !== 'paid') return false
    setPayOpen(false)
    await refreshMembership(true)
    toast.success(t('member.purchaseUpdated'))
    return true
  }, [refreshMembership, t])

  useEffect(() => {
    if (!returnOrderNo) return
    const controller = new AbortController()
    setReturnStatus(null)
    void pollOrderStatus(returnOrderNo, 12, controller.signal)
      .then((order) => {
        if (!order || controller.signal.aborted) return
        const status = order.paymentMethod === 'alipay' ? order.status : 'error'
        setReturnStatus(status)
        if (status === 'paid') void refreshMembership().catch(() => undefined)
      })
      .catch(() => {
        if (!controller.signal.aborted) setReturnStatus('error')
      })
    return () => controller.abort()
  }, [returnOrderNo, returnCheck, refreshMembership])

  useEffect(() => {
    if (!payOpen || !payResult || isMockPayResult(payResult)) return
    if (!payResult.qrCode && (isAndroidApp || !payResult.payUrl || payResult.paymentMethod !== 'alipay')) return
    const controller = new AbortController()
    let checking = false
    const check = () => {
      if (checking) return
      checking = true
      void waitForPaidOrder(payResult.orderNo, 60, controller.signal)
        .catch(() => undefined)
        .finally(() => { checking = false })
    }
    check()
    if (payResult.payUrl) window.addEventListener('focus', check)
    return () => {
      controller.abort()
      window.removeEventListener('focus', check)
    }
  }, [isAndroidApp, payOpen, payResult, waitForPaidOrder])

  const checkWechatPayment = useCallback(async (orderNo: string) => {
    setPayLoading(true)
    setPayError(null)
    try {
      if (!await waitForPaidOrder(orderNo, 1)) setPayError(t('member.payPending'))
    } catch {
      setPayError(t('member.payPending'))
    } finally {
      setPayLoading(false)
    }
  }, [t, waitForPaidOrder])

  const openAlipayWebCheckout = useCallback(async (url: string) => {
    if (url.startsWith('/api/pay/mock-alipay?')) return
    try {
      await Alipay.openWebCheckout({ url })
    } catch {
      setPayError(t('member.alipayWebFailed'))
    }
  }, [t])

  const handlePay = useCallback(async (method: 'alipay' | 'wechat') => {
    if (!payPlan) return
    const alipayWindow = !isAndroidApp && method === 'alipay'
      ? window.open('about:blank', '_blank')
      : null
    setPayLoading(true)
    setPayError(null)

    try {
      let alipayAppPay: boolean | undefined
      if (isAndroidApp && method === 'alipay') {
        if (!Capacitor.isPluginAvailable('Alipay')) {
          setPayError(t('member.alipayUpdateApp'))
          return
        }
        alipayAppPay = (await Alipay.isInstalled()).installed
      }
      let returnPath: string | undefined
      if (method === 'alipay' && !alipayAppPay) {
        const params = new URLSearchParams(search)
        params.delete('alipayOrderNo')
        const query = params.toString()
        const path = query ? `${pathname}?${query}` : pathname
        returnPath = path.length <= 1024 ? path : '/'
      }
      const result = await createOrder({
        planId: payPlan.planId,
        paymentMethod: method,
        billingCycle,
        clientScene: isAndroidApp ? 'android' : 'web',
        alipayAppPay,
        returnPath,
        // usePoints: usePoints ? pointsBalance : 0, // 积分抵扣（暂时停用）
      })
      if (isAndroidApp && method === 'alipay' && result.status === 'paid') {
        await waitForPaidOrder(result.orderNo, 1)
        return
      }
      if (alipayAppPay && !result.alipayOrderInfo) {
        setPayError(t('member.alipayAppFailed'))
        return
      }
      if (isAndroidApp && method === 'wechat' && result.appPay && !isMockPayResult(result)) {
        try {
          if (!await isNativeWechatInstalled()) {
            setPayError(t('member.wechatNotInstalled'))
            return
          }
        } catch {
          setPayError(t('member.wechatPayFailed'))
          return
        }
      }
      setPayResult(result)

      if (isAndroidApp) {
        if (method === 'alipay') {
          if (result.alipayOrderInfo) {
            let resultStatus: string | undefined
            try {
              ({ resultStatus } = await Alipay.pay({ orderInfo: result.alipayOrderInfo }))
            } catch {
              setPayError(t('member.alipayAppFailed'))
              return
            }
            if (resultStatus === '6001') {
              setPayError(t('member.alipayCancelled'))
              return
            }
            const pending = resultStatus === '9000' || resultStatus === '8000' || resultStatus === '6004'
            const paid = await waitForPaidOrder(result.orderNo, pending ? 20 : 1)
            if (!paid) {
              setPayError(t(pending ? 'member.payPending' : 'member.alipayAppFailed'))
            }
          } else if (result.payUrl) {
            await openAlipayWebCheckout(result.payUrl)
          }
        }
        if (method === 'wechat' && result.appPay) {
          if (isMockPayResult(result)) return
          try {
            await requestNativeWechatPay(result.appPay)
          } catch (err: any) {
            setPayError(err?.message === WECHAT_NOT_INSTALLED ? t('member.wechatNotInstalled') : t('member.wechatPayFailed'))
            return
          }
          const paid = await waitForPaidOrder(result.orderNo, 8)
          if (!paid) setPayError((current) => current || t('member.payPending'))
        }
        return
      }

      // 支付宝 PC 支付：在新窗口打开
      if (result.payUrl && method === 'alipay') {
        if (alipayWindow) alipayWindow.location.href = result.payUrl
        else window.location.assign(result.payUrl)
      } else {
        alipayWindow?.close()
      }
    } catch (err: any) {
      alipayWindow?.close()
      setPayError(err?.response?.data?.message || err?.message || t('member.createOrderFailed'))
    } finally {
      setPayLoading(false)
    }
  }, [billingCycle, isAndroidApp, openAlipayWebCheckout, pathname, payPlan, search, t, waitForPaidOrder])

  useEffect(() => {
    if (!isAndroidApp || !payOpen || !payResult?.orderNo || payResult.alipayOrderInfo) return
    let checking = false
    const onResume = () => {
      if (checking) return
      checking = true
      void waitForPaidOrder(payResult.orderNo, 6)
        .catch(() => setPayError(t('member.payPending')))
        .finally(() => { checking = false })
    }
    if (payResult.paymentMethod === 'alipay') {
      let subscribed = true
      const listener = App.addListener('appStateChange', ({ isActive }) => {
        if (subscribed && isActive) onResume()
      }).catch(() => undefined)
      return () => {
        subscribed = false
        void listener.then((handle) => handle?.remove())
      }
    }
    window.addEventListener('focus', onResume)
    document.addEventListener('visibilitychange', onResume)
    return () => {
      window.removeEventListener('focus', onResume)
      document.removeEventListener('visibilitychange', onResume)
    }
  }, [isAndroidApp, payOpen, payResult, t, waitForPaidOrder])

  const handleMockConfirm = useCallback(async () => {
    if (!payResult?.orderNo) return
    setPayLoading(true)
    try {
      await mockPayConfirm(payResult.orderNo)
      setPayOpen(false)
      // 刷新会员状态
      await refreshMembership(true)
    } catch {
      setPayError(t('member.mockConfirmFailed'))
    } finally {
      setPayLoading(false)
    }
  }, [payResult, refreshMembership, t])

  const showPlansSkeleton = isLoading && plans.length === 0
  const showBenefitsSkeleton = isLoading && benefits.length === 0

  const plansContent = showPlansSkeleton ? (
    <div className="grid gap-3 grid-cols-1 sm:grid-cols-2">
      {[1, 2].map((i) => <Skeleton key={i} className="h-[280px] rounded-xl bg-muted/60" />)}
    </div>
  ) : plans.length === 0 ? (
    <div className="rounded-xl border py-12 text-center text-sm text-muted-foreground">
      {t('common.empty')}
    </div>
  ) : (
    <div className={cn(
      plans.length === 1
        ? 'flex justify-center'
        : 'grid gap-3 grid-cols-1 sm:grid-cols-2'
    )}>
      {plans.map((plan) => (
        <PricingCard
          key={plan.planId}
          plan={plan}
          isCurrent={current?.isActive === true && current.rcProductId === selectedProductId}
          isPurchasing={purchaseLoading}
          billingCycle={billingCycle}
          onUpgrade={() => handleUpgrade(plan)}
          compact={plans.length === 1}
        />
      ))}
    </div>
  )

  const benefitsContent = showBenefitsSkeleton ? (
    <BenefitsTableSkeleton compact={compact} rows={FALLBACK_BENEFIT_COUNT} />
  ) : benefits.length === 0 ? (
    <div className="rounded-xl border py-10 text-center text-sm text-muted-foreground">
      {t('common.empty')}
    </div>
  ) : compact ? (
    <div className="overflow-hidden rounded-xl bg-muted/30">
      <div className="grid grid-cols-2 items-center gap-1 bg-primary/[0.055] px-3 py-2">
        <span className="text-[10px] font-semibold text-muted-foreground">{t('member.compactBenefit')}</span>
        <span className="text-center text-[10px] font-semibold text-muted-foreground">{t('member.benefitItem')}</span>
      </div>
      {benefits.map((item, idx) => (
        <div
          key={item.benefitId}
          className={cn(
            'grid grid-cols-2 items-center gap-1 px-3 py-2 text-xs transition-colors hover:bg-muted/20',
            idx !== benefits.length - 1 && 'border-b border-border/30',
          )}
        >
          <span className="font-medium truncate">{item.name}</span>
          <CompactSupportCell value={item.standardSupport} highlighted />
        </div>
      ))}
    </div>
  ) : (
    <div className="overflow-hidden rounded-lg bg-muted/30">
      <div className="grid grid-cols-3 items-center gap-2 bg-muted/50 px-4 py-2.5">
        <span className="text-xs font-semibold text-muted-foreground">{t('member.columns.benefit')}</span>
        <span className="text-center text-xs font-semibold text-muted-foreground">{t('member.columns.free')}</span>
        <span className="text-center text-xs font-semibold text-muted-foreground">{t('member.memberTitle')}</span>
      </div>
      {benefits.map((item, idx) => (
        <div
          key={item.benefitId}
          className={cn(
            'grid grid-cols-3 items-center gap-2 px-4 py-3 text-sm transition-colors hover:bg-muted/30',
            idx !== benefits.length - 1 && 'border-b border-border/50'
          )}
        >
          <span className="font-medium">{item.name}</span>
          <SupportCell value={item.freeSupport} />
          <SupportCell value={item.standardSupport} highlighted />
        </div>
      ))}
    </div>
  )

  return (
    <div className={cn(
      'mx-auto max-w-2xl space-y-3 lg:max-w-none',
      compact ? 'px-0 pb-4 space-y-2.5' : 'px-4 pb-24 lg:px-0 lg:pb-0 lg:space-y-5',
    )}>
      {returnOrderNo && (
        <div className="space-y-2 rounded-xl bg-muted/40 p-3 text-sm">
          <p role="status">
            {t(returnStatus === null ? 'member.checkingPayment'
              : returnStatus === 'paid' ? 'member.purchaseUpdated'
              : returnStatus === 'cancelled' ? 'member.alipayCancelled'
              : returnStatus === 'refunded' ? 'member.paymentRefunded'
              : returnStatus === 'pending' ? 'member.payPending'
              : 'member.paymentCheckFailed')}
          </p>
          <p className="break-all text-xs text-muted-foreground">{t('member.orderNo')}{returnOrderNo}</p>
          {(returnStatus === 'pending' || returnStatus === 'error') && (
            <Button size="sm" variant="outline" onClick={() => setReturnCheck((attempt) => attempt + 1)}>
              {t('member.checkPayment')}
            </Button>
          )}
        </div>
      )}
      {/* 手机端返回栏 */}
      {!compact && <div className="relative flex items-center justify-center lg:hidden">
        <button
          type="button"
          aria-label={t('common.back')}
          onClick={() => navigate(-1)}
          className="absolute left-0 inline-flex size-10 items-center justify-center rounded-full hover:bg-muted/60 active:bg-muted"
        >
          <ChevronLeft className="h-[22px] w-[22px]" />
        </button>
        <h1 className="text-base font-semibold">{t('member.title')}</h1>
      </div>}

      {/* 当前套餐 — compact 模式更紧凑 */}
      {compact ? (
        <div className={cn(
          'overflow-hidden rounded-xl px-4 py-3.5',
          isAdmin
            ? 'bg-purple-500/[0.08]'
            : hasActiveMembership ? 'bg-primary/[0.08]' : 'bg-muted/30',
        )}>
          <div className="flex items-center gap-3">
            <div className={cn(
              'flex size-10 shrink-0 items-center justify-center rounded-xl',
              isAdmin ? 'bg-purple-500/15' : hasActiveMembership ? 'bg-amber-500/15' : 'bg-muted',
            )}>
              {isAdmin ? (
                <Shield className="size-5 text-purple-500" />
              ) : hasActiveMembership ? (
                <Crown className="size-5 text-amber-500" />
              ) : (
                <Star className="size-5 text-muted-foreground" />
              )}
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <p className="text-sm font-semibold truncate">{isAdmin ? t('member.admin') : current?.planName || t('member.freeUser')}</p>
                <Badge variant={isAdmin ? 'default' : hasActiveMembership ? 'default' : 'secondary'} className={cn('h-4.5 px-1.5 text-[10px] leading-none', isAdmin && 'bg-purple-500 hover:bg-purple-500')}>
                  {isAdmin ? t('member.adminAllPermissions') : hasActiveMembership ? t('member.badgeActive') : t('member.badgeFree')}
                </Badge>
              </div>
              <p className="text-[11px] text-muted-foreground">
                {membershipStatusText}
              </p>
            </div>
          </div>
        </div>
      ) : (
        <section className={cn(
          'overflow-hidden rounded-lg p-4',
          isAdmin
            ? 'bg-gradient-to-br from-purple-100 via-violet-50 to-indigo-100 dark:from-purple-950/40 dark:via-violet-950/20 dark:to-indigo-950/40'
            : 'bg-gradient-to-br from-amber-100 via-orange-50 to-sky-100 dark:from-amber-950/40 dark:via-orange-950/20 dark:to-sky-950/40',
        )}>
          <div className="flex items-start justify-between gap-3">
            <div>
              <p className="text-xs font-medium text-muted-foreground">{t('member.center')}</p>
              <h2 className="mt-1 text-xl font-semibold tracking-normal text-foreground">
                {isAdmin ? t('member.adminMode') : t('member.unlockExperience')}
              </h2>
              <p className="mt-2 max-w-[260px] text-xs leading-5 text-muted-foreground">
                {isAdmin ? t('member.adminAccessAll') : t('member.subtitle')}
              </p>
            </div>
            <div className={cn(
              'flex size-12 shrink-0 items-center justify-center rounded-full',
              isAdmin ? 'bg-purple-500/15 text-purple-500' : 'bg-background/70 text-amber-500',
            )}>
              {isAdmin ? <Shield className="size-6" /> : <Crown className="size-6" />}
            </div>
          </div>
        </section>
      )}

      {/* 当前套餐状态 — 非 compact 模式才显示 */}
      {!compact && (
        <Card className="rounded-lg border-border/70 shadow-sm">
          <CardContent className="p-3.5">
            {isLoading ? (
              <Skeleton className="h-[72px] rounded-xl" />
            ) : (
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <div className={cn(
                    'flex h-11 w-11 flex-shrink-0 items-center justify-center rounded-xl',
                    isAdmin ? 'bg-purple-500/10' : hasActiveMembership ? 'bg-amber-500/10' : 'bg-muted',
                  )}>
                    {isAdmin ? (
                      <Shield className="h-5 w-5 text-purple-500" />
                    ) : hasActiveMembership ? (
                      <Crown className="h-5 w-5 text-amber-500" />
                    ) : (
                      <Shield className="h-5 w-5 text-muted-foreground" />
                    )}
                  </div>
                  <div>
                    <div className="flex items-center gap-2">
                      <p className="font-semibold">{isAdmin ? t('member.admin') : current?.planName || t('member.freeUser')}</p>
                      <Badge variant={isAdmin ? 'default' : hasActiveMembership ? 'default' : 'secondary'} className={cn('text-xs', isAdmin && 'bg-purple-500 hover:bg-purple-500')}>
                        {isAdmin ? t('member.adminAllPermissions') : hasActiveMembership ? t('member.badgeActive') : t('member.badgeFree')}
                      </Badge>
                    </div>
                    <p className="text-xs text-muted-foreground mt-0.5">
                      {membershipStatusText}
                    </p>
                  </div>
                </div>
              </div>
            )}
          </CardContent>
        </Card>
      )}

      {isIosIap && !isAdmin && (
        compact ? (
          <div className="grid grid-cols-2 gap-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-9 rounded-xl border-0 bg-primary/10 text-xs text-primary shadow-none hover:bg-primary/16 hover:text-primary"
              onClick={handleRestorePurchases}
              disabled={subscriptionAction !== null}
            >
              {subscriptionAction === 'restore' ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <RefreshCw className="h-3.5 w-3.5" />
              )}
              {t('member.restorePurchase')}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-9 rounded-xl border-0 bg-primary/10 text-xs text-primary shadow-none hover:bg-primary/16 hover:text-primary"
              onClick={handleManageSubscription}
              disabled={subscriptionAction !== null}
            >
              {subscriptionAction === 'manage' ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Settings className="h-3.5 w-3.5" />
              )}
              {t('member.manageSubscription')}
            </Button>
          </div>
        ) : (
          <Card className="rounded-lg border-border/70 shadow-sm">
            <CardContent className="flex flex-col gap-3 p-3.5 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <p className="text-sm font-semibold">{t('member.appleSubscription')}</p>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  {t('member.appleSubDesc')}
                </p>
              </div>
              <div className="grid grid-cols-2 gap-2 sm:flex sm:shrink-0">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="rounded-xl border-0 bg-primary/10 text-primary shadow-none hover:bg-primary/16 hover:text-primary"
                  onClick={handleRestorePurchases}
                  disabled={subscriptionAction !== null}
                >
                  {subscriptionAction === 'restore' ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <RefreshCw className="h-4 w-4" />
                  )}
                  {t('member.restorePurchase')}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="rounded-xl border-0 bg-primary/10 text-primary shadow-none hover:bg-primary/16 hover:text-primary"
                  onClick={handleManageSubscription}
                  disabled={subscriptionAction !== null}
                >
                  {subscriptionAction === 'manage' ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Settings className="h-4 w-4" />
                  )}
                  {t('member.manageSubscription')}
                </Button>
              </div>
            </CardContent>
          </Card>
        )
      )}

      {/* Web/Electron：App Store 仍在自动续费时提示，勿再走支付宝/微信 */}
      {isAppleAutoRenewing && (
        compact ? (
          <div className="rounded-xl bg-amber-500/[0.08] px-3.5 py-3">
            <p className="text-sm font-semibold text-foreground">{t('member.appleAutoRenewBlockTitle')}</p>
            <p className="mt-1 text-[11px] leading-5 text-muted-foreground">
              {expiryDate
                ? t('member.appleAutoRenewBlockDesc', { date: expiryDate })
                : t('member.appleAutoRenewBlockDescNoDate')}
            </p>
          </div>
        ) : (
          <Card className="rounded-lg border-0 bg-amber-500/[0.06] shadow-none">
            <CardContent className="p-3.5">
              <p className="text-sm font-semibold">{t('member.appleAutoRenewBlockTitle')}</p>
              <p className="mt-1 text-xs leading-5 text-muted-foreground">
                {expiryDate
                  ? t('member.appleAutoRenewBlockDesc', { date: expiryDate })
                  : t('member.appleAutoRenewBlockDescNoDate')}
              </p>
            </CardContent>
          </Card>
        )
      )}

      {/* 选择套餐 — 管理员不显示 */}
      {!isAdmin && (
      <div className={compact ? '' : ''}>
        {!compact && (
          <Card className="rounded-lg border-border/70 shadow-sm">
            <CardHeader className="pb-0">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <CardTitle className="text-base">{t('member.selectPlan')}</CardTitle>
                <div className="inline-flex rounded-full bg-muted p-1 self-start">
                  <button
                    type="button"
                    onClick={() => setBillingCycle('monthly')}
                    className={cn(
                      'rounded-full px-3.5 py-1.5 text-sm font-medium transition-all',
                      billingCycle === 'monthly'
                        ? 'bg-background shadow-sm text-foreground'
                        : 'text-muted-foreground hover:text-foreground'
                    )}
                  >
                    {t('member.monthly')}
                  </button>
                  <button
                    type="button"
                    onClick={() => setBillingCycle('yearly')}
                    className={cn(
                      'rounded-full px-3.5 py-1.5 text-sm font-medium transition-all',
                      billingCycle === 'yearly'
                        ? 'bg-background shadow-sm text-foreground'
                        : 'text-muted-foreground hover:text-foreground'
                    )}
                  >
                    {t('member.yearlySave')}
                  </button>
                </div>
              </div>
            </CardHeader>
            <CardContent className="pt-4">
              {plansContent}
            </CardContent>
          </Card>
        )}
        {compact && (
          <div className="space-y-2.5">
            <div className="flex items-center justify-between px-0.5">
              <p className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">{t('member.selectPlan')}</p>
              <div className="inline-flex rounded-lg bg-muted/50 p-0.5">
                <button
                  type="button"
                  onClick={() => setBillingCycle('monthly')}
                  className={cn(
                    'rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors',
                    billingCycle === 'monthly'
                      ? 'bg-background shadow-sm text-foreground'
                      : 'text-muted-foreground hover:text-foreground'
                  )}
                >
                  {t('member.monthly')}
                </button>
                <button
                  type="button"
                  onClick={() => setBillingCycle('yearly')}
                  className={cn(
                    'rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors',
                    billingCycle === 'yearly'
                      ? 'bg-background shadow-sm text-foreground'
                      : 'text-muted-foreground hover:text-foreground'
                  )}
                >
                  {t('member.yearlySave')}
                </button>
              </div>
            </div>
            <div className={cn(
              plans.length === 1
                ? 'block'
                : 'grid grid-cols-2 gap-2'
            )}>
              {showPlansSkeleton ? (
                <Skeleton className="h-[168px] rounded-2xl bg-muted/60" />
              ) : plans.length === 0 ? (
                <div className="col-span-2 rounded-xl border py-10 text-center text-sm text-muted-foreground">
                  {t('common.empty')}
                </div>
              ) : (
                plans.map((plan) => (
                  <CompactPlanCard
                    key={plan.planId}
                    plan={plan}
                    isCurrent={current?.isActive === true && current.rcProductId === selectedProductId}
                    isPurchasing={purchaseLoading}
                    billingCycle={billingCycle}
                    onUpgrade={() => handleUpgrade(plan)}
                    compact={plans.length === 1}
                  />
                ))
              )}
            </div>
          </div>
        )}
      </div>
      )}

      {/* 管理员：全部功能已解锁提示 */}
      {isAdmin && !compact && (
        <Card className="rounded-lg border-border/70 border-purple-500/30 bg-purple-500/[0.03] shadow-sm">
          <CardContent className="p-5 flex items-center gap-4">
            <div className="flex size-12 shrink-0 items-center justify-center rounded-xl bg-purple-500/10">
              <Zap className="size-6 text-purple-500" />
            </div>
            <div>
              <p className="font-semibold">{t('member.adminAllUnlocked')}</p>
              <p className="text-sm text-muted-foreground">{t('member.adminUnlockedDesc')}</p>
            </div>
          </CardContent>
        </Card>
      )}
      {isAdmin && compact && (
        <div className="rounded-xl bg-purple-500/[0.06] px-3 py-3 flex items-center gap-2.5">
          <Zap className="size-4 shrink-0 text-purple-500" />
          <p className="text-xs text-muted-foreground">{t('member.adminAllUnlockedShort')}</p>
        </div>
      )}

      {/* 权益对比 — admin 显示全部已解锁 */}
      {isAdmin ? (
        <div className={compact ? 'overflow-hidden rounded-xl bg-muted/30' : ''}>
          {!compact && (
            <Card className="rounded-lg border-border/70 shadow-sm">
              <CardHeader>
                <CardTitle className="text-base">{t('member.benefitTitle')}</CardTitle>
              </CardHeader>
              <CardContent>
                {showBenefitsSkeleton ? (
                  <BenefitsTableSkeleton compact={false} rows={FALLBACK_BENEFIT_COUNT} />
                ) : (
                  <div className="overflow-hidden rounded-lg bg-muted/30">
                    <div className="grid grid-cols-3 items-center gap-2 bg-muted/50 px-4 py-2.5">
                      <span className="text-xs font-semibold text-muted-foreground">{t('member.benefitColItem')}</span>
                      <span className="text-center text-xs font-semibold text-muted-foreground">{t('member.benefitColUser')}</span>
                      <span className="text-center text-xs font-semibold text-purple-500">{t('member.benefitColAdmin')}</span>
                    </div>
                    {benefits.map((item, idx) => (
                      <div
                        key={item.benefitId}
                        className={cn(
                          'grid grid-cols-3 items-center gap-2 px-4 py-3 text-sm transition-colors hover:bg-muted/30',
                          idx !== benefits.length - 1 && 'border-b border-border/50'
                        )}
                      >
                        <span className="font-medium">{item.name}</span>
                        <SupportCell value={item.freeSupport} />
                        <div className="flex justify-center">
                          <Check className="size-4 text-purple-500" />
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </CardContent>
            </Card>
          )}
          {compact && (
            <div className="rounded-xl bg-muted/30 px-3 py-3">
              <p className="mb-1.5 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">{t('member.adminBenefits')}</p>
              <div className="flex items-center gap-2 rounded-lg bg-purple-500/[0.06] px-3 py-2.5">
                <Check className="size-3.5 shrink-0 text-purple-500" />
                <p className="text-xs text-muted-foreground">{t('member.adminBenefitsDesc')}</p>
              </div>
            </div>
          )}
        </div>
      ) : (
      <div>
        {!compact && (
          <Card className="rounded-lg border-border/70 shadow-sm">
            <CardHeader>
              <CardTitle className="text-base">{t('member.benefits')}</CardTitle>
            </CardHeader>
            <CardContent>
              {benefitsContent}
            </CardContent>
          </Card>
        )}
        {compact && (
          <div className="space-y-2.5">
            <p className="px-0.5 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">{t('member.benefitCompact')}</p>
            {benefitsContent}
          </div>
        )}
      </div>
      )}

      {/* 服务说明 — compact 模式简化 */}
      {compact ? (
        <div className="rounded-xl bg-muted/30 px-3 py-3">
          <p className="mb-1.5 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">{t('member.serviceCompact')}</p>
          <ul className="space-y-1.5 text-xs text-muted-foreground">
            <li className="flex items-start gap-2">
              <span className="mt-0.5 size-1.5 shrink-0 rounded-full bg-primary/50" />
              {t('member.serviceItem1')}
            </li>
            <li className="flex items-start gap-2">
              <span className="mt-0.5 size-1.5 shrink-0 rounded-full bg-primary/50" />
              {t('member.serviceItem2')}
            </li>
            <li className="flex items-start gap-2">
              <span className="mt-0.5 size-1.5 shrink-0 rounded-full bg-primary/50" />
              {t('member.serviceItem3')}
            </li>
            <li className="flex items-start gap-2">
              <span className="mt-0.5 size-1.5 shrink-0 rounded-full bg-primary/50" />
              {t('member.serviceItem4')}
            </li>
          </ul>
        </div>
      ) : (
        <Card className="rounded-lg border-border/70 shadow-sm">
          <CardHeader>
            <CardTitle className="text-base">{t('member.service')}</CardTitle>
          </CardHeader>
          <CardContent>
            <ul className="space-y-2 text-sm text-muted-foreground">
              <li className="flex items-start gap-2">
                <span className="mt-0.5 h-1.5 w-1.5 flex-shrink-0 rounded-full bg-primary/50" />
                {t('member.serviceItem1')}
              </li>
              <li className="flex items-start gap-2">
                <span className="mt-0.5 h-1.5 w-1.5 flex-shrink-0 rounded-full bg-primary/50" />
                {t('member.serviceItem2')}
              </li>
              <li className="flex items-start gap-2">
                <span className="mt-0.5 h-1.5 w-1.5 flex-shrink-0 rounded-full bg-primary/50" />
                {t('member.serviceItem3')}
              </li>
              <li className="flex items-start gap-2">
                <span className="mt-0.5 h-1.5 w-1.5 flex-shrink-0 rounded-full bg-primary/50" />
                {t('member.serviceItem4')}
              </li>
            </ul>
            <Separator className="my-4" />
            <p className="text-xs text-muted-foreground">{t('member.serviceFooter')}</p>
          </CardContent>
        </Card>
      )}

      <PurchaseHistory
        compact={compact}
        loading={purchaseListLoading}
        records={purchaseRecords?.list ?? []}
        page={purchasePage}
        pageSize={purchaseRecords?.pageSize ?? 6}
        total={purchaseRecords?.total ?? 0}
        onPageChange={setPurchasePage}
      />

      {/* 支付弹窗 */}
      <Dialog open={payOpen} onOpenChange={setPayOpen}>
        <DialogContent className="flex max-h-[min(88vh,820px)] w-[calc(100%-2rem)] max-w-md flex-col gap-0 overflow-hidden p-0 sm:rounded-2xl">
          <DialogHeader className="shrink-0 border-b border-border/60 px-5 py-4 pr-14 text-left">
            <div className="flex items-start gap-3">
              <div className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary">
                <Crown className="size-5" />
              </div>
              <div className="min-w-0">
                <DialogTitle className="text-base font-semibold">{t('member.payTitle')}</DialogTitle>
                <DialogDescription className="mt-1 text-xs leading-5">
                  {t('member.checkoutDesc', { plan: payPlan?.name || t('member.title') })}
                </DialogDescription>
              </div>
            </div>
          </DialogHeader>

          <div className="min-h-0 flex-1 space-y-3.5 overflow-y-auto overscroll-contain px-5 py-4">
            {/* 支付信息 */}
            <div className="overflow-hidden rounded-xl bg-muted/30">
              <div className="flex items-start justify-between gap-4 px-4 py-4">
                <div>
                  <p className="text-sm font-semibold">{payPlan?.name}</p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {billingCycle === 'yearly'
                      ? t('member.yearlyPlanSummary', { discount: yearlyDiscount })
                      : t('member.monthlyPlanSummary')}
                  </p>
                </div>
                <div className="text-right">
                  <p className="text-2xl font-bold tracking-tight">¥{(checkoutAmount / 100).toFixed(2)}</p>
                  {billingCycle === 'yearly' && yearlySaving > 0 && (
                    <p className="mt-1 text-[11px] font-medium text-primary">
                      {t('member.savedAmount', { amount: (yearlySaving / 100).toFixed(2) })}
                    </p>
                  )}
                </div>
              </div>
              {appliedPoints > 0 && (
                <div className="flex items-center justify-between border-t border-border/40 px-4 py-2 text-xs">
                  <span className="text-muted-foreground">{t('member.pointsDeduction')}</span>
                  <span className="font-medium text-amber-600">- ¥{(appliedPoints / 100).toFixed(2)}</span>
                </div>
              )}
            </div>

            {/* 安卓微信支付：唤起微信后轮询到账 */}
            {payResult?.appPay && (
              <div className="flex flex-col items-center gap-4 rounded-xl bg-muted/30 p-5">
                <p className="text-center text-sm text-muted-foreground">
                  {t('member.wechatAppPayHint')}
                </p>
                <p className="text-xs text-muted-foreground/60">
                  {t('member.orderNo')}{payResult.orderNo}
                </p>
                {isMockPayResult(payResult) && (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={handleMockConfirm}
                    disabled={payLoading}
                    className="w-full border-0 shadow-none"
                  >
                    {payLoading && <Loader2 className="mr-2 size-4 animate-spin" />}
                    {t('member.mockSuccess')}
                  </Button>
                )}
              </div>
            )}

            {/* 支付结果 - QR 码 */}
            {payResult?.qrCode && (
              <div className="flex flex-col items-center gap-4 rounded-xl bg-muted/30 p-5">
                {payResult.qrCode.startsWith('wechat://mock-pay?') ? (
                  <QrCode className="size-24 text-muted-foreground" />
                ) : (
                  <QRCodeSVG value={payResult.qrCode} size={192} marginSize={4} title={t('member.scanToPay')} />
                )}
                <p className="text-center text-sm text-muted-foreground">
                  {t('member.scanToPay')}
                </p>
                <p className="text-xs text-muted-foreground/60">
                  {t('member.orderNo')}{payResult.orderNo}
                </p>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    if (payResult.qrCode?.startsWith('wechat://mock-pay?')) void handleMockConfirm()
                    else void checkWechatPayment(payResult.orderNo)
                  }}
                  disabled={payLoading}
                  className="w-full border-0 shadow-none"
                >
                  {payLoading && <Loader2 className="mr-2 size-4 animate-spin" />}
                  {t(payResult.qrCode.startsWith('wechat://mock-pay?') ? 'member.mockSuccess' : 'member.checkPayment')}
                </Button>
              </div>
            )}

            {/* 支付宝已跳转 */}
            {payResult?.payUrl && (
              <div className="rounded-xl bg-muted/30 p-4 text-center">
                <Monitor className="mx-auto mb-2 size-8 text-blue-500" />
                <p className="mb-1 text-sm">{t('member.alipayOpened')}</p>
                <p className="mb-3 text-xs text-muted-foreground">
                  {t('member.autoOpenTip')}
                </p>
                <div className="flex gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    className="flex-1 border-0 shadow-none"
                    onClick={() => {
                      if (!payResult.payUrl) return
                      if (isAndroidApp) void openAlipayWebCheckout(payResult.payUrl)
                      else window.open(payResult.payUrl, '_blank')
                    }}
                  >
                    <ExternalLink className="mr-2 size-4" />
                    {t('member.reopen')}
                  </Button>
                  {isMockPayResult(payResult) && (
                    <Button
                      variant="outline"
                      size="sm"
                      className="flex-1 border-0 shadow-none"
                      onClick={handleMockConfirm}
                      disabled={payLoading}
                    >
                      {payLoading && <Loader2 className="mr-2 size-4 animate-spin" />}
                      {t('member.mockConfirm')}
                    </Button>
                  )}
                </div>
              </div>
            )}

            {/* 错误信息 */}
            {payError && (
              <div className="rounded-xl bg-destructive/5 p-3 text-sm text-destructive">
                {payError}
              </div>
            )}

            {/* 支付方式选择 */}
            {!payResult && (
              <div className="space-y-2">
                <p className="text-xs font-semibold text-muted-foreground">{t('member.selectPaymentMethod')}</p>
                <div className="overflow-hidden rounded-xl bg-muted/30">
                  <button
                    type="button"
                    onClick={() => handlePay('alipay')}
                    disabled={payLoading}
                    className="flex w-full items-center gap-3 border-b border-border/40 px-3.5 py-3 text-left transition-colors hover:bg-muted/50 disabled:opacity-50"
                  >
                    {payLoading ? (
                      <Loader2 className="size-9 animate-spin text-muted-foreground" />
                    ) : (
                      <AlipayLogo title={t('member.alipay')} />
                    )}
                    <span className="min-w-0 flex-1">
                      <span className="block text-sm font-medium">{t('member.alipay')}</span>
                      <span className="mt-0.5 block text-[11px] text-muted-foreground">{isAndroidApp ? t('member.mobilePay') : t('member.webPay')}</span>
                    </span>
                    <ChevronLeft className="size-4 rotate-180 text-muted-foreground/50" />
                  </button>

                  <button
                    type="button"
                    onClick={() => handlePay('wechat')}
                    disabled={payLoading}
                    className="flex w-full items-center gap-3 px-3.5 py-3 text-left transition-colors hover:bg-muted/50 disabled:opacity-50"
                  >
                    {payLoading ? (
                      <Loader2 className="size-9 animate-spin text-muted-foreground" />
                    ) : (
                      <WechatPayLogo title={t('member.wechatPay')} />
                    )}
                    <span className="min-w-0 flex-1">
                      <span className="block text-sm font-medium">{t('member.wechatPay')}</span>
                      <span className="mt-0.5 block text-[11px] text-muted-foreground">{isAndroidApp ? t('member.appPay') : t('member.scanPay')}</span>
                    </span>
                    <ChevronLeft className="size-4 rotate-180 text-muted-foreground/50" />
                  </button>
                </div>
                <p className="pt-1 text-center text-[10px] leading-4 text-muted-foreground">
                  {t('member.paymentAgreement')}
                </p>
              </div>
            )}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  )
}

function PricingCard({
  plan,
  isCurrent,
  isPurchasing = false,
  billingCycle,
  onUpgrade,
  compact = false,
}: {
  plan: MemberPlan
  isCurrent: boolean
  isPurchasing?: boolean
  billingCycle: 'monthly' | 'yearly'
  onUpgrade: () => void
  compact?: boolean
}) {
  const { t } = useTranslation()
  const Icon = planIcons[plan.level] || Star

  const displayPrice =
    billingCycle === 'yearly' && plan.level !== 'free' && plan.yearlyPrice
      ? Math.round(plan.yearlyPrice / 100 / 12 * 100) / 100
      : plan.price / 100

  return (
    <div
      className={cn(
        'relative flex flex-col rounded-xl border bg-card p-5 transition-all',
        compact && 'w-full max-w-sm',
        plan.highlighted && 'shadow-lg border-primary/30',
        isCurrent && 'shadow-sm',
        !plan.highlighted && !isCurrent && 'border-border hover:shadow-sm'
      )}
    >
      {plan.highlighted && (
        <div className="absolute -top-2.5 left-1/2 -translate-x-1/2">
          <Badge className="bg-primary px-3 py-0.5 text-xs font-medium text-primary-foreground shadow-sm">
            <Sparkles className="mr-1 h-3 w-3" />
            {t('member.recommended')}
          </Badge>
        </div>
      )}

      <div className="mb-4">
        <div className="mb-3 flex items-center gap-2.5">
          <div className={cn(
            'flex h-10 w-10 items-center justify-center rounded-xl border',
            plan.highlighted ? 'border-primary/30 bg-primary/5' : 'border-border bg-muted/50'
          )}>
            <Icon className={cn('h-5 w-5', plan.highlighted ? 'text-primary' : 'text-foreground')} />
          </div>
          <p className="text-lg font-bold">{plan.name}</p>
        </div>
        <p className="text-xs text-muted-foreground leading-relaxed">
          {plan.description}
        </p>
      </div>

      <div className="mb-4">
        <div className="flex items-end gap-0.5">
          <span className="text-3xl font-bold tracking-tight">¥{displayPrice}</span>
          <span className="mb-1 text-xs text-muted-foreground">{t('member.perMonth')}</span>
        </div>
        <p className="mt-0.5 text-xs text-muted-foreground">
          {billingCycle === 'yearly' ? t('member.billedYearly') : t('member.billedMonthly')}
        </p>
      </div>

      <Button
        variant={plan.level === 'free' ? 'outline' : plan.highlighted ? 'default' : 'outline'}
        size="lg"
        className="mb-4 w-full rounded-xl"
        disabled={isCurrent || plan.level === 'free' || isPurchasing}
        onClick={onUpgrade}
      >
        {isPurchasing ? <><Loader2 className="mr-2 size-4 animate-spin" />{t('member.purchaseLoading')}</> : isCurrent ? t('member.currentPlan') : plan.level === 'free' ? t('member.useFree') : t('member.upgrade')}
      </Button>

      <div className="mt-auto space-y-2.5 border-t pt-4">
        <p className="text-sm font-semibold">{t('member.featureTitle')}</p>
        <ul className="space-y-2">
          {plan.features.map((f) => (
            <li key={f} className="flex items-start gap-2 text-sm leading-5">
              <Check className="mt-0.5 h-3.5 w-3.5 flex-shrink-0 text-primary" />
              <span className="text-muted-foreground">{f}</span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  )
}

function BenefitsTableSkeleton({
  compact,
  rows,
}: {
  compact: boolean
  rows: number
}) {
  const { t } = useTranslation()

  if (compact) {
    return (
      <div className="overflow-hidden rounded-xl bg-muted/30">
        <div className="grid grid-cols-2 items-center gap-1 bg-primary/[0.055] px-3 py-2">
          <span className="text-[10px] font-semibold text-muted-foreground">{t('member.compactBenefit')}</span>
          <span className="text-center text-[10px] font-semibold text-muted-foreground">{t('member.benefitItem')}</span>
        </div>
        {Array.from({ length: rows }, (_, idx) => (
          <div
            key={idx}
            className={cn(
              'grid grid-cols-2 items-center gap-1 px-3 py-2',
              idx !== rows - 1 && 'border-b border-border/30',
            )}
          >
            <Skeleton className="h-3.5 w-[72%] rounded-md bg-muted/70" />
            <div className="flex justify-center">
              <Skeleton className="h-3.5 w-10 rounded-md bg-muted/70" />
            </div>
          </div>
        ))}
      </div>
    )
  }

  return (
    <div className="overflow-hidden rounded-lg bg-muted/30">
      <div className="grid grid-cols-3 items-center gap-2 bg-muted/50 px-4 py-2.5">
        <span className="text-xs font-semibold text-muted-foreground">{t('member.columns.benefit')}</span>
        <span className="text-center text-xs font-semibold text-muted-foreground">{t('member.columns.free')}</span>
        <span className="text-center text-xs font-semibold text-muted-foreground">{t('member.memberTitle')}</span>
      </div>
      {Array.from({ length: rows }, (_, idx) => (
        <div
          key={idx}
          className={cn(
            'grid grid-cols-3 items-center gap-2 px-4 py-3',
            idx !== rows - 1 && 'border-b border-border/50',
          )}
        >
          <Skeleton className="h-4 w-[70%] rounded-md bg-muted/70" />
          <div className="flex justify-center">
            <Skeleton className="h-4 w-12 rounded-md bg-muted/70" />
          </div>
          <div className="flex justify-center">
            <Skeleton className="h-4 w-12 rounded-md bg-primary/15" />
          </div>
        </div>
      ))}
    </div>
  )
}

function SupportCell({ value, highlighted }: { value: boolean | string; highlighted?: boolean }) {
  if (typeof value === 'boolean') {
    return value ? (
      <div className="flex justify-center">
        <Check className={cn('h-4 w-4', highlighted ? 'text-primary' : 'text-green-500')} />
      </div>
    ) : (
      <div className="flex justify-center">
        <X className="h-4 w-4 text-muted-foreground/30" />
      </div>
    )
  }
  return (
    <span className={cn('text-center text-sm', highlighted && 'font-semibold text-primary')}>
      {value}
    </span>
  )
}

function CompactSupportCell({ value, highlighted }: { value: boolean | string; highlighted?: boolean }) {
  if (typeof value === 'boolean') {
    return value ? (
      <div className="flex justify-center">
        <Check className={cn('size-3.5', highlighted ? 'text-primary' : 'text-green-500')} />
      </div>
    ) : (
      <div className="flex justify-center">
        <X className="size-3.5 text-muted-foreground/25" />
      </div>
    )
  }
  return (
    <span className={cn('text-center text-[11px]', highlighted && 'font-semibold text-primary')}>
      {value}
    </span>
  )
}

function CompactPlanCard({
  plan,
  isCurrent,
  isPurchasing = false,
  billingCycle,
  onUpgrade,
  compact = false,
}: {
  plan: MemberPlan
  isCurrent: boolean
  isPurchasing?: boolean
  billingCycle: 'monthly' | 'yearly'
  onUpgrade: () => void
  compact?: boolean
}) {
  const { t } = useTranslation()
  const Icon = planIcons[plan.level] || Star
  const price = billingCycle === 'yearly' && plan.yearlyPrice ? plan.yearlyPrice : plan.price
  const monthlyEquivalent = billingCycle === 'yearly' && plan.yearlyPrice
    ? Math.round(plan.yearlyPrice / 12) / 100
    : plan.price / 100
  return (
    <button
      type="button"
      onClick={isCurrent || isPurchasing ? undefined : onUpgrade}
      disabled={isCurrent || isPurchasing}
      className={cn(
        'group relative overflow-hidden rounded-xl px-4 py-4 text-left transition-all active:scale-[0.99]',
        compact && 'w-full',
        isCurrent || isPurchasing
          ? 'cursor-default bg-primary/[0.10]'
          : plan.level === 'standard'
            ? 'bg-primary/[0.06] hover:bg-primary/[0.09]'
            : 'bg-muted/30 hover:bg-muted/45',
      )}
    >
      {isCurrent && (
        <Badge variant="default" className="absolute right-3 top-3 h-5 px-2 text-[10px] leading-none">
          {t('member.currentPlanBadge')}
        </Badge>
      )}
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <div className={cn(
            'flex size-10 items-center justify-center rounded-xl',
            plan.level === 'standard' ? 'bg-primary/15' : 'bg-muted',
          )}>
            <Icon className={cn(
              'size-5',
              plan.level === 'standard' ? 'text-primary' : 'text-muted-foreground',
            )} />
          </div>
          <div>
            <p className="text-[10px] font-semibold uppercase tracking-[0.18em] text-primary/80">
              SpeakGuild Pass
            </p>
            <p className="text-sm font-bold">{plan.name}</p>
          </div>
        </div>
      </div>

      <div className="mt-4 flex items-end justify-between gap-3 border-b border-border/60 pb-3">
        <div>
          <p className="text-3xl font-bold tracking-tight">
            ¥{(price / 100).toFixed(0)}
            <span className="ml-1 text-[11px] font-normal text-muted-foreground">{billingCycle === 'yearly' ? t('member.perYear') : t('member.perMonth')}</span>
          </p>
          {billingCycle === 'yearly' && (
            <p className="mt-0.5 text-[11px] text-muted-foreground">{t('member.monthlyEquivalent', { amount: monthlyEquivalent.toFixed(0) })}</p>
          )}
        </div>
        {!isCurrent && (
          <span className="rounded-full bg-primary px-3 py-1.5 text-[11px] font-semibold text-primary-foreground shadow-sm">
            {isPurchasing ? <Loader2 className="size-3 animate-spin" /> : t('member.upgrade')}
          </span>
        )}
      </div>

      {plan.features && plan.features.length > 0 && (
        <ul className="mt-3 grid grid-cols-2 gap-x-3 gap-y-1.5">
          {plan.features.slice(0, 3).map((f, i) => (
            <li key={i} className="flex items-center gap-1.5 text-[11px] leading-4 text-muted-foreground">
              <Check className="size-3 shrink-0 text-primary" />
              {f}
            </li>
          ))}
          {plan.features.length > 3 && (
            <li className="text-[11px] leading-4 text-primary/80">{t('member.moreItems', { count: plan.features.length - 3 })}</li>
          )}
        </ul>
      )}
    </button>
  )
}

function PurchaseHistory({
  compact,
  loading,
  records,
  page,
  pageSize,
  total,
  onPageChange,
}: {
  compact?: boolean
  loading: boolean
  records: MembershipPurchase[]
  page: number
  pageSize: number
  total: number
  onPageChange: (page: number) => void
}) {
  const { t, i18n } = useTranslation()
  const totalPages = Math.max(1, Math.ceil(total / pageSize))
  const ordered = [...records].sort(
    (a, b) => new Date(b.purchasedAt).getTime() - new Date(a.purchasedAt).getTime(),
  )
  const label = (record: MembershipPurchase) =>
    record.kind === 'gift'
      ? t('member.purchaseGift', { days: record.days ?? 5 })
      : t(record.kind === 'yearly' ? 'member.yearly' : 'member.monthly')
  const formatWhen = (value: string | null) => value
    ? new Date(value).toLocaleString(i18n.language, {
        year: 'numeric',
        month: 'numeric',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      })
    : '--'

  return (
    <div className="space-y-2.5">
      <p className={cn(
        'px-0.5 font-semibold uppercase tracking-wide text-muted-foreground',
        compact ? 'text-[10px]' : 'text-xs',
      )}>
        {t('member.purchaseHistory')}
      </p>
      <div className={cn('overflow-hidden bg-muted/30', compact ? 'rounded-xl' : 'rounded-lg')}>
        <div className={cn(
          'grid grid-cols-[minmax(0,0.8fr)_minmax(0,1.1fr)_minmax(0,1.1fr)] items-center',
          compact ? 'gap-1 bg-primary/[0.055] px-3 py-2' : 'gap-2 bg-muted/50 px-4 py-2.5',
        )}>
          <span className={cn('font-semibold text-muted-foreground', compact ? 'text-[10px]' : 'text-xs')}>
            {t('member.purchaseItem')}
          </span>
          <span className={cn('text-center font-semibold text-muted-foreground', compact ? 'text-[10px]' : 'text-xs')}>
            {t('member.purchaseTime')}
          </span>
          <span className={cn('text-center font-semibold text-muted-foreground', compact ? 'text-[10px]' : 'text-xs')}>
            {t('member.purchaseExpires')}
          </span>
        </div>
        {loading ? (
          [1, 2, 3].map((item) => <Skeleton key={item} className="mx-3 my-2 h-6 rounded-md" />)
        ) : records.length === 0 ? (
          <p className="px-3 py-4 text-center text-xs text-muted-foreground">{t('member.purchaseEmpty')}</p>
        ) : (
          ordered.map((record, index) => (
            <div
              key={record.id}
              className={cn(
                'grid grid-cols-[minmax(0,0.8fr)_minmax(0,1.1fr)_minmax(0,1.1fr)] items-center gap-1 px-3 py-2 text-xs',
                !compact && 'px-4 text-sm',
                index !== ordered.length - 1 && 'border-b border-border/30',
              )}
            >
              <span className="truncate font-medium">{label(record)}</span>
              <span className="text-center text-muted-foreground">{formatWhen(record.purchasedAt)}</span>
              <span className="text-center text-muted-foreground">{formatWhen(record.expiresAt)}</span>
            </div>
          ))
        )}
      </div>
      {totalPages > 1 && (
        <div className="flex items-center justify-end gap-3 text-xs text-muted-foreground">
          <button
            type="button"
            disabled={page <= 1}
            onClick={() => onPageChange(page - 1)}
            className="disabled:opacity-40"
          >
            {t('member.purchasePrev')}
          </button>
          <span>{page}/{totalPages}</span>
          <button
            type="button"
            disabled={page >= totalPages}
            onClick={() => onPageChange(page + 1)}
            className="disabled:opacity-40"
          >
            {t('member.purchaseNext')}
          </button>
        </div>
      )}
    </div>
  )
}
