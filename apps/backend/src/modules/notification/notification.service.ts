import { BadRequestException, Injectable, Logger, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { generateText } from 'ai';
import { z } from 'zod';
import { PrismaService } from '../../common/prisma/prisma.service';
import { LlmProviderFactory } from '../../common/llm/llm-provider.factory';
import { AiModelService } from '../ai-model/ai-model.service';
import {
  NOTIFICATION_AI_SYSTEM_PROMPT,
  buildNotificationAiPrompt,
} from './notification-ai.prompt';
import { AiWriteNotificationDto } from './dto/ai-write-notification.dto';
import { PaginationDto, toPageResult } from '../../common/dto/pagination.dto';
import { CreateNotificationDto } from './dto/create-notification.dto';
import { UpdateNotificationDto } from './dto/update-notification.dto';
import { QueryNotificationDto } from './dto/query-notification.dto';
import { NotificationGateway } from './notification.gateway';
import { FileAssetsService } from '../file-assets/file-assets.service';
import { FileAssetGroup } from '@prisma/client';

@Injectable()
export class NotificationService {
  private readonly logger = new Logger(NotificationService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly gateway: NotificationGateway,
    private readonly fileAssets: FileAssetsService,
    private readonly aiModel: AiModelService,
    private readonly llmFactory: LlmProviderFactory,
  ) {}

  /** AI 通知草稿输出结构 */
  private notificationDraftSchema = z.object({
    title: z.string().min(1),
    content: z.string().min(1),
  });

  private extractJsonObject(text: string): unknown {
    const cleaned = text.replace(/```json\n?/gi, '').replace(/```\n?/g, '').trim();
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start < 0 || end <= start) return null;
    try {
      return JSON.parse(cleaned.slice(start, end + 1));
    } catch {
      return null;
    }
  }

  /** 管理员：AI 撰写通知草稿（使用后台启用的 LLM 配置） */
  async aiWriteNotification(dto: AiWriteNotificationDto) {
    const config = await this.aiModel.getLlmConfig();
    if (!config.apiKey) {
      throw new ServiceUnavailableException('未配置 LLM API Key，请先在「大模型配置」中设置');
    }

    try {
      // deepseek-v4-flash 等模型不支持 generateObject 的 json_schema response_format，
      // 与其他管理端 AI 一样走 generateText + JSON 解析。
      const model = this.llmFactory.create(config, { thinking: 'disabled' });
      const { text } = await generateText({
        model,
        system: NOTIFICATION_AI_SYSTEM_PROMPT,
        prompt: buildNotificationAiPrompt({
          scene: dto.type,
          details: dto.details,
          isSpecial: dto.isSpecial,
        }),
        temperature: 0.85,
        maxOutputTokens: 1200,
      });

      const parsed = this.notificationDraftSchema.safeParse(this.extractJsonObject(text));
      if (!parsed.success) {
        throw new Error(`模型返回无法解析为通知草稿: ${text.slice(0, 200)}`);
      }

      return {
        title: parsed.data.title.trim(),
        content: parsed.data.content.trim(),
      };
    } catch (error) {
      this.logger.error(
        `AI 撰写通知失败 provider=${config.provider} model=${config.model}: ${
          error instanceof Error ? error.message : String(error)
        }`,
        error instanceof Error ? error.stack : undefined,
      );
      throw new ServiceUnavailableException('AI 生成失败，请稍后重试');
    }
  }

  /** 管理员：创建并发送通知 */
  async createNotification(adminUserId: string, dto: CreateNotificationDto) {
    const targetUserIds = [...new Set(dto.targetUserIds ?? [])];
    if (dto.type === 'targeted' && targetUserIds.length === 0) {
      throw new BadRequestException('Targeted notifications require at least one target user');
    }

    // 创建通知本体
    const notification = await this.prisma.notification.create({
      data: {
        title: dto.title,
        content: dto.content,
        type: dto.type,
        isSpecial: dto.isSpecial ?? false,
        imageUrl: dto.imageUrl ?? null,
        sentById: adminUserId,
        ...(dto.type === 'targeted'
          ? {
              targets: {
                createMany: {
                  data: targetUserIds.map((userId) => ({ userId })),
                },
              },
            }
          : {}),
      },
    });

    // WebSocket 实时推送
    this.gateway.pushNotification(notification.id, dto.type, targetUserIds);

    return notification;
  }

  /** 系统事件：给单个用户发送站内通知 */
  async createSystemTargetedNotification(
    senderUserId: string,
    targetUserId: string,
    title: string,
    content: string,
    actionUrl?: string,
  ) {
    const notification = await this.prisma.notification.create({
      data: {
        title,
        content: actionUrl ? `${content}\n\n[打开对应话题](${actionUrl})` : content,
        type: 'targeted',
        sentById: senderUserId,
        targets: {
          create: { userId: targetUserId },
        },
      },
    });

    this.gateway.pushNotification(notification.id, 'targeted', [targetUserId]);

    return notification;
  }

  /** 用户：获取我的通知列表（含已读状态） */
  async getUserNotifications(userId: string, query: QueryNotificationDto) {
    const { page = 1, pageSize = 20, isRead } = query;
    const skip = (page - 1) * pageSize;

    const baseWhere = `(n.type = 'broadcast'
       OR n.id IN (SELECT "notificationId" FROM notification_target WHERE "userId" = $1))`;

    let isReadClause = '';
    if (isRead === true) {
      isReadClause = `AND nr."readAt" IS NOT NULL`;
    } else if (isRead === false) {
      isReadClause = `AND nr."readAt" IS NULL`;
    }

    const notifications = (await this.prisma.$queryRawUnsafe(
      `SELECT n.*,
              nr."readAt" IS NOT NULL AS "isRead",
              nr."readAt"
       FROM notification n
       LEFT JOIN notification_read nr
         ON nr."notificationId" = n.id AND nr."userId" = $1
       WHERE ${baseWhere} ${isReadClause}
       ORDER BY n."createdAt" DESC
       LIMIT $2 OFFSET $3`,
      userId,
      pageSize,
      skip,
    )) as Array<{
      id: string; title: string; content: string; type: string;
      sentById: string; createdAt: Date; updatedAt: Date;
      isRead: boolean; readAt: Date | null;
    }>;

    const countResult = (await this.prisma.$queryRawUnsafe(
      `SELECT COUNT(*) as count
       FROM notification n
       LEFT JOIN notification_read nr
         ON nr."notificationId" = n.id AND nr."userId" = $1
       WHERE ${baseWhere} ${isReadClause}`,
      userId,
    )) as Array<{ count: bigint }>;

    return toPageResult(
      notifications.map((n) => ({
        id: n.id,
        title: n.title,
        content: n.content,
        type: n.type,
        imageUrl: (n as any).imageUrl ?? undefined,
        isSpecial: Boolean((n as any).isSpecial),
        sentById: n.sentById,
        createdAt: n.createdAt,
        updatedAt: n.updatedAt,
        isRead: n.isRead,
        readAt: n.readAt,
      })),
      Number(countResult[0]?.count ?? 0),
      query,
    );
  }

  /** 用户：标记通知为已读 */
  async markAsRead(userId: string, notificationId: string) {
    const notification = await this.prisma.notification.findFirst({
      where: {
        id: notificationId,
        OR: [
          { type: 'broadcast' },
          { targets: { some: { userId } } },
        ],
      },
      select: { id: true },
    });
    if (!notification) throw new NotFoundException('Notification not found');

    await this.prisma.notificationRead.upsert({
      where: {
        notificationId_userId: { notificationId, userId },
      },
      create: { notificationId, userId },
      update: {},
    });
  }

  /** 用户：批量标记已读 */
  async markAllAsRead(userId: string) {
    // 获取用户所有未读通知
    const unreadNotifications = (await this.prisma.$queryRawUnsafe(
      `SELECT n.id
       FROM notification n
       LEFT JOIN notification_read nr
         ON nr."notificationId" = n.id AND nr."userId" = $1
       WHERE nr.id IS NULL
         AND (n.type = 'broadcast'
              OR n.id IN (SELECT "notificationId" FROM notification_target WHERE "userId" = $1))`,
      userId,
    )) as Array<{ id: string }>;

    if (unreadNotifications.length === 0) return;

    await this.prisma.notificationRead.createMany({
      data: unreadNotifications.map((n) => ({
        notificationId: n.id,
        userId,
      })),
      skipDuplicates: true,
    });
  }

  /** 用户：获取未读数量 */
  async getUnreadCount(userId: string): Promise<number> {
    const result = (await this.prisma.$queryRawUnsafe(
      `SELECT COUNT(*) as count
       FROM notification n
       LEFT JOIN notification_read nr
         ON nr."notificationId" = n.id AND nr."userId" = $1
       WHERE nr.id IS NULL
         AND (n.type = 'broadcast'
              OR n.id IN (SELECT "notificationId" FROM notification_target WHERE "userId" = $1))`,
      userId,
    )) as Array<{ count: bigint }>;

    return Number(result[0]?.count ?? 0);
  }

  /** 管理员：获取所有通知列表（含已读统计，可按用户过滤） */
  async listAllNotifications(pagination: PaginationDto, keyword?: string, userId?: string) {
    const { page = 1, pageSize = 20 } = pagination;
    const skip = (page - 1) * pageSize;

    // 构建基础条件
    const conditions: Record<string, unknown>[] = [];

    if (keyword) {
      conditions.push({
        OR: [
          { title: { contains: keyword, mode: 'insensitive' as const } },
          { content: { contains: keyword, mode: 'insensitive' as const } },
        ],
      });
    }

    // 按用户过滤：查出该用户能收到的所有通知（广播 + 定向到该用户的）
    if (userId) {
      conditions.push({
        OR: [
          { type: 'broadcast' },
          { targets: { some: { userId } } },
        ],
      });
    }

    const where = conditions.length > 0
      ? (conditions.length === 1 ? conditions[0] : { AND: conditions })
      : {};

    const [list, total] = await this.prisma.$transaction([
      this.prisma.notification.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip,
        take: pageSize,
        include: {
          sentBy: { select: { id: true, name: true, email: true } },
          targets: {
            select: {
              user: { select: { id: true, name: true, email: true } },
            },
            take: 10,
          },
          _count: { select: { reads: true, targets: true } },
        },
      }),
      this.prisma.notification.count({ where }),
    ]);

    return toPageResult(list, total, pagination);
  }

  /** 管理员：搜索用户（用于指定通知目标） */
  async searchUsers(keyword: string) {
    if (!keyword || keyword.length < 1) return [];
    const users = await this.prisma.user.findMany({
      where: {
        OR: [
          { email: { contains: keyword, mode: 'insensitive' } },
          { name: { contains: keyword, mode: 'insensitive' } },
          { username: { contains: keyword, mode: 'insensitive' } },
        ],
      },
      select: { id: true, email: true, name: true, username: true, image: true },
      take: 20,
    });
    const avatarMap = await this.fileAssets.getCurrentAvatarUrlMap(users.map((u) => u.id));
    return users.map((u) => ({
      ...u,
      image: avatarMap.get(u.id) ?? u.image,
    }));
  }

  /** 管理员：上传通知内嵌图片（返回 7 天有效签名 URL） */
  async uploadNotificationImage(file: Express.Multer.File) {
    const asset = await this.fileAssets.createAssetFromBuffer({
      buffer: file.buffer,
      filename: file.originalname,
      mimeType: file.mimetype,
      group: FileAssetGroup.notification,
    });
    const { url } = await this.fileAssets.getAssetLongLivedUrl(asset.id);
    return { url, assetId: asset.id };
  }

  /** 管理员：列出通知图片库 */
  async listNotificationImages(page = 1, pageSize = 20) {
    return this.fileAssets.listByGroup(FileAssetGroup.notification, { page, pageSize });
  }

  /** 管理员：获取通知详情 */
  async getNotificationById(id: string) {
    const n = await this.prisma.notification.findUnique({
      where: { id },
      include: {
        sentBy: { select: { id: true, name: true, email: true } },
        targets: {
          select: {
            user: { select: { id: true, email: true, name: true, username: true, image: true } },
          },
        },
        _count: { select: { reads: true, targets: true } },
      },
    });
    if (!n) throw new NotFoundException('通知不存在');
    const avatarMap = await this.fileAssets.getCurrentAvatarUrlMap(n.targets.map((t) => t.user.id));
    return {
      ...n,
      targets: n.targets.map((t) => ({
        ...t,
        user: {
          ...t.user,
          image: avatarMap.get(t.user.id) ?? t.user.image,
        },
      })),
    };
  }

  /** 管理员：更新通知 */
  async updateNotification(id: string, dto: UpdateNotificationDto) {
    const existing = await this.prisma.notification.findUnique({
      where: { id },
      include: { targets: { select: { userId: true } } },
    });
    if (!existing) throw new NotFoundException('通知不存在');
    const type = dto.type ?? existing.type;
    const targetUserIds = dto.targetUserIds
      ? [...new Set(dto.targetUserIds)]
      : existing.targets.map((target) => target.userId);
    if (type === 'targeted' && targetUserIds.length === 0) {
      throw new BadRequestException('Targeted notifications require at least one target user');
    }

    return this.prisma.notification.update({
      where: { id },
      data: {
        ...(dto.title !== undefined ? { title: dto.title } : {}),
        ...(dto.content !== undefined ? { content: dto.content } : {}),
        ...(dto.type !== undefined ? { type: dto.type } : {}),
        ...(dto.isSpecial !== undefined ? { isSpecial: dto.isSpecial } : {}),
        ...(dto.imageUrl !== undefined ? { imageUrl: dto.imageUrl } : {}),
        targets: {
          deleteMany: {},
          ...(type === 'targeted'
            ? {
                createMany: {
                  data: targetUserIds.map((userId) => ({ userId })),
                },
              }
            : {}),
        },
      },
    });
  }

  /** Only the latest visible special notification is eligible for a home popup. */
  async getUnreadSpecialNotifications(userId: string) {
    const notifications = await this.prisma.notification.findMany({
      where: {
        isSpecial: true,
        AND: [
          {
            OR: [
              { type: 'broadcast' },
              { targets: { some: { userId } } },
            ],
          },
        ],
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 1,
      select: { id: true, title: true, content: true, imageUrl: true, createdAt: true,
        reads: { where: { userId }, select: { userId: true }, take: 1 },
      },
    });

    return notifications.filter(item => item.reads.length === 0).map(({ reads, ...item }) => item);
  }

  /** 管理员：删除通知 */
  async deleteNotification(id: string) {
    const existing = await this.prisma.notification.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('通知不存在');
    await this.prisma.notification.delete({ where: { id } });
    return { success: true };
  }

  /** 管理员：获取通知统计 */
  async getNotificationStats() {
    const [total, broadcast, targeted, totalReads] = await this.prisma.$transaction([
      this.prisma.notification.count(),
      this.prisma.notification.count({ where: { type: 'broadcast' } }),
      this.prisma.notification.count({ where: { type: 'targeted' } }),
      this.prisma.notificationRead.count(),
    ]);
    return { total, broadcast, targeted, totalReads };
  }
}
