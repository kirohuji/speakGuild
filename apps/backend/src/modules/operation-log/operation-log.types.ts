export const USER_OPERATION_ACTIONS = [
  'auth.signup',
  'auth.login',
  'auth.logout',
  'auth.password_change',
  'auth.password_reset',
  'auth.password_reset_request',
  'auth.oauth_link',
  'auth.oauth_unlink',
  'auth.email_change',
  'auth.phone_bind',
  'auth.session_revoke_others',
  'account.delete_request',
  'account.delete_cancel',
  'payment.order_create',
  'membership.promo_trial_claim',
  'community.work_publish',
  'community.work_unpublish',
  'community.work_delete',
  'community.work_report',
  'feedback.submit',
  'feedback.testflight_apply',
  'points.check_in',
  'points.check_in_makeup',
  'practice.session_start',
  'practice.session_complete',
  'practice.daily_complete',
  'learning.unit_start',
  'learning.unit_complete',
  'learning.unit_quit',
  'learning.unit_restart',
  'learning.episode_complete',
  'profile.update',
  'profile.avatar_set',
  'referral.apply',
] as const;

export type UserOperationAction = (typeof USER_OPERATION_ACTIONS)[number];

export type RecordOperationLogInput = {
  userId?: string | null;
  action: UserOperationAction | string;
  targetType?: string | null;
  targetId?: string | null;
  summary?: string | null;
  meta?: Record<string, unknown> | null;
  ipAddress?: string | null;
  userAgent?: string | null;
};
