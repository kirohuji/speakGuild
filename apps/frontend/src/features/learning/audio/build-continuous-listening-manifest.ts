import { Directory, Encoding, Filesystem } from '@capacitor/filesystem'
import type {
  AudioAssetDescriptor,
  LearningManifest,
  PlaybackCue,
  PlaybackSettings,
} from '@manyu/learning-audio'
import { DEFAULT_CONTINUOUS_PLAYBACK_SETTINGS } from '@manyu/learning-audio'
import { assetCacheService, type LocalAsset } from '@/lib/offline/asset-cache.service'
import { deferredPackAssetService, type DeferredPackAsset } from '@/lib/offline/deferred-pack-asset.service'
import { localDb } from '@/lib/offline/unified-storage'
import { getCurrentSessionSnapshot } from '@/providers/auth-session'
import { contentHash } from './manifest-model'

export type ContinuousListeningCueInput = {
  startMs: number
  endMs: number
  text: string
  translation?: string | null
}

export type BuildContinuousListeningManifestInput = {
  unitId: string
  topicId: string
  title: string
  mediaAssetId: string
  mediaUrl?: string | null
  cues: ContinuousListeningCueInput[]
  settings?: Partial<PlaybackSettings>
}

function descriptorFromLocal(assetId: string, row: LocalAsset): AudioAssetDescriptor | null {
  if (row.status !== 'ready' || !row.localPath) return null
  const extension = row.localPath.split('.').pop()?.toLowerCase()
  return {
    id: assetId,
    revision: '1',
    sha256: row.sha256 || undefined,
    fileExtension: extension && ['mp3', 'm4a', 'aac', 'wav', 'caf', 'mp4'].includes(extension) ? extension : undefined,
    localRelativePath: row.localPath,
  }
}

async function findReadyLocalAsset(assetId: string): Promise<LocalAsset | null> {
  const direct = await localDb.get<LocalAsset>('local_assets', assetId)
  if (direct?.status === 'ready' && direct.localPath) return direct
  if (direct?.assetId && direct.assetId !== assetId) {
    const canonical = await localDb.get<LocalAsset>('local_assets', direct.assetId)
    if (canonical?.status === 'ready' && canonical.localPath) return canonical
  }
  const aliases = await localDb.findByIndex<LocalAsset>('local_assets', 'asset_id', assetId)
  return aliases.find((row) => row.status === 'ready' && row.localPath) ?? null
}

async function resolveMediaDescriptor(input: {
  mediaAssetId: string
  mediaUrl?: string | null
}): Promise<AudioAssetDescriptor> {
  const assetId = input.mediaAssetId.trim()
  if (!assetId) throw new Error('缺少听力音频')

  const cached = await findReadyLocalAsset(assetId)
  if (cached) {
    const descriptor = descriptorFromLocal(assetId, cached)
    if (descriptor) return descriptor
  }

  const deferredUri = await deferredPackAssetService.resolve({
    url: typeof input.mediaUrl === 'string' ? input.mediaUrl : `asset://${assetId}`,
    assetId,
    role: 'topic_media',
    asFileUri: true,
  }).catch(() => null)
  if (deferredUri) {
    const ready = await findReadyLocalAsset(assetId)
    if (ready) {
      const descriptor = descriptorFromLocal(assetId, ready)
      if (descriptor) return descriptor
    }
  }

  // Last resort: download/cache the signed (or pack) URL into offline-assets.
  if (typeof input.mediaUrl === 'string' && input.mediaUrl) {
    await assetCacheService.resolve({
      url: input.mediaUrl,
      assetId,
      role: 'topic_media',
    })
    const ready = await findReadyLocalAsset(assetId)
    if (ready) {
      const descriptor = descriptorFromLocal(assetId, ready)
      if (descriptor) return descriptor
    }
  }

  // Deferred zip reference without materialize — still usable by native provider.
  const deferredRows = await localDb.findByIndex<DeferredPackAsset>('deferred_pack_assets', 'file_asset_id', assetId)
    .catch(() => [] as DeferredPackAsset[])
  const packRow = deferredRows.find((row) => row.status === 'deferred')
    ?? (await localDb.list<DeferredPackAsset>('deferred_pack_assets').catch(() => [] as DeferredPackAsset[]))
      .find((row) => row.status === 'deferred' && (row.fileAssetId === assetId || row.lookupKey.includes(assetId)))
  if (packRow) {
    return {
      id: assetId,
      revision: '1',
      sha256: packRow.sha256,
      archive: {
        archiveRelativePath: `learning-packs/${packRow.packId}/${packRow.sourceZipVersion}.zip`,
        entryPath: packRow.zipPath,
      },
    }
  }

  throw new Error('听力音频尚未下载到本地，请先安装学习包或联网缓存音频')
}

export async function buildContinuousListeningManifest(
  input: BuildContinuousListeningManifestInput,
): Promise<{ manifest: LearningManifest; relativePath: string; settings: PlaybackSettings }> {
  const ownerId = getCurrentSessionSnapshot()?.user?.id
  if (!ownerId) throw new Error('请先登录')

  const media = await resolveMediaDescriptor({
    mediaAssetId: input.mediaAssetId,
    mediaUrl: input.mediaUrl,
  })

  const cues: PlaybackCue[] = input.cues
    .filter((cue) => Number.isFinite(cue.startMs) && Number.isFinite(cue.endMs) && cue.endMs >= cue.startMs && cue.text.trim())
    .map((cue) => ({
      startMs: cue.startMs,
      endMs: cue.endMs,
      text: cue.text.trim(),
      translation: cue.translation?.trim() || undefined,
    }))

  const entryId = input.topicId
  const identity = contentHash(JSON.stringify({
    mode: 'continuous',
    owner: ownerId,
    unit: input.unitId,
    topic: input.topicId,
    media: media.id,
    cues: cues.map((cue) => [cue.startMs, cue.endMs, cue.text]),
  }))

  const manifest: LearningManifest = {
    version: 1,
    id: identity,
    ownerId,
    title: input.title.trim() || '听力练习',
    mode: 'continuous',
    cues,
    entries: [{
      id: entryId,
      title: input.title.trim() || '听力练习',
      exampleAssetId: media.id,
    }],
    assets: { [media.id]: media },
    allowsNetwork: false,
    allowsCellular: false,
  }

  const settings: PlaybackSettings = {
    ...DEFAULT_CONTINUOUS_PLAYBACK_SETTINGS,
    ...input.settings,
    contentMode: 'example',
  }

  // Stable path so reopen hits the same file and native can short-circuit same-id loads.
  const relativePath = `native-learning-audio/manifests/listening-continuous-${identity}.json`
  await Filesystem.writeFile({
    path: relativePath,
    directory: Directory.Data,
    recursive: true,
    data: JSON.stringify(manifest),
    encoding: Encoding.UTF8,
  })

  return { manifest, relativePath, settings }
}
