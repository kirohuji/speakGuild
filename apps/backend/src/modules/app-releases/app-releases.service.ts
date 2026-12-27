import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { FileAssetGroup, Prisma } from '@prisma/client';
import { PrismaService } from '../../common/prisma/prisma.service';
import { FileAssetsService } from '../file-assets/file-assets.service';
import {
  APP_RELEASE_PLATFORMS,
  type AppReleasePlatform,
  type CreateAppReleaseDto,
  type UpdateAppReleaseDto,
} from './dto/app-release.dto';

const assetSelect = {
  id: true,
  filename: true,
  size: true,
  mimeType: true,
  group: true,
} satisfies Prisma.FileAssetSelect;

@Injectable()
export class AppReleasesService {
  private readonly logger = new Logger(AppReleasesService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly fileAssets: FileAssetsService,
  ) {}

  async list(params: { page?: number; pageSize?: number; platform?: string }) {
    const page = Math.max(1, params.page || 1);
    const pageSize = Math.min(100, Math.max(1, params.pageSize || 20));
    const where: Prisma.AppReleaseWhereInput = params.platform
      ? { platform: this.assertPlatform(params.platform) }
      : {};
    const [items, total] = await Promise.all([
      this.prisma.appRelease.findMany({
        where,
        include: { asset: { select: assetSelect } },
        orderBy: [{ enabled: 'desc' }, { createdAt: 'desc' }],
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.appRelease.count({ where }),
    ]);
    return { items, total, page, pageSize };
  }

  async create(dto: CreateAppReleaseDto) {
    await this.assertReleaseAsset(dto.assetId, dto.platform);
    await this.fileAssets.prepareServerDownloadByAssetId(dto.assetId);
    await this.assertAndroidVersionCode(dto.platform, dto.versionCode);

    return this.prisma.$transaction(async (tx) => {
      if (dto.enabled) {
        await tx.appRelease.updateMany({
          where: { platform: dto.platform, enabled: true },
          data: { enabled: false },
        });
      }
      return tx.appRelease.create({
        data: {
          platform: dto.platform,
          version: dto.version,
          versionCode: dto.platform === 'android' ? dto.versionCode : null,
          assetId: dto.assetId,
          enabled: dto.enabled ?? false,
          releaseNotes: dto.releaseNotes?.trim() || null,
        },
        include: { asset: { select: assetSelect } },
      });
    });
  }

  async update(id: string, dto: UpdateAppReleaseDto) {
    const current = await this.getOrThrow(id);
    if (dto.assetId) {
      await this.assertReleaseAsset(dto.assetId, current.platform as AppReleasePlatform);
      await this.fileAssets.prepareServerDownloadByAssetId(dto.assetId);
    }
    if (dto.versionCode !== undefined && dto.versionCode !== current.versionCode) {
      await this.assertAndroidVersionCode(
        current.platform as AppReleasePlatform,
        dto.versionCode,
        id,
      );
    }

    if (dto.enabled === true) {
      await this.fileAssets.prepareServerDownloadByAssetId(dto.assetId || current.assetId);
    }

    return this.prisma.$transaction(async (tx) => {
      if (dto.enabled === true) {
        await tx.appRelease.updateMany({
          where: { platform: current.platform, enabled: true, id: { not: id } },
          data: { enabled: false },
        });
      }
      return tx.appRelease.update({
        where: { id },
        data: {
          ...(dto.assetId !== undefined ? { assetId: dto.assetId } : {}),
          ...(dto.versionCode !== undefined ? { versionCode: dto.versionCode } : {}),
          ...(dto.enabled !== undefined ? { enabled: dto.enabled } : {}),
          ...(dto.releaseNotes !== undefined
            ? { releaseNotes: dto.releaseNotes.trim() || null }
            : {}),
        },
        include: { asset: { select: assetSelect } },
      });
    });
  }

  async toggle(id: string) {
    const current = await this.getOrThrow(id);
    return this.update(id, { enabled: !current.enabled });
  }

  async remove(id: string) {
    await this.getOrThrow(id);
    return this.prisma.appRelease.delete({ where: { id } });
  }

  async latest() {
    const releases = await this.prisma.appRelease.findMany({
      where: { enabled: true },
      include: { asset: { select: assetSelect } },
      orderBy: { platform: 'asc' },
    });
    return {
      items: releases.map((release) => ({
        platform: release.platform,
        version: release.version,
        versionCode: release.versionCode,
        releaseNotes: release.releaseNotes,
        filename: release.asset.filename,
        size: release.asset.size,
        downloadUrl: `/api/v1/manyu/app-releases/${release.platform}/download`,
      })),
    };
  }

  async stats(id: string) {
    const { downloadRequests, completedDownloads } = await this.getOrThrow(id);
    return { downloadRequests, completedDownloads };
  }

  async openDownload(platformValue: string, track: boolean) {
    const platform = this.assertPlatform(platformValue);
    const release = await this.prisma.appRelease.findFirst({
      where: { platform, enabled: true },
      select: { id: true, assetId: true },
    });
    if (!release) throw new NotFoundException('该平台暂无可下载的安装包');
    if (track) {
      await this.prisma.$executeRaw`
        UPDATE "app_release" SET "downloadRequests" = "downloadRequests" + 1
        WHERE "id" = ${release.id}
      `.catch(() => this.logger.warn('Failed to record app release download request'));
    }
    const file = await this.fileAssets.openAttachmentDownloadByAssetId(release.assetId);
    return { ...file, releaseId: release.id };
  }

  async recordCompletedDownload(id: string) {
    await this.prisma.$executeRaw`
      UPDATE "app_release" SET "completedDownloads" = "completedDownloads" + 1
      WHERE "id" = ${id}
    `.catch(() => this.logger.warn('Failed to record completed app release download'));
  }

  private async getOrThrow(id: string) {
    const release = await this.prisma.appRelease.findUnique({ where: { id } });
    if (!release) throw new NotFoundException('安装包发布记录不存在');
    return release;
  }

  private assertPlatform(value: string): AppReleasePlatform {
    if (!APP_RELEASE_PLATFORMS.includes(value as AppReleasePlatform)) {
      throw new BadRequestException('不支持的安装包平台');
    }
    return value as AppReleasePlatform;
  }

  private async assertReleaseAsset(assetId: string, platform: AppReleasePlatform) {
    const asset = await this.prisma.fileAsset.findUnique({ where: { id: assetId } });
    if (!asset) throw new BadRequestException('文件资产不存在');
    if (asset.group !== FileAssetGroup.app_release) {
      throw new BadRequestException('安装包必须上传到 app_release 文件分组');
    }
    const extension = asset.filename.split('.').pop()?.toLowerCase();
    const expected = platform === 'android' ? ['apk'] : platform === 'windows' ? ['exe'] : ['dmg'];
    if (!extension || !expected.includes(extension)) {
      throw new BadRequestException(`文件类型与 ${platform} 平台不匹配`);
    }
  }

  private async assertAndroidVersionCode(
    platform: AppReleasePlatform,
    versionCode?: number,
    excludeId?: string,
  ) {
    if (platform !== 'android') {
      if (versionCode !== undefined) throw new BadRequestException('versionCode 仅用于 Android');
      return;
    }
    if (!versionCode) throw new BadRequestException('Android 安装包必须填写 versionCode');
    const latest = await this.prisma.appRelease.findFirst({
      where: { platform: 'android', ...(excludeId ? { id: { not: excludeId } } : {}) },
      orderBy: { versionCode: 'desc' },
      select: { versionCode: true },
    });
    if (latest?.versionCode && versionCode <= latest.versionCode) {
      throw new BadRequestException(`versionCode 必须大于当前最大值 ${latest.versionCode}`);
    }
  }
}
