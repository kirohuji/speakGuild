import { Body, Controller, Delete, Get, Param, Patch, Post, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { PaginationDto } from '../../common/dto/pagination.dto';
import { requireAdmin } from '../auth/admin.util';
import { AppReleasesService } from './app-releases.service';
import { CreateAppReleaseDto, UpdateAppReleaseDto } from './dto/app-release.dto';

@Controller('admin/app-releases')
export class AppReleasesAdminController {
  constructor(private readonly releases: AppReleasesService) {}

  @Get()
  async list(
    @Req() req: Request,
    @Query() pagination: PaginationDto,
    @Query('platform') platform?: string,
  ) {
    await requireAdmin(req);
    return this.releases.list({ page: pagination.page, pageSize: pagination.pageSize, platform });
  }

  @Post()
  async create(@Req() req: Request, @Body() dto: CreateAppReleaseDto) {
    await requireAdmin(req);
    return this.releases.create(dto);
  }

  @Get(':id/stats')
  async stats(@Req() req: Request, @Param('id') id: string) {
    await requireAdmin(req);
    return this.releases.stats(id);
  }

  @Patch(':id')
  async update(@Req() req: Request, @Param('id') id: string, @Body() dto: UpdateAppReleaseDto) {
    await requireAdmin(req);
    return this.releases.update(id, dto);
  }

  @Post(':id/toggle')
  async toggle(@Req() req: Request, @Param('id') id: string) {
    await requireAdmin(req);
    return this.releases.toggle(id);
  }

  @Delete(':id')
  async remove(@Req() req: Request, @Param('id') id: string) {
    await requireAdmin(req);
    return this.releases.remove(id);
  }
}
