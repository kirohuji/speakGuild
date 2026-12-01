/**
 * 在生产机执行：从开放的测试库拉取内容表，按主键 upsert 进本机生产库。
 * 不碰用户 / 进度 / 订单等表；生产多出来的内容默认不删。
 *
 * 环境变量：
 *   SOURCE_DATABASE_URL  测试库（可公网访问）
 *   TARGET_DATABASE_URL  生产库（默认读本机 .env 的 DATABASE_URL）
 *
 * 用法（在 apps/backend 或仓库根目录）：
 *   # 预览
 *   SOURCE_DATABASE_URL="postgresql://...@115.159.95.166:5432/manyuding_test?schema=public" \
 *     pnpm --filter @manyu/backend content:sync -- --dry-run
 *
 *   # 真正写入
 *   SOURCE_DATABASE_URL="..." pnpm --filter @manyu/backend content:sync -- --apply
 *
 *   # 只同步部分表
 *   SOURCE_DATABASE_URL="..." pnpm --filter @manyu/backend content:sync -- --apply --tables=vocabulary,chunk,scene
 *
 * Windows PowerShell：
 *   $env:SOURCE_DATABASE_URL="postgresql://..."
 *   pnpm --filter @manyu/backend content:sync -- --dry-run
 *   pnpm --filter @manyu/backend content:sync -- --apply
 */

import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { loadEnvFile } from 'node:process'
import { fileURLToPath } from 'node:url'
import pg from 'pg'

const __dirname = dirname(fileURLToPath(import.meta.url))
const envPath = resolve(__dirname, '../.env')
if (existsSync(envPath)) {
  try {
    loadEnvFile(envPath)
  } catch {
    // ignore malformed optional env
  }
}

const args = process.argv.slice(2)
const DRY_RUN = args.includes('--dry-run') || !args.includes('--apply')
const PER_TABLE = args.includes('--per-table')
const tablesArg = args.find((a) => a.startsWith('--tables='))
const ONLY = tablesArg
  ? new Set(tablesArg.slice('--tables='.length).split(',').map((s) => s.trim()).filter(Boolean))
  : null

/**
 * 按外键依赖排序的内容表白名单。
 *
 * 有意排除：
 * - 一切用户进度 / 账号 / 订单 / 通知 / 反馈
 * - ai_provider（避免测试 API Key 覆盖生产）
 * - learning_package / delta_package（发布物，建议生产重新生成）
 * - content_review_request（审核流程）
 * - theme_preset / membership_plan / system_config / coupon（运营配置，按需另同步）
 * - mobile_bundle / offline_model_version（客户端发布，不是学习内容）
 */
const TABLES = [
  'file_asset', // 同步时会过滤掉 user_recording / avatar 等非内容 group
  'file_reference', // 内容侧引用（剧本素材/词典音频/词库例句等）；过滤掉用户录音等 bizType
  'vocabulary',
  'chunk',
  'sentence_pattern',
  'dictionary_entry',
  'chunk_example',
  'chunk_model',
  'chunk_model_example',
  'scene_category',
  'package_group',
  'game_map',
  'scene',
  'scene_prerequisite',
  'scene_material_reference',
  'scene_vocabulary',
  'scene_chunk',
  'scene_sentence_pattern',
  'ink_script',
  'training_topic',
  'training_topic_vocab',
  'training_topic_chunk',
  'training_topic_sentence_pattern',
  'training_topic_chunk_model',
  'script_episode',
  'script_episode_vocab',
  'script_episode_chunk',
  'script_episode_sentence_pattern',
  'novel_package',
  'game_character',
  'tts_voice_asset', // 依赖目标库已有同 id 的 ai_provider，否则跳过该行
  'character_voice_binding',
  'game_location',
  'game_room',
  'game_activity',
  'game_room_activity',
  'game_commitment',
  'game_quest',
  'game_quest_stage',
  'game_quest_stage_action',
  'nqtr_chapter',
  'nqtr_chapter_vocab',
  'nqtr_chapter_chunk',
  'nqtr_chapter_sentence_pattern',
  'nqtr_chapter_character',
  'nqtr_chapter_location',
  'scene_nqtr_character',
  'package_group_item',
  'daily_sentence',
  'achievement_def',
]

/** file_asset.group：只同步内容相关，避免把测试用户录音等灌进生产 */
const FILE_ASSET_CONTENT_GROUPS = new Set([
  'library',
  'tts',
  'learning_pack',
  'learning_pack_delta',
  'scene_cover',
  'epub',
])

/** file_reference.bizType：只同步内容引用，排除用户头像/练习录音/作品等 */
const FILE_REFERENCE_CONTENT_BIZ_TYPES = new Set([
  'story_asset',
  'story_content_asset',
  'dictionary_pronunciation_audio',
  'library_vocab_example',
  'tts_story_line',
  'tts_writing_dialogue',
  'tts_default_answer',
  'tts_entts',
])

const OWNER_COLS = new Set([
  'ownerId',
  'owner_id',
  'createdById',
  'created_by_id',
  'reviewedById',
  'reviewed_by_id',
])

function toPgConnectionString(raw) {
  const u = new URL(raw)
  u.searchParams.delete('schema')
  const timeout = u.searchParams.get('connect_timeout')
  if (timeout && !u.searchParams.get('connection_timeout')) {
    // node-pg 认 connectionTimeoutMillis，通过构造参数更稳；这里先去掉 Prisma 专用参数
    u.searchParams.delete('connect_timeout')
  }
  return {
    connectionString: u.toString(),
    connectionTimeoutMillis: timeout ? Number(timeout) * 1000 : 30_000,
  }
}

function quoteIdent(name) {
  return `"${String(name).replaceAll('"', '""')}"`
}

function maskUrl(raw) {
  try {
    const u = new URL(raw)
    if (u.password) u.password = '***'
    return u.toString()
  } catch {
    return '(invalid url)'
  }
}

async function tableExists(client, table) {
  const { rows } = await client.query(
    `SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = $1`,
    [table],
  )
  return rows.length > 0
}

async function getPrimaryKey(client, table) {
  const { rows } = await client.query(
    `SELECT a.attname AS column_name
     FROM pg_index i
     JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey)
     JOIN pg_class c ON c.oid = i.indrelid
     JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE i.indisprimary
       AND n.nspname = 'public'
       AND c.relname = $1
       AND a.attnum > 0
       AND NOT a.attisdropped
     ORDER BY array_position(i.indkey, a.attnum)`,
    [table],
  )
  return rows.map((r) => r.column_name)
}

async function getColumns(client, table) {
  const { rows } = await client.query(
    `SELECT column_name
     FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = $1
     ORDER BY ordinal_position`,
    [table],
  )
  return rows.map((r) => r.column_name)
}

async function existingUserIds(client, ids) {
  if (!ids.length) return new Set()
  const { rows } = await client.query(`SELECT id FROM "user" WHERE id = ANY($1::text[])`, [ids])
  return new Set(rows.map((r) => r.id))
}

async function existingProviderIds(client, ids) {
  if (!ids.length) return new Set()
  const { rows } = await client.query(`SELECT id FROM "ai_provider" WHERE id = ANY($1::text[])`, [ids])
  return new Set(rows.map((r) => r.id))
}

async function syncTable(source, target, table) {
  if (!(await tableExists(source, table))) {
    console.log(`  skip ${table}（源库无此表）`)
    return { table, skipped: true, reason: 'missing-source' }
  }
  if (!(await tableExists(target, table))) {
    console.log(`  skip ${table}（目标库无此表）`)
    return { table, skipped: true, reason: 'missing-target' }
  }

  const pk = await getPrimaryKey(source, table)
  if (!pk.length) throw new Error(`${table} 没有主键，无法 upsert`)

  const sourceCols = await getColumns(source, table)
  const targetCols = new Set(await getColumns(target, table))
  const useCols = sourceCols.filter((c) => targetCols.has(c))
  if (!useCols.length) throw new Error(`${table} 源/目标无共同列`)

  let rows
  if (table === 'file_asset') {
    ;({ rows } = await source.query(
      `SELECT * FROM ${quoteIdent(table)} WHERE ${quoteIdent('group')} = ANY($1::"FileAssetGroup"[])`,
      [[...FILE_ASSET_CONTENT_GROUPS]],
    ))
  } else if (table === 'file_reference') {
    ;({ rows } = await source.query(
      `SELECT * FROM ${quoteIdent(table)} WHERE ${quoteIdent('bizType')} = ANY($1::text[])`,
      [[...FILE_REFERENCE_CONTENT_BIZ_TYPES]],
    ))
  } else {
    ;({ rows } = await source.query(`SELECT * FROM ${quoteIdent(table)}`))
  }
  if (!rows.length) {
    console.log(`  ${table}: 0 行`)
    return { table, rows: 0 }
  }

  const ownerCols = useCols.filter((c) => OWNER_COLS.has(c))
  if (ownerCols.length) {
    const ids = [...new Set(rows.flatMap((r) => ownerCols.map((c) => r[c]).filter(Boolean)))]
    const okUsers = await existingUserIds(target, ids)
    let cleared = 0
    for (const row of rows) {
      for (const c of ownerCols) {
        if (row[c] && !okUsers.has(row[c])) {
          row[c] = null
          cleared += 1
        }
      }
    }
    if (cleared) console.log(`  ${table}: 清空 ${cleared} 个目标库不存在的用户外键`)
  }

  // file_reference 只能挂已存在于目标库的 file_asset（刚 upsert 过的内容资源）
  if (table === 'file_reference' && useCols.includes('assetId')) {
    const assetIds = [...new Set(rows.map((r) => r.assetId).filter(Boolean))]
    const { rows: existingAssets } = await target.query(
      `SELECT id FROM "file_asset" WHERE id = ANY($1::text[])`,
      [assetIds],
    )
    const okAssets = new Set(existingAssets.map((r) => r.id))
    const before = rows.length
    rows = rows.filter((r) => okAssets.has(r.assetId))
    if (before !== rows.length) {
      console.log(`  ${table}: 跳过 ${before - rows.length} 行（目标缺少对应 file_asset）`)
    }
  }

  // tts_voice_asset.providerId 必须在目标存在；缺的行跳过
  if (table === 'tts_voice_asset' && useCols.includes('providerId')) {
    const providerIds = [...new Set(rows.map((r) => r.providerId).filter(Boolean))]
    const okProviders = await existingProviderIds(target, providerIds)
    const before = rows.length
    rows = rows.filter((r) => okProviders.has(r.providerId))
    if (before !== rows.length) {
      console.log(`  ${table}: 跳过 ${before - rows.length} 行（目标缺少 ai_provider）`)
    }
  }

  if (!rows.length) {
    console.log(`  ${table}: 过滤后 0 行`)
    return { table, rows: 0 }
  }

  if (DRY_RUN) {
    console.log(`  ${table}: 将 upsert ${rows.length} 行（dry-run）PK=(${pk.join(', ')})`)
    return { table, rows: rows.length, dryRun: true }
  }

  const colSql = useCols.map(quoteIdent).join(', ')
  const pkSql = pk.map(quoteIdent).join(', ')
  const updateCols = useCols.filter((c) => !pk.includes(c))
  const updateSql = updateCols.length
    ? updateCols.map((c) => `${quoteIdent(c)} = EXCLUDED.${quoteIdent(c)}`).join(', ')
    : null

  const batchSize = 150
  let upserted = 0
  for (let i = 0; i < rows.length; i += batchSize) {
    const batch = rows.slice(i, i + batchSize)
    const values = []
    const placeholders = batch.map((row, bi) => {
      const parts = useCols.map((c, ci) => {
        values.push(row[c] ?? null)
        return `$${bi * useCols.length + ci + 1}`
      })
      return `(${parts.join(', ')})`
    })

    const sql = updateSql
      ? `INSERT INTO ${quoteIdent(table)} (${colSql}) VALUES ${placeholders.join(', ')}
         ON CONFLICT (${pkSql}) DO UPDATE SET ${updateSql}`
      : `INSERT INTO ${quoteIdent(table)} (${colSql}) VALUES ${placeholders.join(', ')}
         ON CONFLICT (${pkSql}) DO NOTHING`

    await target.query(sql, values)
    upserted += batch.length
  }

  console.log(`  ${table}: upsert ${upserted} 行`)
  return { table, rows: upserted }
}

async function main() {
  const sourceUrl = process.env.SOURCE_DATABASE_URL || process.env.TEST_DATABASE_URL
  const targetUrl = process.env.TARGET_DATABASE_URL || process.env.DATABASE_URL

  if (!sourceUrl) {
    console.error('缺少 SOURCE_DATABASE_URL（或 TEST_DATABASE_URL）——填测试库连接串')
    process.exit(1)
  }
  if (!targetUrl) {
    console.error('缺少 TARGET_DATABASE_URL / DATABASE_URL——生产机请配置本机 .env 的 DATABASE_URL')
    process.exit(1)
  }
  if (sourceUrl === targetUrl) {
    console.error('源库与目标库连接串相同，已中止')
    process.exit(1)
  }

  console.log(`源库(测试): ${maskUrl(sourceUrl)}`)
  console.log(`目标(生产): ${maskUrl(targetUrl)}`)
  console.log(DRY_RUN
    ? '模式: dry-run（只预览，不写入）。确认后加 --apply'
    : '模式: APPLY（将写入目标库）')
  if (PER_TABLE) console.log('事务: 每表单独提交')

  const source = new pg.Client(toPgConnectionString(sourceUrl))
  const target = new pg.Client(toPgConnectionString(targetUrl))
  await source.connect()
  await target.connect()

  const [{ current_database: sourceDb }] = (await source.query('SELECT current_database()')).rows
  const [{ current_database: targetDb }] = (await target.query('SELECT current_database()')).rows
  console.log(`已连接: ${sourceDb} → ${targetDb}`)

  const list = TABLES.filter((t) => !ONLY || ONLY.has(t))
  if (ONLY) {
    const unknown = [...ONLY].filter((t) => !TABLES.includes(t))
    if (unknown.length) console.warn(`警告: 不在白名单中的表将被忽略: ${unknown.join(', ')}`)
  }

  try {
    if (!DRY_RUN && !PER_TABLE) await target.query('BEGIN')

    for (const table of list) {
      console.log(`→ ${table}`)
      if (!DRY_RUN && PER_TABLE) await target.query('BEGIN')
      try {
        await syncTable(source, target, table)
        if (!DRY_RUN && PER_TABLE) await target.query('COMMIT')
      } catch (err) {
        if (!DRY_RUN && PER_TABLE) await target.query('ROLLBACK')
        throw err
      }
    }

    if (DRY_RUN) {
      console.log('\n预览完成，未写入任何数据。加上 --apply 执行正式同步。')
    } else if (!PER_TABLE) {
      await target.query('COMMIT')
      console.log('\n同步完成。请在生产后台对变更的学习包重新「内容准备 / 生成发布」。')
    } else {
      console.log('\n同步完成（分表提交）。请在生产后台对变更的学习包重新「内容准备 / 生成发布」。')
    }
  } catch (err) {
    if (!DRY_RUN && !PER_TABLE) {
      try { await target.query('ROLLBACK') } catch { /* ignore */ }
    }
    console.error('\n同步失败，已回滚未提交事务:', err.message)
    process.exitCode = 1
  } finally {
    await source.end().catch(() => {})
    await target.end().catch(() => {})
  }
}

main()
