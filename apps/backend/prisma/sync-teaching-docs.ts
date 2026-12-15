/**
 * 在数据库 TrainingTopic.teachingMarkdown 与 apps/docs-md 之间同步教学文档。
 *
 *   pnpm docs:export              数据库 -> Markdown（会覆盖清单内的本地文件）
 *   pnpm docs:sync               Markdown -> 数据库
 *   pnpm docs:sync-learning      .learning.md -> 数据库（不更新教学正文）
 *   pnpm docs:sync -- --dry-run  只预览，不写数据库
 *   pnpm docs:sync -- --force    忽略数据库侧变化，以本地 Markdown 强制覆盖
 *
 * 可追加路径，只处理匹配的学习包 / 话题（相对仓库根、相对 docs-md、绝对路径、包名均可）：
 *   pnpm docs:sync-learning -- "学习包/不规则动词专区"
 *   pnpm docs:sync-learning -- "apps/docs-md/学习包/不规则动词专区"
 *   pnpm docs:sync -- --force "不规则动词专区"
 *
 * 翻译题（writing.genre=translation）会把题目写进教学 Markdown 的 Front Matter：
 *   writing.source / writing.reference / writing.hint / ...
 * 同步时：正文回写 teachingMarkdown，writing.* 回写 contentConfig.writing。
 */
import { createHash } from 'crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs'
import { loadEnvFile } from 'process'
import { dirname, isAbsolute, relative, resolve, sep } from 'path'
import { Prisma, PrismaClient } from '@prisma/client'
import { dump, load } from 'js-yaml'

type Tx = Prisma.TransactionClient

const REPO_ROOT = resolve(__dirname, '../../..')
const DOCS_ROOT = resolve(REPO_ROOT, 'apps', 'docs-md')
const MANIFEST_PATH = resolve(DOCS_ROOT, '.teaching-docs.json')
const ENV_PATH = resolve(REPO_ROOT, '.env')

const CONTENT_MODE_DIRS = {
  practice: '学习包',
  listening: '听力包',
  reading: '阅读包',
  writing: '写作包',
} as const

type SupportedContentMode = keyof typeof CONTENT_MODE_DIRS

type ManifestDocument = {
  topicId: string
  sceneId: string
  contentMode: SupportedContentMode
  packageTitle: string
  topicTitle: string
  path: string
  exportedSha256: string
  learningPath?: string
  exportedLearningSha256?: string
}

type Manifest = {
  version: 1 | 2
  generatedAt: string
  documents: ManifestDocument[]
}

type ChunkModelConfig = {
  structure: string
  meaning: string
  examples: string[]
  notes: string[]
}

type LearningConfig = {
  vocabulary?: string[]
  chunks?: string[]
  patterns?: string[]
  chunkModels?: ChunkModelConfig[]
  exercises?: { enabled?: boolean; pipeline?: unknown[] }
}

type TranslationWritingFrontmatter = {
  genre: 'translation'
  direction: 'zh_to_en' | 'en_to_zh'
  scope: 'sentence' | 'article'
  sourceTitle?: string
  /** 句子/篇章原文：学习者看到并翻译的文本 */
  source: string
  reference?: string
  hint?: string
  referenceExplanation?: string
  minWords?: number
  maxWords?: number
  segments?: Array<{
    id?: string
    source: string
    reference?: string
    hint?: string
    referenceExplanation?: string
  }>
}

type ParsedDocument = {
  teachingMarkdown: string
  learning?: LearningConfig
  writing?: TranslationWritingFrontmatter
}

function normalizeMaterial(value: string) {
  return value.normalize('NFC').trim().replace(/\s+/g, ' ').toLocaleLowerCase('en-US')
}

function normalizeModelText(value: string) {
  return value.normalize('NFC').trim().replace(/\s+/g, ' ')
}

function stringList(value: unknown, field: string) {
  if (value === undefined) return undefined
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string' || !item.trim())) {
    throw new Error(`learning.${field} 必须是非空字符串数组。`)
  }
  return [...new Map(value.map((item) => [normalizeMaterial(item), item.normalize('NFC').trim()])).values()]
}

function parseChunkModels(value: unknown, path: string): ChunkModelConfig[] | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value)) throw new Error(`${path} 的 learning.chunk_models 必须是数组。`)

  const models: ChunkModelConfig[] = []
  const seen = new Set<string>()
  for (const [index, raw] of value.entries()) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new Error(`${path} 的 learning.chunk_models[${index + 1}] 必须是对象。`)
    }
    const item = raw as Record<string, unknown>
    const structure = typeof item.structure === 'string' ? normalizeModelText(item.structure) : ''
    if (!structure) throw new Error(`${path} 的 learning.chunk_models[${index + 1}] 缺少 structure。`)
    const meaning = typeof item.meaning === 'string' ? normalizeModelText(item.meaning) : ''
    const examples = stringList(item.examples, `chunk_models[${index + 1}].examples`)
    if (!examples?.length) throw new Error(`${path} 的 learning.chunk_models[${index + 1}].examples 不能为空。`)
    const notes = item.notes === undefined
      ? []
      : stringList(item.notes, `chunk_models[${index + 1}].notes`) ?? []
    const key = `${structure}\0${meaning}`
    if (seen.has(key)) {
      throw new Error(`${path} 的 learning.chunk_models 存在重复项：structure="${structure}" meaning="${meaning}"。`)
    }
    seen.add(key)
    models.push({ structure, meaning, examples, notes })
  }
  return models
}

function parseTranslationWriting(raw: unknown, path: string): TranslationWritingFrontmatter {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error(`${path} 的 writing 必须是对象。`)
  }
  const value = raw as Record<string, unknown>
  if (value.genre !== 'translation') {
    throw new Error(`${path} 的 writing.genre 目前仅支持 translation。`)
  }
  const direction = value.direction
  const scope = value.scope
  if (direction !== 'zh_to_en' && direction !== 'en_to_zh') {
    throw new Error(`${path} 的 writing.direction 必须是 zh_to_en 或 en_to_zh。`)
  }
  if (scope !== 'sentence' && scope !== 'article') {
    throw new Error(`${path} 的 writing.scope 必须是 sentence 或 article。`)
  }

  const segmentsRaw = value.segments
  let segments: TranslationWritingFrontmatter['segments']
  if (segmentsRaw !== undefined) {
    if (!Array.isArray(segmentsRaw) || !segmentsRaw.length) {
      throw new Error(`${path} 的 writing.segments 必须是非空数组。`)
    }
    segments = segmentsRaw.map((item, index) => {
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        throw new Error(`${path} 的 writing.segments[${index + 1}] 必须是对象。`)
      }
      const segment = item as Record<string, unknown>
      const source = typeof segment.source === 'string' ? segment.source.trim() : ''
      if (!source) throw new Error(`${path} 的 writing.segments[${index + 1}].source 不能为空。`)
      return {
        id: typeof segment.id === 'string' && segment.id.trim() ? segment.id.trim() : `s${index + 1}`,
        source,
        reference: typeof segment.reference === 'string' ? segment.reference : undefined,
        hint: typeof segment.hint === 'string' ? segment.hint : undefined,
        referenceExplanation: typeof segment.referenceExplanation === 'string' ? segment.referenceExplanation : undefined,
      }
    })
  }

  const source = typeof value.source === 'string' ? value.source.trim() : (segments?.map((item) => item.source).join('\n\n').trim() ?? '')
  if (!source) throw new Error(`${path} 的 writing.source（句子原文）不能为空。`)

  return {
    genre: 'translation',
    direction,
    scope,
    sourceTitle: typeof value.sourceTitle === 'string' ? value.sourceTitle.trim() : undefined,
    source,
    reference: typeof value.reference === 'string' ? value.reference : undefined,
    hint: typeof value.hint === 'string' ? value.hint : undefined,
    referenceExplanation: typeof value.referenceExplanation === 'string' ? value.referenceExplanation : undefined,
    minWords: typeof value.minWords === 'number' ? value.minWords : undefined,
    maxWords: typeof value.maxWords === 'number' ? value.maxWords : undefined,
    segments,
  }
}

function writingFrontmatterFromContentConfig(contentConfig: unknown): TranslationWritingFrontmatter | undefined {
  if (!contentConfig || typeof contentConfig !== 'object' || Array.isArray(contentConfig)) return undefined
  const writing = (contentConfig as Record<string, unknown>).writing
  if (!writing || typeof writing !== 'object' || Array.isArray(writing)) return undefined
  const value = writing as Record<string, unknown>
  if (value.genre !== 'translation') return undefined
  const direction = value.direction
  const scope = value.scope
  if (direction !== 'zh_to_en' && direction !== 'en_to_zh') return undefined
  if (scope !== 'sentence' && scope !== 'article') return undefined

  const segments = Array.isArray(value.segments)
    ? value.segments
      .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object' && !Array.isArray(item))
      .map((item, index) => ({
        id: typeof item.id === 'string' && item.id.trim() ? item.id.trim() : `s${index + 1}`,
        source: String(item.source ?? ''),
        reference: typeof item.reference === 'string' ? item.reference : undefined,
        hint: typeof item.hint === 'string' ? item.hint : undefined,
        referenceExplanation: typeof item.referenceExplanation === 'string' ? item.referenceExplanation : undefined,
      }))
      .filter((item) => item.source.trim())
    : undefined

  const source = typeof value.sourceText === 'string' && value.sourceText.trim()
    ? value.sourceText.trim()
    : (segments?.map((item) => item.source).join('\n\n').trim() ?? '')
  if (!source) return undefined

  const first = segments?.[0]
  const flatFields = scope === 'sentence'
    ? {
        reference: typeof value.reference === 'string' ? value.reference : first?.reference,
        hint: typeof value.hint === 'string' ? value.hint : first?.hint,
        referenceExplanation: typeof value.referenceExplanation === 'string'
          ? value.referenceExplanation
          : first?.referenceExplanation,
      }
    : {
        reference: typeof value.reference === 'string' ? value.reference : undefined,
        hint: typeof value.hint === 'string' ? value.hint : undefined,
        referenceExplanation: typeof value.referenceExplanation === 'string'
          ? value.referenceExplanation
          : undefined,
      }
  return {
    genre: 'translation',
    direction,
    scope,
    sourceTitle: typeof value.sourceTitle === 'string' ? value.sourceTitle : undefined,
    source,
    ...flatFields,
    minWords: typeof value.minWords === 'number' ? value.minWords : undefined,
    maxWords: typeof value.maxWords === 'number' ? value.maxWords : undefined,
    segments: scope === 'article' ? segments : undefined,
  }
}

function writingConfigForYaml(writing: TranslationWritingFrontmatter) {
  const payload: Record<string, unknown> = {
    genre: writing.genre,
    direction: writing.direction,
    scope: writing.scope,
  }
  if (writing.sourceTitle) payload.sourceTitle = writing.sourceTitle
  payload.source = writing.source
  if (writing.reference !== undefined) payload.reference = writing.reference
  if (writing.hint !== undefined) payload.hint = writing.hint
  if (writing.referenceExplanation !== undefined) payload.referenceExplanation = writing.referenceExplanation
  if (writing.minWords !== undefined) payload.minWords = writing.minWords
  if (writing.maxWords !== undefined) payload.maxWords = writing.maxWords
  if (writing.scope === 'article' && writing.segments?.length) {
    payload.segments = writing.segments.map((segment, index) => {
      const item: Record<string, unknown> = {
        id: segment.id || `s${index + 1}`,
        source: segment.source,
      }
      if (segment.reference !== undefined) item.reference = segment.reference
      if (segment.hint !== undefined) item.hint = segment.hint
      if (segment.referenceExplanation !== undefined) item.referenceExplanation = segment.referenceExplanation
      return item
    })
  }
  return payload
}

function documentWithWritingFrontmatter(writing: TranslationWritingFrontmatter | undefined, teachingMarkdown: string) {
  if (!writing) return teachingMarkdown
  const frontmatter = dump({ writing: writingConfigForYaml(writing) }, { noRefs: true, lineWidth: -1, quotingType: '"', forceQuotes: false })
  const body = teachingMarkdown.replace(/^\uFEFF/, '')
  return body ? `---\n${frontmatter}---\n${body.startsWith('\n') ? body.slice(1) : body}` : `---\n${frontmatter}---\n`
}

function mergeTranslationWritingIntoContentConfig(contentConfig: unknown, writing: TranslationWritingFrontmatter) {
  const previous = contentConfig && typeof contentConfig === 'object' && !Array.isArray(contentConfig)
    ? { ...(contentConfig as Record<string, unknown>) }
    : {}
  const previousWriting = previous.writing && typeof previous.writing === 'object' && !Array.isArray(previous.writing)
    ? { ...(previous.writing as Record<string, unknown>) }
    : {}

  const segments = writing.scope === 'article' && writing.segments?.length
    ? writing.segments.map((segment, index) => ({
      id: segment.id || `s${index + 1}`,
      source: segment.source,
      reference: segment.reference ?? '',
      hint: segment.hint ?? '',
      referenceExplanation: segment.referenceExplanation ?? '',
    }))
    : [{
      id: 's1',
      source: writing.source,
      reference: writing.reference ?? String(previousWriting.segments && Array.isArray(previousWriting.segments) ? (previousWriting.segments[0] as any)?.reference ?? '' : ''),
      hint: writing.hint ?? String(previousWriting.segments && Array.isArray(previousWriting.segments) ? (previousWriting.segments[0] as any)?.hint ?? '' : ''),
      referenceExplanation: writing.referenceExplanation ?? String(previousWriting.segments && Array.isArray(previousWriting.segments) ? (previousWriting.segments[0] as any)?.referenceExplanation ?? '' : ''),
    }]

  return {
    ...previous,
    writing: {
      ...previousWriting,
      genre: 'translation',
      direction: writing.direction,
      scope: writing.scope,
      sourceTitle: writing.sourceTitle ?? previousWriting.sourceTitle ?? '',
      sourceText: writing.source,
      segments,
      minWords: writing.minWords ?? previousWriting.minWords ?? 0,
      maxWords: writing.maxWords ?? previousWriting.maxWords ?? 300,
    },
  }
}

function parseTeachingFile(content: string, path: string): ParsedDocument {
  const match = content.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/)
  if (!match) return { teachingMarkdown: content }
  let frontmatter: unknown
  try {
    frontmatter = load(match[1])
  } catch (error) {
    throw new Error(`${path} 的 Front Matter 无法解析：${error instanceof Error ? error.message : String(error)}`)
  }
  if (!frontmatter || typeof frontmatter !== 'object' || Array.isArray(frontmatter)) {
    return { teachingMarkdown: content }
  }
  const record = frontmatter as Record<string, unknown>
  if (!('writing' in record)) {
    // 非本同步器管理的 Front Matter（例如旧文档），按原样作为教学正文处理。
    return { teachingMarkdown: content }
  }
  return {
    teachingMarkdown: content.slice(match[0].length),
    writing: parseTranslationWriting(record.writing, path),
  }
}

function parseDocument(content: string, path: string): ParsedDocument {
  const match = content.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/)
  if (!match) return { teachingMarkdown: content }
  let frontmatter: unknown
  try {
    frontmatter = load(match[1])
  } catch (error) {
    throw new Error(`${path} 的 Front Matter 无法解析：${error instanceof Error ? error.message : String(error)}`)
  }
  if (!frontmatter || typeof frontmatter !== 'object' || !('learning' in frontmatter)) {
    // 不是本同步器管理的 Front Matter，按原样作为教学正文处理。
    return { teachingMarkdown: content }
  }
  const learning = (frontmatter as { learning?: unknown }).learning
  if (!learning || typeof learning !== 'object' || Array.isArray(learning)) {
    throw new Error(`${path} 的 learning 必须是对象。`)
  }
  const raw = learning as Record<string, unknown>
  const exercises = raw.exercises
  if (exercises !== undefined && (!exercises || typeof exercises !== 'object' || Array.isArray(exercises))) {
    throw new Error(`${path} 的 learning.exercises 必须是对象。`)
  }
  const exerciseValue = exercises as Record<string, unknown> | undefined
  if (exerciseValue?.enabled !== undefined && typeof exerciseValue.enabled !== 'boolean') {
    throw new Error(`${path} 的 learning.exercises.enabled 必须是布尔值。`)
  }
  if (exerciseValue?.pipeline !== undefined && !Array.isArray(exerciseValue.pipeline)) {
    throw new Error(`${path} 的 learning.exercises.pipeline 必须是数组。`)
  }
  return {
    teachingMarkdown: content.slice(match[0].length),
    learning: {
      vocabulary: stringList(raw.vocabulary, 'vocabulary'),
      chunks: stringList(raw.chunks, 'chunks'),
      patterns: stringList(raw.patterns, 'patterns'),
      chunkModels: parseChunkModels(raw.chunk_models, path),
      exercises: exerciseValue ? { enabled: exerciseValue.enabled as boolean | undefined, pipeline: exerciseValue.pipeline as unknown[] | undefined } : undefined,
    },
  }
}

function outputTrainingFromMetadata(metadata: unknown) {
  const value = metadata && typeof metadata === 'object' && !Array.isArray(metadata) ? metadata as Record<string, unknown> : {}
  const outputTraining = value.outputTraining
  if (!outputTraining || typeof outputTraining !== 'object' || Array.isArray(outputTraining)) return { enabled: true, pipeline: [] as unknown[] }
  const training = outputTraining as Record<string, unknown>
  return {
    enabled: training.enabled !== false,
    pipeline: Array.isArray(training.pipeline) ? training.pipeline : [],
  }
}

const PIPELINE_TYPES = new Set(['chunk_substitution', 'vocab_drill', 'vn_dialogue', 'vocab_sentence_building', 'sentence_decomposition', 'pattern_drill'])

function pipelineForDocument(topicId: string, pipeline: unknown[]) {
  return pipeline.map((raw, index) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw
    const item = raw as Record<string, unknown>
    const stablePrefix = `md:${topicId}:`
    const key = typeof item.id === 'string' && item.id.trim()
      ? (item.id.startsWith(stablePrefix) ? item.id.slice(stablePrefix.length) : item.id.trim())
      : `item-${index + 1}`
    const { id: _id, ...rest } = item
    return { key, ...rest }
  })
}

function materializePipeline(topicId: string, pipeline: unknown[], path: string) {
  const keys = new Set<string>()
  return pipeline.map((raw, index) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error(`${path} 的第 ${index + 1} 个练习组必须是对象。`)
    const item = raw as Record<string, unknown>
    const key = typeof item.key === 'string' ? item.key.trim() : ''
    const type = typeof item.type === 'string' ? item.type : ''
    if (!key || !/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(key)) throw new Error(`${path} 的第 ${index + 1} 个练习组缺少合法 key（仅字母、数字、_、-）。`)
    if (keys.has(key)) throw new Error(`${path} 的练习组 key 重复：${key}`)
    if (!PIPELINE_TYPES.has(type)) throw new Error(`${path} 的练习题型不支持：${type || '未填写'}`)
    keys.add(key)
    const { key: _key, ...rest } = item
    return { ...rest, id: `md:${topicId}:${key}` }
  })
}

function learningConfigForYaml(learning: LearningConfig) {
  const payload: Record<string, unknown> = {}
  if (learning.vocabulary !== undefined) payload.vocabulary = learning.vocabulary
  if (learning.chunks !== undefined) payload.chunks = learning.chunks
  if (learning.patterns !== undefined) payload.patterns = learning.patterns
  if (learning.chunkModels !== undefined) {
    payload.chunk_models = learning.chunkModels.map((model) => {
      const item: Record<string, unknown> = {
        structure: model.structure,
        examples: model.examples,
      }
      if (model.meaning) item.meaning = model.meaning
      if (model.notes.length) item.notes = model.notes
      return item
    })
  }
  if (learning.exercises !== undefined) payload.exercises = learning.exercises
  return payload
}

function documentWithLearningConfig(learning: LearningConfig) {
  const frontmatter = dump({ learning: learningConfigForYaml(learning) }, { noRefs: true, lineWidth: -1, quotingType: '"', forceQuotes: false })
  return `---\n${frontmatter}---\n`
}

type TopicLearningSnapshot = {
  topicVocabs: Array<{ vocab: { word: string } }>
  activeChunks: Array<{ chunk: { text: string } }>
  topicPatterns: Array<{ pattern: { pattern: string } }>
  topicChunkModels: Array<{
    chunkModel: {
      structure: string
      meaning: string
      notes: string[]
      examples: Array<{ chunk: { text: string }; sortOrder: number }>
    }
  }>
  metadata: unknown
}

function learningConfigFromTopic(topic: TopicLearningSnapshot, topicId: string): LearningConfig {
  const chunkModels = topic.topicChunkModels.map(({ chunkModel }) => ({
    structure: chunkModel.structure,
    meaning: chunkModel.meaning,
    notes: chunkModel.notes,
    examples: [...chunkModel.examples]
      .sort((left, right) => left.sortOrder - right.sortOrder)
      .map((item) => item.chunk.text),
  }))
  return {
    vocabulary: topic.topicVocabs.map((item) => item.vocab.word),
    chunks: topic.activeChunks.map((item) => item.chunk.text),
    patterns: topic.topicPatterns.map((item) => item.pattern.pattern),
    // 无模型时不写出字段，避免空数组改变既有 .learning.md 哈希。
    chunkModels: chunkModels.length ? chunkModels : undefined,
    exercises: {
      ...outputTrainingFromMetadata(topic.metadata),
      pipeline: pipelineForDocument(topicId, outputTrainingFromMetadata(topic.metadata).pipeline),
    },
  }
}

const topicLearningSelect = {
  topicVocabs: { select: { sortOrder: true, vocab: { select: { word: true } } }, orderBy: { sortOrder: 'asc' as const } },
  activeChunks: { select: { sortOrder: true, chunk: { select: { text: true } } }, orderBy: { sortOrder: 'asc' as const } },
  topicPatterns: { select: { sortOrder: true, pattern: { select: { pattern: true } } }, orderBy: { sortOrder: 'asc' as const } },
  topicChunkModels: {
    select: {
      sortOrder: true,
      chunkModel: {
        select: {
          structure: true,
          meaning: true,
          notes: true,
          examples: {
            select: { sortOrder: true, chunk: { select: { text: true } } },
            orderBy: { sortOrder: 'asc' as const },
          },
        },
      },
    },
    orderBy: { sortOrder: 'asc' as const },
  },
} as const

function loadRootEnv() {
  if (!process.env.DATABASE_URL && existsSync(ENV_PATH)) loadEnvFile(ENV_PATH)
  if (!process.env.DATABASE_URL) {
    throw new Error(`缺少 DATABASE_URL。请在 ${ENV_PATH} 中配置，或在命令行环境中传入。`)
  }
}

function sha256(content: string) {
  return createHash('sha256').update(content, 'utf8').digest('hex')
}

function safePathSegment(value: string, fallback: string) {
  const cleaned = value
    .normalize('NFC')
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/[. ]+$/g, '')
    .trim()

  const reserved = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i
  const usable = cleaned || fallback
  const shortened = usable.slice(0, 120).replace(/[. ]+$/g, '') || fallback
  return reserved.test(shortened) ? `${shortened}_` : shortened
}

function toManifestPath(absolutePath: string) {
  return relative(DOCS_ROOT, absolutePath).split(sep).join('/')
}

function resolveManifestPath(manifestPath: string) {
  const absolutePath = resolve(DOCS_ROOT, ...manifestPath.split('/'))
  const relativePath = relative(DOCS_ROOT, absolutePath)
  if (!relativePath || relativePath === '..' || relativePath.startsWith(`..${sep}`) || isAbsolute(relativePath)) {
    throw new Error(`清单包含 docs-md 目录之外的路径：${manifestPath}`)
  }
  return absolutePath
}

function normalizeFilterToken(value: string) {
  return value
    .normalize('NFC')
    .trim()
    .replace(/\\/g, '/')
    .replace(/\/+$/, '')
    .replace(/\.learning$/i, '')
    .replace(/\.md$/i, '')
}

/** 把用户传入的路径 / 包名规范成可与清单 path、learningPath、packageTitle 比对的片段。 */
function normalizeSyncFilter(raw: string) {
  const token = normalizeFilterToken(raw)
  if (!token) return ''

  const cwd = process.env.INIT_CWD || process.cwd()
  const absolute = isAbsolute(token) ? resolve(token) : resolve(cwd, token)
  const fromDocs = relative(DOCS_ROOT, absolute).split(sep).join('/')
  if (fromDocs && fromDocs !== '..' && !fromDocs.startsWith(`../`) && !isAbsolute(fromDocs)) {
    return normalizeFilterToken(fromDocs)
  }

  const docsPrefix = 'apps/docs-md/'
  const lower = token.toLocaleLowerCase('en-US')
  if (lower.startsWith(docsPrefix)) return normalizeFilterToken(token.slice(docsPrefix.length))
  if (lower.startsWith('docs-md/')) return normalizeFilterToken(token.slice('docs-md/'.length))
  return token
}

function documentMatchesFilters(document: ManifestDocument, filters: string[]) {
  if (!filters.length) return true
  const path = normalizeFilterToken(document.path)
  const learningPath = document.learningPath ? normalizeFilterToken(document.learningPath) : ''
  const packageTitle = document.packageTitle.normalize('NFC').trim()
  return filters.some((filter) => {
    if (!filter) return false
    if (packageTitle === filter || packageTitle.includes(filter)) return true
    if (path === filter || path.startsWith(`${filter}/`)) return true
    if (learningPath && (learningPath === filter || learningPath.startsWith(`${filter}/`))) return true
    // 允许只写包目录名：不规则动词专区
    if (path.split('/').includes(filter) || learningPath.split('/').includes(filter)) return true
    return false
  })
}

function selectDocuments(documents: ManifestDocument[], filters: string[]) {
  if (!filters.length) return documents
  const selected = documents.filter((document) => documentMatchesFilters(document, filters))
  if (!selected.length) {
    throw new Error(`没有匹配到任何文档。请检查路径或包名：${filters.join('、')}`)
  }
  console.log(`范围过滤：匹配 ${selected.length}/${documents.length} 份文档（${filters.join('、')}）`)
  return selected
}

function readManifest(): Manifest {
  if (!existsSync(MANIFEST_PATH)) {
    throw new Error(`找不到 ${MANIFEST_PATH}，请先运行 pnpm docs:export。`)
  }
  const value = JSON.parse(readFileSync(MANIFEST_PATH, 'utf8')) as Partial<Manifest>
  if ((value.version !== 1 && value.version !== 2) || !Array.isArray(value.documents)) {
    throw new Error('教学文档清单格式无效，请重新运行 pnpm docs:export。')
  }
  return value as Manifest
}

function uniqueDocumentPath(
  usedPaths: Set<string>,
  mode: SupportedContentMode,
  packageTitle: string,
  topicTitle: string,
  topicId: string,
) {
  const directory = resolve(
    DOCS_ROOT,
    CONTENT_MODE_DIRS[mode],
    safePathSegment(packageTitle, `未命名学习包-${topicId.slice(-6)}`),
  )
  const baseName = safePathSegment(topicTitle, `未命名话题-${topicId.slice(-6)}`)
  let absolutePath = resolve(directory, `${baseName}.md`)
  let key = absolutePath.toLocaleLowerCase('en-US')
  if (usedPaths.has(key)) {
    absolutePath = resolve(directory, `${baseName}-${topicId.slice(-6)}.md`)
    key = absolutePath.toLocaleLowerCase('en-US')
  }
  usedPaths.add(key)
  return absolutePath
}

async function exportDocuments(prisma: PrismaClient, learningOnly = false) {
  const existingManifest = learningOnly ? readManifest() : null
  const manifestByTopicId = new Map(existingManifest?.documents.map((document) => [document.topicId, document]))
  const topics = await prisma.trainingTopic.findMany({
    where: learningOnly
      ? { id: { in: existingManifest!.documents.map((document) => document.topicId) } }
      : { scene: { contentMode: { in: Object.keys(CONTENT_MODE_DIRS) as SupportedContentMode[] } } },
    select: {
      id: true,
      title: true,
      teachingMarkdown: true,
      contentConfig: true,
      metadata: true,
      ...topicLearningSelect,
      scene: { select: { id: true, title: true, contentMode: true, sortOrder: true } },
    },
    orderBy: [{ scene: { sortOrder: 'asc' } }, { sortOrder: 'asc' }, { createdAt: 'asc' }],
  })

  const usedPaths = new Set<string>()
  const documents: ManifestDocument[] = []
  for (const topic of topics) {
    const mode = topic.scene.contentMode as SupportedContentMode
    const existingDocument = manifestByTopicId.get(topic.id)
    const absolutePath = existingDocument
      ? resolveManifestPath(existingDocument.path)
      : uniqueDocumentPath(usedPaths, mode, topic.scene.title, topic.title, topic.id)
    const writing = writingFrontmatterFromContentConfig(topic.contentConfig)
    const content = documentWithWritingFrontmatter(writing, topic.teachingMarkdown ?? '')
    const learningContent = documentWithLearningConfig(learningConfigFromTopic(topic, topic.id))
    const learningAbsolutePath = absolutePath.replace(/\.md$/i, '.learning.md')
    mkdirSync(dirname(absolutePath), { recursive: true })
    if (!learningOnly) writeFileSync(absolutePath, content, 'utf8')
    writeFileSync(learningAbsolutePath, learningContent, 'utf8')
    documents.push({
      topicId: topic.id,
      sceneId: topic.scene.id,
      contentMode: mode,
      packageTitle: topic.scene.title,
      topicTitle: topic.title,
      path: toManifestPath(absolutePath),
      // 仅导出 learning 时保留教学文档上一次的冲突基准，绝不把数据库正文当作本地版本覆盖。
      exportedSha256: learningOnly ? existingDocument!.exportedSha256 : sha256(content),
      learningPath: toManifestPath(learningAbsolutePath),
      exportedLearningSha256: sha256(learningContent),
    })
  }

  const manifest: Manifest = { version: 2, generatedAt: new Date().toISOString(), documents }
  mkdirSync(DOCS_ROOT, { recursive: true })
  writeFileSync(MANIFEST_PATH, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')

  const nonEmpty = topics.filter((topic) => Boolean(topic.teachingMarkdown?.trim())).length
  console.log(learningOnly
    ? `已导出 ${documents.length} 份学习配置（未修改教学正文）。`
    : `已导出 ${documents.length} 份教学文档（${nonEmpty} 份有内容，${documents.length - nonEmpty} 份为空）。`)
  console.log(`目录：${DOCS_ROOT}`)
}

/** 批量按大小写不敏感匹配已有材料，缺失的一次 createMany，再按原列表顺序返回 id。 */
async function resolveMaterialIds(
  values: string[],
  label: string,
  findMany: (values: string[]) => Promise<Array<{ id: string; key: string }>>,
  createMissing: (missing: string[]) => Promise<void>,
) {
  if (!values.length) return [] as string[]

  const toMap = (rows: Array<{ id: string; key: string }>) => {
    const map = new Map<string, string>()
    for (const row of rows) map.set(normalizeMaterial(row.key), row.id)
    return map
  }

  let byKey = toMap(await findMany(values))
  const missing = values.filter((value) => !byKey.has(normalizeMaterial(value)))
  if (missing.length) {
    await createMissing(missing)
    byKey = toMap(await findMany(values))
  }

  return values.map((value) => {
    const id = byKey.get(normalizeMaterial(value))
    if (!id) throw new Error(`未能解析${label}：${value}`)
    return id
  })
}

function modelIdentityKey(structure: string, meaning: string) {
  return `${structure}\0${meaning}`
}

/** 大批量 OR 查询分片，避免单次 where 过大拖垮事务。 */
async function findByOrChunks<T>(
  values: T[],
  chunkSize: number,
  findChunk: (chunk: T[]) => Promise<Array<{ id: string; key: string }>>,
) {
  const rows: Array<{ id: string; key: string }> = []
  for (let index = 0; index < values.length; index += chunkSize) {
    rows.push(...await findChunk(values.slice(index, index + chunkSize)))
  }
  return rows
}

async function syncChunkModels(tx: Tx, topicId: string, models: ChunkModelConfig[], path: string) {
  await tx.trainingTopicChunkModel.deleteMany({ where: { topicId } })
  if (!models.length) return

  const exampleTexts = [...new Map(
    models.flatMap((model) => model.examples).map((text) => [normalizeMaterial(text), text]),
  ).values()]
  const exampleChunkIds = await resolveMaterialIds(
    exampleTexts,
    'Chunk Model 示例',
    async (texts) => findByOrChunks(texts, 80, async (chunk) => {
      const rows = await tx.chunk.findMany({
        where: { OR: chunk.map((text) => ({ text: { equals: text, mode: 'insensitive' } })) },
        select: { id: true, text: true },
      })
      return rows.map((row) => ({ id: row.id, key: row.text }))
    }),
    async (missing) => {
      throw new Error(`${path} 的 chunk_models.examples 找不到已有 Chunk：${missing.join('、')}。请先写入同文件 chunks 或确保库中已有对应 Chunk。`)
    },
  )
  const chunkIdByText = new Map(exampleTexts.map((text, index) => [normalizeMaterial(text), exampleChunkIds[index]]))

  const existingRows = await findByOrChunks(
    models,
    80,
    async (chunk) => {
      const rows = await tx.chunkModel.findMany({
        where: { OR: chunk.map((model) => ({ structure: model.structure, meaning: model.meaning })) },
        select: { id: true, structure: true, meaning: true },
      })
      return rows.map((row) => ({ id: row.id, key: modelIdentityKey(row.structure, row.meaning) }))
    },
  )
  const existingIdByKey = new Map(existingRows.map((row) => [row.key, row.id]))

  const missingModels = models.filter((model) => !existingIdByKey.has(modelIdentityKey(model.structure, model.meaning)))
  if (missingModels.length) {
    await tx.chunkModel.createMany({
      data: missingModels.map((model) => ({
        structure: model.structure,
        meaning: model.meaning,
        notes: model.notes,
      })),
      skipDuplicates: true,
    })
  }

  const resolvedRows = await findByOrChunks(
    models,
    80,
    async (chunk) => {
      const rows = await tx.chunkModel.findMany({
        where: { OR: chunk.map((model) => ({ structure: model.structure, meaning: model.meaning })) },
        select: { id: true, structure: true, meaning: true },
      })
      return rows.map((row) => ({ id: row.id, key: modelIdentityKey(row.structure, row.meaning) }))
    },
  )
  const idByKey = new Map(resolvedRows.map((row) => [row.key, row.id]))

  const modelIds: string[] = []
  const exampleRows: Array<{ chunkModelId: string; chunkId: string; sortOrder: number }> = []
  for (const model of models) {
    const key = modelIdentityKey(model.structure, model.meaning)
    const chunkModelId = idByKey.get(key)
    if (!chunkModelId) throw new Error(`${path} 未能解析 Chunk Model：structure="${model.structure}"`)
    if (existingIdByKey.has(key)) {
      await tx.chunkModel.update({
        where: { id: chunkModelId },
        data: { notes: model.notes },
      })
    }
    for (const [sortOrder, text] of model.examples.entries()) {
      const chunkId = chunkIdByText.get(normalizeMaterial(text))
      if (!chunkId) throw new Error(`${path} 的 chunk_models.examples 未能解析 Chunk：${text}`)
      exampleRows.push({ chunkModelId, chunkId, sortOrder })
    }
    modelIds.push(chunkModelId)
  }

  if (modelIds.length) {
    await tx.chunkModelExample.deleteMany({ where: { chunkModelId: { in: modelIds } } })
  }
  if (exampleRows.length) {
    await tx.chunkModelExample.createMany({ data: exampleRows, skipDuplicates: true })
  }

  await tx.trainingTopicChunkModel.createMany({
    data: modelIds.map((chunkModelId, sortOrder) => ({ topicId, chunkModelId, sortOrder })),
  })
}

async function syncLearningConfig(tx: Tx, topicId: string, config: LearningConfig, path: string) {
  // 某区块未声明时不触碰现有数据；声明为空数组则明确清空对应话题关联。
  if (config.vocabulary !== undefined) {
    const ids = await resolveMaterialIds(
      config.vocabulary,
      '词汇',
      async (words) => findByOrChunks(words, 80, async (chunk) => {
        const rows = await tx.vocabulary.findMany({
          where: { OR: chunk.map((word) => ({ word: { equals: word, mode: 'insensitive' } })) },
          select: { id: true, word: true },
        })
        return rows.map((row) => ({ id: row.id, key: row.word }))
      }),
      async (missing) => {
        await tx.vocabulary.createMany({
          data: missing.map((word) => ({ word, meaning: '待补充' })),
          skipDuplicates: true,
        })
      },
    )
    await tx.trainingTopicVocab.deleteMany({ where: { topicId } })
    if (ids.length) await tx.trainingTopicVocab.createMany({ data: ids.map((vocabId, sortOrder) => ({ topicId, vocabId, sortOrder })) })
  }
  if (config.chunks !== undefined) {
    const ids = await resolveMaterialIds(
      config.chunks,
      'Chunk',
      async (texts) => findByOrChunks(texts, 80, async (chunk) => {
        const rows = await tx.chunk.findMany({
          where: { OR: chunk.map((text) => ({ text: { equals: text, mode: 'insensitive' } })) },
          select: { id: true, text: true },
        })
        return rows.map((row) => ({ id: row.id, key: row.text }))
      }),
      async (missing) => {
        await tx.chunk.createMany({
          data: missing.map((text) => ({ text, meaning: '待补充', category: 'general' })),
          skipDuplicates: true,
        })
      },
    )
    await tx.trainingTopicChunk.deleteMany({ where: { topicId } })
    if (ids.length) await tx.trainingTopicChunk.createMany({ data: ids.map((chunkId, sortOrder) => ({ topicId, chunkId, sortOrder })) })
  }
  if (config.patterns !== undefined) {
    const ids = await resolveMaterialIds(
      config.patterns,
      '句型',
      async (patterns) => findByOrChunks(patterns, 80, async (chunk) => {
        const rows = await tx.sentencePattern.findMany({
          where: { OR: chunk.map((pattern) => ({ pattern: { equals: pattern, mode: 'insensitive' } })) },
          select: { id: true, pattern: true },
        })
        return rows.map((row) => ({ id: row.id, key: row.pattern }))
      }),
      async (missing) => {
        await tx.sentencePattern.createMany({
          data: missing.map((pattern) => ({ pattern })),
          skipDuplicates: true,
        })
      },
    )
    await tx.trainingTopicSentencePattern.deleteMany({ where: { topicId } })
    if (ids.length) await tx.trainingTopicSentencePattern.createMany({ data: ids.map((patternId, sortOrder) => ({ topicId, patternId, sortOrder })) })
  }
  if (config.chunkModels !== undefined) {
    await syncChunkModels(tx, topicId, config.chunkModels, path)
  }
  if (config.exercises !== undefined) {
    const topic = await tx.trainingTopic.findUniqueOrThrow({ where: { id: topicId }, select: { metadata: true } })
    const metadata = topic.metadata && typeof topic.metadata === 'object' && !Array.isArray(topic.metadata) ? topic.metadata as Record<string, unknown> : {}
    const previous = outputTrainingFromMetadata(metadata)
    await tx.trainingTopic.update({
      where: { id: topicId },
      data: { metadata: { ...metadata, outputTraining: { version: 1, enabled: config.exercises.enabled ?? previous.enabled, pipeline: config.exercises.pipeline ? materializePipeline(topicId, config.exercises.pipeline, path) : previous.pipeline } } },
    })
  }
}

async function syncDocuments(
  prisma: PrismaClient,
  dryRun: boolean,
  force: boolean,
  learningOnly = false,
  filters: string[] = [],
) {
  const manifest = readManifest()
  const documents = selectDocuments(manifest.documents, filters)
  const missing: string[] = []
  const changed: Array<ManifestDocument & {
    content: string
    teachingMarkdown: string
    writing?: TranslationWritingFrontmatter
    learning?: LearningConfig
    learningContent?: string
  }> = []
  const databaseChanged: string[] = []
  const conflicts: string[] = []
  let unchanged = 0

  const databaseTopics = await prisma.trainingTopic.findMany({
    where: { id: { in: documents.map((document) => document.topicId) } },
    select: {
      id: true, sceneId: true, teachingMarkdown: true, contentConfig: true, metadata: true,
      ...topicLearningSelect,
    },
  })
  const topicById = new Map(databaseTopics.map((topic) => [topic.id, topic]))

  for (const document of documents) {
    const absolutePath = resolveManifestPath(document.path)
    const learningAbsolutePath = document.learningPath ? resolveManifestPath(document.learningPath) : null
    const requiredPath = learningOnly ? learningAbsolutePath : absolutePath
    if (!requiredPath || !existsSync(requiredPath)) {
      missing.push(learningOnly ? (document.learningPath ?? `${document.path}（缺少 learningPath）`) : document.path)
      continue
    }
    const topic = topicById.get(document.topicId)
    if (!topic) throw new Error(`数据库中找不到话题 ${document.topicId}（${document.path}）。请重新导出清单。`)
    if (topic.sceneId !== document.sceneId) {
      throw new Error(`话题所属学习包已变化：${document.path}。请重新运行 pnpm docs:export。`)
    }
    const rawContent = learningOnly ? '' : readFileSync(absolutePath, 'utf8')
    const parsedTeaching = learningOnly ? { teachingMarkdown: topic.teachingMarkdown ?? '' } : parseTeachingFile(rawContent, document.path)
    const content = learningOnly
      ? documentWithWritingFrontmatter(writingFrontmatterFromContentConfig(topic.contentConfig), topic.teachingMarkdown ?? '')
      : rawContent
    const teachingMarkdown = parsedTeaching.teachingMarkdown
    const writing = parsedTeaching.writing
    const learningContent = learningAbsolutePath && existsSync(learningAbsolutePath) ? readFileSync(learningAbsolutePath, 'utf8') : undefined
    const learning = learningContent === undefined ? undefined : parseDocument(learningContent, document.learningPath!).learning
    if (learningContent !== undefined && !learning) throw new Error(`${document.learningPath} 缺少 learning Front Matter。`)
    if (learning?.exercises?.pipeline) materializePipeline(document.topicId, learning.exercises.pipeline, document.learningPath!)
    const databaseLearningContent = learning
      ? documentWithLearningConfig(learningConfigFromTopic(topic, topic.id))
      : undefined
    const databaseTeachingContent = documentWithWritingFrontmatter(
      writingFrontmatterFromContentConfig(topic.contentConfig),
      topic.teachingMarkdown ?? '',
    )
    const localHash = sha256(content)
    const databaseHash = sha256(databaseTeachingContent)
    // 学习配置按重新序列化后的文本比较。手写 YAML 的缩进和 js-yaml 从数据库导出的缩进不同，不能把这种字节差异当成数据库被改过。
    const rawLearningHash = learningContent === undefined ? undefined : sha256(learningContent)
    const learningLocalHash = learning ? sha256(documentWithLearningConfig(learning)) : undefined
    const learningDatabaseHash = databaseLearningContent === undefined ? undefined : sha256(databaseLearningContent)
    const learningBaseline = document.exportedLearningSha256
    // 旧清单里的 learning 哈希有的是导出时的规范 YAML，有的是某次 sync 写下的原文。
    // 只有这个基准还能对上当前文件或当前数据库时，才说明数据库离开了上次记录。
    const learningBaselineRecognized = learningBaseline !== undefined && (
      learningBaseline === learningDatabaseHash
      || learningBaseline === learningLocalHash
      || learningBaseline === rawLearningHash
    )
    const learningDbChanged = Boolean(
      learningDatabaseHash !== undefined
      && learningBaseline !== undefined
      && learningDatabaseHash !== learningBaseline
      && learningBaselineRecognized,
    )
    const localChanged = learningOnly
      ? learningLocalHash !== learningDatabaseHash
      : localHash !== databaseHash || (learningLocalHash !== undefined && learningLocalHash !== learningDatabaseHash)
    const teachingDbChanged = databaseHash !== document.exportedSha256 && localHash !== databaseHash
    const dbChanged = learningOnly ? learningDbChanged : teachingDbChanged || learningDbChanged
    const localMatchesExport = learningOnly
      ? learningLocalHash !== undefined && (learningLocalHash === learningBaseline || rawLearningHash === learningBaseline)
      : localHash === document.exportedSha256 && (learningLocalHash === undefined || learningLocalHash === learningBaseline || rawLearningHash === learningBaseline)
    if (!localChanged) unchanged++
    else if (force || !dbChanged) changed.push({ ...document, content, teachingMarkdown, writing, learning, learningContent })
    else if (localMatchesExport) databaseChanged.push(document.path)
    else conflicts.push(document.path)
  }

  if (missing.length) {
    console.warn(`跳过 ${missing.length} 个已从本地删除的文件（不会清空数据库）：`)
    missing.forEach((path) => console.warn(`  - ${path}`))
  }

  if (databaseChanged.length) {
    console.warn(`跳过 ${databaseChanged.length} 份仅数据库有新改动的文档，请先重新导出后再编辑：`)
    databaseChanged.forEach((path) => console.warn(`  - ${path}`))
  }

  if (conflicts.length) {
    console.error(`发现 ${conflicts.length} 份本地和数据库都已修改的冲突文档：`)
    conflicts.forEach((path) => console.error(`  - ${path}`))
    throw new Error('同步已取消，数据库未写入。请先备份本地改动并重新导出，再合并冲突内容。')
  }

  if (dryRun) {
    console.log(`${force ? '强制覆盖预览' : '预览'}：将更新 ${changed.length} 份${learningOnly ? '学习配置' : '文档'}，未变化 ${unchanged} 份，仅数据库变化 ${databaseChanged.length} 份，缺失 ${missing.length} 份。`)
    changed.forEach((document) => console.log(`  - ${document.path}`))
    return
  }

  if (changed.length) {
    console.log(`${force ? '强制覆盖' : '即将更新'} ${changed.length} 份${learningOnly ? '学习配置（不更新教学正文）' : '教学文档'}：`)
    changed.forEach((document) => console.log(`  - ${document.path}`))
    // 按文档独立事务，避免大批量 chunk_models 把交互式事务拖过超时。
    const synced: typeof changed = []
    for (const [index, document] of changed.entries()) {
      console.log(`  [${index + 1}/${changed.length}] ${document.path}`)
      await prisma.$transaction(
        async (tx) => {
          if (!learningOnly) {
            const existing = await tx.trainingTopic.findUniqueOrThrow({
              where: { id: document.topicId },
              select: { contentConfig: true },
            })
            await tx.trainingTopic.update({
              where: { id: document.topicId },
              data: {
                teachingMarkdown: document.teachingMarkdown,
                ...(document.writing
                  ? { contentConfig: mergeTranslationWritingIntoContentConfig(existing.contentConfig, document.writing) as Prisma.InputJsonValue }
                  : {}),
              },
            })
          }
          if (document.learning) await syncLearningConfig(tx, document.topicId, document.learning, document.learningPath ?? document.path)
        },
        { maxWait: 10_000, timeout: 180_000 },
      )
      synced.push(document)
    }
    const changedById = new Map(synced.map((document) => [document.topicId, { teaching: sha256(document.content), learning: document.learning ? sha256(documentWithLearningConfig(document.learning)) : undefined }]))
    manifest.documents = manifest.documents.map((document) => ({
      ...document,
      exportedSha256: learningOnly ? document.exportedSha256 : changedById.get(document.topicId)?.teaching ?? document.exportedSha256,
      exportedLearningSha256: changedById.get(document.topicId)?.learning ?? document.exportedLearningSha256,
    }))
    manifest.generatedAt = new Date().toISOString()
    writeFileSync(MANIFEST_PATH, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
  }
  console.log(`同步完成：更新 ${changed.length} 份${learningOnly ? '学习配置' : '文档'}，未变化 ${unchanged} 份，仅数据库变化并跳过 ${databaseChanged.length} 份，缺失并跳过 ${missing.length} 份。`)
}

async function main() {
  const args = process.argv.slice(2)
  const command = args.find((argument) => argument === 'export' || argument === 'export-learning' || argument === 'sync' || argument === 'sync-learning')
  const dryRun = args.includes('--dry-run')
  const force = args.includes('--force')
  const filters = args
    .filter((argument) => argument !== command && argument !== '--dry-run' && argument !== '--force' && !argument.startsWith('--'))
    .map(normalizeSyncFilter)
    .filter(Boolean)
  if (!command) {
    throw new Error('用法：sync-teaching-docs.ts <export|export-learning|sync|sync-learning> [--dry-run] [--force] [学习包或话题路径...]')
  }
  if ((command === 'export' || command === 'export-learning') && dryRun) throw new Error('export 命令不支持 --dry-run。')
  if ((command === 'export' || command === 'export-learning') && force) throw new Error('export 命令不支持 --force。')
  if ((command === 'export' || command === 'export-learning') && filters.length) {
    throw new Error('export 暂不支持路径过滤；请用 docs:sync / docs:sync-learning 指定学习包。')
  }

  loadRootEnv()
  const prisma = new PrismaClient()
  try {
    if (command === 'export' || command === 'export-learning') await exportDocuments(prisma, command === 'export-learning')
    else await syncDocuments(prisma, dryRun, force, command === 'sync-learning', filters)
  } finally {
    await prisma.$disconnect()
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error)
  process.exitCode = 1
})
