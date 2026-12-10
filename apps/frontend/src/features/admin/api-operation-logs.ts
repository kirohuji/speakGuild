import { get } from '@/lib/request';

export interface OperationLogUser {
  id: string;
  email: string;
  name: string;
  username: string | null;
  image?: string | null;
}

export interface OperationLogItem {
  id: string;
  userId: string | null;
  action: string;
  targetType: string | null;
  targetId: string | null;
  summary: string | null;
  meta: Record<string, unknown> | null;
  ipAddress: string | null;
  userAgent: string | null;
  createdAt: string;
  user: OperationLogUser | null;
}

export interface OperationLogsResult {
  list: OperationLogItem[];
  total: number;
  page: number;
  pageSize: number;
}

export const OPERATION_LOG_ACTION_OPTIONS = [
  { value: 'auth.signup', label: '注册' },
  { value: 'auth.login', label: '登录' },
  { value: 'auth.logout', label: '登出' },
  { value: 'auth.password_change', label: '修改密码' },
  { value: 'auth.password_reset', label: '重置密码' },
  { value: 'auth.password_reset_request', label: '请求重置密码' },
  { value: 'auth.oauth_link', label: '绑定第三方' },
  { value: 'auth.oauth_unlink', label: '解绑第三方' },
  { value: 'auth.email_change', label: '更换邮箱' },
  { value: 'auth.phone_bind', label: '绑定手机' },
  { value: 'auth.session_revoke_others', label: '登出其他设备' },
  { value: 'account.delete_request', label: '申请注销' },
  { value: 'account.delete_cancel', label: '取消注销' },
  { value: 'payment.order_create', label: '创建订单' },
  { value: 'membership.promo_trial_claim', label: '领取试用' },
  { value: 'community.work_publish', label: '发布作品' },
  { value: 'community.work_unpublish', label: '取消发布' },
  { value: 'community.work_delete', label: '删除作品' },
  { value: 'community.work_report', label: '举报作品' },
  { value: 'feedback.submit', label: '提交反馈' },
  { value: 'feedback.testflight_apply', label: 'TestFlight 申请' },
  { value: 'points.check_in', label: '签到' },
  { value: 'points.check_in_makeup', label: '补签' },
  { value: 'practice.session_start', label: '开始练习' },
  { value: 'practice.session_complete', label: '完成练习' },
  { value: 'practice.daily_complete', label: '完成每日练习' },
  { value: 'learning.unit_start', label: '开始学习单元' },
  { value: 'learning.unit_complete', label: '完成学习单元' },
  { value: 'learning.unit_quit', label: '退出学习单元' },
  { value: 'learning.unit_restart', label: '重新学习单元' },
  { value: 'learning.episode_complete', label: '完成剧集' },
  { value: 'profile.update', label: '更新资料' },
  { value: 'profile.avatar_set', label: '设置头像' },
  { value: 'referral.apply', label: '使用邀请码' },
] as const;

export function listOperationLogs(params: {
  page?: number;
  pageSize?: number;
  userId?: string;
  action?: string;
  keyword?: string;
  from?: string;
  to?: string;
}) {
  return get<OperationLogsResult>('/admin/operation-logs', params);
}
