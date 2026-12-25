import { useEffect, useState, useRef } from 'react'
import { Upload, X, ImageIcon, Music, FileText, Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Progress } from '@/components/ui/progress'
import { cn } from '@/lib/cn'
import {
  createFileAssetReference,
  resolveFileAssetUrl,
  uploadFileToCosAndComplete,
  type FileUploadProgress,
} from '@/features/file-assets/api'
import type { FileAssetGroup } from '@/features/file-assets/api'

interface FileUploadFieldProps {
  /** 当前文件 URL */
  value?: string
  /** URL 变更回调 */
  onChange?: (url: string) => void
  /** 上传完成回调（返回 COS URL 和 assetId） */
  onUploaded?: (assetRef: string, assetId: string) => void
  /** 占位文本 */
  placeholder?: string
  /** 接受的 MIME 类型，如 "image/*" "audio/*" ".mp3,.ogg" 等 */
  accept?: string
  /** 上传按钮文案 */
  uploadLabel?: string
  /** 预览尺寸（仅图片时生效） */
  previewSize?: 'sm' | 'md' | 'lg'
  /** 是否禁用 */
  disabled?: boolean
  /** COS 文件分组 */
  group?: FileAssetGroup
  className?: string
}

const sizeMap = {
  sm: 'h-16 w-16',
  md: 'h-24 w-24',
  lg: 'h-32 w-32',
}

function inferFileType(
  url: string,
  accept?: string,
  group?: FileAssetGroup,
): 'image' | 'audio' | 'other' {
  const pathname = url.split(/[?#]/)[0]
  const ext = pathname.split('.').pop()?.toLowerCase()
  if (['jpg', 'jpeg', 'png', 'gif', 'webp', 'svg', 'bmp'].includes(ext ?? '')) return 'image'
  if (['mp3', 'wav', 'ogg', 'aac', 'm4a', 'flac', 'opus'].includes(ext ?? '')) return 'audio'

  // Stable FileAsset URLs intentionally have no filename extension. Infer
  // their preview type from the field contract instead of the URL suffix.
  if (url.startsWith('asset://') || /\/file-assets\/[^/]+\/content\/?$/i.test(pathname)) {
    if (accept?.includes('image/')) return 'image'
    if (accept?.includes('audio/')) return 'audio'
    if (group === 'avatar' || group === 'scene_cover') return 'image'
  }
  return 'other'
}

function formatBytes(bytes: number) {
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`
  if (bytes >= 1024) return `${Math.ceil(bytes / 1024)} KB`
  return `${bytes} B`
}

function progressLabel(progress: FileUploadProgress | null) {
  if (!progress) return '准备上传'
  const percent = progress.total > 0 ? Math.min(100, Math.round((progress.loaded / progress.total) * 100)) : 0
  if (progress.phase === 'hashing') return `正在校验文件 ${percent}%`
  if (progress.phase === 'uploading') {
    return `正在上传 ${formatBytes(progress.loaded)} / ${formatBytes(progress.total)} · ${percent}%`
  }
  return '正在确认上传'
}

function progressValue(progress: FileUploadProgress | null) {
  if (!progress) return 0
  if (progress.phase === 'completing') return 100
  if (progress.total <= 0) return 0
  const ratio = Math.min(1, progress.loaded / progress.total)
  if (progress.phase === 'hashing') return Math.round(ratio * 20)
  return 20 + Math.round(ratio * 75)
}

/**
 * 通用文件上传字段
 * 支持：粘贴 URL / 点击上传到 COS
 * 图片显示预览，音频/其他显示文件名
 */
export function FileUploadField({
  value,
  onChange,
  onUploaded,
  placeholder = '输入文件 URL 或点击上传',
  accept,
  uploadLabel = '上传文件',
  previewSize = 'md',
  disabled = false,
  group = 'library',
  className,
}: FileUploadFieldProps) {
  const [uploading, setUploading] = useState(false)
  const [progress, setProgress] = useState<FileUploadProgress | null>(null)
  const [previewUrl, setPreviewUrl] = useState(value || '')
  const [fileType, setFileType] = useState<'image' | 'audio' | 'other'>('other')
  const fileInputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    setPreviewUrl(resolveFileAssetUrl(value))
    setFileType(value ? inferFileType(value, accept, group) : 'other')
  }, [value, accept, group])

  const handleUpload = async (file: File) => {
    setUploading(true)
    setProgress({ phase: 'hashing', loaded: 0, total: file.size })
    try {
      // 根据 MIME 类型判断
      if (file.type.startsWith('image/')) setFileType('image')
      else if (file.type.startsWith('audio/')) setFileType('audio')
      else setFileType('other')

      const asset = await uploadFileToCosAndComplete({
        file,
        group,
        onProgress: setProgress,
      })
      const assetRef = createFileAssetReference(asset.id)
      setPreviewUrl(resolveFileAssetUrl(assetRef))
      onUploaded?.(assetRef, asset.id)
      onChange?.(assetRef)
    } catch (err) {
      const message = err instanceof Error ? err.message : '上传失败'
      toast.error(message)
    } finally {
      setUploading(false)
      setProgress(null)
    }
  }

  const handleFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (file) handleUpload(file)
    if (fileInputRef.current) fileInputRef.current.value = ''
  }

  const clear = () => {
    setPreviewUrl('')
    setFileType('other')
    onChange?.('')
  }

  const sizeClass = sizeMap[previewSize]

  const fileName = (() => {
    if (!previewUrl) return '';
    // CSS gradient 字符串，不是 URL，截断显示
    if (previewUrl.startsWith('linear-gradient') || previewUrl.startsWith('radial-gradient') || previewUrl.startsWith('conic-gradient')) {
      return previewUrl.length > 60 ? previewUrl.slice(0, 60) + '…' : previewUrl;
    }
    // 正常 URL：提取文件名
    try {
      const name = decodeURIComponent(previewUrl.split('/').pop()?.split('?')[0] ?? previewUrl);
      return name;
    } catch {
      const name = previewUrl.split('/').pop()?.split('?')[0] ?? previewUrl;
      return name;
    }
  })();

  return (
    <div className={cn('flex flex-col gap-2', className)}>
      <div className="flex items-start gap-3">
        {/* Preview area */}
        <div
          className={cn(
            'relative flex shrink-0 items-center justify-center overflow-hidden rounded-lg border border-border bg-muted/30',
            fileType === 'image' ? sizeClass : 'h-12 max-w-[180px] min-w-[80px] px-3',
          )}
        >
          {previewUrl ? (
            <>
              {fileType === 'image' ? (
                <>
                  <img
                    src={previewUrl}
                    alt="预览"
                    className="h-full w-full object-cover"
                    onError={(e) => {
                      (e.target as HTMLImageElement).style.display = 'none'
                    }}
                  />
                  {!disabled && (
                    <button
                      type="button"
                      onClick={clear}
                      className="absolute right-1 top-1 rounded-full bg-background/80 p-0.5 text-muted-foreground hover:bg-destructive/20 hover:text-destructive"
                    >
                      <X className="size-3" />
                    </button>
                  )}
                </>
              ) : (
                <div className="flex items-center gap-2 truncate py-1">
                  {fileType === 'audio' ? (
                    <Music className="size-4 shrink-0 text-muted-foreground" />
                  ) : (
                    <FileText className="size-4 shrink-0 text-muted-foreground" />
                  )}
                  <span className="truncate text-xs font-medium text-foreground">{fileName}</span>
                  {!disabled && (
                    <button
                      type="button"
                      onClick={clear}
                      className="shrink-0 rounded-full p-0.5 text-muted-foreground hover:text-destructive"
                    >
                      <X className="size-3" />
                    </button>
                  )}
                </div>
              )}
            </>
          ) : (
            <ImageIcon className="size-6 text-muted-foreground/40" />
          )}
        </div>

        {/* Upload button + URL input */}
        <div className="min-w-0 flex-1 overflow-hidden">
          <div className="flex flex-col gap-2">
            {!disabled && (
              <div className="flex gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-8 gap-1.5 text-xs"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={uploading}
                >
                  {uploading ? (
                    <Loader2 className="size-3.5 animate-spin" />
                  ) : (
                    <Upload className="size-3.5" />
                  )}
                  {uploading ? '上传中...' : uploadLabel}
                </Button>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept={accept}
                  onChange={handleFileSelect}
                  className="hidden"
                />
              </div>
            )}
            {uploading && (
              <div className="flex flex-col gap-1.5">
                <Progress value={progressValue(progress)} />
                <p className="text-[11px] text-muted-foreground">{progressLabel(progress)}</p>
              </div>
            )}
            {previewUrl && fileType !== 'image' && (
              <p className="max-w-[260px] truncate text-[11px] text-muted-foreground">
                {previewUrl}
              </p>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
