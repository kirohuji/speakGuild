import { useCallback, useEffect, useMemo, useState, type ComponentType } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ArrowLeft,
  BookOpen,
  CalendarCheck,
  Copy,
  CreditCard,
  Flag,
  Gift,
  KeyRound,
  LogIn,
  LogOut,
  MessageSquare,
  Mic,
  ScrollText,
  Search,
  ShieldAlert,
  Smartphone,
  Trash2,
  UserRound,
  Users,
} from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Select, SelectItem } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Badge } from '@/components/ui/badge';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { Separator } from '@/components/ui/separator';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@/components/ui/tooltip';
import { cn } from '@/lib/cn';
import { useAuth } from '@/providers/auth-provider';
import { AdminPagination } from '@/features/admin/components/admin-pagination';
import {
  listOperationLogs,
  type OperationLogItem,
  type OperationLogsResult,
} from '@/features/admin/api-operation-logs';
import {
  actionCategory,
  actionLabel,
  actionTone,
  actionVerb,
  categoryLabel,
  countCategories,
  describeMetaChips,
  describeTarget,
  describeUserAgent,
  formatDateTime,
  formatRelativeTime,
  groupLogsByDate,
  OPERATION_LOG_ACTION_GROUPS,
  userInitials,
  userLabel,
  type OperationLogCategory,
  type OperationLogTone,
} from '@/features/admin/operation-log-display';

const CATEGORY_ICON: Record<OperationLogCategory, ComponentType<{ className?: string }>> = {
  account: KeyRound,
  learning: BookOpen,
  practice: Mic,
  billing: CreditCard,
  community: Users,
  points: CalendarCheck,
  feedback: MessageSquare,
  referral: Gift,
  other: ScrollText,
};

const ACTION_ICON: Record<string, ComponentType<{ className?: string }>> = {
  'auth.login': LogIn,
  'auth.logout': LogOut,
  'auth.signup': UserRound,
  'auth.session_revoke_others': Smartphone,
  'community.work_delete': Trash2,
  'community.work_report': Flag,
  'account.delete_request': Trash2,
};

function toneClass(tone: OperationLogTone) {
  if (tone === 'danger') return 'bg-destructive/10 text-destructive';
  if (tone === 'success') return 'bg-primary/10 text-primary';
  if (tone === 'muted') return 'bg-muted text-muted-foreground';
  return 'bg-secondary text-secondary-foreground';
}

function badgeVariant(tone: OperationLogTone): 'secondary' | 'destructive' | 'success' | 'outline' {
  if (tone === 'danger') return 'destructive';
  if (tone === 'success') return 'success';
  if (tone === 'muted') return 'outline';
  return 'secondary';
}

async function copyText(value: string, successMessage: string) {
  try {
    await navigator.clipboard.writeText(value);
    toast.success(successMessage);
  } catch {
    toast.error('复制失败');
  }
}

function DetailRow({ label, value, copyValue }: { label: string; value: string; copyValue?: string | null }) {
  return (
    <div className="flex items-start justify-between gap-3 py-2">
      <span className="shrink-0 text-xs text-muted-foreground">{label}</span>
      <div className="flex min-w-0 items-start gap-1">
        <span className="break-all text-right text-sm">{value}</span>
        {copyValue ? (
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={`复制${label}`}
            onClick={() => void copyText(copyValue, `已复制${label}`)}
          >
            <Copy data-icon="inline-start" />
          </Button>
        ) : null}
      </div>
    </div>
  );
}

function OperationLogCard({
  item,
  onOpen,
}: {
  item: OperationLogItem;
  onOpen: (item: OperationLogItem) => void;
}) {
  const category = actionCategory(item.action);
  const tone = actionTone(item.action);
  const Icon = ACTION_ICON[item.action] ?? CATEGORY_ICON[category];
  const target = describeTarget(item);
  const chips = describeMetaChips(item);

  return (
    <button
      type="button"
      onClick={() => onOpen(item)}
      className="flex w-full gap-3 rounded-2xl border border-border/70 bg-background px-3 py-3 text-left transition-colors hover:bg-muted/40 sm:px-4"
    >
      <div className={cn('mt-0.5 flex size-10 shrink-0 items-center justify-center rounded-xl', toneClass(tone))}>
        <Icon className="size-4" />
      </div>

      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <Avatar className="size-7">
              <AvatarFallback className="text-[11px]">{userInitials(item)}</AvatarFallback>
            </Avatar>
            <div className="min-w-0">
              <p className="truncate text-sm font-medium">
                {userLabel(item)}
                <span className="font-normal text-muted-foreground"> {actionVerb(item.action)}</span>
              </p>
              {item.user?.email ? (
                <p className="truncate text-xs text-muted-foreground">{item.user.email}</p>
              ) : null}
            </div>
          </div>
          <div className="flex shrink-0 flex-col items-end gap-1">
            <span className="text-xs text-muted-foreground" title={formatDateTime(item.createdAt)}>
              {formatRelativeTime(item.createdAt)}
            </span>
            <Badge variant={badgeVariant(tone)}>{actionLabel(item.action)}</Badge>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs text-muted-foreground">作用于</span>
          <Tooltip>
            <TooltipTrigger asChild>
              <span className="inline-flex max-w-full items-center gap-1.5 rounded-full bg-muted px-2.5 py-1 text-xs">
                <span className="font-medium text-foreground">{target.kindLabel}</span>
                <span className="truncate text-muted-foreground">{target.identity}</span>
              </span>
            </TooltipTrigger>
            <TooltipContent>
              <p>{target.hint}</p>
              {target.fullId ? <p className="mt-1 break-all">{target.fullId}</p> : null}
            </TooltipContent>
          </Tooltip>
          <Badge variant="outline">{categoryLabel(category)}</Badge>
        </div>

        {item.summary ? (
          <p className="text-sm text-muted-foreground">{item.summary}</p>
        ) : null}

        {chips.length > 0 ? (
          <div className="flex flex-wrap gap-1.5">
            {chips.map((chip) => (
              <span
                key={chip.key}
                className="inline-flex items-center gap-1 rounded-lg bg-secondary px-2 py-1 text-xs text-secondary-foreground"
              >
                <span className="text-muted-foreground">{chip.label}</span>
                <span className="font-medium">{chip.value}</span>
              </span>
            ))}
          </div>
        ) : null}

        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
          <span>{item.ipAddress ? `IP ${item.ipAddress}` : '未记录 IP'}</span>
          <span>{describeUserAgent(item.userAgent)}</span>
          <span className="text-primary">查看详情</span>
        </div>
      </div>
    </button>
  );
}

export function AdminOperationLogsPage() {
  const { session } = useAuth();
  const navigate = useNavigate();
  const [data, setData] = useState<OperationLogsResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [action, setAction] = useState('');
  const [searchInput, setSearchInput] = useState('');
  const [keyword, setKeyword] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [selected, setSelected] = useState<OperationLogItem | null>(null);

  const fetchData = useCallback(async () => {
    setLoading(true);
    try {
      const result = await listOperationLogs({
        page,
        pageSize,
        action: action || undefined,
        keyword: keyword || undefined,
        from: from || undefined,
        to: to || undefined,
      });
      setData(result);
    } catch {
      setData(null);
    } finally {
      setLoading(false);
    }
  }, [page, pageSize, action, keyword, from, to]);

  useEffect(() => {
    void fetchData();
  }, [fetchData]);

  const grouped = useMemo(() => groupLogsByDate(data?.list ?? []), [data]);
  const categoryCounts = useMemo(() => countCategories(data?.list ?? []), [data]);
  const selectedTarget = selected ? describeTarget(selected) : null;
  const selectedChips = selected ? describeMetaChips(selected) : [];

  if (session && session.user.role !== 'admin') {
    return (
      <div className="flex flex-col items-center justify-center py-20">
        <ShieldAlert className="h-16 w-16 text-muted-foreground/30" />
        <p className="mt-4 text-lg font-semibold text-muted-foreground">需要管理员权限</p>
        <p className="mt-1 text-sm text-muted-foreground/60">您的账号没有访问此页面的权限</p>
        <Button variant="outline" className="mt-6" onClick={() => navigate('/')}>
          <ArrowLeft data-icon="inline-start" />
          返回首页
        </Button>
      </div>
    );
  }

  const handleSearch = () => {
    setPage(1);
    setKeyword(searchInput.trim());
  };

  const totalPages = data ? Math.max(1, Math.ceil(data.total / pageSize)) : 1;

  return (
    <TooltipProvider delayDuration={200}>
      <div className="flex flex-col gap-6">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">操作日志</h1>
          <p className="text-sm text-muted-foreground">按时间查看用户做了什么，以及这次操作作用在哪个对象上</p>
        </div>

        <Card className="shadow-none">
          <CardHeader className="py-4">
            <CardTitle className="text-sm font-medium">筛选</CardTitle>
          </CardHeader>
          <CardContent className="pt-0">
            <div className="flex flex-wrap items-end gap-3">
              <div className="flex min-w-[220px] flex-1 flex-col gap-1.5">
                <label className="text-xs text-muted-foreground">用户关键词</label>
                <div className="flex gap-2">
                  <Input
                    value={searchInput}
                    placeholder="邮箱 / 昵称 / 用户名"
                    onChange={(e) => setSearchInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') handleSearch();
                    }}
                  />
                  <Button variant="outline" onClick={handleSearch}>
                    <Search data-icon="inline-start" />
                    搜索
                  </Button>
                </div>
              </div>
              <div className="flex w-52 flex-col gap-1.5">
                <label className="text-xs text-muted-foreground">动作</label>
                <Select
                  value={action}
                  onChange={(e) => {
                    setAction(e.target.value);
                    setPage(1);
                  }}
                >
                  <SelectItem value="">全部动作</SelectItem>
                  {OPERATION_LOG_ACTION_GROUPS.map((group) => (
                    <optgroup key={group.key} label={group.label}>
                      {group.actions.map((item) => (
                        <SelectItem key={item.value} value={item.value}>
                          {item.label}
                        </SelectItem>
                      ))}
                    </optgroup>
                  ))}
                </Select>
              </div>
              <div className="flex w-44 flex-col gap-1.5">
                <label className="text-xs text-muted-foreground">开始时间</label>
                <Input
                  type="datetime-local"
                  value={from}
                  onChange={(e) => {
                    setFrom(e.target.value);
                    setPage(1);
                  }}
                />
              </div>
              <div className="flex w-44 flex-col gap-1.5">
                <label className="text-xs text-muted-foreground">结束时间</label>
                <Input
                  type="datetime-local"
                  value={to}
                  onChange={(e) => {
                    setTo(e.target.value);
                    setPage(1);
                  }}
                />
              </div>
            </div>
          </CardContent>
        </Card>

        <Card className="shadow-none">
          <CardHeader className="py-4">
            <div className="flex flex-col gap-3">
              <div className="flex items-center justify-between gap-3">
                <CardTitle className="flex items-center gap-2 text-sm font-medium">
                  <ScrollText className="h-4 w-4 text-muted-foreground" />
                  操作记录
                </CardTitle>
                <Badge variant="outline">{data?.total ?? 0} 条</Badge>
              </div>
              {categoryCounts.length > 0 ? (
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-xs text-muted-foreground">本页构成</span>
                  {categoryCounts.map((item) => (
                    <Badge key={item.key} variant="secondary">
                      {item.label} {item.count}
                    </Badge>
                  ))}
                </div>
              ) : null}
            </div>
          </CardHeader>
          <CardContent className="pt-0">
            {loading ? (
              <div className="flex flex-col gap-2">
                {[1, 2, 3, 4, 5].map((i) => (
                  <Skeleton key={i} className="h-28 w-full rounded-2xl" />
                ))}
              </div>
            ) : !data || data.list.length === 0 ? (
              <p className="py-10 text-center text-sm text-muted-foreground">暂无操作日志</p>
            ) : (
              <div className="flex flex-col gap-5">
                {grouped.map((group) => (
                  <section key={group.key} className="flex flex-col gap-2">
                    <div className="flex items-center gap-3">
                      <h2 className="text-xs font-medium text-muted-foreground">{group.label}</h2>
                      <Separator className="flex-1" />
                      <span className="text-xs text-muted-foreground">{group.items.length} 条</span>
                    </div>
                    <div className="flex flex-col gap-2">
                      {group.items.map((item) => (
                        <OperationLogCard key={item.id} item={item} onOpen={setSelected} />
                      ))}
                    </div>
                  </section>
                ))}
              </div>
            )}

            {data && data.total > 0 ? (
              <div className="mt-4">
                <AdminPagination
                  total={data.total}
                  page={Math.min(page, totalPages)}
                  pageSize={pageSize}
                  onPageChange={setPage}
                  onPageSizeChange={(size) => {
                    setPageSize(size);
                    setPage(1);
                  }}
                />
              </div>
            ) : null}
          </CardContent>
        </Card>

        <Sheet open={!!selected} onOpenChange={(open) => { if (!open) setSelected(null); }}>
          <SheetContent side="right" className="flex w-full flex-col overflow-y-auto sm:max-w-md">
            <SheetHeader>
              <SheetTitle>操作详情</SheetTitle>
              <SheetDescription>
                {selected ? `${userLabel(selected)} ${actionVerb(selected.action)}` : '查看这次操作的完整信息'}
              </SheetDescription>
            </SheetHeader>

            {selected && selectedTarget ? (
              <div className="mt-4 flex flex-col gap-4">
                <div className="rounded-2xl bg-muted/50 p-4">
                  <p className="text-xs text-muted-foreground">这次操作在做什么</p>
                  <p className="mt-1 text-base font-semibold">{actionLabel(selected.action)}</p>
                  <p className="mt-1 text-sm text-muted-foreground">
                    {selected.summary || `${userLabel(selected)} ${actionVerb(selected.action)}`}
                  </p>
                </div>

                <div className="rounded-2xl border border-border/70 p-4">
                  <p className="text-xs text-muted-foreground">作用对象</p>
                  <p className="mt-1 text-base font-semibold">{selectedTarget.kindLabel}</p>
                  <p className="mt-1 text-sm text-muted-foreground">{selectedTarget.hint}</p>
                  <div className="mt-3 rounded-xl bg-muted/60 px-3 py-2">
                    <p className="text-xs text-muted-foreground">对象标识</p>
                    <div className="mt-1 flex items-start justify-between gap-2">
                      <p className="break-all font-mono text-xs">{selectedTarget.fullId || selectedTarget.identity}</p>
                      {selectedTarget.fullId ? (
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-xs"
                          aria-label="复制对象标识"
                          onClick={() => void copyText(selectedTarget.fullId!, '已复制对象标识')}
                        >
                          <Copy data-icon="inline-start" />
                        </Button>
                      ) : null}
                    </div>
                  </div>
                </div>

                {selectedChips.length > 0 ? (
                  <div className="rounded-2xl border border-border/70 p-4">
                    <p className="mb-2 text-xs text-muted-foreground">补充信息</p>
                    <div className="flex flex-col">
                      {selectedChips.map((chip) => (
                        <DetailRow key={chip.key} label={chip.label} value={chip.value} />
                      ))}
                    </div>
                  </div>
                ) : null}

                <div className="rounded-2xl border border-border/70 p-4">
                  <p className="mb-2 text-xs text-muted-foreground">操作环境</p>
                  <DetailRow label="时间" value={formatDateTime(selected.createdAt)} />
                  <DetailRow label="用户" value={userLabel(selected)} />
                  {selected.user?.email ? <DetailRow label="邮箱" value={selected.user.email} /> : null}
                  <DetailRow
                    label="用户 ID"
                    value={selected.userId || '—'}
                    copyValue={selected.userId}
                  />
                  <DetailRow label="IP" value={selected.ipAddress || '未记录'} copyValue={selected.ipAddress} />
                  <DetailRow label="设备" value={describeUserAgent(selected.userAgent)} />
                  {selected.userAgent ? (
                    <p className="break-all pt-1 text-xs text-muted-foreground">{selected.userAgent}</p>
                  ) : null}
                  <DetailRow label="动作代码" value={selected.action} copyValue={selected.action} />
                  {selected.targetType ? (
                    <DetailRow label="原始目标类型" value={selected.targetType} />
                  ) : null}
                </div>
              </div>
            ) : null}
          </SheetContent>
        </Sheet>
      </div>
    </TooltipProvider>
  );
}
