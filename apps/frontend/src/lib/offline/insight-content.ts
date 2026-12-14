import { localDb, type LocalWrite } from './unified-storage'
import { serializeNotebookWrite } from './notebook-mutations'
import { notifyLearningLibraryChanged } from './learning-content.repository'
import { invalidatePracticeIndex } from './daily-practice/practice-index'

export type InsightContentPatch = { description?: string; examples?: unknown }
export type InsightContentKind = 'word' | 'chunk' | 'pattern'
const tables = { word: 'offline_vocabularies', chunk: 'offline_chunks', pattern: 'offline_patterns' } as const
const bareId = (id: unknown) => String(id ?? '')
  .replace(/^(word|chunk|pattern):/, '')
  .replace(/^lookup:/i, '')
const key = (kind: InsightContentKind, id: string) => `content-regeneration:${kind}:${bareId(id)}`
const isLookupSourceId = (id: unknown) => /(?:^|:)lookup:/i.test(String(id ?? ''))

export async function resolveInsightContentId(kind: InsightContentKind, id: string, text?: string): Promise<string> {
  const stripped = bareId(id)
  // Never treat word:lookup:<text> as a DB primary key.
  if (!isLookupSourceId(id)) {
    const direct = await localDb.get<any>(tables[kind], stripped)
    if (direct) return direct.id
  }
  const needle = (text?.trim() || stripped).toLowerCase()
  if (!needle) return id
  const matches = await localDb.findByIndex<any>(tables[kind], 'normalized_text', needle)
  return matches.length === 1 ? matches[0].id : (isLookupSourceId(id) ? stripped : id)
}

export async function readInsightContentPatch(kind: InsightContentKind, id: string): Promise<InsightContentPatch> {
  return (await localDb.get<{ patch: InsightContentPatch }>('kv', key(kind, id)))?.patch ?? {}
}

/** Replace one canonical field everywhere it is cached, preserving user state. */
export async function cacheInsightContentPatch(kind: InsightContentKind, id: string, patch: InsightContentPatch) {
  return serializeNotebookWrite(async () => {
    const contentId = bareId(id)
    const writes: LocalWrite[] = []
    const rewrite = (value: any): any => {
      if (!value || typeof value !== 'object') return value
      if (Array.isArray(value)) {
        const next = value.map(rewrite)
        return next.some((v, i) => v !== value[i]) ? next : value
      }
      let next = value
      for (const [name, child] of Object.entries(value)) {
        const updated = rewrite(child)
        if (updated !== child) next = { ...next, [name]: updated }
      }
      if (bareId(value.id) === contentId) next = { ...next, ...patch }
      return next
    }
    // Shared content index, package/topic caches and current task snapshots.
    for (const table of ['downloaded_unit_details', 'daily_practice_items'] as const) {
      for (const row of await localDb.list<any>(table)) {
        const next = rewrite(row)
        if (next !== row) writes.push({ table, value: next })
      }
    }
    const table = tables[kind]
    const indexed = await localDb.get<any>(table, contentId)
    if (indexed) writes.push({ table, value: { ...indexed, data: { ...indexed.data, ...patch } } })
    for (const entry of await localDb.list<any>('expression_entries')) {
      if (entry.kind !== kind) continue
      const sourceId = bareId(entry.sourceId || entry.contentSnapshot?.id)
      const text = String(kind === 'word' ? entry.original : entry.chunkText).trim().toLowerCase()
      const canonicalText = String(indexed?.data?.word ?? indexed?.data?.text ?? indexed?.data?.pattern ?? '').trim().toLowerCase()
      const legacyId = !sourceId || sourceId.toLowerCase() === text || (kind === 'pattern' && /^\d+$/.test(sourceId))
      if (sourceId !== contentId && !(legacyId && text && text === canonicalText)) continue
      writes.push({ table: 'expression_entries', value: { ...entry,
        contentSnapshot: { ...entry.contentSnapshot, ...patch }, sourceSnapshot: { ...entry.sourceSnapshot, ...patch },
      } })
    }
    const previous = await localDb.get<any>('kv', key(kind, contentId))
    // Only the administrator dialog reads this small snapshot on reopening.
    writes.push({ table: 'kv', value: { id: key(kind, contentId),
      patch: { ...previous?.patch, ...patch } } })
    await localDb.commitLocalWrites(writes)
    // 就地改写了某个包的 pipeline/card 行：其练习索引里的定位坐标可能已失效，作废后懒回填。
    const touchedUnits = new Set<string>()
    for (const write of writes) {
      const value = write.value as any
      if (write.table === 'downloaded_unit_details' && value?.unitId && (value.rowKind === 'pipeline' || value.rowKind === 'card')) {
        touchedUnits.add(String(value.unitId))
      }
    }
    if (touchedUnits.size > 0) await invalidatePracticeIndex([...touchedUnits])
    notifyLearningLibraryChanged()
  })
}
