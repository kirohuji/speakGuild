/**
 * 📦 数据包导入/导出控制器
 *
 * 用于后台管理员管理 contents/packages/ 数据结构：
 *  - 导入：上传 ZIP → 解压 → 清空目标包数据 → 重新写入（覆盖模式）
 *  - 导出：从数据库读取 Scene 及相关数据 → 生成 CSV + 打包 ZIP → 下载
 *
 * 注意：这是后台内容管理工具，不是移动端的学习包系统（见 learning-pack-admin.controller.ts）。
 */

import {
  Controller, Get, Post, Delete, Param, Req, Res, ForbiddenException,
  UploadedFile, UseInterceptors, Body,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Request, Response } from 'express';
import { PrismaService } from '../../common/prisma/prisma.service';
import { requireAuthSession } from '../auth/session.util';
import { diskStorage } from 'multer';
import { basename, extname, join } from 'path';
import {
  existsSync, mkdirSync, readdirSync, readFileSync,
  rmSync, createWriteStream,
} from 'fs';
import type { Dirent } from 'fs';
import { resolve as pathResolve, join as pathJoin } from 'path';
import * as AdmZip from 'adm-zip';
import { Readable } from 'stream';
import { parse } from 'csv-parse/sync';
import { AdminTasksService } from '../admin-tasks/admin-tasks.service';
import { FileAssetGroup } from '@prisma/client';

// ── 类型定义 ──
type CsvRow = Record<string, string>;

function resolvePackageType(packageDirName: string, sceneRow?: CsvRow) {
  const declared = sceneRow?.package_type?.trim();
  if (declared && ['daily', 'exam', 'story', 'course', 'foundation'].includes(declared)) return declared;
  if (packageDirName.startsWith('daily-')) return 'daily';
  if (packageDirName.startsWith('exam-')) return 'exam';
  if (packageDirName.startsWith('story-')) return 'story';
  if (packageDirName.startsWith('course-')) return 'course';
  if (packageDirName.startsWith('foundation-')) return 'foundation';
  return 'daily';
}

/** 递归遍历 warmup pipeline 中所有的 audioAssetId */
function collectAudioAssetIds(pipeline: any[]): string[] {
  const ids = new Set<string>();
  for (const step of pipeline) {
    const walkItems = (items: any[]) => {
      for (const item of items) {
        if (typeof item?.audioAssetId === 'string' && item.audioAssetId.trim()) {
          ids.add(item.audioAssetId.trim());
        }
      }
    };
    if (step.items) walkItems(step.items);
    if (step.levels) walkItems(step.levels);
    if (step.patterns) {
      for (const p of step.patterns) {
        if (p.items) walkItems(p.items);
      }
    }
  }
  return [...ids];
}

/** 递归替换 warmup pipeline 中所有的 audioAssetId */
function remapAudioAssetIds(pipeline: any[], idMap: Map<string, string>) {
  for (const step of pipeline) {
    const walkItems = (items: any[]) => {
      for (const item of items) {
        if (typeof item?.audioAssetId === 'string' && idMap.has(item.audioAssetId)) {
          item.audioAssetId = idMap.get(item.audioAssetId);
          // 清掉旧的 audioUrl，避免过期 URL 干扰
          if (item.audioUrl) item.audioUrl = undefined;
        }
      }
    };
    if (step.items) walkItems(step.items);
    if (step.levels) walkItems(step.levels);
    if (step.patterns) {
      for (const p of step.patterns) {
        if (p.items) walkItems(p.items);
      }
    }
  }
}

@Controller('admin/content/packages')
export class PackageDataController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly adminTasksService: AdminTasksService,
  ) {}

  private async requireAdmin(req: Request) {
    const session = await requireAuthSession(req);
    if ((session.user as any)?.role !== 'admin') {
      throw new ForbiddenException('需要管理员权限');
    }
    return session;
  }

  private readCsvFile(pkgDir: string, filename: string): CsvRow[] {
    const filePath = join(pkgDir, filename);
    if (!existsSync(filePath)) return [];
    const raw = readFileSync(filePath, 'utf-8');
    if (!raw.trim()) return [];
    return parse(raw, {
      bom: true,
      columns: true,
      skip_empty_lines: true,
      trim: true,
      relax_column_count: true,
    }) as CsvRow[];
  }

  /** 上传前只读解析：让管理员在覆盖任何数据之前核对包内容与语料库命中情况。 */
  @Post('preview')
  @UseInterceptors(
    FileInterceptor('file', {
      storage: diskStorage({
        destination: join(process.cwd(), 'uploads', 'tmp'),
        filename: (_req, file, cb) => cb(null, `${Date.now()}-${Math.round(Math.random() * 1e9)}${extname(file.originalname)}`),
      }),
      fileFilter: (_req, file, cb) => {
        if (file.mimetype === 'application/zip' || file.originalname?.endsWith('.zip')) cb(null, true);
        else cb(new Error('仅支持 ZIP 文件'), false);
      },
      limits: { fileSize: 100 * 1024 * 1024 },
    }),
  )
  async previewPackage(
    @Req() req: Request,
    @UploadedFile() file: Express.Multer.File,
    @Body('packageDirName') packageDirName?: string,
  ) {
    await this.requireAdmin(req);
    if (!file) throw new ForbiddenException('请上传 ZIP 文件');
    if (!packageDirName?.trim()) throw new ForbiddenException('请指定包目录名');

    const tmpDir = join(process.cwd(), 'uploads', 'tmp', `pkg-preview-${Date.now()}`);
    try {
      mkdirSync(tmpDir, { recursive: true });
      new AdmZip(file.path).extractAllTo(tmpDir, true);
      const pkgDir = this.resolvePackageDir(tmpDir, packageDirName);
      const scenes = this.readCsvFile(pkgDir, 'scenes.csv');
      if (!scenes.length) throw new ForbiddenException('ZIP 中未找到有效的 scenes.csv。请检查压缩包目录结构。');
      const vocabularies = this.readCsvFile(pkgDir, 'scene_vocabulary.csv');
      const chunks = this.readCsvFile(pkgDir, 'chunks.csv');
      const patterns = this.readCsvFile(pkgDir, 'sentence_patterns.csv');
      const topics = this.readCsvFile(pkgDir, 'training_topics.csv');
      const episodes = this.readCsvFile(pkgDir, 'script_episodes.csv');
      const inkDir = join(pkgDir, 'ink-scripts');
      const inkScriptCount = existsSync(inkDir) ? readdirSync(inkDir).filter(name => name.endsWith('.ink')).length : 0;
      const hasFileAssets = existsSync(join(pkgDir, 'file_assets.json'));
      const warnings: string[] = [];
      const notices: string[] = [];
      const packageType = resolvePackageType(packageDirName, scenes[0]);
      const existingScene = await this.prisma.scene.findFirst({
        where: { title: scenes[0].title || packageDirName, packageType: packageType as any },
        select: { id: true },
      });
      if (scenes.length !== 1) warnings.push(`scenes.csv 包含 ${scenes.length} 条记录；导入器只会使用第一条作为学习包。`);
      if (!scenes[0].category_name?.trim()) warnings.push('scenes.csv 缺少 category_name，当前不能导入。');

      let warmup: Record<string, any> = {};
      const pipelinePath = join(pkgDir, 'warmup_pipeline.json');
      if (existsSync(pipelinePath)) {
        try { warmup = JSON.parse(readFileSync(pipelinePath, 'utf-8')); }
        catch { warnings.push('warmup_pipeline.json 不是有效 JSON，当前不能导入练习题。'); }
      }
      const topicTitles = new Set(topics.map(row => row.title).filter(Boolean));
      const referencedDocumentNames = new Set(topics.map(row => row.teaching_markdown_file?.trim()).filter(Boolean));
      const documents = topics.map((row) => {
        const filename = row.teaching_markdown_file?.trim();
        const validFilename = Boolean(filename && filename === basename(filename) && filename.toLowerCase().endsWith('.md'));
        const path = validFilename ? join(pkgDir, 'teaching-docs', filename!) : '';
        const exists = Boolean(validFilename && existsSync(path));
        if (!filename && !row.teaching_markdown?.trim()) warnings.push(`话题“${row.title || '未命名'}”缺少教学文档。`);
        else if (filename && !validFilename) warnings.push(`话题“${row.title || '未命名'}”的教学文档文件名无效：${filename}`);
        else if (filename && !exists) warnings.push(`话题“${row.title || '未命名'}”缺少教学文档：teaching-docs/${filename}`);
        return { topicTitle: row.title, filename: filename || null, exists, willImport: true, content: exists ? readFileSync(path, 'utf-8') : row.teaching_markdown || '' };
      });
      const teachingDocsDir = join(pkgDir, 'teaching-docs');
      const unreferencedDocuments = existsSync(teachingDocsDir)
        ? readdirSync(teachingDocsDir).filter(name => name.endsWith('.md') && !referencedDocumentNames.has(name))
        : [];
      if (unreferencedDocuments.length) {
        notices.push(`已跳过 ${unreferencedDocuments.length} 份未关联话题的包级文档：${unreferencedDocuments.join('、')}`);
        documents.push(...unreferencedDocuments.map(filename => ({
          topicTitle: `未关联文档：${filename.replace(/\.md$/i, '')}`,
          filename,
          exists: true,
          willImport: false,
          content: readFileSync(join(teachingDocsDir, filename), 'utf-8'),
        })));
      }
      const exerciseRows = Object.entries(warmup).flatMap(([topicTitle, value]) => {
        const pipeline = (value as any)?.outputTraining?.pipeline;
        return Array.isArray(pipeline) ? pipeline.flatMap((group: any) => {
          const items = group.items ?? group.levels ?? group.patterns?.flatMap((pattern: any) => pattern.items ?? []) ?? [];
          return items.map((item: any) => ({ topicTitle, groupTitle: group.title || group.type || '未命名练习', prompt: item.zh || item.en || '', answer: item.answer || '' }));
        }) : [];
      });
      const unlinkedWarmupTopics = Object.keys(warmup).filter(title => !topicTitles.has(title));
      if (unlinkedWarmupTopics.length) warnings.push(`${unlinkedWarmupTopics.length} 个练习题话题未在 training_topics.csv 中找到同名话题。`);

      const findExisting = async (values: string[], field: 'word' | 'text' | 'pattern') => {
        const unique = [...new Set(values.map(value => value.trim()).filter(Boolean))];
        if (!unique.length) return { existing: [] as string[], missing: [] as string[] };
        const rows = field === 'word'
          ? await this.prisma.vocabulary.findMany({ where: { word: { in: unique } }, select: { word: true } })
          : field === 'text'
            ? await this.prisma.chunk.findMany({ where: { text: { in: unique } }, select: { text: true } })
            : await this.prisma.sentencePattern.findMany({ where: { pattern: { in: unique } }, select: { pattern: true } });
        const existing = rows.map((row: any) => row[field] as string);
        const set = new Set(existing);
        return { existing, missing: unique.filter(value => !set.has(value)) };
      };
      const [vocabularyCorpus, chunkCorpus, patternCorpus] = await Promise.all([
        findExisting(vocabularies.map(row => row.word || ''), 'word'),
        findExisting(chunks.map(row => row.text || ''), 'text'),
        findExisting(patterns.map(row => row.pattern || ''), 'pattern'),
      ]);
      const corpusSets = {
        vocabulary: new Set(vocabularyCorpus.existing),
        chunk: new Set(chunkCorpus.existing),
        pattern: new Set(patternCorpus.existing),
      };
      const sceneTitle = scenes[0].title || packageDirName;
      const materialItems = (rows: CsvRow[], field: 'word' | 'text' | 'pattern', topicTitle: string, corpus: Set<string>) => rows
        .filter(row => row.topic_title === topicTitle || (!row.topic_title && row.scene_title === sceneTitle))
        .map(row => ({ text: row[field], status: corpus.has(row[field]) ? 'existing' : 'missing' }));
      const documentsWithMaterials = documents.map((document) => ({
        ...document,
        materials: {
          vocabulary: materialItems(vocabularies, 'word', document.topicTitle, corpusSets.vocabulary),
          chunk: materialItems(chunks, 'text', document.topicTitle, corpusSets.chunk),
          pattern: materialItems(patterns, 'pattern', document.topicTitle, corpusSets.pattern),
        },
      }));

      return {
        code: 200,
        message: '数据包预览解析成功',
        data: {
          packageName: packageDirName,
          scene: { title: scenes[0].title || packageDirName, category: scenes[0].category_name || '', description: scenes[0].description || '', packageType, willReplace: Boolean(existingScene) },
          counts: { topics: topics.length, documents: documents.filter(item => item.exists || item.content).length, exercises: exerciseRows.length, vocabularies: vocabularies.length, chunks: chunks.length, patterns: patterns.length, episodes: episodes.length },
          importPlan: [
            { title: existingScene ? '覆盖已有学习包' : '创建学习包', detail: `${existingScene ? '删除该学习包的关联内容后，' : ''}写入标题、分类、类型、地点、描述及学习等级；同时创建 LearningPackage 草稿记录。`, status: existingScene ? '覆盖' : '新增' },
            { title: '写入教学内容', detail: `创建 ${topics.length} 个教学话题，写入中英文提示、时长、难度、描述、知识点及 ${documents.filter(item => item.willImport && (item.exists || item.content)).length} 份关联教学文档。`, status: '将导入' },
            { title: '关联内容语料', detail: `引用 ${vocabularies.length} 个词汇、${chunks.length} 个句块、${patterns.length} 个句式；已有项保留现有富化字段。`, status: '将导入' },
            { title: '写入练习与扩展内容', detail: `写入 ${exerciseRows.length} 道练习题；剧本关卡 ${episodes.length} 个。`, status: '将导入' },
            { title: '创建内容准备任务', detail: '导入完成后自动扫描本包的词汇、句块和句式，补全缺失的词典、释义、例句和音频等内容。', status: '后续任务' },
            { title: '封面与其他可选媒体', detail: `封面、付费状态、系列归属、排序和内容模式均不是当前 ZIP 的必填字段，可在学习包编辑页后续调整。${inkScriptCount ? `检测到 ${inkScriptCount} 个 Ink 脚本，将同步。` : '未检测到 Ink 脚本。'}${hasFileAssets ? '检测到 file_assets.json，将同步文件资产记录。' : '未检测到 file_assets.json。'}`, status: '可后补' },
          ],
          documents: documentsWithMaterials,
          exercises: exerciseRows,
          corpus: { vocabulary: vocabularyCorpus, chunk: chunkCorpus, pattern: patternCorpus },
          warnings,
          notices,
          // 未关联的包级说明文档只提示管理员，不阻断导入；词汇、句块、句式也均为可选内容。
          canImport: !warnings.some(message => message.includes('缺少 category_name') || message.includes('不是有效 JSON') || message.includes('缺少教学文档') || message.includes('文件名无效')),
        },
      };
    } finally {
      try { if (existsSync(file.path)) rmSync(file.path); } catch {}
      try { if (existsSync(tmpDir)) rmSync(tmpDir, { recursive: true }); } catch {}
    }
  }

  /**
   * 读取话题教学文档。新数据包使用 teaching-docs/*.md，旧包继续兼容
   * training_topics.csv 内嵌的 teaching_markdown 列。
   */
  private readTeachingMarkdown(pkgDir: string, row: CsvRow): string | null {
    const explicitFilename = row.teaching_markdown_file?.trim();
    const inferredFilename = row.title && row.title === basename(row.title)
      ? `${row.title}.md`
      : '';
    const filename = explicitFilename || inferredFilename;

    if (filename && explicitFilename) {
      if (filename !== basename(filename) || !filename.toLowerCase().endsWith('.md')) {
        throw new ForbiddenException(
          `话题“${row.title || '未命名'}”的教学文档文件名无效：${filename}`,
        );
      }
    }

    if (filename) {
      const documentPath = join(pkgDir, 'teaching-docs', filename);
      if (existsSync(documentPath)) {
        return readFileSync(documentPath, 'utf-8');
      }
      if (explicitFilename) {
        throw new ForbiddenException(
          `话题“${row.title || '未命名'}”缺少教学文档：teaching-docs/${filename}`,
        );
      }
    }

    return row.teaching_markdown || null;
  }

  /** 生成适合放入 ZIP/Windows 文件夹的稳定 Markdown 文件名。 */
  private createTeachingDocumentFilename(
    title: string,
    index: number,
    usedFilenames: Set<string>,
  ): string {
    const sanitized = title
      .replace(/[<>:"/\\|?*\u0000-\u001F]/g, '-')
      .replace(/[. ]+$/g, '')
      .trim()
      .slice(0, 100) || `topic-${index + 1}`;
    let filename = `${sanitized}.md`;
    let suffix = 2;
    while (usedFilenames.has(filename.toLowerCase())) {
      filename = `${sanitized}-${suffix}.md`;
      suffix++;
    }
    usedFilenames.add(filename.toLowerCase());
    return filename;
  }

  /**
   * 在解压目录中定位包目录：优先「同名目录」，其次查找真正包含 scenes.csv 的目录。
   * 兼容用户常见的几种压缩方式：
   *  - 压缩包目录文件夹本身（同名目录，标准结构）
   *  - 压缩了文件夹内的文件（CSV 直接位于 zip 根目录）
   *  - 压缩了外层父目录 / 双层同名嵌套
   *  - zip 文件名与内部目录名不一致（重命名等）
   */
  private resolvePackageDir(tmpDir: string, packageDirName: string): string {
    const name = packageDirName.trim();
    const hasScenesCsv = (dir: string) => existsSync(join(dir, 'scenes.csv'));

    // 1. 同名目录（标准结构）
    const direct = join(tmpDir, name);
    if (hasScenesCsv(direct)) return direct;

    // 2. CSV 直接压缩在 zip 根目录（用户压缩了文件夹内容而非文件夹本身）
    if (hasScenesCsv(tmpDir)) return tmpDir;

    // 3. 递归查找包含 scenes.csv 的目录（最多 3 层，兼容父目录包裹 / 双层嵌套）
    const search = (dir: string, depth: number): string | null => {
      if (depth > 3) return null;
      let entries: Dirent[] = [];
      try {
        entries = readdirSync(dir, { withFileTypes: true });
      } catch {
        return null;
      }
      const subDirs = entries.filter(d => d.isDirectory() && !d.name.startsWith('__MACOSX') && d.name !== '.git');
      for (const sub of subDirs) {
        const subPath = join(dir, sub.name);
        if (hasScenesCsv(subPath)) return subPath;
      }
      for (const sub of subDirs) {
        const found = search(join(dir, sub.name), depth + 1);
        if (found) return found;
      }
      return null;
    };
    const found = search(tmpDir, 0);
    if (found) return found;

    // 4. 兜底：找不到含 scenes.csv 的目录时回退到旧逻辑（同名目录或唯一顶级目录），
    //    让后续「未找到有效的 scenes.csv」错误信息更明确。
    if (existsSync(direct)) return direct;
    const dirs = readdirSync(tmpDir, { withFileTypes: true })
      .filter(d => d.isDirectory() && !d.name.startsWith('__MACOSX'));
    if (dirs.length === 1) return join(tmpDir, dirs[0].name);
    return direct;
  }

  private async findPackageInkScriptIds(sceneId: string) {
    const topicRecords = await this.prisma.trainingTopic.findMany({
      where: { sceneId },
      select: { id: true, inkScriptId: true },
    });
    const topicIds = topicRecords.map(t => t.id);
    const directInkScriptIds = topicRecords.map(t => t.inkScriptId).filter(Boolean) as string[];
    const storyEpisodeIds = (await this.prisma.storyEpisode.findMany({
      where: { sceneId },
      select: { id: true, inkScriptId: true },
    }));
    const episodeIds = storyEpisodeIds.map(e => e.id);
    const episodeInkScriptIds = storyEpisodeIds.map(e => e.inkScriptId).filter(Boolean) as string[];
    const legacyInkScripts = topicIds.length || episodeIds.length
      ? await this.prisma.inkScript.findMany({
          where: {
            OR: [
              ...(topicIds.length ? [{ topicId: { in: topicIds } }] : []),
              ...(episodeIds.length ? [{ episodeId: { in: episodeIds } }] : []),
            ],
          },
          select: { id: true },
        })
      : [];
    return Array.from(new Set([
      ...directInkScriptIds,
      ...episodeInkScriptIds,
      ...legacyInkScripts.map(s => s.id),
    ]));
  }

  /** 按 FK 依赖顺序清理场景的所有关联数据，然后删除场景 */
  private async cleanupScene(sceneId: string) {
    // 1. 查找关联 ID
    const topicRecords = await this.prisma.trainingTopic.findMany({
      where: { sceneId }, select: { id: true, inkScriptId: true },
    });
    const plainTopicIds = topicRecords.map(t => t.id);
    const inkScriptIds = topicRecords.map(t => t.inkScriptId).filter(Boolean) as string[];
    const packageInkScriptIds = await this.findPackageInkScriptIds(sceneId);
    const storyEpisodeIds = (await this.prisma.storyEpisode.findMany({
      where: { sceneId }, select: { id: true },
    })).map(e => e.id);

    // 2. Practice 相关（必须先删，因为 PracticeSession.topic FK 无 cascade）
    // PracticeTurn 有 onDelete: Cascade from session，删 session 会自动级联删 turn
    await this.prisma.practiceSession.deleteMany({ where: { sceneId } });
    const learningRecordWhere = plainTopicIds.length > 0
      ? { OR: [{ topicId: { in: plainTopicIds } }, { packId: sceneId }] }
      : { packId: sceneId };
    await this.prisma.practiceWarmupRecord.deleteMany({ where: learningRecordWhere });
    await this.prisma.userWarmupItemProgress.deleteMany({ where: learningRecordWhere });
    await this.prisma.userDailyPracticeAttempt.deleteMany({ where: learningRecordWhere });

    // 3. Story 相关
    if (storyEpisodeIds.length > 0) {
      await this.prisma.storyTurn.deleteMany({ where: { episodeId: { in: storyEpisodeIds } } });
      await this.prisma.storyRecord.deleteMany({ where: { episodeId: { in: storyEpisodeIds } } });
      await this.prisma.storyEpisodeChunk.deleteMany({ where: { episodeId: { in: storyEpisodeIds } } });
      await this.prisma.storyEpisodeVocabulary.deleteMany({ where: { episodeId: { in: storyEpisodeIds } } });
      await this.prisma.storyEpisodeSentencePattern.deleteMany({ where: { episodeId: { in: storyEpisodeIds } } });
    }
    await this.prisma.storyEpisode.deleteMany({ where: { sceneId } });

    // 4. TrainingTopic 关联（必须在删 topic 之前）
    if (plainTopicIds.length > 0) {
      await this.prisma.trainingTopicChunk.deleteMany({ where: { topicId: { in: plainTopicIds } } });
      await this.prisma.trainingTopicVocab.deleteMany({ where: { topicId: { in: plainTopicIds } } });
      await this.prisma.trainingTopicSentencePattern.deleteMany({ where: { topicId: { in: plainTopicIds } } });
    }
    // 解除 InkScript 关联（使用 inkScriptIds 而非 topicIds）
    if (inkScriptIds.length > 0) {
      await this.prisma.inkScript.updateMany({
        where: { id: { in: inkScriptIds } }, data: { topicId: null },
      });
    }
    await this.prisma.trainingTopic.deleteMany({ where: { sceneId } });

    // 5. 其他关联
    await this.prisma.learningPackage.deleteMany({ where: { sceneId } });
    await this.prisma.userSceneProgress.deleteMany({ where: { sceneId } });
    await this.prisma.scenePrerequisite.deleteMany({
      where: { OR: [{ sceneId }, { prerequisiteId: sceneId }] },
    });
    await this.prisma.gameLocation.updateMany({ where: { sceneId }, data: { sceneId: null } });

    // 6. 删除本包关联的 InkScript。必须在 topic/episode 删除之后，避免 training_topic.inkScriptId FK 阻塞。
    if (packageInkScriptIds.length > 0) {
      await this.prisma.inkScript.deleteMany({ where: { id: { in: packageInkScriptIds } } });
    }

    // 6. 删除场景
    await this.prisma.scene.delete({ where: { id: sceneId } });
  }

  /** 安全解析 JSON 字符串，非 JSON 时当作纯文本放入数组 */
  private parseObjectives(raw?: string): string[] {
    if (!raw?.trim()) return [];
    try { return JSON.parse(raw); } catch {
      return [raw.trim()];
    }
  }

  /** 安全解析 JSON，失败返回 undefined */
  private parseJsonSafe(raw?: string): any {
    if (!raw?.trim()) return undefined;
    try { return JSON.parse(raw); } catch {
      return undefined;
    }
  }

  // ════════════════════════════════════════════════════════════
  // 导入数据包
  // ════════════════════════════════════════════════════════════

  @Post('import')
  @UseInterceptors(
    FileInterceptor('file', {
      storage: diskStorage({
        destination: join(process.cwd(), 'uploads', 'tmp'),
        filename: (_req, file, cb) => {
          const unique = Date.now() + '-' + Math.round(Math.random() * 1e9);
          cb(null, unique + extname(file.originalname));
        },
      }),
      fileFilter: (_req, file, cb) => {
        if (file.mimetype === 'application/zip' ||
            file.originalname?.endsWith('.zip')) {
          cb(null, true);
        } else {
          cb(new Error('仅支持 ZIP 文件'), false);
        }
      },
      limits: { fileSize: 100 * 1024 * 1024 }, // 100MB
    }),
  )
  async importPackage(
    @Req() req: Request,
    @UploadedFile() file: Express.Multer.File,
    @Body('packageDirName') packageDirName?: string,
  ) {
    const session = await this.requireAdmin(req);

    if (!file) throw new ForbiddenException('请上传 ZIP 文件');
    if (!packageDirName?.trim()) throw new ForbiddenException('请指定包目录名（如 course-adverbs）');

    const zipPath = file.path;
    const tmpDir = join(process.cwd(), 'uploads', 'tmp', `pkg-import-${Date.now()}`);

    try {
      mkdirSync(tmpDir, { recursive: true });

      // 1. 解压 ZIP
      const zip = new AdmZip(zipPath);
      zip.extractAllTo(tmpDir, true);

      // 2. 定位包目录（兼容：同名目录、CSV 在 zip 根、父目录包裹、双层嵌套等结构）
      const pkgDir = this.resolvePackageDir(tmpDir, packageDirName);

      const sceneRows = this.readCsvFile(pkgDir, 'scenes.csv');
      if (sceneRows.length === 0) {
        throw new ForbiddenException(
          `ZIP 中未找到有效的 scenes.csv（${join(pkgDir, 'scenes.csv')} 不存在或为空）。` +
          '请将「包目录文件夹」整体压缩为 zip（zip 内应包含 scenes.csv、chunks.csv 等文件），' +
          '而不是压缩文件夹内的文件。'
        );
      }
      const vocabRows = this.readCsvFile(pkgDir, 'scene_vocabulary.csv');
      const chunkRows = this.readCsvFile(pkgDir, 'chunks.csv');
      const topicRows = this.readCsvFile(pkgDir, 'training_topics.csv');
      const patternRows = this.readCsvFile(pkgDir, 'sentence_patterns.csv');
      const epRows = this.readCsvFile(pkgDir, 'script_episodes.csv');
      const epChunkRows = this.readCsvFile(pkgDir, 'episode_chunks.csv');

      // 读取 warmup_pipeline.json
      let warmupPipeline: Record<string, any> = {};
      const pipelinePath = join(pkgDir, 'warmup_pipeline.json');
      if (existsSync(pipelinePath)) {
        warmupPipeline = JSON.parse(readFileSync(pipelinePath, 'utf-8'));
      }

      // 4. 查找已有场景（按包目录名推断 packageType 和场景标题）
      const packageType = resolvePackageType(packageDirName, sceneRows[0]);

      let sceneTitle = sceneRows[0]?.title || packageDirName;
      const existingScene = await this.prisma.scene.findFirst({
        where: { title: sceneTitle, packageType: packageType as any },
      });

      // 5. 如果已存在，先清空关联数据
      if (existingScene) {
        await this.cleanupScene(existingScene.id);
      }

      // 导入 Ink 脚本（从 ink-scripts/ 子目录）。必须在 cleanup 后执行，避免同 key 脚本被场景清理删掉。
      const inkKeyToId = new Map<string, string>();
      const inkDir = join(pkgDir, 'ink-scripts');
      if (existsSync(inkDir)) {
        try {
          const inkFiles = readdirSync(inkDir).filter(f => f.endsWith('.ink'));
          for (const file of inkFiles) {
            const raw = readFileSync(join(inkDir, file), 'utf-8');
            const frontMatch = raw.match(/^---\n([\s\S]*?)\n---/);
            let key = file.replace(/\.ink$/, '');
            let title = key;
            if (frontMatch) {
              const fm = frontMatch[1];
              const km = fm.match(/^key:\s*(.+)$/m);
              const tm = fm.match(/^title:\s*(.+)$/m);
              if (km) key = km[1].trim();
              if (tm) title = tm[1].trim();
            }
            const ink = await this.prisma.inkScript.upsert({
              where: { key },
              create: { key, title, scriptType: 'practice', inkSource: raw, inkJson: {} },
              update: { title, scriptType: 'practice', inkSource: raw },
            });
            inkKeyToId.set(key, ink.id);
          }
          if (inkFiles.length > 0) console.log(`  ✓ ${inkFiles.length} 个 Ink 脚本`);
        } catch { /* no ink dir or parse error */ }
      }

      // 6. 获取场景分类
      const categoryName = sceneRows[0]?.category_name || '';
      let category = await this.prisma.sceneCategory.findFirst({
        where: { name: categoryName },
      });
      if (!category && categoryName) {
        category = await this.prisma.sceneCategory.create({
          data: { name: categoryName, sortOrder: 99 },
        });
      }
      if (!category) {
        throw new ForbiddenException('场景分类不能为空，请在 scenes.csv 中填写 category_name');
      }

      // 7. 创建场景
      const scene = await this.prisma.scene.create({
        data: {
          category: { connect: { id: category.id } },
          packageType: packageType as any,
          title: sceneTitle,
          location: sceneRows[0]?.location || '',
          description: sceneRows[0]?.description || null,
          requiredOutputLevel: sceneRows[0]?.required_output_level || 'L1',
          requiredUserLevel: parseInt(sceneRows[0]?.required_user_level || '1') || 1,
          isFree: false,
        },
      });

      // 补建 LearningPackage 记录（移动端学习包系统依赖此记录）
      await this.prisma.learningPackage.upsert({
        where: { sceneId_version: { sceneId: scene.id, version: 1 } },
        create: {
          sceneId: scene.id, version: 1,
          title: `${scene.title} v1`,
          type: packageType as any,
          status: 'draft',
          buildLog: 'Imported from admin data package.',
        },
        update: {
          title: `${scene.title} v1`,
          type: packageType as any,
          buildLog: 'Re-imported from admin data package.',
        },
      });

      // 8. 导入词汇（按 topic_title 归类，空则为 scene 级共享）
      const topicVocabMap = new Map<string, string[]>(); // topic_title → vocabId[]
      const sceneVocabMap = new Map<string, string[]>(); // scene_title → vocabId[]
      for (const row of vocabRows) {
        const vocab = await this.prisma.vocabulary.upsert({
          where: { word: row.word },
          create: {
            word: row.word,
            // 数据包通常只声明要引用的词；缺失语料由内容准备任务补全。
            meaning: row.meaning || '',
            partOfSpeech: row.part_of_speech || null,
            difficulty: row.difficulty || 'L1',
            sortOrder: parseInt(row.sort_order) || 0,
          },
          // 不允许空 CSV 字段抹掉内容语料库中已人工维护的释义。
          update: row.meaning ? { meaning: row.meaning } : {},
        });
        if (row.topic_title) {
          const ids = topicVocabMap.get(row.topic_title) ?? [];
          ids.push(vocab.id);
          topicVocabMap.set(row.topic_title, ids);
        } else {
          const ids = sceneVocabMap.get(row.scene_title) ?? [];
          ids.push(vocab.id);
          sceneVocabMap.set(row.scene_title, ids);
        }
      }

      // 9. 导入句块（按 topic_title 归类，空则为 scene 级共享）
      const topicChunkMap = new Map<string, string[]>(); // topic_title → chunkId[]
      const sceneChunkMap = new Map<string, string[]>(); // scene_title → chunkId[]
      for (const row of chunkRows) {
        const chunk = await this.prisma.chunk.upsert({
          where: { text: row.text },
          create: {
            text: row.text,
            meaning: row.meaning || '',
            category: row.category || '',
            difficulty: row.difficulty || 'L2',
          },
          // 包内只引用已有句块时，保留语料库的富化字段。
          update: {
            ...(row.meaning ? { meaning: row.meaning } : {}),
            ...(row.category ? { category: row.category } : {}),
          },
        });
        if (row.topic_title) {
          const ids = topicChunkMap.get(row.topic_title) ?? [];
          ids.push(chunk.id);
          topicChunkMap.set(row.topic_title, ids);
        } else {
          const ids = sceneChunkMap.get(row.scene_title) ?? [];
          ids.push(chunk.id);
          sceneChunkMap.set(row.scene_title, ids);
        }
      }

      // 10. 导入训练话题
      const topicIds: string[] = [];
      const topicIdMap = new Map<string, string>(); // title → id
      for (const row of topicRows) {
        // 查找绑定的 Ink 脚本
        let inkScriptId: string | null = null;
        if (row.ink_script_key?.trim()) {
          inkScriptId = inkKeyToId.get(row.ink_script_key.trim()) ?? null;
        }
        const topic = await this.prisma.trainingTopic.create({
          data: {
            sceneId: scene.id,
            type: (['ielts', 'cet4', 'cet6'].includes((row as any).type) ? (row as any).type : 'daily') as 'daily' | 'ielts' | 'cet4' | 'cet6',
            title: row.title,
            promptEn: row.prompt_en || '',
            promptZh: row.prompt_zh || '',
            suggestedDurationSec: parseInt(row.duration_sec || '60'),
            difficulty: row.difficulty || 'L2',
            description: row.description || null,
            knowledgePoints: row.knowledge_points || null,
            teachingMarkdown: this.readTeachingMarkdown(pkgDir, row),
            inkScriptId,
            sortOrder: topicIds.length,
          },
        });

        // 关联词汇（按 topic_title 过滤 + scene 级共享）
        const sceneVocabIds = sceneVocabMap.get(row.scene_title) ?? [];
        const topicVocabIds = topicVocabMap.get(row.title) ?? [];
        const allVocabIds = [...new Set([...sceneVocabIds, ...topicVocabIds])];
        if (allVocabIds.length > 0) {
          await this.prisma.trainingTopicVocab.createMany({
            data: allVocabIds.map((vocabId, i) => ({ topicId: topic.id, vocabId, sortOrder: i })),
            skipDuplicates: true,
          });
        }
        // 关联句块（按 topic_title 过滤 + scene 级共享）
        const sceneChunkIds = sceneChunkMap.get(row.scene_title) ?? [];
        const topicChunkIds = topicChunkMap.get(row.title) ?? [];
        const allChunkIds = [...sceneChunkIds, ...topicChunkIds];
        if (allChunkIds.length > 0) {
          await this.prisma.trainingTopicChunk.createMany({
            data: allChunkIds.map((chunkId, i) => ({ topicId: topic.id, chunkId, sortOrder: i })),
            skipDuplicates: true,
          });
        }

        topicIds.push(topic.id);
        topicIdMap.set(row.title, topic.id);
        if (inkScriptId) {
          await this.prisma.inkScript.update({
            where: { id: inkScriptId },
            data: { topicId: topic.id },
          }).catch(() => {});
        }
      }

      // 11. 导入句型
      for (const row of patternRows) {
        const pattern = await this.prisma.sentencePattern.upsert({
          where: { pattern: row.pattern },
          create: {
            pattern: row.pattern,
            meaning: row.meaning || null,
            difficulty: row.difficulty || 'L1',
          },
          update: {},
        });
        // 关联到话题
        const topicTitle = row.topic_title || row.scene_title;
        const topicId = topicIds.find((_id, i) => topicRows[i]?.title === topicTitle || topicRows[i]?.scene_title === topicTitle);
        if (topicId) {
          await this.prisma.trainingTopicSentencePattern.create({
            data: { topicId, patternId: pattern.id, sortOrder: parseInt(row.sort_order) || 0 },
          }).catch(() => {});  // skip duplicates
        }
      }

      // 12. 导入剧本关卡
      for (const row of epRows) {
        const episode = await this.prisma.storyEpisode.create({
          data: {
            sceneId: scene.id,
            chapterKey: row.chapter_id || 'default',
            chapterName: row.chapter_title || 'Default',
            sortOrder: parseInt(row.episode_order || '1'),
            title: row.title,
            requiredOutputLevel: row.required_output_level || 'L1',
            requiredUserLevel: parseInt(row.required_user_level || '1') || 1,
            requiredVocabularyCount: parseInt(row.vocab_required_count || '6'),
            totalVocabularyCount: parseInt(row.vocab_total_count || '10'),
            requiredChunkCount: parseInt(row.chunk_required_count || '6'),
            totalChunkCount: parseInt(row.chunk_total_count || '10'),
            objectives: this.parseObjectives(row.objectives_json),
            requiredObjectiveCount: parseInt(row.pass_objective_count || '3'),
            requiredUsedChunkCount: parseInt(row.pass_chunk_count || '2'),
            requiresRetell: false,
            minimumTurnCount: parseInt(row.pass_min_dialogues || '3'),
            characterName: row.npc_name || '',
            characterRole: row.npc_role || '',
            isPreview: row.is_preview === 'true',
            rewards: this.parseJsonSafe(row.rewards_json),
          },
        });

        // 关联词汇和句块（关卡级共享全部资源池）
        const allEpisodeVocabIds = [
          ...new Set([
            ...topicVocabMap.values(),
            ...sceneVocabMap.values(),
          ].flat()),
        ];
        if (allEpisodeVocabIds.length > 0) {
          await this.prisma.storyEpisodeVocabulary.createMany({
            data: allEpisodeVocabIds.map((vocabId, i) => ({ episodeId: episode.id, vocabId, sortOrder: i })),
            skipDuplicates: true,
          });
        }
        const allEpisodeChunkIds = [
          ...new Set([
            ...topicChunkMap.values(),
            ...sceneChunkMap.values(),
          ].flat()),
        ];
        if (allEpisodeChunkIds.length > 0) {
          await this.prisma.storyEpisodeChunk.createMany({
            data: allEpisodeChunkIds.map((chunkId, i) => ({ episodeId: episode.id, chunkId, sortOrder: i })),
            skipDuplicates: true,
          });
        }
      }

      // 12b. 导入 FileAsset 记录（COS 跨环境共用，只需同步 DB 记录）
      const audioIdMap = new Map<string, string>(); // oldAssetId → newAssetId
      const fileAssetsPath = join(pkgDir, 'file_assets.json');
      if (existsSync(fileAssetsPath)) {
        const records: Array<{
          id: string; sha256: string; bucket: string; region: string; cosKey: string;
          group: string; size: number; mimeType: string; filename: string;
        }> = JSON.parse(readFileSync(fileAssetsPath, 'utf-8'));
        for (const rec of records) {
          try {
            // 按 sha256 去重：已存在则直接映射，不存在则创建
            const existing = await this.prisma.fileAsset.findUnique({
              where: { sha256: rec.sha256 },
              select: { id: true },
            });
            if (existing) {
              audioIdMap.set(rec.id, existing.id);
              continue;
            }
            // cosKey 可能冲突（不同环境但同一 COS），用 sha256 做 upsert
            const created = await this.prisma.fileAsset.upsert({
              where: { sha256: rec.sha256 },
              create: {
                sha256: rec.sha256,
                bucket: rec.bucket,
                region: rec.region,
                cosKey: rec.cosKey,
                group: rec.group as FileAssetGroup,
                size: rec.size,
                mimeType: rec.mimeType,
                filename: rec.filename,
              },
              update: {
                // 如果记录已存在（by sha256），确保 cosKey 等字段同步
                cosKey: rec.cosKey,
                group: rec.group as FileAssetGroup,
              },
            });
            audioIdMap.set(rec.id, created.id);
          } catch (err: any) {
            console.warn(`[import] upsert FileAsset ${rec.id}: ${err.message}`);
          }
        }
        if (audioIdMap.size > 0) {
          console.log(`[import] synced ${audioIdMap.size} FileAsset records`);
        }
      }

      // 13. 导入 warmup_pipeline（含 audioAssetId 映射）
      let warmupMatched = 0;
      for (const [topicTitle, pipelineData] of Object.entries(warmupPipeline)) {
        let topicId = topicIdMap.get(topicTitle);
        if (!topicId) {
          for (const [title, id] of topicIdMap) {
            if (title.includes(topicTitle) || topicTitle.includes(title)) {
              topicId = id;
              break;
            }
          }
        }
        if (topicId) {
          // 替换 audioAssetId 为新环境的 ID
          if (audioIdMap.size > 0) {
            const pipeline = (pipelineData as any).outputTraining?.pipeline;
            if (Array.isArray(pipeline)) {
              remapAudioAssetIds(pipeline, audioIdMap);
            }
          }
          await this.prisma.trainingTopic.update({
            where: { id: topicId },
            data: { metadata: pipelineData as any },
          });
          warmupMatched++;
        }
      }
      if (warmupMatched > 0) console.log(`  ✓ ${warmupMatched}/${Object.keys(warmupPipeline).length} 个知识点练习 pipeline 已匹配`);

      const contentPrepareTask = await this.adminTasksService.enqueueContentPrepare(scene.id, session.user.id);

      return {
        code: 200,
        message: `数据包 "${packageDirName}" 导入成功`,
        data: {
          sceneId: scene.id,
          sceneTitle: scene.title,
          vocabCount: vocabRows.length,
          chunkCount: chunkRows.length,
          topicCount: topicRows.length,
          patternCount: patternRows.length,
          episodeCount: epRows.length,
          warmupTopics: warmupMatched,
          contentPrepareTaskId: contentPrepareTask.id,
        },
      };
    } finally {
      // 清理临时文件
      try { if (existsSync(zipPath)) rmSync(zipPath); } catch {}
      try { if (existsSync(tmpDir)) rmSync(tmpDir, { recursive: true }); } catch {}
    }
  }

  @Post(':sceneId/prepare-content')
  async prepareContent(@Req() req: Request, @Param('sceneId') sceneId: string) {
    const session = await this.requireAdmin(req);
    const task = await this.adminTasksService.enqueueContentPrepare(sceneId, session.user.id);
    return {
      taskId: task.id,
      status: task.status,
    };
  }

  // ════════════════════════════════════════════════════════════
  // 导出数据包
  // ════════════════════════════════════════════════════════════

  @Get(':sceneId/export')
  async exportPackage(
    @Req() req: Request,
    @Res() res: Response,
    @Param('sceneId') sceneId: string,
  ) {
    await this.requireAdmin(req);

    const scene = await this.prisma.scene.findUnique({
      where: { id: sceneId },
      include: {
        category: true,
        trainingTopics: {
          orderBy: { sortOrder: 'asc' },
          include: {
            topicPatterns: { include: { pattern: true } },
            topicVocabs: { include: { vocab: true } },
            activeChunks: { include: { chunk: true } },
          },
        },
        storyEpisodes: {
          orderBy: { sortOrder: 'asc' },
          include: {
            chunks: { include: { chunk: true } },
            vocabularies: { include: { vocabulary: true } },
          },
        },
      },
    });
    if (!scene) throw new ForbiddenException('场景不存在');

    // 推断包目录名
    const titleSlug = scene.title
      .normalize('NFKC')
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, '-')
      .replace(/^-+|-+$/g, '') || 'package';
    const dirName = `${scene.packageType}-${titleSlug}`.slice(0, 80);

    const toCsvLine = (values: string[]) => values.map(v => {
      if (v.includes(',') || v.includes('"') || v.includes('\n')) {
        return `"${v.replace(/"/g, '""')}"`;
      }
      return v;
    }).join(',');

    const toJson = (obj: any) => JSON.stringify(obj ?? {});
    const escapeJson = (s: string) => JSON.stringify(s);

    // 1. scenes.csv
    const sceneCsv = toCsvLine(['category_name', 'title', 'location', 'required_output_level', 'required_user_level', 'description', 'package_type']) + '\n' +
      toCsvLine([
        scene.category?.name || '',
        scene.title,
        scene.location,
        scene.requiredOutputLevel,
        String(scene.requiredUserLevel),
        scene.description || '',
        scene.packageType,
      ]);

    // 2. scene_vocabulary.csv - 收集所有 topic 关联的词汇（去重）
    const vocabMap = new Map<string, { word: string; meaning: string; partOfSpeech: string; phoneticUs: string; phoneticUk: string; difficulty: string; description: string; examples: string; sortOrder: string }>();
    for (const topic of scene.trainingTopics) {
      for (const tv of topic.topicVocabs) {
        const v = tv.vocab;
        if (!vocabMap.has(v.id)) {
          vocabMap.set(v.id, {
            word: v.word,
            meaning: v.meaning,
            partOfSpeech: v.partOfSpeech || '',
            phoneticUs: v.phoneticUs || '',
            phoneticUk: v.phoneticUk || '',
            difficulty: v.difficulty,
            description: v.description || '',
            examples: toJson(v.examples),
            sortOrder: String(v.sortOrder),
          });
        }
      }
    }
    let vocabCsv = 'scene_title,topic_title,word,meaning,part_of_speech,phonetic_us,phonetic_uk,difficulty,description,examples_json,sort_order\n';
    for (const [, v] of vocabMap) {
      vocabCsv += toCsvLine([scene.title, '', v.word, v.meaning, v.partOfSpeech, v.phoneticUs, v.phoneticUk, v.difficulty, v.description, escapeJson(v.examples), v.sortOrder]) + '\n';
    }

    // 3. chunks.csv
    const chunkMap = new Map<string, { text: string; meaning: string; category: string; difficulty: string; description: string; examples: string }>();
    for (const topic of scene.trainingTopics) {
      for (const tc of topic.activeChunks) {
        const c = tc.chunk;
        if (!chunkMap.has(c.id)) {
          chunkMap.set(c.id, {
            text: c.text,
            meaning: c.meaning,
            category: c.category || '',
            difficulty: c.difficulty,
            description: c.description || '',
            examples: '[]',
          });
        }
      }
    }
    let chunkCsv = 'scene_title,topic_title,category,text,meaning,difficulty,description,examples_json\n';
    for (const [, c] of chunkMap) {
      chunkCsv += toCsvLine([scene.title, '', c.category, c.text, c.meaning, c.difficulty, c.description, c.examples]) + '\n';
    }

    // 4. training_topics.csv + teaching-docs/*.md
    // 教学文档独立存放，避免大段多行 Markdown 让 CSV 难以维护。
    let topicCsv = 'scene_title,title,prompt_en,prompt_zh,duration_sec,difficulty,description,knowledge_points,teaching_markdown_file,ink_script_key\n';
    const teachingDocuments = new Map<string, string>();
    const usedTeachingFilenames = new Set<string>();
    for (const [index, topic] of scene.trainingTopics.entries()) {
      const teachingFilename = topic.teachingMarkdown
        ? this.createTeachingDocumentFilename(topic.title, index, usedTeachingFilenames)
        : '';
      if (teachingFilename) {
        teachingDocuments.set(teachingFilename, topic.teachingMarkdown);
      }
      topicCsv += toCsvLine([
        scene.title,
        topic.title,
        topic.promptEn,
        topic.promptZh,
        String(topic.suggestedDurationSec),
        topic.difficulty,
        topic.description || '',
        topic.knowledgePoints || '',
        teachingFilename,
        '',
      ]) + '\n';
    }

    // 5. sentence_patterns.csv
    let patternCsv = 'scene_title,topic_title,pattern,meaning,slots,example,difficulty,sort_order\n';
    const seenPatterns = new Set<string>();
    for (const topic of scene.trainingTopics) {
      for (const tp of topic.topicPatterns) {
        if (seenPatterns.has(tp.pattern.id)) continue;
        seenPatterns.add(tp.pattern.id);
        patternCsv += toCsvLine([
          scene.title,
          topic.title,
          tp.pattern.pattern,
          tp.pattern.meaning || '',
          tp.pattern.slots ? toJson(tp.pattern.slots) : '',
          '',
          tp.pattern.difficulty,
          String(tp.sortOrder),
        ]) + '\n';
      }
    }

    // 6. script_episodes.csv
    let epCsv = 'chapter_id,chapter_title,episode_order,title,scene_title,required_output_level,required_user_level,vocab_required_count,vocab_total_count,chunk_required_count,chunk_total_count,objectives_json,pass_objective_count,pass_chunk_count,pass_min_dialogues,npc_name,npc_role,is_preview,ink_script_key,rewards_json\n';
    for (const ep of scene.storyEpisodes) {
      epCsv += toCsvLine([
        ep.chapterKey,
        ep.chapterName,
        String(ep.sortOrder),
        ep.title,
        scene.title,
        ep.requiredOutputLevel,
        String(ep.requiredUserLevel),
        String(ep.requiredVocabularyCount),
        String(ep.totalVocabularyCount),
        String(ep.requiredChunkCount),
        String(ep.totalChunkCount),
        toJson(ep.objectives),
        String(ep.requiredObjectiveCount),
        String(ep.requiredUsedChunkCount),
        String(ep.minimumTurnCount),
        ep.characterName,
        ep.characterRole,
        String(ep.isPreview),
        '',
        toJson(ep.rewards),
      ]) + '\n';
    }

    // 7. episode_chunks.csv
    let epChunkCsv = 'episode_chapter,episode_order,chunk_text_match,sort_order\n';
    for (const ep of scene.storyEpisodes) {
      for (const ec of ep.chunks) {
        epChunkCsv += toCsvLine([ep.chapterKey, String(ep.sortOrder), ec.chunk.text, '0']) + '\n';
      }
    }

    // 8. warmup_pipeline.json
    const warmupData: Record<string, any> = {};
    for (const topic of scene.trainingTopics) {
      if (topic.metadata && (topic.metadata as any).outputTraining) {
        const pipeline = (topic.metadata as any).outputTraining;
        if (pipeline.pipeline?.length > 0) {
          warmupData[topic.title] = { outputTraining: pipeline };
        }
      }
    }
    const warmupJson = JSON.stringify(warmupData, null, 2);

    // 8b. 收集 warmup pipeline 中引用的 FileAsset 记录（COS 跨环境共用，只需同步 DB 记录）
    const fileAssetsExport: Array<{
      id: string; sha256: string; bucket: string; region: string; cosKey: string;
      group: string; size: number; mimeType: string; filename: string;
    }> = [];
    {
      const seenAssetIds = new Set<string>();
      for (const pipelineData of Object.values(warmupData)) {
        const pipeline = (pipelineData as any).outputTraining?.pipeline;
        if (!Array.isArray(pipeline)) continue;
        for (const assetId of collectAudioAssetIds(pipeline)) {
          if (seenAssetIds.has(assetId)) continue;
          seenAssetIds.add(assetId);
          const record = await this.prisma.fileAsset.findUnique({
            where: { id: assetId },
            select: { id: true, sha256: true, bucket: true, region: true, cosKey: true, group: true, size: true, mimeType: true, filename: true },
          });
          if (record) {
            fileAssetsExport.push(record);
          } else {
            console.warn(`[export] FileAsset not found: ${assetId}`);
          }
        }
      }
    }
    if (fileAssetsExport.length > 0) {
      console.log(`[export] exported ${fileAssetsExport.length} FileAsset records`);
    }

    // 9. 打包 ZIP
    const zip = new AdmZip();
    const prefix = `${dirName}/`;
    zip.addFile(prefix + 'scenes.csv', Buffer.from(sceneCsv, 'utf-8'));
    zip.addFile(prefix + 'scene_vocabulary.csv', Buffer.from(vocabCsv, 'utf-8'));
    zip.addFile(prefix + 'chunks.csv', Buffer.from(chunkCsv, 'utf-8'));
    zip.addFile(prefix + 'training_topics.csv', Buffer.from(topicCsv, 'utf-8'));
    for (const [filename, markdown] of teachingDocuments) {
      zip.addFile(prefix + `teaching-docs/${filename}`, Buffer.from(markdown, 'utf-8'));
    }
    zip.addFile(prefix + 'sentence_patterns.csv', Buffer.from(patternCsv, 'utf-8'));
    if (epCsv.split('\n').length > 2) zip.addFile(prefix + 'script_episodes.csv', Buffer.from(epCsv, 'utf-8'));
    if (epChunkCsv.split('\n').length > 2) zip.addFile(prefix + 'episode_chunks.csv', Buffer.from(epChunkCsv, 'utf-8'));
    zip.addFile(prefix + 'warmup_pipeline.json', Buffer.from(warmupJson, 'utf-8'));
    // 导出 FileAsset 记录（COS 共用，只需同步 DB 记录）
    if (fileAssetsExport.length > 0) {
      zip.addFile(prefix + 'file_assets.json', Buffer.from(JSON.stringify(fileAssetsExport, null, 2), 'utf-8'));
    }

    // 导出 Ink 脚本（如果有）
    const topicIds = scene.trainingTopics.map(t => t.id);
    const episodeIds = scene.storyEpisodes.map(e => e.id);
    const inkConditions: any[] = [];
    if (topicIds.length > 0) inkConditions.push({ topicId: { in: topicIds } });
    if (episodeIds.length > 0) inkConditions.push({ episodeId: { in: episodeIds } });
    const inkScripts = inkConditions.length > 0
      ? await this.prisma.inkScript.findMany({ where: { OR: inkConditions } })
      : [];
    if (inkScripts.length > 0) {
      for (const ink of inkScripts) {
        const key = ink.key || `ink_${ink.id}`;
        const filename = `ink-scripts/${key}.ink`;
        zip.addFile(prefix + filename, Buffer.from(ink.inkSource || '', 'utf-8'));
      }
    }

    const zipBuffer = zip.toBuffer();
    const filename = `${dirName}.zip`;

    res.set({
      'Content-Type': 'application/zip',
      'Content-Disposition': `attachment; filename="${encodeURIComponent(filename)}"`,
      'Content-Length': zipBuffer.length,
    });
    res.send(zipBuffer);
  }

  // ════════════════════════════════════════════════════════════
  // 从磁盘更新数据包（读取 prisma/data/packages/ 目录）
  // ════════════════════════════════════════════════════════════

  @Post(':sceneId/update-from-disk')
  async updateFromDisk(
    @Req() req: Request,
    @Param('sceneId') sceneId: string,
  ) {
    await this.requireAdmin(req);

    const scene = await this.prisma.scene.findUnique({ where: { id: sceneId } });
    if (!scene) throw new ForbiddenException('场景不存在');

    // 推断包目录名
    const titleSlug = scene.title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/-+$/g, '')
      .replace(/^-+/, '');
    const dirName = `${scene.packageType}-${titleSlug}`;

    // 查找匹配的包目录
    const packagesDir = pathJoin(process.cwd(), 'prisma', 'data', 'packages');
    const allDirs = existsSync(packagesDir)
      ? readdirSync(packagesDir, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name)
      : [];

    // 精确匹配 + 模糊匹配
    let matchDir = allDirs.find(d => d === dirName);
    if (!matchDir) {
      const keywords = scene.title.toLowerCase().split(/\s+/).filter(k => k.length > 1);
      matchDir = allDirs.find(d => {
        const lower = d.toLowerCase();
        return keywords.some(k => lower.includes(k)) && d.startsWith(scene.packageType + '-');
      });
    }
    if (!matchDir) {
      throw new ForbiddenException(
        `未找到匹配的包目录。推断名: ${dirName}，可用: ${allDirs.join(', ') || '无'}`
      );
    }

    const pkgDir = pathJoin(packagesDir, matchDir);
    const result = await this.importFromDir(pkgDir, matchDir);

    return {
      code: 200,
      message: `已从磁盘目录 "${matchDir}" 更新数据包`,
      data: { oldSceneId: sceneId, newSceneId: result.sceneId, packageDir: matchDir, ...result },
    };
  }

  // ════════════════════════════════════════════════════════════
  // 共享的导入逻辑：从目录读取 CSV 并写入数据库
  // ════════════════════════════════════════════════════════════

  private async importFromDir(pkgDir: string, packageDirName: string) {
    const sceneRows = this.readCsvFile(pkgDir, 'scenes.csv');
    const vocabRows = this.readCsvFile(pkgDir, 'scene_vocabulary.csv');
    const chunkRows = this.readCsvFile(pkgDir, 'chunks.csv');
    const topicRows = this.readCsvFile(pkgDir, 'training_topics.csv');
    const patternRows = this.readCsvFile(pkgDir, 'sentence_patterns.csv');
    const epRows = this.readCsvFile(pkgDir, 'script_episodes.csv');

    let warmupPipeline: Record<string, any> = {};
    const pipelinePath = pathJoin(pkgDir, 'warmup_pipeline.json');
    if (existsSync(pipelinePath)) {
      warmupPipeline = JSON.parse(readFileSync(pipelinePath, 'utf-8'));
    }

    const packageType = resolvePackageType(packageDirName, sceneRows[0]);

    const sceneTitle = sceneRows[0]?.title || packageDirName;
    const existingScene = await this.prisma.scene.findFirst({
      where: { title: sceneTitle, packageType: packageType as any },
    });
    if (existingScene) {
      await this.cleanupScene(existingScene.id);
    }

    const categoryName = sceneRows[0]?.category_name || '';
    let category = await this.prisma.sceneCategory.findFirst({ where: { name: categoryName } });
    if (!category && categoryName) {
      category = await this.prisma.sceneCategory.create({ data: { name: categoryName, sortOrder: 99 } });
    }
    if (!category) throw new ForbiddenException('场景分类不能为空');

    const scene = await this.prisma.scene.create({
      data: {
        category: { connect: { id: category.id } },
        packageType: packageType as any,
        title: sceneTitle,
        location: sceneRows[0]?.location || '',
        description: sceneRows[0]?.description || null,
        requiredOutputLevel: sceneRows[0]?.required_output_level || 'L1',
        requiredUserLevel: parseInt(sceneRows[0]?.required_user_level || '1') || 1,
        isFree: false,
      },
    });

    // 补建 LearningPackage 记录
    await this.prisma.learningPackage.upsert({
      where: { sceneId_version: { sceneId: scene.id, version: 1 } },
      create: {
        sceneId: scene.id, version: 1,
        title: `${scene.title} v1`,
        type: packageType as any,
        status: 'draft',
        buildLog: 'Imported from admin data package.',
      },
      update: {
        title: `${scene.title} v1`,
        type: packageType as any,
        buildLog: 'Re-imported from admin data package.',
      },
    });

    const topicVocabMap2 = new Map<string, string[]>();
    const sceneVocabMap2 = new Map<string, string[]>();
    for (const row of vocabRows) {
      const vocab = await this.prisma.vocabulary.upsert({
        where: { word: row.word },
        create: { word: row.word, meaning: row.meaning, partOfSpeech: row.part_of_speech || null, difficulty: row.difficulty || 'L1', sortOrder: parseInt(row.sort_order) || 0 },
        update: { meaning: row.meaning },
      });
      if (row.topic_title) {
        const ids = topicVocabMap2.get(row.topic_title) ?? [];
        ids.push(vocab.id);
        topicVocabMap2.set(row.topic_title, ids);
      } else {
        const ids = sceneVocabMap2.get(row.scene_title) ?? [];
        ids.push(vocab.id);
        sceneVocabMap2.set(row.scene_title, ids);
      }
    }

    const topicChunkMap2 = new Map<string, string[]>();
    const sceneChunkMap2 = new Map<string, string[]>();
    for (const row of chunkRows) {
      const chunk = await this.prisma.chunk.upsert({
        where: { text: row.text },
        create: { text: row.text, meaning: row.meaning, category: row.category || '', difficulty: row.difficulty || 'L2' },
        update: { meaning: row.meaning, category: row.category || '' },
      });
      if (row.topic_title) {
        const ids = topicChunkMap2.get(row.topic_title) ?? [];
        ids.push(chunk.id);
        topicChunkMap2.set(row.topic_title, ids);
      } else {
        const ids = sceneChunkMap2.get(row.scene_title) ?? [];
        ids.push(chunk.id);
        sceneChunkMap2.set(row.scene_title, ids);
      }
    }

    const topicIds: string[] = [];
    const topicIdMap = new Map<string, string>();
    const inkKeyToId = new Map<string, string>();
    const inkDir = pathJoin(pkgDir, 'ink-scripts');
    if (existsSync(inkDir)) {
      try {
        const inkFiles = readdirSync(inkDir).filter((f: string) => f.endsWith('.ink'));
        for (const file of inkFiles) {
          const raw = readFileSync(pathJoin(inkDir, file), 'utf-8');
          const frontMatch = raw.match(/^---\n([\s\S]*?)\n---/);
          let key = file.replace(/\.ink$/, '');
          let title = key;
          if (frontMatch) {
            const fm = frontMatch[1];
            const km = fm.match(/^key:\s*(.+)$/m);
            const tm = fm.match(/^title:\s*(.+)$/m);
            if (km) key = km[1].trim();
            if (tm) title = tm[1].trim();
          }
          const ink = await this.prisma.inkScript.upsert({
            where: { key },
            create: { key, title, scriptType: 'practice', inkSource: raw, inkJson: {} },
            update: { title, scriptType: 'practice', inkSource: raw },
          });
          inkKeyToId.set(key, ink.id);
        }
      } catch { /* no ink dir or parse error */ }
    }
    for (const row of topicRows) {
      const inkScriptId = row.ink_script_key?.trim()
        ? inkKeyToId.get(row.ink_script_key.trim()) ?? null
        : null;
      const topic = await this.prisma.trainingTopic.create({
        data: {
          sceneId: scene.id, type: 'daily',
          title: row.title, promptEn: row.prompt_en || '', promptZh: row.prompt_zh || '',
          suggestedDurationSec: parseInt(row.duration_sec || '60'), difficulty: row.difficulty || 'L2',
          description: row.description || null, knowledgePoints: row.knowledge_points || null,
          teachingMarkdown: this.readTeachingMarkdown(pkgDir, row),
          inkScriptId,
          sortOrder: topicIds.length,
        },
      });
      topicIdMap.set(row.title, topic.id);
      if (inkScriptId) {
        await this.prisma.inkScript.update({
          where: { id: inkScriptId },
          data: { topicId: topic.id },
        }).catch(() => {});
      }
      const sceneVocabIds2 = sceneVocabMap2.get(sceneTitle) ?? [];
      const topicVocabIds2 = topicVocabMap2.get(row.title) ?? [];
      const allVocabs = [...new Set([...sceneVocabIds2, ...topicVocabIds2])];
      if (allVocabs.length) await this.prisma.trainingTopicVocab.createMany({ data: allVocabs.map((v, i) => ({ topicId: topic.id, vocabId: v, sortOrder: i })), skipDuplicates: true });
      const sceneChunkIds2 = sceneChunkMap2.get(sceneTitle) ?? [];
      const topicChunkIds2 = topicChunkMap2.get(row.title) ?? [];
      const allChunks = [...sceneChunkIds2, ...topicChunkIds2];
      if (allChunks.length) await this.prisma.trainingTopicChunk.createMany({ data: allChunks.map((c, i) => ({ topicId: topic.id, chunkId: c, sortOrder: i })), skipDuplicates: true });
      topicIds.push(topic.id);
    }

    for (const row of patternRows) {
      const pattern = await this.prisma.sentencePattern.upsert({
        where: { pattern: row.pattern },
        create: { pattern: row.pattern, meaning: row.meaning || null, difficulty: row.difficulty || 'L1' },
        update: {},
      });
      const topicId = topicIds.find((_id, i) => topicRows[i]?.title === (row.topic_title || row.scene_title));
      if (topicId) {
        await this.prisma.trainingTopicSentencePattern.create({
          data: { topicId, patternId: pattern.id, sortOrder: parseInt(row.sort_order) || 0 },
        }).catch(() => {});
      }
    }

    for (const row of epRows) {
      const episode = await this.prisma.storyEpisode.create({
        data: {
          sceneId: scene.id, chapterKey: row.chapter_id || 'default', chapterName: row.chapter_title || 'Default',
          sortOrder: parseInt(row.episode_order || '1'), title: row.title,
          requiredOutputLevel: row.required_output_level || 'L1', requiredUserLevel: parseInt(row.required_user_level || '1') || 1,
          requiredVocabularyCount: parseInt(row.vocab_required_count || '6'), totalVocabularyCount: parseInt(row.vocab_total_count || '10'),
          requiredChunkCount: parseInt(row.chunk_required_count || '6'), totalChunkCount: parseInt(row.chunk_total_count || '10'),
          objectives: this.parseObjectives(row.objectives_json),
          requiredObjectiveCount: parseInt(row.pass_objective_count || '3'), requiredUsedChunkCount: parseInt(row.pass_chunk_count || '2'),
          requiresRetell: false, minimumTurnCount: parseInt(row.pass_min_dialogues || '3'),
          characterName: row.npc_name || '', characterRole: row.npc_role || '',
          isPreview: row.is_preview === 'true',
          rewards: this.parseJsonSafe(row.rewards_json),
        },
      });
      const allEpVocabs = [...new Set([...topicVocabMap2.values(), ...sceneVocabMap2.values()].flat())];
      if (allEpVocabs.length) await this.prisma.storyEpisodeVocabulary.createMany({ data: allEpVocabs.map((v, i) => ({ episodeId: episode.id, vocabId: v, sortOrder: i })), skipDuplicates: true });
      const allEpChunks = [...new Set([...topicChunkMap2.values(), ...sceneChunkMap2.values()].flat())];
      if (allEpChunks.length) await this.prisma.storyEpisodeChunk.createMany({ data: allEpChunks.map((c, i) => ({ episodeId: episode.id, chunkId: c, sortOrder: i })), skipDuplicates: true });
    }

    let warmupMatched = 0;
    for (const [topicTitle, pipelineData] of Object.entries(warmupPipeline)) {
      let tid = topicIdMap.get(topicTitle);
      if (!tid) {
        for (const [title, id] of topicIdMap) {
          if (title.includes(topicTitle) || topicTitle.includes(title)) { tid = id; break; }
        }
      }
      if (tid) { await this.prisma.trainingTopic.update({ where: { id: tid }, data: { metadata: pipelineData as any } }); warmupMatched++; }
    }
    if (warmupMatched > 0) console.log(`  ✓ ${warmupMatched}/${Object.keys(warmupPipeline).length} 个知识点练习 pipeline 已匹配`);

    return {
      sceneId: scene.id, sceneTitle: scene.title,
      vocabCount: vocabRows.length, chunkCount: chunkRows.length,
      topicCount: topicRows.length, patternCount: patternRows.length,
      episodeCount: epRows.length, warmupTopics: warmupMatched,
    };
  }

  // ════════════════════════════════════════════════════════════
  // 删除场景（含级联清理）
  // ════════════════════════════════════════════════════════════

  @Delete(':sceneId')
  async deleteScene(
    @Req() req: Request,
    @Param('sceneId') sceneId: string,
  ) {
    await this.requireAdmin(req);
    const scene = await this.prisma.scene.findUnique({ where: { id: sceneId } });
    if (!scene) throw new ForbiddenException('场景不存在');
    await this.cleanupScene(sceneId);
    return { code: 200, message: `已删除 "${scene.title}"` };
  }
}
