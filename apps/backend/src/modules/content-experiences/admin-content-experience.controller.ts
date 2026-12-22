import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Param,
  Patch,
  Post,
  Put,
  Req,
} from '@nestjs/common';
import type { Request } from 'express';
import { requireAuthSession } from '../auth/session.util';
import { ContentExperienceService } from './content-experience.service';
import {
  AssignPackageGroupDto,
  AttachEpubDto,
  DialogueMarkdownAiDto,
  GenerateDialogueTeachingDocumentDto,
  GenerateDialogueReferencesDto,
  GenerateWritingTeachingDocumentDto,
  GenerateReadingTeachingDocumentDto,
  GenerateListeningTeachingDocumentDto,
  GenerateReadingTopicDto,
  GenerateTranslationSupportDto,
  GenerateTranslationTeachingDocumentDto,
  GenerateWritingSupportDto,
  CreatePackageGroupDto,
  GenerateWritingTopicDto,
  UpdatePackageGroupDto,
  UpdateSceneKnowledgeDto,
} from './dto/content-experience.dto';

@Controller('admin/content-experiences')
export class AdminContentExperienceController {
  constructor(private readonly experiences: ContentExperienceService) {}

  private async requireAdmin(req: Request) {
    const session = await requireAuthSession(req);
    if ((session.user as any)?.role !== 'admin') throw new ForbiddenException('需要管理员权限');
    return session;
  }

  private async requireManager(req: Request) {
    const session = await requireAuthSession(req);
    const role = (session.user as any)?.role;
    if (role !== 'admin' && role !== 'creator') throw new ForbiddenException('需要创作者或管理员权限');
    return session;
  }

  private ownerId(session: any) {
    return session.user.role === 'admin' ? undefined : session.user.id;
  }

  @Get('groups')
  async listGroups(@Req() req: Request) {
    const session = await this.requireManager(req);
    return this.experiences.listGroups(this.ownerId(session));
  }

  @Post('groups')
  async createGroup(@Req() req: Request, @Body() dto: CreatePackageGroupDto) {
    const session = await this.requireManager(req);
    return this.experiences.createGroup(session.user.id, dto);
  }

  @Patch('groups/:id')
  async updateGroup(@Req() req: Request, @Param('id') id: string, @Body() dto: UpdatePackageGroupDto) {
    const session = await this.requireManager(req);
    return this.experiences.updateGroup(session.user.id, id, dto, this.ownerId(session));
  }

  @Delete('groups/:id')
  async deleteGroup(@Req() req: Request, @Param('id') id: string) {
    const session = await this.requireManager(req);
    return this.experiences.deleteGroup(session.user.id, id, this.ownerId(session));
  }

  @Get('scenes/:sceneId')
  async getScene(@Req() req: Request, @Param('sceneId') sceneId: string) {
    const session = await this.requireManager(req);
    return this.experiences.getSceneExperienceAdmin(sceneId, this.ownerId(session));
  }

  @Put('scenes/:sceneId/group')
  async assignGroup(
    @Req() req: Request,
    @Param('sceneId') sceneId: string,
    @Body() dto: AssignPackageGroupDto,
  ) {
    const session = await this.requireManager(req);
    return this.experiences.assignSceneGroup(sceneId, dto, this.ownerId(session));
  }

  @Put('scenes/:sceneId/knowledge')
  async updateKnowledge(
    @Req() req: Request,
    @Param('sceneId') sceneId: string,
    @Body() dto: UpdateSceneKnowledgeDto,
  ) {
    const session = await this.requireManager(req);
    return this.experiences.updateSceneKnowledge(sceneId, dto, this.ownerId(session));
  }

  @Post('scenes/:sceneId/epub')
  async attachEpub(
    @Req() req: Request,
    @Param('sceneId') sceneId: string,
    @Body() dto: AttachEpubDto,
  ) {
    const session = await this.requireManager(req);
    return this.experiences.attachEpub(sceneId, dto.assetId, this.ownerId(session));
  }

  @Post('scenes/:sceneId/writing-topics/ai-draft')
  async generateWritingTopic(
    @Req() req: Request,
    @Param('sceneId') sceneId: string,
    @Body() dto: GenerateWritingTopicDto,
  ) {
    await this.requireAdmin(req);
    return this.experiences.generateWritingTopicDraft(sceneId, dto);
  }

  @Post('scenes/:sceneId/reading-topics/ai-draft')
  async generateReadingTopic(
    @Req() req: Request,
    @Param('sceneId') sceneId: string,
    @Body() dto: GenerateReadingTopicDto,
  ) {
    await this.requireAdmin(req);
    return this.experiences.generateReadingTopicDraft(sceneId, dto);
  }

  @Post('scenes/:sceneId/dialogue-references/ai-draft')
  async generateDialogueReferences(
    @Req() req: Request,
    @Param('sceneId') sceneId: string,
    @Body() dto: GenerateDialogueReferencesDto,
  ) {
    await this.requireAdmin(req);
    return this.experiences.generateDialogueReferences(sceneId, dto);
  }

  /** 润色对话 Markdown（走大模型管理当前激活的 LLM） */
  @Post('scenes/:sceneId/dialogue/polish')
  async polishDialogueMarkdown(
    @Req() req: Request,
    @Param('sceneId') sceneId: string,
    @Body() dto: DialogueMarkdownAiDto,
  ) {
    await this.requireAdmin(req);
    return this.experiences.polishDialogueMarkdown(sceneId, dto);
  }

  /** 根据对话 Markdown 生成教学文档（走大模型管理当前激活的 LLM） */
  @Post('scenes/:sceneId/dialogue/teaching-document')
  async generateDialogueTeachingDocument(
    @Req() req: Request,
    @Param('sceneId') sceneId: string,
    @Body() dto: GenerateDialogueTeachingDocumentDto,
  ) {
    await this.requireAdmin(req);
    return this.experiences.generateDialogueTeachingDocument(sceneId, dto);
  }

  /** 根据普通写作题生成教学文档（含消息文体）。 */
  @Post('scenes/:sceneId/writing/teaching-document')
  async generateWritingTeachingDocument(
    @Req() req: Request,
    @Param('sceneId') sceneId: string,
    @Body() dto: GenerateWritingTeachingDocumentDto,
  ) {
    await this.requireAdmin(req);
    return this.experiences.generateWritingTeachingDocument(sceneId, dto);
  }

  /** 根据阅读材料正文和理解题生成教学文档 */
  @Post('scenes/:sceneId/reading/teaching-document')
  async generateReadingTeachingDocument(
    @Req() req: Request,
    @Param('sceneId') sceneId: string,
    @Body() dto: GenerateReadingTeachingDocumentDto,
  ) {
    await this.requireAdmin(req);
    return this.experiences.generateReadingTeachingDocument(sceneId, dto);
  }

  /** 根据听力字幕生成教学文档，并回填话题说明 / 中英文提示 */
  @Post('scenes/:sceneId/listening/teaching-document')
  async generateListeningTeachingDocument(
    @Req() req: Request,
    @Param('sceneId') sceneId: string,
    @Body() dto: GenerateListeningTeachingDocumentDto,
  ) {
    await this.requireAdmin(req);
    return this.experiences.generateListeningTeachingDocument(sceneId, dto);
  }

  /** 根据翻译原文与参考译文生成教学文档 */
  @Post('scenes/:sceneId/translation/teaching-document')
  async generateTranslationTeachingDocument(
    @Req() req: Request,
    @Param('sceneId') sceneId: string,
    @Body() dto: GenerateTranslationTeachingDocumentDto,
  ) {
    await this.requireAdmin(req);
    return this.experiences.generateTranslationTeachingDocument(sceneId, dto);
  }

  @Post('scenes/:sceneId/writing-support/ai-draft')
  async generateWritingSupport(
    @Req() req: Request,
    @Param('sceneId') sceneId: string,
    @Body() dto: GenerateWritingSupportDto,
  ) {
    await this.requireAdmin(req);
    return this.experiences.generateWritingSupport(sceneId, dto);
  }

  @Post('scenes/:sceneId/translation-support/ai-draft')
  async generateTranslationSupport(
    @Req() req: Request,
    @Param('sceneId') sceneId: string,
    @Body() dto: GenerateTranslationSupportDto,
  ) {
    await this.requireAdmin(req);
    return this.experiences.generateTranslationSupport(sceneId, dto);
  }
}
