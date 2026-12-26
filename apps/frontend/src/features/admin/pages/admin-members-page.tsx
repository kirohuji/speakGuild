import { toast } from 'sonner'
import { MembershipEditor } from '@/features/admin/components/membership-editor'
import React, { useEffect, useState, useCallback } from 'react'
import { useNavigate } from 'react-router-dom'
import { readQueryInt, readQueryText, useAdminQueryPatch } from '@/features/admin/lib/admin-query'
import {
  Users, Search, Crown, Shield, ShieldAlert,
  Loader2, ArrowLeft, Calendar, Mail, Ban, CreditCard,
} from 'lucide-react'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter,
} from '@/components/ui/dialog'
import { cn } from '@/lib/cn'
import {
  listMembers, cancelMembership, getMemberDetail,
  type AdminMember, type AdminMemberDetail, type AdminMembersResult,
} from '@/features/admin/api'
import { useAuth } from '@/providers/auth-provider'
import { AdminPagination } from '@/features/admin/components/admin-pagination'

function billingCycleLabel(productId: string | null | undefined, orderCycle?: string | null) {
  const value = productId || orderCycle || ''
  if (value.includes('yearly')) return '年费'
  if (value.includes('monthly')) return '月费'
  if (!value) return '赠送'
  return value
}

function formatDateTime(value: string | null | undefined) {
  if (!value) return '--'
  return new Date(value).toLocaleString('zh-CN', {
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
}

export function AdminMembersPage() {
  const navigate = useNavigate()
  const { session } = useAuth()

  const { searchParams, updateQuery } = useAdminQueryPatch()
  const page = readQueryInt(searchParams.get('page'), 1)
  const pageSize = readQueryInt(searchParams.get('pageSize'), 10)
  const keyword = readQueryText(searchParams.get('q'))
  const [data, setData] = useState<AdminMembersResult | null>(null)
  const [isLoading, setIsLoading] = useState(true)
  const [searchInput, setSearchInput] = useState(keyword)

  const fetchMembers = useCallback(async () => {
    setIsLoading(true)
    try {
      const result = await listMembers({ page, pageSize, keyword: keyword || undefined })
      setData(result)
    } catch {
      setData(null)
    } finally {
      setIsLoading(false)
    }
  }, [page, pageSize, keyword])

  useEffect(() => {
    fetchMembers()
  }, [fetchMembers])

  useEffect(() => { setSearchInput(keyword) }, [keyword])

  if (session && session.user.role !== 'admin') {
    return (
      <div className="flex flex-col items-center justify-center py-20">
        <ShieldAlert className="h-16 w-16 text-muted-foreground/30" />
        <p className="mt-4 text-lg font-semibold text-muted-foreground">需要管理员权限</p>
        <Button variant="outline" className="mt-6" onClick={() => navigate('/')}>
          <ArrowLeft className="mr-2 h-4 w-4" />
          返回首页
        </Button>
      </div>
    )
  }

  const handleSearch = () => {
    updateQuery({ q: searchInput, page: 1 }, { pageSize: '10' })
  }

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter') handleSearch()
  }

  const totalPages = data ? Math.ceil(data.total / pageSize) : 0

  // 统计
  const activeCount = data?.list.filter((m) => m.status === 'active' && new Date(m.expiredAt) > new Date()).length || 0
  const expiredCount = data?.list.filter((m) => m.status === 'expired' || (m.status === 'active' && new Date(m.expiredAt) <= new Date())).length || 0

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">会员管理</h1>
        <p className="text-sm text-muted-foreground">管理系统中的所有会员订阅</p>
      </div>

      {/* 统计卡片 */}
      <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
        <Card className="shadow-none">
          <CardContent className="p-4">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-purple-500/10">
                <Users className="h-5 w-5 text-purple-500" />
              </div>
              <div>
                <p className="text-2xl font-bold">{data?.total ?? '--'}</p>
                <p className="text-xs text-muted-foreground">会员总数</p>
              </div>
            </div>
          </CardContent>
        </Card>
        <Card className="shadow-none">
          <CardContent className="p-4">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-500/10">
                <Crown className="h-5 w-5 text-emerald-500" />
              </div>
              <div>
                <p className="text-2xl font-bold">{activeCount}</p>
                <p className="text-xs text-muted-foreground">生效中</p>
              </div>
            </div>
          </CardContent>
        </Card>
        <Card className="shadow-none">
          <CardContent className="p-4">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-amber-500/10">
                <Shield className="h-5 w-5 text-amber-500" />
              </div>
              <div>
                <p className="text-2xl font-bold">
                  {data ? data.list.filter((m) => m.plan.level === 'advanced' && m.status === 'active').length : '--'}
                </p>
                <p className="text-xs text-muted-foreground">进阶会员</p>
              </div>
            </div>
          </CardContent>
        </Card>
        <Card className="shadow-none">
          <CardContent className="p-4">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-red-500/10">
                <Ban className="h-5 w-5 text-red-500" />
              </div>
              <div>
                <p className="text-2xl font-bold">{expiredCount}</p>
                <p className="text-xs text-muted-foreground">已过期/取消</p>
              </div>
            </div>
          </CardContent>
        </Card>
      </div>

      {/* 搜索栏 */}
      <div className="admin-filters flex items-center gap-3">
        <div className="relative flex-1 max-w-sm">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            placeholder="搜索邮箱或姓名..."
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            onKeyDown={handleKeyDown}
            className="pl-9"
          />
        </div>
        <Button onClick={handleSearch} size="sm">搜索</Button>
        {keyword && (
          <Button variant="ghost" size="sm" onClick={() => { setSearchInput(''); updateQuery({ q: null, page: 1 }, { pageSize: '10' }) }}>
            清除
          </Button>
        )}
      </div>

      {/* 会员列表 */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base">会员列表</CardTitle>
        </CardHeader>
        <CardContent className="p-0">
          {isLoading ? (
            <div className="space-y-2 p-4">
              {[1, 2, 3, 4, 5].map((i) => <Skeleton key={i} className="h-16 w-full" />)}
            </div>
          ) : !data || data.list.length === 0 ? (
            <div className="flex flex-col items-center py-16 text-center">
              <CreditCard className="h-12 w-12 text-muted-foreground/30" />
              <p className="mt-4 text-sm font-medium text-muted-foreground">暂无会员记录</p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead>
                  <tr className="border-b border-border bg-muted/40">
                    <th className="px-4 py-3 text-left text-xs font-semibold text-muted-foreground uppercase tracking-wider">用户</th>
                    <th className="px-4 py-3 text-left text-xs font-semibold text-muted-foreground uppercase tracking-wider">套餐</th>
                    <th className="px-4 py-3 text-left text-xs font-semibold text-muted-foreground uppercase tracking-wider">周期</th>
                    <th className="px-4 py-3 text-left text-xs font-semibold text-muted-foreground uppercase tracking-wider">状态</th>
                    <th className="px-4 py-3 text-left text-xs font-semibold text-muted-foreground uppercase tracking-wider">到期时间</th>
                    <th className="px-4 py-3 text-right text-xs font-semibold text-muted-foreground uppercase tracking-wider">操作</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {data.list.map((member) => (
                    <MemberRow key={member.id} member={member} onRefresh={fetchMembers} />
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {data && data.total > 0 && (
            <AdminPagination
              total={data.total}
              page={Math.min(page, Math.max(1, totalPages))}
              pageSize={pageSize}
              pageSizes={[10, 20, 50]}
              onPageChange={(nextPage) => updateQuery({ page: nextPage }, { pageSize: '10' })}
              onPageSizeChange={(size) => updateQuery({ pageSize: size, page: 1 }, { pageSize: '10' })}
            />
          )}
        </CardContent>
      </Card>
    </div>
  )
}

function MemberRow({ member, onRefresh }: { member: AdminMember; onRefresh: () => void }) {
  const { searchParams, updateQuery } = useAdminQueryPatch()
  const detailOpen = searchParams.get('userId') === member.userId
  const [cancelOpen, setCancelOpen] = useState(false)
  const [detail, setDetail] = useState<AdminMemberDetail | null>(null)
  const [detailLoading, setDetailLoading] = useState(false)
  const [cancelling, setCancelling] = useState(false)

  const isActive = member.status === 'active' && new Date(member.expiredAt) > new Date()

  const openDetail = async () => {
    updateQuery({ userId: member.userId }, { pageSize: '10' })
    setDetailLoading(true)
    try {
      const d = await getMemberDetail(member.userId)
      setDetail(d)
    } catch {
      setDetail(null)
    } finally {
      setDetailLoading(false)
    }
  }

  const closeDetail = () => {
    updateQuery({ userId: null }, { pageSize: '10' })
    setDetail(null)
  }

  useEffect(() => {
    if (!detailOpen || detail?.user.id === member.userId) return
    void openDetail()
    // Restore the member dialog from the route after refresh.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detailOpen, member.userId])

  const handleCancel = async () => {
    setCancelling(true)
    try {
      await cancelMembership(member.userId)
      setCancelOpen(false)
      closeDetail()
      toast.success('已取消会员权益')
      onRefresh()
    } catch {
      toast.error('取消会员失败，请稍后重试')
    } finally {
      setCancelling(false)
    }
  }

  return (
    <>
      <tr className="transition-colors hover:bg-muted/30 cursor-pointer" onClick={openDetail}>
        <td className="px-4 py-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className={cn(
              'flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-full text-sm font-semibold',
              isActive ? 'bg-emerald-500/15 text-emerald-600' : 'bg-muted text-muted-foreground'
            )}>
              {member.user.name?.[0]?.toUpperCase() || member.user.email[0].toUpperCase()}
            </div>
            <div className="min-w-0">
              <p className="text-sm font-medium truncate">{member.user.name || '未命名'}</p>
              <p className="text-xs text-muted-foreground truncate">{member.user.email}</p>
            </div>
          </div>
        </td>
        <td className="px-4 py-3">
          <Badge variant={member.plan.level === 'advanced' ? 'default' : 'secondary'} className="text-xs">
            {member.plan.name}
          </Badge>
        </td>
        <td className="px-4 py-3">
          <p className="text-sm">{billingCycleLabel(member.rcProductId, member.order?.billingCycle)}</p>
          {member.pendingProductId && (
            <p className="text-xs text-amber-600">到期后改{billingCycleLabel(member.pendingProductId)}</p>
          )}
        </td>
        <td className="px-4 py-3">
          <div className="flex flex-wrap items-center gap-1">
            <Badge
              variant={isActive ? 'default' : 'secondary'}
              className={cn('text-xs', isActive && 'bg-emerald-500/15 text-emerald-700 hover:bg-emerald-500/15')}
            >
              {isActive ? '生效中' : member.status === 'cancelled' ? '已取消' : '已过期'}
            </Badge>
            {member.rcProductId && (
              <Badge variant="outline" className="text-[10px]">
                {member.autoRenew ? '自动续费' : '到期停止'}
              </Badge>
            )}
          </div>
        </td>
        <td className="px-4 py-3 text-sm text-muted-foreground">
          {formatDateTime(member.expiredAt)}
        </td>
        <td className="px-4 py-3 text-right">
          <MembershipEditor userId={member.userId} name={member.user.name || member.user.email} onSaved={() => { setDetail(null); onRefresh() }} />
          <Button variant="ghost" size="sm" className="h-8 text-xs" onClick={(e) => { e.stopPropagation(); openDetail() }}>
            详情
          </Button>
        </td>
      </tr>

      {/* 详情弹窗 */}
      <Dialog open={detailOpen} onOpenChange={(open) => { if (!open) closeDetail() }}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>会员详情</DialogTitle>
            <DialogDescription>查看会员订阅和订单记录</DialogDescription>
          </DialogHeader>

          {detailLoading ? (
            <div className="space-y-3 py-4">
              <Skeleton className="h-16 w-full" />
              <Skeleton className="h-8 w-full" />
              <Skeleton className="h-8 w-full" />
            </div>
          ) : detail ? (
            <div className="space-y-4 py-2">
              {/* 用户信息 */}
              <div className="flex items-center gap-4">
                <div className={cn(
                  'flex h-14 w-14 flex-shrink-0 items-center justify-center rounded-full text-xl font-bold',
                  isActive ? 'bg-emerald-500/15 text-emerald-600' : 'bg-muted text-muted-foreground'
                )}>
                  {detail.user.name?.[0]?.toUpperCase() || detail.user.email[0].toUpperCase()}
                </div>
                <div>
                  <div className="flex items-center gap-2">
                    <p className="text-lg font-semibold">{detail.user.name || '未命名'}</p>
                    <Badge variant={isActive ? 'default' : 'secondary'} className="text-xs">
                      {isActive ? '生效中' : '已过期'}
                    </Badge>
                  </div>
                  <div className="flex items-center gap-3 text-sm text-muted-foreground mt-1">
                    <span className="flex items-center gap-1"><Mail className="h-3.5 w-3.5" />{detail.user.email}</span>
                  </div>
                </div>
              </div>

              {/* 订阅信息 */}
              <div className="rounded-xl border p-4 space-y-2">
                <p className="text-sm font-medium">订阅信息</p>
                <div className="grid grid-cols-2 gap-2 text-sm">
                  <span className="text-muted-foreground">套餐</span>
                  <span className="font-medium">{detail.plan.name}</span>
                  <span className="text-muted-foreground">周期</span>
                  <span>{billingCycleLabel(detail.rcProductId, detail.order?.billingCycle)}</span>
                  <span className="text-muted-foreground">续费</span>
                  <span>{detail.rcProductId ? (detail.autoRenew ? '自动续费' : '到期停止') : '--'}</span>
                  <span className="text-muted-foreground">开通时间</span>
                  <span className="flex items-center gap-1">
                    <Calendar className="h-3.5 w-3.5 text-muted-foreground" />
                    {formatDateTime(detail.startedAt)}
                  </span>
                  <span className="text-muted-foreground">到期时间</span>
                  <span>{formatDateTime(detail.expiredAt)}</span>
                  {detail.pendingProductId && (
                    <>
                      <span className="text-muted-foreground">到期后</span>
                      <span>改为{billingCycleLabel(detail.pendingProductId)}</span>
                    </>
                  )}
                  {detail.cancelledAt && (
                    <>
                      <span className="text-muted-foreground">取消时间</span>
                      <span>{formatDateTime(detail.cancelledAt)}</span>
                    </>
                  )}
                  {detail.rcProductId && (
                    <>
                      <span className="text-muted-foreground">商品</span>
                      <span className="break-all text-xs">{detail.rcProductId}</span>
                    </>
                  )}
                </div>
              </div>

              <div className="space-y-2">
                <p className="text-sm font-medium">购买记录</p>
                {(detail.purchases ?? []).length === 0 ? (
                  <p className="text-xs text-muted-foreground">暂无购买记录</p>
                ) : (
                  <div className="divide-y divide-border rounded-xl border">
                    {(detail.purchases ?? []).map((purchase) => (
                      <div key={purchase.id} className="grid grid-cols-3 gap-2 p-3 text-xs">
                        <span className="font-medium">
                          {purchase.kind === 'yearly' ? '年费' : purchase.kind === 'monthly' ? '月费' : '赠送'}
                        </span>
                        <span className="text-muted-foreground">购买 {formatDateTime(purchase.purchasedAt)}</span>
                        <span className="text-muted-foreground">到期 {formatDateTime(purchase.expiresAt)}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* 订单记录 */}
              {detail.orders.length > 0 && (
                <div className="space-y-2">
                  <p className="text-sm font-medium">支付记录</p>
                  <div className="rounded-xl border divide-y divide-border">
                    {detail.orders.map((order) => (
                      <div key={order.id} className="flex items-center justify-between p-3 text-sm">
                        <div>
                          <p className="font-mono text-xs">{order.orderNo}</p>
                          <p className="text-xs text-muted-foreground">
                            {new Date(order.createdAt).toLocaleString('zh-CN')}
                          </p>
                        </div>
                        <div className="text-right">
                          <p className="font-medium">¥{(order.amount / 100).toFixed(2)}</p>
                          <Badge
                            variant={order.status === 'paid' ? 'default' : 'secondary'}
                            className="text-xs mt-1"
                          >
                            {order.status === 'paid' ? '已支付' : order.status === 'pending' ? '待支付' : order.status}
                          </Badge>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* 取消订阅 */}
              {isActive && (
                <div className="rounded-xl border border-destructive/30 p-4">
                  <p className="text-sm font-medium text-destructive mb-2">取消订阅</p>
                  <p className="text-xs text-muted-foreground mb-3">
                    取消后立即收回本站会员权益，可通过“设置会员”重新开通。此操作不会停止商店订阅扣费，后续订阅同步可能更新会员状态。
                  </p>
                  <Button variant="destructive" size="sm" onClick={() => setCancelOpen(true)}>
                    <Ban className="mr-2 h-4 w-4" />
                    取消会员
                  </Button>
                </div>
              )}
            </div>
          ) : (
            <div className="py-8 text-center text-sm text-muted-foreground">加载失败</div>
          )}
        </DialogContent>
      </Dialog>

      {/* 取消确认弹窗 */}
      <Dialog open={cancelOpen} onOpenChange={setCancelOpen}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>确认取消会员</DialogTitle>
            <DialogDescription>
              确定要取消 <span className="font-semibold text-foreground">{member.user.name || member.user.email}</span> 的会员吗？确认后立即收回本站会员权益。
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setCancelOpen(false)}>返回</Button>
            <Button variant="destructive" onClick={handleCancel} disabled={cancelling}>
              {cancelling && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              确认取消
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
