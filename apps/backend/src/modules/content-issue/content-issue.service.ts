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

export type ContentIssueAction = 'skipped' | 'regenerated' | 'rejected' | 'fix_failed'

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
        context: (dto.context ?? {}) as Prisma.InputJsonValue,
      },
    })

    this.operationLog.record({
      userId,
      action: 'content_issue.submit',
      summary: '提交内容纠错',
      targetType: 'content_issue',
      targetId: issue.id,
      meta: { surface: dto.surface, issueType: dto.issueType, topicId: dto.topicId, contentId: dto.contentId },
    })

    try {
      if (dto.surface === 'practice') {
        return await this.resolvePractice(userId, issue.id, dto)
      }
      return await this.resolveInsight(userId, issue.id, dto)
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
      return { issue: failed, action: 'fix_failed' as ContentIssueAction, patch: null }
    }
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
    return { items, total, page, pageSize }
  }

  async findOne(id: string) {
    const issue = await this.prisma.contentIssue.findUnique({
      where: { id },
      include: { user: { select: { id: true, name: true, email: true } } },
    })
    if (!issue) throw new NotFoundException('内容纠错记录不存在')
    return issue
  }

  // ── practice ──────────────────────────────────────────────

  private async resolvePractice(userId: string, issueId: string, dto: CreateContentIssueDto) {
    if (!dto.topicId) throw new BadRequestException('练习纠错需要 topicId')

    const located = await this.locatePipelineItem(dto.topicId, dto)
    const beforeSnapshot = structuredClone(located.item)
    const verify = this.verifyPracticeIssue(dto, located.item)

    this.operationLog.record({
      userId,
      action: 'content_issue.verify',
      summary: verify.confirmed ? '核实确认题目有问题' : '核实未确认题目问题',
      targetType: 'content_issue',
      targetId: issueId,
      meta: verify,
    })

    if (!verify.confirmed) {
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
        verifyResult: verify as Prisma.InputJsonValue,
      },
    })

    let fixedItem: Record<string, any>
    if (dto.issueType === 'bad_audio') {
      fixedItem = await this.fixPracticeAudio(userId, located.item, dto)
    } else {
      fixedItem = await this.adminAi.rewriteWarmupPipelineItem({
        stepType: located.step?.type ?? (dto.context?.stepType as string | undefined),
        item: located.item,
        targetText: this.readTargetText(located.item, dto),
        requiredWords: this.readRequiredWords(located.item, dto),
        issueType: dto.issueType,
        userNote: dto.userNote,
        context: dto.context ?? null,
      })
      // 若原题有音频且英文答案变化，顺带重生音频
      const oldEn = this.readItemEnglish(located.item)
      const newEn = this.readItemEnglish(fixedItem)
      if (oldEn && newEn && normalizeJudgeAnswer(oldEn) !== normalizeJudgeAnswer(newEn)) {
        try {
          fixedItem = await this.fixPracticeAudio(userId, fixedItem, dto)
        } catch {
          // 文本修复优先；音频失败不阻断
        }
      }
    }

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
      summary: '练习题已修复并写回题库',
      targetType: 'content_issue',
      targetId: issueId,
      meta: { topicId: dto.topicId, itemPath: dto.itemPath, contentId: dto.contentId },
    })

    return { issue: fixed, action: 'skipped' as ContentIssueAction, patch: fixedItem }
  }

  private verifyPracticeIssue(dto: CreateContentIssueDto, item: Record<string, any>) {
    const target = this.readTargetText(item, dto)
    const expected = this.readItemEnglish(item) || String(dto.context?.expectedAnswer ?? '')
    const required = this.readRequiredWords(item, dto)

    if (dto.issueType === 'bad_audio') {
      return { confirmed: true, reason: '题目音频问题按用户举报直接重生', method: 'user_report' }
    }

    if (dto.issueType === 'judgment_mismatch' || dto.issueType === 'bad_prompt_or_answer') {
      const conflict = this.targetConflictsExpected(target, required, expected)
      if (conflict) {
        return { confirmed: true, reason: conflict, method: 'rule', target, expected }
      }
      // 用户明确举报判题/题干问题：信任并修复（与「核实」并存，避免卡关）
      return {
        confirmed: true,
        reason: '规则未直接命中冲突，按用户举报的判题/题干问题执行修复',
        method: 'user_report_with_context',
        target,
        expected,
      }
    }

    if (dto.issueType === 'broken_exercise') {
      return { confirmed: true, reason: '题目损坏/无法作答，按用户举报修复', method: 'user_report' }
    }

    return { confirmed: false, reason: '无法核实该问题类型', method: 'none' }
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

  private readItemEnglish(item: Record<string, any>) {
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

  private async locatePipelineItem(topicId: string, dto: CreateContentIssueDto): Promise<PipelineLocateResult> {
    const topic = await this.prisma.trainingTopic.findUnique({ where: { id: topicId } })
    if (!topic) throw new NotFoundException('训练话题不存在')
    const metadata = (topic.metadata && typeof topic.metadata === 'object' ? structuredClone(topic.metadata) : {}) as Record<string, any>
    const outputTraining = metadata.outputTraining && typeof metadata.outputTraining === 'object' ? metadata.outputTraining : null
    const pipeline = Array.isArray(outputTraining?.pipeline) ? outputTraining.pipeline : []
    if (!pipeline.length) throw new BadRequestException('该话题没有练习流水线题目')

    const itemId = typeof dto.contentId === 'string' ? dto.contentId : typeof dto.context?.itemId === 'string' ? String(dto.context.itemId) : null
    const path = dto.itemPath?.trim() || ''

    // itemPath 格式: "stepIndex" 或 "stepIndex.itemIndex" 或 "stepIndex.levels.levelIndex.items.itemIndex"
    if (path) {
      const located = this.locateByPath(pipeline, path)
      if (located) {
        return { metadata, pipeline, ...located }
      }
    }

    if (itemId) {
      const located = this.locateByItemId(pipeline, itemId)
      if (located) {
        return { metadata, pipeline, ...located }
      }
    }

    // 兜底：用 context 中的 prompt/en 模糊匹配
    const prompt = String(dto.context?.prompt ?? dto.context?.zh ?? '')
    const expected = String(dto.context?.expectedAnswer ?? dto.context?.en ?? '')
    const fuzzy = this.locateByContent(pipeline, prompt, expected)
    if (fuzzy) return { metadata, pipeline, ...fuzzy }

    throw new BadRequestException('无法在话题流水线中定位到被举报的题目')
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
      nextPipeline[stepIndex] = { ...nextStep, ...fixedItem }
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
