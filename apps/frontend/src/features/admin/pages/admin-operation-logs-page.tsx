import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { readQueryInt, readQueryText, useAdminQueryPatch } from '@/features/admin/lib/admin-query';
import { isCalendarDate, localDateKey } from '@/lib/date/calendar-date';
import type { DateRange } from 'react-day-picker';
import {
  ArrowLeft,
  CalendarDays,
  Copy,
  Loader2,
  ScrollText,
  Search,
  ShieldAlert,
  Users,
  X,
} from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Calendar } from '@/components/ui/calendar';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Select, SelectItem } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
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
  searchUsers,
  type SearchUserResult,
} from '@/features/admin/api-notifications';
import {
  actionCategory,
  actionLabel,
  actionVerb,
  categoryLabel,
  collapseAdjacentLogs,
  type CollapsedOperationLogItem,
  describeMetaChips,
  describeTarget,
  describeUserAgent,
  formatClock,
  formatDateTime,
  groupLogsByDate,
  OPERATION_LOG_ACTION_GROUPS,
  shanghaiDayRangeIso,
  targetSubtitle,
  userAvatarSrc,
  userInitials,
  userLabel,
} from '@/features/admin/operation-log-display';

function FieldText({ primary, secondary }: { primary: string; secondary?: string | null }) {
  return (
    <div className="flex min-w-0 flex-col leading-tight">
      <span className="truncate text-xs font-medium text-foreground">{primary}</span>
      {secondary ? <span className="truncate text-[11px] text-muted-foreground">{secondary}</span> : null}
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
    <div className="flex min-w-0 items-center gap-1.5">
      <Avatar className="size-6">
        {src ? <AvatarImage src={src} alt={userLabel(item)} /> : null}
        <AvatarFallback className="text-[10px]">{userInitials(item)}</AvatarFallback>
      </Avatar>
      <div className="flex min-w-0 flex-col leading-tight">
        <span className="truncate text-xs font-medium">{userLabel(item)}</span>
        {item.user?.email ? (
          <span className="truncate text-[11px] text-muted-foreground">{item.user.email}</span>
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

function TimeCell({ item }: { item: CollapsedOperationLogItem }) {
  if (item.count > 1) {
    return (
      <div className="flex flex-col leading-tight tabular-nums">
        <span className="text-xs text-muted-foreground">{formatClock(item.lastAt)}</span>
        <span className="text-[11px] text-muted-foreground">
          ×{item.count} · 至 {formatClock(item.firstAt)}
        </span>
      </div>
    );
  }
  return (
    <span className="tabular-nums text-xs text-muted-foreground">{formatClock(item.lastAt)}</span>
  );
}

function formatRangeLabel(range: DateRange | undefined) {
  if (!range?.from) return '选择日期区间';
  const fromKey = localDateKey(range.from);
  if (!range.to) return fromKey;
  const toKey = localDateKey(range.to);
  if (fromKey === toKey) return fromKey;
  return `${fromKey} ~ ${toKey}`;
}

export function AdminOperationLogsPage() {
  const { session } = useAuth();
  const navigate = useNavigate();
  const { searchParams, updateQuery } = useAdminQueryPatch();
  const page = readQueryInt(searchParams.get('page'), 1);
  const pageSize = readQueryInt(searchParams.get('pageSize'), 20);
  const action = readQueryText(searchParams.get('action'));
  const keyword = readQueryText(searchParams.get('q'));
  const fromKey = searchParams.get('from');
  const toKey = searchParams.get('to');
  const dateRange = useMemo<DateRange | undefined>(() => {
    if (!isCalendarDate(fromKey)) return undefined;
    const from = new Date(`${fromKey}T00:00:00`);
    const to = isCalendarDate(toKey) ? new Date(`${toKey}T00:00:00`) : from;
    return { from, to };
  }, [fromKey, toKey]);
  const [data, setData] = useState<OperationLogsResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [searchInput, setSearchInput] = useState(keyword);
  const [datePopoverOpen, setDatePopoverOpen] = useState(false);
  const [selected, setSelected] = useState<CollapsedOperationLogItem | null>(null);

  const filterUserId = readQueryText(searchParams.get('userId'));
  const [filterUserName, setFilterUserName] = useState(() => searchParams.get('userName')?.trim() || '');
  const [filterUserInput, setFilterUserInput] = useState('');
  const [filterUserResults, setFilterUserResults] = useState<SearchUserResult[]>([]);
  const [filterUserSearching, setFilterUserSearching] = useState(false);
  const [filterUserPopoverOpen, setFilterUserPopoverOpen] = useState(false);

  const dateQuery = useMemo(() => {
    if (!dateRange?.from) return { from: undefined as string | undefined, to: undefined as string | undefined };
    const fromKey = localDateKey(dateRange.from);
    const toKey = localDateKey(dateRange.to ?? dateRange.from);
    return shanghaiDayRangeIso(fromKey, toKey);
  }, [dateRange]);

  const fetchData = useCallback(async () => {
    setLoading(true);
    try {
      const result = await listOperationLogs({
        page,
        pageSize,
        action: action || undefined,
        keyword: keyword || undefined,
        userId: filterUserId || undefined,
        from: dateQuery.from,
        to: dateQuery.to,
      });
      setData(result);
    } catch {
      setData(null);
    } finally {
      setLoading(false);
    }
  }, [page, pageSize, action, keyword, filterUserId, dateQuery.from, dateQuery.to]);

  useEffect(() => {
    void fetchData();
  }, [fetchData]);

  useEffect(() => { setSearchInput(keyword); }, [keyword]);

  useEffect(() => {
    const name = searchParams.get('userName')?.trim() || '';
    if (name) setFilterUserName(name);
    if (!filterUserId) setFilterUserName('');
  }, [filterUserId, searchParams]);

  const collapsed = useMemo(
    () => collapseAdjacentLogs(data?.list ?? []),
    [data],
  );
  const grouped = useMemo(() => groupLogsByDate(collapsed), [collapsed]);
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
    updateQuery({ q: searchInput.trim(), page: 1 }, { pageSize: '20' });
  };

  const handleFilterUserSearch = async () => {
    if (!filterUserInput.trim()) return;
    setFilterUserSearching(true);
    try {
      const results = await searchUsers(filterUserInput.trim());
      setFilterUserResults(results);
      setFilterUserPopoverOpen(true);
    } catch {
      setFilterUserResults([]);
    } finally {
      setFilterUserSearching(false);
    }
  };

  const selectFilterUser = (user: SearchUserResult) => {
    setFilterUserName(user.name || user.email);
    setFilterUserInput('');
    setFilterUserResults([]);
    setFilterUserPopoverOpen(false);
    updateQuery({ userId: user.id, userName: user.name || user.email, page: 1 }, { pageSize: '20' });
  };

  const clearFilterUser = () => {
    setFilterUserName('');
    setFilterUserInput('');
    setFilterUserResults([]);
    updateQuery({ userId: null, userName: null, page: 1 }, { pageSize: '20' });
  };

  const clearDateRange = () => {
    updateQuery({ from: null, to: null, page: 1 }, { pageSize: '20' });
  };

  const totalPages = data ? Math.max(1, Math.ceil(data.total / pageSize)) : 1;
  const hasFilters = Boolean(keyword || filterUserId || action || dateRange?.from);

  const clearFilters = () => {
    setSearchInput('');
    setFilterUserName('');
    setFilterUserInput('');
    setFilterUserResults([]);
    updateQuery({ q: null, userId: null, userName: null, action: null, from: null, to: null, page: 1 }, { pageSize: '20' });
  };

  return (
    <TooltipProvider delayDuration={200}>
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-end justify-between gap-2">
          <div>
            <h1 className="text-xl font-bold tracking-tight">操作日志</h1>
            <p className="mt-0.5 text-xs text-muted-foreground">查看用户与管理员的关键操作记录</p>
          </div>
          <span className="text-xs text-muted-foreground">{data ? `共 ${data.total} 条` : '—'}</span>
        </div>

        <Card className="shadow-none">
          <CardContent className="p-3">
            <div className="admin-filters flex flex-wrap items-center gap-2">
              <div className="min-w-[240px] flex-1">
                <label className="sr-only">用户关键词</label>
                <div className="flex gap-2">
                  <Input
                    className="h-9"
                    value={searchInput}
                    placeholder="邮箱 / 昵称 / 用户名"
                    onChange={(e) => setSearchInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') handleSearch();
                    }}
                  />
                  <Button className="h-9" variant="outline" onClick={handleSearch}>
                    <Search data-icon="inline-start" />
                    搜索
                  </Button>
                </div>
              </div>

              <div className="w-52">
                <label className="sr-only">指定用户</label>
                {filterUserId ? (
                  <div className="flex h-9 items-center gap-2 rounded-md border border-input px-3 text-sm">
                    <Users className="size-3.5 shrink-0 text-muted-foreground" />
                    <span className="min-w-0 flex-1 truncate">{filterUserName || filterUserId}</span>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      aria-label="清除用户筛选"
                      onClick={clearFilterUser}
                    >
                      <X data-icon="inline-start" />
                    </Button>
                  </div>
                ) : (
                  <Popover open={filterUserPopoverOpen} onOpenChange={setFilterUserPopoverOpen}>
                    <PopoverTrigger asChild>
                      <div className="relative">
                        <Users className="pointer-events-none absolute left-3 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
                        <Input
                          className="pl-9"
                          placeholder="搜用户后选中"
                          value={filterUserInput}
                          onChange={(e) => {
                            setFilterUserInput(e.target.value);
                            if (e.target.value.trim()) setFilterUserPopoverOpen(true);
                          }}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') void handleFilterUserSearch();
                          }}
                        />
                      </div>
                    </PopoverTrigger>
                    <PopoverContent
                      className="w-[280px] p-0"
                      align="start"
                      sideOffset={4}
                      onOpenAutoFocus={(e) => e.preventDefault()}
                    >
                      {filterUserSearching ? (
                        <div className="flex items-center justify-center py-4">
                          <Loader2 className="size-4 animate-spin text-muted-foreground" />
                        </div>
                      ) : filterUserResults.length > 0 ? (
                        <div className="max-h-[200px] overflow-y-auto">
                          {filterUserResults.map((user) => (
                            <button
                              key={user.id}
                              type="button"
                              onClick={() => selectFilterUser(user)}
                              className="flex w-full items-center gap-2 px-3 py-2 text-sm transition-colors hover:bg-muted"
                            >
                              <span className="font-medium">{user.name || '未命名'}</span>
                              <span className="truncate text-xs text-muted-foreground">{user.email}</span>
                            </button>
                          ))}
                        </div>
                      ) : filterUserInput.trim() ? (
                        <div className="flex items-center justify-between px-3 py-2">
                          <span className="text-xs text-muted-foreground">按 Enter 搜索用户</span>
                          <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => void handleFilterUserSearch()}>
                            搜索
                          </Button>
                        </div>
                      ) : (
                        <div className="px-3 py-2 text-xs text-muted-foreground">输入用户名或邮箱搜索</div>
                      )}
                    </PopoverContent>
                  </Popover>
                )}
              </div>

              <div className="w-48">
                <label className="sr-only">动作</label>
                <Select
                  className="h-9"
                  value={action}
                  onChange={(e) => {
                    updateQuery({ action: e.target.value, page: 1 }, { pageSize: '20' });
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

              <div className="w-60">
                <label className="sr-only">日期区间</label>
                <div className="flex gap-2">
                  <Popover open={datePopoverOpen} onOpenChange={setDatePopoverOpen}>
                    <PopoverTrigger asChild>
                      <Button type="button" variant="outline" className="h-9 min-w-0 flex-1 justify-start">
                        <CalendarDays data-icon="inline-start" />
                        <span className="truncate">{formatRangeLabel(dateRange)}</span>
                      </Button>
                    </PopoverTrigger>
                    <PopoverContent className="w-auto p-0" align="start">
                      <Calendar
                        mode="range"
                        numberOfMonths={1}
                        selected={dateRange}
                        onSelect={(next) => {
                          updateQuery({
                            from: next?.from ? localDateKey(next.from) : null,
                            to: next?.to ? localDateKey(next.to) : next?.from ? localDateKey(next.from) : null,
                            page: 1,
                          }, { pageSize: '20' });
                          if (next?.from && next?.to) setDatePopoverOpen(false);
                        }}
                        defaultMonth={dateRange?.from}
                      />
                    </PopoverContent>
                  </Popover>
                  {dateRange?.from ? (
                    <Button type="button" variant="ghost" size="icon" aria-label="清除日期" onClick={clearDateRange}>
                      <X />
                    </Button>
                  ) : null}
                </div>
              </div>
              {hasFilters && (
                <Button type="button" variant="ghost" size="sm" className="h-9 text-muted-foreground" onClick={clearFilters}>
                  <X data-icon="inline-start" />
                  清除筛选
                </Button>
              )}
            </div>
          </CardContent>
        </Card>

        <Card className="shadow-none">
          <CardHeader className="py-3">
            <div className="flex items-center justify-between gap-3">
              <CardTitle className="flex items-center gap-2 text-sm font-medium">
                <ScrollText className="h-4 w-4 text-muted-foreground" />
                操作记录
              </CardTitle>
              <span className="text-xs text-muted-foreground">
                {data
                  ? `本页展示 ${collapsed.length} 组 · 原始 ${data.list.length} 条 / 共 ${data.total} 条`
                  : '0 条'}
              </span>
            </div>
          </CardHeader>
          <CardContent className="pt-0">
            {loading ? (
              <div className="flex flex-col gap-2">
                {[1, 2, 3, 4, 5].map((i) => (
                  <Skeleton key={i} className="h-8 w-full" />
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
                        <TableHead className="h-8 w-[108px] text-xs">时间</TableHead>
                        <TableHead className="h-8 w-[180px] text-xs">用户</TableHead>
                        <TableHead className="h-8 w-[160px] text-xs">做了什么</TableHead>
                        <TableHead className="h-8 w-[140px] text-xs">对象</TableHead>
                        <TableHead className="h-8 text-xs">详情</TableHead>
                        <TableHead className="h-8 w-[160px] text-xs">来源</TableHead>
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

                <div className="flex flex-col gap-2 md:hidden">
                  {grouped.map((group) => (
                    <section key={group.key} className="flex flex-col gap-1">
                      <p className="text-[11px] font-medium text-muted-foreground">
                        {group.label} · {group.items.length} 组
                      </p>
                      {group.items.map((item) => {
                        const chips = describeMetaChips(item);
                        return (
                          <button
                            key={`${item.id}-${item.count}-${item.firstAt}`}
                            type="button"
                            onClick={() => setSelected(item)}
                            className="grid grid-cols-2 gap-x-2 gap-y-1 rounded-lg border border-border/70 px-2.5 py-1.5 text-left"
                          >
                            <div>
                              <TimeCell item={item} />
                            </div>
                            <div className="min-w-0">
                              <UserCell item={item} />
                            </div>
                            <div className="min-w-0">
                              <ActionCell item={item} />
                            </div>
                            <div className="min-w-0">
                              <TargetCell item={item} />
                            </div>
                            {chips.length > 0 ? (
                              <div className="col-span-2 min-w-0">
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
                  onPageChange={(nextPage) => updateQuery({ page: nextPage }, { pageSize: '20' })}
                  onPageSizeChange={(size) => updateQuery({ pageSize: size, page: 1 }, { pageSize: '20' })}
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
                  {selected.count > 1 ? (
                    <p className="mt-2 text-xs text-muted-foreground">
                      已合并相近重复 {selected.count} 次（{formatDateTime(selected.lastAt)} → {formatDateTime(selected.firstAt)}）
                    </p>
                  ) : null}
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
                  <DetailRow
                    label="时间"
                    value={
                      selected.count > 1
                        ? `${formatDateTime(selected.lastAt)} → ${formatDateTime(selected.firstAt)}（×${selected.count}）`
                        : formatDateTime(selected.createdAt)
                    }
                  />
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
  items: CollapsedOperationLogItem[];
  onOpen: (item: CollapsedOperationLogItem) => void;
}) {
  return (
    <>
      <TableRow className="hover:bg-transparent">
        <TableCell colSpan={6} className="bg-muted/40 py-1 text-[11px] font-medium text-muted-foreground">
          {label} · {count} 组
        </TableCell>
      </TableRow>
      {items.map((item) => (
        <TableRow
          key={`${item.id}-${item.count}-${item.firstAt}`}
          className="cursor-pointer"
          onClick={() => onOpen(item)}
        >
          <TableCell className="py-1 align-middle">
            <TimeCell item={item} />
          </TableCell>
          <TableCell className="py-1 align-middle">
            <UserCell item={item} />
          </TableCell>
          <TableCell className="py-1 align-middle">
            <ActionCell item={item} />
          </TableCell>
          <TableCell className="py-1 align-middle">
            <TargetCell item={item} />
          </TableCell>
          <TableCell className="py-1 align-middle">
            <MetaCell item={item} />
          </TableCell>
          <TableCell className="py-1 align-middle">
            <SourceCell item={item} />
          </TableCell>
        </TableRow>
      ))}
    </>
  );
}
