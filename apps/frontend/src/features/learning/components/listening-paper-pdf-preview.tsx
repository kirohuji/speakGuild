import { useEffect, useMemo, useRef, useState } from 'react'
import { Directory, Filesystem } from '@capacitor/filesystem'
import { Expand, Loader2, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { getDocument, GlobalWorkerOptions, type PDFDocumentProxy, type RenderTask } from 'pdfjs-dist'
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/cn'
import { isNative } from '@/lib/native'
import { useIsMobile } from '@/hooks/use-mobile'
import { isCachedPlaybackUrl } from '@/lib/offline/asset-cache.service'
import { TEACHING_DOCUMENT_A4 } from '@/features/practice/components/teaching-document-export'

GlobalWorkerOptions.workerSrc = pdfWorkerUrl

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

  if (!isNative()) throw new Error('PDF fetch failed')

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

  useEffect(() => {
    let cancelled = false
    let renderTask: RenderTask | null = null

    async function draw() {
      const canvas = canvasRef.current
      if (!canvas) return
      const page = await document.getPage(pageNumber)
      if (cancelled) return
      const viewport = page.getViewport({ scale: 1 })
      const fit = Math.min(A4_WIDTH / viewport.width, A4_HEIGHT / viewport.height)
      const renderViewport = page.getViewport({ scale: fit })
      const context = canvas.getContext('2d')
      if (!context) return
      canvas.width = Math.floor(renderViewport.width)
      canvas.height = Math.floor(renderViewport.height)
      renderTask = page.render({ canvasContext: context, viewport: renderViewport, canvas })
      await renderTask.promise.catch(() => undefined)
    }

    void draw()
    return () => {
      cancelled = true
      renderTask?.cancel()
    }
  }, [document, pageNumber])

  const frameStyle = useMemo(
    () => ({ width: A4_WIDTH * scale, height: A4_HEIGHT * scale }),
    [scale],
  )
  const stageStyle = useMemo(
    () => ({
      width: A4_WIDTH,
      height: A4_HEIGHT,
      transform: `scale(${scale})`,
      transformOrigin: 'top left' as const,
    }),
    [scale],
  )

  return (
    <div className="mx-auto overflow-hidden bg-white shadow-sm" style={frameStyle}>
      <div className="flex items-center justify-center bg-white" style={stageStyle}>
        <canvas ref={canvasRef} className="max-h-full max-w-full" />
      </div>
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
}: ListeningPaperPdfPreviewProps) {
  const { t } = useTranslation()
  const isMobile = useIsMobile()
  const previewScale = isMobile ? 0.43 : 0.58
  const zoomScale = isMobile ? 0.72 : 0.92
  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null)
  const [pageCount, setPageCount] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [uncontrolledZoomPage, setUncontrolledZoomPage] = useState<number | null>(null)
  const zoomPage = controlledZoomPage !== undefined ? controlledZoomPage : uncontrolledZoomPage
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
      setZoomPage(null)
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

  return (
    <div className={cn('relative z-0 min-h-0 flex-1 bg-muted/30', className)}>
      <div className="h-full overflow-y-auto px-0 pb-5 pt-3 sm:px-4 sm:pt-4">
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
          <div className="mx-auto flex w-full max-w-[720px] flex-col gap-4">
            <p className="text-center text-xs text-muted-foreground">{t('practiceVn.tapToZoom')}</p>
            {Array.from({ length: pageCount }, (_, index) => (
              <div key={index} className="relative mx-auto w-fit">
                <PdfPageCanvas document={pdf} pageNumber={index + 1} scale={previewScale} />
                <button
                  type="button"
                  className="absolute inset-0 rounded-xl"
                  onClick={() => setZoomPage(index)}
                  aria-label={t('practiceVn.tapToZoom')}
                />
              </div>
            ))}
          </div>
        ) : null}
      </div>
      {!showLoading && pageCount > 0 && (
        <span className="pointer-events-none absolute bottom-3 right-3 z-10 flex size-9 items-center justify-center rounded-full bg-background/90 text-foreground shadow-sm">
          <Expand />
        </span>
      )}
      {/* Full-viewport zoom layer (same interaction as teaching-doc preview): X returns to list preview. */}
      {zoomPage !== null && pdf && (
        <div className="app-surface drawer-surface fixed inset-0 z-[10005] flex flex-col">
          <div className="flex shrink-0 items-center justify-between px-4 pb-3 pt-[calc(0.75rem+env(safe-area-inset-top,0px))]">
            <p className="text-sm font-semibold text-muted-foreground">
              {zoomPage + 1} / {pageCount}
            </p>
            <Button type="button" variant="ghost" size="icon" className="size-10 rounded-full" aria-label={t('common.close')} onClick={() => setZoomPage(null)}>
              <X />
            </Button>
          </div>
          <div className="min-h-0 flex-1 overflow-auto bg-muted/30 px-3 pb-5 sm:px-6">
            <div className="mx-auto w-fit">
              <PdfPageCanvas document={pdf} pageNumber={zoomPage + 1} scale={zoomScale} />
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
