import { Injectable, Logger, BadRequestException, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../common/prisma/prisma.service';
import { AlipayProvider } from './providers/alipay.provider';
import { WechatProvider } from './providers/wechat.provider';
import { RevenueCatService } from './revenuecat/revenuecat.service';
import { PointsService } from '../points/points.service';
import { OperationLogService } from '../operation-log/operation-log.service';
import type { PaymentProvider, CallbackVerification } from './providers/payment-provider.interface';
import type { CreateOrderDto, OrderResult } from './dto/create-order.dto';

const ALIPAY_RETURN_URL_MAX_LENGTH = 256;

/** FRONTEND_URL 可能是 CORS 用的逗号列表，支付回跳只取第一个站点。 */
function frontendReturnOrigin(): string {
  const raw = (process.env.FRONTEND_URL || '').split(',')[0]?.trim();
  return (raw || 'http://localhost:5173').replace(/\/+$/, '');
}

function alipayReturnUrl(returnPath: string | undefined, orderNo: string): string {
  const origin = frontendReturnOrigin();
  const fallback = `${origin}/#/member?orderNo=${orderNo}`;
  if (!returnPath || !/^\/(?!\/)/.test(returnPath) || /[\\\s\u0000-\u001f\u007f]/.test(returnPath)) {
    return fallback;
  }

  const route = new URL(returnPath, 'https://local.invalid');
  if (route.pathname.startsWith('//')) return fallback;
  route.searchParams.set('alipayOrderNo', orderNo);
  const fullUrl = `${origin}/#${route.pathname}${route.search}`;
  if (fullUrl.length <= ALIPAY_RETURN_URL_MAX_LENGTH) return fullUrl;

  const routeOnly = `${origin}/#${route.pathname}?alipayOrderNo=${orderNo}`;
  return routeOnly.length <= ALIPAY_RETURN_URL_MAX_LENGTH
    ? routeOnly
    : `${origin}/#/?alipayOrderNo=${orderNo}`;
}

@Injectable()
export class PayService {
  private readonly logger = new Logger(PayService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly alipayProvider: AlipayProvider,
    private readonly wechatProvider: WechatProvider,
    private readonly revenueCatService: RevenueCatService,
    private readonly pointsService: PointsService,
    private readonly operationLog: OperationLogService,
  ) {}

  private getProvider(method: string): PaymentProvider {
    if (method === 'alipay') return this.alipayProvider;
    if (method === 'wechat') return this.wechatProvider;
    throw new BadRequestException(`不支持的支付方式: ${method}`);
  }

  /** App Store 仍在自动续费时，禁止再走支付宝/微信下单，避免双扣费。 */
  private async assertNoActiveAppleAutoRenew(userId: string): Promise<void> {
    const membership = await this.prisma.userMembership.findUnique({
      where: { userId },
      select: {
        status: true,
        expiredAt: true,
        autoRenew: true,
        rcProductId: true,
      },
    });

    if (!membership) return;

    const now = new Date();
    const isActive =
      membership.status === 'active' &&
      !!membership.expiredAt &&
      membership.expiredAt > now;
    const isAppleAutoRenewing =
      isActive &&
      !!membership.rcProductId &&
      membership.autoRenew === true;

    if (isAppleAutoRenewing) {
      throw new BadRequestException(
        '当前会员来自 App Store 自动续费。请先在 Apple 订阅中取消自动续订；取消后本期权益仍保留至到期，到期后再使用支付宝或微信支付。',
      );
    }
  }

  async createOrder(userId: string, dto: CreateOrderDto): Promise<OrderResult> {
    const plan = await this.prisma.membershipPlan.findUnique({
      where: { id: dto.planId },
    });

    if (!plan) {
      throw new NotFoundException('套餐不存在');
    }

    // Block Web/Electron alipay/wechat while App Store subscription is still auto-renewing.
    await this.assertNoActiveAppleAutoRenew(userId);

    const isYearly = dto.billingCycle === 'yearly';
    let amount = isYearly && plan.yearlyPrice ? plan.yearlyPrice : plan.price;
    const durationDays = isYearly ? 365 : plan.durationDays;

    // Points redemption: 100 points = 1 yuan (100 fen)
    const maxPointsDiscount = Math.min(dto.usePoints ?? 0, amount);
    const pointsUsed = maxPointsDiscount > 0 ? maxPointsDiscount : 0;
    const finalAmount = amount - pointsUsed;

    const timestamp = Date.now().toString(36).toUpperCase();
    const random = Math.random().toString(36).substring(2, 8).toUpperCase();
    const orderNo = `ECHOON${timestamp}${random}`;

    // Deduct points if used
    if (pointsUsed > 0) {
      await this.pointsService.redeemPoints(userId, pointsUsed, orderNo);
    }

    const order = await this.prisma.order.create({
      data: {
        orderNo,
        userId,
        planId: plan.id,
        amount: finalAmount,
        paymentMethod: dto.paymentMethod,
        billingCycle: dto.billingCycle,
        status: finalAmount <= 0 ? 'paid' : 'pending',
      },
    });

    // If fully paid by points, activate membership directly
    if (finalAmount <= 0) {
      await this.activateMembership(userId, plan.id, durationDays);
      this.operationLog.record({
        userId,
        action: 'payment.order_create',
        summary: '创建订单（积分全额抵扣）',
        targetType: 'order',
        targetId: order.orderNo,
        meta: {
          planId: plan.id,
          billingCycle: dto.billingCycle,
          paymentMethod: dto.paymentMethod,
          amount: 0,
          status: 'paid',
        },
      });
      return {
        orderNo: order.orderNo,
        amount: 0,
        paymentMethod: dto.paymentMethod,
        status: 'paid',
      };
    }

    const baseUrl = process.env.BACKEND_URL || `http://localhost:${process.env.PORT || 3001}`;
    const notifyUrl = `${baseUrl.replace(/\/+$/, '')}/api/v1/manyu/pay/callback/${dto.paymentMethod}`;
    const returnUrl = alipayReturnUrl(dto.returnPath, orderNo);

    const provider = this.getProvider(dto.paymentMethod);
    const result = await provider.createPayment({
      orderNo,
      amount: finalAmount,
      subject: `${plan.name} - ${isYearly ? '年付' : '月付'}`,
          body: `EngJourney 会员 - ${plan.name}`,
      notifyUrl,
      returnUrl,
      clientScene: dto.clientScene === 'android' ? 'android' : 'web',
      alipayAppPay: dto.alipayAppPay,
    });

    if (!result.success) {
      // Refund points if payment creation fails
      if (pointsUsed > 0) {
        await this.pointsService.redeemPoints(userId, -pointsUsed, orderNo);
      }
      await this.prisma.order.update({
        where: { id: order.id },
        data: { status: 'cancelled' },
      });
      throw new BadRequestException('创建支付订单失败，请稍后重试');
    }

    this.operationLog.record({
      userId,
      action: 'payment.order_create',
      summary: '创建支付订单',
      targetType: 'order',
      targetId: order.orderNo,
      meta: {
        planId: plan.id,
        billingCycle: dto.billingCycle,
        paymentMethod: dto.paymentMethod,
        amount: finalAmount,
        status: order.status,
      },
    });

    return {
      orderNo: order.orderNo,
      amount: finalAmount,
      paymentMethod: order.paymentMethod,
      payUrl: result.payUrl,
      alipayOrderInfo: result.alipayOrderInfo,
      qrCode: result.qrCode,
      appPay: result.appPay,
      status: order.status,
    };
  }

  private async activateMembership(userId: string, planId: string, durationDays: number) {
    const now = new Date();
    const expiresAt = new Date(now.getTime() + durationDays * 24 * 60 * 60 * 1000);

    const existing = await this.prisma.userMembership.findUnique({ where: { userId } });
    if (existing) {
      const base = existing.expiredAt && existing.expiredAt > now ? existing.expiredAt : now;
      await this.prisma.userMembership.update({
        where: { userId },
        data: {
          planId,
          expiredAt: new Date(base.getTime() + durationDays * 24 * 60 * 60 * 1000),
        },
      });
    } else {
      await this.prisma.userMembership.create({
        data: { userId, planId, expiredAt: expiresAt },
      });
    }
  }

  async handleCallback(method: string, params: Record<string, any>) {
    const provider = this.getProvider(method);

    let verification: CallbackVerification;
    try {
      verification = await provider.verifyCallback(params);
    } catch (error) {
      this.logger.error('支付回调验证异常', error);
      return { success: false };
    }

    if (!verification.success || !verification.orderNo) {
      this.logger.warn(`支付回调验证失败: ${JSON.stringify(params)}`);
      return { success: false };
    }

    const order = await this.prisma.order.findUnique({
      where: { orderNo: verification.orderNo },
    });

    if (!order) {
      this.logger.error(`订单未找到: ${verification.orderNo}`);
      return { success: false };
    }

    if (order.paymentMethod !== method || verification.amount !== order.amount) {
      this.logger.error(
        `支付回调订单校验失败: orderNo=${order.orderNo}, method=${method}, amount=${verification.amount}`,
      );
      return { success: false };
    }

    if (order.status === 'paid') {
      return { success: true };
    }

    const plan = await this.prisma.membershipPlan.findUnique({
      where: { id: order.planId },
    });

    if (!plan) {
      return { success: false };
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.order.update({
        where: { id: order.id },
        data: {
          status: 'paid',
          paymentRef: verification.paymentRef,
          paidAt: new Date(),
        },
      });

      const isYearly = order.billingCycle === 'yearly';
      const durationDays = isYearly ? 365 : plan.durationDays;
      const now = new Date();

      const existingMembership = await tx.userMembership.findUnique({
        where: { userId: order.userId },
      });

      if (existingMembership && existingMembership.status === 'active' && existingMembership.expiredAt > now) {
        const newExpiry = new Date(existingMembership.expiredAt.getTime() + durationDays * 24 * 60 * 60 * 1000);
        await tx.userMembership.update({
          where: { userId: order.userId },
          data: {
            planId: plan.id,
            expiredAt: newExpiry,
            orderId: order.id,
          },
        });
      } else {
        const expiryDate = new Date(now.getTime() + durationDays * 24 * 60 * 60 * 1000);
        await tx.userMembership.upsert({
          where: { userId: order.userId },
          create: {
            userId: order.userId,
            planId: plan.id,
            status: 'active',
            startedAt: now,
            expiredAt: expiryDate,
            orderId: order.id,
          },
          update: {
            planId: plan.id,
            status: 'active',
            startedAt: now,
            expiredAt: expiryDate,
            orderId: order.id,
            cancelledAt: null,
          },
        });
      }
    });

    if (plan.revenueCatEntitlementId) {
      const isYearly = order.billingCycle === 'yearly';
      const durationDays = isYearly ? 365 : plan.durationDays;
      await this.revenueCatService.grantEntitlement({
        userId: order.userId,
        entitlementId: plan.revenueCatEntitlementId,
        durationDays,
      });
    }

    this.logger.log(`支付成功: orderNo=${verification.orderNo}, userId=${order.userId}, amount=${order.amount}`);
    return { success: true };
  }

  async getOrderStatus(orderNo: string, userId: string) {
    const order = await this.prisma.order.findUnique({
      where: { orderNo },
    });

    if (!order || order.userId !== userId) {
      throw new NotFoundException('订单不存在');
    }

    return {
      orderNo: order.orderNo,
      amount: order.amount,
      paymentMethod: order.paymentMethod,
      status: order.status,
      paidAt: order.paidAt,
    };
  }

  /** Mock 支付确认 - 仅非生产环境可用 */
  async mockPayConfirm(orderNo: string) {
    if (process.env.NODE_ENV === 'production') {
      throw new BadRequestException('Mock 支付在生产环境不可用');
    }
    const order = await this.prisma.order.findUnique({
      where: { orderNo },
      include: { plan: true },
    });

    if (!order) {
      throw new NotFoundException('订单不存在');
    }

    return this.handleCallback(order.paymentMethod, {
      out_trade_no: orderNo,
      total_amount: (order.amount / 100).toString(),
      trade_no: `mock_${Date.now()}`,
      amount: order.amount.toString(),
    });
  }

  /** 管理后台测试支付 - 真实调用支付宝生成 1 元订单 */
  async createTestOrder(userId: string): Promise<OrderResult> {
    const plan = await this.prisma.membershipPlan.findFirst({
      where: { level: { not: 'free' } },
      orderBy: { sortOrder: 'asc' },
    });

    if (!plan) {
      throw new NotFoundException('没有可用的付费套餐');
    }

    const timestamp = Date.now().toString(36).toUpperCase();
    const random = Math.random().toString(36).substring(2, 8).toUpperCase();
    const orderNo = `TEST${timestamp}${random}`;

    await this.prisma.order.create({
      data: {
        orderNo,
        userId,
        planId: plan.id,
        amount: 100, // 1 元 = 100 分
        paymentMethod: 'alipay',
        billingCycle: 'monthly',
        status: 'pending',
      },
    });

    const baseUrl = process.env.BACKEND_URL || `http://localhost:${process.env.PORT || 3001}`;
    const notifyUrl = `${baseUrl}/api/v1/manyu/pay/callback/alipay`;
    const returnUrl = `${frontendReturnOrigin()}/#/member`;

    const result = await this.alipayProvider.createPayment({
      orderNo,
      amount: 100,
      subject: `[测试] ${plan.name} - 月付`,
          body: `EngJourney 测试支付 - ${plan.name}`,
      notifyUrl,
      returnUrl,
    });

    if (!result.success) {
      await this.prisma.order.update({
        where: { orderNo },
        data: { status: 'cancelled' },
      });
      throw new BadRequestException('创建支付宝支付失败，请检查支付宝配置');
    }

    this.logger.log(`[Admin测试支付] 已创建真实支付宝订单: ${orderNo}`);

    return {
      orderNo,
      amount: 100,
      paymentMethod: 'alipay',
      payUrl: result.payUrl,
      status: 'pending',
    };
  }
}
