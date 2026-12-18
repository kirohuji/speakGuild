import { showRequestError } from '@/lib/request-feedback'
import { LEARNING_LIBRARY_CHANGED_EVENT } from '@/lib/offline/learning-content.repository'
import { useState, useEffect, useCallback, useMemo, useRef, type CSSProperties } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { localDateKey } from '@/lib/date/calendar-date'
import { useNavigate, useParams, useSearchParams } from 'react-router-dom'
import {
  BookMarked, Search, Trash2, BookOpen, BookText,
  Headphones, MessageSquareText, TextQuote,
  RotateCcw, CheckCheck, ArrowRightFromLine,
  ArrowDownWideNarrow, ArrowLeft, ArrowUpWideNarrow, CalendarDays, Check, CheckSquare, Download, Expand, Loader2, Minimize2, Plus, RefreshCw, X,
} from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent } from '@/components/ui/card'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { MobilePageLoading } from '@/components/common/mobile-page-loading'
import { MarkdownContent } from '@/features/system/components/markdown-content'
import { toast } from 'sonner'
import { type MasteryStatus } from '@/features/practice/api/english-practice-api'
import { LearningInsightDialog, type LearningInsightItem } from '@/features/practice/components/learning-insight-dialog'
import { useLeanInsightPlaylist } from '@/features/practice/hooks/use-lean-insight-playlist'
import { WordMeaningInline } from '@/features/learning/components/word-meaning-lines'
import { useImmersiveSessionStore } from '@/features/learning/components/immersive-player'
import { cn } from '@/lib/cn'
import { extractCoreUsage } from '@/lib/markdown-utils'
import { hasAppFilesystem } from '@/lib/native'
import { learningNotebookRepository, offlineSyncService } from '@/lib/offline'
import { hasExpressionTitle } from '@/lib/offline/playlist-window'
import type { InsightListItem } from '@/lib/offline/insight-playlist'
import { useAuth } from '@/providers/auth-provider'
import { useMembershipPurchase } from '@/features/membership/components/membership-purchase-drawer'
import type { LearningNotebook } from '@/features/practice/api/english-practice-api'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Drawer, DrawerContent, DrawerDescription, DrawerHeader, DrawerTitle } from '@/components/ui/drawer'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Switch } from '@/components/ui/switch'
import { useLayoutStore } from '@/stores/layout.store'
import { useOnboardingStore } from '@/stores/onboarding.store'
import { useIsMobile } from '@/hooks/use-mobile'
import { LearningStatsRail } from '@/features/home/components/learning-stats-rail'
import { DesktopLearningShell, useDesktopAsideSlot } from '@/layout/desktop-learning-shell'
import { desktopLearningHref } from '@/features/home/desktop-learning-section'
import { Virtuoso } from 'react-virtuoso'
import { Directory, Filesystem } from '@capacitor/filesystem'
import { Share } from '@capacitor/share'
import { PrepPager } from '@/features/practice/components/prep-pager'
import {
  PracticeSheetPage,
  PracticeSheetPreviewFrame,
  buildPracticeSheetPdfBlob,
  practiceSheetItemsPerPage,
  type PracticeSheetExportMode,
} from '@/features/expression/components/practice-sheet-export'

type LibraryTab = 'words' | 'chunk' | 'pattern'
type LibraryReviewState = MasteryStatus | 'all'
const LIBRARY_TABS: LibraryTab[] = ['words', 'chunk', 'pattern']
const TAB_SWIPE_DISTANCE = 70
/** Keep the original immersive dialog entry available. */
const IMMERSIVE_ENTRY_ENABLED = true

interface Expression {
  id: string; type: string; original: string | null; corrected: string | null
  sourceId?: string | null
  notebookItemId?: string
  notebookId?: string
  chunkText: string | null; sceneName: string | null; masteryStatus: string
  reviewCount: number; intervalDays: number; lapseCount: number; nextReviewAt?: string | null; lastReviewedAt?: string | null
  createdAt: string
  vocabulary?: {
    id: string; word: string; meaning: string; partOfSpeech?: string | null;
    phoneticUs?: string | null; phoneticUk?: string | null;
    audioUsUrl?: string | null; audioUkUrl?: string | null;
    definitionEn?: string | null; synonyms?: string[];
    examples?: unknown; description?: string | null;
    difficulty?: string;
  } | null
}

interface PageResult {
  items: Expression[]
  total: number
  page: number
  pageSize: number
  totalPages: number
}

const PAGE_SIZE = 30
const EMPTY_PAGE_RESULT: PageResult = { items: [], total: 0, page: 1, pageSize: PAGE_SIZE, totalPages: 0 }
const lastExpressionPage = new Map<string, PageResult>()

function rememberExpressionPage(key: string, value: PageResult) {
  lastExpressionPage.delete(key)
  lastExpressionPage.set(key, value)
  if (lastExpressionPage.size > 20) {
    const oldest = lastExpressionPage.keys().next().value
    if (oldest !== undefined) lastExpressionPage.delete(oldest)
  }
}

type ExportMode = PracticeSheetExportMode

export function ExpressionLibraryPage() {
  const isMobile = useIsMobile()
  if (!isMobile) {
    return (
      <DesktopLearningShell section="expressions" asideMode="slot">
        <ExpressionLibraryPageContent />
      </DesktopLearningShell>
    )
  }
  return <ExpressionLibraryPageContent />
}

function ExpressionLibraryPageContent() {
  const { t, i18n } = useTranslation()
  const { session } = useAuth()
  const { requireMembership, membershipDrawer } = useMembershipPurchase()
  const isMobile = useIsMobile()
  const asideSlot = useDesktopAsideSlot()
  const setBottomNavVisible = useLayoutStore((state) => state.setBottomNavVisible)
  const { notebookId } = useParams<{ notebookId: string }>()
  const navigate = useNavigate()
  const [searchParams, setSearchParams] = useSearchParams()
  const [notebookName, setNotebookName] = useState(() => t('learningNotebooks.notebooks'))
  const [libraryTab, setLibraryTab] = useState<LibraryTab>('words')
  const [reviewState, setReviewState] = useState<LibraryReviewState>('all')
  const [search, setSearch] = useState('')
  const [groupByDate, setGroupByDate] = useState(false)
  const [listSort, setListSort] = useState<'newest' | 'oldest'>(() => {
    if (!notebookId || typeof window === 'undefined') return 'newest'
    try {
      const stored = window.localStorage.getItem(`manyu.notebook-sort:${notebookId}`)
      return stored === 'oldest' ? 'oldest' : 'newest'
    } catch {
      return 'newest'
    }
  })

  useEffect(() => {
    if (!notebookId || typeof window === 'undefined') {
      setListSort('newest')
      return
    }
    try {
      const stored = window.localStorage.getItem(`manyu.notebook-sort:${notebookId}`)
      setListSort(stored === 'oldest' ? 'oldest' : 'newest')
    } catch {
      setListSort('newest')
    }
  }, [notebookId])

  const localListRequest = useMemo(() => ({
    type: libraryTab === 'words' ? 'word' as const : libraryTab === 'pattern' ? 'scene_phrase' as const : 'chunk' as const,
    reviewState: reviewState === 'all' ? undefined : reviewState,
    notebookId: notebookId ?? '',
    search: search.trim() || undefined,
    sort: listSort,
  }), [libraryTab, listSort, notebookId, reviewState, search])
  const listCacheKey = `${session?.user?.id ?? ''}:${JSON.stringify(localListRequest)}`

  // 后端分页数据（保留上次内容作默认值，回头由 SQLite 异步替换）
  const [result, setResult] = useState<PageResult>(() =>
    (notebookId && session?.user?.id ? lastExpressionPage.get(listCacheKey) : undefined) ?? EMPTY_PAGE_RESULT,
  )
  const [loading, setLoading] = useState(() => !(notebookId && session?.user?.id && lastExpressionPage.has(listCacheKey)))
  const [loadingMore, setLoadingMore] = useState(false)
  const [notebookSyncing, setNotebookSyncing] = useState(false)
  const [online, setOnline] = useState(() => navigator.onLine)
  useEffect(() => {
    const update = () => setOnline(navigator.onLine)
    window.addEventListener('online', update)
    window.addEventListener('offline', update)
    return () => { window.removeEventListener('online', update); window.removeEventListener('offline', update) }
  }, [])

  // 展开的列表项
  const [expandedItemIds, setExpandedItemIds] = useState<Set<string>>(new Set())
  const [selectionMode, setSelectionMode] = useState(false)
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())
  const [batchOpen, setBatchOpen] = useState(false)
  const [batchAction, setBatchAction] = useState<'status' | 'notebook' | null>(null)
  const [batchStatus, setBatchStatus] = useState<MasteryStatus>('learning')
  const [targetNotebookId, setTargetNotebookId] = useState('')
  const [newNotebookName, setNewNotebookName] = useState('')
  const [batchCreatingNotebook, setBatchCreatingNotebook] = useState(false)
  const [notebooks, setNotebooks] = useState<LearningNotebook[]>([])
  const [batchBusy, setBatchBusy] = useState(false)
  const [exportOpen, setExportOpen] = useState(false)
  const [exportMode, setExportMode] = useState<ExportMode>('bilingual')
  const [exportItems, setExportItems] = useState<Expression[]>([])
  const [exportLoading, setExportLoading] = useState(false)
  const [shuffleExport, setShuffleExport] = useState(false)
  const [exportDate, setExportDate] = useState(() => localDateKey())
  const [exportColumns, setExportColumns] = useState<1 | 2>(2)
  const [zoomPreviewPage, setZoomPreviewPage] = useState<number | null>(null)
  const [handledDeepLink, setHandledDeepLink] = useState('')
  const tabSwipeRef = useRef({ x: 0, y: 0, blocked: false })
  const listScrollTopRef = useRef(0)
  const headerScrollIntentRef = useRef({ down: 0, up: 0 })
  const [headerCondensed, setHeaderCondensed] = useState(false)
  const exportItemsPerPage = practiceSheetItemsPerPage(exportColumns)
  const exportThumbScale = isMobile ? 0.43 : 0.58
  const exportZoomScale = isMobile ? 0.72 : 0.92
  const displayExportItems = useMemo(() => {
    if (!shuffleExport) return exportItems
    return exportItems.map((item) => ({ item, order: Math.random() })).sort((a, b) => a.order - b.order).map(({ item }) => item)
  }, [exportItems, shuffleExport])
  const exportPages = useMemo(() => Array.from(
    { length: Math.max(1, Math.ceil(displayExportItems.length / exportItemsPerPage)) },
    (_, index) => displayExportItems.slice(index * exportItemsPerPage, (index + 1) * exportItemsPerPage),
  ), [displayExportItems, exportItemsPerPage])
  // 学习本内容是二级页，移动端只保留返回入口，避免与列表操作争夺屏幕空间。
  useEffect(() => {
    if (isMobile) setBottomNavVisible(false)
    return () => {
      if (isMobile) setBottomNavVisible(true)
    }
  }, [isMobile, setBottomNavVisible])

  const localListKeyRef = useRef('')
  localListKeyRef.current = JSON.stringify(localListRequest)

  const refreshLocalList = useCallback(async () => {
    if (!notebookId) return []
    const page = await learningNotebookRepository.listCachedExpressionPage({
      ...localListRequest,
      limit: PAGE_SIZE,
      offset: 0,
    })
    if (localListKeyRef.current !== JSON.stringify(localListRequest)) return []
    const nextResult: PageResult = {
      items: page.items as Expression[],
      total: page.total,
      page: 1,
      pageSize: PAGE_SIZE,
      totalPages: Math.ceil(page.total / PAGE_SIZE),
    }
    if (session?.user?.id) rememberExpressionPage(listCacheKey, nextResult)
    setResult(nextResult)
    return page.items
  }, [listCacheKey, localListRequest, notebookId, session?.user?.id])

  const loadNextPage = useCallback(async () => {
    if (!notebookId || loading || loadingMore || result.items.length >= result.total) return
    setLoadingMore(true)
    try {
      const page = await learningNotebookRepository.listCachedExpressionPage({
        ...localListRequest,
        limit: PAGE_SIZE,
        offset: result.items.length,
      })
      if (localListKeyRef.current !== JSON.stringify(localListRequest)) return
      setResult((current) => {
        // 筛选条件切换期间返回的旧请求不应追加到新列表。
        if (current.items.length !== result.items.length) return current
        const seen = new Set(current.items.map((item) => item.id))
        const items = [...current.items, ...(page.items as Expression[]).filter((item) => !seen.has(item.id))]
        return { ...current, items, total: page.total, totalPages: Math.ceil(page.total / PAGE_SIZE) }
      })
    } finally {
      setLoadingMore(false)
    }
  }, [loading, loadingMore, localListRequest, notebookId, result.items.length, result.total])

  // 桌面端分页：替换当前页，不做无限追加
  const goToListPage = useCallback(async (page: number) => {
    if (!notebookId || loading || loadingMore) return
    const nextPage = Math.max(1, page)
    setLoadingMore(true)
    try {
      const pageResult = await learningNotebookRepository.listCachedExpressionPage({
        ...localListRequest,
        limit: PAGE_SIZE,
        offset: (nextPage - 1) * PAGE_SIZE,
      })
      if (localListKeyRef.current !== JSON.stringify(localListRequest)) return
      setResult({
        items: pageResult.items as Expression[],
        total: pageResult.total,
        page: nextPage,
        pageSize: PAGE_SIZE,
        totalPages: Math.max(1, Math.ceil(pageResult.total / PAGE_SIZE)),
      })
      setSelectedIds(new Set())
    } finally {
      setLoadingMore(false)
    }
  }, [loading, loadingMore, localListRequest, notebookId])

  const syncThisNotebook = useCallback(async () => {
    if (!notebookId || !session?.user?.id || notebookSyncing) return
    if (!navigator.onLine) return
    setNotebookSyncing(true)
    try {
      // 同步学习本及其条目的增量；不再整本下载并覆盖本地副本。
      const result = await offlineSyncService.sync(session.user.id, { quiet: true, scope: 'notebook', retryNow: true })
      await refreshLocalList()
      const pulled = (result.pull?.changed ?? 0) + (result.pull?.deleted ?? 0)
      if (result.offline) return
      if ((result.push.remaining ?? 0) > 0 || result.push.failed > 0 || result.pull?.complete === false) { toast(t('learningNotebooks.syncIncomplete')); return }
      if (result.push.synced === 0 && pulled === 0) toast.success(t('learningNotebooks.syncUpToDate'))
      else toast.success(t('learningNotebooks.syncDone', { synced: result.push.synced, pulled }))
    } catch (error) {
      showRequestError(error, t('learningNotebooks.syncFailed'))
    } finally {
      setNotebookSyncing(false)
    }
  }, [notebookId, notebookSyncing, refreshLocalList, session?.user?.id])

  // ---- The notebook detail renders from SQLite first; its header can manually restore this notebook. ----
  const fetchData = useCallback(async () => {
    if (!notebookId) {
      setResult({ items: [], total: 0, page: 1, pageSize: PAGE_SIZE, totalPages: 0 })
      setLoading(false)
      return
    }
    const cached = session?.user?.id ? lastExpressionPage.get(listCacheKey) : undefined
    if (cached) {
      setResult(cached)
      setLoading(false)
    } else {
      setLoading(true)
    }
    setHeaderCondensed(false)
    listScrollTopRef.current = 0
    headerScrollIntentRef.current = { down: 0, up: 0 }
    try {
      await refreshLocalList()
    } catch (error) {
      const message = error instanceof Error ? error.message : t('learningNotebooks.operationFailed')
      console.warn('[expression-library] local list failed', { notebookId, error })
      toast.error(`${t('learningNotebooks.loadFailed')}: ${message}`)
    } finally {
      setLoading(false)
    }
  }, [listCacheKey, notebookId, refreshLocalList, session?.user?.id, t])

  useEffect(() => {
    if (!notebookId) return
    let disposed = false
    const updateName = async () => {
      const notebook = await learningNotebookRepository.getCached(notebookId)
      if (notebook && !disposed) setNotebookName(notebook.kind === 'uncategorized' ? t('learningNotebooks.uncategorized') : notebook.name)
    }
    const onChanged = () => {
      void updateName().catch(() => undefined)
      void refreshLocalList().catch(error => console.warn('[expression-library] local refresh failed', error))
    }
    void updateName().catch(() => undefined)
    window.addEventListener(LEARNING_LIBRARY_CHANGED_EVENT, onChanged)
    return () => { disposed = true; window.removeEventListener(LEARNING_LIBRARY_CHANGED_EVENT, onChanged) }
  }, [notebookId, refreshLocalList, t])

  const deepLinkKind = searchParams.has('word')
    ? 'word'
    : searchParams.has('chunk')
      ? 'chunk'
      : searchParams.has('pattern')
        ? 'pattern'
        : null
  const deepLinkValue = deepLinkKind ? searchParams.get(deepLinkKind)?.trim() ?? '' : ''

  useEffect(() => {
    if (!deepLinkKind || !deepLinkValue) return
    setLibraryTab(deepLinkKind === 'word' ? 'words' : deepLinkKind)
    setReviewState('all')
    setExpandedItemIds(new Set())
  }, [deepLinkKind, deepLinkValue])

  // 一级 tab 或二级 tab 变化时重新请求
  useEffect(() => {
    fetchData()
  }, [fetchData])

  // 切换一级 tab 时重置二级 tab
  const handleLibraryTabChange = useCallback((value: string) => {
    setLibraryTab(value as LibraryTab)
    setReviewState('all')
    setExpandedItemIds(new Set())
    setHandledDeepLink('')
    setSearchParams({})
  }, [setSearchParams])

  useEffect(() => {
    document.body.dataset.mobileExpressionTab = libraryTab
    return () => {
      delete document.body.dataset.mobileExpressionTab
    }
  }, [libraryTab])

  useEffect(() => {
    if (!hasAppFilesystem()) return

    const onTouchStart = (event: TouchEvent) => {
      const touch = event.touches[0]
      if (!touch) return
      tabSwipeRef.current = {
        x: touch.clientX,
        y: touch.clientY,
        blocked: Boolean(
          event.target instanceof HTMLElement
            && event.target.closest('button,a,input,textarea,select,[role="button"],[role="dialog"],[data-mobile-gesture-block]'),
        ),
      }
    }

    const onTouchEnd = (event: TouchEvent) => {
      const start = tabSwipeRef.current
      if (start.blocked) return
      const touch = event.changedTouches[0]
      if (!touch) return

      const dx = touch.clientX - start.x
      const dy = touch.clientY - start.y
      if (Math.abs(dx) < TAB_SWIPE_DISTANCE || Math.abs(dx) < Math.abs(dy) * 1.4) return

      const currentIndex = LIBRARY_TABS.indexOf(libraryTab)
      const nextIndex = dx < 0 ? currentIndex + 1 : currentIndex - 1
      const nextTab = LIBRARY_TABS[nextIndex]
      if (!nextTab) return

      handleLibraryTabChange(nextTab)
    }

    window.addEventListener('touchstart', onTouchStart, { passive: true })
    window.addEventListener('touchend', onTouchEnd, { passive: true })
    return () => {
      window.removeEventListener('touchstart', onTouchStart)
      window.removeEventListener('touchend', onTouchEnd)
    }
  }, [handleLibraryTabChange, libraryTab])

  const onboardingCompletedSegments = useOnboardingStore((s) => s.completedSegments)
  useEffect(() => {
    if (loading || result.items.length === 0) return
    if (
      IMMERSIVE_ENTRY_ENABLED
      && isMobile
      && libraryTab === 'words'
      && !onboardingCompletedSegments['expression-immersive']
    ) {
      useOnboardingStore.getState().tryStartSegment('expression-immersive')
      return
    }
    // PDF 导出仅移动端有入口
    if (isMobile) useOnboardingStore.getState().tryStartSegment('expression-export-pdf')
  }, [loading, result.items.length, libraryTab, onboardingCompletedSegments, isMobile])

  // ---- dialog ----
  const apiType = libraryTab === 'words' ? 'word' : libraryTab === 'pattern' ? 'scene_phrase' : 'chunk'
  const mapExprToInsight = useCallback((expr: Expression): LearningInsightItem | null => {
    if (apiType === 'word') {
      const vocab = expr.vocabulary
      const word = (vocab?.word || expr.original || '').trim()
      if (!word) return null
      const sourceId = String(expr.sourceId ?? '')
      // Lookup drawer uses word:lookup:<text> as provenance — not a vocabulary PK.
      const contentId = vocab?.id
        || (!/(?:^|:)lookup:/i.test(sourceId) ? sourceId : '')
        || `word:${word}`
      return {
        kind: 'word' as const,
        id: contentId,
        word,
        meaning: vocab?.meaning || expr.chunkText || expr.corrected || undefined,
        partOfSpeech: vocab?.partOfSpeech,
        phoneticUs: vocab?.phoneticUs,
        phoneticUk: vocab?.phoneticUk,
        audioUsUrl: vocab?.audioUsUrl,
        audioUkUrl: vocab?.audioUkUrl,
        definitionEn: vocab?.definitionEn,
        synonyms: vocab?.synonyms,
        examples: vocab?.examples,
        description: vocab?.description || (expr.corrected && expr.corrected !== expr.chunkText ? expr.corrected : undefined),
        difficulty: vocab?.difficulty,
        sceneName: expr.sceneName ?? undefined,
      }
    }
    if (apiType === 'scene_phrase') {
      const remoteData = (expr as any).contentData
      const pattern = (remoteData?.pattern || expr.chunkText || expr.corrected || '').trim()
      if (!pattern) return null
      return {
        kind: 'pattern' as const,
        id: remoteData?.id || expr.sourceId || expr.id,
        pattern,
        meaning: remoteData?.meaning || expr.original || '',
        slots: remoteData?.slots,
        example: remoteData?.example || expr.corrected,
        description: remoteData?.description,
        examples: remoteData?.examples,
        difficulty: remoteData?.difficulty,
        sceneName: expr.sceneName ?? undefined,
      }
    }
    const remoteData = (expr as any).contentData
    const text = (remoteData?.text || expr.chunkText || expr.corrected || '').trim()
    if (!text) return null
    return {
      kind: 'chunk' as const,
      id: remoteData?.id || expr.sourceId || expr.id,
      text,
      meaning: remoteData?.meaning || expr.original || '',
      description: remoteData?.description,
      examples: remoteData?.examples as any,
      sceneName: expr.sceneName ?? undefined,
      saved: true, // 已在学习库中
    }
  }, [apiType])

  const visibleListItems = useMemo(
    () => result.items.filter((expr) => hasExpressionTitle(expr as any, apiType)),
    [apiType, result.items],
  )

  const visibleDialogItems: LearningInsightItem[] = useMemo(
    () => visibleListItems.map(mapExprToInsight).filter((item): item is LearningInsightItem => Boolean(item)),
    [mapExprToInsight, visibleListItems],
  )

  const fetchLeanPage = useCallback(async ({ offset, limit }: { offset: number; limit: number }) => {
    if (!notebookId) {
      const items: InsightListItem[] = visibleDialogItems.map((item) => ({
        id: item.id,
        kind: item.kind,
        title: item.kind === 'word' ? item.word : item.kind === 'chunk' ? item.text : item.pattern,
        meaning: item.meaning,
      }))
      return { items: items.slice(offset, offset + limit), total: items.length }
    }
    return learningNotebookRepository.listCachedExpressionLeanPage({
      ...localListRequest,
      limit,
      offset,
    })
  }, [localListRequest, notebookId, visibleDialogItems])

  const fetchLeanDetail = useCallback(async (id: string) => {
    if (!notebookId) {
      return visibleDialogItems.find((item) => item.id === id) ?? null
    }
    const expr = await learningNotebookRepository.getCachedExpressionDetail(id)
    if (!expr) return null
    return mapExprToInsight(expr as Expression)
  }, [mapExprToInsight, notebookId, visibleDialogItems])

  const insightPlaylist = useLeanInsightPlaylist({
    fetchPage: fetchLeanPage,
    fetchDetail: fetchLeanDetail,
  })

  const openDialog = useCallback((_items: LearningInsightItem[], startIndex: number) => {
    void insightPlaylist.openAt(startIndex)
  }, [insightPlaylist])

  const openImmersivePlayer = useCallback((_items: LearningInsightItem[], startIndex: number) => {
    if (!requireMembership()) return
    if (!notebookId) return
    useImmersiveSessionStore.getState().startSession({
      notebookId,
      absoluteIndex: Math.max(0, startIndex),
      libraryTab,
      reviewState,
      search: search.trim(),
      sort: listSort,
    })
  }, [libraryTab, listSort, notebookId, requireMembership, reviewState, search])

  useEffect(() => {
    if (!deepLinkKind || !deepLinkValue || loading) return
    const key = `${deepLinkKind}:${deepLinkValue}`
    if (handledDeepLink === key) return

    const target = deepLinkValue.toLowerCase()
    const index = visibleDialogItems.findIndex((item) => {
      if (item.kind === 'word') return item.word.toLowerCase() === target
      if (item.kind === 'chunk') return item.text.toLowerCase() === target
      return item.pattern.toLowerCase() === target
    })
    const fallbackItem: LearningInsightItem =
      deepLinkKind === 'word'
        ? { kind: 'word', id: `word:${deepLinkValue}`, word: deepLinkValue }
        : deepLinkKind === 'chunk'
          ? { kind: 'chunk', id: `chunk:${deepLinkValue}`, text: deepLinkValue, meaning: '' }
          : { kind: 'pattern', id: `pattern:${deepLinkValue}`, pattern: deepLinkValue }

    if (index >= 0) {
      openDialog(visibleDialogItems, index)
    } else {
      openDialog([fallbackItem], 0)
    }
    setHandledDeepLink(key)
  }, [deepLinkKind, deepLinkValue, handledDeepLink, loading, openDialog, visibleDialogItems])

  // ---- 状态变更 ----
  const handleUpdateStatus = useCallback(async (id: string, status: MasteryStatus) => {
    const target = result.items.find((item) => item.id === id)
    if (!target?.notebookItemId) return
    try {
      await learningNotebookRepository.updateCachedNotebookItemStatus(target.notebookItemId, status)
      await refreshLocalList()
      toast.success(status === 'learning' ? t('expressionLib.movedToLearning') : status === 'reviewing' ? t('expressionLib.movedToReview') : t('expressionLib.movedToMastered'))
    } catch {
      toast.error(t('expressionLib.operationFailed'))
    }
  }, [refreshLocalList, result.items, t])

  // ---- 删除操作 ----
  const handleRemove = useCallback(async (id: string) => {
    const target = result.items.find((item) => item.id === id)
    try {
      if (!target?.notebookItemId) return
      await learningNotebookRepository.removeCachedNotebookItem(target.notebookItemId)
      await refreshLocalList()
      toast.success(t('expressionLib.removed'))
    } catch {
      toast.error(t('expressionLib.removeFailed'))
    }
  }, [refreshLocalList, result.items, t])

  const selectedNotebookItemIds = useMemo(
    () => result.items.filter((item) => selectedIds.has(item.id)).map((item) => item.notebookItemId).filter((id): id is string => Boolean(id)),
    [result.items, selectedIds],
  )
  const allVisibleSelected = result.items.length > 0 && result.items.every((item) => selectedIds.has(item.id))
  const allExpanded = result.items.length > 0 && result.items.every((item) => {
    const key = item.type === 'word' ? (item.original ?? item.id) : item.id
    return expandedItemIds.has(key)
  })

  const openBatch = useCallback(async () => {
    if (selectedNotebookItemIds.length === 0) return
    setBatchOpen(true)
    setBatchAction(null)
    setBatchCreatingNotebook(false)
    setNewNotebookName('')
    try {
      const data = await learningNotebookRepository.listCached()
      const available = data.items.filter((item) => item.id !== notebookId)
      setNotebooks(available)
      setTargetNotebookId(available[0]?.id ?? '')
    } catch {
      toast.error(t('learningNotebooks.loadFailed'))
    }
  }, [notebookId, selectedNotebookItemIds.length, t])

  const createBatchNotebook = useCallback(async () => {
    const name = newNotebookName.trim()
    if (!name) {
      toast.error(t('learningNotebooks.nameRequired'))
      return
    }
    setBatchBusy(true)
    try {
      const notebook = await learningNotebookRepository.create(name)
      setNotebooks((current) => [...current, notebook])
      setTargetNotebookId(notebook.id)
      setNewNotebookName('')
      setBatchCreatingNotebook(false)
    } catch (error) {
      showRequestError(error, t('learningNotebooks.createFailed'))
    } finally {
      setBatchBusy(false)
    }
  }, [newNotebookName, t])

  const applyBatch = useCallback(async () => {
    if (!batchAction || selectedNotebookItemIds.length === 0) return
    setBatchBusy(true)
    try {
      if (batchAction === 'status') {
        await Promise.all(selectedNotebookItemIds.map((id) => learningNotebookRepository.updateCachedNotebookItemStatus(id, batchStatus)))
      } else {
        if (!targetNotebookId) {
          toast.error(t('expressionLib.chooseNotebook'))
          return
        }
        await learningNotebookRepository.addItemsToNotebook(selectedNotebookItemIds, targetNotebookId)
      }
      toast.success(t('expressionLib.batchSuccess'))
      setBatchOpen(false)
      setSelectionMode(false)
      setSelectedIds(new Set())
      await refreshLocalList()
    } catch (error) {
      showRequestError(error, t('expressionLib.operationFailed'))
    } finally {
      setBatchBusy(false)
    }
  }, [batchAction, batchStatus, refreshLocalList, selectedNotebookItemIds, t, targetNotebookId])

  const openExportPreview = useCallback(async () => {
    if (!requireMembership()) return
    if (!notebookId) return
    setExportOpen(true)
    setExportLoading(true)
    try {
      const items = await learningNotebookRepository.listCachedExpressionItems(localListRequest) as Expression[]
      if (!items.length) {
        setExportOpen(false)
        toast.error(t('expressionLib.nothingToExport'))
        return
      }
      setExportItems(items)
    } catch {
      toast.error(t('expressionLib.operationFailed'))
    } finally {
      setExportLoading(false)
    }
  }, [localListRequest, notebookId, requireMembership, t])

  const printExportPreview = useCallback(async () => {
    if (!requireMembership()) return
    if (!displayExportItems.length) return
    try {
      const modeTitle = exportMode === 'zh-to-en'
        ? t('expressionLib.chineseList')
        : exportMode === 'en-to-zh'
          ? t('expressionLib.englishList')
          : t('expressionLib.bilingualList')
      const blob = await buildPracticeSheetPdfBlob({
        items: displayExportItems,
        columns: exportColumns,
        mode: exportMode,
        notebookName,
        modeTitle,
        hint: t('expressionLib.practiceSheetHint'),
        dateValue: exportDate,
        materialLabel: t('expressionLib.dictationMaterial'),
        labels: {
          bilingual: t('expressionLib.tableBilingual'),
          english: t('expressionLib.tableEnglish'),
          chinese: t('expressionLib.tableChinese'),
          answer: t('expressionLib.tableAnswer'),
          date: t('expressionLib.date'),
        },
        pageNumber: (current, total) => t('expressionLib.pdfPageNumber', { current, total }),
      })
      const filename = `${notebookName}-${exportDate}.pdf`
      if (hasAppFilesystem()) {
        const buffer = await blob.arrayBuffer()
        const bytes = new Uint8Array(buffer)
        let binary = ''
        for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]!)
        const data = btoa(binary)
        const file = await Filesystem.writeFile({ path: `exports/${filename}`, data, directory: Directory.Cache, recursive: true })
        await Share.share({ title: notebookName, url: file.uri, dialogTitle: t('expressionLib.exportPdfAction') })
      } else {
        const url = URL.createObjectURL(blob)
        const anchor = document.createElement('a')
        anchor.href = url
        anchor.download = filename
        anchor.click()
        URL.revokeObjectURL(url)
      }
    } catch (error) {
      console.warn('[expression-library] PDF export failed', error)
      toast.error(t('expressionLib.operationFailed'))
    }
  }, [displayExportItems, exportColumns, exportDate, exportMode, notebookName, requireMembership, t])

  // ---- 二级状态过滤 ----
  const filterPills = [
    { value: 'all' as const, label: t('expressionLib.all') },
    { value: 'learning' as MasteryStatus, label: t('expressionLib.done') },
    { value: 'reviewing' as MasteryStatus, label: t('expressionLib.reviewing') },
    { value: 'mastered' as MasteryStatus, label: t('expressionLib.mastered') },
  ]

  // ---- empty state ----
  const emptyState = (icon: React.ReactNode, title: string, hint?: string) => (
    <div className="flex flex-col items-center py-12 text-center">
      <div className="text-muted-foreground/40">{icon}</div>
      <p className="mt-4 text-muted-foreground">{title}</p>
      {hint && <p className="mt-1 text-sm text-muted-foreground/70">{hint}</p>}
    </div>
  )

  // ---- 列表项渲染 ----
  const renderExpressionItem = (expr: Expression, index: number) => {
    const isWord = expr.type === 'word'
    const isPattern = expr.type === 'scene_phrase'
    const text = isWord ? (expr.original ?? '') : (expr.chunkText ?? expr.corrected ?? '')
    const displayKey = isWord ? (expr.original ?? expr.id) : expr.id
    const isExpanded = expandedItemIds.has(displayKey)
    const isSelected = selectedIds.has(expr.id)
    const insight = visibleDialogItems[index]
    const meaning = insight?.kind === 'word'
      ? insight.meaning
      : insight?.kind === 'chunk'
        ? insight.meaning
        : insight?.kind === 'pattern'
          ? insight.meaning
          : undefined

    const iconEl = isWord ? (
      <div className="flex size-9 shrink-0 items-center justify-center rounded-md bg-sky-500/10 text-sky-600 dark:text-sky-400">
        <BookText className="size-4" />
      </div>
    ) : isPattern ? (
      <div className="flex size-9 shrink-0 items-center justify-center rounded-md bg-violet-500/10 text-violet-600 dark:text-violet-400">
        <TextQuote className="size-4" />
      </div>
    ) : (
      <div className="flex size-9 shrink-0 items-center justify-center rounded-md bg-emerald-500/10 text-emerald-600 dark:text-emerald-400">
        <MessageSquareText className="size-4" />
      </div>
    )

    return (
      <Card key={displayKey} className={cn(
        'border-0 bg-muted/30 shadow-none ring-0 transition-colors dark:ring-0',
        isExpanded && 'bg-primary/[0.06]',
      )}>
        <CardContent className="p-0">
          <button
            type="button"
            className="flex w-full items-center gap-3 p-3 text-left"
            onClick={() => {
              if (selectionMode) {
                setSelectedIds((current) => {
                  const next = new Set(current)
                  if (next.has(expr.id)) next.delete(expr.id)
                  else next.add(expr.id)
                  return next
                })
                return
              }
              setExpandedItemIds((current) => {
                const next = new Set(current)
                if (next.has(displayKey)) next.delete(displayKey)
                else next.add(displayKey)
                return next
              })
            }}
          >
            {selectionMode && <span className={cn('flex size-5 shrink-0 items-center justify-center rounded border', isSelected ? 'border-primary bg-primary text-primary-foreground' : 'border-muted-foreground/45')}><CheckCheck className={cn('size-3.5', !isSelected && 'invisible')} /></span>}
            {iconEl}
            <div className="min-w-0 flex-1">
              <div className="flex min-w-0 items-center gap-2">
                <p className="truncate text-sm font-semibold text-foreground">{text}</p>
                {expr.reviewCount > 0 && (
                  <Badge variant="secondary" className="h-5 shrink-0 rounded-full px-2 text-[10px]">
                    {t('expressionLib.reviewedCount', { count: expr.reviewCount })}
                  </Badge>
                )}
              </div>
              <WordMeaningInline meaning={meaning} />
              {isWord && expr.createdAt && (
                <p className="mt-0.5 text-xs text-muted-foreground">
                  {t('expressionLib.collectedAt', { date: new Date(expr.createdAt).toLocaleDateString(i18n.language) })}
                </p>
              )}
            </div>
            {!selectionMode && <div className="grid shrink-0 grid-cols-2 gap-0.5">
              {(expr.masteryStatus === 'learning' || expr.masteryStatus === 'activated') && (
                <span
                  onClick={(e) => { e.stopPropagation(); handleUpdateStatus(expr.id, 'reviewing') }}
                  className="inline-flex size-7 cursor-pointer items-center justify-center rounded-md text-primary hover:bg-primary/10"
                >
                  <ArrowRightFromLine className="size-3.5" />
                </span>
              )}
              {expr.masteryStatus === 'reviewing' && (
                <span
                  onClick={(e) => { e.stopPropagation(); handleUpdateStatus(expr.id, 'learning') }}
                  className="inline-flex size-7 cursor-pointer items-center justify-center rounded-md text-amber-500 hover:bg-amber-500/10"
                >
                  <RotateCcw className="size-3.5" />
                </span>
              )}
              {expr.masteryStatus === 'mastered' && (
                <span
                  onClick={(e) => { e.stopPropagation(); handleUpdateStatus(expr.id, 'reviewing') }}
                  className="inline-flex size-7 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
                >
                  <RotateCcw className="size-3.5" />
                </span>
              )}
              {(expr.masteryStatus === 'learning' || expr.masteryStatus === 'activated' || expr.masteryStatus === 'reviewing') && (
                <span
                  onClick={(e) => { e.stopPropagation(); handleUpdateStatus(expr.id, 'mastered') }}
                  className="inline-flex size-7 cursor-pointer items-center justify-center rounded-md text-emerald-500 hover:bg-emerald-500/10"
                >
                  <CheckCheck className="size-3.5" />
                </span>
              )}
              {expr.masteryStatus === 'mastered' && <span />}
              <span
                onClick={(e) => { e.stopPropagation(); openDialog(visibleDialogItems, index) }}
                className="inline-flex size-7 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                <Search className="size-3.5" />
              </span>
              <span
                onClick={(e) => { e.stopPropagation(); handleRemove(expr.id) }}
                className="inline-flex size-7 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-red-500"
              >
                <Trash2 className="size-3.5" />
              </span>
            </div>}
          </button>

          {isExpanded && (
            <div className="border-t border-border/50 px-3 pb-3 pt-2">
              {/* 显示简要意思 */}
              {insight?.kind === 'word' && insight.description && (
                <div className="line-clamp-3 text-xs leading-5 text-muted-foreground [&_h1]:text-sm [&_h2]:text-xs [&_h3]:text-xs [&_h4]:hidden [&_h5]:hidden [&_h6]:hidden [&_p]:my-0">
                  <MarkdownContent content={extractCoreUsage(insight.description)} />
                </div>
              )}
              {insight?.kind === 'chunk' && (
                <div className="space-y-2">
                  {insight.description && (
                    <div className="line-clamp-3 text-xs leading-5 text-muted-foreground [&_h1]:text-sm [&_h2]:text-xs [&_h3]:text-xs [&_h4]:hidden [&_h5]:hidden [&_h6]:hidden [&_p]:my-0">
                      <MarkdownContent content={extractCoreUsage(insight.description)} />
                    </div>
                  )}
                  {insight.examples?.slice(0, 1).map((example, exampleIndex) => (
                    <div key={`${insight.id}-${exampleIndex}`} className="rounded-md bg-muted/60 p-2.5">
                      <p className="text-xs font-medium text-foreground">{example.en}</p>
                      <p className="mt-0.5 text-[11px] text-muted-foreground">{example.zh}</p>
                      {example.note && <p className="mt-1 text-[11px] text-muted-foreground">{example.note}</p>}
                    </div>
                  ))}
                </div>
              )}
              {insight?.kind === 'pattern' && (
                <div className="space-y-2">
                  {insight.description && (
                    <div className="line-clamp-3 text-xs leading-5 text-muted-foreground [&_h1]:text-sm [&_h2]:text-xs [&_h3]:text-xs [&_h4]:hidden [&_h5]:hidden [&_h6]:hidden [&_p]:my-0">
                      <MarkdownContent content={extractCoreUsage(insight.description)} />
                    </div>
                  )}
                  {insight.example && (
                    <p className="text-sm leading-6 text-muted-foreground">
                      {t('practiceSession.example')}: {insight.example}
                    </p>
                  )}
                </div>
              )}
              {!insight && (
                <p className="text-xs leading-5 text-muted-foreground">{expr.chunkText || expr.corrected || t('expressionLib.noMeaning')}</p>
              )}

              {/* 展开后显示复习信息 */}
              {/* {expr.lastReviewedAt && (
                <p className="mt-2 text-xs text-muted-foreground">
                  {t('expressionLib.lastReview')}{new Date(expr.lastReviewedAt).toLocaleDateString('zh-CN')}
                </p>
              )} */}
            </div>
          )}
        </CardContent>
      </Card>
    )
  }

  const emptyHintMap: Record<string, { icon: React.ReactNode; title: string; hint?: string }> = {
    'words-all': { icon: <BookMarked className="size-12" />, title: t('expressionLib.emptyWords'), hint: t('expressionLib.hintCollectInUnit') },
    'words-reviewing': { icon: <BookMarked className="size-12" />, title: t('expressionLib.emptyWords'), hint: t('expressionLib.hintCollectInUnit') },
    'words-learning': { icon: <BookOpen className="size-12" />, title: t('expressionLib.emptyWordsDone') },
    'words-mastered': { icon: <BookOpen className="size-12" />, title: t('expressionLib.emptyWordsDone') },
    'chunk-all': { icon: <BookMarked className="size-12" />, title: t('expressionLib.emptyChunks'), hint: t('expressionLib.hintAutoCollect') },
    'chunk-reviewing': { icon: <BookMarked className="size-12" />, title: t('expressionLib.emptyChunks'), hint: t('expressionLib.hintAutoCollect') },
    'chunk-learning': { icon: <BookMarked className="size-12" />, title: t('expressionLib.emptyChunksDone') },
    'chunk-mastered': { icon: <BookMarked className="size-12" />, title: t('expressionLib.emptyChunksMastered') },
    'pattern-all': { icon: <BookMarked className="size-12" />, title: t('expressionLib.emptyPatterns'), hint: t('expressionLib.hintCollectPatterns') },
    'pattern-reviewing': { icon: <BookMarked className="size-12" />, title: t('expressionLib.emptyPatterns'), hint: t('expressionLib.hintCollectPatterns') },
    'pattern-learning': { icon: <BookMarked className="size-12" />, title: t('expressionLib.emptyPatternsDone') },
    'pattern-mastered': { icon: <BookMarked className="size-12" />, title: t('expressionLib.emptyPatternsMastered') },
  }

  const emptyKey = `${libraryTab}-${reviewState}`
  const empty = emptyHintMap[emptyKey]
  const virtualRows = useMemo<Array<
    | { kind: 'item'; expression: Expression; index: number; id: string }
    | { kind: 'date'; key: string; label: string; ids: string[] }
  >>(() => {
    if (!groupByDate) return visibleListItems.map((expression, index) => ({ kind: 'item', expression, index, id: expression.id }))
    const formatter = new Intl.DateTimeFormat(i18n.language, { year: 'numeric', month: 'long', day: 'numeric' })
    const groups = new Map<string, { label: string; items: Array<{ expression: Expression; index: number }> }>()
    visibleListItems.forEach((expression, index) => {
      const date = new Date(expression.createdAt)
      const key = Number.isNaN(date.getTime()) ? 'unknown' : localDateKey(date)
      const label = Number.isNaN(date.getTime()) ? t('expressionLib.unknownDate') : formatter.format(date)
      const group = groups.get(key) ?? { label, items: [] }
      group.items.push({ expression, index })
      groups.set(key, group)
    })
    return Array.from(groups.entries()).flatMap(([key, group]) => [
      { kind: 'date' as const, key, label: group.label, ids: group.items.map(({ expression }) => expression.id) },
      ...group.items.map(({ expression, index }) => ({ kind: 'item' as const, expression, index, id: expression.id })),
    ])
  }, [groupByDate, i18n.language, t, visibleListItems])

  const renderListRow = (row: (typeof virtualRows)[number]) => {
    if (row.kind === 'item') {
      return <div key={row.id} className="mx-1 pb-2">{renderExpressionItem(row.expression, row.index)}</div>
    }
    const groupSelected = row.ids.length > 0 && row.ids.every((id) => selectedIds.has(id))
    return (
      <div key={`date-${row.key}`} className="relative mx-1 flex items-center justify-center py-2">
        <span className="absolute inset-x-0 h-px bg-border/70" />
        <span className="app-surface relative px-3 text-xs font-medium text-muted-foreground">{row.label}</span>
        {selectionMode && (
          <button
            type="button"
            className="absolute right-0 pl-3 text-[11px] font-medium text-primary"
            onClick={() => setSelectedIds((current) => {
              const next = new Set(current)
              if (groupSelected) row.ids.forEach((id) => next.delete(id))
              else row.ids.forEach((id) => next.add(id))
              return next
            })}
          >
            {groupSelected ? t('expressionLib.clearSelection') : t('expressionLib.selectDateGroup')}
          </button>
        )}
      </div>
    )
  }

  const listHintHeader = (immersiveClassName: string) => (
    <div className="mx-2 mb-2 flex items-center justify-between px-0 pt-0">
      <span className="text-xs text-muted-foreground">{t('expressionLib.tapToExpand')}</span>
      {IMMERSIVE_ENTRY_ENABLED && libraryTab === 'words' && isMobile && (
        <button
          type="button"
          onClick={() => openImmersivePlayer(visibleDialogItems, 0)}
          data-spotlight="expression-immersive"
          className={cn('flex h-9 touch-manipulation items-center gap-1.5 rounded-full bg-primary/10 px-3 text-xs font-medium transition-colors hover:bg-primary/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40', immersiveClassName)}
        >
          <Headphones className="size-3.5" aria-hidden="true" /> {t('expressionLib.immersive')}
        </button>
      )}
    </div>
  )

  const listFooter = (
    <div className="py-4 text-center text-xs text-muted-foreground">
      {loadingMore ? <Loader2 className="mx-auto size-4 animate-spin" /> : t('expressionLib.totalItems', { count: result.total })}
    </div>
  )

  const renderVirtualList = (immersiveClassName: string) => {
    if (!isMobile) {
      return (
        <div className="flex h-full min-h-0 flex-col">
          <div className="scrollbar-hide min-h-0 flex-1 overflow-y-auto overscroll-contain">
            {listHintHeader(immersiveClassName)}
            {virtualRows.map((row) => renderListRow(row))}
            {result.totalPages <= 1 && listFooter}
          </div>
          <div className="shrink-0 pt-2">
            <PrepPager
              currentPage={result.page}
              totalPages={Math.max(1, result.totalPages)}
              totalItems={result.total}
              onPageChange={(page) => { void goToListPage(page) }}
            />
          </div>
        </div>
      )
    }

    return (
      // absolute inset gives Virtuoso a definite height; h-full alone collapses on
      // iPad when any ancestor resolves to height:auto (flex + overflow-hidden).
      <div className="relative min-h-0 flex-1">
        <Virtuoso
          data={virtualRows}
          className="absolute inset-0 scrollbar-hide"
          style={{ touchAction: 'pan-y' } as CSSProperties}
          increaseViewportBy={{ top: 360, bottom: 720 }}
          endReached={() => { void loadNextPage() }}
          onScroll={(event) => {
            const scroller = event.currentTarget
            const maxTop = Math.max(0, scroller.scrollHeight - scroller.clientHeight)
            const top = Math.min(maxTop, Math.max(0, scroller.scrollTop))
            const atTop = top <= 2
            const atBottom = top >= maxTop - 2

            // iOS rubber-band scrolling reports tiny reverse deltas at both edges.
            // Treat an edge as stable and require deliberate travel before changing chrome.
            if (atTop) {
              setHeaderCondensed(false)
              headerScrollIntentRef.current = { down: 0, up: 0 }
              listScrollTopRef.current = top
              return
            }
            if (atBottom) {
              listScrollTopRef.current = top
              return
            }

            const delta = top - listScrollTopRef.current
            if (delta > 0.5) {
              headerScrollIntentRef.current.down += delta
              headerScrollIntentRef.current.up = 0
              if (headerScrollIntentRef.current.down >= 24) setHeaderCondensed(true)
            } else if (delta < -0.5) {
              headerScrollIntentRef.current.up -= delta
              headerScrollIntentRef.current.down = 0
              if (headerScrollIntentRef.current.up >= 24) setHeaderCondensed(false)
            }
            listScrollTopRef.current = top
          }}
          components={{
            Header: () => listHintHeader(immersiveClassName),
            Footer: () => listFooter,
          }}
          itemContent={(_, row) => renderListRow(row)}
        />
      </div>
    )
  }

  const page = (
    <div className={cn(
      // Keep h-full on tablet/iPad too — md:h-auto collapses Virtuoso to 0 height.
      isMobile ? 'mx-auto flex h-full min-h-0 max-w-2xl flex-col overflow-hidden px-4 pb-0 pt-3' : 'flex h-full min-h-0 flex-col pt-0 pb-0',
      selectionMode && 'pb-28',
    )}>
      <header className="mb-4 flex shrink-0 items-center gap-3">
        <button
          type="button"
          onClick={() => navigate(isMobile ? '/expressions' : desktopLearningHref('expressions'))}
          className="flex size-10 shrink-0 items-center justify-center rounded-full bg-muted text-foreground"
          aria-label={t('learningNotebooks.notebooks')}
        >
          <ArrowLeft className="size-4" />
        </button>
        <div className="flex min-h-10 min-w-0 flex-1 flex-col justify-center">
          <p className={cn('text-xs text-muted-foreground transition-opacity duration-200', isMobile && headerCondensed && 'invisible opacity-0')}>{t('learningNotebooks.notebooks')}</p>
          <h1 className="truncate text-lg font-semibold tracking-tight">{notebookName}</h1>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <button type="button" onClick={() => void syncThisNotebook()} disabled={notebookSyncing || !online} className="flex size-10 items-center justify-center rounded-full bg-muted text-muted-foreground transition-colors disabled:opacity-50" aria-label="同步学习本" title="同步学习本">
            <RefreshCw className={cn('size-4', notebookSyncing && 'animate-spin')} />
          </button>
          {result.items.length > 0 && (
            <button type="button" onClick={() => setExpandedItemIds(allExpanded ? new Set() : new Set(result.items.map((item) => item.type === 'word' ? (item.original ?? item.id) : item.id)))} className={cn('flex size-10 items-center justify-center rounded-full transition-colors', allExpanded ? 'bg-primary/10 text-primary' : 'bg-muted text-muted-foreground')} aria-label={allExpanded ? t('expressionLib.collapseAll') : t('expressionLib.expandAll')}>
              {allExpanded ? <Minimize2 className="size-4" /> : <Expand className="size-4" />}
            </button>
          )}
          <button type="button" onClick={() => { setSelectionMode((value) => !value); setSelectedIds(new Set()) }} className={cn('flex size-10 items-center justify-center rounded-full transition-colors', selectionMode ? 'bg-primary text-primary-foreground' : 'bg-muted text-muted-foreground')} aria-label={selectionMode ? t('expressionLib.cancelSelection') : t('expressionLib.batchEdit')}><CheckSquare className="size-4" /></button>
        </div>
      </header>
      <Tabs value={libraryTab} onValueChange={handleLibraryTabChange} className="flex min-h-0 flex-1 flex-col overflow-hidden">
        <TabsList className="mb-3 w-full shrink-0 rounded-full bg-background/54 backdrop-blur-2xl">
          <TabsTrigger value="words" className="flex-1 rounded-full">{t('expressionLib.words')}</TabsTrigger>
          <TabsTrigger value="chunk" className="flex-1 rounded-full">{t('expressionLib.chunks')}</TabsTrigger>
          <TabsTrigger value="pattern" className="flex-1 rounded-full">{t('expressionLib.patterns')}</TabsTrigger>
        </TabsList>

        <div className={cn('mb-3 flex shrink-0 items-center gap-2 transition-all duration-200', isMobile && headerCondensed && 'hidden')}>
          <div className="relative min-w-0 flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input value={search} onChange={(event) => setSearch(event.target.value)} className="h-10 rounded-xl border-0 bg-muted/45 pl-9 text-sm shadow-none focus-visible:bg-background" placeholder={t('expressionLib.searchPlaceholder')} />
          </div>
          <button
            type="button"
            onClick={() => {
              const next = listSort === 'newest' ? 'oldest' : 'newest'
              setListSort(next)
              if (notebookId) {
                try {
                  window.localStorage.setItem(`manyu.notebook-sort:${notebookId}`, next)
                } catch {
                  // ignore quota / private mode
                }
              }
            }}
            className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary transition-colors hover:bg-primary/15 active:bg-primary/20"
            aria-label={listSort === 'newest' ? t('expressionLib.sortNewest') : t('expressionLib.sortOldest')}
            title={listSort === 'newest' ? t('expressionLib.sortNewest') : t('expressionLib.sortOldest')}
          >
            {listSort === 'newest' ? <ArrowDownWideNarrow className="size-4" /> : <ArrowUpWideNarrow className="size-4" />}
          </button>
          <button type="button" onClick={() => setGroupByDate((value) => !value)} className={cn('flex size-10 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary transition-colors hover:bg-primary/15 active:bg-primary/20', groupByDate && 'bg-primary/20')} aria-label={t('expressionLib.groupByDate')} aria-pressed={groupByDate}>
            <CalendarDays className="size-4" />
          </button>
          {isMobile && (
            <button type="button" onClick={() => void openExportPreview()} data-spotlight="expression-export-pdf" className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary transition-colors hover:bg-primary/15 active:bg-primary/20" aria-label={t('expressionLib.exportPdf')}><Download className="size-4" /></button>
          )}
        </div>

        {/* ---- 二级状态过滤 ---- */}
        <div className="mb-4 flex shrink-0 gap-2 overflow-x-auto">
          {filterPills.map((item) => (
            <button
              key={item.value}
              type="button"
              onClick={() => {
                setReviewState(item.value)
                setExpandedItemIds(new Set())
              }}
              className={cn(
                'shrink-0 rounded-full px-3 py-1.5 text-xs font-medium transition-colors',
                reviewState === item.value
                  ? 'bg-foreground text-background'
                  : 'bg-muted text-muted-foreground',
              )}
            >
              {item.label}
            </button>
          ))}
        </div>

        {/* 移动端 forceMount 保滑动切 tab；桌面只挂载当前 tab，列表区单独滚动 */}
        <TabsContent value="words" forceMount={isMobile ? true : undefined} className="mt-0 flex min-h-0 flex-1 flex-col overflow-hidden data-[state=inactive]:hidden" data-mobile-gesture-allow>
          {loading ? (
            <MobilePageLoading rows={3} minHeightClassName="min-h-[32vh]" />
          ) : result.items.length === 0 ? (
            emptyState(empty.icon, empty.title, empty.hint)
          ) : (
            renderVirtualList('text-blue-500 hover:text-blue-600')
          )}
        </TabsContent>

        <TabsContent value="chunk" forceMount={isMobile ? true : undefined} className="mt-0 flex min-h-0 flex-1 flex-col overflow-hidden data-[state=inactive]:hidden" data-mobile-gesture-allow>
          {loading ? (
            <MobilePageLoading rows={3} minHeightClassName="min-h-[32vh]" />
          ) : result.items.length === 0 ? (
            emptyState(empty.icon, empty.title, empty.hint)
          ) : (
            renderVirtualList('text-purple-500 hover:text-purple-600')
          )}
        </TabsContent>

        <TabsContent value="pattern" forceMount={isMobile ? true : undefined} className="mt-0 flex min-h-0 flex-1 flex-col overflow-hidden data-[state=inactive]:hidden" data-mobile-gesture-allow>
          {loading ? (
            <MobilePageLoading rows={3} minHeightClassName="min-h-[32vh]" />
          ) : result.items.length === 0 ? (
            emptyState(empty.icon, empty.title, empty.hint)
          ) : (
            renderVirtualList('text-violet-500 hover:text-violet-600')
          )}
        </TabsContent>
      </Tabs>

      {selectionMode && <div className="fixed inset-x-4 bottom-[calc(0.75rem+env(safe-area-inset-bottom,0px))] z-40 mx-auto flex max-w-2xl items-center gap-3 rounded-2xl border-0 bg-muted px-3 py-2 shadow-none">
        <button type="button" onClick={() => setSelectedIds(allVisibleSelected ? new Set() : new Set(result.items.map((item) => item.id)))} className="shrink-0 text-xs font-medium text-primary">{allVisibleSelected ? t('expressionLib.clearSelection') : t('expressionLib.selectAll')}</button>
        <span className="min-w-0 flex-1 truncate text-center text-xs text-muted-foreground">{t('expressionLib.selectedCount', { count: selectedIds.size })}</span>
        <Button size="sm" className="h-9 shrink-0 rounded-xl px-3 text-xs shadow-none hover:shadow-none active:shadow-none" disabled={selectedIds.size === 0} onClick={() => void openBatch()}>{t('expressionLib.batchEdit')}</Button>
      </div>}

      <Dialog open={exportOpen} onOpenChange={(open) => { setExportOpen(open); if (!open) setZoomPreviewPage(null) }}>
        <DialogContent onEscapeKeyDown={(event) => { if (zoomPreviewPage !== null) { event.preventDefault(); setZoomPreviewPage(null) } }} className={cn('app-surface drawer-surface [&>button:last-child]:top-[calc(0.75rem+env(safe-area-inset-top,0px))] flex h-[100svh] max-w-none flex-col gap-0 overflow-hidden rounded-none border-0 p-0 text-foreground sm:h-[min(92svh,900px)] sm:max-w-[min(48rem,calc(100vw-2rem))] sm:rounded-2xl', zoomPreviewPage !== null && '[&>button:last-child]:hidden')}>
          <DialogTitle className="sr-only">{t('expressionLib.exportPdf')}</DialogTitle>
          <div className="flex shrink-0 items-center gap-3 px-4 pb-3 pr-16 pt-[calc(0.75rem+env(safe-area-inset-top,0px))]">
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-semibold">{notebookName}</p>
              <p className="mt-0.5 text-xs text-muted-foreground">{t('expressionLib.a4Summary', { count: exportPages.length })}</p>
            </div>
            <span className="shrink-0 rounded-full bg-primary/10 px-3 py-1 text-xs font-semibold text-primary">A4</span>
          </div>
          <div className="relative z-0 min-h-0 flex-1">
            <div className="h-full overflow-y-auto bg-muted/30 px-0 pb-5 pt-3 sm:px-4 sm:pt-4">
            {exportLoading ? <div className="flex h-full min-h-64 items-center justify-center text-sm text-muted-foreground"><Loader2 className="mr-2 size-4 animate-spin" />{t('expressionLib.loadingPreview')}</div> : (
              <div className="mx-auto flex w-full max-w-[720px] flex-col gap-4">
                <p className="text-center text-xs text-muted-foreground">{t('expressionLib.zoomPreview')}</p>
                {exportPages.map((pageItems, pageIndex) => {
                  const modeTitle = exportMode === 'zh-to-en'
                    ? t('expressionLib.chineseList')
                    : exportMode === 'en-to-zh'
                      ? t('expressionLib.englishList')
                      : t('expressionLib.bilingualList')

                  return (
                    <div key={pageIndex} className="relative mx-auto w-fit">
                      <PracticeSheetPreviewFrame scale={exportThumbScale}>
                        <PracticeSheetPage
                          pageItems={pageItems}
                          pageIndex={pageIndex}
                          itemsPerPage={exportItemsPerPage}
                          columns={exportColumns}
                          mode={exportMode}
                          notebookName={notebookName}
                          modeTitle={modeTitle}
                          hint={t('expressionLib.practiceSheetHint')}
                          dateLabel={t('expressionLib.date')}
                          dateValue={exportDate}
                          materialLabel={t('expressionLib.dictationMaterial')}
                          onDateChange={setExportDate}
                          pageNumber={t('expressionLib.pdfPageNumber', { current: pageIndex + 1, total: exportPages.length })}
                          labels={{
                            bilingual: t('expressionLib.tableBilingual'),
                            english: t('expressionLib.tableEnglish'),
                            chinese: t('expressionLib.tableChinese'),
                            answer: t('expressionLib.tableAnswer'),
                          }}
                        />
                      </PracticeSheetPreviewFrame>
                      <button
                        type="button"
                        className="absolute inset-0 rounded-xl"
                        onClick={() => setZoomPreviewPage(pageIndex)}
                        aria-label={t('expressionLib.zoomPreview')}
                      />
                    </div>
                  )
                })}
              </div>
            )}
            </div>
            {!exportLoading && exportPages.length > 0 && <span className="pointer-events-none absolute bottom-3 right-3 flex size-9 items-center justify-center rounded-full bg-background/90 text-foreground shadow-sm"><Expand /></span>}
          </div>
          <div className="shrink-0 bg-background px-5 pb-[calc(1rem+env(safe-area-inset-bottom,0px))] pt-4">
            <div className="grid grid-cols-3 gap-1 rounded-xl bg-muted/55 p-1">
              {(['zh-to-en', 'en-to-zh', 'bilingual'] as ExportMode[]).map((mode) => <button key={mode} type="button" onClick={() => setExportMode(mode)} className={cn('min-h-[76px] rounded-lg px-2 py-2 text-left transition-colors', exportMode === mode ? 'bg-primary/12 text-primary' : 'text-muted-foreground hover:bg-background/55')}>
                <span className="block text-xs font-semibold">{mode === 'zh-to-en' ? t('expressionLib.chineseList') : mode === 'en-to-zh' ? t('expressionLib.englishList') : t('expressionLib.bilingualList')}</span>
                <span className="mt-1 block text-[10px] leading-3 text-muted-foreground">{mode === 'zh-to-en' ? t('expressionLib.chineseListDesc') : mode === 'en-to-zh' ? t('expressionLib.englishListDesc') : t('expressionLib.bilingualListDesc')}</span>
              </button>)}
            </div>
            <div className="mt-3 flex items-center justify-between rounded-xl bg-muted/45 px-4 py-2.5">
              <span className="text-sm font-semibold">{t('expressionLib.exportColumns')}</span>
              <div className="flex rounded-lg bg-background/70 p-0.5"><button type="button" onClick={() => setExportColumns(1)} className={cn('rounded-md px-2.5 py-1 text-xs font-medium', exportColumns === 1 ? 'bg-primary/12 text-primary' : 'text-muted-foreground')}>{t('expressionLib.oneColumn')}</button><button type="button" onClick={() => setExportColumns(2)} className={cn('rounded-md px-2.5 py-1 text-xs font-medium', exportColumns === 2 ? 'bg-primary/12 text-primary' : 'text-muted-foreground')}>{t('expressionLib.twoColumns')}</button></div>
            </div>
            <div className="mt-3 flex items-center justify-between rounded-xl bg-muted/45 px-4 py-3">
              <span className="text-sm font-semibold">{t('expressionLib.shuffleExport')}</span>
              <Switch checked={shuffleExport} onCheckedChange={setShuffleExport} />
            </div>
            <Button className="mt-3 h-12 w-full rounded-xl text-base font-semibold shadow-none hover:shadow-none active:shadow-none" onClick={printExportPreview} disabled={exportLoading || displayExportItems.length === 0}>{t('expressionLib.exportPdfAction')}</Button>
          </div>
          {zoomPreviewPage !== null && exportPages[zoomPreviewPage] && <div className="app-surface drawer-surface absolute inset-0 z-10 flex flex-col">
            <div className="flex shrink-0 items-center gap-3 px-4 pb-3 pr-16 pt-[calc(0.75rem+env(safe-area-inset-top,0px))]">
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-semibold">{notebookName}</p>
                <p className="mt-0.5 text-xs text-muted-foreground">{t('expressionLib.a4Summary', { count: exportPages.length })}</p>
              </div>
              <span className="shrink-0 rounded-full bg-primary/10 px-3 py-1 text-xs font-semibold text-primary">A4</span>
            </div>
            <Button type="button" variant="ghost" size="icon" className="absolute right-3 top-[calc(0.75rem+env(safe-area-inset-top,0px))] size-10 rounded-full" aria-label={t('common.close')} onClick={() => setZoomPreviewPage(null)}><X /></Button>
            <div className="min-h-0 flex-1 overflow-auto bg-muted/30 px-3 pb-5 sm:px-6">
              <div className="mx-auto w-fit">
                <PracticeSheetPreviewFrame scale={exportZoomScale}>
                  <PracticeSheetPage
                    pageItems={exportPages[zoomPreviewPage]!}
                    pageIndex={zoomPreviewPage}
                    itemsPerPage={exportItemsPerPage}
                    columns={exportColumns}
                    mode={exportMode}
                    notebookName={notebookName}
                    modeTitle={exportMode === 'zh-to-en' ? t('expressionLib.chineseList') : exportMode === 'en-to-zh' ? t('expressionLib.englishList') : t('expressionLib.bilingualList')}
                    hint={t('expressionLib.practiceSheetHint')}
                    dateLabel={t('expressionLib.date')}
                    dateValue={exportDate}
                    materialLabel={t('expressionLib.dictationMaterial')}
                    onDateChange={setExportDate}
                    pageNumber={t('expressionLib.pdfPageNumber', { current: zoomPreviewPage + 1, total: exportPages.length })}
                    labels={{ bilingual: t('expressionLib.tableBilingual'), english: t('expressionLib.tableEnglish'), chinese: t('expressionLib.tableChinese'), answer: t('expressionLib.tableAnswer') }}
                  />
                </PracticeSheetPreviewFrame>
              </div>
            </div>
          </div>}
        </DialogContent>
      </Dialog>

      {(() => {
        const batchBody = (
          <>
            {!batchAction ? (
              <div className="grid gap-2 px-4">
                <Button variant="secondary" className="justify-start border-0 shadow-none" onClick={() => setBatchAction('notebook')}>{t('expressionLib.addToNotebook')}</Button>
                <Button variant="secondary" className="justify-start border-0 shadow-none" onClick={() => setBatchAction('status')}>{t('expressionLib.changeStatus')}</Button>
              </div>
            ) : batchAction === 'status' ? (
              <div className="grid grid-cols-3 gap-2 px-4">
                {(['learning', 'reviewing', 'mastered'] as MasteryStatus[]).map((status) => (
                  <button
                    key={status}
                    type="button"
                    onClick={() => setBatchStatus(status)}
                    className={cn('rounded-xl px-2 py-3 text-xs font-medium transition-colors', batchStatus === status ? 'bg-primary/10 text-primary' : 'bg-muted/40 text-muted-foreground')}
                  >
                    {status === 'learning' ? t('expressionLib.learning') : status === 'reviewing' ? t('expressionLib.reviewing') : t('expressionLib.mastered')}
                  </button>
                ))}
              </div>
            ) : batchCreatingNotebook ? (
              <div className="px-4">
                <Label htmlFor="new-notebook">{t('learningNotebooks.name')}</Label>
                <Input id="new-notebook" value={newNotebookName} onChange={(event) => setNewNotebookName(event.target.value)} className="mt-2 border-0 bg-muted/45 shadow-none" maxLength={30} autoFocus placeholder={t('learningNotebooks.namePlaceholder')} />
              </div>
            ) : (
              <div className="min-h-0 overflow-y-auto px-4">
                <div className="flex flex-col gap-2">
                  {notebooks.map((notebook) => {
                    const checked = targetNotebookId === notebook.id
                    return (
                      <button
                        key={notebook.id}
                        type="button"
                        onClick={() => setTargetNotebookId(notebook.id)}
                        className={cn('flex min-h-14 items-center gap-3 rounded-xl px-3 text-left transition-colors', checked ? 'bg-primary/5' : 'bg-muted/40')}
                      >
                        <span className={cn('flex size-5 shrink-0 items-center justify-center rounded-md border', checked ? 'border-primary bg-primary text-primary-foreground' : 'border-border')}>
                          {checked && <Check className="size-3.5" />}
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="truncate text-sm font-medium">{notebook.kind === 'uncategorized' ? t('learningNotebooks.uncategorized') : notebook.name}</span>
                          <span className="mt-0.5 block text-xs text-muted-foreground">{t('learningNotebooks.totalItems', { count: notebook.counts?.total ?? 0 })}</span>
                        </span>
                      </button>
                    )
                  })}
                  <Button type="button" variant="secondary" className="justify-start border-0 shadow-none" onClick={() => setBatchCreatingNotebook(true)}>
                    <Plus data-icon="inline-start" />
                    {t('learningNotebooks.createNew')}
                  </Button>
                </div>
              </div>
            )}
          </>
        )
        const batchFooter = (
          <div className={cn('flex flex-row gap-3', isMobile ? 'border-t border-border/60 bg-muted/10 px-4 pb-[calc(1rem+env(safe-area-inset-bottom,0px))] pt-3' : 'border-t border-border/60 px-4 py-3')}>
            <Button
              variant="secondary"
              className="flex-1 border-0 shadow-none"
              onClick={() => batchCreatingNotebook ? setBatchCreatingNotebook(false) : batchAction ? setBatchAction(null) : setBatchOpen(false)}
            >
              {batchCreatingNotebook || batchAction ? t('learningNotebooks.back') : t('learningNotebooks.cancel')}
            </Button>
            {batchAction && (batchAction !== 'notebook' || !batchCreatingNotebook) && (
              <Button className="flex-1" onClick={() => void applyBatch()} disabled={batchBusy || (batchAction === 'notebook' && !targetNotebookId)}>
                {t('expressionLib.apply')}
              </Button>
            )}
            {batchAction === 'notebook' && batchCreatingNotebook && (
              <Button className="flex-1" onClick={() => void createBatchNotebook()} disabled={batchBusy}>
                {t('learningNotebooks.createAndSelect')}
              </Button>
            )}
          </div>
        )
        if (isMobile) {
          return (
            <Drawer open={batchOpen} onOpenChange={(open) => { setBatchOpen(open); if (!open) setBatchCreatingNotebook(false) }}>
              <DrawerContent className="max-h-[86svh] rounded-t-[28px] bg-background drawer-surface">
                <DrawerHeader className="text-left">
                  <DrawerTitle>{t('expressionLib.batchEdit')}</DrawerTitle>
                  <DrawerDescription>{t('expressionLib.selectedCount', { count: selectedNotebookItemIds.length })}</DrawerDescription>
                </DrawerHeader>
                {batchBody}
                {batchFooter}
              </DrawerContent>
            </Drawer>
          )
        }
        return (
          <Dialog open={batchOpen} onOpenChange={(open) => { setBatchOpen(open); if (!open) setBatchCreatingNotebook(false) }}>
            <DialogContent className="flex max-h-[min(86vh,720px)] max-w-md flex-col gap-0 overflow-hidden p-0 sm:rounded-2xl">
              <DialogHeader className="px-4 pt-4 text-left">
                <DialogTitle>{t('expressionLib.batchEdit')}</DialogTitle>
                <DialogDescription>{t('expressionLib.selectedCount', { count: selectedNotebookItemIds.length })}</DialogDescription>
              </DialogHeader>
              <div className="min-h-0 flex-1 overflow-y-auto py-2">{batchBody}</div>
              {batchFooter}
            </DialogContent>
          </Dialog>
        )
      })()}

      {isMobile ? (
        <LearningInsightDialog
          items={insightPlaylist.displayItems}
          index={insightPlaylist.index}
          open={insightPlaylist.open}
          onOpenChange={(open) => {
            if (!open) insightPlaylist.reset()
            else insightPlaylist.setOpen(true)
          }}
          onIndexChange={(absoluteIndex) => { void insightPlaylist.handleIndexChange(absoluteIndex) }}
          total={insightPlaylist.total}
          windowOffset={insightPlaylist.windowOffset}
          onLoadMore={() => { void insightPlaylist.loadMore() }}
          hideSaveActions
        />
      ) : asideSlot ? createPortal(
        insightPlaylist.open ? (
          <div className="flex h-full min-h-0 flex-col px-3 py-3">
            <LearningInsightDialog
              items={insightPlaylist.displayItems}
              index={insightPlaylist.index}
              open={insightPlaylist.open}
              onOpenChange={(open) => {
                if (!open) insightPlaylist.reset()
                else insightPlaylist.setOpen(true)
              }}
              onIndexChange={(absoluteIndex) => { void insightPlaylist.handleIndexChange(absoluteIndex) }}
              total={insightPlaylist.total}
              windowOffset={insightPlaylist.windowOffset}
              onLoadMore={() => { void insightPlaylist.loadMore() }}
              hideSaveActions
              presentation="rail"
            />
          </div>
        ) : (
          <LearningStatsRail />
        ),
        asideSlot,
      ) : null}
      {membershipDrawer}
    </div>
  )

  return page
}
