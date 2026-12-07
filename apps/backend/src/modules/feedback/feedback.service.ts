import { Injectable } from '@nestjs/common'
import { PrismaService } from '../../common/prisma/prisma.service'
import { NotificationService } from '../notification/notification.service'
import { NotificationGateway } from '../notification/notification.gateway'
import { OperationLogService } from '../operation-log/operation-log.service'
import type { Prisma } from '@prisma/client'

@Injectable()
export class FeedbackService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly notificationService: NotificationService,
    private readonly gateway: NotificationGateway,
    private readonly operationLog: OperationLogService,
  ) {}

  async create(data: { userId: string; type: string; content: string; contact?: string }) {
    const feedback = await this.prisma.feedback.create({ data })
    this.operationLog.record({
      userId: data.userId,
      action: 'feedback.submit',
      summary: '提交反馈',
      targetType: 'feedback',
      targetId: feedback.id,
      meta: { type: data.type },
    })
    return feedback
  }

  /** 匿名反馈（无需登录），用邮箱作为联系方式 */
  async createAnonymous(data: { email: string; content: string }) {
    return this.prisma.feedback.create({
      data: {
        type: 'suggestion',
        content: data.content,
        contact: data.email,
      },
    })
  }

  /** TestFlight 内测申请：Apple ID（邮箱）写入 contact，便于后台筛选 */
  async createTestflightRequest(data: { appleId: string; note?: string }) {
    const appleId = data.appleId.trim().toLowerCase()
    if (!appleId || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(appleId)) {
      throw new Error('请填写有效的 Apple ID 邮箱')
    }
    const feedback = await this.prisma.feedback.create({
      data: {
        type: 'testflight',
        content: data.note?.trim() || '申请加入漫语町 iOS TestFlight 内测',
        contact: appleId,
      },
    })
    this.operationLog.record({
      action: 'feedback.testflight_apply',
      summary: '申请 TestFlight 内测',
      targetType: 'feedback',
      targetId: feedback.id,
      meta: { appleId },
    })
    return feedback
  }

  async findByUser(userId: string, page = 1, pageSize = 20) {
    const skip = (page - 1) * pageSize
    const [items, total] = await Promise.all([
      this.prisma.feedback.findMany({
        where: { userId },
        orderBy: { createdAt: 'desc' },
        skip,
        take: pageSize,
      }),
      this.prisma.feedback.count({ where: { userId } }),
    ])
    return { items, total, page, pageSize }
  }

  async countPending() {
    return this.prisma.feedback.count({ where: { status: 'pending' } })
  }

  async findAll(params: { status?: string; type?: string; isCritical?: boolean; page?: number; pageSize?: number }) {
    const { status, type, isCritical, page = 1, pageSize = 20 } = params
    const where: Prisma.FeedbackWhereInput = {}
    if (status) where.status = status as any
    if (type) where.type = type
    if (typeof isCritical === 'boolean') where.isCritical = isCritical
    const skip = (page - 1) * pageSize
    const [items, total] = await Promise.all([
      this.prisma.feedback.findMany({
        where,
        include: { user: { select: { id: true, name: true, email: true } } },
        orderBy: { createdAt: 'desc' },
        skip,
        take: pageSize,
      }),
      this.prisma.feedback.count({ where }),
    ])
    return { items, total, page, pageSize }
  }

  async updateStatus(id: string, status: string, adminNote?: string, isCritical?: boolean) {
    return this.prisma.feedback.update({
      where: { id },
      data: { status: status as any, adminNote, ...(typeof isCritical === 'boolean' ? { isCritical } : {}) },
    })
  }

  /** 管理员回复反馈，同时发送通知给用户（匿名反馈仅更新备注） */
  async reply(adminUserId: string, feedbackId: string, adminNote: string) {
    const feedback = await this.prisma.feedback.findUnique({ where: { id: feedbackId } })
    if (!feedback) throw new Error('反馈不存在')

    // 更新 adminNote（不自动改变状态，由管理员手动管理）
    await this.prisma.feedback.update({
      where: { id: feedbackId },
      data: { adminNote },
    })

    // 匿名反馈无 userId，不发送通知
    if (!feedback.userId) {
      return { success: true, notificationId: null }
    }

    // 创建定向通知（Markdown 格式：引用卡片 + 分隔线 + 回复）
    const notification = await this.prisma.notification.create({
      data: {
        title: '您的反馈已收到回复',
        content: [
          `> ${feedback.content}`,
          '',
          '---',
          '',
          adminNote,
        ].join('\n'),
        type: 'targeted',
        sentById: adminUserId,
        targets: {
          create: { userId: feedback.userId },
        },
      },
    })

    // WebSocket 实时推送
    this.gateway.pushNotification(notification.id, 'targeted', [feedback.userId])

    return { success: true, notificationId: notification.id }
  }
}
