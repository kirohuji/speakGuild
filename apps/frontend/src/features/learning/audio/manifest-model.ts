import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex } from '@noble/hashes/utils.js'
import type { AudioAssetDescriptor, LearningEntry, LearningManifest } from '@manyu/learning-audio'
import { fileAssetIdFromUrl } from '@/lib/file-asset-reference'
import { stableRemoteUrl } from '@/lib/offline/asset-url-identity'

export type AssetIndexRow = {
  id: string; assetId: string; sha256?: string | null; localPath?: string | null; status: string
}
export type DeferredIndexRow = {
  lookupKey: string; fileAssetId?: string | null; packId: string; sourceZipVersion: number
  zipPath: string; sha256: string; status: string
}
export type ListeningRow = {
  id: string; kind: string; original?: string | null; chunkText?: string | null
  corrected?: string | null; contentSnapshot?: Record<string, unknown>
}
export function contentHash(value: string): string {
  return bytesToHex(sha256(new TextEncoder().encode(value)))
}
function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}
export function audioAssetId(value: string): string {
  const raw = value.startsWith('//') ? 'https:' + value : value
  return fileAssetIdFromUrl(raw) || 'url:' + contentHash(stableRemoteUrl(raw))
}

export function createManifestModel(input: {
  ownerId: string; notebookId: string; title: string; rows: ListeningRow[]
  localAssets: AssetIndexRow[]; deferredAssets: DeferredIndexRow[]
}): LearningManifest {
  const locals = new Map(input.localAssets.map(row => [row.id, row]))
  const deferred = new Map<string, DeferredIndexRow>()
  for (const row of input.deferredAssets) {
    if (row.status !== 'deferred') continue
    deferred.set(row.lookupKey, row)
    if (row.fileAssetId) deferred.set('asset:' + row.fileAssetId, row)
  }
  const assets: Record<string, AudioAssetDescriptor> = {}
  function assetReference(value: unknown): string | undefined {
    const source = text(value)
    if (!source) return undefined
    const raw = source.startsWith('//') ? 'https:' + source : source
    const stable = stableRemoteUrl(raw)
    const id = audioAssetId(raw)
    if (assets[id]) return id
    const packed = deferred.get('asset:' + id) || deferred.get('url:' + stable) || deferred.get('url:' + raw)
    let cached = locals.get(id) || locals.get(contentHash(raw)) || locals.get(contentHash(stable))
      || (packed ? locals.get(packed.sha256) : undefined)
    const seen = new Set<string>()
    while (cached && !cached.localPath && !seen.has(cached.id)) {
      seen.add(cached.id)
      cached = locals.get(cached.assetId)
    }
    if (cached?.status !== 'ready') cached = undefined
    const localPath = cached?.localPath ?? undefined
    const archive = packed ? {
      archiveRelativePath: 'learning-packs/' + packed.packId + '/' + packed.sourceZipVersion + '.zip',
      entryPath: packed.zipPath,
    } : undefined
    // A recorded asset without a local source is still a required asset. Keep
    // its identity so native reports the missing download instead of silently
    // skipping a word/example or requesting a remote URL.
    const hash = cached?.sha256 || packed?.sha256 || undefined
    const sourcePath = localPath || packed?.zipPath || raw.split('?')[0]
    const extension = sourcePath.split('.').pop()?.toLowerCase()
    assets[id] = {
      // Discovering a cached SHA is not a content revision. Managed IDs are immutable;
      // changing a role's asset ID changes the logical manifest and its bookmark.
      id, revision: '1', sha256: hash,
      fileExtension: extension && ['mp3', 'm4a', 'aac', 'wav', 'caf', 'mp4'].includes(extension) ? extension : undefined,
      localRelativePath: localPath, archive,
    }
    return id
  }

  const entries: LearningEntry[] = []
  const ids = new Set<string>()
  for (const [sourceIndex, row] of input.rows.entries()) {
    if (ids.has(row.id)) continue
    const s = row.contentSnapshot || {}
    const title = text(s.word) || text(s.text) || text(s.pattern) ||
      (row.kind === 'word' ? text(row.original) : text(row.chunkText) || text(row.corrected))
    if (!title) continue
    let examples = s.examples
    if (typeof examples === 'string') {
      try { examples = JSON.parse(examples) } catch { examples = [] }
    }
    const recordedExamples = Array.isArray(examples) ? examples.filter(value =>
      value && typeof value === 'object' && text(value.audioUrl),
    ) as Record<string, unknown>[] : []
    const example = recordedExamples[0]
    const entry: LearningEntry = {
      id: row.id, sourceIndex, title,
      meaning: text(s.meaning) || (row.kind === 'word' ? text(row.chunkText) : text(row.original)),
      exampleText: example ? text(example.en) || text(example.english) || text(example.sentence) || text(example.text) : undefined,
      wordUsAssetId: assetReference(s.audioUsUrl || s.mainAudioUrl || s.audioUrl),
      wordUkAssetId: assetReference(s.audioUkUrl),
      exampleAssetId: assetReference(example?.audioUrl),
      examples: recordedExamples.flatMap(example => {
        const assetId = assetReference(example.audioUrl)
        return assetId ? [{ assetId, text: text(example.en) || text(example.english) || text(example.sentence) || text(example.text) }] : []
      }),
    }
    entries.push(entry)
    ids.add(row.id)
  }
  if (!entries.length) throw new Error('该学习本没有可加入队列的词条')
  // Physical cache paths may change without changing the logical queue/bookmark.
  const identity = contentHash(JSON.stringify({
    owner: input.ownerId, notebook: input.notebookId, entries,
    assets: Object.values(assets).map(asset => [asset.id, asset.revision]).sort(),
  }))
  return {
    version: 1, id: identity, ownerId: input.ownerId, title: input.title, entries, assets,
    // Retained for installed protocol-2 binaries. The new provider has no network transport.
    allowsNetwork: false, allowsCellular: false,
  }
}
