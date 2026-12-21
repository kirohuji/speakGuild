import React, { useCallback, useEffect, useMemo, useState } from 'react'
import {
  Activity,
  BarChart3,
  Brain,
  Calendar,
  Clapperboard,
  Crown,
  DollarSign,
  MessageSquare,
  Puzzle,
  RefreshCw,
  Repeat,
  TrendingUp,
  UserMinus,
  Users,
  Zap,
} from 'lucide-react'
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { cn } from '@/lib/cn'
import { get } from '@/lib/request'
import { getAiUsageStats, type AiUsageStats } from '@/features/admin/api'
import { readQueryText, useAdminQueryPatch } from '@/features/admin/lib/admin-query'

interface TrendPoint {
  date: string
  amount?: number
  count?: number
}

interface TopScene {
  id: string
  name: string
  sessionCount: number
}

interface DashboardStats {
  userCount: number
  todayActiveUsers: number
  monthlyActiveUsers: number
  newUsersThisWeek: number
  paidUserCount: number
  activeSubscriberCount: number
  conversionRate: number
  d1Retention: number
  d7Retention: number
  d1CohortSize: number
  d7CohortSize: number
  mrr: number
  churnRate: number
  churnedThisMonth: number
  avgLtv: number
  totalRevenue: number
  monthRevenue: number
  todayRevenue: number
  totalSessionCount: number
  todaySessionCount: number
  totalScriptCount: number
  sceneCount: number
  chunkCount: number
  revenueTrend: TrendPoint[]
  sessionTrend: TrendPoint[]
  activityTrend: TrendPoint[]
  topScenes: TopScene[]
}

async function getDashboardStats(): Promise<DashboardStats> {
  return get('/admin/stats/dashboard')
}

const fmtInt = (n: number | undefined | null) => (n != null ? n.toLocaleString() : '—')

const fmtMoney = (cents: number) => {
  const yuan = cents / 100
  if (yuan >= 10000) return `¥${(yuan / 10000).toFixed(1)}万`
  return `¥${yuan.toFixed(0)}`
}

const pct = (n: number) => `${(n || 0).toFixed(1)}%`

type Accent = 'blue' | 'emerald' | 'amber' | 'violet' | 'rose' | 'cyan'

const accentMap: Record<Accent, string> = {
  blue: 'bg-blue-500/10 text-blue-600 dark:text-blue-400',
  emerald: 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400',
  amber: 'bg-amber-500/10 text-amber-600 dark:text-amber-400',
  violet: 'bg-violet-500/10 text-violet-600 dark:text-violet-400',
  rose: 'bg-rose-500/10 text-rose-600 dark:text-rose-400',
  cyan: 'bg-cyan-500/10 text-cyan-600 dark:text-cyan-400',
}

function StatCard({
  icon: Icon,
  label,
  value,
  hint,
  accent = 'blue',
}: {
  icon: React.ComponentType<{ className?: string }>
  label: string
  value: string
  hint?: string
  accent?: Accent
}) {
  return (
    <Card className="shadow-none">
      <CardContent className="flex items-start gap-3 p-4">
        <div className={cn('flex size-9 shrink-0 items-center justify-center rounded-lg', accentMap[accent])}>
          <Icon className="size-4" />
        </div>
        <div className="min-w-0 flex-1">
          <p className="text-xs text-muted-foreground">{label}</p>
          <p className="mt-0.5 text-xl font-semibold tracking-tight tabular-nums">{value}</p>
          {hint ? <p className="mt-1 truncate text-[11px] text-muted-foreground">{hint}</p> : null}
        </div>
      </CardContent>
    </Card>
  )
}

function ChartTooltip({ active, payload, label, prefix }: any) {
  if (!active || !payload?.length) return null
  return (
    <div className="rounded-lg border bg-card px-3 py-2 text-xs shadow-md">
      <p className="mb-0.5 font-medium text-muted-foreground">{label}</p>
      {payload.map((p: any, i: number) => (
        <p key={i} className="font-semibold text-foreground">
          {p.name ? `${p.name}: ` : ''}
          {prefix || ''}
          {typeof p.value === 'number' ? p.value.toLocaleString() : p.value}
        </p>
      ))}
    </div>
  )
}

function ChartCard({
  title,
  description,
  children,
  empty,
  className,
}: {
  title: string
  description?: string
  children: React.ReactNode
  empty?: boolean
  className?: string
}) {
  return (
    <Card className={cn('shadow-none', className)}>
      <CardHeader className="pb-2">
        <CardTitle className="text-sm font-medium">{title}</CardTitle>
        {description ? <CardDescription className="text-xs">{description}</CardDescription> : null}
      </CardHeader>
      <CardContent className="pl-2">
        {empty ? (
          <p className="py-16 text-center text-sm text-muted-foreground">暂无数据</p>
        ) : (
          children
        )}
      </CardContent>
    </Card>
  )
}

export function AdminAnalyticsPage() {
  const { searchParams, updateQuery } = useAdminQueryPatch()
  const tab = ['overview', 'growth', 'revenue', 'product', 'ai'].includes(readQueryText(searchParams.get('tab'))) ? readQueryText(searchParams.get('tab')) : 'overview'
  const [stats, setStats] = useState<DashboardStats | null>(null)
  const [aiStats, setAiStats] = useState<AiUsageStats | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const fetchStats = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const [data, aiData] = await Promise.all([getDashboardStats(), getAiUsageStats()])
      setStats(data)
      setAiStats(aiData)
    } catch {
      setError('加载统计数据失败')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void fetchStats()
  }, [fetchStats])

  const charts = useMemo(() => {
    if (!stats) return null
    const activityData = (stats.activityTrend || []).map((d) => ({
      date: d.date?.slice(5),
      DAU: d.count || 0,
    }))
    const revenueData = (stats.revenueTrend || []).map((d) => ({
      date: d.date?.slice(5),
      收入: (d.amount || 0) / 100,
    }))
    const sessionData = (stats.sessionTrend || []).map((d) => ({
      date: d.date?.slice(5),
      会话: d.count || 0,
    }))
    const retentionData = [
      { name: 'D1', value: stats.d1Retention, fill: '#06b6d4' },
      { name: 'D7', value: stats.d7Retention, fill: '#8b5cf6' },
    ]
    const funnelData = [
      { name: '注册用户', value: stats.userCount, fill: '#3b82f6' },
      { name: '月活跃', value: stats.monthlyActiveUsers, fill: '#0ea5e9' },
      { name: '历史付费', value: stats.paidUserCount, fill: '#f59e0b' },
      { name: '有效订阅', value: stats.activeSubscriberCount, fill: '#10b981' },
    ]
    const sceneData = (stats.topScenes || []).slice(0, 8).map((s) => ({
      name: s.name.length > 10 ? `${s.name.slice(0, 10)}…` : s.name,
      fullName: s.name,
      次数: s.sessionCount,
    }))
    return { activityData, revenueData, sessionData, retentionData, funnelData, sceneData }
  }, [stats])

  if (loading) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-8 w-48" />
        <Skeleton className="h-10 w-full max-w-xl" />
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {Array.from({ length: 4 }).map((_, i) => (
            <Skeleton key={i} className="h-24" />
          ))}
        </div>
        <div className="grid gap-4 lg:grid-cols-2">
          <Skeleton className="h-72" />
          <Skeleton className="h-72" />
        </div>
      </div>
    )
  }

  if (error || !stats || !charts) {
    return (
      <div className="flex flex-col items-center justify-center py-20 text-center">
        <BarChart3 className="mb-4 size-12 text-muted-foreground/50" />
        <p className="text-sm text-muted-foreground">{error || '暂无数据'}</p>
      </div>
    )
  }

  const dauMau = stats.monthlyActiveUsers > 0
    ? Math.round((stats.todayActiveUsers / stats.monthlyActiveUsers) * 1000) / 10
    : 0

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">数据统计</h1>
          <p className="text-sm text-muted-foreground">按主题查看活跃、收入、产品与 AI 用量</p>
        </div>
        <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <Calendar className="size-3.5" />
          实时汇总
        </p>
      </div>

      <Tabs value={tab} onValueChange={(value) => updateQuery({ tab: value }, { tab: 'overview' })} className="space-y-4">
        <TabsList className="grid h-auto w-full grid-cols-2 gap-1 sm:grid-cols-5 sm:gap-0">
          <TabsTrigger value="overview">总览</TabsTrigger>
          <TabsTrigger value="growth">增长</TabsTrigger>
          <TabsTrigger value="revenue">收入</TabsTrigger>
          <TabsTrigger value="product">产品</TabsTrigger>
          <TabsTrigger value="ai">AI</TabsTrigger>
        </TabsList>

        {/* ─── 总览 ───────────────────────────────────────── */}
        <TabsContent value="overview" className="m-0 space-y-4">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <StatCard icon={Activity} label="今日 DAU" value={fmtInt(stats.todayActiveUsers)} hint={`DAU/MAU ${pct(dauMau)}`} accent="emerald" />
            <StatCard icon={DollarSign} label="MRR" value={fmtMoney(stats.mrr)} hint={`有效订阅 ${fmtInt(stats.activeSubscriberCount)}`} accent="amber" />
            <StatCard icon={RefreshCw} label="D1 留存" value={pct(stats.d1Retention)} hint={`cohort ${fmtInt(stats.d1CohortSize)}`} accent="cyan" />
            <StatCard icon={Crown} label="付费转化" value={pct(stats.conversionRate)} hint={`付费 ${fmtInt(stats.paidUserCount)} / ${fmtInt(stats.userCount)}`} accent="violet" />
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            <ChartCard title="近 30 天 DAU" description="练习活跃用户数" empty={!charts.activityData.length}>
              <ResponsiveContainer width="100%" height={260}>
                <AreaChart data={charts.activityData}>
                  <defs>
                    <linearGradient id="overviewDau" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#10b981" stopOpacity={0.28} />
                      <stop offset="95%" stopColor="#10b981" stopOpacity={0} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" className="stroke-muted" />
                  <XAxis dataKey="date" tick={{ fontSize: 11 }} />
                  <YAxis tick={{ fontSize: 11 }} allowDecimals={false} />
                  <Tooltip content={<ChartTooltip />} />
                  <Area type="monotone" dataKey="DAU" stroke="#10b981" strokeWidth={2} fill="url(#overviewDau)" />
                </AreaChart>
              </ResponsiveContainer>
            </ChartCard>

            <ChartCard title="近 30 天收入" description="单位：元" empty={!charts.revenueData.length}>
              <ResponsiveContainer width="100%" height={260}>
                <AreaChart data={charts.revenueData}>
                  <defs>
                    <linearGradient id="overviewRev" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#f59e0b" stopOpacity={0.28} />
                      <stop offset="95%" stopColor="#f59e0b" stopOpacity={0} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" className="stroke-muted" />
                  <XAxis dataKey="date" tick={{ fontSize: 11 }} />
                  <YAxis tick={{ fontSize: 11 }} />
                  <Tooltip content={<ChartTooltip prefix="¥" />} />
                  <Area type="monotone" dataKey="收入" stroke="#f59e0b" strokeWidth={2} fill="url(#overviewRev)" />
                </AreaChart>
              </ResponsiveContainer>
            </ChartCard>
          </div>

          <ChartCard title="用户漏斗" description="注册 → 月活 → 历史付费 → 有效订阅">
            <ResponsiveContainer width="100%" height={240}>
              <BarChart data={charts.funnelData} layout="vertical" margin={{ left: 16, right: 16 }}>
                <CartesianGrid strokeDasharray="3 3" className="stroke-muted" horizontal={false} />
                <XAxis type="number" tick={{ fontSize: 11 }} allowDecimals={false} />
                <YAxis type="category" dataKey="name" width={72} tick={{ fontSize: 11 }} />
                <Tooltip content={<ChartTooltip />} />
                <Bar dataKey="value" name="人数" radius={[0, 4, 4, 0]}>
                  {charts.funnelData.map((entry) => (
                    <Cell key={entry.name} fill={entry.fill} />
                  ))}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </ChartCard>
        </TabsContent>

        {/* ─── 增长 ───────────────────────────────────────── */}
        <TabsContent value="growth" className="m-0 space-y-4">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <StatCard icon={Activity} label="DAU" value={fmtInt(stats.todayActiveUsers)} hint={`粘性 ${pct(dauMau)}`} accent="emerald" />
            <StatCard icon={Users} label="MAU" value={fmtInt(stats.monthlyActiveUsers)} hint="近 30 天去重" accent="blue" />
            <StatCard icon={RefreshCw} label="D1 留存" value={pct(stats.d1Retention)} hint={`昨日注册 ${fmtInt(stats.d1CohortSize)}`} accent="cyan" />
            <StatCard icon={Repeat} label="D7 留存" value={pct(stats.d7Retention)} hint={`7 日前注册 ${fmtInt(stats.d7CohortSize)}`} accent="violet" />
          </div>

          <div className="grid gap-4 lg:grid-cols-[1.4fr_1fr]">
            <ChartCard title="DAU 趋势" description="练习活跃日用户" empty={!charts.activityData.length}>
              <ResponsiveContainer width="100%" height={280}>
                <AreaChart data={charts.activityData}>
                  <defs>
                    <linearGradient id="growthDau" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#0ea5e9" stopOpacity={0.28} />
                      <stop offset="95%" stopColor="#0ea5e9" stopOpacity={0} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" className="stroke-muted" />
                  <XAxis dataKey="date" tick={{ fontSize: 11 }} />
                  <YAxis tick={{ fontSize: 11 }} allowDecimals={false} />
                  <Tooltip content={<ChartTooltip />} />
                  <Area type="monotone" dataKey="DAU" stroke="#0ea5e9" strokeWidth={2} fill="url(#growthDau)" />
                </AreaChart>
              </ResponsiveContainer>
            </ChartCard>

            <ChartCard title="留存对比" description="单日 cohort 回访率">
              <ResponsiveContainer width="100%" height={280}>
                <BarChart data={charts.retentionData}>
                  <CartesianGrid strokeDasharray="3 3" className="stroke-muted" />
                  <XAxis dataKey="name" tick={{ fontSize: 12 }} />
                  <YAxis tick={{ fontSize: 11 }} domain={[0, 100]} unit="%" />
                  <Tooltip content={<ChartTooltip prefix="" />} />
                  <Bar dataKey="value" name="留存率%" radius={[6, 6, 0, 0]}>
                    {charts.retentionData.map((entry) => (
                      <Cell key={entry.name} fill={entry.fill} />
                    ))}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </ChartCard>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <StatCard icon={Users} label="总用户" value={fmtInt(stats.userCount)} hint={`本周新增 ${fmtInt(stats.newUsersThisWeek)}`} accent="blue" />
            <StatCard icon={Activity} label="今日练习会话" value={fmtInt(stats.todaySessionCount)} hint={`累计 ${fmtInt(stats.totalSessionCount)}`} accent="violet" />
          </div>
        </TabsContent>

        {/* ─── 收入 ───────────────────────────────────────── */}
        <TabsContent value="revenue" className="m-0 space-y-4">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <StatCard icon={DollarSign} label="MRR" value={fmtMoney(stats.mrr)} hint={`订阅 ${fmtInt(stats.activeSubscriberCount)}`} accent="emerald" />
            <StatCard icon={UserMinus} label="Churn" value={pct(stats.churnRate)} hint={`本月流失 ${fmtInt(stats.churnedThisMonth)}`} accent="rose" />
            <StatCard icon={TrendingUp} label="粗算 LTV" value={fmtMoney(stats.avgLtv)} hint="总收入 ÷ 付费用户" accent="violet" />
            <StatCard icon={Crown} label="转化率" value={pct(stats.conversionRate)} hint={`付费 ${fmtInt(stats.paidUserCount)}`} accent="amber" />
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            <ChartCard title="收入趋势" description="近 30 天实收（元）" empty={!charts.revenueData.length} className="lg:col-span-2">
              <ResponsiveContainer width="100%" height={280}>
                <AreaChart data={charts.revenueData}>
                  <defs>
                    <linearGradient id="revArea" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#f59e0b" stopOpacity={0.3} />
                      <stop offset="95%" stopColor="#f59e0b" stopOpacity={0} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" className="stroke-muted" />
                  <XAxis dataKey="date" tick={{ fontSize: 11 }} />
                  <YAxis tick={{ fontSize: 11 }} />
                  <Tooltip content={<ChartTooltip prefix="¥" />} />
                  <Area type="monotone" dataKey="收入" stroke="#f59e0b" strokeWidth={2} fill="url(#revArea)" />
                </AreaChart>
              </ResponsiveContainer>
            </ChartCard>
          </div>

          <div className="grid gap-3 sm:grid-cols-3">
            <StatCard icon={DollarSign} label="总收入" value={fmtMoney(stats.totalRevenue)} accent="emerald" />
            <StatCard icon={DollarSign} label="本月收入" value={fmtMoney(stats.monthRevenue)} accent="amber" />
            <StatCard icon={DollarSign} label="今日收入" value={fmtMoney(stats.todayRevenue)} accent="cyan" />
          </div>

          <p className="text-[11px] text-muted-foreground">
            MRR 按有效订阅月费折算（年费÷12）；Churn = 本月取消/过期 ÷（现有效 + 本月流失）；不含 CAC / 毛利率。
          </p>
        </TabsContent>

        {/* ─── 产品 ───────────────────────────────────────── */}
        <TabsContent value="product" className="m-0 space-y-4">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <StatCard icon={Activity} label="练习会话" value={fmtInt(stats.totalSessionCount)} hint={`今日 ${fmtInt(stats.todaySessionCount)}`} accent="violet" />
            <StatCard icon={Clapperboard} label="剧本通关" value={fmtInt(stats.totalScriptCount)} accent="amber" />
            <StatCard icon={Puzzle} label="场景数" value={fmtInt(stats.sceneCount)} accent="rose" />
            <StatCard icon={MessageSquare} label="Chunk" value={fmtInt(stats.chunkCount)} accent="cyan" />
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            <ChartCard title="练习会话趋势" description="近 30 天" empty={!charts.sessionData.length}>
              <ResponsiveContainer width="100%" height={280}>
                <BarChart data={charts.sessionData}>
                  <CartesianGrid strokeDasharray="3 3" className="stroke-muted" />
                  <XAxis dataKey="date" tick={{ fontSize: 11 }} />
                  <YAxis tick={{ fontSize: 11 }} allowDecimals={false} />
                  <Tooltip content={<ChartTooltip />} />
                  <Bar dataKey="会话" fill="#10b981" radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </ChartCard>

            <ChartCard title="热门场景" description="按练习会话数" empty={!charts.sceneData.length}>
              <ResponsiveContainer width="100%" height={280}>
                <BarChart data={charts.sceneData} layout="vertical" margin={{ left: 8, right: 12 }}>
                  <CartesianGrid strokeDasharray="3 3" className="stroke-muted" horizontal={false} />
                  <XAxis type="number" tick={{ fontSize: 11 }} allowDecimals={false} />
                  <YAxis type="category" dataKey="name" width={88} tick={{ fontSize: 10 }} />
                  <Tooltip
                    content={({ active, payload }) => {
                      if (!active || !payload?.length) return null
                      const row = payload[0]?.payload as { fullName?: string; 次数?: number }
                      return (
                        <div className="rounded-lg border bg-card px-3 py-2 text-xs shadow-md">
                          <p className="font-medium">{row.fullName}</p>
                          <p className="font-semibold tabular-nums">{fmtInt(row.次数)} 次</p>
                        </div>
                      )
                    }}
                  />
                  <Bar dataKey="次数" fill="#8b5cf6" radius={[0, 4, 4, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </ChartCard>
          </div>
        </TabsContent>

        {/* ─── AI ─────────────────────────────────────────── */}
        <TabsContent value="ai" className="m-0 space-y-4">
          {!aiStats ? (
            <Card className="shadow-none">
              <CardContent className="py-16 text-center text-sm text-muted-foreground">
                暂无 AI 用量数据
              </CardContent>
            </Card>
          ) : (
            <>
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <StatCard icon={MessageSquare} label="今日对话判定" value={fmtInt(aiStats.overview.todayDialogue)} hint={`本周 ${fmtInt(aiStats.overview.weekDialogue)}`} accent="violet" />
                <StatCard icon={BarChart3} label="今日汇总分析" value={fmtInt(aiStats.overview.todaySummary)} hint={`本周 ${fmtInt(aiStats.overview.weekSummary)}`} accent="blue" />
                <StatCard icon={Zap} label="今日 Token" value={fmtInt(aiStats.overview.todayTokens)} hint={`本月 ${fmtInt(aiStats.overview.monthTokens)}`} accent="amber" />
                <StatCard icon={Brain} label="单词缓存" value={fmtInt(aiStats.overview.totalCachedWords)} hint="重复查询零成本" accent="emerald" />
              </div>

              <div className="grid gap-4 lg:grid-cols-2">
                <ChartCard title="AI 调用趋势" description="近 30 天">
                  <ResponsiveContainer width="100%" height={280}>
                    <BarChart data={aiStats.trend}>
                      <CartesianGrid strokeDasharray="3 3" className="stroke-muted" />
                      <XAxis dataKey="date" tick={{ fontSize: 10 }} tickFormatter={(v) => String(v).slice(5)} />
                      <YAxis tick={{ fontSize: 10 }} />
                      <Tooltip content={<ChartTooltip />} />
                      <Bar dataKey="dialogue" name="对话判定" fill="#8b5cf6" radius={[3, 3, 0, 0]} />
                      <Bar dataKey="summary" name="汇总分析" fill="#3b82f6" radius={[3, 3, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </ChartCard>

                <ChartCard title="调用结构" description="本月对话 vs 汇总">
                  <ResponsiveContainer width="100%" height={280}>
                    <PieChart>
                      <Pie
                        data={[
                          { name: '对话判定', value: aiStats.overview.monthDialogue, fill: '#8b5cf6' },
                          { name: '汇总分析', value: aiStats.overview.monthSummary, fill: '#3b82f6' },
                        ]}
                        dataKey="value"
                        nameKey="name"
                        cx="50%"
                        cy="50%"
                        innerRadius={58}
                        outerRadius={90}
                        paddingAngle={3}
                      >
                        <Cell fill="#8b5cf6" />
                        <Cell fill="#3b82f6" />
                      </Pie>
                      <Tooltip content={<ChartTooltip />} />
                    </PieChart>
                  </ResponsiveContainer>
                </ChartCard>
              </div>

              <Card className="shadow-none">
                <CardHeader className="pb-2">
                  <CardTitle className="text-sm font-medium">Top AI 用户（近 30 天）</CardTitle>
                </CardHeader>
                <CardContent>
                  <div className="max-h-[320px] overflow-y-auto">
                    <table className="w-full text-xs">
                      <thead>
                        <tr className="border-b border-border">
                          <th className="py-2 text-left font-medium text-muted-foreground">用户</th>
                          <th className="py-2 text-right font-medium text-muted-foreground">对话</th>
                          <th className="py-2 text-right font-medium text-muted-foreground">汇总</th>
                          <th className="py-2 text-right font-medium text-muted-foreground">Tokens</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-border">
                        {aiStats.topUsers.map((u, i) => (
                          <tr key={u.userId} className="hover:bg-muted/20">
                            <td className="py-2">
                              <span className="mr-2 text-muted-foreground">{i + 1}.</span>
                              {u.name || u.email}
                            </td>
                            <td className="py-2 text-right tabular-nums">{u.dialogue}</td>
                            <td className="py-2 text-right tabular-nums">{u.summary}</td>
                            <td className="py-2 text-right font-semibold tabular-nums">{fmtInt(u.tokens)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </CardContent>
              </Card>
            </>
          )}
        </TabsContent>
      </Tabs>
    </div>
  )
}
