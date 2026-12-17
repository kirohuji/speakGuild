import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../common/prisma/prisma.service';

export interface DashboardStats {
  userCount: number;
  todayActiveUsers: number;
  monthlyActiveUsers: number;
  newUsersThisWeek: number;
  paidUserCount: number;
  activeSubscriberCount: number;
  conversionRate: number;
  d1Retention: number;
  d7Retention: number;
  d1CohortSize: number;
  d7CohortSize: number;
  mrr: number;
  churnRate: number;
  churnedThisMonth: number;
  avgLtv: number;
  totalRevenue: number;
  monthRevenue: number;
  todayRevenue: number;
  totalSessionCount: number;
  todaySessionCount: number;
  totalScriptCount: number;
  sceneCount: number;
  chunkCount: number;
  revenueTrend: { date: string; amount: number }[];
  sessionTrend: { date: string; count: number }[];
  activityTrend: { date: string; count: number }[];
  topScenes: { id: string; name: string; sessionCount: number }[];
}

@Injectable()
export class AdminStatsService {
  constructor(private readonly prisma: PrismaService) {}

  async getDashboardStats(): Promise<DashboardStats> {
    const now = new Date();
    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const weekAgo = new Date(todayStart.getTime() - 7 * 24 * 60 * 60 * 1000);
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
    const thirtyDaysAgo = new Date(todayStart.getTime() - 30 * 24 * 60 * 60 * 1000);

    const [
      userCount,
      todayActiveUsers,
      monthlyActiveUsers,
      newUsersThisWeek,
      paidUserCount,
      activeSubscriberCount,
      totalRevenueResult,
      monthRevenueResult,
      todayRevenueResult,
      totalSessionCount,
      todaySessionCount,
      totalScriptCount,
      sceneCount,
      chunkCount,
      revenueTrendRaw,
      sessionTrendRaw,
      activityTrendRaw,
      topScenesRaw,
      d1,
      d7,
      mrr,
      churn,
    ] = await Promise.all([
      this.prisma.user.count(),
      this.prisma.dailyActivity.count({ where: { date: todayStart } }),
      this.mauQuery(thirtyDaysAgo),
      this.prisma.user.count({ where: { createdAt: { gte: weekAgo } } }),
      this.paidUserCountQuery(),
      this.prisma.userMembership.count({
        where: { status: 'active', expiredAt: { gt: now } },
      }),
      this.prisma.order.aggregate({
        _sum: { amount: true },
        where: { status: 'paid' },
      }),
      this.prisma.order.aggregate({
        _sum: { amount: true },
        where: { status: 'paid', paidAt: { gte: monthStart } },
      }),
      this.prisma.order.aggregate({
        _sum: { amount: true },
        where: { status: 'paid', paidAt: { gte: todayStart } },
      }),
      this.prisma.practiceSession.count(),
      this.prisma.practiceSession.count({ where: { startedAt: { gte: todayStart } } }),
      this.prisma.storyRecord.count({ where: { passed: true } }),
      this.prisma.scene.count(),
      this.prisma.chunk.count(),
      this.revenueTrendQuery(thirtyDaysAgo),
      this.sessionTrendQuery(thirtyDaysAgo),
      this.activityTrendQuery(thirtyDaysAgo),
      this.topScenesQuery(),
      this.retentionQuery(1),
      this.retentionQuery(7),
      this.mrrQuery(now),
      this.churnQuery(monthStart, now),
    ]);

    const totalRevenue = totalRevenueResult._sum.amount ?? 0;
    const conversionRate =
      userCount > 0 ? Math.round((paidUserCount / userCount) * 10000) / 100 : 0;
    const avgLtv = paidUserCount > 0
      ? Math.round(totalRevenue / paidUserCount)
      : 0;

    return {
      userCount,
      todayActiveUsers,
      monthlyActiveUsers,
      newUsersThisWeek,
      paidUserCount,
      activeSubscriberCount,
      conversionRate,
      d1Retention: d1.rate,
      d7Retention: d7.rate,
      d1CohortSize: d1.cohortSize,
      d7CohortSize: d7.cohortSize,
      mrr,
      churnRate: churn.rate,
      churnedThisMonth: churn.churned,
      avgLtv,
      totalRevenue,
      monthRevenue: monthRevenueResult._sum.amount ?? 0,
      todayRevenue: todayRevenueResult._sum.amount ?? 0,
      totalSessionCount,
      todaySessionCount,
      totalScriptCount,
      sceneCount,
      chunkCount,
      revenueTrend: revenueTrendRaw.map((r) => ({
        date: String(r.date).slice(0, 10),
        amount: Number(r.amount),
      })),
      sessionTrend: sessionTrendRaw.map((r) => ({
        date: String(r.date).slice(0, 10),
        count: Number(r.count),
      })),
      activityTrend: activityTrendRaw.map((r) => ({
        date: String(r.date).slice(0, 10),
        count: Number(r.count),
      })),
      topScenes: topScenesRaw.map((s) => ({
        id: s.sceneId,
        name: s.name ?? '未知场景',
        sessionCount: Number(s.count),
      })),
    };
  }

  private async paidUserCountQuery(): Promise<number> {
    const rows = await this.prisma.$queryRaw<{ cnt: number }[]>`
      SELECT COUNT(DISTINCT "userId")::int AS cnt
      FROM "order"
      WHERE status = 'paid'
    `;
    return Number(rows[0]?.cnt ?? 0);
  }

  private async mauQuery(since: Date): Promise<number> {
    const rows = await this.prisma.$queryRaw<{ cnt: number }[]>`
      SELECT COUNT(DISTINCT "userId")::int AS cnt
      FROM daily_activity
      WHERE date >= ${since}::date
    `;
    return Number(rows[0]?.cnt ?? 0);
  }

  /**
   * Cohort retention for users who registered exactly `days` calendar days ago.
   * Retained = had daily_activity on registration date + days.
   */
  private async retentionQuery(days: 1 | 7): Promise<{ rate: number; cohortSize: number }> {
    const rows = await this.prisma.$queryRaw<{ cohort_size: number; retained: number }[]>`
      WITH cohort AS (
        SELECT id, ("createdAt" AT TIME ZONE 'Asia/Shanghai')::date AS reg_date
        FROM "user"
        WHERE ("createdAt" AT TIME ZONE 'Asia/Shanghai')::date
          = ((NOW() AT TIME ZONE 'Asia/Shanghai')::date - ${days}::int)
      )
      SELECT
        COUNT(*)::int AS cohort_size,
        COUNT(*) FILTER (
          WHERE EXISTS (
            SELECT 1
            FROM daily_activity da
            WHERE da."userId" = cohort.id
              AND da.date = cohort.reg_date + (${days}::int)
          )
        )::int AS retained
      FROM cohort
    `;
    const cohortSize = Number(rows[0]?.cohort_size ?? 0);
    const retained = Number(rows[0]?.retained ?? 0);
    const rate = cohortSize > 0
      ? Math.round((retained / cohortSize) * 10000) / 100
      : 0;
    return { rate, cohortSize };
  }

  /** Approximate MRR in cents from currently active memberships. */
  private async mrrQuery(now: Date): Promise<number> {
    const memberships = await this.prisma.userMembership.findMany({
      where: { status: 'active', expiredAt: { gt: now } },
      select: {
        rcProductId: true,
        plan: { select: { price: true, yearlyPrice: true } },
        order: { select: { billingCycle: true } },
      },
    });

    let mrr = 0;
    for (const row of memberships) {
      const product = `${row.rcProductId || ''} ${row.order?.billingCycle || ''}`.toLowerCase();
      const isYearly = product.includes('year') || row.order?.billingCycle === 'yearly';
      if (isYearly) {
        const yearly = row.plan.yearlyPrice ?? row.plan.price * 12;
        mrr += Math.round(yearly / 12);
      } else {
        mrr += row.plan.price;
      }
    }
    return mrr;
  }

  /**
   * Monthly churn ≈ lost this month / (active now + lost this month).
   * Lost = cancelled/expired memberships with cancelledAt or expiredAt in this month.
   */
  private async churnQuery(monthStart: Date, now: Date): Promise<{ rate: number; churned: number }> {
    const [activeNow, churned] = await Promise.all([
      this.prisma.userMembership.count({
        where: { status: 'active', expiredAt: { gt: now } },
      }),
      this.prisma.userMembership.count({
        where: {
          OR: [
            { cancelledAt: { gte: monthStart, lte: now } },
            {
              status: { in: ['expired', 'cancelled'] },
              expiredAt: { gte: monthStart, lte: now },
            },
          ],
        },
      }),
    ]);
    const base = activeNow + churned;
    const rate = base > 0 ? Math.round((churned / base) * 10000) / 100 : 0;
    return { rate, churned };
  }

  private async revenueTrendQuery(since: Date) {
    return this.prisma.$queryRaw<{ date: string; amount: bigint }[]>`
      SELECT DATE("paidAt") AS date, COALESCE(SUM(amount), 0) AS amount
      FROM "order"
      WHERE status = 'paid' AND "paidAt" >= ${since}
      GROUP BY DATE("paidAt")
      ORDER BY date ASC
    `;
  }

  private async sessionTrendQuery(since: Date) {
    return this.prisma.$queryRaw<{ date: string; count: number }[]>`
      SELECT DATE("startedAt") AS date, COUNT(*)::int AS count
      FROM practice_session
      WHERE "startedAt" >= ${since}
      GROUP BY DATE("startedAt")
      ORDER BY date ASC
    `;
  }

  private async activityTrendQuery(since: Date) {
    return this.prisma.$queryRaw<{ date: string; count: number }[]>`
      SELECT date::text AS date, COUNT(*)::int AS count
      FROM daily_activity
      WHERE date >= ${since}::date
      GROUP BY date
      ORDER BY date ASC
    `;
  }

  private async topScenesQuery() {
    return this.prisma.$queryRaw<
      { sceneId: string; name: string; count: number }[]
    >`
      SELECT ps."sceneId", s.title AS name, COUNT(*)::int AS count
      FROM practice_session ps
      JOIN scene s ON s.id = ps."sceneId"
      GROUP BY ps."sceneId", s.title
      ORDER BY count DESC
      LIMIT 10
    `;
  }
}
