import { Body, Controller, ForbiddenException, Get, Param, Post, Query, Req } from '@nestjs/common'
import type { Request } from 'express'
import { requireAuthSession } from '../auth/session.util'
import { ContentIssueService } from './content-issue.service'
import { CreateContentIssueDto } from './dto/create-content-issue.dto'

@Controller()
export class ContentIssueController {
  constructor(private readonly contentIssueService: ContentIssueService) {}

  /** 用户提交内容纠错：核实 → 立即修复 → 返回 action 供前端解卡 */
  @Post('content-issues')
  async create(@Req() req: Request, @Body() body: CreateContentIssueDto) {
    const session = await requireAuthSession(req)
    return this.contentIssueService.createAndResolve(session.user.id, body)
  }

  /** 当前用户已提交的纠错指纹，用于前端锁定报错入口、避免重复提交 */
  @Get('content-issues/mine')
  async mine(
    @Req() req: Request,
    @Query('topicId') topicId?: string,
    @Query('surface') surface?: string,
  ) {
    const session = await requireAuthSession(req)
    return this.contentIssueService.listMyReportKeys(session.user.id, { topicId, surface })
  }

  @Get('admin/content-issues')
  async list(
    @Req() req: Request,
    @Query('status') status?: string,
    @Query('surface') surface?: string,
    @Query('issueType') issueType?: string,
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
  ) {
    const session = await requireAuthSession(req)
    if ((session.user as any)?.role !== 'admin') throw new ForbiddenException('仅管理员可查看内容纠错')
    return this.contentIssueService.findAll({
      status,
      surface,
      issueType,
      page: Number(page) || 1,
      pageSize: Number(pageSize) || 20,
    })
  }

  @Get('admin/content-issues/:id')
  async detail(@Req() req: Request, @Param('id') id: string) {
    const session = await requireAuthSession(req)
    if ((session.user as any)?.role !== 'admin') throw new ForbiddenException('仅管理员可查看内容纠错')
    return this.contentIssueService.findOne(id)
  }

  @Post('admin/content-issues/:id/regenerate')
  async regenerate(@Req() req: Request, @Param('id') id: string) {
    const session = await requireAuthSession(req)
    if ((session.user as any)?.role !== 'admin') throw new ForbiddenException('仅管理员可重新生成')
    return this.contentIssueService.adminRegenerate(session.user.id, id)
  }

  @Post('admin/content-issues/:id/reject')
  async reject(
    @Req() req: Request,
    @Param('id') id: string,
    @Body() body?: { reason?: string },
  ) {
    const session = await requireAuthSession(req)
    if ((session.user as any)?.role !== 'admin') throw new ForbiddenException('仅管理员可驳回')
    return this.contentIssueService.adminReject(session.user.id, id, body?.reason)
  }
}
