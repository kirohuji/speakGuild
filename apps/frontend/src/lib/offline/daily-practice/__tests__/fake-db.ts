/**
 * 最小内存版 localDb：只覆盖 daily-practice 新模块用到的 API，并统计调用次数。
 * 用于不需要真实 SQLite 的单元测试（索引、物化、计划对拍）。
 */
export type FakeRow = Record<string, any> & { id: string }

const COLUMN_TO_FIELD: Record<string, string> = {
  unit_id: 'unitId',
  topic_id: 'topicId',
  row_kind: 'rowKind',
  sort_order: 'sortOrder',
  item_id: 'itemId',
  pack_id: 'packId',
  run_id: 'runId',
  pack_ids: 'packIdsKey',
  date: 'date',
  sync_status: 'syncStatus',
}

export function createFakeDb() {
  const tables = new Map<string, Map<string, FakeRow>>()
  const calls: Record<string, number> = {}
  const count = (name: string) => { calls[name] = (calls[name] ?? 0) + 1 }
  const table = (name: string) => {
    if (!tables.has(name)) tables.set(name, new Map())
    return tables.get(name)!
  }
  const field = (column: string) => COLUMN_TO_FIELD[column] ?? column
  const matches = (row: FakeRow, filters: Array<{ column: string; value: any }> = []) =>
    filters.every((filter) => row[field(filter.column)] === filter.value)

  const db = {
    calls,
    tables,
    resetCalls() { for (const key of Object.keys(calls)) delete calls[key] },
    async get(name: string, id: string) { count('get'); return table(name).get(id) ?? null },
    async put(name: string, value: FakeRow) { count('put'); table(name).set(value.id, value) },
    async putMany(name: string, values: FakeRow[]) { count('putMany'); for (const value of values) table(name).set(value.id, value) },
    async delete(name: string, id: string) { count('delete'); table(name).delete(id) },
    async deleteByIndex(name: string, column: string, value: any) {
      count('deleteByIndex')
      for (const [id, row] of [...table(name)]) if (row[field(column)] === value) table(name).delete(id)
    },
    async list(name: string) { count('list'); return [...table(name).values()] },
    async findByIndex(name: string, column: string, value: any) {
      count('findByIndex')
      return [...table(name).values()].filter((row) => row[field(column)] === value)
    },
    async findByIndexIn(name: string, column: string, values: any[]) {
      count('findByIndexIn')
      const wanted = new Set(values)
      return [...table(name).values()].filter((row) => wanted.has(row[field(column)]))
    },
    async listPage(name: string, query: { filters?: any[]; orderBy?: Array<{ column: string; direction: string }>; limit?: number; offset?: number }) {
      count('listPage')
      let rows = [...table(name).values()].filter((row) => matches(row, query.filters))
      const order = query.orderBy?.[0]
      if (order) {
        const key = field(order.column)
        rows = rows.sort((a, b) => (a[key] ?? 0) - (b[key] ?? 0) || String(a.id).localeCompare(String(b.id)))
        if (order.direction === 'desc') rows.reverse()
      }
      const offset = query.offset ?? 0
      return rows.slice(offset, query.limit ? offset + query.limit : undefined)
    },
    async countWhere(name: string, filters: any[] = []) {
      count('countWhere')
      return [...table(name).values()].filter((row) => matches(row, filters)).length
    },
  }
  return db
}
