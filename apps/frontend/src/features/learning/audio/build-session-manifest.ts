import { Directory, Encoding, Filesystem } from '@capacitor/filesystem'
import type { LearningManifest } from '@manyu/learning-audio'
import { learningNotebookRepository, type LocalExpressionListRequest } from '@/lib/offline/learning-notebook.repository'
import { localDb } from '@/lib/offline/unified-storage'
import type { LocalAsset } from '@/lib/offline/asset-cache.service'
import type { DeferredPackAsset } from '@/lib/offline/deferred-pack-asset.service'
import { getCurrentSessionSnapshot } from '@/providers/auth-session'
import { createManifestModel, type ListeningRow } from './manifest-model'
import { createId } from '@/lib/offline/utils'

export async function buildSessionManifest(
  request: LocalExpressionListRequest,
  onProgress?: (loaded: number, total: number) => void,
  signal?: AbortSignal,
): Promise<{ manifest: LearningManifest; relativePath: string }> {
  const ownerId = getCurrentSessionSnapshot()?.user?.id
  if (!ownerId) throw new Error('请先登录')
  const rows: ListeningRow[] = []
  let offset = 0
  while (true) {
    signal?.throwIfAborted()
    const page = await learningNotebookRepository.listCachedExpressionPage({ ...request, offset, limit: 100, pinAudio: false })
    rows.push(...page.items)
    offset += page.items.length
    onProgress?.(offset, page.total)
    if (!page.items.length || offset >= page.total) break
    if (offset > 100_000) throw new Error('收听清单超过十万条，请缩小筛选范围')
  }
  signal?.throwIfAborted()
  const [localAssets, deferredAssets, notebook] = await Promise.all([
    localDb.list<LocalAsset>('local_assets'),
    localDb.list<DeferredPackAsset>('deferred_pack_assets'),
    learningNotebookRepository.getCached(request.notebookId),
  ])
  const manifest = createManifestModel({
    ownerId, notebookId: request.notebookId, title: notebook?.name || '学习本',
    rows, localAssets, deferredAssets,
  })
  const relativePath = 'native-learning-audio/manifests/' + createId('learning-audio-manifest') + '.json'
  signal?.throwIfAborted()
  await Filesystem.writeFile({
    path: relativePath, directory: Directory.Data, recursive: true,
    data: JSON.stringify(manifest), encoding: Encoding.UTF8,
  })
  return { manifest, relativePath }
}
