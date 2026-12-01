/**
 * 只读探测源库（测试）内容表白名单行数，不写任何数据。
 * 用法：pnpm --filter @manyu/backend exec node scripts/inspect-content-source.mjs
 * 可选：SOURCE_DATABASE_URL=...（默认读 .env 的 DATABASE_URL）
 */
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { loadEnvFile } from 'node:process'
import { fileURLToPath } from 'node:url'
import pg from 'pg'

const __dirname = dirname(fileURLToPath(import.meta.url))
const envPath = resolve(__dirname, '../.env')
if (existsSync(envPath)) {
  try { loadEnvFile(envPath) } catch { /* ignore */ }
}

const TABLES = [
  'file_asset', 'file_reference', 'vocabulary', 'chunk', 'sentence_pattern', 'dictionary_entry',
  'chunk_example', 'chunk_model', 'chunk_model_example', 'scene_category', 'package_group', 'game_map',
  'scene', 'scene_prerequisite', 'scene_material_reference', 'scene_vocabulary', 'scene_chunk', 'scene_sentence_pattern',
  'ink_script', 'training_topic', 'training_topic_vocab', 'training_topic_chunk', 'training_topic_sentence_pattern', 'training_topic_chunk_model',
  'script_episode', 'script_episode_vocab', 'script_episode_chunk', 'script_episode_sentence_pattern', 'novel_package',
  'game_character', 'tts_voice_asset', 'character_voice_binding', 'game_location', 'game_room', 'game_activity', 'game_room_activity',
  'game_commitment', 'game_quest', 'game_quest_stage', 'game_quest_stage_action', 'nqtr_chapter', 'nqtr_chapter_vocab', 'nqtr_chapter_chunk',
  'nqtr_chapter_sentence_pattern', 'nqtr_chapter_character', 'nqtr_chapter_location', 'scene_nqtr_character', 'package_group_item',
  'daily_sentence', 'achievement_def',
]

const FILE_GROUPS = ['library', 'tts', 'learning_pack', 'learning_pack_delta', 'scene_cover', 'epub']
const REF_TYPES = [
  'story_asset', 'story_content_asset', 'dictionary_pronunciation_audio', 'library_vocab_example',
  'tts_story_line', 'tts_writing_dialogue', 'tts_default_answer', 'tts_entts',
]

const raw = process.env.SOURCE_DATABASE_URL || process.env.TEST_DATABASE_URL || process.env.DATABASE_URL
if (!raw) {
  console.error('缺少 SOURCE_DATABASE_URL / DATABASE_URL')
  process.exit(1)
}

const u = new URL(raw)
u.searchParams.delete('schema')
const timeout = u.searchParams.get('connect_timeout')
u.searchParams.delete('connect_timeout')
if (u.password) {
  const masked = new URL(u.toString())
  masked.password = '***'
  console.log('source:', masked.toString())
}

const client = new pg.Client({
  connectionString: u.toString(),
  connectionTimeoutMillis: timeout ? Number(timeout) * 1000 : 30_000,
})

await client.connect()
const db = (await client.query('SELECT current_database() AS n, current_user AS u')).rows[0]
console.log(`connected: db=${db.n} user=${db.u}`)
console.log('')

let total = 0
for (const table of TABLES) {
  const exists = (await client.query(
    `SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name=$1`,
    [table],
  )).rows.length
  if (!exists) {
    console.log(`${table.padEnd(36)} MISSING`)
    continue
  }

  let rows
  if (table === 'file_asset') {
    rows = (await client.query(
      `SELECT count(*)::int AS c FROM "file_asset" WHERE "group" = ANY($1::"FileAssetGroup"[])`,
      [FILE_GROUPS],
    )).rows[0].c
    const all = (await client.query(`SELECT count(*)::int AS c FROM "file_asset"`)).rows[0].c
    const skipped = all - rows
    console.log(`${table.padEnd(36)} ${String(rows).padStart(8)} content  (skip ${skipped} non-content / total ${all})`)
  } else if (table === 'file_reference') {
    rows = (await client.query(
      `SELECT count(*)::int AS c FROM "file_reference" WHERE "bizType" = ANY($1::text[])`,
      [REF_TYPES],
    )).rows[0].c
    const all = (await client.query(`SELECT count(*)::int AS c FROM "file_reference"`)).rows[0].c
    const skipped = all - rows
    console.log(`${table.padEnd(36)} ${String(rows).padStart(8)} content  (skip ${skipped} non-content / total ${all})`)
  } else {
    rows = (await client.query(`SELECT count(*)::int AS c FROM "${table}"`)).rows[0].c
    console.log(`${table.padEnd(36)} ${String(rows).padStart(8)}`)
  }
  total += rows
}

// 抽样几个关键字段，确认能真正 SELECT *
const samples = {}
for (const table of ['scene', 'vocabulary', 'training_topic', 'dictionary_entry']) {
  const { rows } = await client.query(`SELECT * FROM "${table}" LIMIT 1`)
  samples[table] = rows[0]
    ? Object.keys(rows[0]).slice(0, 8).join(', ') + (Object.keys(rows[0]).length > 8 ? ', ...' : '')
    : '(empty)'
}

console.log('')
console.log('---')
console.log('content rows to sync (filtered):', total)
console.log('sample columns:')
for (const [table, cols] of Object.entries(samples)) {
  console.log(`  ${table}: ${cols}`)
}

await client.end()
