import { HOURLY_BACKFILL } from './hourly-statistics-schema'
import { STATISTICS_TABLES, STATISTICS_DDL, STATISTICS_TRIGGERS } from './statistics-schema'
/**
 * SQLite schema for Capacitor offline storage.
 *
 * Most "stores" become a SQLite table with:
 *   - id TEXT PRIMARY KEY
 *   - data TEXT NOT NULL    (JSON-serialized payload fields)
 *   - updated_at TEXT       (local write timestamp)
 *
 * Tables that need sync or fast lookup expose those stable fields as columns.
 * sqlite-json-store hydrates those columns back into objects when reading, so
 * repository code still works with one object shape while SQLite keeps indexes
 * over real columns instead of json_extract(data, ...).
 *
 * Additive columns are applied with idempotent ALTER statements. Existing
 * downloaded packs stay on disk; a reset is not required to add a column.
 *
 * Binary resource data is not stored in SQLite.
 */
export const DB_NAME = 'speakguild_offline'

/**
 * Increment this when schema changes (DDL, indexes, triggers, column migrations).
 * `initializeOfflineSchema` stores the applied value in kv and skips the heavy
 * recreate path on later cold starts when it already matches.
 */
export const DB_VERSION = 17

/** kv id that records the last successfully applied `DB_VERSION`. */
export const SCHEMA_VERSION_KEY = 'schema:version'

/** All table names in the database. */
export const TABLE_NAMES = [
  ...STATISTICS_TABLES,
  'kv',
  'my_learning_units',
  'downloaded_packs',
  'downloaded_unit_details',
  'ink_scripts',
  'dictionary_entries',
  'expression_entries',
  'learning_notebooks',
  'learning_notebook_items',
  'offline_vocabularies',
  'offline_chunks',
  'offline_patterns',
  'offline_content_refs',
  'user_progress',
  'practice_records',
  'script_practice_records',
  'script_works',
  'warmup_records',
  'warmup_record_entries',
  'daily_activity',
  'daily_progress',
  'daily_practice_items',
  'daily_practice_runs',
  'daily_practice_attempts',
  'warmup_embedding_refs',
  'topic_sessions',
  'topic_submissions',
  'local_assets',
  'asset_refs',
  'deferred_pack_assets',
  'pack_events',
  'outbox',
] as const

export type TableName = (typeof TABLE_NAMES)[number]

/** CREATE TABLE statements for each store. */
export const DDL: Record<TableName, string> = {
  ...STATISTICS_DDL,
  kv: `
    CREATE TABLE IF NOT EXISTS kv (
      id TEXT PRIMARY KEY NOT NULL,
      data TEXT NOT NULL DEFAULT '{}',
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    )
  `,
  my_learning_units: `
    CREATE TABLE IF NOT EXISTS my_learning_units (
      id TEXT PRIMARY KEY NOT NULL,
      data TEXT NOT NULL DEFAULT '{}',
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    )
  `,
  downloaded_packs: `
    CREATE TABLE IF NOT EXISTS downloaded_packs (
      id TEXT PRIMARY KEY NOT NULL,
      pack_id TEXT,
      status TEXT,
      version INTEGER,
      title TEXT,
      installed_at TEXT,
      data TEXT NOT NULL DEFAULT '{}',
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    )
  `,
  downloaded_unit_details: `
    CREATE TABLE IF NOT EXISTS downloaded_unit_details (
      id TEXT PRIMARY KEY NOT NULL,
      unit_id TEXT,
      topic_id TEXT,
      row_kind TEXT,
      sort_order INTEGER,
      data TEXT NOT NULL DEFAULT '{}',
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    )
  `,
  ink_scripts: `
    CREATE TABLE IF NOT EXISTS ink_scripts (
      id TEXT PRIMARY KEY NOT NULL,
      unit_id TEXT,
      topic_id TEXT,
      data TEXT NOT NULL DEFAULT '{}',
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    )
  `,
  dictionary_entries: `
    CREATE TABLE IF NOT EXISTS dictionary_entries (
      id TEXT PRIMARY KEY NOT NULL,
      data TEXT NOT NULL DEFAULT '{}',
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    )
  `,
  expression_entries: `
    CREATE TABLE IF NOT EXISTS expression_entries (
      id TEXT PRIMARY KEY NOT NULL,
      remote_id TEXT,
      kind TEXT,
      expression_type TEXT,
      sync_status TEXT,
      data TEXT NOT NULL DEFAULT '{}',
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    )
  `,
  learning_notebooks: `
    CREATE TABLE IF NOT EXISTS learning_notebooks (
      id TEXT PRIMARY KEY NOT NULL,
      remote_id TEXT,
      notebook_kind TEXT,
      sort_order INTEGER,
      sync_status TEXT,
      data TEXT NOT NULL DEFAULT '{}',
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    )
  `,
  learning_notebook_items: `
    CREATE TABLE IF NOT EXISTS learning_notebook_items (
      id TEXT PRIMARY KEY NOT NULL,
      remote_id TEXT,
      notebook_id TEXT,
      expression_entry_id TEXT,
      mastery_status TEXT,
      sync_status TEXT,
      data TEXT NOT NULL DEFAULT '{}',
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    )
  `,
  offline_vocabularies: `
    CREATE TABLE IF NOT EXISTS offline_vocabularies (
      id TEXT PRIMARY KEY NOT NULL,
      word TEXT,
      normalized_text TEXT,
      data TEXT NOT NULL DEFAULT '{}',
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    )
  `,
  offline_chunks: `
    CREATE TABLE IF NOT EXISTS offline_chunks (
      id TEXT PRIMARY KEY NOT NULL,
      text TEXT,
      normalized_text TEXT,
      data TEXT NOT NULL DEFAULT '{}',
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    )
  `,
  offline_patterns: `
    CREATE TABLE IF NOT EXISTS offline_patterns (
      id TEXT PRIMARY KEY NOT NULL,
      pattern TEXT,
      normalized_text TEXT,
      data TEXT NOT NULL DEFAULT '{}',
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    )
  `,
  offline_content_refs: `
    CREATE TABLE IF NOT EXISTS offline_content_refs (
      id TEXT PRIMARY KEY NOT NULL,
      content_kind TEXT,
      content_id TEXT,
      pack_id TEXT,
      unit_id TEXT,
      topic_id TEXT,
      sort_order INTEGER,
      data TEXT NOT NULL DEFAULT '{}',
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    )
  `,
  user_progress: `
    CREATE TABLE IF NOT EXISTS user_progress (
      id TEXT PRIMARY KEY NOT NULL,
      remote_id TEXT,
      progress_type TEXT,
      scene_id TEXT,
      chunk_id TEXT,
      session_id TEXT,
      sync_status TEXT,
      data TEXT NOT NULL DEFAULT '{}',
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    )
  `,
  practice_records: `
    CREATE TABLE IF NOT EXISTS practice_records (
      id TEXT PRIMARY KEY NOT NULL,
      remote_id TEXT,
      record_type TEXT,
      session_id TEXT,
      local_session_id TEXT,
      topic_id TEXT,
      scene_id TEXT,
      status TEXT,
      sync_status TEXT,
      practiced_at TEXT,
      data TEXT NOT NULL DEFAULT '{}',
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    )
  `,
  script_practice_records: `
    CREATE TABLE IF NOT EXISTS script_practice_records (
      id TEXT PRIMARY KEY NOT NULL,
      remote_id TEXT,
      episode_id TEXT,
      mode TEXT,
      status TEXT,
      sync_status TEXT,
      client_mutation_id TEXT,
      created_at TEXT,
      data TEXT NOT NULL DEFAULT '{}',
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    )
  `,
  script_works: `
    CREATE TABLE IF NOT EXISTS script_works (
      id TEXT PRIMARY KEY NOT NULL,
      remote_id TEXT,
      episode_id TEXT,
      record_id TEXT,
      kind TEXT,
      status TEXT,
      sync_status TEXT,
      created_at TEXT,
      data TEXT NOT NULL DEFAULT '{}',
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    )
  `,
  warmup_records: `
    CREATE TABLE IF NOT EXISTS warmup_records (
      id TEXT PRIMARY KEY NOT NULL,
      topic_id TEXT,
      topic_title TEXT,
      sync_status TEXT,
      data TEXT NOT NULL DEFAULT '{}',
      created_at TEXT,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    )
  `,
  warmup_record_entries: `
    CREATE TABLE IF NOT EXISTS warmup_record_entries (
      id TEXT PRIMARY KEY NOT NULL,
      record_id TEXT,
      step_id TEXT,
      topic_id TEXT,
      practiced_date TEXT,
      record_updated_at TEXT,
      data TEXT NOT NULL DEFAULT '{}',
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    )
  `,
  daily_activity: `
    CREATE TABLE IF NOT EXISTS daily_activity (
      id TEXT PRIMARY KEY NOT NULL,
      date TEXT,
      count INTEGER DEFAULT 0,
      data TEXT NOT NULL DEFAULT '{}',
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    )
  `,
  daily_progress: `
    CREATE TABLE IF NOT EXISTS daily_progress (
      id TEXT PRIMARY KEY NOT NULL,
      date TEXT,
      pack_id TEXT,
      done_ids TEXT,
      data TEXT NOT NULL DEFAULT '{}',
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    )
  `,
  daily_practice_items: `
    CREATE TABLE IF NOT EXISTS daily_practice_items (
      id TEXT PRIMARY KEY NOT NULL,
      item_id TEXT,
      pack_id TEXT,
      topic_id TEXT,
      item_type TEXT,
      status TEXT,
      due_date TEXT,
      data TEXT NOT NULL DEFAULT '{}',
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    )
  `,
  daily_practice_runs: `
    CREATE TABLE IF NOT EXISTS daily_practice_runs (
      id TEXT PRIMARY KEY NOT NULL,
      date TEXT,
      scope TEXT,
      pack_ids TEXT,
      data TEXT NOT NULL DEFAULT '{}',
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    )
  `,
  daily_practice_attempts: `
    CREATE TABLE IF NOT EXISTS daily_practice_attempts (
      id TEXT PRIMARY KEY NOT NULL,
      item_id TEXT,
      pack_id TEXT,
      topic_id TEXT,
      sync_status TEXT,
      practiced_at TEXT,
      data TEXT NOT NULL DEFAULT '{}',
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    )
  `,
  warmup_embedding_refs: `
    CREATE TABLE IF NOT EXISTS warmup_embedding_refs (
      id TEXT PRIMARY KEY NOT NULL,
      model_key TEXT NOT NULL,
      reference_key TEXT NOT NULL,
      source TEXT,
      pack_id TEXT,
      topic_id TEXT,
      last_used_at TEXT,
      data TEXT NOT NULL DEFAULT '{}',
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    )
  `,
  topic_sessions: `
    CREATE TABLE IF NOT EXISTS topic_sessions (
      id TEXT PRIMARY KEY NOT NULL,
      remote_id TEXT,
      topic_id TEXT,
      scene_id TEXT,
      status TEXT,
      sync_status TEXT,
      data TEXT NOT NULL DEFAULT '{}',
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    )
  `,
  topic_submissions: `
    CREATE TABLE IF NOT EXISTS topic_submissions (
      id TEXT PRIMARY KEY NOT NULL,
      remote_id TEXT,
      session_id TEXT,
      revision INTEGER,
      status TEXT,
      sync_status TEXT,
      data TEXT NOT NULL DEFAULT '{}',
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    )
  `,
  local_assets: `
    CREATE TABLE IF NOT EXISTS local_assets (
      id TEXT PRIMARY KEY NOT NULL,
      asset_id TEXT,
      remote_url TEXT,
      status TEXT,
      mime_type TEXT,
      data TEXT NOT NULL DEFAULT '{}',
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    )
  `,
  asset_refs: `
    CREATE TABLE IF NOT EXISTS asset_refs (
      id TEXT PRIMARY KEY NOT NULL,
      sha256 TEXT NOT NULL,
      pack_id TEXT NOT NULL,
      logical_path TEXT NOT NULL,
      ext TEXT,
      data TEXT NOT NULL DEFAULT '{}',
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    )
  `,
  deferred_pack_assets: `
    CREATE TABLE IF NOT EXISTS deferred_pack_assets (
      id TEXT PRIMARY KEY NOT NULL,
      pack_id TEXT NOT NULL,
      lookup_key TEXT NOT NULL,
      file_asset_id TEXT,
      source_zip_version INTEGER NOT NULL,
      sha256 TEXT NOT NULL,
      status TEXT,
      data TEXT NOT NULL DEFAULT '{}',
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    )
  `,
  pack_events: `
    CREATE TABLE IF NOT EXISTS pack_events (
      id TEXT PRIMARY KEY NOT NULL,
      pack_id TEXT NOT NULL,
      action TEXT NOT NULL,
      version INTEGER,
      previous_version INTEGER,
      occurred_at TEXT NOT NULL,
      data TEXT NOT NULL DEFAULT '{}',
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    )
  `,
  outbox: `
    CREATE TABLE IF NOT EXISTS outbox (
      id TEXT PRIMARY KEY NOT NULL,
      entity_type TEXT,
      entity_id TEXT,
      operation TEXT,
      status TEXT,
      client_mutation_id TEXT,
      retry_count INTEGER,
      created_at TEXT,
      data TEXT NOT NULL DEFAULT '{}',
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    )
  `,
}

/** All CREATE TABLE statements as a single batch. */
export const ALL_DDL = Object.values(DDL).join(';\n') + ';'

/**
 * Columns added after the original CREATE TABLE. CREATE TABLE IF NOT EXISTS
 * does not alter an existing table, so these run when `DB_VERSION` advances
 * (or on first open before `schema:version` is written).
 */
export const COLUMN_MIGRATIONS = [
  { table: 'daily_practice_attempts', column: 'run_id', sql: `ALTER TABLE daily_practice_attempts ADD COLUMN run_id TEXT` },
  { table: 'outbox', column: 'next_retry_at', sql: `ALTER TABLE outbox ADD COLUMN next_retry_at TEXT NOT NULL DEFAULT '1970-01-01T00:00:00.000Z'` },
  { table: 'downloaded_unit_details', column: 'row_kind', sql: `ALTER TABLE downloaded_unit_details ADD COLUMN row_kind TEXT` },
  { table: 'downloaded_unit_details', column: 'sort_order', sql: `ALTER TABLE downloaded_unit_details ADD COLUMN sort_order INTEGER` },
  { table: 'offline_content_refs', column: 'sort_order', sql: `ALTER TABLE offline_content_refs ADD COLUMN sort_order INTEGER` },
  { table: 'practice_records', column: 'practiced_at', sql: `ALTER TABLE practice_records ADD COLUMN practiced_at TEXT` },
]

/** Batched statistics trigger / index DDL. */
export const ALL_STATISTICS_TRIGGERS_SQL = STATISTICS_TRIGGERS.join(';\n') + ';'

export function isDuplicateColumnError(error: unknown) {
  // Capacitor SQLite native throws Error, while jeep-sqlite/web often throws
  // a plain object such as { message: 'ExecuteSQL: ... duplicate column ...' }.
  // String(theObject) is merely "[object Object]", which made idempotent
  // migrations fail on every web startup.
  const message = (() => {
    if (error instanceof Error) return error.message
    if (error && typeof error === 'object') {
      const value = error as { message?: unknown; error?: unknown }
      if (typeof value.message === 'string') return value.message
      try { return JSON.stringify(error) } catch { /* fall through */ }
    }
    return String(error)
  })().toLowerCase()
  return message.includes('duplicate column') || message.includes('already exists')
}

type SchemaQueryRow = { name?: string; id?: string; data?: string }

function parseAppliedSchemaVersion(data: unknown): number | null {
  if (typeof data !== 'string') return null
  try {
    const parsed = JSON.parse(data) as { value?: unknown }
    return typeof parsed.value === 'number' ? parsed.value : null
  } catch {
    return null
  }
}

async function readAppliedSchemaVersion(
  queryRows: (sql: string) => Promise<SchemaQueryRow[]>,
): Promise<number | null> {
  try {
    const rows = await queryRows(`SELECT data FROM kv WHERE id='${SCHEMA_VERSION_KEY}'`)
    return parseAppliedSchemaVersion(rows[0]?.data)
  } catch {
    // kv (or the DB) does not exist yet on first install.
    return null
  }
}

async function writeAppliedSchemaVersion(
  execute: (sql: string) => Promise<unknown>,
): Promise<void> {
  const payload = JSON.stringify({ value: DB_VERSION }).replace(/'/g, "''")
  await execute(
    `INSERT INTO kv(id, data, updated_at) VALUES ('${SCHEMA_VERSION_KEY}', '${payload}', datetime('now'))
     ON CONFLICT(id) DO UPDATE SET data=excluded.data, updated_at=excluded.updated_at`,
  )
}

async function ensureHourlyStatisticsBackfill(
  execute: (sql: string) => Promise<unknown>,
  queryRows: (sql: string) => Promise<SchemaQueryRow[]>,
): Promise<void> {
  if ((await queryRows("SELECT id FROM kv WHERE id='schema:hourly-statistics:v1'")).length) return
  for (const sql of HOURLY_BACKFILL) await execute(sql)
  await execute(`INSERT INTO kv(id,data) VALUES ('schema:hourly-statistics:v1','{"value":true}') ON CONFLICT(id) DO NOTHING`)
}

export async function initializeOfflineSchema(
  execute: (sql: string) => Promise<unknown>,
  queryRows?: (sql: string) => Promise<SchemaQueryRow[]>,
) {
  if (queryRows) {
    const applied = await readAppliedSchemaVersion(queryRows)
    if (applied === DB_VERSION) {
      // Schema is current: skip DDL/index/trigger storm. Still honor the
      // independent hourly one-shot marker (interrupted or wiped).
      await ensureHourlyStatisticsBackfill(execute, queryRows)
      return
    }
  }

  await execute(ALL_DDL)
  for (const migration of COLUMN_MIGRATIONS) {
    // jeep-sqlite logs failed execute() calls as uncaught browser errors even
    // when their Promise rejection is handled. Inspect schema first so an
    // existing column never causes a deliberately failing ALTER TABLE.
    if (queryRows) {
      const columns = await queryRows(`PRAGMA table_info("${migration.table}")`)
      if (columns.some((column) => column.name === migration.column)) continue
    }
    try {
      await execute(migration.sql)
    } catch (error) {
      if (!isDuplicateColumnError(error)) throw error
    }
  }
  try {
    await execute(ALL_STATISTICS_TRIGGERS_SQL)
  } catch {
    // Triggers may already exist on partial upgrades; fall back per-statement.
    for (const sql of STATISTICS_TRIGGERS) {
      try { await execute(sql) } catch { /* already exists */ }
    }
  }
  try {
    await execute(INDEXES.join(';\n') + ';')
  } catch {
    for (const idx of INDEXES) {
      try { await execute(idx) } catch { /* index may already exist */ }
    }
  }
  if (queryRows) {
    await ensureHourlyStatisticsBackfill(execute, queryRows)
  }
  try {
    await execute(`UPDATE practice_records SET practiced_at = updated_at WHERE practiced_at IS NULL`)
  } catch { /* practiced_at is absent only if the alter failed */ }
  await writeAppliedSchemaVersion(execute)
}

/** Indexes for commonly queried fields. */
export const INDEXES = [
  // downloaded_packs: fast installed/missing checks and maintenance.
  `CREATE INDEX IF NOT EXISTS idx_downloaded_packs_pack_id ON downloaded_packs (pack_id)`,
  `CREATE INDEX IF NOT EXISTS idx_downloaded_packs_status ON downloaded_packs (status)`,
  `CREATE INDEX IF NOT EXISTS idx_downloaded_unit_details_unit_id ON downloaded_unit_details (unit_id)`,
  `CREATE INDEX IF NOT EXISTS idx_downloaded_unit_details_topic_id ON downloaded_unit_details (topic_id)`,
  `CREATE INDEX IF NOT EXISTS idx_downloaded_unit_details_unit_kind_order ON downloaded_unit_details (unit_id, row_kind, sort_order, id)`,
  `CREATE INDEX IF NOT EXISTS idx_ink_scripts_unit_id ON ink_scripts (unit_id)`,
  `CREATE INDEX IF NOT EXISTS idx_ink_scripts_topic_id ON ink_scripts (topic_id)`,
  // expression_entries: filter by kind or remote id.
  `CREATE INDEX IF NOT EXISTS idx_expression_kind ON expression_entries (kind)`,
  `CREATE INDEX IF NOT EXISTS idx_expression_remote_id ON expression_entries (remote_id)`,
  `CREATE INDEX IF NOT EXISTS idx_expression_type ON expression_entries (expression_type)`,
  `CREATE INDEX IF NOT EXISTS idx_learning_notebooks_remote_id ON learning_notebooks (remote_id)`,
  `CREATE INDEX IF NOT EXISTS idx_learning_notebooks_kind ON learning_notebooks (notebook_kind)`,
  `CREATE INDEX IF NOT EXISTS idx_learning_notebooks_sort ON learning_notebooks (sort_order)`,
  `CREATE INDEX IF NOT EXISTS idx_learning_notebook_items_remote_id ON learning_notebook_items (remote_id)`,
  `CREATE INDEX IF NOT EXISTS idx_learning_notebook_items_notebook ON learning_notebook_items (notebook_id)`,
  `CREATE INDEX IF NOT EXISTS idx_learning_notebook_items_expression ON learning_notebook_items (expression_entry_id)`,
  `CREATE INDEX IF NOT EXISTS idx_learning_notebook_items_status ON learning_notebook_items (mastery_status)`,
  `CREATE INDEX IF NOT EXISTS idx_offline_vocab_normalized ON offline_vocabularies (normalized_text)`,
  `CREATE INDEX IF NOT EXISTS idx_offline_chunk_normalized ON offline_chunks (normalized_text)`,
  `CREATE INDEX IF NOT EXISTS idx_offline_pattern_normalized ON offline_patterns (normalized_text)`,
  `CREATE INDEX IF NOT EXISTS idx_offline_content_refs_kind_id ON offline_content_refs (content_kind, content_id)`,
  `CREATE INDEX IF NOT EXISTS idx_offline_content_refs_content_id ON offline_content_refs (content_id)`,
  `CREATE INDEX IF NOT EXISTS idx_offline_content_refs_pack ON offline_content_refs (pack_id)`,
  `CREATE INDEX IF NOT EXISTS idx_offline_content_refs_topic ON offline_content_refs (topic_id)`,
  `CREATE INDEX IF NOT EXISTS idx_offline_content_refs_pack_kind_order ON offline_content_refs (pack_id, content_kind, sort_order, content_id)`,
  `CREATE INDEX IF NOT EXISTS idx_offline_content_refs_topic_kind_order ON offline_content_refs (topic_id, content_kind, sort_order, content_id)`,
  `CREATE INDEX IF NOT EXISTS idx_practice_records_practiced_at ON practice_records (practiced_at, id)`,
  `CREATE INDEX IF NOT EXISTS idx_asset_refs_sha256 ON asset_refs (sha256)`,
  `CREATE INDEX IF NOT EXISTS idx_asset_refs_pack_id ON asset_refs (pack_id)`,
  `CREATE INDEX IF NOT EXISTS idx_deferred_pack_assets_lookup ON deferred_pack_assets (lookup_key)`,
  `CREATE INDEX IF NOT EXISTS idx_deferred_pack_assets_pack ON deferred_pack_assets (pack_id, source_zip_version)`,
  `CREATE INDEX IF NOT EXISTS idx_deferred_pack_assets_file_asset ON deferred_pack_assets (file_asset_id)`,
  `CREATE INDEX IF NOT EXISTS idx_pack_events_pack_id ON pack_events (pack_id)`,
  `CREATE INDEX IF NOT EXISTS idx_pack_events_action ON pack_events (action)`,
  `CREATE INDEX IF NOT EXISTS idx_pack_events_occurred_at ON pack_events (occurred_at)`,
  `CREATE INDEX IF NOT EXISTS idx_user_progress_remote_id ON user_progress (remote_id)`,
  `CREATE INDEX IF NOT EXISTS idx_user_progress_type ON user_progress (progress_type)`,
  `CREATE INDEX IF NOT EXISTS idx_user_progress_scene_id ON user_progress (scene_id)`,
  `CREATE INDEX IF NOT EXISTS idx_user_progress_chunk_id ON user_progress (chunk_id)`,
  `CREATE INDEX IF NOT EXISTS idx_user_progress_session_id ON user_progress (session_id)`,
  `CREATE INDEX IF NOT EXISTS idx_practice_records_remote_id ON practice_records (remote_id)`,
  `CREATE INDEX IF NOT EXISTS idx_practice_records_type ON practice_records (record_type)`,
  `CREATE INDEX IF NOT EXISTS idx_practice_records_status ON practice_records (status)`,
  `CREATE INDEX IF NOT EXISTS idx_practice_records_sync_status ON practice_records (sync_status)`,
  `CREATE INDEX IF NOT EXISTS idx_script_practice_records_remote_id ON script_practice_records (remote_id)`,
  `CREATE INDEX IF NOT EXISTS idx_script_practice_records_episode_id ON script_practice_records (episode_id)`,
  `CREATE INDEX IF NOT EXISTS idx_script_practice_records_sync_status ON script_practice_records (sync_status)`,
  `CREATE INDEX IF NOT EXISTS idx_script_practice_records_client_mutation_id ON script_practice_records (client_mutation_id)`,
  `CREATE INDEX IF NOT EXISTS idx_script_practice_records_created_at ON script_practice_records (created_at, id)`,
  `CREATE INDEX IF NOT EXISTS idx_script_works_remote_id ON script_works (remote_id)`,
  `CREATE INDEX IF NOT EXISTS idx_script_works_episode_id ON script_works (episode_id)`,
  `CREATE INDEX IF NOT EXISTS idx_script_works_record_id ON script_works (record_id)`,
  `CREATE INDEX IF NOT EXISTS idx_script_works_status ON script_works (status)`,
  `CREATE INDEX IF NOT EXISTS idx_script_works_created_at ON script_works (created_at, id)`,
  `CREATE INDEX IF NOT EXISTS idx_warmup_entries_record_id ON warmup_record_entries (record_id)`,
  `CREATE INDEX IF NOT EXISTS idx_warmup_entries_step_id ON warmup_record_entries (step_id)`,
  `CREATE INDEX IF NOT EXISTS idx_warmup_entries_practiced_date ON warmup_record_entries (practiced_date)`,
  `CREATE INDEX IF NOT EXISTS idx_warmup_entries_topic_id ON warmup_record_entries (topic_id)`,
  `CREATE INDEX IF NOT EXISTS idx_daily_practice_items_item_id ON daily_practice_items (item_id)`,
  `CREATE INDEX IF NOT EXISTS idx_daily_practice_items_pack_id ON daily_practice_items (pack_id)`,
  `CREATE INDEX IF NOT EXISTS idx_daily_practice_items_topic_id ON daily_practice_items (topic_id)`,
  `CREATE INDEX IF NOT EXISTS idx_daily_practice_items_due_date ON daily_practice_items (due_date)`,
  `CREATE INDEX IF NOT EXISTS idx_daily_practice_runs_date ON daily_practice_runs (date)`,
  `CREATE INDEX IF NOT EXISTS idx_daily_practice_runs_scope ON daily_practice_runs (scope)`,
  `CREATE INDEX IF NOT EXISTS idx_daily_practice_runs_pack_ids ON daily_practice_runs (pack_ids)`,
  `CREATE INDEX IF NOT EXISTS idx_daily_practice_attempts_item_id ON daily_practice_attempts (item_id)`,
  `CREATE INDEX IF NOT EXISTS idx_daily_practice_attempts_pack_id ON daily_practice_attempts (pack_id)`,
  `CREATE INDEX IF NOT EXISTS idx_daily_practice_attempts_sync_status ON daily_practice_attempts (sync_status)`,
  `CREATE INDEX IF NOT EXISTS idx_warmup_embedding_model_key ON warmup_embedding_refs (model_key)`,
  `CREATE INDEX IF NOT EXISTS idx_warmup_embedding_reference_key ON warmup_embedding_refs (reference_key)`,
  `CREATE INDEX IF NOT EXISTS idx_warmup_embedding_topic_id ON warmup_embedding_refs (topic_id)`,
  // topic sessions: pull-side history lookup by topic/session
  `CREATE INDEX IF NOT EXISTS idx_topic_sessions_remote_id ON topic_sessions (remote_id)`,
  `CREATE INDEX IF NOT EXISTS idx_topic_sessions_topic_id ON topic_sessions (topic_id)`,
  `CREATE INDEX IF NOT EXISTS idx_topic_submissions_session_id ON topic_submissions (session_id)`,
  `CREATE INDEX IF NOT EXISTS idx_outbox_due ON outbox (status, next_retry_at, id)`,
  `CREATE INDEX IF NOT EXISTS idx_outbox_synced_time ON outbox (status, updated_at)`,
  `CREATE INDEX IF NOT EXISTS idx_outbox_entity_id ON outbox (entity_id)`,
  `CREATE INDEX IF NOT EXISTS idx_attempts_run_status ON daily_practice_attempts (run_id, sync_status)`,
  // outbox: filter by status
  `CREATE INDEX IF NOT EXISTS idx_outbox_status ON outbox (status)`,
  `CREATE INDEX IF NOT EXISTS idx_outbox_entity ON outbox (entity_type, entity_id)`,
  `CREATE INDEX IF NOT EXISTS idx_outbox_client_mutation_id ON outbox (client_mutation_id)`,
  // practice_records: filter by sessionId
  `CREATE INDEX IF NOT EXISTS idx_practice_sessionId ON practice_records (session_id)`,
  // local_assets: filter by status
  `CREATE INDEX IF NOT EXISTS idx_local_assets_status ON local_assets (status)`,
  `CREATE INDEX IF NOT EXISTS idx_local_assets_remote_url ON local_assets (remote_url)`,
]
