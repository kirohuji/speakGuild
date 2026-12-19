import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common'
import { ContentIssueStatus, Prisma } from '@prisma/client'
import { PrismaService } from '../../common/prisma/prisma.service'
import { OperationLogService } from '../operation-log/operation-log.service'
import { AdminContentAiService } from '../admin/admin-content-ai.service'
import { InsightContentService } from '../admin/insight-content.service'
import { DictionaryService } from '../dictionary/dictionary.service'
import { TtsService } from '../tts/tts.service'
import { FileAssetsService } from '../file-assets/file-assets.service'
import type { CreateContentIssueDto } from './dto/create-content-issue.dto'
import { normalizeJudgeAnswer } from '../practice-ai/warmup-judge-target'

export type ContentIssueAction = 'skipped' | 'regenerated' | 'rejected' | 'fix_failed' | 'already_reported'

type PipelineLocateResult = {
  metadata: Record<string, any>
  pipeline: any[]
  stepIndex: number
  itemIndex: number | null
  step: any
  item: Record<string, any>
}

@Injectable()
export class ContentIssueService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly operationLog: OperationLogService,
    private readonly adminAi: AdminContentAiService,
    private readonly insightContent: InsightContentService,
    private readonly dictionary: DictionaryService,
    private readonly tts: TtsService,
    private readonly fileAssets: FileAssetsService,
  ) {}

  async createAndResolve(userId: string, dto: CreateContentIssueDto) {
    if (dto.surface === 'practice' && !['judgment_mismatch', 'bad_prompt_or_answer', 'bad_audio', 'broken_exercise'].includes(dto.issueType)) {
      throw new BadRequestException('练习场景的问题类型不正确')
    }
    if (dto.surface === 'insight' && !['bad_explanation', 'bad_examples', 'bad_word_audio', 'bad_example_audio'].includes(dto.issueType)) {
      throw new BadRequestException('洞察场景的问题类型不正确')
    }

    const reportKey = this.buildReportKey(dto)
    const existing = await this.findExistingOpenIssue(userId, dto)
    if (existing) {
      return {
        issue: existing,
        action: this.actionForExisting(existing.status) as ContentIssueAction,
        patch: null,
        alreadyReported: true,
        reportKey,
      }
    }

    const issue = await this.prisma.contentIssue.create({
      data: {
        userId,
        surface: dto.surface,
        issueType: dto.issueType,
        status: ContentIssueStatus.pending,
        summary: dto.summary?.trim() || null,
        userNote: dto.userNote?.trim() || null,
        sceneId: dto.sceneId || null,
        topicId: dto.topicId || null,
        packId: dto.packId || null,
        contentKind: dto.contentKind || null,
        contentId: dto.contentId || null,
        itemPath: dto.itemPath || null,
        context: {
          ...(dto.context ?? {}),
          reportKey,
        } as Prisma.InputJsonValue,
      },
    })

    this.operationLog.record({
      userId,
      action: 'content_issue.submit',
      summary: '提交内容纠错',
      targetType: 'content_issue',
      targetId: issue.id,
      meta: { surface: dto.surface, issueType: dto.issueType, topicId: dto.topicId, contentId: dto.contentId, reportKey },
    })

    try {
      if (dto.surface === 'practice') {
        const result = await this.resolvePractice(userId, issue.id, dto)
        return { ...result, alreadyReported: false, reportKey }
      }
      const result = await this.resolveInsight(userId, issue.id, dto)
      return { ...result, alreadyReported: false, reportKey }
    } catch (error: any) {
      const message = error?.message || '修复失败'
      const failed = await this.prisma.contentIssue.update({
        where: { id: issue.id },
        data: {
          status: ContentIssueStatus.fix_failed,
          errorMessage: message,
          verifyResult: { confirmed: false, reason: message } as Prisma.InputJsonValue,
        },
      })
      this.operationLog.record({
        userId,
        action: 'content_issue.fix',
        summary: '内容纠错修复失败',
        targetType: 'content_issue',
        targetId: issue.id,
        meta: { error: message },
      })
      return { issue: failed, action: 'fix_failed' as ContentIssueAction, patch: null, alreadyReported: false, reportKey }
    }
  }

  /** 当前用户在某话题下已提交过的纠错指纹（用于前端锁定报错入口） */
  async listMyReportKeys(userId: string, params?: { topicId?: string; surface?: string }) {
    const where: Prisma.ContentIssueWhereInput = {
      userId,
      status: { not: ContentIssueStatus.rejected },
    }
    if (params?.topicId) where.topicId = params.topicId
    if (params?.surface) where.surface = params.surface
    const rows = await this.prisma.contentIssue.findMany({
      where,
      select: {
        id: true,
        surface: true,
        topicId: true,
        contentId: true,
        contentKind: true,
        status: true,
        context: true,
        createdAt: true,
      },
      orderBy: { createdAt: 'desc' },
      take: 500,
    })
    const keys = rows.map((row) => {
      const fromContext = row.context && typeof row.context === 'object' && !Array.isArray(row.context)
        ? String((row.context as any).reportKey || '')
        : ''
      return fromContext || this.buildReportKey({
        surface: row.surface as CreateContentIssueDto['surface'],
        topicId: row.topicId || undefined,
        contentId: row.contentId || undefined,
        contentKind: row.contentKind || undefined,
        context: (row.context && typeof row.context === 'object' ? row.context : {}) as Record<string, unknown>,
      })
    }).filter(Boolean)
    return { keys: [...new Set(keys)], items: rows }
  }

  private actionForExisting(status: ContentIssueStatus): ContentIssueAction {
    if (status === ContentIssueStatus.fixed) return 'skipped'
    if (status === ContentIssueStatus.rejected) return 'rejected'
    if (status === ContentIssueStatus.fix_failed) return 'fix_failed'
    return 'already_reported'
  }

  private buildReportKey(dto: Pick<CreateContentIssueDto, 'surface' | 'topicId' | 'contentId' | 'contentKind' | 'context'>): string {
    const promptIndex = this.readPromptIndex(dto as CreateContentIssueDto)
    const contentId = (dto.contentId || '').trim() || 'unknown'
    if (dto.surface === 'insight') {
      return `insight:${dto.contentKind || 'content'}:${contentId}`
    }
    const topicId = (dto.topicId || '').trim() || 'unknown'
    const idx = promptIndex == null ? 'step' : String(promptIndex)
    return `practice:${topicId}:${contentId}:${idx}`
  }

  private async findExistingOpenIssue(userId: string, dto: CreateContentIssueDto) {
    const promptIndex = this.readPromptIndex(dto)
    const where: Prisma.ContentIssueWhereInput = {
      userId,
      surface: dto.surface,
      status: { not: ContentIssueStatus.rejected },
    }
    if (dto.topicId) where.topicId = dto.topicId
    if (dto.contentId) where.contentId = dto.contentId
    if (dto.surface === 'insight' && dto.contentKind) where.contentKind = dto.contentKind

    const candidates = await this.prisma.contentIssue.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: 20,
    })
    if (!candidates.length) return null

    // 精确匹配 promptIndex / itemId，避免同 step 不同小题误伤
    const itemId = typeof dto.context?.itemId === 'string' ? dto.context.itemId : null
    for (const row of candidates) {
      const ctx = (row.context && typeof row.context === 'object' && !Array.isArray(row.context))
        ? row.context as Record<string, unknown>
        : {}
      const rowKey = typeof ctx.reportKey === 'string' ? ctx.reportKey : ''
      if (rowKey && rowKey === this.buildReportKey(dto)) return row
      const rowPromptIndex = typeof ctx.promptIndex === 'number'
        ? ctx.promptIndex
        : typeof ctx.promptIndex === 'string' && /^\d+$/.test(ctx.promptIndex)
          ? Number(ctx.promptIndex)
          : null
      const rowItemId = typeof ctx.itemId === 'string' ? ctx.itemId : null
      if (itemId && rowItemId && itemId === rowItemId) return row
      if (promptIndex != null && rowPromptIndex != null && promptIndex === rowPromptIndex) return row
      if (promptIndex == null && rowPromptIndex == null && dto.contentId && row.contentId === dto.contentId) return row
    }
    return null
  }

  async findAll(params: {
    status?: string
    surface?: string
    issueType?: string
    page?: number
    pageSize?: number
  }) {
    const page = params.page ?? 1
    const pageSize = params.pageSize ?? 20
    const where: Prisma.ContentIssueWhereInput = {}
    if (params.status) where.status = params.status as ContentIssueStatus
    if (params.surface) where.surface = params.surface
    if (params.issueType) where.issueType = params.issueType
    const skip = (page - 1) * pageSize
    const [items, total] = await Promise.all([
      this.prisma.contentIssue.findMany({
        where,
        include: { user: { select: { id: true, name: true, email: true } } },
        orderBy: { createdAt: 'desc' },
        skip,
        take: pageSize,
      }),
      this.prisma.contentIssue.count({ where }),
    ])
    const enriched = await Promise.all(items.map(async (issue) => ({
      ...issue,
      coords: await this.resolveIssueCoords(issue, { light: true }),
    })))
    return { items: enriched, total, page, pageSize }
  }

  async findOne(id: string) {
    const issue = await this.prisma.contentIssue.findUnique({
      where: { id },
      include: { user: { select: { id: true, name: true, email: true } } },
    })
    if (!issue) throw new NotFoundException('内容纠错记录不存在')
    return {
      ...issue,
      coords: await this.resolveIssueCoords(issue),
    }
  }

  /** 管理员：按当前题库坐标强制重新生成并写回 */
  async adminRegenerate(adminUserId: string, issueId: string) {
    const issue = await this.prisma.contentIssue.findUnique({ where: { id: issueId } })
    if (!issue) throw new NotFoundException('内容纠错记录不存在')

    const dto = this.issueToDto(issue)
    try {
      if (issue.surface === 'practice') {
        const result = await this.resolvePractice(adminUserId, issueId, dto, { forceFix: true })
        return { issue: await this.findOne(issueId), action: result.action, patch: result.patch }
      }
      const result = await this.resolveInsight(adminUserId, issueId, dto)
      return { issue: await this.findOne(issueId), action: result.action, patch: result.patch }
    } catch (error: any) {
      const message = error?.message || '重新生成失败'
      await this.prisma.contentIssue.update({
        where: { id: issueId },
        data: {
          status: ContentIssueStatus.fix_failed,
          errorMessage: message,
        },
      })
      this.operationLog.record({
        userId: adminUserId,
        action: 'content_issue.fix',
        summary: '管理员重新生成失败',
        targetType: 'content_issue',
        targetId: issueId,
        meta: { error: message },
      })
      throw error
    }
  }

  /** 管理员：标记为未确认 / 关闭纠错 */
  async adminReject(adminUserId: string, issueId: string, reason?: string) {
    const issue = await this.prisma.contentIssue.findUnique({ where: { id: issueId } })
    if (!issue) throw new NotFoundException('内容纠错记录不存在')
    const updated = await this.prisma.contentIssue.update({
      where: { id: issueId },
      data: {
        status: ContentIssueStatus.rejected,
        errorMessage: reason?.trim() || issue.errorMessage,
        fixedAt: null,
      },
    })
    this.operationLog.record({
      userId: adminUserId,
      action: 'content_issue.verify',
      summary: '管理员驳回内容纠错',
      targetType: 'content_issue',
      targetId: issueId,
      meta: { reason: reason || null },
    })
    return { ...updated, coords: await this.resolveIssueCoords(updated) }
  }

  // ── practice ──────────────────────────────────────────────

  private async resolvePractice(
    userId: string,
    issueId: string,
    dto: CreateContentIssueDto,
    options?: { forceFix?: boolean },
  ) {
    if (!dto.topicId) throw new BadRequestException('练习纠错需要 topicId')

    const located = await this.locatePipelineItem(dto.topicId, dto)
    const beforeSnapshot = structuredClone(located.item)
    const verify = this.verifyPracticeIssue(dto, located.item, located.step)

    this.operationLog.record({
      userId,
      action: 'content_issue.verify',
      summary: verify.confirmed ? '核实确认题目有问题' : '核实未确认题目问题',
      targetType: 'content_issue',
      targetId: issueId,
      meta: verify,
    })

    if (!verify.confirmed && !options?.forceFix) {
      const rejected = await this.prisma.contentIssue.update({
        where: { id: issueId },
        data: {
          status: ContentIssueStatus.rejected,
          beforeSnapshot: beforeSnapshot as Prisma.InputJsonValue,
          verifyResult: verify as Prisma.InputJsonValue,
        },
      })
      return { issue: rejected, action: 'rejected' as ContentIssueAction, patch: null }
    }

    await this.prisma.contentIssue.update({
      where: { id: issueId },
      data: {
        status: ContentIssueStatus.verified,
        beforeSnapshot: beforeSnapshot as Prisma.InputJsonValue,
        verifyResult: {
          ...verify,
          confirmed: true,
          forcedByAdmin: Boolean(options?.forceFix && !verify.confirmed),
        } as Prisma.InputJsonValue,
      },
    })

    const fixedItem = await this.rewriteLocatedPracticeItem(userId, located, dto)
    await this.writePipelineItem(dto.topicId, located, fixedItem, userId)

    const fixed = await this.prisma.contentIssue.update({
      where: { id: issueId },
      data: {
        status: ContentIssueStatus.fixed,
        afterSnapshot: fixedItem as Prisma.InputJsonValue,
        fixedAt: new Date(),
        errorMessage: null,
      },
    })

    this.operationLog.record({
      userId,
      action: 'content_issue.fix',
      summary: options?.forceFix ? '管理员重新生成并写回题库' : '练习题已修复并写回题库',
      targetType: 'content_issue',
      targetId: issueId,
      meta: {
        topicId: dto.topicId,
        itemPath: dto.itemPath,
        contentId: dto.contentId,
        stepIndex: located.stepIndex,
        itemIndex: located.itemIndex,
      },
    })

    return { issue: fixed, action: 'skipped' as ContentIssueAction, patch: fixedItem }
  }

  private async rewriteLocatedPracticeItem(
    userId: string,
    located: PipelineLocateResult,
    dto: CreateContentIssueDto,
  ) {
    if (dto.issueType === 'bad_audio') {
      return this.fixPracticeAudio(userId, located.item, dto)
    }

    const teaching = this.readStepTeachingTarget(located.step, dto)
    const formLabel = this.extractFormLabel(located.item)
      || (located.itemIndex != null && Array.isArray(located.step?.items)
        ? this.extractFormLabel(located.step.items[located.itemIndex])
        : null)
      || this.inferFormLabelFromSiblings(located)
    const parentStep = {
      id: located.step?.id ?? null,
      type: located.step?.type ?? null,
      title: located.step?.title ?? null,
      pattern: located.step?.pattern ?? null,
      patternMeaning: located.step?.patternMeaning ?? null,
      chunk: located.step?.chunk ?? null,
      chunkMeaning: located.step?.chunkMeaning ?? null,
      vocabWord: located.step?.vocabWord ?? null,
      vocabMeaning: located.step?.vocabMeaning ?? null,
      direction: located.step?.direction ?? null,
      stepIndex: located.stepIndex,
      itemIndex: located.itemIndex,
      requiredFormLabel: formLabel,
      siblingCount: Array.isArray(located.step?.items) ? located.step.items.length : null,
      siblingFormLabels: Array.isArray(located.step?.items)
        ? located.step.items.map((it: any, idx: number) => ({
          index: idx,
          label: this.extractFormLabel(it),
          preview: String(it?.zh ?? it?.en ?? it?.answer ?? '').slice(0, 80),
          isCurrent: idx === located.itemIndex,
        }))
        : [],
    }

    const avoidSentences = this.collectPipelineAvoidSentences(located.pipeline, located)

    let fixedItem = await this.adminAi.rewriteWarmupPipelineItem({
      stepType: located.step?.type ?? (dto.context?.stepType as string | undefined),
      item: located.item,
      targetText: teaching.text || this.readTargetText(located.item, dto),
      requiredWords: this.readRequiredWords(located.item, dto),
      issueType: dto.issueType,
      userNote: dto.userNote,
      context: dto.context ?? null,
      parentStep,
      avoidSentences,
    })

    const oldEn = this.readItemEnglish(located.item)
    const newEn = this.readItemEnglish(fixedItem)
    if (oldEn && newEn && normalizeJudgeAnswer(oldEn) !== normalizeJudgeAnswer(newEn)) {
      try {
        fixedItem = this.isSentenceDecompositionItem(fixedItem)
          ? await this.fixDecompositionAudio(fixedItem, dto)
          : await this.fixPracticeAudio(userId, fixedItem, dto)
      } catch {
        // 文本修复优先；音频失败不阻断
      }
    }
    return fixedItem
  }

  /** 收集本话题 pipeline 已有中英句，供重生时避让（含听辨对子）。 */
  private collectPipelineAvoidSentences(
    pipeline: any[],
    located: PipelineLocateResult,
  ): string[] {
    const out: string[] = []
    const push = (value: unknown) => {
      if (typeof value !== 'string') return
      const text = value.replace(/（[^）]*）/g, '').replace(/\([^)]*\)/g, '').trim()
      if (text.length >= 4) out.push(text)
    }
    const visitItem = (item: any, stepIndex: number, itemIndex: number | null) => {
      const isCurrent = stepIndex === located.stepIndex
        && ((located.itemIndex == null && itemIndex == null)
          || (located.itemIndex != null && itemIndex === located.itemIndex))
      // 当前坏题本身也加入避让：重生不要原样抄回，也不要轻微改写
      push(item?.zh)
      push(item?.en)
      push(item?.answer)
      push(item?.expectedAnswer)
      push(item?.prompt)
      push(item?.fullSentence)
      push(item?.fullSentenceZh)
      if (Array.isArray(item?.levels)) {
        for (const level of item.levels) {
          push(level?.en)
          push(level?.zh)
        }
      }
      if (!isCurrent && item && typeof item === 'object') {
        // no-op: already pushed
      }
    }
    for (let stepIndex = 0; stepIndex < pipeline.length; stepIndex++) {
      const step = pipeline[stepIndex]
      if (!step || typeof step !== 'object') continue
      if (Array.isArray(step.items) && step.items.length) {
        for (let i = 0; i < step.items.length; i++) visitItem(step.items[i], stepIndex, i)
      } else {
        visitItem(step, stepIndex, null)
      }
      if (Array.isArray(step.levels)) {
        for (const level of step.levels) {
          const items = Array.isArray(level?.items) ? level.items : []
          for (let i = 0; i < items.length; i++) visitItem(items[i], stepIndex, i)
          push(level?.en)
          push(level?.zh)
        }
      }
    }
    return [...new Set(out)].slice(0, 80)
  }

  private inferFormLabelFromSiblings(located: PipelineLocateResult): string | null {
    if (located.itemIndex == null || !Array.isArray(located.step?.items)) return null
    const labels = located.step.items.map((it: any) => this.extractFormLabel(it))
    const current = labels[located.itemIndex]
    if (current) return current
    // 坏题常缺标签：按组内常见三态槽位推断
    const known = labels.filter(Boolean)
    if (known.includes('原形') && known.includes('过去式') && known.includes('过去分词')) {
      // 若缺一个槽，就补那个；否则保持与相邻过去式/过去分词错开
      const missing = ['原形', '过去式', '过去分词'].find((label) => !known.includes(label))
      if (missing) return missing
    }
    return null
  }

  private verifyPracticeIssue(
    dto: CreateContentIssueDto,
    item: Record<string, any>,
    step?: Record<string, any>,
  ) {
    const teaching = this.readStepTeachingTarget(step, dto)
    const target = teaching.text || this.readTargetText(item, dto)
    const expected = this.readItemEnglish(item) || String(dto.context?.expectedAnswer ?? '')
    const required = this.readRequiredWords(item, dto)

    if (dto.issueType === 'bad_audio') {
      return { confirmed: true, reason: '题目音频问题按用户举报直接重生', method: 'user_report', target, expected }
    }

    if (dto.issueType === 'judgment_mismatch' || dto.issueType === 'bad_prompt_or_answer') {
      const conflict = this.targetConflictsExpected(target, required, expected)
      if (conflict) {
        return { confirmed: true, reason: conflict, method: 'rule', target, expected, teachingKind: teaching.kind }
      }
      return {
        confirmed: true,
        reason: '规则未直接命中冲突，按用户举报的判题/题干问题执行修复',
        method: 'user_report_with_context',
        target,
        expected,
        teachingKind: teaching.kind,
      }
    }

    if (dto.issueType === 'broken_exercise') {
      return { confirmed: true, reason: '题目损坏/无法作答，按用户举报修复', method: 'user_report', target, expected }
    }

    return { confirmed: false, reason: '无法核实该问题类型', method: 'none', target, expected }
  }

  private readStepTeachingTarget(step: Record<string, any> | null | undefined, dto: CreateContentIssueDto) {
    if (step && typeof step === 'object') {
      if (typeof step.pattern === 'string' && step.pattern.trim()) {
        return { kind: 'pattern' as const, text: step.pattern.trim(), meaning: String(step.patternMeaning ?? '') || null }
      }
      if (typeof step.chunk === 'string' && step.chunk.trim()) {
        return { kind: 'chunk' as const, text: step.chunk.trim(), meaning: String(step.chunkMeaning ?? '') || null }
      }
      if (typeof step.vocabWord === 'string' && step.vocabWord.trim()) {
        return { kind: 'vocab' as const, text: step.vocabWord.trim(), meaning: String(step.vocabMeaning ?? '') || null }
      }
      if (typeof step.sourceText === 'string' && step.sourceText.trim()) {
        return { kind: 'source' as const, text: step.sourceText.trim(), meaning: null }
      }
    }
    const fromContext = this.readTargetText({}, dto)
    return {
      kind: fromContext ? ('target' as const) : null,
      text: fromContext,
      meaning: null,
    }
  }

  private extractFormLabel(item: Record<string, any> | null | undefined) {
    const text = String(item?.answer ?? item?.zh ?? item?.hint ?? '')
    const match = text.match(/（([^）]{1,12})）|\(([^)]{1,12})\)/)
    return match?.[1] || match?.[2] || null
  }

  private issueToDto(issue: {
    surface: string
    issueType: string
    summary?: string | null
    userNote?: string | null
    sceneId?: string | null
    topicId?: string | null
    packId?: string | null
    contentKind?: string | null
    contentId?: string | null
    itemPath?: string | null
    context?: unknown
  }): CreateContentIssueDto {
    return {
      surface: issue.surface as CreateContentIssueDto['surface'],
      issueType: issue.issueType as CreateContentIssueDto['issueType'],
      summary: issue.summary || undefined,
      userNote: issue.userNote || undefined,
      sceneId: issue.sceneId || undefined,
      topicId: issue.topicId || undefined,
      packId: issue.packId || undefined,
      contentKind: issue.contentKind || undefined,
      contentId: issue.contentId || undefined,
      itemPath: issue.itemPath || undefined,
      context: (issue.context && typeof issue.context === 'object' ? issue.context : {}) as Record<string, unknown>,
    }
  }

  private async resolveIssueCoords(issue: {
    packId?: string | null
    sceneId?: string | null
    topicId?: string | null
    contentId?: string | null
    itemPath?: string | null
    contentKind?: string | null
    context?: unknown
    beforeSnapshot?: unknown
    afterSnapshot?: unknown
  }, options?: { light?: boolean }) {
    const ctx = (issue.context && typeof issue.context === 'object' ? issue.context : {}) as Record<string, any>
    const snap = (issue.beforeSnapshot && typeof issue.beforeSnapshot === 'object'
      ? issue.beforeSnapshot
      : issue.afterSnapshot && typeof issue.afterSnapshot === 'object'
        ? issue.afterSnapshot
        : {}) as Record<string, any>

    const topic = issue.topicId
      ? await this.prisma.trainingTopic.findUnique({
        where: { id: issue.topicId },
        select: {
          id: true,
          title: true,
          sceneId: true,
          scene: { select: { id: true, title: true } },
          topicChunkModels: {
            orderBy: { sortOrder: 'asc' },
            select: {
              chunkModel: {
                select: { id: true, structure: true, meaning: true, notes: true },
              },
            },
          },
          topicPatterns: {
            orderBy: { sortOrder: 'asc' },
            take: 12,
            select: { pattern: { select: { pattern: true, meaning: true } } },
          },
          activeChunks: {
            orderBy: { sortOrder: 'asc' },
            take: 12,
            select: { chunk: { select: { text: true, meaning: true } } },
          },
          topicVocabs: {
            orderBy: { sortOrder: 'asc' },
            take: 12,
            select: { vocab: { select: { word: true, meaning: true } } },
          },
        },
      })
      : null

    let packId = issue.packId || issue.sceneId || topic?.sceneId || null
    let packTitle: string | null = null
    if (issue.packId) {
      const asPackage = await this.prisma.learningPackage.findUnique({
        where: { id: issue.packId },
        select: { id: true, title: true, sceneId: true },
      })
      if (asPackage) {
        packId = asPackage.id
        packTitle = asPackage.title
      } else {
        const asScene = await this.prisma.scene.findUnique({
          where: { id: issue.packId },
          select: { id: true, title: true },
        })
        if (asScene) {
          packId = asScene.id
          packTitle = asScene.title
        }
      }
    }
    if (!packTitle && topic?.scene?.title) {
      packTitle = topic.scene.title
      packId = packId || topic.scene.id
    }

    const teachingFromSnap = this.readStepTeachingTarget(snap, {
      surface: 'practice',
      issueType: 'bad_prompt_or_answer',
      context: ctx,
    } as CreateContentIssueDto)
    const teachingFromContext = typeof ctx.targetText === 'string' && ctx.targetText.trim()
      ? { kind: 'target' as const, text: ctx.targetText.trim(), meaning: null }
      : null

    // beforeSnapshot 可能只是小题，或历史误定位整组：详情再按 contentId 校准
    let stepTitle = typeof snap.title === 'string' ? snap.title : null
    let stepType = typeof snap.type === 'string' ? snap.type : (typeof ctx.stepType === 'string' ? ctx.stepType : null)
    let direction = typeof snap.direction === 'string' ? snap.direction : (typeof ctx.direction === 'string' ? ctx.direction : null)
    let teaching = teachingFromContext || teachingFromSnap
    let pipelinePath: string | null = issue.itemPath || null

    if (!options?.light && issue.topicId && issue.contentId) {
      try {
        const located = await this.locatePipelineItem(issue.topicId, {
          surface: 'practice',
          issueType: 'bad_prompt_or_answer',
          topicId: issue.topicId,
          contentId: issue.contentId,
          itemPath: issue.itemPath || undefined,
          context: ctx,
        } as CreateContentIssueDto)
        teaching = this.readStepTeachingTarget(located.step, {
          surface: 'practice',
          issueType: 'bad_prompt_or_answer',
          context: ctx,
        } as CreateContentIssueDto) || teaching
        stepTitle = located.step?.title || stepTitle
        stepType = located.step?.type || stepType
        direction = located.step?.direction || direction
        pipelinePath = located.itemIndex != null
          ? `${located.stepIndex}.${located.itemIndex}`
          : String(located.stepIndex)
      } catch {
        // 坐标解析失败时仍返回已有字段
      }
    } else if (options?.light && typeof ctx.promptIndex === 'number') {
      pipelinePath = `prompt#${ctx.promptIndex + 1}`
    }

    const allModels = (topic?.topicChunkModels || []).map((row) => ({
      id: row.chunkModel.id,
      structure: row.chunkModel.structure,
      meaning: row.chunkModel.meaning,
      notes: row.chunkModel.notes,
    }))
    const targetNeedle = normalizeJudgeAnswer(teaching.text || '')
    const relatedChunkModels = targetNeedle
      ? allModels.filter((m) => {
        const structure = normalizeJudgeAnswer(m.structure)
        return structure.includes(targetNeedle) || targetNeedle.includes(structure.replace(/\[[^\]]+\]/g, '').trim())
      })
      : []

    const promptIndex = typeof ctx.promptIndex === 'number'
      ? ctx.promptIndex
      : typeof ctx.promptIndex === 'string' && /^\d+$/.test(ctx.promptIndex)
        ? Number(ctx.promptIndex)
        : null

    return {
      packId,
      packTitle,
      sceneId: topic?.sceneId || issue.sceneId || null,
      sceneTitle: topic?.scene?.title || packTitle,
      topicId: topic?.id || issue.topicId || null,
      topicTitle: topic?.title || null,
      contentKind: issue.contentKind || null,
      contentId: issue.contentId || null,
      pipelinePath,
      stepTitle,
      stepType,
      direction,
      promptIndex,
      promptPreview: typeof ctx.prompt === 'string' ? ctx.prompt : (typeof ctx.zh === 'string' ? ctx.zh : null),
      expectedPreview: typeof ctx.expectedAnswer === 'string'
        ? ctx.expectedAnswer
        : (typeof ctx.en === 'string' ? ctx.en : null),
      target: {
        kind: teaching.kind,
        text: teaching.text,
        meaning: teaching.meaning,
      },
      relatedChunkModels,
      topicChunkModels: allModels,
      topicPatterns: (topic?.topicPatterns || []).map((row) => ({
        pattern: row.pattern.pattern,
        meaning: row.pattern.meaning,
      })),
      topicChunks: (topic?.activeChunks || []).map((row) => ({
        text: row.chunk.text,
        meaning: row.chunk.meaning,
      })),
      topicVocabs: (topic?.topicVocabs || []).map((row) => ({
        word: row.vocab.word,
        meaning: row.vocab.meaning,
      })),
    }
  }

  private targetConflictsExpected(target: string | null, required: string[], expected: string) {
    const expectedNorm = normalizeJudgeAnswer(expected)
    if (!expectedNorm) return '参考答案为空'
    const tokens = [target, ...required].map((t) => (t || '').trim()).filter(Boolean)
    for (const token of tokens) {
      const needle = normalizeJudgeAnswer(token)
      if (!needle) continue
      if (!expectedNorm.includes(needle) && !this.tokenRootsOverlap(expectedNorm, needle)) {
        return `目标「${token}」未出现在参考答案「${expected}」中`
      }
    }
    return null
  }

  private tokenRootsOverlap(haystack: string, needle: string) {
    const parts = needle.split(/\s+/).filter(Boolean)
    if (!parts.length) return true
    return parts.every((part) => haystack.includes(part))
  }

  private readTargetText(item: Record<string, any>, dto: CreateContentIssueDto) {
    const fromContext = dto.context?.targetText ?? dto.context?.target
    if (typeof fromContext === 'string' && fromContext.trim()) return fromContext.trim()
    for (const key of ['target', 'chunk', 'pattern', 'vocabWord', 'word', 'text']) {
      const value = item[key]
      if (typeof value === 'string' && value.trim()) return value.trim()
      if (value && typeof value === 'object' && typeof (value as any).text === 'string') return String((value as any).text).trim()
      if (value && typeof value === 'object' && typeof (value as any).word === 'string') return String((value as any).word).trim()
      if (value && typeof value === 'object' && typeof (value as any).pattern === 'string') return String((value as any).pattern).trim()
    }
    return null
  }

  private readRequiredWords(item: Record<string, any>, dto: CreateContentIssueDto) {
    const fromContext = dto.context?.requiredWords
    if (Array.isArray(fromContext)) return fromContext.map(String).filter(Boolean)
    if (Array.isArray(item.requiredWords)) return item.requiredWords.map(String).filter(Boolean)
    return []
  }

  private isSentenceDecompositionItem(item: Record<string, any> | null | undefined) {
    return item?.type === 'sentence_decomposition'
      || (typeof item?.fullSentence === 'string' && Array.isArray(item?.levels))
  }

  private readItemEnglish(item: Record<string, any>) {
    if (this.isSentenceDecompositionItem(item) && typeof item.fullSentence === 'string' && item.fullSentence.trim()) {
      return item.fullSentence.trim()
    }
    for (const key of ['en', 'answer', 'expectedAnswer', 'example', 'text']) {
      const value = item[key]
      if (typeof value === 'string' && value.trim()) return value.trim()
    }
    return ''
  }

  private async fixPracticeAudio(_userId: string, item: Record<string, any>, dto: CreateContentIssueDto) {
    const text = this.readItemEnglish(item)
    if (!text) throw new BadRequestException('题目没有可合成的英文文本')
    const result = await this.tts.synthesizeActiveAsset({
      text,
      bizType: 'warmup_audio',
      bizId: `content-issue:${dto.topicId || 'topic'}:${dto.contentId || dto.itemPath || 'item'}:${Date.now()}`,
      accent: 'us',
      gender: 'female',
      voiceSeed: text,
    })
    return {
      ...item,
      audioAssetId: result.assetId,
      audioUrl: result.url,
    }
  }

  private async fixDecompositionAudio(item: Record<string, any>, dto: CreateContentIssueDto) {
    const levels = Array.isArray(item.levels) ? item.levels : []
    const nextLevels = []
    for (const [index, level] of levels.entries()) {
      const text = String(level?.en ?? '').trim()
      if (!text) {
        nextLevels.push(level)
        continue
      }
      const result = await this.tts.synthesizeActiveAsset({
        text,
        bizType: 'warmup_audio',
        bizId: `content-issue:${dto.topicId || 'topic'}:${dto.contentId || dto.itemPath || 'item'}:lv${index}:${Date.now()}`,
        accent: 'us',
        gender: 'female',
        voiceSeed: text,
      })
      nextLevels.push({
        ...level,
        audioAssetId: result.assetId,
        audioUrl: result.url,
      })
    }
    const last = nextLevels[nextLevels.length - 1]
    return {
      ...item,
      levels: nextLevels,
      audioAssetId: last?.audioAssetId ?? item.audioAssetId,
      audioUrl: last?.audioUrl ?? item.audioUrl,
    }
  }

  private async locatePipelineItem(topicId: string, dto: CreateContentIssueDto): Promise<PipelineLocateResult> {
    const topic = await this.prisma.trainingTopic.findUnique({ where: { id: topicId } })
    if (!topic) throw new NotFoundException('训练话题不存在')
    const metadata = (topic.metadata && typeof topic.metadata === 'object' ? structuredClone(topic.metadata) : {}) as Record<string, any>
    const outputTraining = metadata.outputTraining && typeof metadata.outputTraining === 'object' ? metadata.outputTraining : null
    const pipeline = Array.isArray(outputTraining?.pipeline) ? outputTraining.pipeline : []
    if (!pipeline.length) throw new BadRequestException('该话题没有练习流水线题目')

    const itemId = this.resolveLocateItemId(dto)
    const path = dto.itemPath?.trim() || ''
    const promptIndex = this.readPromptIndex(dto)

    // 1) 优先 contentId / context.itemId（稳定），再按 promptIndex 收窄到具体小题
    if (itemId) {
      const located = this.locateByItemId(pipeline, itemId)
      if (located) {
        return { metadata, pipeline, ...this.narrowByPromptIndex(located, promptIndex) }
      }
    }

    // 2) itemPath 仅接受真实 pipeline 路径：含 "." 或明确 stepIndex.itemIndex
    //    单独数字常被前端误传成 promptIndex，不能当作 pipeline 下标
    if (path && path.includes('.')) {
      const located = this.locateByPath(pipeline, path)
      if (located) {
        return { metadata, pipeline, ...located }
      }
    }

    // 3) 兜底：用 context 中的 prompt/en 模糊匹配
    const prompt = String(dto.context?.prompt ?? dto.context?.zh ?? '')
    const expected = String(dto.context?.expectedAnswer ?? dto.context?.en ?? '')
    const fuzzy = this.locateByContent(pipeline, prompt, expected)
    if (fuzzy) return { metadata, pipeline, ...fuzzy }

    // 4) 最后才尝试纯数字 path，且必须与 contentId 对得上（或没有 contentId）
    if (path && /^\d+$/.test(path)) {
      const located = this.locateByPath(pipeline, path)
      if (located) {
        const narrowed = this.narrowByPromptIndex(located, promptIndex)
        if (!itemId || narrowed.item?.id === itemId || narrowed.step?.id === itemId) {
          return { metadata, pipeline, ...narrowed }
        }
      }
    }

    throw new BadRequestException('无法在话题流水线中定位到被举报的题目')
  }

  private resolveLocateItemId(dto: CreateContentIssueDto): string | null {
    const candidates = [dto.contentId, dto.context?.itemId, dto.context?.contentId]
    for (const raw of candidates) {
      if (typeof raw !== 'string' || !raw.trim()) continue
      const value = raw.trim()
      // practice itemId 形如 pack:topic:md:...:type:i-prompt-xxx → 抽出 pipeline 原始 id
      const mdIdx = value.indexOf('md:')
      if (mdIdx >= 0) {
        const fromMd = value.slice(mdIdx)
        const cut = fromMd.search(/:(?:pattern_drill|chunk_substitution|vocab_drill|sentence_decomposition|listening)/)
        if (cut > 0) return fromMd.slice(0, cut)
        return fromMd
      }
      return value
    }
    return null
  }

  private readPromptIndex(dto: CreateContentIssueDto): number | null {
    const raw = dto.context?.promptIndex
    if (typeof raw === 'number' && Number.isInteger(raw) && raw >= 0) return raw
    if (typeof raw === 'string' && /^\d+$/.test(raw.trim())) return Number(raw.trim())
    // 兼容旧客户端把 promptIndex 误塞进 itemPath
    const path = dto.itemPath?.trim() || ''
    if (/^\d+$/.test(path) && dto.contentId) return Number(path)
    return null
  }

  private narrowByPromptIndex(
    located: Omit<PipelineLocateResult, 'metadata' | 'pipeline'>,
    promptIndex: number | null,
  ): Omit<PipelineLocateResult, 'metadata' | 'pipeline'> {
    if (promptIndex == null || located.itemIndex != null) return located
    const items = Array.isArray(located.step?.items) ? located.step.items : null
    if (items && items[promptIndex] && typeof items[promptIndex] === 'object') {
      return {
        ...located,
        itemIndex: promptIndex,
        item: items[promptIndex],
      }
    }
    return located
  }

  private locateByPath(pipeline: any[], path: string): Omit<PipelineLocateResult, 'metadata' | 'pipeline'> | null {
    const parts = path.split('.').filter(Boolean)
    const stepIndex = Number(parts[0])
    if (!Number.isInteger(stepIndex) || stepIndex < 0 || stepIndex >= pipeline.length) return null
    const step = pipeline[stepIndex]
    if (parts.length === 1) {
      return { stepIndex, itemIndex: null, step, item: step }
    }
    // stepIndex.itemIndex
    if (parts.length === 2 && /^\d+$/.test(parts[1])) {
      const itemIndex = Number(parts[1])
      const items = Array.isArray(step?.items) ? step.items : Array.isArray(step?.levels) ? null : null
      if (items && items[itemIndex]) {
        return { stepIndex, itemIndex, step, item: items[itemIndex] }
      }
    }
    // walk nested: levels.0.items.1
    let cursor: any = step
    let lastItemIndex: number | null = null
    for (let i = 1; i < parts.length; i++) {
      const key = parts[i]
      if (/^\d+$/.test(key)) {
        const idx = Number(key)
        if (!Array.isArray(cursor) || !cursor[idx]) return null
        cursor = cursor[idx]
        lastItemIndex = idx
      } else {
        cursor = cursor?.[key]
        if (cursor == null) return null
      }
    }
    if (cursor && typeof cursor === 'object') {
      return { stepIndex, itemIndex: lastItemIndex, step, item: cursor }
    }
    return null
  }

  private locateByItemId(pipeline: any[], itemId: string): Omit<PipelineLocateResult, 'metadata' | 'pipeline'> | null {
    for (let stepIndex = 0; stepIndex < pipeline.length; stepIndex++) {
      const step = pipeline[stepIndex]
      if (step?.id === itemId) return { stepIndex, itemIndex: null, step, item: step }
      if (Array.isArray(step?.items)) {
        for (let itemIndex = 0; itemIndex < step.items.length; itemIndex++) {
          if (step.items[itemIndex]?.id === itemId) {
            return { stepIndex, itemIndex, step, item: step.items[itemIndex] }
          }
        }
      }
      if (Array.isArray(step?.levels)) {
        for (let li = 0; li < step.levels.length; li++) {
          const level = step.levels[li]
          const items = Array.isArray(level?.items) ? level.items : []
          for (let itemIndex = 0; itemIndex < items.length; itemIndex++) {
            if (items[itemIndex]?.id === itemId) {
              return { stepIndex, itemIndex, step, item: items[itemIndex] }
            }
          }
        }
      }
    }
    return null
  }

  private locateByContent(pipeline: any[], prompt: string, expected: string): Omit<PipelineLocateResult, 'metadata' | 'pipeline'> | null {
    const promptNorm = prompt.trim()
    const expectedNorm = normalizeJudgeAnswer(expected)
    const visit = (stepIndex: number, step: any, item: any, itemIndex: number | null) => {
      const zh = String(item?.zh ?? item?.prompt ?? '')
      const en = this.readItemEnglish(item)
      if (promptNorm && zh.includes(promptNorm)) return { stepIndex, itemIndex, step, item }
      if (expectedNorm && normalizeJudgeAnswer(en) === expectedNorm) return { stepIndex, itemIndex, step, item }
      return null
    }
    for (let stepIndex = 0; stepIndex < pipeline.length; stepIndex++) {
      const step = pipeline[stepIndex]
      const self = visit(stepIndex, step, step, null)
      if (self) return self
      if (Array.isArray(step?.items)) {
        for (let i = 0; i < step.items.length; i++) {
          const hit = visit(stepIndex, step, step.items[i], i)
          if (hit) return hit
        }
      }
      if (Array.isArray(step?.levels)) {
        for (const level of step.levels) {
          const items = Array.isArray(level?.items) ? level.items : []
          for (let i = 0; i < items.length; i++) {
            const hit = visit(stepIndex, step, items[i], i)
            if (hit) return hit
          }
        }
      }
    }
    return null
  }

  private async writePipelineItem(topicId: string, located: PipelineLocateResult, fixedItem: Record<string, any>, userId: string) {
    const { metadata, pipeline, stepIndex, itemIndex, step } = located
    const nextPipeline = structuredClone(pipeline)
    const nextStep = nextPipeline[stepIndex]

    if (itemIndex == null) {
      const merged = { ...nextStep, ...fixedItem }
      if (this.isSentenceDecompositionItem(merged)) {
        delete merged.en
        delete merged.zh
        delete merged.answer
        delete merged.hint
        delete merged.expectedAnswer
        delete merged.prompt
      }
      nextPipeline[stepIndex] = merged
    } else if (Array.isArray(nextStep?.items) && nextStep.items[itemIndex]) {
      nextStep.items[itemIndex] = { ...nextStep.items[itemIndex], ...fixedItem }
    } else if (Array.isArray(nextStep?.levels)) {
      // 在 levels 中按 id 或内容替换
      let replaced = false
      for (const level of nextStep.levels) {
        if (!Array.isArray(level?.items)) continue
        for (let i = 0; i < level.items.length; i++) {
          if (level.items[i] === step || level.items[i]?.id === located.item?.id || i === itemIndex) {
            // Prefer id match
            if (located.item?.id && level.items[i]?.id === located.item.id) {
              level.items[i] = { ...level.items[i], ...fixedItem }
              replaced = true
              break
            }
          }
        }
        if (replaced) break
      }
      if (!replaced) {
        for (const level of nextStep.levels) {
          if (!Array.isArray(level?.items)) continue
          for (let i = 0; i < level.items.length; i++) {
            if (normalizeJudgeAnswer(this.readItemEnglish(level.items[i])) === normalizeJudgeAnswer(this.readItemEnglish(located.item))) {
              level.items[i] = { ...level.items[i], ...fixedItem }
              replaced = true
              break
            }
          }
          if (replaced) break
        }
      }
      if (!replaced && Array.isArray(nextStep.items) && nextStep.items[itemIndex]) {
        nextStep.items[itemIndex] = { ...nextStep.items[itemIndex], ...fixedItem }
      }
    } else {
      nextPipeline[stepIndex] = { ...nextStep, ...fixedItem }
    }

    const nextMetadata = {
      ...metadata,
      outputTraining: {
        ...(metadata.outputTraining && typeof metadata.outputTraining === 'object' ? metadata.outputTraining : {}),
        pipeline: nextPipeline,
      },
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.trainingTopic.update({
        where: { id: topicId },
        data: { metadata: nextMetadata as Prisma.InputJsonValue },
      })
      await this.fileAssets.syncPersistentAssetReferences(tx, userId, 'training_topic_warmup', topicId, nextMetadata)
    })
  }

  // ── insight ───────────────────────────────────────────────

  private async resolveInsight(userId: string, issueId: string, dto: CreateContentIssueDto) {
    const kind = this.normalizeInsightKind(dto.contentKind)
    if (!kind || !dto.contentId) throw new BadRequestException('洞察纠错需要 contentKind 与 contentId')

    const before = await this.readInsightSnapshot(kind, dto.contentId)
    const verify = this.verifyInsightIssue(dto, before)

    this.operationLog.record({
      userId,
      action: 'content_issue.verify',
      summary: verify.confirmed ? '核实确认洞察内容有问题' : '核实未确认洞察问题',
      targetType: 'content_issue',
      targetId: issueId,
      meta: verify,
    })

    if (!verify.confirmed) {
      const rejected = await this.prisma.contentIssue.update({
        where: { id: issueId },
        data: {
          status: ContentIssueStatus.rejected,
          beforeSnapshot: before as Prisma.InputJsonValue,
          verifyResult: verify as Prisma.InputJsonValue,
        },
      })
      return { issue: rejected, action: 'rejected' as ContentIssueAction, patch: null }
    }

    await this.prisma.contentIssue.update({
      where: { id: issueId },
      data: {
        status: ContentIssueStatus.verified,
        beforeSnapshot: before as Prisma.InputJsonValue,
        verifyResult: verify as Prisma.InputJsonValue,
      },
    })

    let patch: Record<string, unknown> = {}
    if (dto.issueType === 'bad_explanation') {
      const result = await this.insightContent.regenerate(kind, dto.contentId, 'description', userId)
      patch = result.patch ?? { description: (result as any).patch?.description }
    } else if (dto.issueType === 'bad_examples') {
      const result = await this.insightContent.regenerate(kind, dto.contentId, 'examples', userId)
      patch = result.patch ?? { examples: (result as any).patch?.examples }
    } else if (dto.issueType === 'bad_word_audio') {
      patch = await this.fixWordAudio(dto.contentId, before)
    } else if (dto.issueType === 'bad_example_audio') {
      patch = await this.fixExampleAudio(kind, dto, before)
    }

    const after = { ...before, ...patch }
    const fixed = await this.prisma.contentIssue.update({
      where: { id: issueId },
      data: {
        status: ContentIssueStatus.fixed,
        afterSnapshot: after as Prisma.InputJsonValue,
        fixedAt: new Date(),
        errorMessage: null,
      },
    })

    this.operationLog.record({
      userId,
      action: 'content_issue.fix',
      summary: '洞察内容已修复并写回材料库',
      targetType: 'content_issue',
      targetId: issueId,
      meta: { kind, contentId: dto.contentId, issueType: dto.issueType },
    })

    return { issue: fixed, action: 'regenerated' as ContentIssueAction, patch }
  }

  private verifyInsightIssue(dto: CreateContentIssueDto, before: Record<string, unknown> | null) {
    if (!before) return { confirmed: false, reason: '找不到对应洞察内容', method: 'lookup' }
    if (dto.issueType === 'bad_explanation') {
      const description = String(before.description ?? '')
      if (!description.trim()) return { confirmed: true, reason: '讲解为空，需要重新生成', method: 'rule' }
      return { confirmed: true, reason: '按用户举报重新生成讲解', method: 'user_report' }
    }
    if (dto.issueType === 'bad_examples') {
      return { confirmed: true, reason: '按用户举报重新生成例句', method: 'user_report' }
    }
    if (dto.issueType === 'bad_word_audio' || dto.issueType === 'bad_example_audio') {
      return { confirmed: true, reason: '按用户举报重新生成音频', method: 'user_report' }
    }
    return { confirmed: false, reason: '无法核实', method: 'none' }
  }

  private normalizeInsightKind(kind?: string | null): 'word' | 'chunk' | 'pattern' | null {
    if (kind === 'word' || kind === 'vocabulary') return 'word'
    if (kind === 'chunk') return 'chunk'
    if (kind === 'pattern') return 'pattern'
    return null
  }

  private async readInsightSnapshot(kind: 'word' | 'chunk' | 'pattern', contentId: string) {
    if (kind === 'word') {
      let row = await this.prisma.vocabulary.findUnique({ where: { id: contentId } })
      if (!row) {
        const key = decodeURIComponent(contentId).replace(/^lookup:/i, '').trim()
        if (key) row = await this.prisma.vocabulary.findUnique({ where: { word: key } })
      }
      if (!row) return null
      return {
        id: row.id,
        word: row.word,
        meaning: row.meaning,
        description: row.description,
        examples: row.examples,
        audioUsUrl: row.audioUsUrl,
        audioUkUrl: row.audioUkUrl,
      }
    }
    if (kind === 'chunk') {
      let row = await this.prisma.chunk.findUnique({ where: { id: contentId }, include: { examples: true } })
      if (!row) {
        const key = decodeURIComponent(contentId).replace(/^lookup:/i, '').trim()
        if (key) row = await this.prisma.chunk.findUnique({ where: { text: key }, include: { examples: true } })
      }
      if (!row) return null
      return {
        id: row.id,
        text: row.text,
        meaning: row.meaning,
        description: row.description,
        examples: row.examples,
      }
    }
    let row = await this.prisma.sentencePattern.findUnique({ where: { id: contentId } })
    if (!row) {
      const key = decodeURIComponent(contentId).replace(/^lookup:/i, '').trim()
      if (key) row = await this.prisma.sentencePattern.findUnique({ where: { pattern: key } })
    }
    if (!row) return null
    return {
      id: row.id,
      pattern: row.pattern,
      meaning: row.meaning,
      description: row.description,
      examples: row.examples,
    }
  }

  private async fixWordAudio(contentId: string, before: Record<string, unknown> | null) {
    const word = String(before?.word ?? contentId).replace(/^lookup:/i, '').trim()
    if (!word) throw new BadRequestException('缺少单词文本')

    // 优先走词典发音管线；失败则直接 TTS 写回 Vocabulary
    try {
      await this.dictionary.ensurePronunciationAudio(word, 'us', 'female')
    } catch {
      // dictionary entry may not exist for pack-only vocab
    }

    const result = await this.tts.synthesizeActiveAsset({
      text: word,
      bizType: 'vocabulary_audio',
      bizId: `content-issue-word:${word}`,
      accent: 'us',
      gender: 'female',
    })
    await this.prisma.vocabulary.updateMany({
      where: { OR: [{ id: contentId }, { word: { equals: word, mode: 'insensitive' } }] },
      data: { audioUsUrl: result.url },
    })
    return { audioUsUrl: result.url }
  }

  private async fixExampleAudio(
    kind: 'word' | 'chunk' | 'pattern',
    dto: CreateContentIssueDto,
    before: Record<string, unknown> | null,
  ) {
    const exampleText = String(dto.context?.exampleText ?? dto.context?.en ?? '').trim()
    if (!exampleText) throw new BadRequestException('缺少例句英文')
    if (kind === 'word') {
      const word = String(before?.word ?? dto.context?.word ?? '').trim()
      if (word) {
        const result = await this.dictionary.ensureExampleAudio(word, exampleText, 'us', 'female')
        return { exampleAudioUrl: result.audioUrl, examples: before?.examples }
      }
    }
    const result = await this.dictionary.ensurePhraseAudio(exampleText, 'us', 'female')
    return { exampleAudioUrl: result.audioUrl }
  }
}
