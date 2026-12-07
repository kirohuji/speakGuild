import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowLeft, ScrollText, Search, ShieldAlert } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Select, SelectItem } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Badge } from '@/components/ui/badge';
import { useAuth } from '@/providers/auth-provider';
import { AdminPagination } from '@/features/admin/components/admin-pagination';
import {
  listOperationLogs,
  OPERATION_LOG_ACTION_OPTIONS,
  type OperationLogItem,
  type OperationLogsResult,
} from '@/features/admin/api-operation-logs';

function formatDateTime(value: string) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return value;
  return date.toLocaleString('zh-CN', { hour12: false });
}

function actionLabel(action: string) {
  return OPERATION_LOG_ACTION_OPTIONS.find((item) => item.value === action)?.label ?? action;
}

function userLabel(item: OperationLogItem) {
  if (!item.user) return item.userId || '未知用户';
  return item.user.name || item.user.username || item.user.email;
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
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">操作日志</h1>
        <p className="text-sm text-muted-foreground">查看普通用户的高价值操作留痕</p>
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
            <div className="flex w-48 flex-col gap-1.5">
              <label className="text-xs text-muted-foreground">动作</label>
              <Select
                value={action}
                onChange={(e) => {
                  setAction(e.target.value);
                  setPage(1);
                }}
              >
                <SelectItem value="">全部动作</SelectItem>
                {OPERATION_LOG_ACTION_OPTIONS.map((item) => (
                  <SelectItem key={item.value} value={item.value}>
                    {item.label}
                  </SelectItem>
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
            <Badge variant="outline">{data?.total ?? 0} 条</Badge>
          </div>
        </CardHeader>
        <CardContent className="pt-0">
          {loading ? (
            <div className="flex flex-col gap-2">
              {[1, 2, 3, 4, 5].map((i) => (
                <Skeleton key={i} className="h-12 w-full" />
              ))}
            </div>
          ) : !data || data.list.length === 0 ? (
            <p className="py-10 text-center text-sm text-muted-foreground">暂无操作日志</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[860px] text-left text-sm">
                <thead>
                  <tr className="border-b text-xs text-muted-foreground">
                    <th className="px-2 py-2 font-medium">时间</th>
                    <th className="px-2 py-2 font-medium">用户</th>
                    <th className="px-2 py-2 font-medium">动作</th>
                    <th className="px-2 py-2 font-medium">摘要</th>
                    <th className="px-2 py-2 font-medium">目标</th>
                    <th className="px-2 py-2 font-medium">IP</th>
                  </tr>
                </thead>
                <tbody>
                  {data.list.map((item) => (
                    <tr key={item.id} className="border-b last:border-0">
                      <td className="whitespace-nowrap px-2 py-3 text-muted-foreground">
                        {formatDateTime(item.createdAt)}
                      </td>
                      <td className="px-2 py-3">
                        <div className="flex flex-col">
                          <span className="font-medium">{userLabel(item)}</span>
                          {item.user?.email ? (
                            <span className="text-xs text-muted-foreground">{item.user.email}</span>
                          ) : null}
                        </div>
                      </td>
                      <td className="px-2 py-3">
                        <Badge variant="secondary">{actionLabel(item.action)}</Badge>
                      </td>
                      <td className="max-w-[240px] truncate px-2 py-3">
                        {item.summary || '—'}
                      </td>
                      <td className="px-2 py-3 text-xs text-muted-foreground">
                        {item.targetType ? `${item.targetType}:${item.targetId || '—'}` : '—'}
                      </td>
                      <td className="whitespace-nowrap px-2 py-3 text-xs text-muted-foreground">
                        {item.ipAddress || '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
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
    </div>
  );
}
