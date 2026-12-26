import { MembershipEditor } from '@/features/admin/components/membership-editor'
import { ClientLogDialog } from '@/features/admin/components/client-log-dialog'
import { UserLearningNotebooksPanel } from '@/features/admin/components/user-learning-notebooks-panel'
import { UserPracticeRecordsPanel } from '@/features/admin/components/user-practice-records-panel'
import React, { useEffect, useState, useCallback, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { emptyQueryPatch, readQueryInt, readQueryText, USER_INSPECT_QUERY_KEYS, useAdminQueryPatch } from '@/features/admin/lib/admin-query';
import {
  Users, Search, Shield, ShieldAlert,
  Mail, Phone, Calendar, Loader2, ArrowLeft, CheckCircle2, XCircle,
  MessageSquare, Clapperboard, Target, BarChart3, MonitorSmartphone, Link2,
  GitBranch, TestTube2, Wifi, Clock3, RefreshCw, ArrowUp, ArrowDown, ArrowLeftRight, Terminal,
  Flame, CheckSquare, Layers, ChevronDown, ChevronRight, RotateCcw,
} from 'lucide-react';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton'
import { Select } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter,
} from '@/components/ui/dialog';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Progress } from '@/components/ui/progress';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { cn } from '@/lib/cn';
import { localDateKey } from '@/lib/date/calendar-date';
import {
  listUsers, getOnlineUsers, updateUserRole, getUserDetail, getUserAiUsage, getUserLearningOverview, getUserLoginHistory,
  getUserSyncHistory,
  updateUserOtaTest,
  type AdminUser, type AdminUserDetail, type AdminUsersResult, type UserAiUsage, type AdminUserLearningOverview,
  type AdminLoginHistoryResult, type AdminOnlineUser, type AdminSyncHistoryResult, type AdminSyncHistoryItem,
} from '@/features/admin/api';
import { AdminPagination } from '@/features/admin/components/admin-pagination';
import { useAuth } from '@/providers/auth-provider';
import {
  connectNotificationSocket,
  getNotificationSocket,
  onPresence,
  offPresence,
  type PresencePayload,
} from '@/features/notification/socket';

const ONLINE_PREVIEW_LIMIT = 100;

const readUserRoleFilter = (value: string | null): '' | AdminUser['role'] =>
  value === 'user' || value === 'creator' || value === 'admin' ? value : '';

const readMembershipFilter = (value: string | null): '' | 'free' | 'active' | 'expired' | 'cancelled' =>
  value === 'free' || value === 'active' || value === 'expired' || value === 'cancelled' ? value : '';

const readVerifiedFilter = (value: string | null): '' | 'true' | 'false' =>
  value === 'true' || value === 'false' ? value : '';

function AdminUserAvatar({
  name,
  email,
  image,
  className,
  fallbackClassName,
  online,
}: {
  name?: string | null;
  email?: string | null;
  image?: string | null;
  className?: string;
  fallbackClassName?: string;
  online?: boolean;
}) {
  const initial = (name?.[0] || email?.[0] || '?').toUpperCase();
  const src = image?.startsWith('//') ? `https:${image}` : image || undefined;
  return (
    <span className="relative inline-flex shrink-0">
      <Avatar className={cn('h-9 w-9', className)}>
        {src ? <AvatarImage src={src} alt={name || email || 'avatar'} /> : null}
        <AvatarFallback className={cn('text-xs font-semibold', fallbackClassName)}>
          {initial}
        </AvatarFallback>
      </Avatar>
      {online ? (
        <span className="absolute -bottom-0.5 -right-0.5 h-2 w-2 rounded-full bg-emerald-500 ring-2 ring-background" />
      ) : null}
    </span>
  );
}

// ─── Helpers ────────────────────────────────────────────────

const fmtShort = (n: number | undefined | null) => {
  if (n == null) return '—';
  if (n >= 10000) return `${(n / 10000).toFixed(1)}万`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
};

const fmtStudyDuration = (seconds: number | undefined | null) => {
  const total = Math.max(0, Math.floor(Number(seconds) || 0));
  if (total <= 0) return '0 分钟';
  if (total < 60) return '<1 分钟';
  const hours = Math.floor(total / 3600);
  const minutes = Math.ceil((total % 3600) / 60);
  if (hours <= 0) return `${minutes} 分钟`;
  if (minutes <= 0) return `${hours} 小时`;
  return `${hours} 小时 ${minutes} 分钟`;
};

const fmtDateTime = (value: string | Date | undefined | null) => {
  if (!value) return '—';
  return new Date(value).toLocaleString('zh-CN');
};

const learningGoalLabels: Record<string, string> = {
  foundation_start: '零基础开口',
  daily_scenes: '日常实战',
  exam_ielts: '雅思口语',
  story_roleplay: '故事剧情',
  course_system: '专项提升',
  arrival_roots: '日常实战',
  daily_hustle: '日常实战',
  people: '日常实战',
  work_study: '专项提升',
  crisis_mode: '日常实战',
  out_about: '日常实战',
};

const summarizeUserAgent = (userAgent: string | null | undefined) => {
  if (!userAgent) return '未知设备';
  const os = /iPhone|iPad|iOS/i.test(userAgent)
    ? 'iOS'
    : /Android/i.test(userAgent)
      ? 'Android'
      : /Windows/i.test(userAgent)
        ? 'Windows'
        : /Mac OS|Macintosh/i.test(userAgent)
          ? 'macOS'
          : /Linux/i.test(userAgent)
            ? 'Linux'
            : '未知系统';
  const browser = /Edg\//i.test(userAgent)
    ? 'Edge'
    : /Chrome\//i.test(userAgent)
      ? 'Chrome'
      : /Safari\//i.test(userAgent)
        ? 'Safari'
        : /Firefox\//i.test(userAgent)
          ? 'Firefox'
          : '未知浏览器';

  return `${os} · ${browser}`;
};

const platformLabel = (platform: string | null | undefined) => {
  if (platform === 'ios') return 'iOS';
  if (platform === 'android') return 'Android';
  if (platform === 'web') return 'Web';
  return platform || '未知平台';
};

const billingCycleLabel = (productId: string | null | undefined, kind?: string | null) => {
  const value = productId || kind || '';
  if (value.includes('yearly')) return '年费';
  if (value.includes('monthly')) return '月费';
  if (kind === 'gift') return '赠送';
  if (!value) return '赠送';
  return value;
};

const versionWithBuild = (version: string | null | undefined, build: string | null | undefined) => {
  if (!version && !build) return '暂无';
  if (version && build) return `v${version} (${build})`;
  return version ? `v${version}` : `Build ${build}`;
};

const fmtBytes = (bytes: number | null | undefined) => {
  const value = Number(bytes);
  if (!Number.isFinite(value) || value <= 0) return '—';
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  return `${(value / (1024 * 1024)).toFixed(2)} MB`;
};

const syncDirectionMeta = (direction: string) => {
  if (direction === 'push') {
    return { label: '推送', Icon: ArrowUp, tone: 'bg-amber-500/10 text-amber-700 dark:text-amber-400' };
  }
  if (direction === 'pull') {
    return { label: '拉取', Icon: ArrowDown, tone: 'bg-sky-500/10 text-sky-700 dark:text-sky-400' };
  }
  if (direction === 'snapshot') {
    return { label: '快照', Icon: ArrowLeftRight, tone: 'bg-violet-500/10 text-violet-700 dark:text-violet-400' };
  }
  return { label: direction || '未知', Icon: RefreshCw, tone: 'bg-muted text-muted-foreground' };
};

const syncStatusLabel = (status: string, complete?: boolean | null) => {
  const base = status === 'ok' ? '成功' : status === 'partial' ? '部分' : status === 'failed' ? '失败' : (status || '未知');
  return complete === false ? `${base} · 未完成` : base;
};

const SYNC_ENTITY_LABELS: Record<string, string> = {
  daily_practice: '今日练习',
  dailyPracticeRuns: '每日分组',
  practiceWarmupRecords: '热身记录',
  warmup_records: '热身记录',
  warmup_record: '热身记录',
  expressionItems: '表达/生词',
  expression_item: '表达/生词',
  learningNotebooks: '学习本',
  learning_notebook: '学习本',
  notebook_item: '学习本条目',
  notebookItems: '学习本条目',
  userProgress: '学习包进度',
  user_progress: '学习包进度',
  practiceSessions: 'VN 会话',
  practice_session: 'VN 会话',
  practice_turn: 'VN 回合',
  topicSessions: '话题会话',
  topic_session: '话题会话',
  storyRecords: '剧本记录',
  story_record: '剧本记录',
  nqtrSaves: 'NQTR 存档',
  nqtr_save: 'NQTR 存档',
  checkIns: '打卡',
  check_in: '打卡',
  learning_activity: '学习时长',
  dailyActivity: '每日活跃',
  userPreferences: '偏好设置',
  user_preferences: '偏好设置',
  achievements: '成就',
};

const syncEntityLabel = (type: string) => SYNC_ENTITY_LABELS[type] ?? type;

const syncVolumeSummary = (row: AdminSyncHistoryItem) => {
  const traffic = [row.bytesIn ? `↑${fmtBytes(row.bytesIn)}` : null, row.bytesOut ? `↓${fmtBytes(row.bytesOut)}` : null]
    .filter(Boolean)
    .join(' ');
  const meta = row.meta ?? null;
  let detail = '';
  let breakdown: string | null = null;

  if (meta?.source === 'daily_practice_complete') {
    const modeLabel = meta.mode === 'review' ? '今日复习' : '今日练习';
    const progress = typeof meta.scheduledCount === 'number'
      ? `${meta.attemptedCount ?? 0}/${meta.scheduledCount} 题`
      : `${row.itemCount} 条`;
    const extras = [
      meta.date || null,
      progress,
      meta.unresolvedCount ? `错 ${meta.unresolvedCount}` : null,
      meta.attemptDelta ? `+${meta.attemptDelta} 答题` : null,
      meta.startedManually ? '新开组' : null,
      meta.hasWarmupRecord ? '含作答原文' : null,
    ].filter(Boolean).join(' · ');
    detail = `${modeLabel} · ${extras}`;
    breakdown = meta.clientRunId ? `Run: ${meta.clientRunId}` : null;
  } else if (row.direction === 'push') {
    detail = `${row.itemCount} 条 · 成${row.syncedCount ?? 0}/败${row.failedCount ?? 0}/跳${row.skippedCount ?? 0}`;
    if (meta?.byType && Object.keys(meta.byType).length > 0) {
      breakdown = Object.entries(meta.byType)
        .map(([type, counts]) => {
          const total = (counts.synced ?? 0) + (counts.failed ?? 0) + (counts.skipped ?? 0);
          const suffix = counts.failed ? ` (败${counts.failed})` : '';
          return `${syncEntityLabel(type)} ×${total}${suffix}`;
        })
        .join(' · ');
    }
  } else if (row.direction === 'pull') {
    detail = `变更 ${row.changedCount ?? 0} · 删除 ${row.deletedCount ?? 0}`;
    const parts = [
      ...Object.entries(meta?.changedByType ?? {}).map(([type, count]) => `${syncEntityLabel(type)} ×${count}`),
      ...Object.entries(meta?.deletedByType ?? {}).map(([type, count]) => `删 ${syncEntityLabel(type)} ×${count}`),
    ];
    if (parts.length > 0) breakdown = parts.join(' · ');
  } else {
    detail = row.itemCount ? `冷启动快照 · ${row.itemCount} 条` : '冷启动快照';
    const parts = [
      ...Object.entries(meta?.changedByType ?? {}).map(([type, count]) => `${syncEntityLabel(type)} ×${count}`),
      ...Object.entries(meta?.deletedByType ?? {}).map(([type, count]) => `删 ${syncEntityLabel(type)} ×${count}`),
    ];
    if (parts.length > 0) breakdown = parts.join(' · ');
  }

  const rawTypes = row.types?.length ? row.types : (Array.isArray(meta?.entityTypes) ? meta.entityTypes : []);
  const types = !breakdown && rawTypes.length ? rawTypes.map(syncEntityLabel).join('、') : null;
  return { detail, traffic: traffic || '—', breakdown, types };
};

function StatDot({
  icon: Icon, label, value, accent,
}: {
  icon: React.ComponentType<{ className?: string }>;
  label: string;
  value: number | string;
  accent: 'blue' | 'violet' | 'emerald' | 'amber' | 'rose' | 'cyan';
}) {
  const colors: Record<string, string> = {
    blue: 'text-blue-500 bg-blue-500/10',
    violet: 'text-violet-500 bg-violet-500/10',
    emerald: 'text-emerald-500 bg-emerald-500/10',
    amber: 'text-amber-500 bg-amber-500/10',
    rose: 'text-rose-500 bg-rose-500/10',
    cyan: 'text-cyan-500 bg-cyan-500/10',
  };
  const display = typeof value === 'number' ? fmtShort(value) : value;
  return (
    <div className="flex items-center gap-2.5 rounded-lg bg-muted/40 px-3 py-2.5">
      <div className={cn('flex h-8 w-8 shrink-0 items-center justify-center rounded-lg', colors[accent])}>
        <Icon className="h-4 w-4" />
      </div>
      <div className="min-w-0">
        <p className="truncate text-lg font-bold leading-none">{display}</p>
        <p className="text-[11px] text-muted-foreground">{label}</p>
      </div>
    </div>
  );
}

function SyncEventDetailPanel({ row }: { row: AdminSyncHistoryItem }) {
  const meta = row.meta ?? null;
  const isDailyPractice = meta?.source === 'daily_practice_complete';
  const runIds = Array.isArray(meta?.dailyPracticeRunIds) ? meta.dailyPracticeRunIds : [];
  const failures = Array.isArray(meta?.failures) ? meta.failures : [];
  const requestedTypes = row.types?.length ? row.types : (Array.isArray(meta?.entityTypes) ? meta.entityTypes : []);
  const byTypeEntries = Object.entries(meta?.byType ?? {});
  const changedEntries = Object.entries(meta?.changedByType ?? {});
  const deletedEntries = Object.entries(meta?.deletedByType ?? {});

  return (
    <div className="flex flex-col gap-2 rounded-lg bg-muted/35 p-3 text-xs">
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-muted-foreground">
        <span>事件 ID：<code className="font-mono text-foreground">{row.id}</code></span>
        {row.deviceId && <span>设备 ID：<code className="font-mono text-foreground">{row.deviceId}</code></span>}
        {row.bundleVersion && <span>热更版本：<code className="font-mono text-foreground">{row.bundleVersion}</code></span>}
        {row.manufacturer && <span>厂商：{row.manufacturer}</span>}
        {meta?.compact !== undefined && <span>压缩模式：{meta.compact ? '是' : '否'}</span>}
        {meta?.pages !== undefined && <span>快照页数：{meta.pages}</span>}
        {requestedTypes.length > 0 && (
          <span>涉及类型：{requestedTypes.map(syncEntityLabel).join('、')}</span>
        )}
      </div>

      {isDailyPractice && meta && (
        <div className="flex flex-col gap-1 rounded-md border bg-background/70 p-2 text-[11px]">
          <div className="flex flex-wrap gap-x-4 gap-y-1">
            <span>Run ID：<code className="font-mono text-foreground">{meta.clientRunId || '—'}</code></span>
            <span>日期：{meta.date || '—'}</span>
            <span>模式：{meta.mode === 'review' ? '今日复习' : '今日练习'}</span>
            <span>范围：{meta.scope === 'mixed' ? '跨包混合' : '单包'}</span>
            <span>提交状态：{meta.submissionStatus || '—'}</span>
            <span>手动新开：{meta.startedManually ? '是' : '否'}</span>
          </div>
          <div className="flex flex-wrap gap-x-4 gap-y-1 text-muted-foreground">
            <span>进度：{meta.attemptedCount ?? 0}/{meta.scheduledCount ?? 0}</span>
            <span>未解决错题：{meta.unresolvedCount ?? 0}</span>
            <span>本次历史增量：{meta.attemptDelta ?? 0}</span>
            <span>本次 SRS 入库：{meta.syncedAttempts ?? 0}</span>
            <span>携带作答原文：{meta.hasWarmupRecord ? '是' : '否'}</span>
          </div>
          {Array.isArray(meta.packIds) && meta.packIds.length > 0 && (
            <p className="break-all text-muted-foreground">
              学习包 ID：<code className="font-mono text-foreground">{meta.packIds.join(', ')}</code>
            </p>
          )}
        </div>
      )}

      {byTypeEntries.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {byTypeEntries.map(([type, counts]) => (
            <Badge key={type} variant="outline" className="text-[10px] font-normal">
              {syncEntityLabel(type)}：成 {counts.synced} / 败 {counts.failed} / 跳 {counts.skipped}
            </Badge>
          ))}
        </div>
      )}

      {(changedEntries.length > 0 || deletedEntries.length > 0) && (
        <div className="flex flex-wrap gap-1.5">
          {changedEntries.map(([type, count]) => (
            <Badge key={`c-${type}`} variant="outline" className="text-[10px] font-normal">
              +{syncEntityLabel(type)} {count}
            </Badge>
          ))}
          {deletedEntries.map(([type, count]) => (
            <Badge key={`d-${type}`} variant="secondary" className="text-[10px] font-normal">
              -{syncEntityLabel(type)} {count}
            </Badge>
          ))}
        </div>
      )}

      {runIds.length > 0 && (
        <div className="flex flex-col gap-1">
          <p className="text-[11px] font-medium text-muted-foreground">拉回的每日分组（{runIds.length}）</p>
          <div className="flex flex-wrap gap-1">
            {runIds.map((runId) => (
              <code key={runId} className="rounded bg-background/80 px-1.5 py-0.5 font-mono text-[10px]">
                {runId}
              </code>
            ))}
          </div>
        </div>
      )}

      {failures.length > 0 && (
        <div className="flex flex-col gap-1 rounded-md border border-destructive/30 bg-destructive/5 p-2 text-[11px]">
          <p className="font-medium text-destructive">失败明细（最多显示 10 条）</p>
          {failures.map((item, idx) => (
            <p key={`${item.entityId}-${idx}`} className="break-all text-destructive/90">
              [{syncEntityLabel(item.entityType)}] {item.entityId || '—'}：{item.error}
            </p>
          ))}
        </div>
      )}

      {row.userAgent && (
        <p className="break-all text-[10px] text-muted-foreground">UA：{row.userAgent}</p>
      )}
    </div>
  );
}

const attemptScoreLabel = (score?: string | null) => {
  if (score === 'strong') return { label: '熟练', variant: 'default' as const };
  if (score === 'ok') return { label: '通过', variant: 'secondary' as const };
  if (score === 'weak') return { label: '偏弱', variant: 'outline' as const };
  if (score === 'miss') return { label: '未掌握', variant: 'destructive' as const };
  return { label: score || '—', variant: 'outline' as const };
};

function UserLearningTabs({ overview, loading }: { overview: AdminUserLearningOverview | null; loading?: boolean }) {
  if (loading) {
    return (
      <div className="space-y-3 rounded-xl border p-4">
        <Skeleton className="h-8 w-full" />
        <Skeleton className="h-40 w-full" />
      </div>
    );
  }
  if (!overview) {
    return (
      <div className="rounded-xl border p-4 text-sm text-muted-foreground">
        学习数据暂未加载或暂无记录
      </div>
    );
  }

  const warmupPct = overview.warmup.totalItems > 0
    ? Math.round((overview.warmup.masteredItems / overview.warmup.totalItems) * 100)
    : 0;
  const today = overview.today;
  const recentRuns = overview.recentRuns ?? [];

  return (
    <Tabs defaultValue="today" className="rounded-xl border p-3">
      <TabsList className="grid w-full grid-cols-5">
        <TabsTrigger value="today" className="text-xs">今日任务</TabsTrigger>
        <TabsTrigger value="packages" className="text-xs">学习包</TabsTrigger>
        <TabsTrigger value="warmup" className="text-xs">知识点</TabsTrigger>
        <TabsTrigger value="vn" className="text-xs">VN</TabsTrigger>
        <TabsTrigger value="story" className="text-xs">剧本</TabsTrigger>
      </TabsList>

      <TabsContent value="today" className="mt-3 flex flex-col gap-3">
        {today && (
          <div className="grid grid-cols-2 gap-2">
            <div className="rounded-lg bg-muted/35 px-3 py-2">
              <div className="flex items-center justify-between text-[11px] text-muted-foreground">
                <span>今日练习（{today.date}）</span>
                <span>{today.practiceRunCount} 组</span>
              </div>
              <p className="mt-1 text-base font-bold tabular-nums">
                {today.practiceAttempted}/{today.practiceScheduled} 题
                {today.practiceUnresolved > 0 && (
                  <span className="ml-2 text-xs font-medium text-destructive">未解决错题 {today.practiceUnresolved}</span>
                )}
              </p>
            </div>
            <div className="rounded-lg bg-muted/35 px-3 py-2">
              <div className="flex items-center justify-between text-[11px] text-muted-foreground">
                <span>今日复习（{today.date}）</span>
                <span>{today.reviewRunCount} 组</span>
              </div>
              <p className="mt-1 text-base font-bold tabular-nums">
                {today.reviewAttempted}/{today.reviewScheduled} 题
                {today.reviewUnresolved > 0 && (
                  <span className="ml-2 text-xs font-medium text-destructive">未解决错题 {today.reviewUnresolved}</span>
                )}
              </p>
            </div>
          </div>
        )}

        <div className="flex max-h-64 flex-col gap-2 overflow-y-auto">
          {recentRuns.length ? recentRuns.map((run) => {
            const statusText = run.completed
              ? '已完成'
              : run.unresolvedCount > 0 && run.attemptedCount >= run.scheduledCount
                ? '待重练错题'
                : run.attemptedCount > 0
                  ? '进行中'
                  : '未作答';
            const statusVariant = run.completed
              ? 'default'
              : run.unresolvedCount > 0
                ? 'destructive'
                : run.attemptedCount > 0
                  ? 'secondary'
                  : 'outline';
            return (
              <div key={run.clientRunId} className="flex flex-col gap-1 rounded-lg bg-muted/35 px-3 py-2">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                    <span className="whitespace-nowrap font-mono text-xs text-muted-foreground">{run.date}</span>
                    <Badge variant="outline" className="text-[10px]">
                      {run.mode === 'review' ? '复习' : '练习'}
                    </Badge>
                    {run.isGuided && <Badge variant="secondary" className="text-[10px]">引导热身</Badge>}
                    {run.startedManually && <Badge variant="secondary" className="text-[10px]">手动新开</Badge>}
                    <span className="truncate text-xs font-medium">
                      {run.packTitles.length ? run.packTitles.join('、') : '未关联学习包'}
                    </span>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <span className="text-xs font-semibold tabular-nums">
                      {run.attemptedCount}/{run.scheduledCount}
                    </span>
                    <Badge variant={statusVariant} className="text-[10px]">{statusText}</Badge>
                  </div>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] text-muted-foreground">
                  <code className="truncate font-mono">{run.clientRunId}</code>
                  <span className="whitespace-nowrap">
                    {run.unresolvedCount > 0 ? `错题 ${run.unresolvedCount} · ` : ''}
                    {run.submissionStatus} · {fmtDateTime(run.updatedAt)}
                  </span>
                </div>
              </div>
            );
          }) : <p className="py-4 text-center text-xs text-muted-foreground">最近 7 天暂无今日任务分组</p>}
        </div>
      </TabsContent>

      <TabsContent value="packages" className="mt-3 flex max-h-64 flex-col gap-2 overflow-y-auto">
        {overview.packages.length ? overview.packages.map((pack) => (
          <div key={pack.sceneId} className="rounded-lg bg-muted/35 px-3 py-2">
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <p className="truncate text-sm font-medium">{pack.title}</p>
                <p className="text-[11px] text-muted-foreground">
                  {pack.topicCount} 话题 · 已练 {pack.warmup.practiced ?? pack.warmup.total} 题
                  {pack.warmup.todayPracticed ? `（今日 ${pack.warmup.todayPracticed}）` : ''}
                  {' · '}掌握 {pack.warmup.mastered}/{pack.warmup.total}
                  {' · '}作答 {pack.warmup.attempts} 次
                  {(pack.warmup.due > 0 || pack.warmup.overdue > 0)
                    ? ` · 到期 ${pack.warmup.due} / 逾期 ${pack.warmup.overdue}`
                    : ''}
                </p>
              </div>
              <Badge variant="outline" className="shrink-0 text-[10px]">{pack.mastery}%</Badge>
            </div>
            <Progress value={pack.mastery} className="mt-2 h-1" />
          </div>
        )) : <p className="py-4 text-center text-xs text-muted-foreground">暂无学习包</p>}
      </TabsContent>

      <TabsContent value="warmup" className="mt-3 flex flex-col gap-3">
        <div className="grid grid-cols-4 gap-2 text-center">
          <div className="rounded-lg bg-muted/35 py-2"><p className="text-base font-bold">{overview.warmup.totalItems}</p><p className="text-[10px] text-muted-foreground">已接触题</p></div>
          <div className="rounded-lg bg-muted/35 py-2"><p className="text-base font-bold text-emerald-600">{overview.warmup.masteredItems}</p><p className="text-[10px] text-muted-foreground">掌握</p></div>
          <div className="rounded-lg bg-muted/35 py-2"><p className="text-base font-bold text-amber-600">{overview.warmup.dueItems}</p><p className="text-[10px] text-muted-foreground">今日到期</p></div>
          <div className="rounded-lg bg-muted/35 py-2"><p className="text-base font-bold text-red-600">{overview.warmup.overdueItems}</p><p className="text-[10px] text-muted-foreground">已逾期</p></div>
        </div>
        <Progress value={warmupPct} className="h-1.5" />
        <div className="flex max-h-44 flex-col gap-1.5 overflow-y-auto">
          <p className="text-[11px] font-medium text-muted-foreground">最近答题记录（最近 {overview.warmup.recentAttempts.length} 条）</p>
          {overview.warmup.recentAttempts.length ? overview.warmup.recentAttempts.map((attempt: any) => {
            const score = attemptScoreLabel(attempt.score);
            const title = attempt.payload?.displayLabel || attempt.payload?.label || attempt.itemId || '—';
            return (
              <div key={attempt.id || attempt.clientAttemptId} className="flex items-center justify-between gap-2 rounded-md bg-muted/30 px-2.5 py-1.5 text-xs">
                <div className="min-w-0">
                  <p className="truncate font-medium">{title}</p>
                  <p className="truncate text-[10px] text-muted-foreground">
                    {attempt.type || '—'} · {fmtDateTime(attempt.practicedAt)}
                  </p>
                </div>
                <Badge variant={score.variant} className="shrink-0 text-[10px]">{score.label}</Badge>
              </div>
            );
          }) : <p className="py-3 text-center text-xs text-muted-foreground">暂无最近答题记录</p>}
        </div>
      </TabsContent>

      <TabsContent value="vn" className="mt-3 grid grid-cols-3 gap-2 text-center">
        <div className="rounded-lg bg-muted/35 py-3"><p className="text-lg font-bold">{overview.practice.sessionCount}</p><p className="text-[10px] text-muted-foreground">会话</p></div>
        <div className="rounded-lg bg-muted/35 py-3"><p className="text-lg font-bold">{overview.practice.analyzedCount}</p><p className="text-[10px] text-muted-foreground">已分析</p></div>
        <div className="rounded-lg bg-muted/35 py-3"><p className="text-lg font-bold">{overview.practice.avgScore ?? '—'}</p><p className="text-[10px] text-muted-foreground">均分</p></div>
      </TabsContent>

      <TabsContent value="story" className="mt-3 grid grid-cols-3 gap-2 text-center">
        <div className="rounded-lg bg-muted/35 py-3"><p className="text-lg font-bold">{overview.story.recordCount}</p><p className="text-[10px] text-muted-foreground">记录</p></div>
        <div className="rounded-lg bg-muted/35 py-3"><p className="text-lg font-bold text-emerald-600">{overview.story.passedCount}</p><p className="text-[10px] text-muted-foreground">通过</p></div>
        <div className="rounded-lg bg-muted/35 py-3"><p className="text-lg font-bold text-amber-600">{overview.story.xpEarned}</p><p className="text-[10px] text-muted-foreground">XP</p></div>
      </TabsContent>
    </Tabs>
  );
}

// ─── Main Page ──────────────────────────────────────────────

export function AdminUsersPage() {
  const navigate = useNavigate();
  const { session } = useAuth();

  const { searchParams, updateQuery } = useAdminQueryPatch();
  const page = readQueryInt(searchParams.get('page'), 1);
  const pageSize = readQueryInt(searchParams.get('pageSize'), 10);
  const keyword = readQueryText(searchParams.get('q'));
  const roleFilter = readUserRoleFilter(searchParams.get('role'));
  const membershipFilter = readMembershipFilter(searchParams.get('membership'));
  const verifiedFilter = readVerifiedFilter(searchParams.get('verified'));
  const [data, setData] = useState<AdminUsersResult | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [searchInput, setSearchInput] = useState(keyword);
  const [onlineCount, setOnlineCount] = useState(0);
  const [onlinePreview, setOnlinePreview] = useState<AdminOnlineUser[]>([]);
  const [onlineLoading, setOnlineLoading] = useState(true);
  const [inspectUser, setInspectUser] = useState<AdminUser | null>(null);
  const inspectUserId = readQueryText(searchParams.get('userId'));
  const snapshotInFlight = useRef<Promise<void> | null>(null);

  useEffect(() => {
    if (!session || session.user.role !== 'admin') return;
    if (!inspectUserId) {
      setInspectUser(null);
      return;
    }
    if (inspectUser?.id === inspectUserId) return;
    let cancelled = false;
    void getUserDetail(inspectUserId).then((detail) => {
      if (!cancelled) setInspectUser(detail);
    }).catch(() => {
      if (!cancelled) updateQuery(emptyQueryPatch(USER_INSPECT_QUERY_KEYS), { pageSize: '10' });
    });
    return () => { cancelled = true };
  }, [inspectUserId, inspectUser?.id, session, updateQuery]);

  const openInspectUser = (user: AdminUser) => {
    setInspectUser(user);
    updateQuery({ userId: user.id }, { pageSize: '10' });
  };

  const closeInspectUser = () => {
    setInspectUser(null);
    updateQuery(emptyQueryPatch(USER_INSPECT_QUERY_KEYS), { pageSize: '10' });
  };

  const fetchUsers = useCallback(async () => {
    setIsLoading(true);
    try {
      const result = await listUsers({
        page,
        pageSize,
        keyword: keyword || undefined,
        role: roleFilter || undefined,
        membership: membershipFilter || undefined,
        verified: verifiedFilter || undefined,
      });
      setData(result);
    } catch {
      setData(null);
    } finally {
      setIsLoading(false);
    }
  }, [page, pageSize, keyword, roleFilter, membershipFilter, verifiedFilter]);

  const fetchOnlineSnapshot = useCallback(async () => {
    if (snapshotInFlight.current) return snapshotInFlight.current;
    const run = (async () => {
      setOnlineLoading(true);
      try {
        const result = await getOnlineUsers(ONLINE_PREVIEW_LIMIT);
        setOnlineCount(result.total);
        setOnlinePreview(result.list);
        const previewIds = new Set(result.list.map((u) => u.id));
        const complete = result.total <= result.list.length;
        setData((prev) => {
          if (!prev) return prev;
          return {
            ...prev,
            list: prev.list.map((user) => {
              if (previewIds.has(user.id)) return { ...user, online: true };
              if (complete) return { ...user, online: false };
              return user;
            }),
          };
        });
      } catch {
        // keep previous presence snapshot
      } finally {
        setOnlineLoading(false);
        snapshotInFlight.current = null;
      }
    })();
    snapshotInFlight.current = run;
    return run;
  }, []);

  useEffect(() => {
    fetchUsers();
  }, [fetchUsers]);

  useEffect(() => { setSearchInput(keyword); }, [keyword]);

  useEffect(() => {
    if (!session || session.user.role !== 'admin') return;

    void fetchOnlineSnapshot();
    connectNotificationSocket();

    const handlePresence = (payload: PresencePayload) => {
      setOnlineCount(payload.onlineCount);
      setData((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          list: prev.list.map((user) =>
            user.id === payload.userId ? { ...user, online: payload.online } : user,
          ),
        };
      });

      setOnlinePreview((prev) => {
        if (!payload.online) {
          return prev.filter((u) => u.id !== payload.userId);
        }
        const idx = prev.findIndex((u) => u.id === payload.userId);
        if (idx >= 0) {
          const next = [...prev];
          next[idx] = { ...next[idx], socketCount: payload.socketCount };
          return next;
        }
        if (prev.length < ONLINE_PREVIEW_LIMIT) {
          // Unknown profile: refresh snapshot instead of inventing placeholders.
          void fetchOnlineSnapshot();
        }
        return prev;
      });
    };

    onPresence(handlePresence);

    const sock = getNotificationSocket();
    const onConnect = () => { void fetchOnlineSnapshot(); };
    sock?.on('connect', onConnect);

    return () => {
      offPresence(handlePresence);
      sock?.off('connect', onConnect);
    };
  }, [session, fetchOnlineSnapshot]);

  // Admin guard redirect
  if (session && session.user.role !== 'admin') {
    return (
      <div className="flex flex-col items-center justify-center py-20">
        <ShieldAlert className="h-16 w-16 text-muted-foreground/30" />
        <p className="mt-4 text-lg font-semibold text-muted-foreground">需要管理员权限</p>
        <p className="mt-1 text-sm text-muted-foreground/60">您的账号没有访问此页面的权限</p>
        <Button variant="outline" className="mt-6" onClick={() => navigate('/')}>
          <ArrowLeft className="mr-2 h-4 w-4" />
          返回首页
        </Button>
      </div>
    );
  }

  const handleSearch = () => {
    updateQuery({ q: searchInput, page: 1 }, { pageSize: '10' });
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter') handleSearch();
  };

  const clearFilters = () => {
    setSearchInput('');
    updateQuery({ q: null, role: null, membership: null, verified: null, page: 1 }, { pageSize: '10' });
  };

  const hasFilters = Boolean(keyword || roleFilter || membershipFilter || verifiedFilter);

  const totalPages = data ? Math.ceil(data.total / pageSize) : 0;

  return (
    <div className="space-y-4">
      <Card className="overflow-hidden shadow-none">
        <div className="flex flex-col gap-2 px-4 py-2.5 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h1 className="text-xl font-bold tracking-tight">用户管理</h1>
            <p className="mt-0.5 text-xs text-muted-foreground">账号、会员与学习记录</p>
          </div>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <div className="flex items-center gap-1.5">
              <Users className="h-4 w-4 text-blue-500" />
              <span className="text-sm font-semibold tabular-nums">{data?.total ?? '--'}</span>
              <span className="text-xs text-muted-foreground">当前结果</span>
            </div>
            <div className="h-4 w-px bg-border" />
            <div className="flex items-center gap-1.5">
              <Wifi className="h-4 w-4 text-emerald-500" />
              <span className="text-sm font-semibold tabular-nums">{onlineLoading && onlineCount === 0 ? '--' : onlineCount}</span>
              <span className="text-xs text-muted-foreground">在线</span>
            </div>
            {onlinePreview.length > 0 && (
              <div className="flex items-center -space-x-1.5 pl-1">
                {onlinePreview.slice(0, 8).map((user) => (
                  <button
                    key={user.id}
                    type="button"
                    title={`${user.name || user.email} · 点击查看详情`}
                    aria-label={`查看 ${user.name || user.email} 的详情`}
                    onClick={() => updateQuery({ userId: user.id }, { pageSize: '10' })}
                    className="rounded-full transition-transform hover:z-10 hover:-translate-y-0.5 focus-visible:z-10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <AdminUserAvatar
                      name={user.name}
                      email={user.email}
                      image={user.image}
                      online
                      className="h-6 w-6 border-2 border-background"
                      fallbackClassName="bg-emerald-500/15 text-[8px] text-emerald-700"
                    />
                  </button>
                ))}
                {onlineCount > 8 && (
                  <span className="relative flex h-6 min-w-6 items-center justify-center rounded-full border-2 border-background bg-muted px-1 text-[9px] font-medium text-muted-foreground">
                    +{onlineCount - 8}
                  </span>
                )}
              </div>
            )}
          </div>
        </div>

        <div className="admin-filters flex flex-wrap items-center gap-2 border-t bg-muted/10 p-2.5">
          <div className="relative min-w-[240px] flex-1 lg:max-w-sm">
            <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              aria-label="搜索用户"
              placeholder="搜索邮箱、姓名或用户名"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              onKeyDown={handleKeyDown}
              className="h-9 bg-background pl-9"
            />
          </div>
          <Button onClick={handleSearch} size="sm" className="h-9">搜索</Button>
          <Select
            aria-label="筛选角色"
            className="h-9 w-[132px] bg-background"
            value={roleFilter}
            onChange={(e) => updateQuery({ role: e.target.value, page: 1 }, { pageSize: '10' })}
          >
            <option value="">全部角色</option>
            <option value="user">普通用户</option>
            <option value="creator">创作者</option>
            <option value="admin">管理员</option>
          </Select>
          <Select
            aria-label="筛选会员状态"
            className="h-9 w-[140px] bg-background"
            value={membershipFilter}
            onChange={(e) => updateQuery({ membership: e.target.value, page: 1 }, { pageSize: '10' })}
          >
            <option value="">全部会员</option>
            <option value="free">免费用户</option>
            <option value="active">生效中</option>
            <option value="expired">已过期</option>
            <option value="cancelled">已取消</option>
          </Select>
          <Select
            aria-label="筛选邮箱验证状态"
            className="h-9 w-[140px] bg-background"
            value={verifiedFilter}
            onChange={(e) => updateQuery({ verified: e.target.value, page: 1 }, { pageSize: '10' })}
          >
            <option value="">全部验证状态</option>
            <option value="true">邮箱已验证</option>
            <option value="false">邮箱未验证</option>
          </Select>
          {hasFilters && (
            <Button variant="ghost" size="sm" className="h-9 text-muted-foreground" onClick={clearFilters}>
              <RotateCcw className="mr-1.5 h-3.5 w-3.5" />
              重置
            </Button>
          )}
        </div>

      </Card>

      {inspectUser && (
        <UserRow
          user={inspectUser}
          hideRow
          detailOpen
          onDetailOpenChange={(open) => { if (!open) closeInspectUser(); }}
          onRoleUpdated={fetchUsers}
        />
      )}

      {/* 用户表格 */}
      <Card>
        <CardContent className="p-0">
          {isLoading ? (
            <div className="space-y-2 p-4">
              {[1, 2, 3, 4, 5].map((i) => (
                <Skeleton key={i} className="h-14 w-full" />
              ))}
            </div>
          ) : !data || data.list.length === 0 ? (
            <div className="flex flex-col items-center py-16 text-center">
              <Users className="h-12 w-12 text-muted-foreground/30" />
              <p className="mt-4 text-sm font-medium text-muted-foreground">
                {keyword ? '没有匹配的用户' : '暂无用户'}
              </p>
              <p className="mt-1 text-xs text-muted-foreground/60">
                {keyword ? '尝试更换搜索关键词' : '用户注册后会显示在这里'}
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead>
                  <tr className="border-b border-border bg-muted/40">
                    <th className="px-4 py-3 text-left text-xs font-semibold text-muted-foreground uppercase tracking-wider">
                      用户
                    </th>
                    <th className="hidden px-4 py-3 text-left text-xs font-semibold text-muted-foreground uppercase tracking-wider md:table-cell">
                      账号状态
                    </th>
                    <th className="hidden px-4 py-3 text-left text-xs font-semibold text-muted-foreground uppercase tracking-wider lg:table-cell">
                      学习记录
                    </th>
                    <th className="hidden px-4 py-3 text-left text-xs font-semibold text-muted-foreground uppercase tracking-wider xl:table-cell">
                      会员状态
                    </th>
                    <th className="hidden px-4 py-3 text-left text-xs font-semibold text-muted-foreground uppercase tracking-wider lg:table-cell">
                      最近活跃
                    </th>
                    <th className="px-4 py-3 text-center text-xs font-semibold text-muted-foreground uppercase tracking-wider w-[60px]">
                      内测
                    </th>
                    <th className="px-4 py-3 text-right text-xs font-semibold text-muted-foreground uppercase tracking-wider">
                      操作
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {data.list.map((user) => (
                    <UserRow
                      key={user.id}
                      user={user}
                      onRoleUpdated={fetchUsers}
                      onInspect={() => openInspectUser(user)}
                    />
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {/* 分页 */}
          {data && data.total > 0 && (
            <AdminPagination
              total={data.total}
              page={Math.min(page, Math.max(1, totalPages))}
              pageSize={pageSize}
              onPageChange={(nextPage) => updateQuery({ page: nextPage }, { pageSize: '10' })}
              onPageSizeChange={(size) => updateQuery({ pageSize: size, page: 1 }, { pageSize: '10' })}
            />
          )}
        </CardContent>
      </Card>
    </div>
  );
}

// ─── 单行用户组件 ──────────────────────────────────────────────────────────

function OtaToggle({
  userId,
  enabled,
  onToggled,
}: {
  userId: string;
  enabled: boolean;
  onToggled: () => void;
}) {
  const [loading, setLoading] = useState(false);
  const [checked, setChecked] = useState(enabled);

  useEffect(() => {
    setChecked(enabled);
  }, [enabled]);

  const handleToggle = async (next: boolean) => {
    setChecked(next);
    setLoading(true);
    try {
      // 打开内测 = staging 通道，关闭 = 恢复普通用户
      await updateUserOtaTest(userId, {
        enabled: next,
        channel: next ? 'staging' : 'production',
      });
      onToggled();
    } catch {
      setChecked(!next);
    } finally {
      setLoading(false);
    }
  };

  return (
    <Switch
      checked={checked}
      onCheckedChange={handleToggle}
      disabled={loading}
    />
  );
}

const USER_DETAIL_TABS = ['learning', 'notebooks', 'practice', 'access', 'sync', 'ota', 'ai'] as const

function UserRow({
  user,
  onRoleUpdated,
  hideRow = false,
  detailOpen: controlledOpen,
  onDetailOpenChange,
  onInspect,
}: {
  user: AdminUser;
  onRoleUpdated: () => void;
  hideRow?: boolean;
  detailOpen?: boolean;
  onDetailOpenChange?: (open: boolean) => void;
  onInspect?: () => void;
}) {
  const { searchParams, updateQuery } = useAdminQueryPatch();
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
  const detailOpen = controlledOpen ?? uncontrolledOpen;
  const setDetailOpen = (open: boolean) => {
    onDetailOpenChange?.(open);
    if (controlledOpen === undefined) setUncontrolledOpen(open);
  };
  const [roleConfirmOpen, setRoleConfirmOpen] = useState(false);
  const [newRole, setNewRole] = useState<'user' | 'creator' | 'admin'>(user.role);
  const [updating, setUpdating] = useState(false);
  const [detail, setDetail] = useState<AdminUserDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [learningOverview, setLearningOverview] = useState<AdminUserLearningOverview | null>(null);
  const [learningOverviewLoading, setLearningOverviewLoading] = useState(false);
  const detailTabRaw = readQueryText(searchParams.get('userTab'), 'learning');
  const detailTab = (USER_DETAIL_TABS as readonly string[]).includes(detailTabRaw) ? detailTabRaw : 'learning';
  const loginPage = readQueryInt(searchParams.get('loginPage'), 1);
  const loginPageSize = readQueryInt(searchParams.get('loginPageSize'), 10);
  const syncPage = readQueryInt(searchParams.get('syncPage'), 1);
  const syncPageSize = readQueryInt(searchParams.get('syncPageSize'), 20);
  const syncDirectionFilter = readQueryText(searchParams.get('syncDir'));
  const [aiUsage, setAiUsage] = useState<UserAiUsage | null>(null);
  const [aiUsageLoading, setAiUsageLoading] = useState(false);
  const [otaSaving, setOtaSaving] = useState(false);
  const [otaEnabled, setOtaEnabled] = useState(false);
  const [otaChannel, setOtaChannel] = useState('production');
  const [otaPlatform, setOtaPlatform] = useState('');
  const [otaReleaseLine, setOtaReleaseLine] = useState('');
  const [otaTargetVersion, setOtaTargetVersion] = useState('');
  const [otaNotes, setOtaNotes] = useState('');
  const [loginHistory, setLoginHistory] = useState<AdminLoginHistoryResult | null>(null);
  const [loginHistoryLoading, setLoginHistoryLoading] = useState(false);
  const [syncHistory, setSyncHistory] = useState<AdminSyncHistoryResult | null>(null);
  const [syncHistoryLoading, setSyncHistoryLoading] = useState(false);
  const [expandedSyncIds, setExpandedSyncIds] = useState<Set<string>>(() => new Set());
  const [clientLogOpen, setClientLogOpen] = useState(false);
  const loadedForOpenRef = useRef(false);

  const loadLoginHistory = async (page = 1, pageSize = loginHistory?.pageSize ?? 10) => {
    setLoginHistoryLoading(true);
    try {
      setLoginHistory(await getUserLoginHistory(user.id, { page, pageSize }));
    } finally {
      setLoginHistoryLoading(false);
    }
  };

  const loadSyncHistory = async (
    page = 1,
    pageSize = syncHistory?.pageSize ?? 20,
    direction = syncDirectionFilter,
  ) => {
    setSyncHistoryLoading(true);
    try {
      setSyncHistory(await getUserSyncHistory(user.id, {
        page,
        pageSize,
        direction: direction || undefined,
      }));
    } finally {
      setSyncHistoryLoading(false);
    }
  };

  const loadLearningOverview = useCallback(async () => {
    setLearningOverviewLoading(true);
    try {
      setLearningOverview(await getUserLearningOverview(user.id, localDateKey()));
    } catch {
      setLearningOverview(null);
    } finally {
      setLearningOverviewLoading(false);
    }
  }, [user.id]);

  const loadAiUsage = useCallback(async () => {
    setAiUsageLoading(true);
    try {
      setAiUsage(await getUserAiUsage(user.id));
    } catch {
      setAiUsage(null);
    } finally {
      setAiUsageLoading(false);
    }
  }, [user.id]);

  const loadDetail = useCallback(async () => {
    setDetailLoading(true);
    setLearningOverview(null);
    setLoginHistory(null);
    setSyncHistory(null);
    setExpandedSyncIds(new Set());
    setAiUsage(null);
    try {
      const d = await getUserDetail(user.id);
      setDetail(d);
      setOtaEnabled(Boolean(d.mobileOtaTester?.enabled));
      setOtaChannel(d.mobileOtaTester?.channel || 'production');
      setOtaPlatform(d.mobileOtaTester?.platform || '');
      setOtaReleaseLine(d.mobileOtaTester?.targetReleaseLine || '');
      setOtaTargetVersion(d.mobileOtaTester?.targetVersion || '');
      setOtaNotes(d.mobileOtaTester?.notes || '');
      void loadLearningOverview();
    } catch {
      setDetail(null);
    } finally {
      setDetailLoading(false);
    }
  }, [user.id, loadLearningOverview]);

  const handleDetailTabChange = (tab: string) => {
    updateQuery({ userTab: tab }, { userTab: 'learning', pageSize: '10', loginPageSize: '10', syncPageSize: '20' });
    if (tab === 'learning' && !learningOverview && !learningOverviewLoading) void loadLearningOverview();
    if (tab === 'ai' && !aiUsage && !aiUsageLoading) void loadAiUsage();
  };

  const openDetail = () => {
    if (onInspect) {
      onInspect();
      return;
    }
    loadedForOpenRef.current = false;
    setDetailOpen(true);
  };

  useEffect(() => {
    if (!detailOpen) {
      loadedForOpenRef.current = false;
      setClientLogOpen(false);
      setLearningOverview(null);
      setLoginHistory(null);
      setSyncHistory(null);
      setAiUsage(null);
      return;
    }
    if (loadedForOpenRef.current) return;
    loadedForOpenRef.current = true;
    void loadDetail();
  }, [detailOpen, loadDetail, user.id]);

  useEffect(() => {
    if (!detailOpen) return;
    if (detailTab === 'learning' && !learningOverview && !learningOverviewLoading) void loadLearningOverview();
    if (detailTab === 'access') void loadLoginHistory(loginPage, loginPageSize);
    if (detailTab === 'sync') void loadSyncHistory(syncPage, syncPageSize, syncDirectionFilter);
    if (detailTab === 'ai' && !aiUsage && !aiUsageLoading) void loadAiUsage();
    // History loaders read current query page/size; identity is stable enough for this panel.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detailOpen, detailTab, loginPage, loginPageSize, syncPage, syncPageSize, syncDirectionFilter, user.id]);

  useEffect(() => {
    if (!detailOpen) return;
    const handlePresence = (payload: PresencePayload) => {
      if (payload.userId !== user.id) return;
      setDetail((prev) =>
        prev
          ? {
              ...prev,
              presence: { online: payload.online, socketCount: payload.socketCount },
              online: payload.online,
            }
          : prev,
      );
    };
    onPresence(handlePresence);
    return () => offPresence(handlePresence);
  }, [detailOpen, user.id]);

  const handleSaveOtaTest = async () => {
    setOtaSaving(true);
    try {
      // enabled 由列表 Switch 控制，这里只保存高级配置
      const next = await updateUserOtaTest(user.id, {
        enabled: true, // 能打开详情说明 Switch 已开，保持 enabled
        channel: otaChannel,
        platform: otaPlatform || undefined,
        targetReleaseLine: otaReleaseLine || undefined,
        targetVersion: otaTargetVersion || undefined,
        notes: otaNotes || undefined,
      });
      setDetail((prev) => prev ? { ...prev, mobileOtaTester: next } : prev);
      onRoleUpdated();
    } catch {
      // ignore
    } finally {
      setOtaSaving(false);
    }
  };

  const handleRoleChange = async () => {
    if (newRole === user.role) {
      setRoleConfirmOpen(false);
      return;
    }
    setUpdating(true);
    try {
      await updateUserRole(user.id, newRole);
      onRoleUpdated();
      setRoleConfirmOpen(false);
    } catch {
      // ignore
    } finally {
      setUpdating(false);
    }
  };

  return (
    <>
      {!hideRow && (
      <tr
        className="transition-colors hover:bg-muted/30 cursor-pointer"
        onClick={() => { void openDetail(); }}
      >
        <td className="min-w-[230px] px-4 py-3.5">
          <div className="flex items-center gap-3 min-w-0">
            <AdminUserAvatar
              name={user.name}
              email={user.email}
              image={user.image}
              online={user.online}
              fallbackClassName={cn(
                user.role === 'admin'
                  ? 'bg-amber-500/15 text-amber-600'
                  : 'bg-primary/10 text-primary',
              )}
            />
            <div className="min-w-0">
              <p className="text-sm font-medium truncate">
                {user.name || '未命名'}
                {user.role === 'admin' && (
                  <Shield className="inline-block ml-1.5 h-3.5 w-3.5 text-amber-500" />
                )}
              </p>
              <p className="text-xs text-muted-foreground truncate">{user.email}</p>
              <p className="mt-0.5 truncate text-[11px] text-muted-foreground/70">
                {user.username ? `@${user.username}` : `注册于 ${new Date(user.createdAt).toLocaleDateString('zh-CN')}`}
                {user.online && <span className="ml-2 font-medium text-emerald-600">在线</span>}
              </p>
            </div>
          </div>
        </td>
        <td className="hidden min-w-[130px] px-4 py-3.5 md:table-cell">
          <div className="space-y-1.5">
            <Badge
              variant={user.role === 'admin' ? 'default' : 'secondary'}
              className={cn(
                'text-[11px]',
                user.role === 'admin' && 'bg-amber-500/15 text-amber-700 hover:bg-amber-500/15'
              )}
            >
              {user.role === 'admin' ? '管理员' : user.role === 'creator' ? '创作者' : '普通用户'}
            </Badge>
            <div className={cn('flex items-center gap-1.5 text-[11px]', user.emailVerified ? 'text-emerald-600' : 'text-muted-foreground')}>
              {user.emailVerified ? <CheckCircle2 className="h-3.5 w-3.5" /> : <XCircle className="h-3.5 w-3.5" />}
              邮箱{user.emailVerified ? '已验证' : '未验证'}
            </div>
          </div>
        </td>
        <td className="hidden min-w-[190px] px-4 py-3.5 lg:table-cell">
          <div className="flex items-center gap-5">
            <div>
              <p className="text-sm font-semibold tabular-nums">{user.practiceSessionCount ?? 0}</p>
              <p className="mt-0.5 text-[11px] text-muted-foreground">练习</p>
            </div>
            <div className="h-7 w-px bg-border" />
            <div>
              <p className="text-sm font-semibold tabular-nums">{user.storyRecordCount ?? 0}</p>
              <p className="mt-0.5 text-[11px] text-muted-foreground">剧情记录</p>
            </div>
          </div>
        </td>
        <td className="hidden min-w-[160px] px-4 py-3.5 xl:table-cell">
          {user.membership ? (
            <div className="space-y-1">
              <div className="flex items-center gap-1.5">
                <span className="text-sm font-medium">{user.membership.plan?.name || '会员'}</span>
                <Badge
                  variant="outline"
                  className={cn(
                    'h-5 px-1.5 text-[10px]',
                    user.membership.status === 'active'
                      ? 'border-amber-300 bg-amber-500/10 text-amber-700'
                      : 'text-muted-foreground',
                  )}
                >
                  {user.membership.status === 'active' ? '生效中' : user.membership.status === 'expired' ? '已过期' : '已取消'}
                </Badge>
              </div>
              <p className="text-[11px] text-muted-foreground">
                {user.membership.expiredAt ? `${new Date(user.membership.expiredAt).toLocaleDateString('zh-CN')} 到期` : '长期有效'}
              </p>
            </div>
          ) : (
            <div>
              <p className="text-sm text-foreground">免费用户</p>
              <p className="mt-1 text-[11px] text-muted-foreground">暂无订阅</p>
            </div>
          )}
        </td>
        <td className="hidden min-w-[190px] px-4 py-3.5 lg:table-cell">
          <div className="max-w-[210px] space-y-1">
            <p className="truncate text-sm text-foreground">{summarizeUserAgent(user.recentSession?.userAgent)}</p>
            <p className="truncate text-[11px] text-muted-foreground">
              {user.recentSession
                ? `${new Date(user.recentSession.updatedAt).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })} · ${user.activeSessionCount ?? 0} 个会话`
                : '暂无登录记录'}
            </p>
            {(user.mobileOtaTester?.lastNativeVersion || user.mobileOtaTester?.lastBundleVersion) && (
              <p className="truncate text-[10px] text-muted-foreground/70">
                {user.mobileOtaTester.lastNativeVersion && `原生 v${user.mobileOtaTester.lastNativeVersion}`}
                {user.mobileOtaTester.lastNativeVersion && user.mobileOtaTester.lastBundleVersion && ' · '}
                {user.mobileOtaTester.lastBundleVersion && `资源 v${user.mobileOtaTester.lastBundleVersion}`}
              </p>
            )}
          </div>
        </td>
        <td className="px-4 py-3.5 text-center" onClick={(e) => e.stopPropagation()}>
          <OtaToggle
            userId={user.id}
            enabled={user.mobileOtaTester?.enabled ?? false}
            onToggled={onRoleUpdated}
          />
        </td>
        <td className="whitespace-nowrap px-4 py-3.5 text-right">
          <MembershipEditor userId={user.id} name={user.name || user.email} onSaved={() => { setDetail(null); onRoleUpdated() }} />
          <Button
            variant="ghost"
            size="sm"
            className="h-8 text-xs"
            onClick={(e) => {
              e.stopPropagation();
              openDetail();
            }}
          >
            详情
          </Button>
        </td>
      </tr>
      )}

      {/* 用户详情弹窗 */}
      <Dialog open={detailOpen} onOpenChange={setDetailOpen}>
        <DialogContent className="h-[92vh] w-[calc(100vw-24px)] max-w-[1240px] overflow-hidden p-0 sm:h-[88vh] sm:w-[calc(100vw-32px)]">
          {detailLoading ? (
            <div className="grid h-full grid-cols-1 md:grid-cols-[288px_minmax(0,1fr)]">
              <div className="border-r p-5">
                <Skeleton className="h-20 w-full" />
                <Skeleton className="mt-5 h-40 w-full" />
                <Skeleton className="mt-5 h-28 w-full" />
              </div>
              <div className="p-5 pr-14">
                <Skeleton className="h-10 w-72" />
                <Skeleton className="mt-5 h-[520px] w-full" />
              </div>
            </div>
          ) : detail ? (
            <div className="grid h-full min-h-0 grid-cols-1 md:grid-cols-[288px_minmax(0,1fr)]">
              <aside className="hidden min-h-0 flex-col border-r bg-muted/20 md:flex">
                <div className="border-b px-5 py-4">
                  <DialogTitle className="text-base">用户详情</DialogTitle>
                  <DialogDescription className="mt-1 text-xs">账号状态、学习进度、设备、同步与用量</DialogDescription>
                </div>

                <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-4">
                  <div className="flex items-start gap-3 rounded-xl border bg-background p-3.5">
                    <AdminUserAvatar
                      name={detail.name}
                      email={detail.email}
                      image={detail.image}
                      online={detail.presence?.online}
                      className="h-12 w-12 rounded-xl"
                      fallbackClassName={cn(
                        'rounded-xl text-lg font-bold',
                        detail.role === 'admin'
                          ? 'bg-amber-500/15 text-amber-600'
                          : 'bg-primary/10 text-primary',
                      )}
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <p className="truncate text-base font-semibold">{detail.name || '未命名'}</p>
                        <Badge
                          variant={detail.role === 'admin' ? 'default' : 'secondary'}
                          className={cn('shrink-0 text-xs', detail.role === 'admin' && 'bg-amber-500/15 text-amber-700 hover:bg-amber-500/15')}
                        >
                          {detail.role === 'admin' ? '管理员' : detail.role === 'creator' ? '创作者' : '用户'}
                        </Badge>
                      </div>
                      {detail.username && <p className="truncate text-sm text-muted-foreground">@{detail.username}</p>}
                      <div className="mt-2 flex flex-wrap items-center gap-2">
                        <Badge
                          variant="outline"
                          className={cn('text-xs', detail.presence?.online ? 'border-emerald-300 text-emerald-600' : 'text-muted-foreground')}
                        >
                          {detail.presence?.online ? `在线 · ${detail.presence.socketCount} 连接` : '离线'}
                        </Badge>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          className="h-6 gap-1 px-2 text-xs"
                          onClick={() => setClientLogOpen(true)}
                        >
                          <Terminal className="h-3 w-3" />
                          实时日志
                        </Button>
                      </div>
                    </div>
                  </div>

                  <div className="space-y-2.5 rounded-xl border bg-background px-3.5 py-3.5 text-xs">
                    <p className="pb-1 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">账号信息</p>
                    <div className="flex items-center gap-2">
                      <Mail className="h-3.5 w-3.5 text-muted-foreground" />
                      <span className="min-w-0 flex-1 truncate">{detail.email}</span>
                      <Badge variant="outline" className={cn('text-[10px]', detail.emailVerified ? 'border-emerald-300 text-emerald-600' : 'text-muted-foreground')}>
                        {detail.emailVerified ? '已验证' : '未验证'}
                      </Badge>
                    </div>
                    {detail.phoneNumber && (
                      <div className="flex items-center gap-2">
                        <Phone className="h-3.5 w-3.5 text-muted-foreground" />
                        <span className="min-w-0 flex-1 truncate">{detail.phoneNumber}</span>
                      </div>
                    )}
                    <div className="flex items-center gap-2 border-t pt-2.5 text-muted-foreground">
                      <Calendar className="h-3.5 w-3.5" />
                      <span>{fmtDateTime(detail.createdAt)} 注册</span>
                    </div>
                  </div>

                  {detail.membership ? (
                    <div className="space-y-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3.5 py-3.5">
                      <div className="flex items-center justify-between gap-2">
                        <p className="text-sm font-medium text-amber-700">{detail.membership.plan?.name || '会员'}</p>
                        <Badge variant="outline" className="text-[10px]">
                          {billingCycleLabel(detail.membership.rcProductId)}
                        </Badge>
                      </div>
                      <p className="text-xs text-muted-foreground">
                        {detail.membership.status === 'active' ? '生效中' : detail.membership.status === 'expired' ? '已过期' : '已取消'}
                        {detail.membership.rcProductId ? ` · ${detail.membership.autoRenew ? '自动续费' : '到期停止'}` : ''}
                      </p>
                      <p className="text-xs text-muted-foreground">到期 {fmtDateTime(detail.membership.expiredAt)}</p>
                      {detail.membership.pendingProductId && (
                        <p className="text-xs text-amber-700">到期后改{billingCycleLabel(detail.membership.pendingProductId)}</p>
                      )}
                      {(detail.membershipPurchases ?? []).length > 0 && (
                        <details className="group border-t border-amber-500/20 pt-2 [&>summary::-webkit-details-marker]:hidden">
                          <summary className="flex cursor-pointer list-none items-center justify-between text-[11px] font-medium text-amber-800/80">
                            <span>购买流水 · {(detail.membershipPurchases ?? []).length} 条</span>
                            <ChevronDown className="h-3.5 w-3.5 transition-transform group-open:rotate-180" />
                          </summary>
                          <div className="mt-2 space-y-2">
                            {(detail.membershipPurchases ?? []).map((purchase) => (
                              <div key={purchase.id} className="rounded-md bg-background/70 px-2.5 py-2 text-[11px]">
                                <p className="font-medium text-foreground">{billingCycleLabel(null, purchase.kind)}</p>
                                <p className="mt-0.5 text-muted-foreground">购买于 {fmtDateTime(purchase.purchasedAt)}</p>
                              </div>
                            ))}
                          </div>
                        </details>
                      )}
                    </div>
                  ) : (
                    <div className="rounded-xl border bg-background px-3.5 py-3.5">
                      <p className="text-sm font-medium">免费用户</p>
                      <p className="mt-1 text-xs text-muted-foreground">暂无会员订阅</p>
                    </div>
                  )}

                  {detail.learningGoals && detail.learningGoals.length > 0 && (
                    <div className="rounded-xl border bg-background px-3.5 py-3.5">
                      <p className="mb-2.5 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">学习目标</p>
                      <div className="flex flex-wrap gap-1.5">
                        {detail.learningGoals.map((goal) => (
                          <Badge key={goal} variant="secondary" className="font-normal text-[11px]">
                            {learningGoalLabels[goal] ?? goal}
                          </Badge>
                        ))}
                      </div>
                    </div>
                  )}
                </div>

                <div className="border-t p-4">
                  <p className="mb-2 text-xs font-medium text-muted-foreground">角色管理</p>
                  <div className="grid grid-cols-3 gap-1.5">
                    <Button
                      variant={detail.role === 'user' ? 'default' : 'outline'}
                      size="sm"
                      onClick={() => { setNewRole('user'); setRoleConfirmOpen(true); }}
                    >
                      普通
                    </Button>
                    <Button
                      variant={detail.role === 'creator' ? 'default' : 'outline'}
                      size="sm"
                      onClick={() => { setNewRole('creator'); setRoleConfirmOpen(true); }}
                    >
                      创作者
                    </Button>
                    <Button
                      variant={detail.role === 'admin' ? 'default' : 'outline'}
                      size="sm"
                      onClick={() => { setNewRole('admin'); setRoleConfirmOpen(true); }}
                    >
                      管理员
                    </Button>
                  </div>
                </div>
              </aside>

              <section className="flex min-h-0 flex-col">
                <Tabs value={detailTab} onValueChange={handleDetailTabChange} className="flex min-h-0 flex-1 flex-col">
                  <div className="overflow-x-auto border-b px-4 py-3 pr-14">
                    <TabsList className="w-max min-w-full justify-start">
                      <TabsTrigger value="learning">学习追踪</TabsTrigger>
                      <TabsTrigger value="notebooks">学习本</TabsTrigger>
                      <TabsTrigger value="practice">练习记录</TabsTrigger>
                      <TabsTrigger value="access">设备账号</TabsTrigger>
                      <TabsTrigger value="sync">同步记录</TabsTrigger>
                      <TabsTrigger value="ota">内测配置</TabsTrigger>
                      <TabsTrigger value="ai">AI 用量</TabsTrigger>
                    </TabsList>
                  </div>

                  <div className="min-h-0 flex-1 overflow-y-auto px-5 py-5">
                    <TabsContent value="learning" className="m-0 flex flex-col gap-4">
                      {learningOverviewLoading ? (
                        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                          {Array.from({ length: 8 }).map((_, index) => (
                            <Skeleton key={index} className="h-[72px] w-full" />
                          ))}
                        </div>
                      ) : (
                      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                        <StatDot
                          icon={Clock3}
                          label="累计学习时长"
                          value={fmtStudyDuration(learningOverview?.statistics?.activeSeconds)}
                          accent="amber"
                        />
                        <StatDot
                          icon={Calendar}
                          label="活跃天数"
                          value={learningOverview?.statistics?.activeDays ?? 0}
                          accent="rose"
                        />
                        <StatDot
                          icon={Flame}
                          label="连续天数"
                          value={learningOverview?.statistics?.currentStreakDays ?? 0}
                          accent="amber"
                        />
                        <StatDot
                          icon={CheckSquare}
                          label="累计答题（去重）"
                          value={learningOverview?.statistics?.uniqueQuestionsAnswered ?? 0}
                          accent="emerald"
                        />
                        <StatDot
                          icon={Layers}
                          label="总作答次数"
                          value={learningOverview?.warmup.attemptCount ?? 0}
                          accent="violet"
                        />
                        <StatDot
                          icon={Target}
                          label="今日练习"
                          value={learningOverview?.today
                            ? `${learningOverview.today.practiceAttempted}/${learningOverview.today.practiceScheduled}`
                            : '0/0'}
                          accent="cyan"
                        />
                        <StatDot
                          icon={RotateCcw}
                          label="今日复习"
                          value={learningOverview?.today
                            ? `${learningOverview.today.reviewAttempted}/${learningOverview.today.reviewScheduled}`
                            : '0/0'}
                          accent="blue"
                        />
                        <StatDot
                          icon={CheckCircle2}
                          label="已掌握"
                          value={learningOverview?.warmup.masteredItems ?? 0}
                          accent="emerald"
                        />
                      </div>
                      )}
                      <UserLearningTabs overview={learningOverview} loading={learningOverviewLoading} />
                    </TabsContent>

                    <TabsContent value="access" className="m-0 space-y-4">
                      <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1fr)_280px]">
                        <div className="rounded-lg border">
                          <div className="flex items-center justify-between border-b px-4 py-3">
                            <p className="flex items-center gap-2 text-sm font-medium">
                              <MonitorSmartphone className="h-4 w-4 text-emerald-500" />
                              登录历史
                            </p>
                            <Badge variant="outline" className="text-xs">共 {loginHistory?.total ?? 0} 次登录</Badge>
                          </div>
                          <div className="divide-y">
                            {loginHistoryLoading ? (
                              <div className="flex items-center justify-center px-4 py-10 text-sm text-muted-foreground">
                                <Loader2 className="mr-2 h-4 w-4 animate-spin" />加载登录记录
                              </div>
                            ) : loginHistory?.list.length ? loginHistory.list.map((session) => (
                              <div key={session.id} className="px-4 py-3">
                                <div className="flex items-center justify-between gap-3">
                                  <p className="truncate text-sm font-medium">
                                    {session.deviceName || session.deviceModel || summarizeUserAgent(session.userAgent)}
                                  </p>
                                  <span className="shrink-0 text-[11px] text-muted-foreground">登录于 {fmtDateTime(session.loginAt)}</span>
                                </div>
                                <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                                  <Badge variant="outline" className="text-[10px]">{platformLabel(session.platform)}</Badge>
                                  {(session.operatingSystem || session.osVersion) && (
                                    <Badge variant="secondary" className="text-[10px]">
                                      {[session.operatingSystem, session.osVersion].filter(Boolean).join(' ')}
                                    </Badge>
                                  )}
                                  {session.nativeVersion && <Badge variant="secondary" className="text-[10px]">App {versionWithBuild(session.nativeVersion, session.nativeBuild)}</Badge>}
                                  {session.bundleVersion && <Badge variant="secondary" className="text-[10px]">OTA v{session.bundleVersion}</Badge>}
                                </div>
                                <p className="mt-1.5 truncate text-xs text-muted-foreground">
                                  IP: {session.ipAddress || '未知'} · 厂商: {session.manufacturer || '未知'} · 过期: {fmtDateTime(session.expiresAt)}
                                </p>
                              </div>
                            )) : <p className="px-4 py-8 text-center text-sm text-muted-foreground">暂无登录记录</p>}
                          </div>
                          {loginHistory && (
                            <AdminPagination
                              total={loginHistory.total}
                              page={loginHistory.page}
                              pageSize={loginHistory.pageSize}
                              pageSizes={[5, 10, 20, 50]}
                              onPageChange={(page) => updateQuery({ loginPage: page }, { loginPageSize: '10', userTab: 'learning', pageSize: '10' })}
                              onPageSizeChange={(pageSize) => updateQuery({ loginPageSize: pageSize, loginPage: 1 }, { loginPageSize: '10', userTab: 'learning', pageSize: '10' })}
                            />
                          )}
                        </div>

                        <div className="space-y-4">
                          <div className="rounded-lg border px-4 py-3">
                            <p className="mb-3 flex items-center gap-2 text-sm font-medium">
                              <Link2 className="h-4 w-4 text-blue-500" />
                              绑定账号
                            </p>
                            {detail.accounts?.length ? (
                              <div className="flex flex-wrap gap-2">
                                {detail.accounts.map((account) => (
                                  <Badge key={account.id} variant="secondary" className="text-xs">
                                    {account.providerId === 'credential' ? '邮箱密码' : account.providerId === 'wechat' ? '微信' : account.providerId === 'apple' ? 'Apple' : account.providerId}
                                  </Badge>
                                ))}
                              </div>
                            ) : <p className="text-xs text-muted-foreground">暂无绑定账号</p>}
                          </div>

                          <div className="rounded-lg border px-4 py-3">
                            <div className="mb-3 flex items-center justify-between gap-2">
                              <p className="text-sm font-medium">最近设备</p>
                              <Badge variant="outline" className="text-xs">
                                {platformLabel(detail.mobileOtaTester?.lastPlatform)}
                              </Badge>
                            </div>
                            <div className="space-y-2 text-xs">
                              <div>
                                <p className="text-muted-foreground">设备</p>
                                <p className="mt-0.5 text-sm font-medium">
                                  {detail.mobileOtaTester?.lastDeviceName || detail.mobileOtaTester?.lastDeviceModel || summarizeUserAgent(detail.sessions?.[0]?.userAgent)}
                                </p>
                                {detail.mobileOtaTester?.lastDeviceModel && detail.mobileOtaTester?.lastDeviceName && (
                                  <p className="mt-0.5 text-muted-foreground">{detail.mobileOtaTester.lastDeviceModel}</p>
                                )}
                              </div>
                              <div className="grid grid-cols-2 gap-2">
                                <div className="rounded-md bg-muted/40 px-2 py-1.5">
                                  <p className="text-muted-foreground">系统</p>
                                  <p className="mt-0.5 font-medium">
                                    {detail.mobileOtaTester?.lastOperatingSystem || platformLabel(detail.mobileOtaTester?.lastPlatform)}
                                    {detail.mobileOtaTester?.lastOsVersion ? ` ${detail.mobileOtaTester.lastOsVersion}` : ''}
                                  </p>
                                </div>
                                <div className="rounded-md bg-muted/40 px-2 py-1.5">
                                  <p className="text-muted-foreground">厂商</p>
                                  <p className="mt-0.5 font-medium">{detail.mobileOtaTester?.lastManufacturer || '暂无'}</p>
                                </div>
                                <div className="rounded-md bg-muted/40 px-2 py-1.5">
                                  <p className="text-muted-foreground">App</p>
                                  <p className="mt-0.5 font-medium">{versionWithBuild(detail.mobileOtaTester?.lastNativeVersion, detail.mobileOtaTester?.lastNativeBuild)}</p>
                                </div>
                                <div className="rounded-md bg-muted/40 px-2 py-1.5">
                                  <p className="text-muted-foreground">OTA</p>
                                  <p className="mt-0.5 font-medium">{detail.mobileOtaTester?.lastBundleVersion ? `v${detail.mobileOtaTester.lastBundleVersion}` : '暂无'}</p>
                                </div>
                              </div>
                              <p className="text-muted-foreground">最近上报：{fmtDateTime(detail.mobileOtaTester?.lastCheckAt)}</p>
                              <p className="text-muted-foreground">最近 IP：{detail.mobileOtaTester?.lastIpAddress || detail.sessions?.[0]?.ipAddress || '暂无 IP'}</p>
                            </div>
                          </div>
                        </div>
                      </div>
                    </TabsContent>

                    <TabsContent value="sync" className="m-0 space-y-4">
                      <div className="rounded-lg border">
                        <div className="flex flex-wrap items-center justify-between gap-3 border-b px-4 py-3">
                          <div>
                            <p className="flex items-center gap-2 text-sm font-medium">
                              <RefreshCw className="h-4 w-4 text-sky-500" />
                              同步记录
                            </p>
                            <p className="mt-1 text-xs text-muted-foreground">
                              服务端记录的 push / pull / snapshot，用于分析同步频率、设备与数据量
                            </p>
                          </div>
                          <div className="flex items-center gap-2">
                            <Select
                              className="w-[140px]"
                              value={syncDirectionFilter}
                              onChange={(e) => {
                                updateQuery({ syncDir: e.target.value, syncPage: 1 }, { syncPageSize: '20', userTab: 'learning', pageSize: '10' });
                              }}
                            >
                              <option value="">全部方向</option>
                              <option value="push">推送</option>
                              <option value="pull">拉取</option>
                              <option value="snapshot">快照</option>
                            </Select>
                            <Badge variant="outline" className="text-xs">共 {syncHistory?.total ?? 0} 次</Badge>
                          </div>
                        </div>

                        <div className="overflow-x-auto">
                          <Table>
                            <TableHeader>
                              <TableRow>
                                <TableHead className="w-[164px]">时间</TableHead>
                                <TableHead className="w-[140px]">方向</TableHead>
                                <TableHead className="w-[220px]">设备</TableHead>
                                <TableHead>同步内容与数据量</TableHead>
                              </TableRow>
                            </TableHeader>
                            <TableBody>
                              {syncHistoryLoading ? (
                                <TableRow>
                                  <TableCell colSpan={4} className="py-10 text-center text-sm text-muted-foreground">
                                    <Loader2 className="mr-2 inline h-4 w-4 animate-spin" />
                                    加载同步记录
                                  </TableCell>
                                </TableRow>
                              ) : syncHistory?.list.length ? syncHistory.list.map((row) => {
                                const direction = syncDirectionMeta(row.direction);
                                const volume = syncVolumeSummary(row);
                                const expanded = expandedSyncIds.has(row.id);
                                const deviceTitle = row.deviceName || row.deviceModel || summarizeUserAgent(row.userAgent);
                                const deviceMeta = [
                                  platformLabel(row.platform),
                                  [row.operatingSystem, row.osVersion].filter(Boolean).join(' '),
                                  row.nativeVersion ? `App ${versionWithBuild(row.nativeVersion, row.nativeBuild)}` : null,
                                  row.ipAddress,
                                ].filter(Boolean).join(' · ');
                                const toggleExpand = () => {
                                  setExpandedSyncIds((prev) => {
                                    const next = new Set(prev);
                                    if (next.has(row.id)) next.delete(row.id);
                                    else next.add(row.id);
                                    return next;
                                  });
                                };
                                return (
                                  <React.Fragment key={row.id}>
                                    <TableRow
                                      onClick={toggleExpand}
                                      className="cursor-pointer hover:bg-muted/40"
                                    >
                                      <TableCell className="align-top">
                                        <div className="flex items-start gap-1.5">
                                          {expanded
                                            ? <ChevronDown className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
                                            : <ChevronRight className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />}
                                          <div className="min-w-0">
                                            <p className="whitespace-nowrap text-xs tabular-nums">{fmtDateTime(row.createdAt)}</p>
                                            <p className="mt-0.5 text-[11px] text-muted-foreground">
                                              {row.durationMs != null ? `${row.durationMs} ms` : '—'}
                                              {' · '}
                                              <span className={cn(
                                                row.status === 'failed' && 'text-rose-600',
                                                row.status === 'partial' && 'text-amber-700',
                                                row.status === 'ok' && 'text-emerald-700',
                                              )}>
                                                {syncStatusLabel(row.status, row.complete)}
                                              </span>
                                            </p>
                                          </div>
                                        </div>
                                      </TableCell>
                                      <TableCell className="align-top">
                                        <div className="flex flex-col items-start gap-1">
                                          <span className={cn('inline-flex items-center gap-1 whitespace-nowrap rounded-md px-2.5 py-1 text-xs font-medium', direction.tone)}>
                                            <direction.Icon className="size-3.5 shrink-0" />
                                            {direction.label}
                                          </span>
                                          {row.meta?.source === 'daily_practice_complete' && (
                                            <Badge variant="outline" className="whitespace-nowrap text-[10px]">
                                              {row.meta.mode === 'review' ? '今日复习' : '今日练习'}
                                            </Badge>
                                          )}
                                        </div>
                                      </TableCell>
                                      <TableCell className="max-w-[220px] align-top">
                                        <p className="truncate text-sm font-medium">{deviceTitle}</p>
                                        <p className="mt-0.5 truncate text-[11px] text-muted-foreground">{deviceMeta || '—'}</p>
                                      </TableCell>
                                      <TableCell className="align-top">
                                        <p className="text-xs font-medium">{volume.detail}</p>
                                        {volume.breakdown && (
                                          <p className="mt-0.5 break-all text-[11px] text-muted-foreground">{volume.breakdown}</p>
                                        )}
                                        <p className="mt-0.5 text-[11px] tabular-nums text-muted-foreground">
                                          {volume.traffic}
                                          {volume.types ? ` · ${volume.types}` : ''}
                                        </p>
                                      </TableCell>
                                    </TableRow>
                                    {expanded && (
                                      <TableRow className="bg-muted/15 hover:bg-muted/15">
                                        <TableCell colSpan={4} className="pt-0 pb-3">
                                          <SyncEventDetailPanel row={row} />
                                        </TableCell>
                                      </TableRow>
                                    )}
                                  </React.Fragment>
                                );
                              }) : (
                                <TableRow>
                                  <TableCell colSpan={4} className="py-10 text-center text-sm text-muted-foreground">
                                    暂无同步记录（部署后新产生的同步会落库）
                                  </TableCell>
                                </TableRow>
                              )}
                            </TableBody>
                          </Table>
                        </div>

                        {syncHistory && (
                          <AdminPagination
                            total={syncHistory.total}
                            page={syncHistory.page}
                            pageSize={syncHistory.pageSize}
                            pageSizes={[10, 20, 50, 100]}
                            onPageChange={(page) => updateQuery({ syncPage: page }, { syncPageSize: '20', userTab: 'learning', pageSize: '10' })}
                            onPageSizeChange={(pageSize) => updateQuery({ syncPageSize: pageSize, syncPage: 1 }, { syncPageSize: '20', userTab: 'learning', pageSize: '10' })}
                          />
                        )}
                      </div>
                    </TabsContent>

                    <TabsContent value="notebooks" className="m-0 h-full">
                      <UserLearningNotebooksPanel userId={detail.id} />
                    </TabsContent>

                    <TabsContent value="practice" className="m-0 h-full">
                      <UserPracticeRecordsPanel userId={detail.id} />
                    </TabsContent>

                    <TabsContent value="ota" className="m-0 space-y-4">
                      <div className="flex items-center justify-between rounded-lg border px-4 py-3">
                        <div>
                          <p className="flex items-center gap-2 text-sm font-medium">
                            <TestTube2 className="h-4 w-4 text-cyan-500" />
                            OTA 内测配置
                          </p>
                          <p className="mt-1 text-xs text-muted-foreground">列表中的“内测”开关控制是否启用；这里配置目标通道和版本。</p>
                        </div>
                        <Badge variant="outline" className={cn('text-xs', otaEnabled ? 'border-cyan-300 text-cyan-600' : 'text-muted-foreground')}>
                          {otaEnabled ? '已开启' : '未开启'}
                        </Badge>
                      </div>

                      {(detail.mobileOtaTester?.lastBundleVersion || detail.mobileOtaTester?.lastNativeVersion) && (
                        <div className="grid grid-cols-3 gap-3">
                          <div className="rounded-lg bg-muted/40 px-3 py-2">
                            <p className="text-[10px] text-muted-foreground">原生版本</p>
                            <p className="text-sm font-mono font-medium">{versionWithBuild(detail.mobileOtaTester?.lastNativeVersion, detail.mobileOtaTester?.lastNativeBuild)}</p>
                          </div>
                          <div className="rounded-lg bg-muted/40 px-3 py-2">
                            <p className="text-[10px] text-muted-foreground">热更包版本</p>
                            <p className="text-sm font-mono font-medium">{detail.mobileOtaTester?.lastBundleVersion ? `v${detail.mobileOtaTester.lastBundleVersion}` : '暂无'}</p>
                          </div>
                          <div className="rounded-lg bg-muted/40 px-3 py-2">
                            <p className="text-[10px] text-muted-foreground">最近检查</p>
                            <p className="text-sm font-medium">{fmtDateTime(detail.mobileOtaTester?.lastCheckAt)}</p>
                          </div>
                        </div>
                      )}

                      <div className="grid grid-cols-2 gap-3">
                        <label className="flex flex-col gap-1.5 text-xs text-muted-foreground">
                          通道
                          <Select value={otaChannel} onChange={(e) => setOtaChannel(e.target.value)}>
                            <option value="production">正式版 (production)</option>
                            <option value="staging">预发布 (staging)</option>
                          </Select>
                        </label>
                        <label className="flex flex-col gap-1.5 text-xs text-muted-foreground">
                          平台限制
                          <Select value={otaPlatform} onChange={(e) => setOtaPlatform(e.target.value)}>
                            <option value="">不限平台</option>
                            <option value="ios">iOS</option>
                            <option value="android">Android</option>
                          </Select>
                        </label>
                        <label className="flex flex-col gap-1.5 text-xs text-muted-foreground">
                          目标发布线
                          <div className="relative">
                            <GitBranch className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
                            <Input className="pl-8" placeholder="1.2" value={otaReleaseLine} onChange={(e) => setOtaReleaseLine(e.target.value)} />
                          </div>
                        </label>
                        <label className="flex flex-col gap-1.5 text-xs text-muted-foreground">
                          精确版本
                          <Input placeholder="1.2.3，可留空" value={otaTargetVersion} onChange={(e) => setOtaTargetVersion(e.target.value)} />
                        </label>
                        <label className="col-span-2 flex flex-col gap-1.5 text-xs text-muted-foreground">
                          备注
                          <Input placeholder="测试说明" value={otaNotes} onChange={(e) => setOtaNotes(e.target.value)} />
                        </label>
                      </div>

                      <div className="flex justify-end">
                        <Button size="sm" onClick={handleSaveOtaTest} disabled={otaSaving || !otaEnabled}>
                          {otaSaving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                          保存内测配置
                        </Button>
                      </div>
                    </TabsContent>

                    <TabsContent value="ai" className="m-0 space-y-4">
                      <div className="flex items-center justify-between rounded-lg border px-4 py-3">
                        <p className="flex items-center gap-2 text-sm font-medium">
                          <BarChart3 className="h-4 w-4 text-violet-500" />
                          AI 用量统计（近 30 天）
                        </p>
                        {aiUsage === null && !aiUsageLoading && (
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={(e) => {
                              e.stopPropagation()
                              void loadAiUsage()
                            }}
                          >
                            重新加载
                          </Button>
                        )}
                      </div>
                      {aiUsageLoading ? (
                        <div className="space-y-3">
                          <Skeleton className="h-20 w-full" />
                          <Skeleton className="h-60 w-full" />
                        </div>
                      ) : aiUsage ? (
                        <>
                          <div className="grid grid-cols-3 gap-3">
                            <StatDot icon={MessageSquare} label="对话判定" value={aiUsage.totals.dialogue} accent="violet" />
                            <StatDot icon={BarChart3} label="汇总分析" value={aiUsage.totals.summary} accent="blue" />
                            <StatDot icon={Target} label="Tokens" value={aiUsage.totals.tokens} accent="amber" />
                          </div>
                          <div className="overflow-x-auto rounded-lg border">
                            <table className="w-full text-xs">
                              <thead>
                                <tr className="bg-muted/40">
                                  <th className="px-3 py-2 text-left font-medium text-muted-foreground">日期</th>
                                  <th className="px-3 py-2 text-right font-medium text-muted-foreground">对话判定</th>
                                  <th className="px-3 py-2 text-right font-medium text-muted-foreground">汇总分析</th>
                                  <th className="px-3 py-2 text-right font-medium text-muted-foreground">Tokens</th>
                                </tr>
                              </thead>
                              <tbody className="divide-y">
                                {aiUsage.dailyUsages.map((d) => (
                                  <tr key={d.date} className="hover:bg-muted/20">
                                    <td className="px-3 py-2 text-muted-foreground">{d.date}</td>
                                    <td className="px-3 py-2 text-right">{d.dialogue}</td>
                                    <td className="px-3 py-2 text-right">{d.summary}</td>
                                    <td className="px-3 py-2 text-right">{fmtShort(d.tokens)}</td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        </>
                      ) : (
                        <p className="rounded-lg border border-dashed px-4 py-10 text-center text-sm text-muted-foreground">暂无 AI 用量数据</p>
                      )}
                    </TabsContent>
                  </div>
                </Tabs>
              </section>
            </div>
          ) : (
            <div className="flex h-full items-center justify-center text-sm text-muted-foreground">加载失败</div>
          )}
        </DialogContent>
      </Dialog>

      {/* 角色修改确认弹窗 */}
      <Dialog open={roleConfirmOpen} onOpenChange={setRoleConfirmOpen}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>确认修改角色</DialogTitle>
            <DialogDescription>
              确定要将 <span className="font-semibold text-foreground">{user.name || user.email}</span> 的角色
              修改为 <span className="font-semibold text-foreground">{newRole === 'admin' ? '管理员' : '普通用户'}</span> 吗？
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRoleConfirmOpen(false)}>
              取消
            </Button>
            <Button onClick={handleRoleChange} disabled={updating}>
              {updating && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              确认修改
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ClientLogDialog
        open={detailOpen && clientLogOpen}
        onOpenChange={setClientLogOpen}
        user={user}
      />
    </>
  );
}
