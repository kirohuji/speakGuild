import { get, patch, post } from '@/lib/request';

export interface AdminUser {
  id: string;
  email: string;
  name: string;
  username: string | null;
  image: string | null;
  role: 'user' | 'creator' | 'admin';
  emailVerified: boolean;
  phoneNumber: string | null;
  phoneNumberVerified: boolean;
  createdAt: string;
  updatedAt: string;
  online?: boolean;
  activeSessionCount?: number;
  practiceSessionCount?: number;
  storyRecordCount?: number;
  recentSession?: {
    updatedAt: string;
    ipAddress: string | null;
    userAgent: string | null;
  } | null;
  membership?: {
    status: string;
    expiredAt: string | null;
    plan: { name: string; level: string } | null;
  } | null;
  mobileOtaTester?: MobileOtaTester | null;
}

export interface MobileOtaTester {
  id: string;
  userId: string;
  enabled: boolean;
  channel: string;
  platform: string | null;
  targetReleaseLine: string | null;
  targetVersion: string | null;
  notes: string | null;
  lastPlatform: string | null;
  lastDeviceModel: string | null;
  lastDeviceName: string | null;
  lastManufacturer: string | null;
  lastOperatingSystem: string | null;
  lastOsVersion: string | null;
  lastIpAddress: string | null;
  lastNativeBuild: string | null;
  lastBundleVersion: string | null;
  lastNativeVersion: string | null;
  lastCheckAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AdminUserDetail extends AdminUser {
  outputLevel?: string;
  outputLevelDetail?: {
    source?: string;
    assessedAt?: string;
    [key: string]: unknown;
  } | null;
  totalXp?: number;
  points?: number;
  userLevel?: number;
  learningGoals?: string[];
  presence?: {
    online: boolean;
    socketCount: number;
  };
  sessions?: Array<{
    id: string;
    expiresAt: string;
    createdAt: string;
    updatedAt: string;
    ipAddress: string | null;
    userAgent: string | null;
  }>;
  accounts?: Array<{
    id: string;
    providerId: string;
    accountId: string;
    createdAt: string;
    updatedAt: string;
  }>;
  membership?: {
    status: string;
    startedAt: string | null;
    expiredAt: string | null;
    autoRenew: boolean;
    cancelledAt: string | null;
    rcProductId: string | null;
    pendingProductId: string | null;
    plan: { id: string; name: string; level: string } | null;
  } | null;
  membershipPurchases?: Array<{
    id: string;
    kind: string;
    purchasedAt: string;
    expiresAt: string | null;
  }>;
  _count: {
    practiceSessions: number;
    storyRecords: number;
  };
}

export interface AdminUserLearningOverview {
  packages: Array<{
    sceneId: string
    title: string
    packageType: string
    location: string
    readiness: number
    mastery: number
    updatedAt: string
    topicCount: number
    storyCount: number
    warmup: {
      total: number
      practiced?: number
      todayPracticed?: number
      mastered: number
      due: number
      overdue: number
      attempts: number
    }
  }>
  today?: {
    date: string
    practiceRunCount: number
    practiceAttempted: number
    practiceScheduled: number
    practiceUnresolved: number
    reviewRunCount: number
    reviewAttempted: number
    reviewScheduled: number
    reviewUnresolved: number
  }
  recentRuns?: Array<{
    clientRunId: string
    date: string
    mode: 'practice' | 'review' | string
    scope: 'single' | 'mixed' | string
    packIds: string[]
    packTitles: string[]
    scheduledCount: number
    attemptedCount: number
    unresolvedCount: number
    completed: boolean
    submissionStatus: string
    startedManually: boolean
    isGuided: boolean
    updatedAt: string
  }>
  warmup: {
    totalItems: number
    masteredItems: number
    dueItems: number
    overdueItems: number
    attemptCount: number
    recentAttempts: any[]
  }
  practice: {
    sessionCount: number
    analyzedCount: number
    avgScore: number | null
    recentSessions: any[]
  }
  story: {
    recordCount: number
    passedCount: number
    xpEarned: number
    recentRecords: any[]
  }
  statistics?: {
    activeSeconds: number
    activeDays: number
    currentStreakDays: number
    uniqueQuestionsAnswered: number
  }
}

export interface AdminUsersResult {
  list: AdminUser[];
  total: number;
  page: number;
  pageSize: number;
}

export interface AdminLoginHistoryItem {
  id: string;
  loginAt: string;
  expiresAt: string | null;
  ipAddress: string | null;
  userAgent: string | null;
  deviceId: string | null;
  platform: string | null;
  deviceModel: string | null;
  deviceName: string | null;
  manufacturer: string | null;
  operatingSystem: string | null;
  osVersion: string | null;
  nativeBuild: string | null;
  nativeVersion: string | null;
  bundleVersion: string | null;
  deviceReportedAt: string | null;
}

export interface AdminLoginHistoryResult {
  list: AdminLoginHistoryItem[];
  total: number;
  page: number;
  pageSize: number;
}

export interface AdminSyncEventMeta {
  source?: string;
  entityTypes?: string[];
  byType?: Record<string, { synced: number; failed: number; skipped: number }>;
  failures?: Array<{ entityType: string; entityId: string; error: string }>;
  changedByType?: Record<string, number>;
  deletedByType?: Record<string, number>;
  dailyPracticeRunIds?: string[];
  compact?: boolean;
  hasMore?: boolean;
  zipBytes?: number;
  pages?: number;
  clientRunId?: string | null;
  date?: string | null;
  mode?: string | null;
  scope?: string | null;
  packIds?: string[];
  scheduledCount?: number;
  attemptedCount?: number;
  unresolvedCount?: number;
  submissionStatus?: string | null;
  startedManually?: boolean;
  attemptDelta?: number;
  syncedAttempts?: number;
  hasWarmupRecord?: boolean;
  [key: string]: unknown;
}

export interface AdminSyncHistoryItem {
  id: string;
  direction: 'push' | 'pull' | 'snapshot' | string;
  status: string;
  itemCount: number;
  syncedCount: number | null;
  failedCount: number | null;
  skippedCount: number | null;
  changedCount: number | null;
  deletedCount: number | null;
  bytesIn: number | null;
  bytesOut: number | null;
  durationMs: number | null;
  complete: boolean | null;
  types: string[];
  ipAddress: string | null;
  userAgent: string | null;
  platform: string | null;
  deviceId: string | null;
  deviceModel: string | null;
  deviceName: string | null;
  manufacturer: string | null;
  operatingSystem: string | null;
  osVersion: string | null;
  nativeBuild: string | null;
  nativeVersion: string | null;
  bundleVersion: string | null;
  meta: AdminSyncEventMeta | null;
  createdAt: string;
}

export interface AdminSyncHistoryResult {
  list: AdminSyncHistoryItem[];
  total: number;
  page: number;
  pageSize: number;
}

export interface AdminMember {
  id: string;
  userId: string;
  planId: string;
  status: 'active' | 'expired' | 'cancelled';
  startedAt: string;
  expiredAt: string;
  autoRenew: boolean;
  cancelledAt: string | null;
  rcCustomerId: string | null;
  rcProductId: string | null;
  pendingProductId: string | null;
  user: { id: string; email: string; name: string; username: string | null };
  plan: { id: string; name: string; level: string };
  order: { billingCycle: string; paymentMethod: 'alipay' | 'wechat'; paidAt: string | null; amount: number } | null;
}

export interface AdminMemberPurchase {
  id: string;
  kind: string;
  purchasedAt: string;
  expiresAt: string | null;
}

export interface AdminMemberDetail extends AdminMember {
  orders: AdminOrder[];
  purchases: AdminMemberPurchase[];
}

export interface AdminMembersResult {
  list: AdminMember[];
  total: number;
  page: number;
  pageSize: number;
}

export interface AdminOrder {
  id: string;
  orderNo: string;
  userId: string;
  planId: string;
  amount: number;
  paymentMethod: 'alipay' | 'wechat';
  status: 'pending' | 'paid' | 'cancelled' | 'refunded';
  paymentRef: string | null;
  billingCycle: string;
  paidAt: string | null;
  createdAt: string;
  user: { id: string; email: string; name: string };
  plan: { id: string; name: string; level: string };
}

export interface AdminOrdersResult {
  list: AdminOrder[];
  total: number;
  page: number;
  pageSize: number;
}

export interface AdminOrderStats {
  totalOrders: number;
  paidOrders: number;
  totalRevenue: number;
  recentOrders: AdminOrder[];
}

export interface AdminOnlineUser {
  id: string;
  email: string;
  name: string;
  image: string | null;
  role: 'user' | 'creator' | 'admin' | string | null;
  socketCount: number;
}

export interface AdminOnlineUsersResult {
  total: number;
  limit: number;
  list: AdminOnlineUser[];
}

export async function listUsers(params: {
  page?: number;
  pageSize?: number;
  keyword?: string;
  role?: 'user' | 'creator' | 'admin';
  membership?: 'free' | 'active' | 'expired' | 'cancelled';
  verified?: 'true' | 'false';
}) {
  return get<AdminUsersResult>('/admin/users', params);
}

export async function getOnlineUsers(limit = 50) {
  return get<AdminOnlineUsersResult>('/admin/users/online', { limit });
}

export async function getUserDetail(id: string) {
  return get<AdminUserDetail>(`/admin/users/${id}`);
}

export async function getUserLoginHistory(id: string, params: { page?: number; pageSize?: number }) {
  return get<AdminLoginHistoryResult>(`/admin/users/${id}/login-history`, params);
}

export async function getUserSyncHistory(
  id: string,
  params: { page?: number; pageSize?: number; direction?: string },
) {
  return get<AdminSyncHistoryResult>(`/admin/users/${id}/sync-history`, params);
}

export type AdminLearningNotebookKind = 'custom' | 'uncategorized';
export type AdminLearningNotebookItemType = 'word' | 'chunk' | 'pattern';

export interface AdminLearningNotebook {
  id: string;
  userId: string;
  name: string;
  kind: AdminLearningNotebookKind;
  color: string;
  sortOrder: number;
  version: number;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
  counts: {
    total: number;
    word: number;
    chunk: number;
    pattern: number;
    deleted: number;
  };
}

export interface AdminLearningNotebookListResult {
  list: AdminLearningNotebook[];
  total: number;
  page: number;
  pageSize: number;
}

export interface AdminLearningNotebookItem {
  id: string;
  notebookId: string;
  expressionItemId: string;
  masteryStatus: string;
  reviewCount: number;
  intervalDays: number;
  lastReviewedAt: string | null;
  nextReviewAt: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
  expression: {
    id: string;
    type: string;
    original: string | null;
    corrected: string | null;
    chunkText: string | null;
    sceneName: string | null;
    sourceType: string | null;
    sourceId: string | null;
    createdAt: string;
    updatedAt: string;
    deletedAt: string | null;
  };
}

export interface AdminLearningNotebookItemsResult {
  notebook: {
    id: string;
    name: string;
    kind: AdminLearningNotebookKind;
    deletedAt: string | null;
  };
  list: AdminLearningNotebookItem[];
  total: number;
  page: number;
  pageSize: number;
}

export interface AdminPracticeRecordSync {
  itemCount: number
  recordingCount: number
  syncedRecordingCount: number
  localRecordingCount: number
  missingRecordingCount: number
  syncStatus: 'synced' | 'incomplete' | 'empty'
}

export type AdminPracticeRecordSource = 'today' | 'topic' | 'writing' | 'reading' | 'dialogue'

export interface AdminPracticeRecord {
  id: string
  topicId: string
  topicTitle: string
  packId: string | null
  packTitle: string
  score: number | null
  feedback: string | null
  items: any[]
  clientRunId: string | null
  createdAt: string
  updatedAt: string
  source: AdminPracticeRecordSource
  runSubmissionStatus: string | null
  runDate: string | null
  runMode: string | null
  status?: string | null
  preview?: string | null
  sync: AdminPracticeRecordSync
}

export interface AdminPracticeRecordGroup {
  packId: string | null
  packTitle: string
  recordCount: number
  incompleteCount: number
  topics: Array<{
    topicId: string
    topicTitle: string
    recordCount: number
    incompleteCount: number
  }>
}

export interface AdminPracticeRecordListResult {
  groups: AdminPracticeRecordGroup[]
  summary: {
    recordCount: number
    itemCount: number
    recordingCount: number
    syncedRecordingCount: number
    localRecordingCount: number
    missingRecordingCount: number
    incompleteCount: number
    todayCount: number
    topicCount: number
    writingCount?: number
    readingCount?: number
    dialogueCount?: number
  }
  list: AdminPracticeRecord[]
  total: number
  page: number
  pageSize: number
}

export async function getUserPracticeRecords(
  id: string,
  params: { page?: number; pageSize?: number; packId?: string; topicId?: string; keyword?: string; source?: AdminPracticeRecordSource },
) {
  return get<AdminPracticeRecordListResult>(`/admin/users/${id}/practice-records`, params)
}

export interface AdminTopicSessionDetail {
  id: string
  topicId: string
  sceneId: string
  status: string
  startedAt: string
  completedAt: string | null
  analyzedAt: string | null
  analysisResult: Record<string, any> | null
  analysisError: string | null
  topic: {
    id: string
    type?: 'daily' | 'ielts' | 'cet4' | 'cet6'
    title: string
    description?: string | null
    activityType: string
    sceneId: string
    promptEn?: string
    promptZh?: string
    difficulty?: string
    suggestedDurationSec?: number
    teachingMarkdown?: string | null
    metadata?: any
    contentConfig?: Record<string, any> | null
    scene?: { id: string; title: string } | null
  }
  submissions: Array<{
    id: string
    revision: number
    response: Record<string, unknown>
  }>
}

export interface AdminPracticeSessionDetail {
  id: string
  topicId: string
  sceneId: string
  status: string
  turnCount: number
  startedAt: string
  completedAt: string | null
  analyzedAt: string | null
  analysisResult: Record<string, any> | null
  analysisError: string | null
  topicSnapshot?: { title?: string } | null
  sceneSnapshot?: { title?: string } | null
  topic?: {
    id: string
    title: string
    sceneId: string
    scene?: { id: string; title: string } | null
  } | null
  turns: Array<{
    id: string
    round: number
    npcText: string
    userText: string
    judgement?: Record<string, any> | null
  }>
}

export async function getUserTopicSession(userId: string, sessionId: string) {
  return get<AdminTopicSessionDetail>(`/admin/users/${userId}/topic-sessions/${sessionId}`)
}

export async function getUserPracticeSession(userId: string, sessionId: string) {
  return get<AdminPracticeSessionDetail>(`/admin/users/${userId}/practice-sessions/${sessionId}`)
}

export async function getUserLearningNotebooks(
  id: string,
  params: { page?: number; pageSize?: number; keyword?: string; includeDeleted?: boolean },
) {
  return get<AdminLearningNotebookListResult>(`/admin/users/${id}/learning-notebooks`, params);
}

export async function getUserLearningNotebookItems(
  id: string,
  notebookId: string,
  params: {
    page?: number;
    pageSize?: number;
    keyword?: string;
    includeDeleted?: boolean;
    type?: AdminLearningNotebookItemType;
  },
) {
  return get<AdminLearningNotebookItemsResult>(
    `/admin/users/${id}/learning-notebooks/${notebookId}/items`,
    params,
  );
}

export async function getUserLearningOverview(id: string, date?: string) {
  return get<AdminUserLearningOverview>(
    `/admin/users/${id}/learning-overview`,
    date ? { date } : undefined,
  );
}

export async function updateUserRole(id: string, role: 'user' | 'creator' | 'admin') {
  return patch<AdminUser>(`/admin/users/${id}/role`, { role });
}

export async function updateUserOtaTest(id: string, data: {
  enabled: boolean;
  channel?: string;
  platform?: string;
  targetReleaseLine?: string;
  targetVersion?: string;
  notes?: string;
}) {
  return patch<MobileOtaTester>(`/admin/users/${id}/ota-test`, data);
}

// ─── 会员管理 ──────────────────────────────────────────────

export async function listMembers(params: {
  page?: number;
  pageSize?: number;
  keyword?: string;
}) {
  return get<AdminMembersResult>('/admin/members', params);
}

export async function getMemberDetail(userId: string) {
  return get<AdminMemberDetail>(`/admin/members/${userId}`);
}

export async function cancelMembership(userId: string) {
  return post<AdminMember>(`/admin/members/${userId}/cancel`);
}

// ─── 订单/账单管理 ──────────────────────────────────────────

export async function listOrders(params: {
  page?: number;
  pageSize?: number;
  keyword?: string;
  status?: string;
}) {
  return get<AdminOrdersResult>('/admin/orders', params);
}

export async function getOrderStats() {
  return get<AdminOrderStats>('/admin/orders/stats');
}

// ─── RevenueCat 订阅查询 ────────────────────────────────────

export interface RCSubscription {
  id: string
  status: string
  givesAccess: boolean
  pendingPayment: boolean
  autoRenewalStatus: string
  environment: string | null
  store: string
  country: string | null
  productId: string | null
  storeProductId: string | null
  entitlementKeys: string[]
  startsAt: string | null
  currentPeriodStartsAt: string | null
  currentPeriodEndsAt: string | null
  endsAt: string | null
  storeSubscriptionIdentifier: string | null
  ownership: string | null
  managementUrl: string | null
  pendingProductStoreId: string | null
  totalRevenueUsd: { gross: number; commission: number; tax: number; proceeds: number } | null
}

export interface RCSubscriptionSummary {
  storeProductId: string | null
  productId: string | null
  entitlementKeys: string[]
  status: string
  givesAccess: boolean
  autoRenewalStatus: string
  environment: string | null
  currentPeriodEndsAt: string | null
  store: string
  pendingProductStoreId: string | null
}

export interface RCSubscriber {
  userId: string
  name?: string | null
  localEmail?: string | null
  email: string | null
  subscription: RCSubscriptionSummary | null
}

export interface RCSubscriberDetail extends RCSubscriber {
  projectId: string | null
  subscriptions: RCSubscription[]
}

export async function listRCSubscribers(params: { page?: number; pageSize?: number }) {
  return get<{ list: RCSubscriber[]; total: number; message?: string }>('/admin/revenuecat/subscribers', params);
}

export async function getRCSubscriberDetail(userId: string) {
  return get<RCSubscriberDetail>(`/admin/revenuecat/subscribers/${userId}`);
}

// ─── AI 用量统计 ──────────────────────────────────────────

export interface AiUsageOverview {
  todayDialogue: number
  todaySummary: number
  todayTokens: number
  weekDialogue: number
  weekSummary: number
  weekTokens: number
  monthDialogue: number
  monthSummary: number
  monthTokens: number
  totalCachedWords: number
  totalUsers: number
}

export interface AiUsageTrendPoint {
  date: string
  dialogue: number
  summary: number
  tokens: number
}

export interface AiUsageTopUser {
  userId: string
  name: string
  email: string
  dialogue: number
  summary: number
  tokens: number
}

export interface AiUsageStats {
  overview: AiUsageOverview
  trend: AiUsageTrendPoint[]
  topUsers: AiUsageTopUser[]
}

export interface UserAiUsageDaily {
  date: string
  dialogue: number
  summary: number
  tokens: number
}

export interface UserAiUsage {
  user: { id: string; name: string; email: string; role: string }
  totals: { dialogue: number; summary: number; tokens: number }
  dailyUsages: UserAiUsageDaily[]
}

export async function getAiUsageStats(): Promise<AiUsageStats> {
  return get('/admin/stats/ai-usage')
}

export async function getUserAiUsage(userId: string): Promise<UserAiUsage> {
  return get(`/admin/users/${userId}/ai-usage`)
}

// ─── 测试支付 ──────────────────────────────────────────────

export interface TestPaymentResult {
  orderNo: string;
  amount: number;
  paymentMethod: string;
  status: string;
  payUrl?: string;
}

export async function testPayment() {
  return post<TestPaymentResult>('/admin/test-payment');
}

export function updateMembership(userId: string, data: { planId: string; expiredAt: string }) {
  return patch(`/admin/members/${userId}`, data);
}
