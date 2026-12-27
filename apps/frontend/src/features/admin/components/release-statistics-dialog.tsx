import { useEffect, useState } from 'react'
import { ChartNoAxesColumn } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog'
import { Skeleton } from '@/components/ui/skeleton'
import { get } from '@/lib/request'

const statistics = {
  'app-releases': {
    title: '安装包统计',
    description: '下载请求包含重复请求。传输完成指服务端完成文件发送，实际安装需要客户端上报。',
    metrics: [
      { key: 'downloadRequests', label: '下载请求次数' },
      { key: 'completedDownloads', label: '传输完成次数' },
    ],
  },
  'mobile-bundles': {
    title: '热更新包统计',
    description: '每次返回更新链接记一次下发。使用人数按登录用户的最近一次更新检查去重，仅计入能从平台和版本唯一匹配的热更新包。',
    metrics: [
      { key: 'offerCount', label: '更新下发次数' },
      { key: 'recentUsers', label: '近 7 天上报使用人数' },
    ],
  },
}

type ReleaseKind = keyof typeof statistics

function StatisticsContent({ kind, id }: { kind: ReleaseKind; id: string }) {
  const [counts, setCounts] = useState<Record<string, number> | null>(null)
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    let active = true
    get<Record<string, number>>(
      `/admin/${kind}/${encodeURIComponent(id)}/stats`,
      undefined,
      { failureCooldownMs: 0 },
    )
      .then((result) => {
        if (active) setCounts(result)
      })
      .catch(() => {
        if (active) setFailed(true)
      })
    return () => { active = false }
  }, [kind, id, attempt])

  if (failed) {
    return (
      <div role="alert" className="flex items-center justify-between gap-3 text-sm">
        <span>统计加载失败</span>
        <Button variant="outline" size="sm" onClick={() => {
          setFailed(false)
          setAttempt((previous) => previous + 1)
        }}>
          重试
        </Button>
      </div>
    )
  }

  return (
    <dl className="grid grid-cols-2 gap-3" aria-busy={!counts}>
      {statistics[kind].metrics.map(({ key, label }) => (
        <div key={key} className="flex flex-col gap-2 rounded-md border p-3">
          <dt className="text-sm text-muted-foreground">{label}</dt>
          <dd className="text-2xl font-semibold tabular-nums">
            {counts ? counts[key]?.toLocaleString() ?? '—' : <Skeleton className="h-8 w-16" />}
          </dd>
        </div>
      ))}
    </dl>
  )
}

export function ReleaseStatisticsDialog({ kind, id, label }: {
  kind: ReleaseKind
  id: string
  label: string
}) {
  const { title, description } = statistics[kind]

  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button variant="ghost" size="icon" title="统计" aria-label={`查看 ${label} 的统计`}>
          <ChartNoAxesColumn data-icon="inline-start" />
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{title} · {label}</DialogTitle>
          <DialogDescription>{description} 数据从功能上线后开始采集。</DialogDescription>
        </DialogHeader>
        <StatisticsContent kind={kind} id={id} />
      </DialogContent>
    </Dialog>
  )
}
