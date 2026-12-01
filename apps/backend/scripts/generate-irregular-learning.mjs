/**
 * 从「不规则动词专区」教学正文 + .learning.md 生成 .learning/ 分组 YAML。
 * 每个目标动词一个文件，练习重点：V1 / V2 / V3 选用。
 *
 * 用法：
 *   pnpm --filter @manyu/backend exec node scripts/generate-irregular-learning.mjs
 *   pnpm --filter @manyu/backend docs:merge-learning -- "apps/docs-md/学习包/不规则动词专区"
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import yaml from 'js-yaml'

const __dirname = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(__dirname, '../../docs-md/学习包/不规则动词专区')

const FORM_HINT = {
  原形: '习惯/现在：用原形 V1',
  过去式: '过去事件：用过去式 V2',
  过去分词: '完成时或被动：用过去分词 V3',
  '过去分词（被动）': '被动：be + 过去分词 V3',
}

function slugify(verb) {
  return String(verb).normalize('NFC').trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'verb'
}

function parseFrontmatter(content) {
  const match = content.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/)
  if (!match) return { learning: {} }
  const doc = yaml.load(match[1], { schema: yaml.JSON_SCHEMA }) || {}
  return { learning: doc.learning || {} }
}

function normalizeForms(v1, v2, v3) {
  const clean = (s) => String(s).replace(/\s+/g, '')
  return `${clean(v1)} / ${clean(v2)} / ${clean(v3)}`
}

function formFromLabel(label) {
  const t = String(label)
  if (/V1|原形/.test(t)) return '原形'
  if (/V2|过去式/.test(t)) return '过去式'
  if (/被动|其他结构/.test(t)) return '过去分词（被动）'
  if (/V3|过去分词|完成/.test(t)) return '过去分词'
  return t
}

function formLabel(form) {
  if (/原形/.test(form)) return '原形'
  if (/过去式/.test(form)) return '过去式'
  if (/被动/.test(form)) return '过去分词（被动）'
  if (/过去分词/.test(form)) return '过去分词'
  return form || '形式'
}

function extractExamplesFromBlock(block) {
  const examples = []

  // 02：例句左、形式右
  for (const cell of block.matchAll(/\*\*([^*]+)\*\*<br>\s*([^\n|]+)\s*\|\s*([^|\n]+)/g)) {
    examples.push({ en: cell[1].trim(), zh: cell[2].trim(), form: formFromLabel(cell[3]) })
  }
  if (examples.length >= 2) return examples

  // 03/04：形式左、例句右
  for (const cell of block.matchAll(/\|\s*\*\*((?:V[123]|原形|过去)[^*]*)\*\*\s*\|\s*\*\*([^*]+)\*\*<br>\s*([^|\n]+)/g)) {
    examples.push({ en: cell[2].trim(), zh: cell[3].trim(), form: formFromLabel(cell[1]) })
  }
  if (examples.length >= 2) return examples

  // 05：V1 `come` | **en** zh
  for (const cell of block.matchAll(/\|\s*V([123])[^|]*\|\s*\*\*([^*]+)\*\*\s*([^|\n]+)/g)) {
    const label = cell[1] === '1' ? '原形' : cell[1] === '2' ? '过去式' : '过去分词'
    examples.push({ en: cell[2].trim(), zh: cell[3].trim(), form: label })
  }
  if (examples.length >= 2) return examples

  // 06：分段 **V1 · 原形** + **en** + zh
  for (const cell of block.matchAll(/\*\*V([123])[^*]*\*\*\s*\n+\s*\*\*([^*]+)\*\*\s*\n+([^\n*#|]+)/g)) {
    const label = cell[1] === '1' ? '原形' : cell[1] === '2' ? '过去式' : '过去分词'
    examples.push({ en: cell[2].trim(), zh: cell[3].trim(), form: label })
  }
  return examples
}

function extractVerbSections(md) {
  const sections = []
  const headingRe = /^#{1,2}\s+(?:\d+\.\s+)?([a-zA-Z][a-zA-Z]*(?:\s*\/\s*[a-zA-Z]+)?)\s*[–—-]\s*([^\n]+?)\s*$/gm
  const matches = [...md.matchAll(headingRe)]
  for (let i = 0; i < matches.length; i++) {
    const m = matches[i]
    const block = md.slice(m.index, i + 1 < matches.length ? matches[i + 1].index : md.length)
    const verb = m[1].trim().toLowerCase().split(/\s+/)[0].split('/')[0]
    // 排除 A–B–A 这类类型标记，以及非动词标题
    if (!/^[a-z]{2,}$/.test(verb)) continue
    if (/^(type|form|note)$/i.test(verb)) continue
    if (/认识|常见|如何|综合|其他|对照|区别|模式|形式与例句|使用要点|核心意义/.test(m[0])) continue

    const rest = m[2].replace(/\s*[（(][^）)]+[）)]\s*$/, '').trim()
    const parts = rest.split(/\s*[–—-]\s*/).map((p) => p.trim()).filter(Boolean)
    const forms = parts.length >= 2 ? normalizeForms(verb, parts[0], parts[1]) : null

    const meaningMatch = block.match(/\*\*基本意义\*\*[：:]\s*([^\n]+)/)
      || block.match(/\*\*核心释义[：:]*\*\*\s*([^\n]+)/)
      || block.match(/\*\*核心意义[：:]*\*\*\s*([^\n]+)/)
      || block.match(/^##\s*核心意义\s*\n+([^\n#]+)/m)
    const meaning = meaningMatch ? meaningMatch[1].trim() : verb
    const examples = extractExamplesFromBlock(block)
    if (examples.length >= 2) sections.push({ verb, forms, meaning, examples })
  }
  return sections
}

function sectionsFromLearning(learning) {
  const models = learning.chunk_models || learning.chunkModels || []
  const sections = []
  for (const model of models) {
    const note = (model.notes || []).find((n) => /核心词形/.test(n)) || ''
    const formsMatch = note.match(/核心词形[：:]\s*(.+)$/)
    const verb = String(model.structure || '').split(':')[0].trim().toLowerCase().split(/\s+/)[0]
    if (!/^[a-z]+$/.test(verb)) continue
    const examples = (model.examples || []).map((en, idx) => ({
      en,
      zh: `把这句话用正确的 ${verb} 形式说出来`,
      form: idx === 0 ? '原形' : idx === 1 ? '过去式' : idx === 2 ? '过去分词' : '过去分词（被动）',
      promptEn: en,
    }))
    if (examples.length >= 2) {
      sections.push({
        verb,
        forms: formsMatch ? formsMatch[1].trim() : null,
        meaning: model.meaning || verb,
        examples,
        drillMode: 'form_fill',
      })
    }
  }
  return sections
}

function buildVerbYaml(section, sequence) {
  const { verb, forms, meaning, examples, drillMode } = section
  const pattern = forms || `${verb} / ? / ?`
  const id = `${String(sequence).padStart(2, '0')}-${slugify(verb)}`
  const zhItems = examples.slice(0, 5).map((ex) => {
    const label = formLabel(ex.form)
    if (drillMode === 'form_fill') {
      return {
        zh: `（${label}）复述：${ex.en}`,
        answer: ex.en,
        hint: FORM_HINT[label] || `选用正确的 ${verb} 形式`,
      }
    }
    return {
      zh: `${ex.zh}（${label}）`,
      answer: ex.en,
      hint: FORM_HINT[label] || `选用正确的 ${verb} 形式`,
    }
  })
  const enItems = examples.slice(0, 4).map((ex) => {
    const label = formLabel(ex.form)
    return {
      en: ex.en,
      answer: drillMode === 'form_fill' ? `${label}` : `${ex.zh}（${label}）`,
      hint: '先找时态线索，再判断是 V1 / V2 / V3',
    }
  })

  const pipeline = [
    {
      key: `${id}-forms`,
      type: 'pattern_drill',
      title: `${verb}：三种形式选用`,
      pattern,
      patternMeaning: meaning,
      direction: 'zh_to_en',
      items: zhItems,
    },
    {
      key: `${id}-forms-listen`,
      type: 'pattern_drill',
      title: drillMode === 'form_fill' ? `听辨 ${verb} 的形式身份` : `听辨 ${verb} 的形式`,
      pattern,
      patternMeaning: meaning,
      direction: 'en_to_zh',
      items: enItems,
    },
  ]

  const v1 = examples.find((e) => /原形/.test(e.form))
  const v2 = examples.find((e) => /过去式/.test(e.form) && !/被动/.test(e.form))
  const v3 = examples.find((e) => /过去分词/.test(e.form))
  if (v1 && v2 && v3) {
    pipeline.push({
      key: `${id}-form-ladder`,
      type: 'sentence_decomposition',
      title: `${verb}：从现在到过去再到完成`,
      sourceKind: 'pattern',
      sourceText: pattern,
      fullSentence: v3.en,
      fullSentenceZh: drillMode === 'form_fill' ? v3.en : v3.zh,
      levels: [
        { level: 1, label: '现在/习惯（V1）', en: v1.en, zh: drillMode === 'form_fill' ? v1.en : v1.zh, hint: FORM_HINT['原形'], highlight: '' },
        { level: 2, label: '过去事件（V2）', en: v2.en, zh: drillMode === 'form_fill' ? v2.en : v2.zh, hint: FORM_HINT['过去式'], highlight: '' },
        { level: 3, label: '完成/被动（V3）', en: v3.en, zh: drillMode === 'form_fill' ? v3.en : v3.zh, hint: FORM_HINT['过去分词'], highlight: '' },
      ],
    })
  }

  return { learning: { exercises: { pipeline } } }
}

function dumpYaml(doc) {
  return yaml.dump(doc, { lineWidth: -1, noRefs: true, quotingType: "'" })
}

function splitMaterials(learning) {
  const {
    vocabulary = [],
    chunks = [],
    patterns = [],
    chunk_models: chunkModelsSnake,
    chunkModels,
    exercises = {},
  } = learning
  const models = chunkModelsSnake || chunkModels || []
  return {
    learning: {
      vocabulary,
      chunks,
      patterns,
      ...(models.length ? { chunk_models: models } : {}),
      exercises: { enabled: exercises.enabled !== false, pipeline: [] },
    },
  }
}

function main() {
  const files = readdirSync(ROOT).filter((f) => f.endsWith('.md') && !f.endsWith('.learning.md'))
  let topics = 0
  let verbFiles = 0

  for (const mdFile of files) {
    const stem = mdFile.replace(/\.md$/, '')
    const teachingPath = join(ROOT, mdFile)
    const learningPath = join(ROOT, `${stem}.learning.md`)
    const dir = join(ROOT, `${stem}.learning`)

    const teaching = readFileSync(teachingPath, 'utf8')
    const learningRaw = existsSync(learningPath) ? readFileSync(learningPath, 'utf8') : '---\nlearning: {}\n---\n'
    const { learning } = parseFrontmatter(learningRaw)

    let sections = extractVerbSections(teaching)
    if (!sections.length) sections = sectionsFromLearning(learning)

    if (existsSync(dir)) rmSync(dir, { recursive: true, force: true })
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, '00-materials.yaml'), dumpYaml(splitMaterials(learning)), 'utf8')

    const seen = new Map()
    sections.forEach((section, index) => {
      const base = slugify(section.verb)
      const count = (seen.get(base) || 0) + 1
      seen.set(base, count)
      const seq = index + 1
      const name = `${String(seq).padStart(2, '0')}-${base}${count > 1 ? `-${count}` : ''}.yaml`
      writeFileSync(join(dir, name), dumpYaml(buildVerbYaml(section, seq)), 'utf8')
      verbFiles += 1
    })

    if (!sections.length) {
      const introVerbs = (learning.vocabulary || []).filter((w) => typeof w === 'string' && /^[a-z]+$/i.test(w)).slice(0, 8)
      if (introVerbs.length) {
        writeFileSync(join(dir, '01-core-forms.yaml'), dumpYaml({
          learning: {
            exercises: {
              pipeline: [{
                key: 'core-irregular-recall',
                type: 'pattern_drill',
                title: '核心不规则动词形式回想',
                pattern: 'V1 / V2 / V3',
                patternMeaning: '按三态回想常见不规则动词',
                direction: 'zh_to_en',
                items: introVerbs.map((v) => ({
                  zh: `写出 ${v} 的三态（原形 / 过去式 / 过去分词），并造一个过去式句子`,
                  answer: v,
                  hint: `先写原形 ${v}，再回忆过去式和过去分词`,
                })),
              }],
            },
          },
        }), 'utf8')
        verbFiles += 1
      }
    }

    console.log(`✓ ${stem}.learning  (${sections.length} verbs)`)
    topics += 1
  }

  console.log(`完成：${topics} 个话题，${verbFiles} 个动词 YAML`)
}

main()
