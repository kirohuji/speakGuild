import type { OperationLogItem } from '@/features/admin/api-operation-logs';
import { OPERATION_LOG_ACTION_OPTIONS } from '@/features/admin/api-operation-logs';

export type OperationLogCategory =
  | 'account'
  | 'learning'
  | 'practice'
  | 'billing'
  | 'community'
  | 'points'
  | 'feedback'
  | 'referral'
  | 'other';

export type OperationLogTone = 'default' | 'muted' | 'success' | 'danger';

export interface OperationLogCategoryMeta {
  key: OperationLogCategory;
  label: string;
}

export interface MetaChip {
  key: string;
  label: string;
  value: string;
}

export interface TargetDisplay {
  kindLabel: string;
  identity: string;
  fullId: string | null;
  hint: string;
}

export const OPERATION_LOG_CATEGORIES: OperationLogCategoryMeta[] = [
  { key: 'account', label: '账号安全' },
  { key: 'learning', label: '学习' },
  { key: 'practice', label: '练习' },
  { key: 'billing', label: '支付会员' },
  { key: 'community', label: '社区' },
  { key: 'points', label: '积分签到' },
  { key: 'feedback', label: '反馈' },
  { key: 'referral', label: '邀请' },
  { key: 'other', label: '其他' },
];

const ACTION_CATEGORY: Record<string, OperationLogCategory> = {
  'auth.signup': 'account',
  'auth.login': 'account',
  'auth.logout': 'account',
  'auth.password_change': 'account',
  'auth.password_reset': 'account',
  'auth.password_reset_request': 'account',
  'auth.oauth_link': 'account',
  'auth.oauth_unlink': 'account',
  'auth.email_change': 'account',
  'auth.phone_bind': 'account',
  'auth.session_revoke_others': 'account',
  'account.delete_request': 'account',
  'account.delete_cancel': 'account',
  'profile.update': 'account',
  'profile.avatar_set': 'account',
  'payment.order_create': 'billing',
  'membership.promo_trial_claim': 'billing',
  'community.work_publish': 'community',
  'community.work_unpublish': 'community',
  'community.work_delete': 'community',
  'community.work_report': 'community',
  'feedback.submit': 'feedback',
  'feedback.testflight_apply': 'feedback',
  'points.check_in': 'points',
  'points.check_in_makeup': 'points',
  'practice.session_start': 'practice',
  'practice.session_complete': 'practice',
  'practice.daily_complete': 'practice',
  'learning.unit_start': 'learning',
  'learning.unit_complete': 'learning',
  'learning.unit_quit': 'learning',
  'learning.unit_restart': 'learning',
  'learning.episode_complete': 'learning',
  'referral.apply': 'referral',
};

const ACTION_VERB: Record<string, string> = {
  'auth.signup': '注册了账号',
  'auth.login': '登录了账号',
  'auth.logout': '退出了登录',
  'auth.password_change': '修改了密码',
  'auth.password_reset': '重置了密码',
  'auth.password_reset_request': '申请重置密码',
  'auth.oauth_link': '绑定了第三方账号',
  'auth.oauth_unlink': '解绑了第三方账号',
  'auth.email_change': '更换了邮箱',
  'auth.phone_bind': '绑定了手机号',
  'auth.session_revoke_others': '登出了其他设备',
  'account.delete_request': '申请注销账号',
  'account.delete_cancel': '取消了注销申请',
  'payment.order_create': '创建了支付订单',
  'membership.promo_trial_claim': '领取了会员试用',
  'community.work_publish': '发布了社区作品',
  'community.work_unpublish': '取消发布了社区作品',
  'community.work_delete': '删除了社区作品',
  'community.work_report': '举报了社区作品',
  'feedback.submit': '提交了反馈',
  'feedback.testflight_apply': '申请了 TestFlight 内测',
  'points.check_in': '完成了每日签到',
  'points.check_in_makeup': '补签了一天',
  'practice.session_start': '开始了练习',
  'practice.session_complete': '完成了练习',
  'practice.daily_complete': '完成了每日练习',
  'learning.unit_start': '开始了学习单元',
  'learning.unit_complete': '完成了学习单元',
  'learning.unit_quit': '退出了学习单元',
  'learning.unit_restart': '重新开始了学习单元',
  'learning.episode_complete': '完成了故事剧集',
  'profile.update': '更新了个人资料',
  'profile.avatar_set': '更换了头像',
  'referral.apply': '使用了邀请码',
};

const ACTION_TONE: Record<string, OperationLogTone> = {
  'account.delete_request': 'danger',
  'community.work_delete': 'danger',
  'community.work_report': 'danger',
  'auth.logout': 'muted',
  'learning.unit_quit': 'muted',
  'community.work_unpublish': 'muted',
  'learning.unit_complete': 'success',
  'learning.episode_complete': 'success',
  'practice.session_complete': 'success',
  'practice.daily_complete': 'success',
  'points.check_in': 'success',
  'membership.promo_trial_claim': 'success',
};

const TARGET_TYPE_LABEL: Record<string, { label: string; hint: string }> = {
  session: { label: '登录会话', hint: '这次登录或登出对应的会话' },
  account: { label: '第三方账号', hint: '被绑定或解绑的第三方账号' },
  order: { label: '支付订单', hint: '这次创建的订单号' },
  script_work: { label: '社区作品', hint: '被发布、下架、删除或举报的作品' },
  feedback: { label: '用户反馈', hint: '这次提交的反馈记录' },
  file_asset: { label: '头像文件', hint: '这次设置为头像的文件' },
  story_episode: { label: '故事剧集', hint: '这次完成的故事剧集' },
  learning_unit: { label: '学习单元', hint: '这次开始、完成、退出或重学的学习单元' },
  check_in: { label: '签到日期', hint: '这次签到或补签对应的日期' },
  daily_practice_run: { label: '每日练习', hint: '这次完成的每日练习记录' },
  practice_session: { label: '练习会话', hint: '这次开始或完成的练习会话' },
  referral: { label: '邀请记录', hint: '这次使用邀请码产生的邀请关系' },
};

const INFERRED_TARGET: Record<string, { label: string; hint: string }> = {
  'auth.signup': { label: '新账号', hint: '这次注册创建的账号' },
  'auth.password_change': { label: '账号密码', hint: '这次修改的是当前账号密码' },
  'auth.password_reset': { label: '账号密码', hint: '这次通过验证码重置的账号密码' },
  'auth.password_reset_request': { label: '账号密码', hint: '这次申请重置的账号密码' },
  'auth.email_change': { label: '账号邮箱', hint: '这次更换的登录邮箱' },
  'auth.phone_bind': { label: '手机号', hint: '这次绑定到账号的手机号' },
  'auth.session_revoke_others': { label: '其他登录设备', hint: '这次被下线的其他设备会话' },
  'account.delete_request': { label: '当前账号', hint: '这次申请注销的账号' },
  'account.delete_cancel': { label: '当前账号', hint: '这次取消注销的账号' },
  'membership.promo_trial_claim': { label: '会员试用', hint: '这次领取的推广试用权益' },
  'profile.update': { label: '个人资料', hint: '这次被修改的个人资料' },
  'auth.oauth_link': { label: '第三方账号', hint: '这次绑定到当前账号的第三方登录' },
};

const META_LABEL: Record<string, string> = {
  email: '邮箱',
  providerId: '登录方式',
  revoked: '下线设备数',
  days: '试用天数',
  planId: '会员套餐',
  deletionScheduledAt: '计划注销时间',
  billingCycle: '计费周期',
  paymentMethod: '支付方式',
  amount: '金额',
  status: '订单状态',
  reason: '举报原因',
  type: '类型',
  appleId: 'Apple ID',
  date: '日期',
  mode: '模式',
  attemptCount: '作答次数',
  cost: '消耗积分',
  earned: '获得积分',
  streak: '连续签到',
  topicId: '练习话题',
  sceneId: '场景',
  turnCount: '对话轮次',
  usedChunkCount: '使用表达块',
  completedObjectiveCount: '完成目标',
  fields: '修改字段',
  code: '邀请码',
  referrerUserId: '邀请人',
};

const PROFILE_FIELD_LABEL: Record<string, string> = {
  name: '昵称',
  username: '用户名',
  image: '头像',
  hasCompletedOnboarding: '新手引导',
  learningGoals: '学习目标',
  outputLevel: '输出水平',
  outputLevelDetail: '水平评估',
  email: '邮箱',
  phoneNumber: '手机号',
};

const PROVIDER_LABEL: Record<string, string> = {
  wechat: '微信',
  credential: '邮箱密码',
  google: 'Google',
  apple: 'Apple',
  github: 'GitHub',
};

const PAYMENT_METHOD_LABEL: Record<string, string> = {
  alipay: '支付宝',
  wechat: '微信支付',
};

const BILLING_CYCLE_LABEL: Record<string, string> = {
  monthly: '月付',
  yearly: '年付',
};

const ORDER_STATUS_LABEL: Record<string, string> = {
  pending: '待支付',
  paid: '已支付',
  cancelled: '已取消',
  refunded: '已退款',
};

const FEEDBACK_TYPE_LABEL: Record<string, string> = {
  bug: '问题反馈',
  suggestion: '功能建议',
  other: '其他',
  testflight: 'TestFlight 申请',
};

const PRACTICE_MODE_LABEL: Record<string, string> = {
  practice: '练习',
  review: '复习',
};

export function actionLabel(action: string) {
  return OPERATION_LOG_ACTION_OPTIONS.find((item) => item.value === action)?.label ?? action;
}

export function actionVerb(action: string) {
  return ACTION_VERB[action] ?? actionLabel(action);
}

export function actionCategory(action: string): OperationLogCategory {
  return ACTION_CATEGORY[action] ?? 'other';
}

export function actionTone(action: string): OperationLogTone {
  return ACTION_TONE[action] ?? 'default';
}

export function categoryLabel(category: OperationLogCategory) {
  return OPERATION_LOG_CATEGORIES.find((item) => item.key === category)?.label ?? '其他';
}

export function userLabel(item: OperationLogItem) {
  if (!item.user) return item.userId || '未知用户';
  return item.user.name || item.user.username || item.user.email;
}

export function userInitials(item: OperationLogItem) {
  const label = userLabel(item).trim();
  if (!label) return '?';
  return label.slice(0, 1).toUpperCase();
}

export function userAvatarSrc(item: OperationLogItem) {
  const image = item.user?.image?.trim();
  if (!image) return undefined;
  return image.startsWith('//') ? `https:${image}` : image;
}

export function targetSubtitle(item: OperationLogItem) {
  const target = describeTarget(item);
  if (item.targetType === 'check_in' && item.targetId) return item.targetId;
  if (target.identity === '当前账号相关') return null;
  return null;
}

export function shortenId(value: string) {
  if (value.length <= 14) return value;
  return `${value.slice(0, 6)}…${value.slice(-4)}`;
}

export function formatDateTime(value: string) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return value;
  return date.toLocaleString('zh-CN', { hour12: false });
}

export function formatClock(value: string) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return value;
  return date.toLocaleTimeString('zh-CN', { hour12: false, hour: '2-digit', minute: '2-digit' });
}

export function formatRelativeTime(value: string, now = Date.now()) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return value;
  const diff = now - date.getTime();
  if (diff < 60_000) return '刚刚';
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
  return formatClock(value);
}

export function dateGroupLabel(value: string, now = new Date()) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return '未知日期';

  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startOfThatDay = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const dayDiff = Math.round((startOfToday - startOfThatDay) / 86_400_000);

  if (dayDiff === 0) return '今天';
  if (dayDiff === 1) return '昨天';

  const weekday = date.toLocaleDateString('zh-CN', { weekday: 'short' });
  if (date.getFullYear() === now.getFullYear()) {
    return `${date.getMonth() + 1}月${date.getDate()}日 ${weekday}`;
  }
  return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日 ${weekday}`;
}

export type CollapsedOperationLogItem = OperationLogItem & {
  count: number;
  /** 合并组中最早一条时间（ISO） */
  firstAt: string;
  /** 合并组中最晚一条时间（ISO） */
  lastAt: string;
};

function collapseKey(item: Pick<OperationLogItem, 'userId' | 'action' | 'targetType' | 'targetId'>) {
  return `${item.userId ?? ''}|${item.action}|${item.targetType ?? ''}|${item.targetId ?? ''}`;
}

/** 将已按 createdAt desc 的列表折叠相邻重复操作（同用户/动作/对象，间隔 ≤ windowMs）。 */
export function collapseAdjacentLogs(
  list: OperationLogItem[],
  windowMs = 5 * 60 * 1000,
): CollapsedOperationLogItem[] {
  const result: CollapsedOperationLogItem[] = [];
  for (const item of list) {
    const last = result[result.length - 1];
    if (last && collapseKey(last) === collapseKey(item)) {
      const olderMs = new Date(item.createdAt).getTime();
      const groupOldestMs = new Date(last.firstAt).getTime();
      if (
        Number.isFinite(olderMs) &&
        Number.isFinite(groupOldestMs) &&
        groupOldestMs - olderMs <= windowMs
      ) {
        last.count += 1;
        last.firstAt = item.createdAt;
        continue;
      }
    }
    result.push({
      ...item,
      count: 1,
      firstAt: item.createdAt,
      lastAt: item.createdAt,
    });
  }
  return result;
}

export function groupLogsByDate(list: CollapsedOperationLogItem[] | OperationLogItem[]) {
  const groups: { key: string; label: string; items: CollapsedOperationLogItem[] }[] = [];
  for (const raw of list) {
    const item: CollapsedOperationLogItem =
      'count' in raw && typeof raw.count === 'number'
        ? (raw as CollapsedOperationLogItem)
        : { ...raw, count: 1, firstAt: raw.createdAt, lastAt: raw.createdAt };
    const date = new Date(item.lastAt || item.createdAt);
    const key = Number.isFinite(date.getTime())
      ? `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`
      : 'unknown';
    const last = groups[groups.length - 1];
    if (last && last.key === key) {
      last.items.push(item);
    } else {
      groups.push({ key, label: dateGroupLabel(item.lastAt || item.createdAt), items: [item] });
    }
  }
  return groups;
}

/** 日历日 YYYY-MM-DD → 上海时区当天起止 ISO（结束含整天）。 */
export function shanghaiDayRangeIso(fromKey: string, toKey: string) {
  const from = new Date(`${fromKey}T00:00:00+08:00`);
  const to = new Date(`${toKey}T23:59:59.999+08:00`);
  return {
    from: Number.isFinite(from.getTime()) ? from.toISOString() : undefined,
    to: Number.isFinite(to.getTime()) ? to.toISOString() : undefined,
  };
}

export function describeTarget(item: OperationLogItem): TargetDisplay {
  if (item.targetType) {
    const known = TARGET_TYPE_LABEL[item.targetType];
    const kindLabel = known?.label ?? item.targetType;
    const hint = known?.hint ?? '这次操作关联的对象';
    const rawId = item.targetId?.trim() || '';
    const identity =
      item.targetType === 'check_in' || item.targetType === 'order'
        ? rawId || '未记录编号'
        : rawId
          ? shortenId(rawId)
          : '未记录编号';
    return {
      kindLabel,
      identity,
      fullId: rawId || null,
      hint,
    };
  }

  const inferred = INFERRED_TARGET[item.action];
  if (inferred) {
    return {
      kindLabel: inferred.label,
      identity: '当前账号相关',
      fullId: item.userId,
      hint: inferred.hint,
    };
  }

  return {
    kindLabel: '无特定对象',
    identity: '这次操作没有单独记录目标',
    fullId: null,
    hint: '该操作直接作用于当前用户',
  };
}

function asRecord(meta: OperationLogItem['meta']): Record<string, unknown> | null {
  if (!meta || typeof meta !== 'object' || Array.isArray(meta)) return null;
  return meta;
}

function formatMetaValue(key: string, value: unknown): string {
  if (value == null) return '—';

  if (key === 'fields' && Array.isArray(value)) {
    return value
      .map((field) => PROFILE_FIELD_LABEL[String(field)] ?? String(field))
      .join('、') || '—';
  }

  if (key === 'providerId') return PROVIDER_LABEL[String(value)] ?? String(value);
  if (key === 'paymentMethod') return PAYMENT_METHOD_LABEL[String(value)] ?? String(value);
  if (key === 'billingCycle') return BILLING_CYCLE_LABEL[String(value)] ?? String(value);
  if (key === 'status') return ORDER_STATUS_LABEL[String(value)] ?? String(value);
  if (key === 'type') return FEEDBACK_TYPE_LABEL[String(value)] ?? String(value);
  if (key === 'mode') return PRACTICE_MODE_LABEL[String(value)] ?? String(value);
  if (key === 'amount' && typeof value === 'number') return `¥${(value / 100).toFixed(2)}`;
  if (key === 'days' && typeof value === 'number') return `${value} 天`;
  if (key === 'earned' && typeof value === 'number') return `${value} 积分`;
  if (key === 'cost' && typeof value === 'number') return `${value} 积分`;
  if (key === 'streak' && typeof value === 'number') return `${value} 天`;
  if (key === 'revoked' && typeof value === 'number') return `${value} 台`;
  if (key === 'attemptCount' && typeof value === 'number') return `${value} 次`;
  if (key === 'turnCount' && typeof value === 'number') return `${value} 轮`;
  if (key === 'usedChunkCount' && typeof value === 'number') return `${value} 个`;
  if (key === 'completedObjectiveCount' && typeof value === 'number') return `${value} 项`;
  if (key === 'deletionScheduledAt' && typeof value === 'string') return formatDateTime(value);
  if (key === 'planId' || key === 'topicId' || key === 'sceneId' || key === 'referrerUserId') {
    return shortenId(String(value));
  }
  if (Array.isArray(value)) return value.map((item) => String(item)).join('、') || '—';
  if (typeof value === 'object') return JSON.stringify(value);
  if (typeof value === 'boolean') return value ? '是' : '否';
  return String(value);
}

export function describeMetaChips(item: OperationLogItem): MetaChip[] {
  const meta = asRecord(item.meta);
  if (!meta) return [];

  const hiddenIdKeys = new Set(['planId', 'topicId', 'sceneId', 'referrerUserId']);

  return Object.entries(meta)
    .filter(([key, value]) => value != null && value !== '' && !hiddenIdKeys.has(key))
    .map(([key, value]) => ({
      key,
      label: META_LABEL[key] ?? key,
      value: formatMetaValue(key, value),
    }));
}

export function describeUserAgent(userAgent: string | null) {
  if (!userAgent) return '未记录设备';
  const parts: string[] = [];
  if (/MicroMessenger/i.test(userAgent)) parts.push('微信');
  if (/iPhone|iPad|iOS/i.test(userAgent)) parts.push('iOS');
  else if (/Android/i.test(userAgent)) parts.push('Android');
  else if (/Mac OS X|Macintosh/i.test(userAgent)) parts.push('macOS');
  else if (/Windows/i.test(userAgent)) parts.push('Windows');
  else if (/Linux/i.test(userAgent)) parts.push('Linux');

  if (/Edg\//i.test(userAgent)) parts.push('Edge');
  else if (/Firefox\//i.test(userAgent)) parts.push('Firefox');
  else if (/Chrome\//i.test(userAgent) || /CriOS\//i.test(userAgent)) parts.push('Chrome');
  else if (/Safari\//i.test(userAgent)) parts.push('Safari');

  return parts.join(' · ') || '浏览器';
}

export function countCategories(list: OperationLogItem[]) {
  const counts = new Map<OperationLogCategory, number>();
  for (const item of list) {
    const category = actionCategory(item.action);
    counts.set(category, (counts.get(category) ?? 0) + 1);
  }
  return OPERATION_LOG_CATEGORIES
    .map((category) => ({ ...category, count: counts.get(category.key) ?? 0 }))
    .filter((category) => category.count > 0);
}

export const OPERATION_LOG_ACTION_GROUPS = OPERATION_LOG_CATEGORIES
  .filter((category) => category.key !== 'other')
  .map((category) => ({
    ...category,
    actions: OPERATION_LOG_ACTION_OPTIONS.filter((item) => actionCategory(item.value) === category.key),
  }));
