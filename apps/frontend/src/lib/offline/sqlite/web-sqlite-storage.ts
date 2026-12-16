/**
 * Web / Electron SQLite adapter via jeep-sqlite.
 *
 * Must instantiate CapacitorSQLiteWeb directly. The package's registerPlugin()
 * binds `electron` to Capawesome CustomPlatform, but @capacitor-community/sqlite
 * still only ships the old community-electron CJS bundle (no plugin.mjs), so
 * Capawesome skips it and the registered electron stub is broken. Jeep/web is
 * the intended ManYu path for both browser and Electron.
 */
import { SQLiteConnection, SQLiteDBConnection, type CapacitorSQLitePlugin } from '@capacitor-community/sqlite'
import { CapacitorSQLiteWeb } from '@capacitor-community/sqlite/dist/esm/web'
import { defineCustomElements } from 'jeep-sqlite/loader'
import { DB_NAME, DB_VERSION, initializeOfflineSchema } from './schema'
import { createSqliteJsonStore } from './sqlite-json-store'

const JEEP_SQLITE_TAG = 'jeep-sqlite'

let dbPromise: Promise<SQLiteDBConnection> | null = null
let sqliteConnection: SQLiteConnection | null = null
let sqlitePlugin: CapacitorSQLitePlugin | null = null
let webStorePromise: Promise<void> | null = null

function getSqlitePlugin(): CapacitorSQLitePlugin {
  if (!sqlitePlugin) sqlitePlugin = new CapacitorSQLiteWeb()
  return sqlitePlugin
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function isConnectionAlreadyExistsError(error: unknown): boolean {
  return errorText(error).includes('already exists')
}

function isConnectionDoesNotExistError(error: unknown): boolean {
  const message = errorText(error).toLowerCase()
  return message.includes('does not exist') || message.includes('no available connection')
}

async function openConnection(db: SQLiteDBConnection): Promise<void> {
  try {
    await db.open()
  } catch (error) {
    const message = errorText(error).toLowerCase()
    if (!message.includes('already open')) throw error
  }
}

function getSqliteConnection(): SQLiteConnection {
  if (!sqliteConnection) {
    sqliteConnection = new SQLiteConnection(getSqlitePlugin())
  }
  return sqliteConnection
}

async function ensureJeepSqliteElement(): Promise<void> {
  if (typeof window === 'undefined') {
    throw new Error('[web-sqlite] Window is not available')
  }

  defineCustomElements(window)
  await customElements.whenDefined(JEEP_SQLITE_TAG)

  let element = document.querySelector(JEEP_SQLITE_TAG) as HTMLElement | null
  if (!element) {
    element = document.createElement(JEEP_SQLITE_TAG)
    const jeepElement = element as any
    jeepElement.autoSave = true
    jeepElement.wasmPath = '/assets'
    element.setAttribute('autoSave', 'true')
    element.setAttribute('wasmPath', '/assets')
    const mountTarget = document.body ?? document.documentElement
    mountTarget.appendChild(element)
  }
}

async function ensureWebStore(): Promise<void> {
  if (webStorePromise) return webStorePromise

  webStorePromise = (async () => {
    await ensureJeepSqliteElement()
    await getSqliteConnection().initWebStore()
  })().catch((error) => {
    webStorePromise = null
    throw error
  })

  return webStorePromise
}

async function openDb(): Promise<SQLiteDBConnection> {
  if (dbPromise) return dbPromise

  dbPromise = (async () => {
    await ensureWebStore()
    const conn = getSqliteConnection()

    const existing = await conn.isConnection(DB_NAME, false)
    if (existing.result) {
      try {
        const db = await conn.retrieveConnection(DB_NAME, false)
        await openConnection(db)
        await initializeSchema(db)
        return db
      } catch (error) {
        console.warn('[web-sqlite] retrieveConnection failed, restarting:', errorText(error))
        try { await conn.closeConnection(DB_NAME, false) } catch { /* ignore */ }
        resetConnectionState()
        return openDb()
      }
    }

    let db: SQLiteDBConnection
    try {
      db = await conn.createConnection(
        DB_NAME,
        false,
        'no-encryption',
        DB_VERSION,
        false,
      )
    } catch (error) {
      if (isConnectionAlreadyExistsError(error)) {
        console.warn('[web-sqlite] createConnection failed (already exists), restarting:', errorText(error))
        try { await conn.closeConnection(DB_NAME, false) } catch { /* ignore */ }
        resetConnectionState()
        return openDb()
      }
      throw error
    }
    await openConnection(db)
    await initializeSchema(db)
    return db
  })().catch((error) => {
    dbPromise = null
    throw error
  })

  return dbPromise
}

function resetConnectionState() {
  dbPromise = null
  sqliteConnection = null
  webStorePromise = null
}

async function initializeSchema(db: SQLiteDBConnection): Promise<void> {
  await initializeOfflineSchema(
    (sql) => db.execute(sql),
    async (sql) => (await db.query(sql)).values ?? [],
  )
  await getSqliteConnection().saveToStore(DB_NAME)
}

async function ensureDb(): Promise<SQLiteDBConnection> {
  return openDb()
}

async function queryRows<T>(
  sql: string,
  values: any[] = [],
): Promise<T[]> {
  try {
    const db = await ensureDb()
    const result = await db.query(sql, values)
    return (result.values ?? []) as T[]
  } catch (error) {
    if (!isConnectionDoesNotExistError(error)) throw error
    resetConnectionState()
    const db = await ensureDb()
    const result = await db.query(sql, values)
    return (result.values ?? []) as T[]
  }
}

async function run(sql: string, values: any[] = [], transaction = true): Promise<void> {
  try {
    const db = await ensureDb()
    await db.run(sql, values, transaction)
  } catch (error) {
    if (!isConnectionDoesNotExistError(error)) throw error
    resetConnectionState()
    const db = await ensureDb()
    await db.run(sql, values, transaction)
  }
}

async function runMany(statements: Array<{ sql: string; values: any[] }>, transaction = true): Promise<void> {
  try {
    const db = await ensureDb()
    await db.executeSet(
      statements.map((statement) => ({
        statement: statement.sql,
        values: statement.values,
      })),
      transaction,
    )
  } catch (error) {
    if (!isConnectionDoesNotExistError(error)) throw error
    resetConnectionState()
    const db = await ensureDb()
    await db.executeSet(
      statements.map((statement) => ({
        statement: statement.sql,
        values: statement.values,
      })),
      transaction,
    )
  }
}

async function execute(sql: string, transaction = true): Promise<void> {
  try {
    const db = await ensureDb()
    await db.execute(sql, transaction)
  } catch (error) {
    if (!isConnectionDoesNotExistError(error)) throw error
    resetConnectionState()
    const db = await ensureDb()
    await db.execute(sql, transaction)
  }
}

async function saveToStore(): Promise<void> {
  await getSqliteConnection().saveToStore(DB_NAME)
}

const jsonStore = createSqliteJsonStore({
  label: 'web-sqlite',
  queryRows,
  run,
  runMany,
  execute,
  afterWrite: saveToStore,
})

export const webSqliteStorage = {
  ...jsonStore,
  async close(): Promise<void> {
    if (!dbPromise) return

    try {
      const db = await dbPromise
      await getSqliteConnection().saveToStore(DB_NAME)
      await db.close()
      await getSqliteConnection().closeConnection(DB_NAME, false)
    } catch {
      // ignore close errors
    } finally {
      dbPromise = null
      sqliteConnection = null
      webStorePromise = null
    }
  },

  isAvailable(): boolean {
    return typeof window !== 'undefined' && typeof customElements !== 'undefined'
  },
}
