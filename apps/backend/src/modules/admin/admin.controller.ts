import {
  Controller, Get, Patch, Post, Param, Body, Query, Req, ForbiddenException,
} from '@nestjs/common';
import type { Request } from 'express';
import { UpdateMembershipDto } from './dto/update-membership.dto';
import { AdminService } from './admin.service';
import { AdminStatsService } from './admin-stats.service';
import { PayService } from '../pay/pay.service';
import { PaginationDto } from '../../common/dto/pagination.dto';
import { UpdateUserRoleDto } from './dto/update-user-role.dto';
import { UpdateUserOtaTestDto } from './dto/update-user-ota-test.dto';
import { ListUsersDto } from './dto/list-users.dto';
import {
  ListUserLearningNotebookItemsDto,
  ListUserLearningNotebooksDto,
} from './dto/list-user-learning-notebooks.dto';
import { ListUserPracticeRecordsDto } from './dto/list-user-practice-records.dto';
import { requireAuthSession } from '../auth/session.util';
import { ListOperationLogsDto } from '../operation-log/dto/list-operation-logs.dto';

@Controller('admin')
export class AdminController {
  constructor(
    private readonly adminService: AdminService,
    private readonly adminStatsService: AdminStatsService,
    private readonly payService: PayService,
  ) {}

  private async requireAdmin(req: Request) {
    const session = await requireAuthSession(req);

    if ((session.user as any)?.role !== 'admin') {
      throw new ForbiddenException('需要管理员权限');
    }

    return session;
  }

  // ─── 用户管理 ──────────────────────────────────────────────

  @Get('users')
  async listUsers(@Req() req: Request, @Query() pagination: ListUsersDto) {
    await this.requireAdmin(req);
    return this.adminService.listUsers(pagination);
  }

  /** Must stay before users/:id so "online" is not captured as an id. */
  @Get('users/online')
  async listOnlineUsers(@Req() req: Request, @Query('limit') limit?: string) {
    await this.requireAdmin(req);
    return this.adminService.listOnlineUsers(limit ? Number(limit) : undefined);
  }

  @Get('users/:id')
  async getUserDetail(@Req() req: Request, @Param('id') id: string) {
    await this.requireAdmin(req);
    return this.adminService.getUserDetail(id);
  }

  @Get('users/:id/login-history')
  async getUserLoginHistory(
    @Req() req: Request,
    @Param('id') id: string,
    @Query() pagination: PaginationDto,
  ) {
    await this.requireAdmin(req);
    return this.adminService.getUserLoginHistory(id, pagination);
  }

  @Get('users/:id/sync-history')
  async getUserSyncHistory(
    @Req() req: Request,
    @Param('id') id: string,
    @Query() pagination: PaginationDto,
    @Query('direction') direction?: string,
  ) {
    await this.requireAdmin(req);
    return this.adminService.getUserSyncHistory(id, pagination, direction);
  }

  @Get('users/:id/practice-records')
  async getUserPracticeRecords(
    @Req() req: Request,
    @Param('id') id: string,
    @Query() query: ListUserPracticeRecordsDto,
  ) {
    await this.requireAdmin(req);
    return this.adminService.getUserPracticeRecords(id, query);
  }

  @Get('users/:id/topic-sessions/:sessionId')
  async getUserTopicSession(
    @Req() req: Request,
    @Param('id') id: string,
    @Param('sessionId') sessionId: string,
  ) {
    await this.requireAdmin(req);
    return this.adminService.getUserTopicSession(id, sessionId);
  }

  @Get('users/:id/practice-sessions/:sessionId')
  async getUserPracticeSession(
    @Req() req: Request,
    @Param('id') id: string,
    @Param('sessionId') sessionId: string,
  ) {
    await this.requireAdmin(req);
    return this.adminService.getUserPracticeSession(id, sessionId);
  }

  @Get('users/:id/learning-notebooks')
  async getUserLearningNotebooks(
    @Req() req: Request,
    @Param('id') id: string,
    @Query() query: ListUserLearningNotebooksDto,
  ) {
    await this.requireAdmin(req);
    return this.adminService.getUserLearningNotebooks(id, query);
  }

  @Get('users/:id/learning-notebooks/:notebookId/items')
  async getUserLearningNotebookItems(
    @Req() req: Request,
    @Param('id') id: string,
    @Param('notebookId') notebookId: string,
    @Query() query: ListUserLearningNotebookItemsDto,
  ) {
    await this.requireAdmin(req);
    return this.adminService.getUserLearningNotebookItems(id, notebookId, query);
  }

  // ─── 用户操作日志 ──────────────────────────────────────────

  @Get('operation-logs')
  async listOperationLogs(@Req() req: Request, @Query() query: ListOperationLogsDto) {
    await this.requireAdmin(req);
    return this.adminService.listOperationLogs(query);
  }

  @Get('users/:id/learning-overview')
  async getUserLearningOverview(
    @Req() req: Request,
    @Param('id') id: string,
    @Query('date') date?: string,
  ) {
    await this.requireAdmin(req);
    return this.adminService.getUserLearningOverview(id, date);
  }

  @Patch('users/:id/role')
  async updateUserRole(
    @Req() req: Request,
    @Param('id') id: string,
    @Body() dto: UpdateUserRoleDto,
  ) {
    const session = await this.requireAdmin(req);
    return this.adminService.updateUserRole(id, dto, session.user.id);
  }

  @Patch('users/:id/ota-test')
  async updateUserOtaTest(
    @Req() req: Request,
    @Param('id') id: string,
    @Body() dto: UpdateUserOtaTestDto,
  ) {
    await this.requireAdmin(req);
    return this.adminService.updateUserOtaTest(id, dto);
  }

  // ─── 会员管理 ──────────────────────────────────────────────

  @Get('members')
  async listMembers(@Req() req: Request, @Query() pagination: PaginationDto) {
    await this.requireAdmin(req);
    return this.adminService.listMembers(pagination);
  }

  @Get('members/:userId')
  async getMemberDetail(@Req() req: Request, @Param('userId') userId: string) {
    await this.requireAdmin(req);
    return this.adminService.getMemberDetail(userId);
  }

  @Patch('members/:userId')
  async updateMembership(@Req() req: Request, @Param('userId') userId: string, @Body() dto: UpdateMembershipDto) {
    await this.requireAdmin(req);
    return this.adminService.updateMembership(userId, dto);
  }

  @Post('members/:userId/cancel')
  async cancelMembership(@Req() req: Request, @Param('userId') userId: string) {
    await this.requireAdmin(req);
    return this.adminService.cancelMembership(userId);
  }

  // ─── 订单/账单管理 ──────────────────────────────────────────

  @Get('orders')
  async listOrders(
    @Req() req: Request,
    @Query() pagination: PaginationDto,
    @Query('status') status?: string,
  ) {
    await this.requireAdmin(req);
    return this.adminService.listOrders({ ...pagination, status });
  }

  @Get('orders/stats')
  async getOrderStats(@Req() req: Request) {
    await this.requireAdmin(req);
    return this.adminService.getOrderStats();
  }

  // ─── 数据看板 ──────────────────────────────────────────────

  @Get('stats/dashboard')
  async getDashboardStats(@Req() req: Request) {
    await this.requireAdmin(req);
    return this.adminStatsService.getDashboardStats();
  }

  @Get('stats/ai-usage')
  async getAiUsageStats(@Req() req: Request) {
    await this.requireAdmin(req);
    return this.adminService.getAiUsageStats();
  }

  // ─── 用户 AI 用量 ──────────────────────────────────────────

  @Get('users/:id/ai-usage')
  async getUserAiUsage(@Req() req: Request, @Param('id') id: string) {
    await this.requireAdmin(req);
    return this.adminService.getUserAiUsage(id);
  }

  // ─── RevenueCat 订阅查询 ──────────────────────────────────

  @Get('revenuecat/subscribers')
  async listRCSubscribers(
    @Req() req: Request,
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
  ) {
    await this.requireAdmin(req);
    return this.adminService.listRCSubscribers({
      page: page ? Number(page) : 1,
      pageSize: pageSize ? Number(pageSize) : 20,
    });
  }

  @Get('revenuecat/subscribers/:id')
  async getRCSubscriberDetail(@Req() req: Request, @Param('id') id: string) {
    await this.requireAdmin(req);
    return this.adminService.getRCSubscriberDetail(id);
  }

  // ─── 测试支付 ──────────────────────────────────────────────

  /** 测试支付：自动创建 1 元订单并模拟支付成功 */
  @Post('test-payment')
  async testPayment(@Req() req: Request) {
    const session = await this.requireAdmin(req);
    return this.payService.createTestOrder(session.user.id);
  }
}
