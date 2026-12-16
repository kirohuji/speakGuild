import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Directory, Filesystem } from '@capacitor/filesystem'
import { Expand, Loader2, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { getDocument, GlobalWorkerOptions, type PDFDocumentProxy, type RenderTask } from 'pdfjs-dist'
// Vite ?worker 产出 .js chunk（nginx 默认 MIME 正确）；避免裸 .mjs?url 在生产被当成 octet-stream
import PdfJsWorker from 'pdfjs-dist/build/pdf.worker.min.mjs?worker'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/cn'
import { hasAppFilesystem } from '@/lib/native'
import { useIsMobile } from '@/hooks/use-mobile'
import { isCachedPlaybackUrl } from '@/lib/offline/asset-cache.service'
import { TEACHING_DOCUMENT_A4 } from '@/features/practice/components/teaching-document-export'

GlobalWorkerOptions.workerPort = new PdfJsWorker()

const A4_WIDTH = TEACHING_DOCUMENT_A4.widthPx
const A4_HEIGHT = TEACHING_DOCUMENT_A4.heightPx

type ListeningPaperPdfPreviewProps = {
  url: string | null
  loading?: boolean
  title: string
  className?: string
  /** Controlled zoom page (0-based). Parent owns dismiss-on-dialog-close. */
  zoomPage?: number | null
  onZoomPageChange?: (page: number | null) => void
  /** 练习 Dialog 内试卷视图可关掉点纸放大；管理端/准备页预览保持开启 */
  enableZoom?: boolean
  /** 覆盖默认预览缩放（全浏览器沉浸可略放大） */
  previewScaleOverride?: number
  /** 外层已负责滚动（全屏沉浸）：内容随页增高，不再锁 h-full 内滚 */
  embedInScrollParent?: boolean
}

function coerceUrl(value: unknown): string | null {
  if (typeof value === 'string') {
    const trimmed = value.trim()
    return trimmed || null
  }
  if (value instanceof URL) return value.href
  if (value && typeof value === 'object' && typeof (value as { uri?: unknown }).uri === 'string') {
    return String((value as { uri: string }).uri)
  }
  if (value == null) return null
  const text = String(value)
  return text && text !== '[object Object]' ? text : null
}

/** Same axis as installed-pack media: Capacitor-local / file bridge, not “starts with https”. */
function isPackLocalPdfUrl(src: string) {
  return isCachedPlaybackUrl(src)
    || src.startsWith('blob:')
    || src.startsWith('data:')
    || src.includes('/_capacitor_file_')
}

function isRemoteHttpsPdfUrl(src: string) {
  return /^https:\/\//i.test(src) && !isPackLocalPdfUrl(src)
}

function base64ToUint8Array(base64: string): Uint8Array {
  const binary = atob(base64)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
  return bytes
}

/**
 * Live Reload / some Capacitor bridges fail fetch(convertFileSrc).
 * Mirror immersive-audio-pad: Filesystem.readFile on file:// (or relative Data path).
 */
async function readLocalPdfBytes(fileUrl: string): Promise<Uint8Array> {
  try {
    const response = await fetch(fileUrl)
    if (response.ok) return new Uint8Array(await response.arrayBuffer())
  } catch {
    // fall through
  }

  if (!hasAppFilesystem()) throw new Error('PDF fetch failed')

  const candidates: Array<{ path: string; directory?: typeof Directory.Data }> = []
  if (fileUrl.startsWith('file://') || fileUrl.startsWith('/')) {
    candidates.push({ path: fileUrl })
  }
  // capacitor://localhost/_capacitor_file_/var/... → try file path after bridge prefix
  const bridgeMatch = fileUrl.match(/\/_capacitor_file_(\/.+)$/)
  if (bridgeMatch?.[1]) candidates.push({ path: `file://${bridgeMatch[1]}` }, { path: bridgeMatch[1] })

  for (const candidate of candidates) {
    try {
      const { data } = await Filesystem.readFile(
        candidate.directory
          ? { path: candidate.path, directory: candidate.directory }
          : { path: candidate.path },
      )
      if (typeof Blob !== 'undefined' && data instanceof Blob) {
        return new Uint8Array(await data.arrayBuffer())
      }
      if (typeof data === 'string') return base64ToUint8Array(data)
    } catch {
      // try next
    }
  }
  throw new Error('PDF fetch failed')
}

async function loadPdfDocument(url: string) {
  // Pack / Capacitor local: always bytes → getDocument({ data }). Never pdf.js url network.
  if (isPackLocalPdfUrl(url) || !isRemoteHttpsPdfUrl(url)) {
    const data = await readLocalPdfBytes(url)
    return getDocument({ data })
  }
  return getDocument({ url, withCredentials: false })
}

function PdfPageCanvas({
  document,
  pageNumber,
  scale,
}: {
  document: PDFDocumentProxy
  pageNumber: number
  scale: number
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const displayWidth = Math.round(A4_WIDTH * scale)
  const displayHeight = Math.round(A4_HEIGHT * scale)

  useEffect(() => {
    let cancelled = false
    let renderTask: RenderTask | null = null

    async function draw() {
      const canvas = canvasRef.current
      if (!canvas) return
      const page = await document.getPage(pageNumber)
      if (cancelled) return

      // Render at CSS size × devicePixelRatio — avoid CSS transform upscale (blurry on Retina).
      const dpr = Math.max(1, window.devicePixelRatio || 1)
      const baseViewport = page.getViewport({ scale: 1 })
      const fit = Math.min(A4_WIDTH / baseViewport.width, A4_HEIGHT / baseViewport.height)
      const renderViewport = page.getViewport({ scale: fit * scale * dpr })
      const context = canvas.getContext('2d')
      if (!context) return

      canvas.width = Math.floor(renderViewport.width)
      canvas.height = Math.floor(renderViewport.height)
      canvas.style.width = `${displayWidth}px`
      canvas.style.height = `${displayHeight}px`
      context.setTransform(1, 0, 0, 1, 0, 0)

      renderTask = page.render({ canvasContext: context, viewport: renderViewport, canvas })
      await renderTask.promise.catch(() => undefined)
    }

    void draw()
    return () => {
      cancelled = true
      renderTask?.cancel()
    }
  }, [displayHeight, displayWidth, document, pageNumber, scale])

  const frameStyle = useMemo(
    () => ({ width: displayWidth, height: displayHeight }),
    [displayHeight, displayWidth],
  )

  return (
    <div className="mx-auto overflow-hidden bg-white shadow-sm" style={frameStyle}>
      <canvas ref={canvasRef} className="block h-full w-full bg-white" />
    </div>
  )
}

export function ListeningPaperPdfPreview({
  url,
  loading,
  title,
  className,
  zoomPage: controlledZoomPage,
  onZoomPageChange,
  enableZoom = true,
  previewScaleOverride,
  embedInScrollParent = false,
}: ListeningPaperPdfPreviewProps) {
  const { t } = useTranslation()
  const isMobile = useIsMobile()
  const rootRef = useRef<HTMLDivElement | null>(null)
  // Desktop dialog is ~max-w-6xl; keep side gutters tight so the page fills the preview strip.
  const previewScale = previewScaleOverride ?? (isMobile ? 0.43 : 0.96)
  const zoomScale = isMobile ? 0.72 : 1
  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null)
  const [pageCount, setPageCount] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [uncontrolledZoomPage, setUncontrolledZoomPage] = useState<number | null>(null)
  const zoomPage = enableZoom
    ? (controlledZoomPage !== undefined ? controlledZoomPage : uncontrolledZoomPage)
    : null
  const setZoomPage = onZoomPageChange ?? setUncontrolledZoomPage
  const sourceUrl = coerceUrl(url)

  useEffect(() => {
    let cancelled = false
    let loadingTask: ReturnType<typeof getDocument> | null = null
    let active: PDFDocumentProxy | null = null

    async function load() {
      if (!sourceUrl) {
        setPdf(null)
        setPageCount(0)
        setError(null)
        return
      }
      setBusy(true)
      setError(null)
      if (enableZoom) setZoomPage(null)
      try {
        loadingTask = await loadPdfDocument(sourceUrl)
        active = await loadingTask.promise
        if (cancelled) {
          await loadingTask.destroy().catch(() => undefined)
          return
        }
        setPdf(active)
        setPageCount(active.numPages)
      } catch (err: any) {
        if (!cancelled) {
          setPdf(null)
          setPageCount(0)
          setError(err?.message || t('learning.paperPdfOpenFailed'))
        }
      } finally {
        if (!cancelled) setBusy(false)
      }
    }

    void load()
    return () => {
      cancelled = true
      void loadingTask?.destroy().catch(() => undefined)
      void active?.cleanup()
    }
  }, [sourceUrl, t])

  const showLoading = loading || busy || (!!sourceUrl && !pdf && !error)

  // 放大层要盖住外层 Dialog 自带的 header / 底部按钮（与教学文档预览一致），
  // 因此挂到最近的 Dialog 容器上（DialogContent 为 fixed，absolute inset-0 即铺满整个弹窗）。
  const zoomHost = zoomPage !== null
    ? (rootRef.current?.closest<HTMLElement>('[role="dialog"]') ?? null)
    : null

  const zoomOverlay = enableZoom && zoomPage !== null && pdf ? (
    <div className="app-surface drawer-surface absolute inset-0 z-20 flex flex-col">
      <div className="flex shrink-0 items-center justify-between px-4 pb-3 pt-[calc(0.75rem+env(safe-area-inset-top,0px))]">
        <p className="text-sm font-semibold text-muted-foreground">
          {zoomPage + 1} / {pageCount}
        </p>
        <Button type="button" variant="ghost" size="icon" className="size-10 rounded-full" aria-label={t('common.close')} onClick={() => setZoomPage(null)}>
          <X />
        </Button>
      </div>
      <div className={cn('min-h-0 flex-1 overflow-auto bg-muted/30 pb-5', isMobile ? 'px-3' : 'px-2')}>
        <div className="mx-auto w-fit">
          <PdfPageCanvas document={pdf} pageNumber={zoomPage + 1} scale={zoomScale} />
        </div>
      </div>
    </div>
  ) : null

  return (
    <div ref={rootRef} className={cn(
      'relative z-0 bg-muted/30',
      embedInScrollParent ? 'min-h-full' : 'min-h-0 flex-1',
      className,
    )}>
      <div className={cn(
        'pb-5',
        embedInScrollParent ? '' : 'h-full overflow-y-auto',
        isMobile ? 'px-3 pt-3' : 'px-2 pt-3',
      )}>
        {showLoading ? (
          <div className="flex h-full min-h-64 items-center justify-center text-sm text-muted-foreground">
            <Loader2 className="mr-2 size-4 animate-spin" />
            {t('learning.paperPdfLoadingPreview')}
          </div>
        ) : error ? (
          <div className="flex h-full min-h-64 items-center justify-center px-6 text-center text-sm text-muted-foreground">
            {error}
          </div>
        ) : pdf && pageCount > 0 ? (
          <div className={cn('mx-auto flex w-full flex-col', isMobile ? 'gap-4' : 'gap-3')}>
            {enableZoom && (
              <p className="text-center text-xs text-muted-foreground">{t('practiceVn.tapToZoom')}</p>
            )}
            {Array.from({ length: pageCount }, (_, index) => (
              <div key={index} className="relative mx-auto w-fit">
                <PdfPageCanvas document={pdf} pageNumber={index + 1} scale={previewScale} />
                {enableZoom && (
                  <button
                    type="button"
                    className="absolute inset-0 rounded-xl"
                    onClick={() => setZoomPage(index)}
                    aria-label={t('practiceVn.tapToZoom')}
                  />
                )}
              </div>
            ))}
          </div>
        ) : null}
      </div>
      {enableZoom && !showLoading && pageCount > 0 && zoomPage === null && (
        <button
          type="button"
          className="absolute bottom-3 right-3 z-10 flex size-9 items-center justify-center rounded-full bg-background/90 text-foreground shadow-sm transition-colors hover:bg-background"
          aria-label={t('practiceVn.tapToZoom')}
          onClick={() => setZoomPage(0)}
        >
          <Expand />
        </button>
      )}
      {/* Absolute within DialogContent so zoom stays above the paper list without leaving the modal. */}
      {zoomOverlay && (zoomHost ? createPortal(zoomOverlay, zoomHost) : zoomOverlay)}
    </div>
  )
}
