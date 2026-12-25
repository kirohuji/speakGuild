import { hasAppFilesystem } from '@/lib/native/platform'
import { get, post } from '@/lib/request'
import { Capacitor, CapacitorHttp } from '@capacitor/core'
import { digestSync } from '@/lib/offline/asset-cache.service'
import {
  createFileAssetReference,
  getFileAssetContentUrl,
  resolveFileAssetUrl,
} from '@/lib/file-asset-reference'

export { createFileAssetReference, getFileAssetContentUrl, resolveFileAssetUrl }

export type FileAssetGroup = 'offline_model' | 'avatar' | 'library' | 'tts' | 'notification' | 'mobile_bundle' | 'app_release' | 'learning_pack' | 'scene_cover' | 'user_recording' | 'epub'

export interface CosPolicy {
  exists: boolean
  asset?: CompletedAsset
  key?: string
  uploadUrl?: string
  method?: 'PUT'
  headers?: Record<string, string>
}

export interface CompletedAsset {
  id: string
  sha256: string
  mimeType: string
  size: number
  filename?: string
  url?: string
}

interface CompleteUploadResult {
  asset: CompletedAsset
}

async function blobToBase64(blob: Blob) {
  const buffer = new Uint8Array(await blob.arrayBuffer())
  let binary = ''
  const chunkSize = 0x8000
  for (let index = 0; index < buffer.length; index += chunkSize) {
    binary += String.fromCharCode(...buffer.subarray(index, index + chunkSize))
  }
  return btoa(binary)
}

async function uploadToCos(policy: CosPolicy, file: File) {
  if (!policy.uploadUrl) throw new Error('上传签名缺少必要信息')
  if (hasAppFilesystem()) {
    // Do not send COS PUTs through the WebView: its CORS preflight can be
    // rejected even though the signed upload itself is valid. CapacitorHttp
    // uses NSURLSession/OkHttp and accepts base64 file data in native mode.
    const response = await CapacitorHttp.put({
      url: policy.uploadUrl,
      headers: policy.headers,
      data: await blobToBase64(file),
      dataType: 'file',
      responseType: 'text',
    })
    if (response.status < 200 || response.status >= 300) {
      throw new Error(`原生上传失败 (${response.status})`)
    }
    return
  }

  const uploadResponse = await fetch(policy.uploadUrl, {
    method: policy.method || 'PUT',
    headers: policy.headers,
    body: file,
  })
  if (!uploadResponse.ok) throw new Error(`上传失败 (${uploadResponse.status})`)
}

async function sha256(file: File): Promise<string> {
  // Capacitor live mode does not consistently expose crypto.subtle. Reuse
  // the same pure-JS SHA-256 implementation as offline pack verification.
  return digestSync(await file.arrayBuffer())
}

/** 前端直传 COS + 后端回调确认（一站式） */
export async function uploadFileToCosAndComplete({
  file,
  group = 'library',
}: {
  file: File
  group?: FileAssetGroup
}): Promise<CompletedAsset> {
  const fileSha256 = await sha256(file)
  const policy = await post<CosPolicy>('/file-assets/cos-policy', {
    group,
    filename: file.name,
    mimeType: file.type,
    sha256: fileSha256,
  })

  if (policy.exists && policy.asset) return policy.asset
  if (!policy.key || !policy.uploadUrl) throw new Error('上传签名缺少必要信息')

  await uploadToCos(policy, file)

  const result = await post<CompleteUploadResult>('/file-assets/complete', {
    group,
    key: policy.key,
    sha256: fileSha256,
    size: file.size,
    filename: file.name,
    mimeType: file.type,
  })
  return result.asset
}

/** 获取文件当前可播放/下载 URL。URL 会过期，不要长期保存；长期保存 assetId。 */
export function getFileAssetPrivateUrl(assetId: string): Promise<{ url: string; expiresInSeconds?: number }> {
  return get(`/file-assets/${assetId}/private-url`)
}

/** 获取当前头像（URL 会过期；长期身份用 assetId） */
export function getCurrentAvatar(): Promise<{ url: string; assetId?: string } | null> {
  return get('/file-assets/avatar/current')
}

/** 设置当前头像 */
export function setCurrentAvatar(assetId: string): Promise<{ url: string; assetId?: string }> {
  return post('/file-assets/avatar/current', { assetId })
}

/** 将已上传资产绑定到当前用户的业务记录，供后端执行归属校验。 */
export function createFileReference(assetId: string, bizType: string, bizId: string): Promise<void> {
  return post('/file-assets/references', { assetId, bizType, bizId })
}

export type BatchRecordingResult = {
  localId: string
  status: 'synced' | 'failed'
  assetId?: string
  error?: string
}

/** Offline sync: upload a zip of recordings; returns per-entry asset map. */
export async function uploadBatchRecordingsZip(zip: Blob): Promise<{ results: BatchRecordingResult[] }> {
  const base = (import.meta.env.VITE_API_BASE_URL || '/api/v1/manyu').replace(/\/$/, '')
  const { getBearerToken } = await import('@/features/auth/client')
  const token = getBearerToken()
  const form = new FormData()
  form.append('zip', zip, 'recordings.zip')
  const response = await fetch(`${base}/file-assets/batch-recordings`, {
    method: 'POST',
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      Accept: 'application/json',
    },
    body: form,
  })
  if (!response.ok) {
    const text = await response.text().catch(() => '')
    throw new Error(text || `录音批量上传失败 (${response.status})`)
  }
  const json = await response.json()
  // TransformInterceptor wraps as { code, message, data }
  const data = json?.data ?? json
  return { results: Array.isArray(data?.results) ? data.results : [] }
}
