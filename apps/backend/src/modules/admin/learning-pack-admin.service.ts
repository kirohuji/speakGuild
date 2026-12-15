import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { FileAssetGroup } from '@prisma/client';
import AdmZip = require('adm-zip');
import { PrismaService } from '../../common/prisma/prisma.service';
import { FileAssetsService } from '../file-assets/file-assets.service';
import { LearningService, isPlayableListeningTopic } from '../learning/learning.service';

const PACKAGE_STATUS = {
  building: 'building',
  draft: 'draft',
  published: 'published',
  failed: 'failed',
} as const;

@Injectable()
export class LearningPackAdminService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly learningService: LearningService,
    private readonly fileAssets: FileAssetsService,
  ) {}

  async list(params: { sceneId?: string; packageType?: string; excludePackageType?: string; categoryId?: string; status?: string; page?: number; pageSize?: number; ownerId?: string }) {
    const page = Math.max(1, params.page ?? 1);
    const pageSize = Math.min(500, Math.max(1, params.pageSize ?? 20));
    const where: any = {};
    if (params.ownerId) where.scene = { ownerId: params.ownerId };
    if (params.sceneId) where.sceneId = params.sceneId;
    if (params.packageType) {
      const types = params.packageType.split(',').map((item) => item.trim()).filter(Boolean);
      where.type = types.length > 1 ? { in: types } : types[0];
    } else if (params.excludePackageType) {
      // 学习包管理排除整条剧本线（轻量 story + NQTR）
      where.type = {
        notIn: params.excludePackageType === 'story' ? ['story', 'nqtr'] : [params.excludePackageType],
      };
    }
    if (params.categoryId) where.scene = { ...(where.scene ?? {}), categoryId: params.categoryId };
    if (params.status) where.status = params.status;

    const [list, total] = await this.prisma.$transaction([
      (this.prisma as any).learningPackage.findMany({
        where,
        include: {
          scene: { select: { id: true, title: true, location: true, packageType: true, owner: { select: { id: true, name: true, email: true } } } },
          fileAsset: { select: { id: true, size: true, sha256: true, filename: true, createdAt: true } },
        },
        orderBy: [{ updatedAt: 'desc' }],
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      (this.prisma as any).learningPackage.count({ where }),
    ]);

    return { list, total, page, pageSize };
  }

  async listScenes(ownerId?: string) {
    const scenes = await (this.prisma as any).scene.findMany({
      where: ownerId ? { ownerId } : undefined,
      orderBy: [{ createdAt: 'desc' }],
      select: {
        id: true,
        title: true,
        location: true,
        categoryId: true,
        packageType: true,
        updatedAt: true,
        owner: { select: { id: true, name: true, email: true } },
        storyEpisodes: { select: { inkScriptId: true, updatedAt: true } },
        nqtrChapters: { select: { id: true, updatedAt: true } },
      },
    });
    const inkScriptIds = Array.from(new Set(
      scenes.flatMap((scene: any) =>
        scene.storyEpisodes.map((episode: any) => episode.inkScriptId).filter(Boolean),
      ),
    )) as string[];
    const inkScripts = inkScriptIds.length
      ? await (this.prisma as any).inkScript.findMany({
          where: { id: { in: inkScriptIds } },
          select: { id: true, updatedAt: true },
        })
      : [];
    const inkScriptUpdatedAt = new Map(
      inkScripts.map((script: any) => [script.id, script.updatedAt] as const),
    );

    return scenes.map((scene: any) => {
      const isNqtr = scene.packageType === 'nqtr';
      const timestamps = [
        scene.updatedAt,
        ...(isNqtr
          ? (scene.nqtrChapters ?? []).map((chapter: any) => chapter.updatedAt)
          : scene.storyEpisodes.flatMap((episode: any) => [
              episode.updatedAt,
              episode.inkScriptId ? inkScriptUpdatedAt.get(episode.inkScriptId) : undefined,
            ])),
      ].filter(Boolean) as Date[];
      const chapterCount = isNqtr ? (scene.nqtrChapters?.length ?? 0) : scene.storyEpisodes.length;
      const readyCount = isNqtr
        ? chapterCount
        : scene.storyEpisodes.filter((episode: any) => episode.inkScriptId).length;
      return {
        id: scene.id,
        title: scene.title,
        location: scene.location,
        categoryId: scene.categoryId,
        packageType: scene.packageType,
        episodeCount: chapterCount,
        readyEpisodeCount: readyCount,
        contentUpdatedAt: new Date(Math.max(...timestamps.map((value) => value.getTime()), 0)),
        owner: scene.owner,
      };
    });
  }

  async listFilters(ownerId?: string) {
    const [packageTypes, categories] = await Promise.all([
      (this.prisma as any).learningPackage.findMany({
        where: ownerId ? { scene: { ownerId } } : undefined,
        select: { type: true },
        distinct: ['type'],
      }),
      this.prisma.sceneCategory.findMany({
        select: { id: true, name: true },
        orderBy: { sortOrder: 'asc' },
      }),
    ]);
    return {
      packageTypes: packageTypes.map((p: any) => p.type),
      categories,
    };
  }

  async generate(userId: string, sceneId: string, input?: { version?: number; title?: string; publish?: boolean }) {
    const scene = await this.prisma.scene.findUnique({
      where: { id: sceneId },
      select: { id: true, title: true, packageType: true },
    });
    if (!scene) throw new NotFoundException('学习单元不存在');
    if (input?.publish === true) await this.validateExperienceForPublish(sceneId);

    const latest = await (this.prisma as any).learningPackage.findFirst({
      where: { sceneId },
      orderBy: { version: 'desc' },
      select: { version: true },
    });
    const version = input?.version ?? Number(latest?.version ?? 0) + 1;
    if (version <= 0) throw new BadRequestException('版本号必须大于 0');
    const existingVersion = await (this.prisma as any).learningPackage.findUnique({
      where: { sceneId_version: { sceneId, version } },
      select: { fileAssetId: true },
    });
    if (existingVersion?.fileAssetId) throw new BadRequestException('该版本已有学习包，请使用新版本号');

    const title = input?.title?.trim() || scene.title;
    const record = await (this.prisma as any).learningPackage.upsert({
      where: { sceneId_version: { sceneId, version } },
      create: {
        sceneId,
        version,
        title,
        type: scene.packageType,
        status: PACKAGE_STATUS.building,
      },
      update: {
        title,
        type: scene.packageType,
        status: PACKAGE_STATUS.building,
        buildLog: null,
      },
    });

    try {
      const pack = await this.learningService.buildLearningPackZip(userId, sceneId, {
        version,
        title,
      });
      const asset = await this.fileAssets.createAssetFromBuffer({
        buffer: pack.buffer,
        filename: pack.fileName,
        mimeType: 'application/zip',
        group: 'learning_pack' as FileAssetGroup,
      });
      await this.fileAssets.createSystemReference(asset.id, 'learning_pack', record.id);

      const updated = await (this.prisma as any).learningPackage.update({
        where: { id: record.id },
        data: {
          status: PACKAGE_STATUS.draft,
          fileAssetId: asset.id,
          zipChecksum: pack.checksum,
          zipSize: pack.buffer.byteLength,
          manifestSnapshot: pack.manifest,
          publishedAt: null,
          buildLog: pack.skippedTopics.length > 0
            ? `Generated ${pack.fileName}；已跳过 ${pack.skippedTopics.length} 个话题：${pack.skippedTopics.map((item) => `${item.title}（${item.reason}）`).join('、')}`
            : `Generated ${pack.fileName}`,
        },
        include: {
          scene: { select: { id: true, title: true, location: true, packageType: true } },
          fileAsset: { select: { id: true, size: true, sha256: true, filename: true, createdAt: true } },
        },
      });
      return input?.publish === true ? this.publish(updated.id) : updated;
    } catch (error) {
      await (this.prisma as any).learningPackage.update({
        where: { id: record.id },
        data: {
          status: PACKAGE_STATUS.failed,
          buildLog: error instanceof Error ? error.message : String(error),
        },
      });
      throw error;
    }
  }

  async createFromUploadedZip(input: {
    sceneId: string;
    assetId: string;
    version?: number;
    title?: string;
    publish?: boolean;
  }) {
    const scene = await this.prisma.scene.findUnique({
      where: { id: input.sceneId },
      select: { id: true, title: true, packageType: true },
    });
    if (!scene) throw new NotFoundException('学习单元不存在');

    const asset = await this.prisma.fileAsset.findUnique({ where: { id: input.assetId } });
    if (!asset) throw new NotFoundException('上传文件不存在');
    if (asset.group !== ('learning_pack' as FileAssetGroup)) {
      throw new BadRequestException('请先把 zip 上传到 learning_pack 分组');
    }
    if (!asset.filename.toLowerCase().endsWith('.zip') && asset.mimeType !== 'application/zip') {
      throw new BadRequestException('仅支持上传 zip 学习包');
    }

    const latest = await (this.prisma as any).learningPackage.findFirst({
      where: { sceneId: input.sceneId },
      orderBy: { version: 'desc' },
      select: { version: true },
    });
    const version = input.version ?? Number(latest?.version ?? 0) + 1;
    if (version <= 0) throw new BadRequestException('版本号必须大于 0');
    const existingVersion = await (this.prisma as any).learningPackage.findUnique({
      where: { sceneId_version: { sceneId: input.sceneId, version } },
      select: { fileAssetId: true },
    });
    if (existingVersion?.fileAssetId) throw new BadRequestException('该版本已有学习包，请使用新版本号');

    const { buffer, filename } = await this.readAssetBuffer(input.assetId);
    const manifestSnapshot = this.readManifestFromZip(buffer);
    if (manifestSnapshot?.packId && manifestSnapshot.packId !== input.sceneId) {
      throw new BadRequestException('zip 内 manifest.packId 与所选学习单元不一致');
    }

    if (Number(manifestSnapshot?.version) !== version) {
      throw new BadRequestException('zip 内版本号与发布版本号不一致');
    }
    const title = input.title?.trim() || manifestSnapshot?.title || scene.title;
    const existing = await (this.prisma as any).learningPackage.findUnique({
      where: { sceneId_version: { sceneId: input.sceneId, version } },
      select: { id: true, fileAssetId: true },
    });

    const record = await (this.prisma as any).learningPackage.upsert({
      where: { sceneId_version: { sceneId: input.sceneId, version } },
      create: {
        sceneId: input.sceneId,
        version,
        title,
        type: scene.packageType,
        status: PACKAGE_STATUS.draft,
        fileAssetId: asset.id,
        zipChecksum: asset.sha256,
        zipSize: asset.size,
        manifestSnapshot,
        publishedAt: null,
        buildLog: `Uploaded ${filename}`,
      },
      update: {
        title,
        type: scene.packageType,
        status: PACKAGE_STATUS.draft,
        fileAssetId: asset.id,
        zipChecksum: asset.sha256,
        zipSize: asset.size,
        manifestSnapshot,
        publishedAt: null,
        buildLog: `Uploaded ${filename}`,
      },
    });

    if (existing?.fileAssetId && existing.fileAssetId !== asset.id) {
      await this.fileAssets.deleteSystemReference(existing.fileAssetId, 'learning_pack', record.id);
    }
    await this.fileAssets.createSystemReference(asset.id, 'learning_pack', record.id);

    const result = await (this.prisma as any).learningPackage.findUnique({
      where: { id: record.id },
      include: {
        scene: { select: { id: true, title: true, location: true, packageType: true } },
        fileAsset: { select: { id: true, size: true, sha256: true, filename: true, createdAt: true } },
      },
    });
    return input.publish === true ? this.publish(result.id) : result;
  }

  async download(id: string, ownerId?: string) {
    const pack = await (this.prisma as any).learningPackage.findUnique({
      where: { id },
      include: { fileAsset: true, scene: { select: { ownerId: true } } },
    });
    if (!pack) throw new NotFoundException('学习包不存在');
    if (ownerId && pack.scene?.ownerId !== ownerId) throw new NotFoundException('学习包不存在');
    if (!pack.fileAssetId) throw new BadRequestException('学习包尚未绑定 zip 文件');
    const { buffer, filename } = await this.readAssetBuffer(pack.fileAssetId);
    return {
      buffer,
      filename: pack.fileAsset?.filename ?? filename,
      checksum: pack.zipChecksum ?? pack.fileAsset?.sha256 ?? null,
    };
  }

  async publish(id: string) {
    const pack = await (this.prisma as any).learningPackage.findUnique({ where: { id } });
    if (!pack) throw new NotFoundException('学习包不存在');
    if (!pack.fileAssetId) throw new BadRequestException('学习包尚未生成 zip，不能发布');
    await this.validateExperienceForPublish(pack.sceneId);

    // V2: 尝试生成 delta（对上一個已发布版本）
    await this.generateDeltaIfPossible(pack).catch((err) => {
      console.warn('[learning-pack] delta generation failed, continuing publish:', err.message);
    });

    // 同一个学习单元任何时刻只允许一个发布版本。发布新版时，旧版自动回到草稿。
    return this.prisma.$transaction(async (tx) => {
      await (tx as any).learningPackage.updateMany({
        where: { sceneId: pack.sceneId, status: PACKAGE_STATUS.published, id: { not: id } },
        data: { status: PACKAGE_STATUS.draft, publishedAt: null },
      });
      return (tx as any).learningPackage.update({
        where: { id },
        data: { status: PACKAGE_STATUS.published, publishedAt: new Date() },
        include: {
          scene: { select: { id: true, title: true, location: true, packageType: true } },
          fileAsset: { select: { id: true, size: true, sha256: true, filename: true, createdAt: true } },
        },
      });
    });
  }

  async unpublishScene(sceneId: string) {
    const scene = await this.prisma.scene.findUnique({
      where: { id: sceneId },
      select: { id: true },
    });
    if (!scene) throw new NotFoundException('学习单元不存在');

    const result = await (this.prisma as any).learningPackage.updateMany({
      where: { sceneId, status: PACKAGE_STATUS.published },
      data: { status: PACKAGE_STATUS.draft, publishedAt: null },
    });
    return { success: true, unpublishedCount: result.count };
  }

  private async validateExperienceForPublish(sceneId: string) {
    const scene = await this.prisma.scene.findUnique({
      where: { id: sceneId },
      select: {
        title: true,
        contentMode: true,
        nqtrMapId: true,
        novelPackage: { select: { id: true, epubAssetId: true, toc: true } },
        trainingTopics: {
          orderBy: { sortOrder: 'asc' },
          select: { title: true, activityType: true, contentConfig: true, mediaAssetId: true, transcript: true },
        },
        _count: { select: { storyEpisodes: true, nqtrChapters: true } },
      },
    });
    if (!scene) throw new NotFoundException('学习单元不存在');
    if (scene.contentMode === 'novel') {
      if (!scene.novelPackage?.epubAssetId || !Array.isArray(scene.novelPackage.toc) || scene.novelPackage.toc.length === 0) {
        throw new BadRequestException('小说包必须上传可解析目录的 EPUB');
      }
      return;
    }
    if (scene.contentMode === 'story') {
      if (scene._count.storyEpisodes === 0) throw new BadRequestException('剧情包至少需要一个章节');
      return;
    }
    if (scene.contentMode === 'nqtr') {
      if (!scene.nqtrMapId) throw new BadRequestException('互动剧情包需要绑定一张地图');
      if (scene._count.nqtrChapters === 0) throw new BadRequestException('互动剧情包至少需要一个章节');
      return;
    }
    if (scene.contentMode === 'practice') return;
    if (scene.trainingTopics.length === 0) throw new BadRequestException(`${scene.title} 至少需要一个内容话题`);
    for (const topic of scene.trainingTopics) {
      if (topic.activityType !== scene.contentMode) {
        throw new BadRequestException(`话题“${topic.title}”题型与学习包内容体验不一致`);
      }
      const config = topic.contentConfig as any;
      if (scene.contentMode === 'writing' && !config?.writing) throw new BadRequestException(`写作话题“${topic.title}”缺少写作要求`);
      if (scene.contentMode === 'reading' && !Array.isArray(config?.reading?.questions)) throw new BadRequestException(`阅读话题“${topic.title}”缺少理解题配置`);
    }
    // 听力包：没有音频或逐句时间戳的话题会在打包时被自动跳过，
    // 这里只要求至少保留一个可播放话题。
    if (scene.contentMode === 'listening' && !scene.trainingTopics.some((topic) => isPlayableListeningTopic(topic))) {
      throw new BadRequestException('听力包至少需要一个带音频和逐句时间戳的话题');
    }
  }

  /** V2: 为上一個已发布版本生成增量包 */
  private async generateDeltaIfPossible(pack: any) {
    if (!pack.manifestSnapshot?.files) return;

    // 找上一个已发布版本
    const prev = await (this.prisma as any).learningPackage.findFirst({
      where: {
        sceneId: pack.sceneId,
        status: 'published',
        version: { lt: pack.version },
      },
      orderBy: { version: 'desc' },
    });
    if (!prev?.manifestSnapshot?.files) {
      console.log(`[learning-pack] no previous published version for scene ${pack.sceneId}, skipping delta`);
      return;
    }

    console.log(`[learning-pack] generating delta: v${prev.version} → v${pack.version}`);

    const prevFiles: Record<string, string> = prev.manifestSnapshot.files;
    const currFiles: Record<string, string> = pack.manifestSnapshot.files;

    const added: string[] = [];
    const modified: string[] = [];
    const removed: string[] = [];
    const unchanged: string[] = [];

    for (const [path, hash] of Object.entries(currFiles)) {
      if (!prevFiles[path]) {
        added.push(path);
      } else if (prevFiles[path] !== hash) {
        modified.push(path);
      } else {
        unchanged.push(path);
      }
    }
    for (const path of Object.keys(prevFiles)) {
      if (!currFiles[path]) removed.push(path);
    }

    const totalChanged = added.length + modified.length + removed.length;
    const totalFiles = Object.keys(currFiles).length;
    const changeRatio = totalFiles > 0 ? totalChanged / totalFiles : 1;

    // 降级：变更超过 50% 就不生成 delta
    if (changeRatio > 0.5) {
      console.log(`[learning-pack] delta skipped: ${totalChanged}/${totalFiles} files changed (${(changeRatio * 100).toFixed(0)}%), threshold 50%`);
      return;
    }

    // 从新 zip 中提取变更的文件
    const signedUrl = await this.fileAssets.getPrivateUrlByAssetId(pack.fileAssetId);
    const zipResponse = await fetch(signedUrl.url);
    if (!zipResponse.ok) throw new Error(`Failed to fetch full zip: ${zipResponse.status}`);
    const fullZipBuffer = Buffer.from(await zipResponse.arrayBuffer());

    const AdmZip = (await import('adm-zip')).default;
    const fullZip = new AdmZip(fullZipBuffer);
    const deltaZip = new AdmZip();

    // 生成 delta-manifest.json
    const deltaManifest = {
      packId: pack.sceneId,
      packageRecordId: pack.id,
      fromVersion: prev.version,
      toVersion: pack.version,
      generatedAt: new Date().toISOString(),
      added,
      modified,
      removed,
      unchanged: unchanged.slice(0, 100), // 只记录前 100 个，避免过大
      unchangedCount: unchanged.length,
      targetManifestChecksum: pack.zipChecksum,
      stats: {
        totalFiles,
        addedCount: added.length,
        modifiedCount: modified.length,
        removedCount: removed.length,
        unchangedCount: unchanged.length,
        changePercent: Math.round(changeRatio * 100),
      },
      targetManifest: pack.manifestSnapshot,
      targetFiles: currFiles,
    };

    deltaZip.addFile('delta-manifest.json', Buffer.from(JSON.stringify(deltaManifest, null, 2)));
    deltaZip.addFile('pack-manifest.json', Buffer.from(JSON.stringify(pack.manifestSnapshot, null, 2)));
    deltaZip.addFile('checksums.json', Buffer.from(JSON.stringify(currFiles, null, 2)));

    // 添加变更文件
    for (const path of [...added, ...modified]) {
      const entry = fullZip.getEntry(path);
      if (entry) {
        deltaZip.addFile(path, entry.getData());
      }
    }

    const deltaBuffer = deltaZip.toBuffer();
    const deltaChecksum = this.sha256Buffer(deltaBuffer);

    // 上传 delta zip 到 COS
    const asset = await this.fileAssets.createAssetFromBuffer({
      buffer: deltaBuffer,
      filename: `delta-v${prev.version}-v${pack.version}-${pack.sceneId}.zip`,
      mimeType: 'application/zip',
      group: 'learning_pack_delta' as any,
    });
    await this.fileAssets.createSystemReference(asset.id, 'learning_pack_delta', `${pack.id}:${prev.version}:${pack.version}`);

    // 写入 DeltaPackage 记录
    const existingDelta = await (this.prisma as any).deltaPackage.findUnique({
      where: { packId_fromVersion_toVersion: { packId: pack.id, fromVersion: prev.version, toVersion: pack.version } },
      select: { fileAssetId: true },
    });
    await (this.prisma as any).deltaPackage.upsert({
      where: { packId_fromVersion_toVersion: { packId: pack.id, fromVersion: prev.version, toVersion: pack.version } },
      create: {
        packId: pack.id,
        fromVersion: prev.version,
        toVersion: pack.version,
        fileAssetId: asset.id,
        deltaChecksum,
        deltaSize: deltaBuffer.byteLength,
        addedCount: added.length,
        modifiedCount: modified.length,
        removedCount: removed.length,
      },
      update: {
        fileAssetId: asset.id,
        deltaChecksum,
        deltaSize: deltaBuffer.byteLength,
        addedCount: added.length,
        modifiedCount: modified.length,
        removedCount: removed.length,
      },
    });
    if (existingDelta?.fileAssetId && existingDelta.fileAssetId !== asset.id) {
      await this.fileAssets.deleteSystemReference(existingDelta.fileAssetId, 'learning_pack_delta', `${pack.id}:${prev.version}:${pack.version}`);
    }

    console.log(`[learning-pack] ✅ delta generated: ${added.length}+${modified.length} files, ${(deltaBuffer.byteLength / 1024).toFixed(0)}KB (saved ${((1 - changeRatio) * 100).toFixed(0)}%)`);
  }

  private sha256Buffer(buffer: Buffer): string {
    const crypto = require('crypto');
    return crypto.createHash('sha256').update(buffer).digest('hex');
  }

  private async readAssetBuffer(assetId: string) {
    const signed = await this.fileAssets.getPrivateUrlByAssetId(assetId);
    const response = await fetch(signed.url);
    if (!response.ok) {
      throw new BadRequestException(`COS 下载失败: ${response.status}`);
    }
    return {
      buffer: Buffer.from(await response.arrayBuffer()),
      filename: signed.filename,
    };
  }

  private readManifestFromZip(buffer: Buffer) {
    const zip = new AdmZip(buffer);
    const entry = zip.getEntry('pack-manifest.json');
    if (!entry) throw new BadRequestException('zip 缺少 pack-manifest.json');
    try {
      return JSON.parse(entry.getData().toString('utf8'));
    } catch {
      throw new BadRequestException('pack-manifest.json 不是有效 JSON');
    }
  }

  async remove(id: string) {
    const pack = await (this.prisma as any).learningPackage.findUnique({ where: { id } });
    if (!pack) return { success: true };
    const topics = await (this.prisma as any).trainingTopic.findMany({
      where: { sceneId: pack.sceneId },
      select: { id: true, inkScriptId: true },
    });
    const topicIds = topics.map((topic: any) => topic.id);
    const directInkIds = topics.map((topic: any) => topic.inkScriptId).filter(Boolean);
    const legacyInkScripts = topicIds.length
      ? await (this.prisma as any).inkScript.findMany({
          where: { topicId: { in: topicIds } },
          select: { id: true },
        })
      : [];
    const inkScriptIds = Array.from(new Set([
      ...directInkIds,
      ...legacyInkScripts.map((script: any) => script.id),
    ]));
    if (inkScriptIds.length) {
      await (this.prisma as any).trainingTopic.updateMany({
        where: { inkScriptId: { in: inkScriptIds } },
        data: { inkScriptId: null },
      });
      await (this.prisma as any).inkScript.deleteMany({
        where: { id: { in: inkScriptIds } },
      });
    }
    if (pack.fileAssetId) {
      await this.fileAssets.deleteSystemReference(pack.fileAssetId, 'learning_pack', id);
    }
    await (this.prisma as any).learningPackage.delete({ where: { id } });
    return { success: true };
  }
}
