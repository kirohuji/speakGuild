import { useSearchParams } from 'react-router-dom'
import { useAuth } from '@/providers/auth-provider'
import { MembershipPurchaseDrawer } from './membership-purchase-drawer'

export function AlipayReturn() {
  const { isAuthenticated } = useAuth()
  const [searchParams, setSearchParams] = useSearchParams()
  const orderNo = searchParams.get('alipayOrderNo')
  if (!isAuthenticated || !orderNo || !/^ECHOON[A-Z0-9]{1,40}$/.test(orderNo)) return null

  return (
    <MembershipPurchaseDrawer
      key={orderNo}
      open
      returnOrderNo={orderNo}
      onOpenChange={(open) => {
        if (open) return
        const next = new URLSearchParams(searchParams)
        next.delete('alipayOrderNo')
        setSearchParams(next, { replace: true })
      }}
    />
  )
}
