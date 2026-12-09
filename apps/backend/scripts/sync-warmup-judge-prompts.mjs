import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const srcPath = path.join(root, 'apps/backend/src/modules/practice-ai/prompts/warmup-judge.prompt.ts')
const outPath = path.join(root, 'docs/evaluations/warmup-core-verbs-prompts.json')
const src = fs.readFileSync(srcPath, 'utf8')

const normalize = (value) => value.replace(/\r\n/g, '\n')
const common = src.match(/const COMMON_RULES = `([\s\S]*?)`;/)?.[1]
const typesBlock = src.match(/const TYPE_RULES[\s\S]*?= (\{[\s\S]*?\});/)?.[1]
const dirBlock = src.match(/const DIRECTION_RULES = (\{[\s\S]*?\});/)?.[1]
if (!common || !typesBlock || !dirBlock) throw new Error('failed to parse warmup-judge.prompt.ts')

const TYPE_RULES = eval(`(${normalize(typesBlock)})`)
const DIRECTION_RULES = eval(`(${normalize(dirBlock)})`)
const out = {
  common: normalize(common),
  chunk_substitution: TYPE_RULES.chunk_substitution,
  vocab_drill: TYPE_RULES.vocab_drill,
  vocab_sentence_building: TYPE_RULES.vocab_sentence_building,
  pattern_drill: TYPE_RULES.pattern_drill,
  zh_to_en: DIRECTION_RULES.zh_to_en,
  en_to_zh: DIRECTION_RULES.en_to_zh,
}

fs.writeFileSync(outPath, `${JSON.stringify(out, null, 2)}\n`)
console.log('synced', outPath)
