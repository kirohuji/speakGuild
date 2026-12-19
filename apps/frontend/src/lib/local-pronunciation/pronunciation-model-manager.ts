import { getPublishedModel, modelDownloadProgress } from '@/lib/local-models/published-models'
import { downloadModelFile, ensureModelDirectory, installModelDirectory, recoverModelDirectory, validateModelFile } from '@/lib/local-models/native-model-files'
import { Capacitor } from '@capacitor/core'
import { Directory, Encoding, Filesystem } from '@capacitor/filesystem'
import { FileTransfer } from '@capacitor/file-transfer'
import { hasAppFilesystem } from '@/lib/native'

export const PRONUNCIATION_MODEL_VARIANT_ID = 'pronunciada-en'
export const PRONUNCIATION_MODEL_ID = 'kimitonatsu/pronunciada'
export const PRONUNCIATION_MODEL_FILES = ['model.onnx', 'pronunciada-en.bin'] as const
export const PRONUNCIATION_MODEL_BYTES = 52_323_977 + 9_588_704

export interface PronunciationModelStatus {
  nativeAvailable: boolean
  installed: boolean
  health: 'unavailable' | 'ready' | 'missing_files' | 'manifest_missing' | 'manifest_mismatch'
  installing: boolean
  modelId: string
  variantId: typeof PRONUNCIATION_MODEL_VARIANT_ID
  bytes: number
  expectedBytes: number
  updatedAt?: string
  localModelPath?: string
  storageDirectory?: string
  resourceVersionId?: string
  missingFiles: string[]
  manifestFiles: string[]
}

type PronunciationManifest = {
  modelId: string
  revision: string
  variants?: Record<string, {
    files: string[]
    sizes: Record<string, number>
    resourceVersionId?: string
    hashes?: Record<string, string>
    updatedAt: string
  }>
}

const REVISION = 'main'
const ROOT_DIR = 'pronunciation-models'
const MANIFEST_NAME = 'manyu-manifest.json'
let installing = false

async function safeStat(path: string) {
  try {
    await validateModelFile(path)
    return await Filesystem.stat({ path, directory: Directory.Data })
  } catch {
    return null
  }
}

async function safeReadManifest(path: string) {
  try {
    const result = await Filesystem.readFile({ path, directory: Directory.Data, encoding: Encoding.UTF8 })
    const data = typeof result.data === 'string' ? result.data : ''
    return JSON.parse(data) as PronunciationManifest
  } catch {
    return null
  }
}

export const pronunciationModelManager = {
  variantId: PRONUNCIATION_MODEL_VARIANT_ID,
  modelId: PRONUNCIATION_MODEL_ID,
  files: [...PRONUNCIATION_MODEL_FILES],
  estimatedBytes: PRONUNCIATION_MODEL_BYTES,

  async getStatus(): Promise<PronunciationModelStatus> {
    if (!hasAppFilesystem()) {
      return {
        nativeAvailable: false,
        installed: false,
        installing,
        modelId: PRONUNCIATION_MODEL_ID,
        variantId: PRONUNCIATION_MODEL_VARIANT_ID,
        bytes: 0,
        expectedBytes: PRONUNCIATION_MODEL_BYTES,
        missingFiles: [...PRONUNCIATION_MODEL_FILES],
        manifestFiles: [],
        health: 'unavailable',
      }
    }

    if (!installing) await recoverModelDirectory(`${ROOT_DIR}/${PRONUNCIATION_MODEL_VARIANT_ID}`)
    const publishedRoot = `${ROOT_DIR}/${PRONUNCIATION_MODEL_VARIANT_ID}`
    const publishedDir = `${publishedRoot}/${PRONUNCIATION_MODEL_ID}`
    const manifest = await safeReadManifest(`${publishedDir}/${MANIFEST_NAME}`)
    const stats = await Promise.all(PRONUNCIATION_MODEL_FILES.map(async (file) => ({ file, stat: await safeStat(`${publishedDir}/${file}`) })))
    const missingFiles = stats.filter((item) => !item.stat || Number(item.stat.size) <= 0).map((item) => item.file)
    const bytes = stats.reduce((sum, item) => sum + Number(item.stat?.size ?? 0), 0)
    const entry = manifest?.variants?.[PRONUNCIATION_MODEL_VARIANT_ID] ?? null
    const manifestFiles = entry?.files ?? []
    for (const { file, stat } of stats) {
      const expected = entry?.sizes?.[file]
      if (stat && expected && Number(stat.size) !== expected && !missingFiles.includes(file)) missingFiles.push(file)
    }
    const manifestMatches = Boolean(
      manifest?.modelId === PRONUNCIATION_MODEL_ID
      && manifest?.revision === REVISION
      && entry
      && PRONUNCIATION_MODEL_FILES.every((file) => manifestFiles.includes(file)),
    )
    const health: PronunciationModelStatus['health'] = missingFiles.length > 0
      ? 'missing_files'
      : !manifest
        ? 'manifest_missing'
        : !manifestMatches
          ? 'manifest_mismatch'
          : 'ready'
    const rootUri = await Filesystem.getUri({ path: publishedRoot, directory: Directory.Data }).catch(() => null)
    const localModelPath = rootUri?.uri ? `${Capacitor.convertFileSrc(rootUri.uri).replace(/\/$/, '')}/` : undefined
    return {
      nativeAvailable: true,
      installed: health === 'ready',
      health,
      installing,
      modelId: PRONUNCIATION_MODEL_ID,
      variantId: PRONUNCIATION_MODEL_VARIANT_ID,
      bytes,
      expectedBytes: PRONUNCIATION_MODEL_BYTES,
      updatedAt: entry?.updatedAt,
      localModelPath,
      storageDirectory: publishedDir,
      resourceVersionId: entry?.resourceVersionId,
      missingFiles,
      manifestFiles,
    }
  },

  async getLoadConfig(): Promise<{ model: string; bundle: string } | null> {
    const status = await this.getStatus()
    if (!status.nativeAvailable || !status.installed || !status.localModelPath) return null
    return {
      model: `${status.localModelPath}${PRONUNCIATION_MODEL_ID}/model.onnx`,
      bundle: `${status.localModelPath}${PRONUNCIATION_MODEL_ID}/pronunciada-en.bin`,
    }
  },

  async download(onProgress?: (progress: { file: string; loadedBytes: number; totalBytes: number; percent: number }) => void) {
    if (!hasAppFilesystem()) throw new Error('发音评分模型下载仅支持 iOS / Android App')
    if (installing) throw new Error('发音评分模型正在下载中')

    installing = true
    const completed = new Map<string, number>()
    let currentFile: string = PRONUNCIATION_MODEL_FILES[0]
    let listener: { remove: () => Promise<void> } | null = null
    const staging = `${ROOT_DIR}/.install-${PRONUNCIATION_MODEL_VARIANT_ID}`
    const installDir = `${staging}/${PRONUNCIATION_MODEL_ID}`
    let currentDownloadUrl = ''
    let report: (file: string, loaded: number, total?: number) => void = () => undefined
    let finishProgress: () => void = () => undefined

    try {
      onProgress?.({ file: '连接模型资源库', loadedBytes: 0, totalBytes: 0, percent: 0 })
      const published = await getPublishedModel(PRONUNCIATION_MODEL_VARIANT_ID, PRONUNCIATION_MODEL_ID, [...PRONUNCIATION_MODEL_FILES])
      const progress = modelDownloadProgress(published.files, onProgress)
      report = progress.report
      finishProgress = progress.complete
      await ensureModelDirectory(ROOT_DIR)
      await recoverModelDirectory(`${ROOT_DIR}/${PRONUNCIATION_MODEL_VARIANT_ID}`)
      await Filesystem.rmdir({ path: staging, directory: Directory.Data, recursive: true }).catch(() => undefined)
      await ensureModelDirectory(installDir)
      listener = await FileTransfer.addListener('progress', (event) => {
        if (event.url !== currentDownloadUrl) return
        report(currentFile, event.bytes, event.contentLength || PRONUNCIATION_MODEL_BYTES)
      })

      const installed = await this.getStatus()
      for (const file of PRONUNCIATION_MODEL_FILES) {
        currentFile = file
        const targetPath = `${installDir}/${file}`
        const resource = published.files.find(item => item.path === file)!
        currentDownloadUrl = resource.url
        report(file, 0)
        if (installed.storageDirectory) await Filesystem.copy({ from: `${installed.storageDirectory}/${file}`, to: targetPath, directory: Directory.Data, toDirectory: Directory.Data }).catch(() => undefined)
        const size = await downloadModelFile(resource.url, targetPath, 180_000, resource)
        completed.set(file, size)
        report(file, size, size)
      }

      await Promise.all(PRONUNCIATION_MODEL_FILES.map(file => validateModelFile(`${installDir}/${file}`)))
      await Filesystem.writeFile({
        path: `${installDir}/${MANIFEST_NAME}`,
        directory: Directory.Data,
        data: JSON.stringify({
          modelId: PRONUNCIATION_MODEL_ID,
          revision: REVISION,
          variants: {
            [PRONUNCIATION_MODEL_VARIANT_ID]: {
              files: [...PRONUNCIATION_MODEL_FILES],
              sizes: Object.fromEntries(completed.entries()),
              resourceVersionId: published.id,
              hashes: Object.fromEntries(published.files.map(file => [file.path, file.sha256])),
              updatedAt: new Date().toISOString(),
            },
          },
        }),
        encoding: Encoding.UTF8,
        recursive: true,
      })
      await installModelDirectory(staging, `${ROOT_DIR}/${PRONUNCIATION_MODEL_VARIANT_ID}`)
      finishProgress()
    } finally {
      installing = false
      await Filesystem.rmdir({ path: staging, directory: Directory.Data, recursive: true }).catch(() => undefined)
      await listener?.remove().catch(() => undefined)
    }
  },

  async remove() {
    if (!hasAppFilesystem()) return
    await Filesystem.rmdir({ path: `${ROOT_DIR}/${PRONUNCIATION_MODEL_VARIANT_ID}.previous`, directory: Directory.Data, recursive: true }).catch(() => undefined)
    await Filesystem.rmdir({ path: `${ROOT_DIR}/${PRONUNCIATION_MODEL_VARIANT_ID}`, directory: Directory.Data, recursive: true }).catch(() => undefined)
  },
}
