import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowLeft, Copy, ScrollText, Search, ShieldAlert } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Select, SelectItem } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@/components/ui/tooltip';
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
  actionVerb,
  categoryLabel,
  describeMetaChips,
  describeTarget,
  describeUserAgent,
  formatClock,
  formatDateTime,
  groupLogsByDate,
  OPERATION_LOG_ACTION_GROUPS,
  targetSubtitle,
  userAvatarSrc,
  userInitials,
  userLabel,
} from '@/features/admin/operation-log-display';

function FieldText({ primary, secondary }: { primary: string; secondary?: string | null }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <span className="truncate text-sm font-medium text-foreground">{primary}</span>
      {secondary ? <span className="truncate text-xs text-muted-foreground">{secondary}</span> : null}
    </div>
  );
}

async function copyText(value: string, successMessage: string) {
  try {
    await navigator.clipboard.writeText(value);
    toast.success(successMessage);
  } catch {
    toast.error('复制失败');
  }
}

function metaSummary(item: OperationLogItem) {
  const chips = describeMetaChips(item);
  if (chips.length === 0) return null;
  return chips;
}

function DetailRow({ label, value, copyValue }: { label: string; value: string; copyValue?: string | null }) {
  return (
    <div className="grid grid-cols-[88px_minmax(0,1fr)] items-start gap-3 py-2">
      <span className="text-xs text-muted-foreground">{label}</span>
      <div className="flex min-w-0 items-start justify-end gap-1">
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

function UserCell({ item }: { item: OperationLogItem }) {
  const src = userAvatarSrc(item);
  return (
    <div className="flex min-w-0 items-center gap-2">
      <Avatar className="size-8">
        {src ? <AvatarImage src={src} alt={userLabel(item)} /> : null}
        <AvatarFallback className="text-xs">{userInitials(item)}</AvatarFallback>
      </Avatar>
      <div className="flex min-w-0 flex-col">
        <span className="truncate font-medium">{userLabel(item)}</span>
        {item.user?.email ? (
          <span className="truncate text-xs text-muted-foreground">{item.user.email}</span>
        ) : null}
      </div>
    </div>
  );
}

function ActionCell({ item }: { item: OperationLogItem }) {
  return (
    <FieldText
      primary={actionLabel(item.action)}
      secondary={categoryLabel(actionCategory(item.action))}
    />
  );
}

function TargetCell({ item }: { item: OperationLogItem }) {
  const target = describeTarget(item);
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <div className="min-w-0">
          <FieldText primary={target.kindLabel} secondary={targetSubtitle(item)} />
        </div>
      </TooltipTrigger>
      <TooltipContent>
        <p>{target.hint}</p>
      </TooltipContent>
    </Tooltip>
  );
}

function MetaCell({ item }: { item: OperationLogItem }) {
  const chips = metaSummary(item);
  if (!chips) {
    return <FieldText primary="—" />;
  }

  const [first, ...rest] = chips;
  return (
    <FieldText
      primary={`${first.label} ${first.value}`}
      secondary={rest.length > 0 ? rest.map((chip) => `${chip.label} ${chip.value}`).join(' · ') : null}
    />
  );
}

function SourceCell({ item }: { item: OperationLogItem }) {
  return (
    <FieldText
      primary={item.ipAddress || '未记录 IP'}
      secondary={describeUserAgent(item.userAgent)}
    />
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
          <p className="text-sm text-muted-foreground">按列查看谁在什么时间，对哪个对象做了什么</p>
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
            <div className="flex items-center justify-between gap-3">
              <CardTitle className="flex items-center gap-2 text-sm font-medium">
                <ScrollText className="h-4 w-4 text-muted-foreground" />
                操作记录
              </CardTitle>
              <span className="text-xs text-muted-foreground">{data?.total ?? 0} 条</span>
            </div>
          </CardHeader>
          <CardContent className="pt-0">
            {loading ? (
              <div className="flex flex-col gap-2">
                {[1, 2, 3, 4, 5].map((i) => (
                  <Skeleton key={i} className="h-14 w-full" />
                ))}
              </div>
            ) : !data || data.list.length === 0 ? (
              <p className="py-10 text-center text-sm text-muted-foreground">暂无操作日志</p>
            ) : (
              <>
                <div className="hidden md:block">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead className="w-[92px]">时间</TableHead>
                        <TableHead className="w-[180px]">用户</TableHead>
                        <TableHead className="w-[160px]">做了什么</TableHead>
                        <TableHead className="w-[140px]">对象</TableHead>
                        <TableHead>详情</TableHead>
                        <TableHead className="w-[160px]">来源</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {grouped.map((group) => (
                        <FragmentGroup
                          key={group.key}
                          label={group.label}
                          count={group.items.length}
                          items={group.items}
                          onOpen={setSelected}
                        />
                      ))}
                    </TableBody>
                  </Table>
                </div>

                <div className="flex flex-col gap-4 md:hidden">
                  {grouped.map((group) => (
                    <section key={group.key} className="flex flex-col gap-2">
                      <p className="text-xs font-medium text-muted-foreground">
                        {group.label} · {group.items.length} 条
                      </p>
                      {group.items.map((item) => {
                        const chips = describeMetaChips(item);
                        return (
                          <button
                            key={item.id}
                            type="button"
                            onClick={() => setSelected(item)}
                            className="grid grid-cols-2 gap-x-3 gap-y-2 rounded-xl border border-border/70 px-3 py-3 text-left"
                          >
                            <div>
                              <p className="text-[11px] text-muted-foreground">时间</p>
                              <p className="text-sm">{formatClock(item.createdAt)}</p>
                            </div>
                            <div className="min-w-0">
                              <p className="text-[11px] text-muted-foreground">用户</p>
                              <div className="mt-1">
                                <UserCell item={item} />
                              </div>
                            </div>
                            <div className="min-w-0">
                              <p className="text-[11px] text-muted-foreground">做了什么</p>
                              <ActionCell item={item} />
                            </div>
                            <div className="min-w-0">
                              <p className="text-[11px] text-muted-foreground">对象</p>
                              <TargetCell item={item} />
                            </div>
                            {chips.length > 0 ? (
                              <div className="col-span-2 min-w-0">
                                <p className="text-[11px] text-muted-foreground">详情</p>
                                <MetaCell item={item} />
                              </div>
                            ) : null}
                          </button>
                        );
                      })}
                    </section>
                  ))}
                </div>
              </>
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
                  <p className="text-xs text-muted-foreground">对象</p>
                  <p className="mt-1 text-base font-semibold">{selectedTarget.kindLabel}</p>
                  <p className="mt-1 text-sm text-muted-foreground">{selectedTarget.hint}</p>
                  {targetSubtitle(selected) ? (
                    <p className="mt-2 text-sm">{targetSubtitle(selected)}</p>
                  ) : null}
                </div>

                {selectedChips.length > 0 ? (
                  <div className="rounded-2xl border border-border/70 p-4">
                    <p className="mb-2 text-xs text-muted-foreground">详情</p>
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
                  <div className="py-2">
                    <UserCell item={selected} />
                  </div>
                  <DetailRow label="IP" value={selected.ipAddress || '未记录'} copyValue={selected.ipAddress} />
                  <DetailRow label="设备" value={describeUserAgent(selected.userAgent)} />
                </div>
              </div>
            ) : null}
          </SheetContent>
        </Sheet>
      </div>
    </TooltipProvider>
  );
}

function FragmentGroup({
  label,
  count,
  items,
  onOpen,
}: {
  label: string;
  count: number;
  items: OperationLogItem[];
  onOpen: (item: OperationLogItem) => void;
}) {
  return (
    <>
      <TableRow className="hover:bg-transparent">
        <TableCell colSpan={6} className="bg-muted/40 py-2 text-xs font-medium text-muted-foreground">
          {label} · {count} 条
        </TableCell>
      </TableRow>
      {items.map((item) => (
        <TableRow
          key={item.id}
          className="cursor-pointer"
          onClick={() => onOpen(item)}
        >
          <TableCell className="align-middle tabular-nums text-sm text-muted-foreground">
            {formatClock(item.createdAt)}
          </TableCell>
          <TableCell className="align-middle">
            <UserCell item={item} />
          </TableCell>
          <TableCell className="align-middle">
            <ActionCell item={item} />
          </TableCell>
          <TableCell className="align-middle">
            <TargetCell item={item} />
          </TableCell>
          <TableCell className="align-middle">
            <MetaCell item={item} />
          </TableCell>
          <TableCell className="align-middle">
            <SourceCell item={item} />
          </TableCell>
        </TableRow>
      ))}
    </>
  );
}
