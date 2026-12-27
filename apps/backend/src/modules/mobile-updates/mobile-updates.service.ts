import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../common/prisma/prisma.service';
import { FileAssetsService } from '../file-assets/file-assets.service';
import type { CreateMobileBundleDto, UpdateMobileBundleDto } from './dto/mobile-bundle.dto';

type SemverParts = { major: number; minor: number; patch: number };
type BundleLike = {
  version: string;
  releaseLine?: string | null;
  notifyPolicy?: string | null;
};

@Injectable()
export class MobileUpdatesService {
  private readonly logger = new Logger(MobileUpdatesService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly fileAssets: FileAssetsService,
  ) {}

  async checkUpdate(params: {
    platform: string;
    deviceId?: string;
    userId?: string;
    nativeVersion?: string;
    nativeBuild?: string;
    currentBundleVersion?: string;
    isBuiltin?: boolean;
    channel?: string;
    deviceModel?: string;
    deviceName?: string;
    manufacturer?: string;
    operatingSystem?: string;
    osVersion?: string;
    ipAddress?: string;
  }) {
    const {
      platform,
      nativeVersion,
      currentBundleVersion,
      isBuiltin,
      channel = 'production',
      userId,
    } = params;

    const current = currentBundleVersion ? this.parseVersion(currentBundleVersion) : null;
    const tester = userId
      ? await this.prisma.mobileOtaTester.findUnique({ where: { userId } })
      : null;

    // 记录用户最近一次检查时的版本信息（所有用户都记录，方便管理端查看）
    if (userId) {
      let lastReportedBundleId: string | null = null;
      if (isBuiltin === false && currentBundleVersion) {
        const matches = await this.prisma.mobileBundle.findMany({
          where: { platform, version: currentBundleVersion },
          select: { id: true },
          take: 2,
        }).catch(() => []);
        // The reported version does not identify the channel of the running bundle.
        if (matches.length === 1) lastReportedBundleId = matches[0].id;
      }
      await this.prisma.mobileOtaTester.upsert({
        where: { userId },
        create: {
          userId,
          enabled: tester?.enabled ?? false,
          channel: tester?.channel ?? 'production',
          lastPlatform: platform || null,
          lastDeviceModel: params.deviceModel || null,
          lastDeviceName: params.deviceName || null,
          lastManufacturer: params.manufacturer || null,
          lastOperatingSystem: params.operatingSystem || null,
          lastOsVersion: params.osVersion || null,
          lastIpAddress: params.ipAddress || null,
          lastNativeBuild: params.nativeBuild || null,
          lastBundleVersion: currentBundleVersion || null,
          lastNativeVersion: params.nativeVersion || null,
          lastReportedBundleId,
          lastCheckAt: new Date(),
        },
        update: {
          lastPlatform: platform || null,
          lastDeviceModel: params.deviceModel || null,
          lastDeviceName: params.deviceName || null,
          lastManufacturer: params.manufacturer || null,
          lastOperatingSystem: params.operatingSystem || null,
          lastOsVersion: params.osVersion || null,
          lastIpAddress: params.ipAddress || null,
          lastNativeBuild: params.nativeBuild || null,
          lastBundleVersion: currentBundleVersion || null,
          lastNativeVersion: params.nativeVersion || null,
          lastReportedBundleId,
          lastCheckAt: new Date(),
        },
      }).catch(() => { /* 静默失败，不影响 check 主流程 */ })

      const latestLogin = await this.prisma.userLoginLog.findFirst({
        where: { userId },
        orderBy: { loginAt: 'desc' },
        select: { id: true },
      }).catch(() => null);
      if (latestLogin) {
        await this.prisma.userLoginLog.update({
          where: { id: latestLogin.id },
          data: {
            deviceId: params.deviceId || null,
            platform: platform || null,
            deviceModel: params.deviceModel || null,
            deviceName: params.deviceName || null,
            manufacturer: params.manufacturer || null,
            operatingSystem: params.operatingSystem || null,
            osVersion: params.osVersion || null,
            ipAddress: params.ipAddress || undefined,
            nativeBuild: params.nativeBuild || null,
            nativeVersion: params.nativeVersion || null,
            bundleVersion: currentBundleVersion || null,
            deviceReportedAt: new Date(),
          },
        }).catch(() => { /* 设备信息补全失败不影响 OTA 检查 */ });
      }
    }

    // 内测用户使用 tester 表里指定的 channel，否则用客户端传来的 channel（默认 production）
    const effectiveChannel = (tester?.enabled && tester.channel) ? tester.channel : channel;

    const bundles = await this.prisma.mobileBundle.findMany({
      where: {
        platform,
        channel: effectiveChannel,
        enabled: true,
      },
    });

    if (bundles.length === 0) {
      return this.buildNoUpdateResponse({
        platform,
        channel: effectiveChannel,
        nativeVersion,
        currentBundleVersion,
        isBuiltin,
      });
    }

    bundles.sort((a, b) => this.compareVersions(b.version, a.version));

    const candidate = bundles.find((bundle) => {
      const next = this.parseVersion(bundle.version);
      if (!next) return false;

      if (tester?.enabled) {
        if (tester?.targetVersion && bundle.version !== tester.targetVersion) {
          return false;
        }
        if (tester?.targetReleaseLine && this.getReleaseLine(bundle) !== tester.targetReleaseLine) {
          return false;
        }
      }

      if (currentBundleVersion) {
        if (this.compareVersions(bundle.version, currentBundleVersion) <= 0) {
          return false;
        }

        if (current && next.major !== current.major && !bundle.allowMajorUpgrade) {
          return false;
        }
      }

      if (bundle.minNativeVersion && nativeVersion) {
        if (this.compareVersions(nativeVersion, bundle.minNativeVersion) < 0) {
          return false;
        }
      }

      return true;
    });

    if (!candidate) {
      return this.buildNoUpdateResponse({
        platform,
        channel: effectiveChannel,
        nativeVersion,
        currentBundleVersion,
        isBuiltin,
      });
    }

    if (!candidate.isMandatory) {
      if (candidate.rolloutPercent < 100 && params.deviceId) {
        const hash = this.hashDeviceId(params.deviceId);
        if (hash % 100 >= candidate.rolloutPercent) {
          return this.buildNoUpdateResponse({
            platform,
            channel: effectiveChannel,
            nativeVersion,
            currentBundleVersion,
            isBuiltin,
          });
        }
      }
    }

    const { url } = await this.fileAssets.getPrivateUrlByAssetId(candidate.assetId);
    await this.prisma.$executeRaw`
      UPDATE "mobile_bundle" SET "offerCount" = "offerCount" + 1
      WHERE "id" = ${candidate.id}
    `.catch(() => this.logger.warn('Failed to record mobile bundle offer'));

    return {
      version: candidate.version,
      url,
      checksum: candidate.checksum,
      isMandatory: candidate.isMandatory,
      shouldNotify: this.shouldNotify(candidate, currentBundleVersion),
      releaseLine: this.getReleaseLine(candidate),
      notifyPolicy: candidate.notifyPolicy,
      channel: candidate.channel,
    };
  }

  async listBundles(params: {
    page?: number;
    pageSize?: number;
    platform?: string;
    channel?: string;
  }) {
    const { page = 1, pageSize = 20, platform, channel } = params;

    const where: any = {};
    if (platform) where.platform = platform;
    if (channel) where.channel = channel;

    const [items, total] = await Promise.all([
      this.prisma.mobileBundle.findMany({
        where,
        include: { asset: { select: { id: true, filename: true, cosKey: true, size: true, mimeType: true } } },
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.mobileBundle.count({ where }),
    ]);

    return { items, total, page, pageSize };
  }

  async getBundle(id: string) {
    return this.prisma.mobileBundle.findUnique({
      where: { id },
      include: { asset: { select: { id: true, filename: true, cosKey: true, size: true, mimeType: true } } },
    });
  }

  async stats(id: string) {
    const bundle = await this.prisma.mobileBundle.findUnique({
      where: { id },
      select: { offerCount: true },
    });
    if (!bundle) throw new NotFoundException('热更新包不存在');

    const recentUsers = await this.prisma.mobileOtaTester.count({
      where: {
        lastReportedBundleId: id,
        lastCheckAt: { gte: new Date(Date.now() - 7 * 24 * 60 * 60 * 1000) },
      },
    });
    return { offerCount: bundle.offerCount, recentUsers };
  }

  async createBundle(dto: CreateMobileBundleDto) {
    return this.prisma.mobileBundle.create({
      data: this.normalizeBundleInput(dto),
    });
  }

  async updateBundle(id: string, dto: UpdateMobileBundleDto) {
    return this.prisma.mobileBundle.update({
      where: { id },
      data: this.normalizeBundleInput(dto),
    });
  }

  async deleteBundle(id: string) {
    return this.prisma.mobileBundle.delete({ where: { id } });
  }

  async toggleBundle(id: string) {
    const bundle = await this.prisma.mobileBundle.findUnique({ where: { id } });
    if (!bundle) return null;
    return this.prisma.mobileBundle.update({
      where: { id },
      data: { enabled: !bundle.enabled },
    });
  }

  private async buildNoUpdateResponse(params: {
    platform: string;
    channel: string;
    nativeVersion?: string;
    currentBundleVersion?: string;
    isBuiltin?: boolean;
  }): Promise<{ message: string; rollbackToBuiltin?: boolean }> {
    const { platform, channel, nativeVersion, currentBundleVersion, isBuiltin } = params;
    const hasOtaVersion = Boolean(currentBundleVersion) && currentBundleVersion !== 'builtin';
    // Old clients omit `isBuiltin`: only treat them as running an OTA when we
    // can safely compare against a non-empty `nativeVersion`.
    const runningOta = isBuiltin === false
      ? hasOtaVersion
      : isBuiltin === undefined
        && hasOtaVersion
        && Boolean(nativeVersion)
        && currentBundleVersion !== nativeVersion;

    if (!runningOta || !currentBundleVersion) {
      return { message: 'No update available' };
    }

    const currentRecord = await this.prisma.mobileBundle.findUnique({
      where: {
        version_platform_channel: {
          version: currentBundleVersion,
          platform,
          channel,
        },
      },
      select: { enabled: true },
    });

    if (!currentRecord || !currentRecord.enabled) {
      return { message: 'No update available', rollbackToBuiltin: true };
    }

    return { message: 'No update available' };
  }

  private compareVersions(a: string, b: string): number {
    const pa = a.split('.').map(Number);
    const pb = b.split('.').map(Number);
    for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
      const va = pa[i] || 0;
      const vb = pb[i] || 0;
      if (va > vb) return 1;
      if (va < vb) return -1;
    }
    return 0;
  }

  private hashDeviceId(deviceId: string): number {
    let hash = 0;
    for (let i = 0; i < deviceId.length; i++) {
      hash = ((hash << 5) - hash + deviceId.charCodeAt(i)) | 0;
    }
    return Math.abs(hash) % 100;
  }

  private parseVersion(version: string): SemverParts | null {
    const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
    if (!match) return null;
    return {
      major: Number(match[1]),
      minor: Number(match[2]),
      patch: Number(match[3]),
    };
  }

  private releaseLineOf(version: string): string | null {
    const parsed = this.parseVersion(version);
    return parsed ? `${parsed.major}.${parsed.minor}` : null;
  }

  private getReleaseLine(bundle: BundleLike) {
    return bundle.releaseLine || this.releaseLineOf(bundle.version);
  }

  private shouldNotify(bundle: BundleLike, currentBundleVersion?: string) {
    if (bundle.notifyPolicy === 'force') return true;
    if (bundle.notifyPolicy === 'silent') return false;
    if (!currentBundleVersion) return true;

    const current = this.parseVersion(currentBundleVersion);
    const next = this.parseVersion(bundle.version);
    if (!current || !next) return true;
    return current.major !== next.major || current.minor !== next.minor;
  }

  private normalizeBundleInput<T extends CreateMobileBundleDto | UpdateMobileBundleDto>(dto: T) {
    const data: any = { ...dto };
    if ('version' in dto && dto.version) {
      data.releaseLine = this.releaseLineOf(dto.version);
    }
    if (data.notifyPolicy && !['auto', 'silent', 'force'].includes(data.notifyPolicy)) {
      data.notifyPolicy = 'auto';
    }
    return data;
  }
}
