/**
 * 按数据库当前标题重写「中文翻译题集 / 英文翻译题集」docs-md，
 * 并在 .md Front Matter 写入 writing.source（句子原文）等字段，更新清单路径。
 *
 * Usage: node scripts/export-translation-pack-docs.mjs
 */
import { createHash } from 'crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { dirname, join, resolve } from 'path'
import { fileURLToPath } from 'url'
import { dump } from 'js-yaml'
import { PrismaClient } from '@prisma/client'

const __dirname = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(__dirname, '../../..')
const DOCS_ROOT = resolve(REPO_ROOT, 'apps/docs-md')
const MANIFEST_PATH = resolve(DOCS_ROOT, '.teaching-docs.json')
const ENV_PATH = resolve(__dirname, '../.env')

const PACKS = [
  { sceneId: 'cmvhb8u6a0002sba46d9zr13e', dirName: '中文翻译题集' },
  { sceneId: 'cmvhb8u7c0004sba483oi4ub1', dirName: '英文翻译题集' },
]

function loadEnv() {
  if (!existsSync(ENV_PATH)) return
  const env = readFileSync(ENV_PATH, 'utf8')
  for (const line of env.split('\n')) {
    const m = line.match(/^DATABASE_URL=(.*)$/)
    if (m) process.env.DATABASE_URL = m[1].replace(/^["']|["']$/g, '')
  }
}

function sha256(content) {
  return createHash('sha256').update(content, 'utf8').digest('hex')
}

function safePathSegment(value, fallback) {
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

function emptyLearningContent() {
  const frontmatter = dump(
    {
      learning: {
        vocabulary: [],
        chunks: [],
        patterns: [],
        exercises: { enabled: true, pipeline: [] },
      },
    },
    { noRefs: true, lineWidth: -1, quotingType: '"', forceQuotes: false },
  )
  return `---\n${frontmatter}---\n`
}

function writingFrontmatterFromContentConfig(contentConfig) {
  const writing = contentConfig?.writing
  if (!writing || writing.genre !== 'translation') return null
  const segments = Array.isArray(writing.segments)
    ? writing.segments
      .filter((item) => item && typeof item === 'object')
      .map((item, index) => ({
        id: item.id || `s${index + 1}`,
        source: String(item.source ?? ''),
        reference: typeof item.reference === 'string' ? item.reference : undefined,
        hint: typeof item.hint === 'string' ? item.hint : undefined,
        referenceExplanation: typeof item.referenceExplanation === 'string' ? item.referenceExplanation : undefined,
      }))
      .filter((item) => item.source.trim())
    : []
  const first = segments[0] ?? {}
  const source = String(writing.sourceText ?? segments.map((item) => item.source).join('\n\n') ?? '').trim()
  if (!source) return null
  const payload = {
    genre: 'translation',
    direction: writing.direction,
    scope: writing.scope,
  }
  if (writing.sourceTitle) payload.sourceTitle = writing.sourceTitle
  payload.source = source
  if (writing.scope === 'sentence') {
    if (first.reference !== undefined) payload.reference = first.reference
    if (first.hint !== undefined) payload.hint = first.hint
    if (first.referenceExplanation !== undefined) payload.referenceExplanation = first.referenceExplanation
  }
  // 字段顺序需与 sync-teaching-docs.ts writingConfigForYaml 一致，避免 hash 误判
  if (writing.minWords != null) payload.minWords = writing.minWords
  if (writing.maxWords != null) payload.maxWords = writing.maxWords
  if (writing.scope === 'article' && segments.length) {
    payload.segments = segments.map((segment) => {
      const item = { id: segment.id, source: segment.source }
      if (segment.reference !== undefined) item.reference = segment.reference
      if (segment.hint !== undefined) item.hint = segment.hint
      if (segment.referenceExplanation !== undefined) {
        item.referenceExplanation = segment.referenceExplanation
      }
      return item
    })
  }
  return payload
}

function documentWithWriting(writing, teachingMarkdown) {
  if (!writing) return teachingMarkdown ?? ''
  const frontmatter = dump({ writing }, { noRefs: true, lineWidth: -1, quotingType: '"', forceQuotes: false })
  const body = (teachingMarkdown ?? '').replace(/^\uFEFF/, '')
  return body
    ? `---\n${frontmatter}---\n${body.startsWith('\n') ? body.slice(1) : body}`
    : `---\n${frontmatter}---\n`
}

async function main() {
  loadEnv()
  if (!process.env.DATABASE_URL) throw new Error('缺少 DATABASE_URL')

  const prisma = new PrismaClient()
  const manifest = JSON.parse(readFileSync(MANIFEST_PATH, 'utf8'))
  const byTopicId = new Map(manifest.documents.map((doc) => [doc.topicId, doc]))
  const learningContent = emptyLearningContent()
  const learningHash = sha256(learningContent)

  try {
    for (const pack of PACKS) {
      const dir = join(DOCS_ROOT, '写作包', pack.dirName)
      mkdirSync(dir, { recursive: true })

      // 清空旧文件（含带序号的旧文件名）
      for (const name of readdirSync(dir)) {
        rmSync(join(dir, name), { force: true })
      }

      const topics = await prisma.trainingTopic.findMany({
        where: { sceneId: pack.sceneId },
        orderBy: { sortOrder: 'asc' },
        select: {
          id: true,
          title: true,
          teachingMarkdown: true,
          contentConfig: true,
          scene: { select: { id: true, title: true, contentMode: true } },
        },
      })

      const used = new Set()
      for (const topic of topics) {
        const base = safePathSegment(topic.title, `topic-${topic.id.slice(-6)}`)
        let fileName = `${base}.md`
        let key = fileName.toLocaleLowerCase('en-US')
        if (used.has(key)) {
          fileName = `${base}-${topic.id.slice(-6)}.md`
          key = fileName.toLocaleLowerCase('en-US')
        }
        used.add(key)

        const writing = writingFrontmatterFromContentConfig(topic.contentConfig)
        if (!writing) {
          throw new Error(`${pack.dirName}/${topic.title} 缺少 translation contentConfig`)
        }
        const mdContent = documentWithWriting(writing, topic.teachingMarkdown ?? '')
        const mdPath = join(dir, fileName)
        const learningPath = join(dir, fileName.replace(/\.md$/i, '.learning.md'))
        writeFileSync(mdPath, mdContent, 'utf8')
        writeFileSync(learningPath, learningContent, 'utf8')

        const relPath = `写作包/${pack.dirName}/${fileName}`
        const relLearning = `写作包/${pack.dirName}/${fileName.replace(/\.md$/i, '.learning.md')}`
        const next = {
          topicId: topic.id,
          sceneId: topic.scene.id,
          contentMode: 'writing',
          packageTitle: topic.scene.title,
          topicTitle: topic.title,
          path: relPath,
          exportedSha256: sha256(mdContent),
          learningPath: relLearning,
          exportedLearningSha256: learningHash,
        }
        if (byTopicId.has(topic.id)) {
          Object.assign(byTopicId.get(topic.id), next)
        } else {
          manifest.documents.push(next)
          byTopicId.set(topic.id, next)
        }
      }

      console.log(`Rewrote ${topics.length} topics in ${pack.dirName}`)
    }

    manifest.generatedAt = new Date().toISOString()
    writeFileSync(MANIFEST_PATH, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
    console.log('Updated', MANIFEST_PATH)
  } finally {
    await prisma.$disconnect()
  }
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
