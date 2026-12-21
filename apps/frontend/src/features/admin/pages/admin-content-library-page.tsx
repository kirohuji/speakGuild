import { useState, useEffect, useCallback, useMemo, useRef, type ReactNode } from 'react'
import { useSearchParams } from 'react-router-dom'
import { readQueryInt, readQueryText } from '@/features/admin/lib/admin-query'
import {
  Search, Plus, Trash2, Edit3, BookOpen, Sparkles, Loader2,
  Type, Code2, ChevronLeft, ChevronRight, Play, Pause, Upload, Globe, Volume2,
  AlertTriangle, X, RefreshCw, ChevronDown, SlidersHorizontal, Database,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { Textarea } from '@/components/ui/textarea'
import { Select } from '@/components/ui/select'
import {
  Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, DialogDescription,
} from '@/components/ui/dialog'
import { Skeleton } from '@/components/ui/skeleton'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import { toast } from 'sonner'
import { AdminPagination } from '../components/admin-pagination'
import * as api from '../api-content-admin'
import { listAiProviders, type AiProviderItem } from '../api-ai-models'
import { DictionaryPreview } from '../components/dictionary-preview'
import { LibraryScopeBar, type LibraryPackageTypeFilter } from '../components/library-scope-bar'
import { LibraryFieldBatchDialog, type LibraryBatchField, type LibraryBatchMode } from '../components/library-field-batch-dialog'
import { alignDescriptionLayout } from '../description-layout'
import { contentExperienceAdminApi, type PackageGroup } from '../api-content-experiences'
import { getDictionaryEntry } from '../api-dictionary'
import type { DictionaryEntry } from '../api-dictionary'
import { synthesizeAsset } from '@/lib/tts-api'

const DIFFICULTIES = ['L1', 'L2', 'L3', 'L4', 'L5']
const DIFFICULTY_COLORS: Record<string, string> = {
  L1: 'bg-emerald-100 text-emerald-700', L2: 'bg-blue-100 text-blue-700',
  L3: 'bg-amber-100 text-amber-700', L4: 'bg-orange-100 text-orange-700',
  L5: 'bg-red-100 text-red-700',
}

type TtsAccent = 'us' | 'uk' | 'neutral'
type LibraryPronunciationStatus = NonNullable<api.LibraryVocabularyScope['pronunciationStatus']>

function readPronunciationStatus(value: string | null): LibraryPronunciationStatus | '' {
  if (value === 'missing-phonetic' || value === 'missing-audio' || value === 'incomplete') return value
  return ''
}

function batchModeText(mode: LibraryBatchMode, usage: 'badge' | 'task') {
  if (usage === 'badge') return mode === 'fill' ? '缺失' : mode === 'normalize' ? '不规范' : '可重新生成'
  return mode === 'fill' ? '补全' : mode === 'normalize' ? '检查规范' : '重新生成'
}

async function getActiveTtsProvider() {
  const providers = await listAiProviders()
  const ttsProviders = providers.tts ?? []
  const active = ttsProviders.find((item) => item.isActive) ?? ttsProviders[0]
  if (!active) throw new Error('请先在大模型管理中配置 TTS')
  return active
}

function getTtsVoiceId(item: AiProviderItem, accent: TtsAccent) {
  if (item.provider === 'entts') {
    if (accent === 'uk') return 'en-gb-female'
    return 'en-us-female'
  }
  const config = item.config ?? {}
  const accentKeys = accent === 'us'
    ? ['usVoiceId', 'americanVoiceId', 'voiceIdUs', 'voiceUs']
    : accent === 'uk'
      ? ['ukVoiceId', 'britishVoiceId', 'voiceIdUk', 'voiceUk']
      : []
  for (const key of accentKeys) {
    const value = config[key]
    if (typeof value === 'string' && value.trim()) return value.trim()
  }
  const fallback = typeof config.voiceId === 'string'
    ? config.voiceId
    : typeof config.voiceName === 'string'
      ? config.voiceName
      : ''
  return fallback.trim() || undefined
}

function getTtsParams(item: AiProviderItem) {
  const config = item.config ?? {}
  const params = typeof config.params === 'object' && config.params
    ? { ...(config.params as Record<string, string | number | boolean>) }
    : {}
  if (typeof config.voiceProvider === 'string') params.voice_provider = config.voiceProvider
  if (typeof config.voiceKind === 'string') params.voice_kind = config.voiceKind
  return params
}

async function generateLibraryAudio(text: string, accent: TtsAccent, bizType: string, bizId: string) {
  const active = await getActiveTtsProvider()
  const result = await synthesizeAsset({
    text,
    provider: active.provider as any,
    model: active.model,
    voiceId: getTtsVoiceId(active, accent),
    params: getTtsParams(active),
    bizType,
    bizId,
  } as any)
  return result.url
}

function playAudioUrl(url?: string | null) {
  if (!url) return
  const audio = new Audio(url)
  audio.play().catch(() => toast.error('音频播放失败'))
}

function ActionTooltip({ children, title, description }: { children: ReactNode; title: string; description: string }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent side="bottom" align="end" className="max-w-80 p-3">
        <p className="font-medium">{title}</p>
        <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{description}</p>
      </TooltipContent>
    </Tooltip>
  )
}

type LibraryActionItem = {
  label: string
  description: string
  icon: ReactNode
  onSelect: () => void | Promise<void>
  active?: boolean
}

function LibraryActionMenu({
  label,
  tooltip,
  icon,
  items,
}: {
  label: string
  tooltip: string
  icon: ReactNode
  items: LibraryActionItem[]
}) {
  const [open, setOpen] = useState(false)

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <ActionTooltip title={label} description={tooltip}>
        <PopoverTrigger asChild>
          <Button size="sm" variant="outline" aria-label={`${label}，展开菜单`} aria-expanded={open}>
            {icon}{label}<ChevronDown className="size-3.5 opacity-60" />
          </Button>
        </PopoverTrigger>
      </ActionTooltip>
      <PopoverContent align="end" className="w-[340px] p-2">
        <div className="px-2 pb-2 pt-1">
          <p className="text-sm font-semibold">{label}</p>
          <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">{tooltip}</p>
        </div>
        <div className="space-y-1">
          {items.map((item) => (
            <button
              key={item.label}
              type="button"
              className={`flex w-full items-start gap-3 rounded-lg px-2.5 py-2.5 text-left transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${item.active ? 'bg-primary/10 text-primary' : ''}`}
              aria-pressed={item.active || undefined}
              title={item.description}
              onClick={() => {
                setOpen(false)
                void item.onSelect()
              }}
            >
              <span className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-md bg-muted text-foreground [&_svg]:size-3.5">
                {item.icon}
              </span>
              <span className="min-w-0">
                <span className="block text-sm font-medium">{item.label}</span>
                <span className="mt-0.5 block text-xs leading-relaxed text-muted-foreground">{item.description}</span>
              </span>
            </button>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  )
}

/** Simple Markdown → HTML for description field */
function renderMd(text: string): string {
  return alignDescriptionLayout(text)
    // 1. 转义 HTML
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    // 2. 行内代码 `word` → 高亮英文术语
    .replace(/`([^`]+)`/g, '<code class="text-[13px] font-medium text-foreground/75 bg-muted px-1 py-0.5 rounded">$1</code>')
    // 3. 加粗
    .replace(/\*\*(.+?)\*\*/g, '<strong class="font-semibold text-foreground/80">$1</strong>')
    // 4. 无序列表
    .replace(/^- (.+)$/gm, '<li class="ml-4 list-disc">$1</li>')
    // 5. 自动识别小节标题（注意：/ 易错点：/ 常见搭配/ 用法：/ 提示：）→ 加粗 + 前置间距
    .replace(/(?:^|(?<=\。)|(?<=<br\/>))\s*(注意|易错点|常见搭配|用法|提示|同义词|反义词|辨析)([:：])/g,
      '<br/><strong class="font-semibold text-foreground/75">$1$2</strong> ')
    // 6. 双换行 → 段落分隔
    .replace(/\n\n/g, '</p><p class="mb-2">')
    // 7. 单换行 → 行内换行
    .replace(/\n/g, '<br/>')
    // 8. 包裹为段落
    .replace(/^/, '<p class="mb-2 leading-relaxed">')
    .replace(/$/, '</p>');
}

/** 从英文释义中提取按词性分组的中文意思（兜底——去括号注释） */
function deriveMeaning(definitionsEn: string): string {
  if (!definitionsEn?.includes('; ')) return ''
  const zhByPos: Record<string, string[]> = {}
  definitionsEn.split('; ').forEach(d => {
    const colonIdx = d.indexOf(': ')
    const posRaw = colonIdx > 0 ? d.slice(0, colonIdx) : ''
    // 与后端 content-prepare / rewrite-other 对齐：词典兜底桶 other → phr.
    const pos = posRaw === 'verb' ? 'v.'
      : posRaw === 'noun' ? 'n.'
        : posRaw === 'adj' ? 'adj.'
          : posRaw === 'adv' ? 'adv.'
            : posRaw === 'pronoun' ? 'pron.'
              : posRaw === 'preposition' ? 'prep.'
                : posRaw === 'conjunction' ? 'conj.'
                  : posRaw === 'interjection' ? 'interj.'
                    : posRaw === 'determiner' ? 'det.'
                      : posRaw === 'article' ? 'art.'
                        : posRaw === 'other' ? 'phr.'
                          : posRaw
    const zhMatch = d.match(/\s\s\[(.+?)\]$/)
    if (zhMatch && pos) {
      if (!zhByPos[pos]) zhByPos[pos] = []
      // 去掉括号注释和首尾标点，保留完整核心词
      const zhClean = zhMatch[1]
        .replace(/[（(][^)）]*[)）]/g, '')
        .replace(/^[。，,、\s]+|[。，,、\s]+$/g, '')
      if (zhClean && !zhByPos[pos].includes(zhClean)) zhByPos[pos].push(zhClean)
    }
  })
  if (Object.keys(zhByPos).length === 0) return ''
  return Object.entries(zhByPos)
    .map(([pos, zhs]) => `${pos} ${zhs.join('；')}`)
    .join(' / ')
}

// ═══════════════════════════════════════════════════════════════
// Main Page
// ═══════════════════════════════════════════════════════════════

type LibraryScope = { sceneId?: string; topicId?: string }

const LIBRARY_TABS = ['vocabularies', 'chunks', 'patterns'] as const
type LibraryTab = (typeof LIBRARY_TABS)[number]
const LIBRARY_PACKAGE_TYPES = ['foundation', 'daily', 'course', 'exam'] as const

function readLibraryTab(value: string | null): LibraryTab {
  return LIBRARY_TABS.includes(value as LibraryTab) ? value as LibraryTab : 'vocabularies'
}

function readPackageType(value: string | null): LibraryPackageTypeFilter {
  return LIBRARY_PACKAGE_TYPES.includes(value as (typeof LIBRARY_PACKAGE_TYPES)[number])
    ? value as LibraryPackageTypeFilter
    : 'all'
}

type LibraryQueryPatch = {
  tab?: LibraryTab
  type?: LibraryPackageTypeFilter
  category?: string | null
  group?: string | null
  scene?: string | null
  topic?: string | null
  q?: string | null
  page?: string | null
  pageSize?: string | null
  match?: string | null
  difficulty?: string | null
  tag?: string | null
  pronunciation?: string | null
}

function readHashSearchParams() {
  const hash = window.location.hash
  const queryIndex = hash.indexOf('?')
  if (queryIndex >= 0) return new URLSearchParams(hash.slice(queryIndex + 1))
  return new URLSearchParams(window.location.search)
}

function applyLibraryQuery(params: URLSearchParams, patch: LibraryQueryPatch) {
  const apply = (key: string, value: string | null | undefined, omit?: string) => {
    if (value === undefined) return
    if (!value || value === omit) params.delete(key)
    else params.set(key, value)
  }
  apply('tab', patch.tab, 'vocabularies')
  apply('type', patch.type, 'all')
  apply('category', patch.category)
  apply('group', patch.group)
  apply('scene', patch.scene)
  apply('topic', patch.topic)
  apply('q', patch.q)
  apply('page', patch.page, '1')
  apply('pageSize', patch.pageSize)
  apply('match', patch.match, 'fuzzy')
  apply('difficulty', patch.difficulty)
  apply('tag', patch.tag)
  apply('pronunciation', patch.pronunciation)
}

function useLibraryListQuery(defaultPageSize: number) {
  const [searchParams, setSearchParams] = useSearchParams()
  const search = readQueryText(searchParams.get('q'))
  const page = readQueryInt(searchParams.get('page'), 1)
  const pageSize = readQueryInt(searchParams.get('pageSize'), defaultPageSize)
  const difficulty = readQueryText(searchParams.get('difficulty'))
  const matchType = searchParams.get('match') === 'exact' ? 'exact' as const : 'fuzzy' as const
  const tag = readQueryText(searchParams.get('tag'))
  const pronunciationStatus = readPronunciationStatus(searchParams.get('pronunciation'))

  const updateList = useCallback((patch: Record<string, string | number | null>) => {
    setSearchParams(() => {
      const next = readHashSearchParams()
      for (const [key, raw] of Object.entries(patch)) {
        const value = raw == null ? '' : String(raw).trim()
        const fallback = key === 'page' ? '1' : key === 'pageSize' ? String(defaultPageSize) : key === 'match' ? 'fuzzy' : ''
        if (!value || value === fallback) next.delete(key)
        else next.set(key, value)
      }
      return next
    }, { replace: true })
  }, [defaultPageSize, setSearchParams])

  const setPage = useCallback((nextPage: number) => {
    updateList({ page: nextPage })
  }, [updateList])

  return { search, page, pageSize, difficulty, matchType, tag, pronunciationStatus, updateList, setPage }
}

function emptyLibraryText(kind: '词汇' | '句块' | '句式', scope: LibraryScope) {
  if (scope.topicId) return `这个话题还没有绑定${kind}`
  if (scope.sceneId) return `这个学习包还没有绑定${kind}`
  return `暂无${kind}`
}

function useScopedLibraryLoad(
  scope: LibraryScope,
  page: number,
  setPage: (page: number) => void,
  load: () => void | Promise<void>,
) {
  const scopeKey = `${scope.sceneId ?? ''}:${scope.topicId ?? ''}`
  const appliedScope = useRef(scopeKey)
  useEffect(() => {
    if (appliedScope.current !== scopeKey) {
      appliedScope.current = scopeKey
      if (page !== 1) {
        setPage(1)
        return
      }
    }
    void load()
  }, [load, scopeKey, page, setPage])
}

export function AdminContentLibraryPage() {
  const [searchParams, setSearchParams] = useSearchParams()
  const tab = readLibraryTab(searchParams.get('tab'))
  const packageType = readPackageType(searchParams.get('type'))
  const categoryId = searchParams.get('category')
  const groupId = searchParams.get('group')
  const sceneId = searchParams.get('scene')
  const topicId = searchParams.get('topic')
  const pendingQueryRef = useRef<LibraryQueryPatch>({})
  const updateQuery = useCallback((patch: LibraryQueryPatch) => {
    pendingQueryRef.current = { ...pendingQueryRef.current, ...patch }
    const queued = { ...pendingQueryRef.current }
    setSearchParams(() => {
      const next = readHashSearchParams()
      applyLibraryQuery(next, queued)
      return next
    }, { replace: true })
  }, [setSearchParams])

  useEffect(() => {
    pendingQueryRef.current = {}
  }, [searchParams])

  const [categories, setCategories] = useState<api.SceneCategory[]>([])
  const [groups, setGroups] = useState<PackageGroup[]>([])
  const [scenes, setScenes] = useState<api.Scene[]>([])
  const [topics, setTopics] = useState<api.TrainingTopic[]>([])
  const [topicsLoading, setTopicsLoading] = useState(false)
  const [topicsReady, setTopicsReady] = useState(false)
  const [listsReady, setListsReady] = useState(false)
  const [groupsReady, setGroupsReady] = useState(false)

  useEffect(() => {
    let cancelled = false
    setListsReady(false)
    Promise.all([
      api.listSceneCategories(packageType === 'all' ? undefined : packageType, 'story'),
      api.listScenes(categoryId ?? undefined, packageType === 'all' ? undefined : packageType, 'story'),
    ]).then(([nextCategories, nextScenes]) => {
      if (cancelled) return
      setCategories(nextCategories)
      setScenes(nextScenes)
    }).catch(() => {
      if (cancelled) return
      setCategories([])
      setScenes([])
    }).finally(() => {
      if (!cancelled) setListsReady(true)
    })
    return () => { cancelled = true }
  }, [packageType, categoryId])

  useEffect(() => {
    let cancelled = false
    contentExperienceAdminApi.listGroups()
      .then((items) => { if (!cancelled) setGroups(items) })
      .catch(() => { if (!cancelled) setGroups([]) })
      .finally(() => { if (!cancelled) setGroupsReady(true) })
    return () => { cancelled = true }
  }, [])

  const availableGroups = useMemo(() => {
    const sceneIds = new Set(scenes.map((scene) => scene.id))
    return groups.filter((group) => group.items?.some((item) => sceneIds.has(item.sceneId)))
  }, [groups, scenes])

  const visibleScenes = useMemo(() => {
    const filtered = groupId ? scenes.filter((scene) => scene.groupId === groupId) : scenes
    return [...filtered].sort((a, b) => a.title.localeCompare(b.title, 'zh'))
  }, [scenes, groupId])

  useEffect(() => {
    const rawTab = searchParams.get('tab')
    const rawType = searchParams.get('type')
    const patch: LibraryQueryPatch = {}
    if (rawTab && !LIBRARY_TABS.includes(rawTab as LibraryTab)) patch.tab = 'vocabularies'
    if (rawType && rawType !== 'all' && !LIBRARY_PACKAGE_TYPES.includes(rawType as (typeof LIBRARY_PACKAGE_TYPES)[number])) {
      patch.type = 'all'
    }
    if (patch.tab || patch.type) updateQuery(patch)
  }, [searchParams, updateQuery])

  useEffect(() => {
    if (!listsReady || !groupsReady) return
    const patch: LibraryQueryPatch = {}
    let nextGroup = groupId
    if (categoryId && !categories.some((category) => category.id === categoryId)) {
      patch.category = null
    }
    if (groupId && !availableGroups.some((group) => group.id === groupId)) {
      patch.group = null
      nextGroup = null
    }
    const scenesForGroup = nextGroup
      ? scenes.filter((scene) => scene.groupId === nextGroup)
      : scenes
    if (sceneId && !scenesForGroup.some((scene) => scene.id === sceneId)) {
      patch.scene = null
      patch.topic = null
    } else if (!sceneId && topicId) {
      patch.topic = null
    }
    if (patch.category !== undefined || patch.group !== undefined || patch.scene !== undefined || patch.topic !== undefined) {
      updateQuery(patch)
    }
  }, [
    listsReady,
    groupsReady,
    categories,
    scenes,
    availableGroups,
    categoryId,
    groupId,
    sceneId,
    topicId,
    updateQuery,
  ])

  useEffect(() => {
    if (!sceneId) {
      setTopics([])
      setTopicsLoading(false)
      setTopicsReady(true)
      return
    }
    let cancelled = false
    setTopicsReady(false)
    setTopicsLoading(true)
    api.listTrainingTopics(sceneId)
      .then((items) => { if (!cancelled) setTopics(items) })
      .catch(() => { if (!cancelled) setTopics([]) })
      .finally(() => {
        if (!cancelled) {
          setTopicsLoading(false)
          setTopicsReady(true)
        }
      })
    return () => { cancelled = true }
  }, [sceneId])

  useEffect(() => {
    if (!sceneId || !topicsReady || topicsLoading) return
    if (topicId && !topics.some((topic) => topic.id === topicId)) {
      updateQuery({ topic: null })
    }
  }, [sceneId, topicId, topics, topicsReady, topicsLoading, updateQuery])

  const scope = useMemo<LibraryScope>(() => ({
    sceneId: sceneId ?? undefined,
    topicId: topicId ?? undefined,
  }), [sceneId, topicId])

  const groupOptions = availableGroups.map((group) => ({
    id: group.id,
    name: group.name,
    count: group.items?.filter((item) => scenes.some((scene) => scene.id === item.sceneId)).length ?? 0,
  }))

  const clearScope = () => {
    updateQuery({ type: 'all', category: null, group: null, scene: null, topic: null })
  }

  return (
    <div className="flex flex-col gap-4">
      <h1 className="text-xl font-bold tracking-tight">内容语料库</h1>

      <LibraryScopeBar
        packageType={packageType}
        onPackageTypeChange={(value) => {
          updateQuery({ type: value, category: null, group: null, scene: null, topic: null })
        }}
        categories={categories}
        categoryId={categoryId}
        onCategoryChange={(id) => updateQuery({ category: id })}
        groups={groupOptions}
        groupId={groupId}
        onGroupChange={(id) => updateQuery({ group: id })}
        scenes={visibleScenes}
        sceneId={sceneId}
        onSceneChange={(id) => updateQuery({ scene: id, topic: null })}
        topics={topics}
        topicsLoading={topicsLoading}
        topicId={topicId}
        onTopicChange={(id) => updateQuery({ topic: id })}
        onClear={clearScope}
      />

      <Tabs value={tab} onValueChange={(value) => updateQuery({
        tab: readLibraryTab(value),
        q: null,
        page: null,
        pageSize: null,
        match: null,
        difficulty: null,
        tag: null,
        pronunciation: null,
      })}>
        <TabsList>
          <TabsTrigger value="vocabularies"><BookOpen className="mr-1.5 size-4" />词汇</TabsTrigger>
          <TabsTrigger value="chunks"><Type className="mr-1.5 size-4" />句块 Chunk</TabsTrigger>
          <TabsTrigger value="patterns"><Code2 className="mr-1.5 size-4" />句式 Pattern</TabsTrigger>
        </TabsList>

        <TabsContent value="vocabularies" className="mt-4 flex flex-col gap-4">
          <VocabularyTab scope={scope} />
        </TabsContent>
        <TabsContent value="chunks" className="mt-4 flex flex-col gap-4">
          <ChunkTab scope={scope} />
        </TabsContent>
        <TabsContent value="patterns" className="mt-4 flex flex-col gap-4">
          <PatternTab scope={scope} />
        </TabsContent>
      </Tabs>
    </div>
  )
}

// ═══════════════════════════════════════════════════════════════
// Vocabulary Tab
// ═══════════════════════════════════════════════════════════════

function VocabularyTab({ scope }: { scope: LibraryScope }) {
  const { search, page, pageSize, difficulty, matchType, tag, pronunciationStatus, updateList, setPage } = useLibraryListQuery(20)
  const [data, setData] = useState<api.PaginatedResult<api.VocabularyFull> | null>(null)
  const [loading, setLoading] = useState(true)
  const [availableTags, setAvailableTags] = useState<Array<{ tag: string; count: number }>>([])
  const [screen, setScreen] = useState<{ mode: LibraryBatchMode; fields: LibraryBatchField[] } | null>(null)
  const [dialogOpen, setDialogOpen] = useState(false)
  const [editing, setEditing] = useState<api.VocabularyFull | null>(null)

  const loadTags = useCallback(async () => {
    try {
      setAvailableTags(await api.listLibraryVocabularyTags())
    } catch {
      setAvailableTags([])
    }
  }, [])

  const load = useCallback(async () => {
    setLoading(true)
    try {
      setData(await api.listLibraryVocabularies({
        search,
        matchType,
        difficulty,
        tag: tag || undefined,
        pronunciationStatus: pronunciationStatus || undefined,
        sceneId: scope.sceneId,
        topicId: scope.topicId,
        screenMode: screen?.mode,
        screenFields: screen?.fields.join(','),
        page,
        pageSize,
      }))
    }
    catch { setData(null) }
    finally { setLoading(false) }
  }, [search, matchType, difficulty, tag, pronunciationStatus, screen, scope.sceneId, scope.topicId, page, pageSize])

  useScopedLibraryLoad(scope, page, setPage, load)
  useEffect(() => { void loadTags() }, [loadTags])

  const totalPages = data?.totalPages ?? 1
  const screenFieldLabel: Record<LibraryBatchField, string> = {
    meaning: '中文释义', description: '讲解', examples: '例句', definition: '英文释义', pronunciation: '音标与发音', difficulty: '难度',
  }
  const screenLabel = screen
    ? `${batchModeText(screen.mode, 'badge')}：${screen.fields.map((field) => screenFieldLabel[field]).join('、')}`
    : ''

  const vocabularyScope: api.LibraryVocabularyScope = {
    search: search || undefined,
    matchType,
    difficulty: difficulty || undefined,
    tag: tag || undefined,
    pronunciationStatus: pronunciationStatus || undefined,
    sceneId: scope.sceneId,
    topicId: scope.topicId,
    screenMode: screen?.mode,
    screenFields: screen?.fields,
  }
  const filteredCount = data?.total ?? 0

  const openTasks = () => { window.location.hash = '#/admin/tasks' }
  const taskToast = (message: string) => toast.success(message, {
    action: { label: '查看任务', onClick: openTasks },
  })

  const [screenOpen, setScreenOpen] = useState(false)

  const syncOxfordTags = async () => {
    try {
      const result = await api.syncOxford5kVocabularyTags()
      toast.success(`牛津标签同步完成：更新 ${result.updated}，已有 ${result.skipped}，库中未命中 ${result.missingInLibrary}`)
      await loadTags()
      if (tag === 'oxford-5k') await load()
    } catch (err: any) { toast.error(err?.message || '同步牛津标签失败') }
  }

  const [batchOpen, setBatchOpen] = useState(false)

  const fillPageExampleAudio = async () => {
    try {
      const task = await api.enqueueLibraryVocabularyExampleAudioCurrentPage({
        page, pageSize, search: search || undefined, matchType,
        difficulty: difficulty || undefined, tag: tag || undefined,
        pronunciationStatus: pronunciationStatus || undefined,
        sceneId: scope.sceneId,
        topicId: scope.topicId,
      })
      taskToast(`已创建本页 ${task.totalItems} 条例句音频补全任务`)
    } catch (err: any) { toast.error(err?.message || '创建例句音频补全任务失败') }
  }

  const submitVocabularyBatch = async (mode: LibraryBatchMode, fields: LibraryBatchField[]) => {
    try {
      await api.enqueueLibraryFieldBatch('vocabulary', { ...vocabularyScope, mode, fields })
      taskToast(`已创建词汇${batchModeText(mode, 'task')}任务（${filteredCount} 条）`)
    } catch (err: any) { toast.error(err?.message || '创建批量任务失败') }
  }

  const importCsv = () => {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = '.csv'
    input.onchange = async (event) => {
      const file = (event.target as HTMLInputElement).files?.[0]
      if (!file) return
      try {
        const result = await api.importVocabularyCsv(file)
        taskToast(`已创建导入任务，共 ${result.wordCount} 个词汇`)
        load()
      } catch (err: any) { toast.error(err?.message || '导入失败') }
    }
    input.click()
  }

  return (
    <>
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <div className="relative min-w-[220px] flex-1 sm:max-w-xs">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 size-4 text-muted-foreground" />
            <Input className="pl-9" placeholder="搜索词汇..." value={search}
              onChange={(e) => updateList({ q: e.target.value, page: 1 })} />
          </div>
          <ToggleGroup type="single" size="sm" variant="outline" value={matchType}
            onValueChange={(v) => { if (v) updateList({ match: v, page: 1 }) }}>
            <ToggleGroupItem value="fuzzy" title="包含关键字即命中">模糊</ToggleGroupItem>
            <ToggleGroupItem value="exact" title="单词或释义完全一致才命中">精确</ToggleGroupItem>
          </ToggleGroup>
          <Select value={difficulty} onChange={(e) => updateList({ difficulty: e.target.value, page: 1 })} className="w-28">
            <option value="">全部等级</option>
            {DIFFICULTIES.map(d => <option key={d} value={d}>{d}</option>)}
          </Select>
          <Select value={tag} onChange={(e) => updateList({ tag: e.target.value, page: 1 })} className="w-44">
            <option value="">全部标签</option>
            <option value="oxford-5k">oxford-5k</option>
            {availableTags
              .filter((item) => item.tag !== 'oxford-5k')
              .map((item) => (
                <option key={item.tag} value={item.tag}>{item.tag}（{item.count}）</option>
              ))}
          </Select>
          <Select value={pronunciationStatus} onChange={(e) => updateList({ pronunciation: e.target.value, page: 1 })} className="w-40">
            <option value="">全部发音状态</option>
            <option value="incomplete">音标或发音缺失</option>
            <option value="missing-phonetic">缺音标（美/英任一）</option>
            <option value="missing-audio">缺发音（美/英任一）</option>
          </Select>
          {screen && (
            <Badge variant="secondary" className="gap-1 pr-1">
              {screenLabel}
              <button type="button" className="rounded-sm p-0.5 hover:bg-muted" aria-label="清除筛查"
                onClick={() => { setScreen(null); setPage(1) }}>
                <X className="size-3" />
              </button>
            </Badge>
          )}
        </div>
        <div className="flex flex-wrap justify-end gap-2">
          <TooltipProvider delayDuration={250}>
            <ActionTooltip title="筛查问题" description="和批量处理同一套字段、同一套规则。只过滤列表，不创建任务。">
              <Button size="sm" variant="outline" onClick={() => setScreenOpen(true)}>
                <SlidersHorizontal data-icon="inline-start" />筛查问题
              </Button>
            </ActionTooltip>
            <ActionTooltip title="批量处理" description="勾选中文释义、讲解、例句、英文释义、音标与发音、难度，再选择补全缺失或重新生成。只改勾选的字段，并处理当前筛选的全部命中记录。">
              <Button size="sm" variant="outline" onClick={() => setBatchOpen(true)}>
                <Sparkles data-icon="inline-start" />批量处理
              </Button>
            </ActionTooltip>
            <ActionTooltip title="补齐本页例句音频" description={`仅处理当前筛选结果的第 ${page} 页，为缺少音频的例句生成发音。`}>
              <Button size="sm" variant="outline" onClick={() => void fillPageExampleAudio()}>
                <Volume2 data-icon="inline-start" />本页例句音频
              </Button>
            </ActionTooltip>
            <LibraryActionMenu
              label="数据工具"
              tooltip="导入外部数据或同步标签；不会自动新建牛津词表中不存在的词。"
              icon={<Database data-icon="inline-start" />}
              items={[
                {
                  label: '同步牛津 5000 标签',
                  description: '根据 oxford-5k.csv 给库中已有词汇加标签；不会新建词汇。',
                  icon: <RefreshCw />,
                  onSelect: syncOxfordTags,
                },
                {
                  label: '从 CSV 批量导入词汇',
                  description: '选择一个 .csv 文件并创建导入任务；进度和结果可在任务中心查看。',
                  icon: <Upload />,
                  onSelect: importCsv,
                },
              ]}
            />
            <ActionTooltip title="新增词汇" description="手动创建一条词汇，并填写释义、音标、例句与难度等信息。">
              <Button size="sm" onClick={() => { setEditing(null); setDialogOpen(true) }}>
                <Plus data-icon="inline-start" />新增词汇
              </Button>
            </ActionTooltip>
          </TooltipProvider>
        </div>
      </div>

      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-base">词汇列表 {data && <span className="ml-2 text-sm font-normal text-muted-foreground">共 {data.total} 个</span>}</CardTitle></CardHeader>
        <CardContent className="p-0">
          {loading ? <div className="space-y-2 p-4">{Array.from({ length: 5 }).map((_, i) => <Skeleton key={i} className="h-12 w-full" />)}</div>
          : !data || data.items.length === 0 ? <div className="flex flex-col items-center py-12 text-muted-foreground"><BookOpen className="mb-3 size-10 text-muted-foreground/40" /><p>{emptyLibraryText('词汇', scope)}</p></div>
          : <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead><tr className="border-b border-border/60 text-left text-muted-foreground">
                <th className="pb-2.5 px-4 font-medium">单词</th>
                <th className="pb-2.5 px-4 font-medium">释义</th>
                <th className="pb-2.5 px-4 font-medium hidden md:table-cell">音标</th>
                <th className="pb-2.5 px-4 font-medium hidden lg:table-cell">等级</th>
                <th className="pb-2.5 px-4 text-right font-medium">操作</th>
              </tr></thead>
              <tbody>
                {data.items.map(v => (
                  <tr key={v.id} className="border-b border-border/40 last:border-0 hover:bg-muted/30">
                    <td className="py-2.5 px-4 font-english font-medium">{v.word}</td>
                    <td className="py-2.5 px-4 text-muted-foreground truncate max-w-[200px]">{v.meaning}</td>
                    <td className="hidden px-4 py-2.5 font-ipa text-xs text-muted-foreground md:table-cell">{v.phoneticUs || '-'}</td>
                    <td className="py-2.5 px-4 hidden lg:table-cell">
                      <Badge className={DIFFICULTY_COLORS[v.difficulty] ?? 'bg-muted text-muted-foreground'}>{v.difficulty}</Badge>
                    </td>
                    <td className="py-2.5 px-4 text-right">
                      <div className="flex justify-end gap-1">
                        <Button size="icon" variant="ghost" className="size-8" title="AI 富化"
                          onClick={async () => { await api.enrichVocabulary(v.id); toast.success('富化完成'); load() }}>
                          <Sparkles className="size-3.5" />
                        </Button>
                        <Button size="icon" variant="ghost" className="size-8"
                          onClick={() => { setEditing(v); setDialogOpen(true) }}>
                          <Edit3 className="size-3.5" />
                        </Button>
                        <Button size="icon" variant="ghost" className="size-8 text-destructive"
                          onClick={async () => { if (confirm(`删除 "${v.word}"？`)) { await api.deleteLibraryVocabulary(v.id); load() } }}>
                          <Trash2 className="size-3.5" />
                        </Button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>}
          <AdminPagination total={data?.total ?? 0} page={Math.min(page, totalPages)} pageSize={pageSize}
            onPageChange={setPage} onPageSizeChange={(s) => updateList({ pageSize: s, page: 1 })} />
        </CardContent>
      </Card>

      <LibraryFieldBatchDialog
        open={batchOpen}
        onOpenChange={setBatchOpen}
        title="批量处理词汇"
        fields={['meaning', 'description', 'examples', 'definition', 'pronunciation', 'difficulty']}
        fillHints={{ description: '只要不是「核心含义 / 用法提示 / 易错点 / 常见搭配」这套标准格式，就重新生成。' }}
        matchedCount={filteredCount}
        screenedSelection={screen}
        onSubmit={submitVocabularyBatch}
      />
      <LibraryFieldBatchDialog
        open={screenOpen}
        onOpenChange={setScreenOpen}
        title="筛查词汇问题"
        purpose="screen"
        fields={['meaning', 'description', 'examples', 'definition', 'pronunciation', 'difficulty']}
        fillHints={{ description: '为空，或没有写全「核心含义 / 用法提示 / 易错点 / 常见搭配」的讲解。' }}
        matchedCount={filteredCount}
        onSubmit={async (mode, fields) => { setScreen({ mode, fields }); setPage(1) }}
      />
      <VocabularyDialog open={dialogOpen} onClose={() => setDialogOpen(false)}
        edit={editing} items={data?.items ?? []} onSaved={load} />
    </>
  )
}

// ═══════════════════════════════════════════════════════════════
// Chunk Tab
// ═══════════════════════════════════════════════════════════════

function ChunkTab({ scope }: { scope: LibraryScope }) {
  const { search, page, pageSize, difficulty, updateList, setPage } = useLibraryListQuery(100)
  const [data, setData] = useState<api.PaginatedResult<api.ChunkFull> | null>(null)
  const [loading, setLoading] = useState(true)
  const [dialogOpen, setDialogOpen] = useState(false)
  const [editing, setEditing] = useState<api.ChunkFull | null>(null)
  const [screen, setScreen] = useState<{ mode: LibraryBatchMode; fields: LibraryBatchField[] } | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      setData(await api.listLibraryChunks({
        search, difficulty, sceneId: scope.sceneId, topicId: scope.topicId,
        screenMode: screen?.mode, screenFields: screen?.fields.join(','), page, pageSize,
      }))
    }
    catch { setData(null) }
    finally { setLoading(false) }
  }, [search, difficulty, scope.sceneId, scope.topicId, screen, page, pageSize])

  useScopedLibraryLoad(scope, page, setPage, load)

  const totalPages = data?.totalPages ?? 1
  const textScope: api.LibraryTextScope = {
    search: search || undefined,
    difficulty: difficulty || undefined,
    sceneId: scope.sceneId,
    topicId: scope.topicId,
    screenMode: screen?.mode,
    screenFields: screen?.fields,
  }
  const filteredCount = data?.total ?? 0
  const [batchOpen, setBatchOpen] = useState(false)
  const [screenOpen, setScreenOpen] = useState(false)
  const submitBatch = async (mode: LibraryBatchMode, fields: LibraryBatchField[]) => {
    try {
      await api.enqueueLibraryFieldBatch('chunk', { ...textScope, mode, fields })
      toast.success(`已创建句块${batchModeText(mode, 'task')}任务（${filteredCount} 条）`, {
        action: { label: '查看任务', onClick: () => window.location.hash = '#/admin/tasks' },
      })
    } catch (err: any) { toast.error(err?.message || '创建批量任务失败') }
  }

  return (
    <>
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <div className="relative min-w-[220px] flex-1 sm:max-w-xs">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 size-4 text-muted-foreground" />
            <Input className="pl-9" placeholder="搜索句块..." value={search}
              onChange={(e) => updateList({ q: e.target.value, page: 1 })} />
          </div>
          <Select value={difficulty} onChange={(e) => updateList({ difficulty: e.target.value, page: 1 })} className="w-28">
            <option value="">全部等级</option>
            {DIFFICULTIES.map(d => <option key={d} value={d}>{d}</option>)}
          </Select>
          {screen && (
            <Badge variant="secondary" className="gap-1 pr-1">
              {batchModeText(screen.mode, 'badge')}：{screen.fields.map((field) => field === 'meaning' ? '中文释义' : field === 'description' ? '讲解' : '例句').join('、')}
              <button type="button" className="rounded-sm p-0.5 hover:bg-muted" aria-label="清除筛查"
                onClick={() => { setScreen(null); setPage(1) }}>
                <X className="size-3" />
              </button>
            </Badge>
          )}
        </div>
        <div className="flex flex-wrap justify-end gap-2">
          <TooltipProvider delayDuration={250}>
            <ActionTooltip title="筛查问题" description="和批量处理同一套字段、同一套规则。只过滤列表，不创建任务。">
              <Button size="sm" variant="outline" onClick={() => setScreenOpen(true)}>
                <SlidersHorizontal data-icon="inline-start" />筛查问题
              </Button>
            </ActionTooltip>
            <ActionTooltip title="批量处理" description="勾选中文释义、讲解、例句，再选择补全缺失或重新生成。讲解的重新生成只对齐已有排版。处理当前筛选的全部句块。">
              <Button size="sm" variant="outline" onClick={() => setBatchOpen(true)}>
                <Sparkles data-icon="inline-start" />批量处理
              </Button>
            </ActionTooltip>
            <ActionTooltip title="新增句块" description="手动创建一条句块，并填写释义、讲解、例句、难度与分类。">
              <Button size="sm" onClick={() => { setEditing(null); setDialogOpen(true) }}>
                <Plus data-icon="inline-start" />新增句块
              </Button>
            </ActionTooltip>
          </TooltipProvider>
        </div>
      </div>

      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-base">句块列表 {data && <span className="ml-2 text-sm font-normal text-muted-foreground">共 {data.total} 个</span>}</CardTitle></CardHeader>
        <CardContent className="p-0">
          {loading ? <div className="space-y-2 p-4">{Array.from({ length: 5 }).map((_, i) => <Skeleton key={i} className="h-12 w-full" />)}</div>
          : !data || data.items.length === 0 ? <div className="flex flex-col items-center py-12 text-muted-foreground"><Type className="mb-3 size-10 text-muted-foreground/40" /><p>{emptyLibraryText('句块', scope)}</p></div>
          : <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead><tr className="border-b border-border/60 text-left text-muted-foreground">
                <th className="pb-2.5 px-4 font-medium">句块</th>
                <th className="pb-2.5 px-4 font-medium">释义</th>
                <th className="pb-2.5 px-4 font-medium hidden lg:table-cell">例句数</th>
                <th className="pb-2.5 px-4 font-medium hidden md:table-cell">等级</th>
                <th className="pb-2.5 px-4 text-right font-medium">操作</th>
              </tr></thead>
              <tbody>
                {data.items.map(c => (
                  <tr key={c.id} className="border-b border-border/40 last:border-0 hover:bg-muted/30">
                    <td className="py-2.5 px-4 font-medium">{c.text}</td>
                    <td className="py-2.5 px-4 text-muted-foreground truncate max-w-[200px]">{c.meaning}</td>
                    <td className="py-2.5 px-4 hidden lg:table-cell text-muted-foreground">{c.examples?.length ?? 0}</td>
                    <td className="py-2.5 px-4 hidden md:table-cell">
                      <Badge className={DIFFICULTY_COLORS[c.difficulty] ?? 'bg-muted text-muted-foreground'}>{c.difficulty}</Badge>
                    </td>
                    <td className="py-2.5 px-4 text-right">
                      <div className="flex justify-end gap-1">
                        <Button size="icon" variant="ghost" className="size-8"
                          onClick={() => { setEditing(c); setDialogOpen(true) }}>
                          <Edit3 className="size-3.5" />
                        </Button>
                        <Button size="icon" variant="ghost" className="size-8 text-destructive"
                          onClick={async () => { if (confirm(`删除“${c.text}”？相关话题、学习包、剧情和用户学习进度中的关联也会一并删除。`)) { await api.deleteLibraryChunk(c.id); load() } }}>
                          <Trash2 className="size-3.5" />
                        </Button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>}
          <AdminPagination total={data?.total ?? 0} page={Math.min(page, totalPages)} pageSize={pageSize}
            onPageChange={setPage} onPageSizeChange={(s) => updateList({ pageSize: s, page: 1 })} />
        </CardContent>
      </Card>

      <LibraryFieldBatchDialog
        open={batchOpen}
        onOpenChange={setBatchOpen}
        title="批量处理句块"
        fields={['meaning', 'description', 'examples']}
        matchedCount={filteredCount}
        screenedSelection={screen}
        onSubmit={submitBatch}
      />
      <LibraryFieldBatchDialog
        open={screenOpen}
        onOpenChange={setScreenOpen}
        title="筛查句块问题"
        purpose="screen"
        fields={['meaning', 'description', 'examples']}
        matchedCount={filteredCount}
        onSubmit={async (mode, fields) => { setScreen({ mode, fields }); setPage(1) }}
      />
      <ChunkDialog open={dialogOpen} onClose={() => setDialogOpen(false)} edit={editing} onSaved={load} />
    </>
  )
}

// ═══════════════════════════════════════════════════════════════
// Pattern Tab
// ═══════════════════════════════════════════════════════════════

function PatternTab({ scope }: { scope: LibraryScope }) {
  const { search, page, pageSize, difficulty, updateList, setPage } = useLibraryListQuery(20)
  const [data, setData] = useState<api.PaginatedResult<api.SentencePatternFull> | null>(null)
  const [loading, setLoading] = useState(true)
  const [dialogOpen, setDialogOpen] = useState(false)
  const [editing, setEditing] = useState<api.SentencePatternFull | null>(null)
  const [screen, setScreen] = useState<{ mode: LibraryBatchMode; fields: LibraryBatchField[] } | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<api.SentencePatternFull | null>(null)
  const [deleting, setDeleting] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      setData(await api.listLibraryPatterns({
        search, difficulty, sceneId: scope.sceneId, topicId: scope.topicId,
        screenMode: screen?.mode, screenFields: screen?.fields.join(','), page, pageSize,
      }))
    }
    catch { setData(null) }
    finally { setLoading(false) }
  }, [search, difficulty, scope.sceneId, scope.topicId, screen, page, pageSize])

  useScopedLibraryLoad(scope, page, setPage, load)

  const totalPages = data?.totalPages ?? 1
  const textScope: api.LibraryTextScope = {
    search: search || undefined,
    difficulty: difficulty || undefined,
    sceneId: scope.sceneId,
    topicId: scope.topicId,
    screenMode: screen?.mode,
    screenFields: screen?.fields,
  }
  const filteredCount = data?.total ?? 0
  const [batchOpen, setBatchOpen] = useState(false)
  const [screenOpen, setScreenOpen] = useState(false)
  const submitBatch = async (mode: LibraryBatchMode, fields: LibraryBatchField[]) => {
    try {
      await api.enqueueLibraryFieldBatch('pattern', { ...textScope, mode, fields })
      toast.success(`已创建句式${batchModeText(mode, 'task')}任务（${filteredCount} 条）`, {
        action: { label: '查看任务', onClick: () => window.location.hash = '#/admin/tasks' },
      })
    } catch (err: any) { toast.error(err?.message || '创建批量任务失败') }
  }

  const handleDelete = async () => {
    if (!deleteTarget || deleting) return
    setDeleting(true)
    try {
      await api.deleteLibraryPattern(deleteTarget.id)
      toast.success(`已删除句式「${deleteTarget.pattern}」及其所有关联引用`)
      setDeleteTarget(null)
      await load()
    } catch (err: any) {
      toast.error(err?.message || '删除句式失败')
    } finally {
      setDeleting(false)
    }
  }

  return (
    <>
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <div className="relative min-w-[220px] flex-1 sm:max-w-xs">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 size-4 text-muted-foreground" />
            <Input className="pl-9" placeholder="搜索句式..." value={search}
              onChange={(e) => updateList({ q: e.target.value, page: 1 })} />
          </div>
          <Select value={difficulty} onChange={(e) => updateList({ difficulty: e.target.value, page: 1 })} className="w-28">
            <option value="">全部等级</option>
            {DIFFICULTIES.map(d => <option key={d} value={d}>{d}</option>)}
          </Select>
          {screen && (
            <Badge variant="secondary" className="gap-1 pr-1">
              {batchModeText(screen.mode, 'badge')}：{screen.fields.map((field) => field === 'meaning' ? '中文释义' : field === 'description' ? '讲解' : '例句').join('、')}
              <button type="button" className="rounded-sm p-0.5 hover:bg-muted" aria-label="清除筛查"
                onClick={() => { setScreen(null); setPage(1) }}>
                <X className="size-3" />
              </button>
            </Badge>
          )}
        </div>
        <div className="flex flex-wrap justify-end gap-2">
          <TooltipProvider delayDuration={250}>
            <ActionTooltip title="筛查问题" description="和批量处理同一套字段、同一套规则。只过滤列表，不创建任务。">
              <Button size="sm" variant="outline" onClick={() => setScreenOpen(true)}>
                <SlidersHorizontal data-icon="inline-start" />筛查问题
              </Button>
            </ActionTooltip>
            <ActionTooltip title="批量处理" description="勾选中文释义、讲解、例句，再选择补全缺失或重新生成。讲解的重新生成只对齐已有排版。处理当前筛选的全部句式。">
              <Button size="sm" variant="outline" onClick={() => setBatchOpen(true)}>
                <Sparkles data-icon="inline-start" />批量处理
              </Button>
            </ActionTooltip>
            <ActionTooltip title="新增句式" description="手动创建一条句式，并填写结构、释义、讲解、例句、难度与分类。">
              <Button size="sm" onClick={() => { setEditing(null); setDialogOpen(true) }}>
                <Plus data-icon="inline-start" />新增句式
              </Button>
            </ActionTooltip>
          </TooltipProvider>
        </div>
      </div>

      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-base">句式列表 {data && <span className="ml-2 text-sm font-normal text-muted-foreground">共 {data.total} 个</span>}</CardTitle></CardHeader>
        <CardContent className="p-0">
          {loading ? <div className="space-y-2 p-4">{Array.from({ length: 5 }).map((_, i) => <Skeleton key={i} className="h-12 w-full" />)}</div>
          : !data || data.items.length === 0 ? <div className="flex flex-col items-center py-12 text-muted-foreground"><Code2 className="mb-3 size-10 text-muted-foreground/40" /><p>{emptyLibraryText('句式', scope)}</p></div>
          : <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead><tr className="border-b border-border/60 text-left text-muted-foreground">
                <th className="pb-2.5 px-4 font-medium">句式</th>
                <th className="pb-2.5 px-4 font-medium">释义</th>
                <th className="pb-2.5 px-4 font-medium hidden lg:table-cell">例句</th>
                <th className="pb-2.5 px-4 font-medium hidden md:table-cell">等级</th>
                <th className="pb-2.5 px-4 text-right font-medium">操作</th>
              </tr></thead>
              <tbody>
                {data.items.map(p => (
                  <tr key={p.id} className="border-b border-border/40 last:border-0 hover:bg-muted/30">
                    <td className="py-2.5 px-4 font-mono font-medium text-sm">{p.pattern}</td>
                    <td className="py-2.5 px-4 text-muted-foreground truncate max-w-[200px]">{p.meaning || '-'}</td>
                    <td className="py-2.5 px-4 hidden lg:table-cell text-muted-foreground truncate max-w-[300px]">{Array.isArray(p.examples) ? `${p.examples.length} 条例句` : '-'}</td>
                    <td className="py-2.5 px-4 hidden md:table-cell">
                      <Badge className={DIFFICULTY_COLORS[p.difficulty] ?? 'bg-muted text-muted-foreground'}>{p.difficulty}</Badge>
                    </td>
                    <td className="py-2.5 px-4 text-right">
                      <div className="flex justify-end gap-1">
                        <Button size="icon" variant="ghost" className="size-8"
                          onClick={() => { setEditing(p); setDialogOpen(true) }}>
                          <Edit3 className="size-3.5" />
                        </Button>
                        <Button size="icon" variant="ghost" className="size-8 text-destructive"
                          onClick={() => setDeleteTarget(p)}>
                          <Trash2 className="size-3.5" />
                        </Button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>}
          <AdminPagination total={data?.total ?? 0} page={Math.min(page, totalPages)} pageSize={pageSize}
            onPageChange={setPage} onPageSizeChange={(s) => updateList({ pageSize: s, page: 1 })} />
        </CardContent>
      </Card>

      <LibraryFieldBatchDialog
        open={batchOpen}
        onOpenChange={setBatchOpen}
        title="批量处理句式"
        fields={['meaning', 'description', 'examples']}
        matchedCount={filteredCount}
        screenedSelection={screen}
        onSubmit={submitBatch}
      />
      <LibraryFieldBatchDialog
        open={screenOpen}
        onOpenChange={setScreenOpen}
        title="筛查句式问题"
        purpose="screen"
        fields={['meaning', 'description', 'examples']}
        matchedCount={filteredCount}
        onSubmit={async (mode, fields) => { setScreen({ mode, fields }); setPage(1) }}
      />
      <PatternDialog open={dialogOpen} onClose={() => setDialogOpen(false)} edit={editing} onSaved={load} />
      <Dialog open={Boolean(deleteTarget)} onOpenChange={(open) => { if (!open && !deleting) setDeleteTarget(null) }}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2"><Trash2 className="size-4 text-destructive" />确认删除句式</DialogTitle>
            <DialogDescription>
              删除「{deleteTarget?.pattern}」将同时移除它在教学话题、故事关卡、场景语言支架和学习包材料认领中的所有关联。此操作不可撤销。
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDeleteTarget(null)} disabled={deleting}>取消</Button>
            <Button variant="destructive" onClick={() => void handleDelete()} disabled={deleting}>
              {deleting && <Loader2 data-icon="inline-start" className="animate-spin" />}
              确认删除
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}

// ═══════════════════════════════════════════════════════════════
// Vocabulary Dialog
// ═══════════════════════════════════════════════════════════════

export function VocabularyDialog({ open, onClose, edit, items, onSaved }: {
  open: boolean; onClose: () => void; edit: api.VocabularyFull | null;
  items: api.VocabularyFull[]; onSaved: () => void
}) {
  const [form, setForm] = useState<any>({})
  const [saving, setSaving] = useState(false)
  const [enriching, setEnriching] = useState(false)
  const [dictLoading, setDictLoading] = useState(false)
  const [pronunciationSyncing, setPronunciationSyncing] = useState(false)
  const pronunciationSyncRequest = useRef(0)
  const [ttsGenerating, setTtsGenerating] = useState<string | null>(null)
  const [currentIdx, setCurrentIdx] = useState(0)
  const [usAudioPlaying, setUsAudioPlaying] = useState(false)
  const [ukAudioPlaying, setUkAudioPlaying] = useState(false)
  const [pendingDiff, setPendingDiff] = useState<any>(null) // { source, fields: { key: { old, new } } }
  const usAudioRef = useRef<HTMLAudioElement | null>(null)
  const ukAudioRef = useRef<HTMLAudioElement | null>(null)

  // Dictionary preview
  const [dictEntry, setDictEntry] = useState<DictionaryEntry | null>(null)
  const [dictPreview, setDictPreview] = useState(false)
  const [editDesc, setEditDesc] = useState(false)
  const [editExamples, setEditExamples] = useState(false)

  // Ignore a lookup that finishes after closing the dialog or switching words.
  useEffect(() => {
    pronunciationSyncRequest.current += 1
    setPronunciationSyncing(false)
    return () => { pronunciationSyncRequest.current += 1 }
  }, [open, form.id, form.word])

  // Fetch dictionary entry when word changes
  useEffect(() => {
    if (!form.word?.trim() || !open) { setDictEntry(null); return }
    let cancelled = false
    getDictionaryEntry(form.word.trim()).then((e: any) => {
      if (!cancelled && e && e.word) setDictEntry(e)
      else if (!cancelled) setDictEntry(null)
    }).catch(() => { if (!cancelled) setDictEntry(null) })
    return () => { cancelled = true }
  }, [form.word, open])

  // Sync edit → form + index
  useEffect(() => {
    if (!open) return
    setEditDesc(false)
    setEditExamples(false)
    if (edit) {
      setForm(edit)
      const idx = items.findIndex(v => v.id === edit.id)
      setCurrentIdx(idx >= 0 ? idx : 0)
    } else {
      setForm({ word: '', meaning: '', difficulty: 'L1', synonyms: [], examples: [] })
      setCurrentIdx(0)
    }
  }, [edit, open, items])

  // Navigate prev/next in current list
  const navigate = (dir: -1 | 1) => {
    if (!items.length) return
    const next = (currentIdx + dir + items.length) % items.length
    setCurrentIdx(next)
    setForm(items[next])
    setPendingDiff(null)
    setEditDesc(false)
    setEditExamples(false)
  }

  /** 展示 diff：对比旧值和新值，只保留有变化的字段 */
  const showDiff = (source: string, newFields: Record<string, any>) => {
    const fields: Record<string, { old: any; new: any }> = {}
    for (const [key, newVal] of Object.entries(newFields)) {
      const oldVal = form[key]
      // 跳过无变化或空新值
      if (newVal === oldVal) continue
      if (newVal === '' || newVal === null || newVal === undefined) continue
      if (Array.isArray(newVal) && Array.isArray(oldVal) && JSON.stringify(newVal) === JSON.stringify(oldVal)) continue
      if (Array.isArray(newVal) && newVal.length === 0) continue
      fields[key] = { old: oldVal, new: newVal }
    }
    if (Object.keys(fields).length === 0) {
      toast.info(`${source}: 无新内容`)
      return
    }
    setPendingDiff({ source, fields })
  }

  /** 接受 diff 中的某个字段 */
  const acceptField = (key: string) => {
    if (!pendingDiff) return
    const newVal = pendingDiff.fields[key]?.new
    setForm((prev: any) => {
      const next = { ...prev, [key]: newVal }
      // 若采用了英文释义，自动推导中文释义
      if (key === 'definitionEn' && !next.meaning) {
        const derived = deriveMeaning(newVal)
        if (derived) next.meaning = derived
      }
      return next
    })
    if (key === 'description') setEditDesc(false)
    if (key === 'examples') setEditExamples(false)
    const remaining = { ...pendingDiff.fields }
    delete remaining[key]
    if (Object.keys(remaining).length === 0) {
      setPendingDiff(null)
      toast.success(`${pendingDiff.source}: 全部已应用`)
    } else {
      setPendingDiff({ ...pendingDiff, fields: remaining })
    }
  }

  /** 接受 diff 全部字段 */
  const acceptAll = () => {
    if (!pendingDiff) return
    const updates: Record<string, any> = {}
    for (const [key, val] of Object.entries(pendingDiff.fields)) {
      updates[key] = (val as any).new
    }
    // 若更新了英文释义，自动推导中文释义
    if (updates.definitionEn && !updates.meaning) {
      const derived = deriveMeaning(updates.definitionEn)
      if (derived) updates.meaning = derived
    }
    setForm((prev: any) => ({ ...prev, ...updates }))
    setEditDesc(false)
    setEditExamples(false)
    setPendingDiff(null)
    toast.success(`${pendingDiff.source}: 已全部应用`)
  }

  /** 丢弃 diff */
  const dismissDiff = () => setPendingDiff(null)

  const handleSave = async () => {
    if (!form.word?.trim() || !form.meaning?.trim()) return
    setSaving(true)
    try {
      if (edit) await api.updateLibraryVocabulary(form.id, form)
      else await api.createLibraryVocabulary(form)
      toast.success('已保存')
      onSaved(); onClose()
    } catch { toast.error('保存失败') }
    finally { setSaving(false) }
  }

  const handlePronunciationSync = async () => {
    const word = form.word?.trim()
    if (!word || pronunciationSyncing) return
    const request = ++pronunciationSyncRequest.current
    setPronunciationSyncing(true)
    try {
      const entry = await getDictionaryEntry(word)
      if (request !== pronunciationSyncRequest.current) return
      if (!entry?.word) { toast.info('词典未收录该词'); return }

      setDictEntry(entry)
      const fields: Record<string, string> = {}
      const missing: string[] = []
      for (const side of ['us', 'uk'] as const) {
        const pronunciation = entry.pronunciations?.find(p => p.type === side && p.isPreferred)
          ?? entry.pronunciations?.find(p => p.type === side)
        const label = side === 'us' ? '美式' : '英式'
        const ipa = pronunciation?.ipa?.trim()
        const audio = pronunciation?.audioUrl?.trim()
        if (ipa) fields[side === 'us' ? 'phoneticUs' : 'phoneticUk'] = ipa
        else missing.push(`${label}音标`)
        if (audio) fields[side === 'us' ? 'audioUsUrl' : 'audioUkUrl'] = audio
        else missing.push(`${label}音频`)
      }

      if (!Object.keys(fields).length) {
        toast.info('词典暂无可同步的音标与发音，已保留当前内容')
        return
      }
      usAudioRef.current?.pause()
      ukAudioRef.current?.pause()
      setUsAudioPlaying(false)
      setUkAudioPlaying(false)
      setForm((prev: any) => ({ ...prev, ...fields }))
      // An earlier enrichment preview must not restore stale pronunciation data.
      setPendingDiff((prev: any) => {
        if (!prev) return prev
        const remaining = { ...prev.fields }
        for (const key of Object.keys(fields)) delete remaining[key]
        return Object.keys(remaining).length ? { ...prev, fields: remaining } : null
      })
      if (missing.length) {
        toast.warning(`已同步可用内容；词典仍缺少${missing.join('、')}，对应原值已保留。请保存修改。`)
      } else {
        toast.success('已同步当前单词的音标与发音，请保存修改')
      }
    } catch (error: any) {
      if (request === pronunciationSyncRequest.current) toast.error(error?.message || '音标与发音同步失败')
    } finally {
      if (request === pronunciationSyncRequest.current) setPronunciationSyncing(false)
    }
  }

  // 统一富化：词典条目（dictionary_entry，缓存 miss 时后台自动跑流水线生成）+ AI 补全
  const handleDictionaryLookup = async ({
    source = '词典+AI',
    includeDescription = true,
    descriptionDraft = '',
  }: { source?: string; includeDescription?: boolean; descriptionDraft?: string } = {}) => {
    if (!form.word?.trim()) return
    setDictLoading(true)
    try {
      const entry = await getDictionaryEntry(form.word.trim())
      if (!entry?.word) { toast.info('词典未收录该词'); setDictLoading(false); return }

      // 音标/音频：以词典为准（isPreferred 优先）
      const us = entry.pronunciations?.find((p) => p.type === 'us' && p.isPreferred) ?? entry.pronunciations?.find((p) => p.type === 'us')
      const uk = entry.pronunciations?.find((p) => p.type === 'uk' && p.isPreferred) ?? entry.pronunciations?.find((p) => p.type === 'uk')

      // 释义（词典流水线已含中文翻译，格式：POS: definition  [中文]）
      const senses = (entry.senseClusters ?? []).flatMap((c) => c.senses)
      const defs = senses.map((s) => `${s.partOfSpeech}: ${s.definition}${s.translations?.zh ? `  [${s.translations.zh}]` : ''}`)
      const pos = entry.senseClusters?.find((c) => c.rank === 1)?.posBucket ?? senses[0]?.partOfSpeech ?? ''

      // 例句：词典中英对照例句（去重，取前 5）
      const dictExamples: any[] = []
      const seenEx = new Set<string>()
      ;(entry.senseClusters ?? []).forEach((c) =>
        c.senses.forEach((s) =>
          (s.examples ?? []).forEach((e: any) => {
            if (e.en && !seenEx.has(e.en.toLowerCase())) {
              seenEx.add(e.en.toLowerCase())
              dictExamples.push({ en: e.en, zh: e.zh ?? '', level: 'intermediate' })
            }
          }),
        ),
      )
      const examples = dictExamples.slice(0, 5)

      // AI 补全：中文释义 / 讲解 / 难度 / 例句缺口
      let aiResult: any = null
      try {
        const { aiEnrichVocabulary } = await import('../api-content-admin')
        aiResult = await aiEnrichVocabulary({
          word: form.word.trim(),
          definitions: defs,
          examples: examples.map((e: any) => ({ en: e.en })),
          phoneticUs: us?.ipa,
          phoneticUk: uk?.ipa,
          descriptionDraft: descriptionDraft || undefined,
        })
      } catch { /* AI 失败不影响词典字段 */ }

      const diffFields: Record<string, any> = {
        phoneticUs: us?.ipa,
        phoneticUk: uk?.ipa,
        audioUsUrl: us?.audioUrl,
        audioUkUrl: uk?.audioUrl,
        // 字典只提供事实依据；界面上保存的是 AI 筛选后的学习版核心义项。
        definitionEn: aiResult?.learnerDefinitions?.length ? aiResult.learnerDefinitions.join('; ') : defs.join('; '),
        partOfSpeech: aiResult?.learnerDefinitions?.[0]?.split(':')[0]?.trim() || pos,
        examples: aiResult?.generatedExamples?.length ? aiResult.generatedExamples : examples,
      }
      if (includeDescription && aiResult?.description) diffFields.description = aiResult.description
      diffFields.meaning = aiResult?.meaning || deriveMeaning(defs.join('; '))
      if (aiResult?.difficulty) diffFields.difficulty = aiResult.difficulty

      showDiff(source, diffFields)
    } catch { toast.error('词典查询失败') }
    finally { setDictLoading(false) }
  }

  // AI 补全：中文释义 / 讲解 / 难度（基于已有词典字段）
  const handleAiEnrich = async () => {
    if (!form.word?.trim()) return
    setEnriching(true)
    try {
      const { aiEnrichVocabulary } = await import('../api-content-admin')

      // Parse current definitions from the semicolon-separated string
      const defs = (form.definitionEn ?? '').split('; ').filter(Boolean)
      const exs: { en: string }[] = (form.examples ?? []).map((e: any) => ({ en: e.en }))

      if (!defs.length && !exs.length) { toast.info('请先查词典获取英文释义'); return }

      const result = await aiEnrichVocabulary({
        word: form.word.trim(),
        definitions: defs,
        examples: exs,
        phoneticUs: form.phoneticUs || undefined,
        phoneticUk: form.phoneticUk || undefined,
      })

      // Merge definition translations back (format: "POS: def  [zh]")
      const defsWithZh = defs.map((d, i) => {
        const zh = result.definitionTranslations[i] ?? ''
        return zh ? `${d}  [${zh}]` : d
      }).join('; ')

      // AI 生成的新例句（替换现有例句）
      const newExamples = result.generatedExamples?.length
        ? result.generatedExamples
        : (form.examples ?? [])

      const diffFields: Record<string, any> = {
        definitionEn: result.learnerDefinitions?.length ? result.learnerDefinitions.join('; ') : defsWithZh,
        description: result.description,
        examples: newExamples,
        meaning: result.meaning || deriveMeaning(defsWithZh),
      }
      if (result.difficulty) diffFields.difficulty = result.difficulty

      showDiff('AI 补全', diffFields)
    } catch { toast.error('AI 补全失败') }
    finally { setEnriching(false) }
  }

  // Audio playback
  const toggleAudio = async (url: string | undefined, setPlaying: (v: boolean) => void, ref: React.MutableRefObject<HTMLAudioElement | null>) => {
    if (!url) return
    setPlaying(true)
    try {
      // 如果已有缓存的 audio 且 URL 没变，直接切换播放/暂停
      if (ref.current && ref.current.src === url) {
        if (ref.current.paused) {
          await ref.current.play()
        } else {
          ref.current.pause()
          setPlaying(false)
        }
        return
      }
      // 停止旧音频
      if (ref.current) { ref.current.pause(); ref.current.src = '' }

      const audio = new Audio(url)
      audio.onended = () => setPlaying(false)
      audio.onerror = () => { setPlaying(false); toast.error('音频播放失败') }
      ref.current = audio
      await audio.play()
    } catch {
      setPlaying(false)
      toast.error('音频加载失败')
    }
  }

  // Upload audio handler
  const handleAudioUpload = async (side: 'us' | 'uk', file: File) => {
    const { createFileAssetReference, uploadFileToCosAndComplete } = await import('@/features/file-assets/api')
    try {
      const asset = await uploadFileToCosAndComplete({ file, group: 'library' })
      const url = createFileAssetReference(asset.id)
      setForm((prev: any) => ({ ...prev, [side === 'us' ? 'audioUsUrl' : 'audioUkUrl']: url }))
      toast.success(`${side === 'us' ? '美式' : '英式'}音频已上传`)
    } catch { toast.error('上传失败') }
  }

  const exs: any[] = form.examples ?? []
  const setEx = (idx: number, field: string, val: string) => {
    const arr = [...exs]; arr[idx] = { ...arr[idx], [field]: val }; setForm({ ...form, examples: arr })
  }
  const addEx = () => setForm({ ...form, examples: [...exs, { en: '', zh: '', level: 'basic' }] })
  const delEx = (idx: number) => setForm({ ...form, examples: exs.filter((_: any, i: number) => i !== idx) })
  const generatePronunciation = async (side: 'us' | 'uk') => {
    const text = form.word?.trim()
    if (!text) return
    const key = `pron-${side}`
    setTtsGenerating(key)
    try {
      const url = await generateLibraryAudio(text, side, `library_vocab_${side}`, edit?.id ?? text)
      setForm((prev: any) => ({ ...prev, [side === 'us' ? 'audioUsUrl' : 'audioUkUrl']: url }))
      toast.success(`${side === 'us' ? '美式' : '英式'}发音已生成`)
    } catch (err: any) {
      toast.error(err?.message || 'TTS 生成失败')
    } finally {
      setTtsGenerating(null)
    }
  }
  const generateExampleAudio = async (idx: number) => {
    const text = exs[idx]?.en?.trim()
    if (!text) return
    const key = `ex-${idx}`
    setTtsGenerating(key)
    try {
      const result = await api.generateLibraryVocabularyExampleAudio({
        text,
        bizId: `${edit?.id ?? form.word ?? 'new'}-${idx}`,
      })
      const arr = [...exs]
      arr[idx] = { ...arr[idx], audioUrl: result.url }
      setForm({ ...form, examples: arr })
      toast.success(`例句音频已生成（${result.provider}/${result.model}）`)
    } catch (err: any) {
      toast.error(err?.message || '例句音频生成失败')
    } finally {
      setTtsGenerating(null)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onClose}>
      <DialogContent className="max-w-6xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{edit ? `编辑词汇 (${currentIdx + 1}/${items.length})` : '新增词汇'}</DialogTitle>
          <DialogDescription>统一词典数据流：词典条目（音标/释义/例句）+ AI 补全（中文释义/讲解/难度）</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          {/* Word + Meaning */}
          <div className="flex gap-2">
            <div className="flex-1">
              <Label htmlFor="v-word">单词 *</Label>
              <Input id="v-word" value={form.word ?? ''} onChange={e => setForm({ ...form, word: e.target.value })} placeholder="dormitory" className="font-english" />
            </div>
            <div className="flex-1">
              <Label htmlFor="v-meaning">中文释义 *</Label>
              <Input id="v-meaning" value={form.meaning ?? ''} onChange={e => setForm({ ...form, meaning: e.target.value })} placeholder="宿舍" />
            </div>
          </div>

          {/* Phonetic US + Phonetic UK */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm text-muted-foreground">从词典同步当前单词的英美音标与音频，保存后生效。</p>
            <Button type="button" size="sm" variant="outline" onClick={handlePronunciationSync}
              disabled={!form.word?.trim() || pronunciationSyncing || dictLoading || enriching || !!ttsGenerating || saving}
              aria-busy={pronunciationSyncing}>
              {pronunciationSyncing ? <Loader2 data-icon="inline-start" className="animate-spin" /> : <Volume2 data-icon="inline-start" />}
              {pronunciationSyncing ? '同步中…' : '同步词典音标与发音'}
            </Button>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div><Label htmlFor="v-phus">美式音标</Label><Input id="v-phus" value={form.phoneticUs ?? ''} onChange={e => setForm({ ...form, phoneticUs: e.target.value })} placeholder="/ˈdɔːrməˌtɔri/" className="font-ipa" /></div>
            <div><Label htmlFor="v-phuk">英式音标</Label><Input id="v-phuk" value={form.phoneticUk ?? ''} onChange={e => setForm({ ...form, phoneticUk: e.target.value })} placeholder="/ˈdɔːmɪtri/" className="font-ipa" /></div>
          </div>

          {/* US Audio + UK Audio */}
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label>美式发音</Label>
              <div className="flex items-center gap-2">
                {form.audioUsUrl ? (
                  <>
                    <Button size="sm" variant="outline"
                      onClick={() => toggleAudio(form.audioUsUrl, setUsAudioPlaying, usAudioRef)}>
                      {usAudioPlaying ? <Pause className="size-3.5 mr-1" /> : <Play className="size-3.5 mr-1" />}
                      {usAudioPlaying ? '暂停' : '试听'}
                    </Button>
                    <span className="text-xs text-muted-foreground truncate flex-1">已有音频</span>
                    <Button size="sm" variant="ghost" className="text-xs" onClick={() => setForm({ ...form, audioUsUrl: '' })}>清除</Button>
                  </>
                ) : (
                  <>
                    <Button size="sm" variant="outline" disabled={!form.word?.trim() || ttsGenerating === 'pron-us'}
                      onClick={() => generatePronunciation('us')}>
                      {ttsGenerating === 'pron-us' ? <Loader2 className="size-3.5 mr-1 animate-spin" /> : <Volume2 className="size-3.5 mr-1" />}
                      生成 TTS
                    </Button>
                    <label className="cursor-pointer flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground transition-colors">
                      <Upload className="size-3.5" />
                      上传
                      <input type="file" accept="audio/mp3,audio/mpeg,.mp3" className="hidden"
                        onChange={e => { const f = e.target.files?.[0]; if (f) handleAudioUpload('us', f) }} />
                    </label>
                  </>
                )}
              </div>
            </div>
            <div className="space-y-1.5">
              <Label>英式发音</Label>
              <div className="flex items-center gap-2">
                {form.audioUkUrl ? (
                  <>
                    <Button size="sm" variant="outline"
                      onClick={() => toggleAudio(form.audioUkUrl, setUkAudioPlaying, ukAudioRef)}>
                      {ukAudioPlaying ? <Pause className="size-3.5 mr-1" /> : <Play className="size-3.5 mr-1" />}
                      {ukAudioPlaying ? '暂停' : '试听'}
                    </Button>
                    <span className="text-xs text-muted-foreground truncate flex-1">已有音频</span>
                    <Button size="sm" variant="ghost" className="text-xs" onClick={() => setForm({ ...form, audioUkUrl: '' })}>清除</Button>
                  </>
                ) : (
                  <>
                    <Button size="sm" variant="outline" disabled={!form.word?.trim() || ttsGenerating === 'pron-uk'}
                      onClick={() => generatePronunciation('uk')}>
                      {ttsGenerating === 'pron-uk' ? <Loader2 className="size-3.5 mr-1 animate-spin" /> : <Volume2 className="size-3.5 mr-1" />}
                      生成 TTS
                    </Button>
                    <label className="cursor-pointer flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground transition-colors">
                      <Upload className="size-3.5" />
                      上传
                      <input type="file" accept="audio/mp3,audio/mpeg,.mp3" className="hidden"
                        onChange={e => { const f = e.target.files?.[0]; if (f) handleAudioUpload('uk', f) }} />
                    </label>
                  </>
                )}
              </div>
            </div>
          </div>

          {/* Difficulty */}
          <div>
            <Label htmlFor="v-diff">难度</Label>
            <Select id="v-diff" value={form.difficulty ?? 'L1'} onChange={e => setForm({ ...form, difficulty: e.target.value })}>
              {DIFFICULTIES.map(d => <option key={d} value={d}>{d}</option>)}
            </Select>
          </div>

          {/* English definition — formatted display + textarea fallback */}
          <div>
            <div className="flex items-center justify-between mb-1">
              <Label htmlFor="v-defen">英文释义</Label>
              <div className="flex items-center gap-2">
                {dictEntry && (
                  <button onClick={() => setDictPreview(!dictPreview)}
                    className="text-[11px] text-muted-foreground hover:text-foreground transition-colors">
                    {dictPreview ? '编辑纯文本' : '查看词典预览'}
                  </button>
                )}
              </div>
            </div>
            {dictPreview && dictEntry ? (
              <div className="rounded-md border max-h-[60vh] overflow-y-auto">
                <DictionaryPreview entry={dictEntry} />
              </div>
            ) : form.definitionEn?.includes('; ') ? (
              (() => {
                // 解析每条释义：POS, 英文定义, 内联例句, 中文翻译
                const defs = form.definitionEn.split('; ').map((d: string) => {
                  const colonIdx = d.indexOf(': ');
                  const posRaw = colonIdx > 0 ? d.slice(0, colonIdx) : '';
                  const pos = posRaw === 'verb' ? 'v.' : posRaw === 'noun' ? 'n.' : posRaw === 'adj' ? 'adj.' : posRaw === 'adv' ? 'adv.' : posRaw;
                  const defWithZh = colonIdx > 0 ? d.slice(colonIdx + 2) : d;
                  // 提取末尾中文翻译 [...]
                  const zhMatch = defWithZh.match(/\s\s\[(.+?)\]$/);
                  const defBody = zhMatch ? defWithZh.slice(0, defWithZh.lastIndexOf('  [')).trim() : defWithZh;
                  const zh = zhMatch ? zhMatch[1] : '';
                  // 提取内联例句 (e.g. ...) 或 (eg. ...)
                  const egMatch = defBody.match(/\s\(e\.?g\.?,?\s(.+?)\)$/i);
                  const defClean = egMatch ? defBody.slice(0, defBody.lastIndexOf('(')).trim() : defBody;
                  const inlineEg = egMatch ? egMatch[1].replace(/\.$/, '') : '';
                  return { pos, def: defClean, inlineEg, zh };
                });

                // 按词性分组的中文释义摘要
                const zhByPos: Record<string, string[]> = {};
                defs.forEach(d => {
                  if (d.zh && d.pos) {
                    if (!zhByPos[d.pos]) zhByPos[d.pos] = [];
                    if (!zhByPos[d.pos].includes(d.zh)) zhByPos[d.pos].push(d.zh);
                  }
                });

                return (
                  <div className="rounded-md border bg-muted/20 p-3 max-h-[50vh] overflow-y-auto space-y-3">
                    {defs.map((d, i) => (
                      <div key={i} className="flex gap-3 items-start">
                        {d.pos && (
                          <span className="text-[11px] font-bold uppercase tracking-wide text-muted-foreground/70 bg-muted px-1.5 py-0.5 rounded min-w-[3rem] text-center shrink-0 mt-0.5">
                            {d.pos}
                          </span>
                        )}
                        <div className="min-w-0 flex-1">
                          <p className="font-english text-sm leading-relaxed">{d.def}</p>
                          {d.inlineEg && (
                            <p className="ml-0 mt-0.5 font-english text-xs italic text-muted-foreground/50">
                              <span className="text-[10px] text-muted-foreground/30 not-italic mr-1">例</span>
                              {d.inlineEg}
                            </p>
                          )}
                          {d.zh && <p className="text-sm text-primary font-medium mt-0.5">{d.zh}</p>}
                        </div>
                      </div>
                    ))}

                    {/* 中文释义摘要（按词性分组） */}
                    {Object.keys(zhByPos).length > 0 && (
                      <div className="mt-3 pt-3 border-t border-border/30">
                        <p className="text-[10px] text-muted-foreground/40 mb-1.5">中文释义摘要</p>
                        <div className="space-y-1">
                          {Object.entries(zhByPos).map(([pos, zhs]) => (
                            <div key={pos} className="flex gap-2 items-baseline text-xs">
                              <span className="text-[11px] font-bold uppercase text-muted-foreground/60 min-w-[2rem] shrink-0">{pos}</span>
                              <span className="text-muted-foreground">{zhs.join('；')}</span>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    <button
                      onClick={() => setForm((f: any) => ({ ...f, definitionEn: '' }))}
                      className="text-[10px] text-muted-foreground/40 hover:text-muted-foreground"
                    >
                      清除并手动编辑
                    </button>
                  </div>
                );
              })()
            ) : (
              <Textarea id="v-defen" value={form.definitionEn ?? ''} onChange={e => setForm({ ...form, definitionEn: e.target.value })} placeholder="A large bedroom for a number of people..." rows={2} className="font-english" />
            )}
          </div>
          <div>
            <div className="flex items-center justify-between mb-1">
              <Label htmlFor="v-desc">讲解 / 描述</Label>
              {form.description && (
                <button type="button" onClick={() => setEditDesc(!editDesc)}
                  className="text-[11px] text-muted-foreground hover:text-foreground transition-colors">
                  {editDesc ? '预览' : '编辑'}
                </button>
              )}
            </div>
            {form.description && !editDesc ? (
              <div className="rounded-md border bg-muted/20 p-3 max-h-[30vh] overflow-y-auto">
                <div className="text-sm text-muted-foreground leading-relaxed"
                  dangerouslySetInnerHTML={{ __html: renderMd(form.description) }} />
                <button type="button"
                  onClick={() => { setForm((f: any) => ({ ...f, description: '' })); setEditDesc(false) }}
                  className="text-[10px] text-muted-foreground/40 hover:text-muted-foreground mt-2"
                >清除</button>
              </div>
            ) : (
              <Textarea id="v-desc" value={form.description ?? ''}
                onChange={e => setForm({ ...form, description: e.target.value })}
                rows={6} placeholder="核心含义、用法提示、易错点、常见搭配（支持 **加粗**、`代码`）" />
            )}
          </div>

          {/* Examples */}
          <div>
            <div className="flex items-center justify-between mb-1">
              <Label>例句</Label>
              <div className="flex items-center gap-2">
                {exs.length > 0 && (
                  <button onClick={() => setEditExamples(!editExamples)}
                    className="text-[11px] text-muted-foreground hover:text-foreground transition-colors">
                    {editExamples ? '预览' : '编辑'}
                  </button>
                )}
              </div>
            </div>
            {exs.length > 0 && !editExamples ? (
              <div className="rounded-md border bg-muted/20 p-3 max-h-[40vh] overflow-y-auto space-y-2.5">
                {exs.map((ex: any, i: number) => (
                  <div key={i} className="flex gap-2 items-start">
                    <span className="text-[10px] text-muted-foreground/30 tabular-nums min-w-[1.25rem] text-right pt-0.5 select-none">{i + 1}</span>
                    <div className="min-w-0">
                      <p className="text-sm text-muted-foreground/80 italic leading-relaxed">{ex.en || '(空)'}</p>
                      {ex.zh && <p className="text-xs text-muted-foreground/60 mt-0.5">{ex.zh}</p>}
                    </div>
                    {ex.audioUrl && (
                      <Button size="icon" variant="ghost" className="size-7 shrink-0" title="试听例句"
                        onClick={() => playAudioUrl(ex.audioUrl)}>
                        <Play className="size-3.5" />
                      </Button>
                    )}
                    <Button size="icon" variant="ghost" className="size-7 shrink-0" title="使用当前 TTS 生成例句音频"
                      disabled={!ex.en?.trim() || ttsGenerating === `ex-${i}`}
                      onClick={() => generateExampleAudio(i)}>
                      {ttsGenerating === `ex-${i}` ? <Loader2 className="size-3.5 animate-spin" /> : <Volume2 className="size-3.5" />}
                    </Button>
                    <Badge variant="outline" className="text-[10px] px-1.5 py-0 h-5 text-muted-foreground/50 flex-shrink-0 ml-auto">
                      {ex.level === 'basic' ? '基础' : ex.level === 'advanced' ? '高级' : '中级'}
                    </Badge>
                  </div>
                ))}
              </div>
            ) : (
              <div className="space-y-2 mt-1">
                {exs.map((ex: any, i: number) => (
                  <div key={i} className="flex gap-2 items-start">
                    <div className="flex-1 space-y-1">
                      <Input value={ex.en ?? ''} onChange={e => setEx(i, 'en', e.target.value)} placeholder={`英文例句 ${i + 1}`} className="text-sm" />
                      <Input value={ex.zh ?? ''} onChange={e => setEx(i, 'zh', e.target.value)} placeholder="中文翻译" className="text-sm" />
                    </div>
                    <Select value={ex.level ?? 'basic'} onChange={e => setEx(i, 'level', e.target.value)} className="w-24 text-xs">
                      <option value="basic">基础</option><option value="intermediate">中级</option><option value="advanced">高级</option>
                    </Select>
                    {ex.audioUrl && (
                      <Button size="icon" variant="ghost" className="size-8 flex-shrink-0" title="试听例句"
                        onClick={() => playAudioUrl(ex.audioUrl)}>
                        <Play className="size-3" />
                      </Button>
                    )}
                    <Button size="icon" variant="ghost" className="size-8 flex-shrink-0" title="使用当前 TTS 生成例句音频"
                      disabled={!ex.en?.trim() || ttsGenerating === `ex-${i}`}
                      onClick={() => generateExampleAudio(i)}>
                      {ttsGenerating === `ex-${i}` ? <Loader2 className="size-3 animate-spin" /> : <Volume2 className="size-3" />}
                    </Button>
                    <Button size="icon" variant="ghost" className="size-8 text-destructive flex-shrink-0" onClick={() => delEx(i)}><Trash2 className="size-3" /></Button>
                  </div>
                ))}
                <Button variant="outline" size="sm" onClick={addEx}><Plus className="mr-1 size-3" />添加例句</Button>
              </div>
            )}
          </div>

          {/* Diff Panel — 查询结果对比 */}
          {pendingDiff && (
            <div className="rounded-lg border border-amber-500/30 bg-amber-500/5 p-3 space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-sm font-medium text-amber-600">{pendingDiff.source} 返回了 {Object.keys(pendingDiff.fields).length} 项更新</span>
                <div className="flex gap-1">
                  <Button size="sm" variant="outline" className="text-xs h-7" onClick={acceptAll}>全部应用</Button>
                  <Button size="sm" variant="ghost" className="text-xs h-7 text-muted-foreground" onClick={dismissDiff}>忽略</Button>
                </div>
              </div>
              {Object.entries(pendingDiff.fields).map(([key, val]: [string, any]) => {
                const label: Record<string, string> = {
                  meaning: '中文释义', phoneticUs: '美式音标', phoneticUk: '英式音标', difficulty: '难度',
                  audioUsUrl: '美式音频', audioUkUrl: '英式音频',
                  definitionEn: '英文释义', partOfSpeech: '词性', description: '讲解', examples: '例句',
                }
                const fmtDefs = (v: any) => {
                  if (Array.isArray(v)) return `${v.length} 条`
                  if (typeof v === 'string' && v.includes('; ')) return `${v.split('; ').length} 条释义`
                  return (v || '(空)')
                }
                const oldDisplay = key === 'description' ? (val.old || '(空)') : fmtDefs(val.old)
                const newDisplay = key === 'description' ? (val.new || '(空)') : fmtDefs(val.new)
                const preview = (value: unknown) => {
                  const text = typeof value === 'string' ? value : String(value ?? '')
                  const limit = key === 'description' ? 180 : 40
                  return text.length > limit ? `${text.slice(0, limit)}…` : text
                }
                return (
                  <div key={key} className="flex items-start gap-2 text-xs">
                    <span className="w-20 text-muted-foreground flex-shrink-0 pt-0.5">{label[key] || key}</span>
                    <span className={`flex-1 text-muted-foreground/60 line-through ${key === 'description' ? 'line-clamp-4 whitespace-pre-line' : 'truncate'}`}>{preview(oldDisplay)}</span>
                    <span className="text-amber-600 mx-1 pt-0.5">→</span>
                    <span className={`flex-1 font-medium ${key === 'description' ? 'line-clamp-4 whitespace-pre-line' : 'truncate'}`}>{preview(newDisplay)}</span>
                    <Button size="sm" variant="outline" className="text-xs h-6 flex-shrink-0" onClick={() => acceptField(key)}>采用</Button>
                  </div>
                )
              })}
            </div>
          )}

          {/* Bottom bar: prev/next + step buttons + save */}
          <div className="flex items-center justify-between pt-2 border-t border-border/40 mt-2">
            {/* Left: prev/next navigation */}
            <div className="flex items-center gap-1">
              <Button variant="ghost" size="sm" disabled={!edit || items.length <= 1}
                onClick={() => navigate(-1)}>
                <ChevronLeft className="size-4" />
              </Button>
              <span className="text-xs text-muted-foreground min-w-[60px] text-center">
                {items.length ? `${currentIdx + 1} / ${items.length}` : '-'}
              </span>
              <Button variant="ghost" size="sm" disabled={!edit || items.length <= 1}
                onClick={() => navigate(1)}>
                <ChevronRight className="size-4" />
              </Button>
              {/* 富化按钮：词典+AI 一键，AI 补全 */}
              <Button variant="outline" size="sm" onClick={() => handleDictionaryLookup()}
                disabled={dictLoading || pronunciationSyncing || !form.word?.trim()}>
                {dictLoading ? <Loader2 className="mr-1 size-3.5 animate-spin" /> : <Globe className="mr-1 size-3.5" />}
                {dictLoading ? '处理中...' : '词典+AI 富化'}
              </Button>
              <Button variant="outline" size="sm"
                disabled={enriching || pronunciationSyncing || !form.word?.trim() || !form.definitionEn?.trim()}
                onClick={handleAiEnrich}>
                {enriching ? <Loader2 className="mr-1 size-3.5 animate-spin" /> : <Sparkles className="mr-1 size-3.5" />}
                AI 补全
              </Button>
              <Button variant="outline" size="sm"
                title="重新生成学习版释义、例句和讲解。确认差异后才会写入。"
                disabled={dictLoading || pronunciationSyncing || !form.word?.trim()}
                onClick={() => handleDictionaryLookup({
                  source: '重生成学习版预览',
                  includeDescription: true,
                  descriptionDraft: form.description ?? '',
                })}>
                {dictLoading ? <Loader2 className="mr-1 size-3.5 animate-spin" /> : <RefreshCw className="mr-1 size-3.5" />}
                重生成学习版
              </Button>
            </div>
            {/* Right: cancel + save */}
            <div className="flex gap-2">
              <Button variant="outline" onClick={onClose}>取消</Button>
              <Button onClick={handleSave} disabled={saving || pronunciationSyncing}>{edit ? '保存' : '创建'}</Button>
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}

// ═══════════════════════════════════════════════════════════════
// Chunk Dialog
// ═══════════════════════════════════════════════════════════════

function ChunkDialog({ open, onClose, edit, onSaved }: {
  open: boolean; onClose: () => void; edit: api.ChunkFull | null; onSaved: () => void
}) {
  const [form, setForm] = useState<any>({})
  const [saving, setSaving] = useState(false)
  const [editDesc, setEditDesc] = useState(false)
  const [editExamples, setEditExamples] = useState(false)
  const [enriching, setEnriching] = useState(false)
  const [pendingDiff, setPendingDiff] = useState<any>(null)
  const [ttsGenerating, setTtsGenerating] = useState<string | null>(null)
  const [categories, setCategories] = useState<string[]>([])

  useEffect(() => {
    if (edit) {
      setForm(edit)
      setEditDesc(false)
      setEditExamples(false)
      setPendingDiff(null)
    } else {
      setForm({ text: '', meaning: '', difficulty: 'L2', category: '', examples: [] })
      setEditDesc(false)
      setEditExamples(false)
      setPendingDiff(null)
    }
  }, [edit, open])

  // 加载已有分类列表
  useEffect(() => {
    if (!open) return
    api.listChunkCategories().then(setCategories).catch(() => {})
  }, [open])

  const handleSave = async () => {
    if (!form.text?.trim() || !form.meaning?.trim()) return
    setSaving(true)
    try {
      if (edit) await api.updateLibraryChunk(edit.id, form)
      else await api.createLibraryChunk(form)
      toast.success('已保存')
      onSaved(); onClose()
    } catch { toast.error('保存失败') }
    finally { setSaving(false) }
  }

  const showEnrichmentDiff = (newFields: Record<string, any>) => {
    const fields: Record<string, { old: any; new: any }> = {}
    for (const [key, next] of Object.entries(newFields)) {
      const current = form[key]
      if (next === '' || next === null || next === undefined || next === current) continue
      if (Array.isArray(next) && (!next.length || JSON.stringify(next) === JSON.stringify(current))) continue
      fields[key] = { old: current, new: next }
    }
    if (!Object.keys(fields).length) {
      toast.info('AI 富化没有返回可应用的更新')
      return
    }
    setPendingDiff({ source: 'AI 富化', fields })
  }

  const acceptEnrichmentField = (key: string) => {
    if (!pendingDiff) return
    setForm((prev: any) => ({ ...prev, [key]: pendingDiff.fields[key].new }))
    const fields = { ...pendingDiff.fields }
    delete fields[key]
    if (Object.keys(fields).length) setPendingDiff({ ...pendingDiff, fields })
    else {
      setPendingDiff(null)
      toast.success('AI 富化：已全部应用')
    }
  }

  const acceptAllEnrichment = () => {
    if (!pendingDiff) return
    const updates = Object.fromEntries(Object.entries(pendingDiff.fields).map(([key, value]: [string, any]) => [key, value.new]))
    setForm((prev: any) => ({ ...prev, ...updates }))
    setPendingDiff(null)
    toast.success('AI 富化：已全部应用')
  }

  // AI 富化句块：先展示中文释义、讲解、例句的差异，由管理员选择应用。
  const handleAiEnrich = async () => {
    if (!form.text?.trim()) return
    setEnriching(true)
    try {
      const { aiEnrichChunk } = await import('../api-content-admin')
      const result = await aiEnrichChunk({
        text: form.text.trim(),
        meaning: form.meaning ?? '',
      })
      showEnrichmentDiff({
        meaning: result.meaning?.trim(),
        description: result.description,
        examples: result.examples,
      })
    } catch { toast.error('AI 生成失败') }
    finally { setEnriching(false) }
  }

  const exs: any[] = form.examples ?? []
  const setEx = (idx: number, field: string, val: string) => {
    const arr = [...exs]
    arr[idx] = { ...arr[idx], [field]: val }
    setForm({ ...form, examples: arr })
  }
  const addEx = () => setForm({ ...form, examples: [...exs, { en: '', zh: '', level: 'basic' }] })
  const delEx = (idx: number) => setForm({ ...form, examples: exs.filter((_: any, i: number) => i !== idx) })
  const generateChunkAudio = async () => {
    const text = form.text?.trim()
    if (!text) return
    setTtsGenerating('chunk')
    try {
      const url = await generateLibraryAudio(text, 'neutral', 'library_chunk', edit?.id ?? text)
      setForm((prev: any) => ({ ...prev, audioUrl: url }))
      toast.success('句块音频已生成')
    } catch (err: any) {
      toast.error(err?.message || 'TTS 生成失败')
    } finally {
      setTtsGenerating(null)
    }
  }
  const generateExampleAudio = async (idx: number) => {
    const text = exs[idx]?.en?.trim()
    if (!text) return
    const key = `ex-${idx}`
    setTtsGenerating(key)
    try {
      const url = await generateLibraryAudio(text, 'neutral', 'library_chunk_example', `${edit?.id ?? form.text ?? 'new'}-${idx}`)
      const arr = [...exs]
      arr[idx] = { ...arr[idx], audioUrl: url }
      setForm({ ...form, examples: arr })
      toast.success('例句音频已生成')
    } catch (err: any) {
      toast.error(err?.message || 'TTS 生成失败')
    } finally {
      setTtsGenerating(null)
    }
  }

  // 从句块文本中提取单词（用于关联词汇展示）
  const chunkWords = (form.text ?? '')
    .toLowerCase()
    .split(/[^a-zA-Z'-]+/)
    .filter((w: string) => w.length > 1)
    .filter((w: string, i: number, arr: string[]) => arr.indexOf(w) === i)

  return (
    <Dialog open={open} onOpenChange={onClose}>
      <DialogContent className="max-w-6xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{edit ? '编辑句块' : '新增句块'}</DialogTitle>
          <DialogDescription>句块是可迁移的表达单元，如 "I'm here to check in"</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          {/* Row 1: Text + Meaning */}
          <div className="flex gap-2">
            <div className="flex-1">
              <Label htmlFor="c-text">句块 *</Label>
              <Input id="c-text" value={form.text ?? ''} onChange={e => setForm({ ...form, text: e.target.value })} placeholder="I'm here to check in" />
            </div>
            <div className="flex-1">
              <div className="mb-1 flex items-center justify-between gap-2">
                <Label htmlFor="c-meaning">中文释义 *</Label>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-6 px-1.5 text-[11px] text-muted-foreground hover:text-foreground"
                  disabled={enriching || !form.text?.trim()}
                  onClick={handleAiEnrich}
                >
                  {enriching ? <Loader2 className="mr-1 size-3 animate-spin" /> : <Sparkles className="mr-1 size-3" />}
                  AI 富化
                </Button>
              </div>
              <Input id="c-meaning" value={form.meaning ?? ''} onChange={e => setForm({ ...form, meaning: e.target.value })} placeholder="我来办理入住" />
            </div>
          </div>

          <div className="rounded-md border bg-muted/20 px-3 py-2">
            <div className="flex flex-wrap items-center gap-2">
              <Label className="mr-1 text-xs text-muted-foreground">句块音频</Label>
              <Button size="sm" variant="outline" disabled={!form.text?.trim() || ttsGenerating === 'chunk'}
                onClick={generateChunkAudio}>
                {ttsGenerating === 'chunk' ? <Loader2 className="mr-1 size-3.5 animate-spin" /> : <Volume2 className="mr-1 size-3.5" />}
                生成 TTS
              </Button>
              {form.audioUrl && (
                <>
                  <Button size="sm" variant="outline" onClick={() => playAudioUrl(form.audioUrl)}>
                    <Play className="mr-1 size-3.5" />试听
                  </Button>
                  <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">已生成</span>
                  <Button size="sm" variant="ghost" className="text-xs" onClick={() => setForm({ ...form, audioUrl: '' })}>清除</Button>
                </>
              )}
            </div>
          </div>

          {/* Row 2: Category + Difficulty */}
          <div className="grid grid-cols-3 gap-3">
            <div>
              <Label htmlFor="c-cat">分类</Label>
              <Select id="c-cat" value={form.category ?? ''} onChange={e => setForm({ ...form, category: e.target.value })}>
                <option value="">选择分类...</option>
                {categories.map(c => <option key={c} value={c}>{c}</option>)}
                {form.category && !categories.includes(form.category) && (
                  <option value={form.category}>{form.category} (当前)</option>
                )}
              </Select>
            </div>
            <div>
              <Label htmlFor="c-diff">难度</Label>
              <Select id="c-diff" value={form.difficulty ?? 'L2'} onChange={e => setForm({ ...form, difficulty: e.target.value })}>
                {DIFFICULTIES.map(d => <option key={d} value={d}>{d}</option>)}
              </Select>
            </div>
          </div>

          {/* 关联词汇 */}
          {chunkWords.length > 0 && (
            <div>
              <Label>关联词汇</Label>
              <p className="text-[11px] text-muted-foreground/50 mb-1.5">从句块中提取的词汇（可用于查找和关联词典条目）</p>
              <div className="flex flex-wrap gap-1">
                {chunkWords.map((w: string) => (
                  <Badge key={w} variant="secondary" className="text-[11px] px-1.5 py-0 h-5 font-normal text-muted-foreground/70">
                    {w}
                  </Badge>
                ))}
              </div>
            </div>
          )}

          {/* Description — Markdown 预览 + 编辑切换 */}
          <div>
            <div className="flex items-center justify-between mb-1">
              <Label htmlFor="c-desc">讲解 / 描述</Label>
              <div className="flex items-center gap-2">
                <Button variant="ghost" size="sm" className="text-[11px] h-6 text-muted-foreground hover:text-foreground"
                  disabled={enriching || !form.text?.trim()}
                  onClick={handleAiEnrich}>
                  {enriching ? <Loader2 className="mr-1 size-3 animate-spin" /> : <Sparkles className="mr-1 size-3" />}
                  AI 富化
                </Button>
                {form.description && (
                  <button onClick={() => setEditDesc(!editDesc)}
                    className="text-[11px] text-muted-foreground hover:text-foreground transition-colors">
                    {editDesc ? '预览' : '编辑'}
                  </button>
                )}
              </div>
            </div>
            {form.description && !editDesc ? (
              <div className="rounded-md border bg-muted/20 p-3 max-h-[30vh] overflow-y-auto">
                <div className="text-sm text-muted-foreground leading-relaxed"
                  dangerouslySetInnerHTML={{ __html: renderMd(form.description) }} />
                <button
                  onClick={() => setForm((f: any) => ({ ...f, description: '' }))}
                  className="text-[10px] text-muted-foreground/40 hover:text-muted-foreground mt-2"
                >清除</button>
              </div>
            ) : (
              <Textarea id="c-desc" value={form.description ?? ''}
                onChange={e => setForm({ ...form, description: e.target.value })}
                rows={3} placeholder="用法搭配说明（支持 **加粗**、`代码`、- 列表）" />
            )}
          </div>

          {/* Examples — 预览 + 编辑切换 */}
          <div>
            <div className="flex items-center justify-between mb-1">
              <Label>例句</Label>
              <div className="flex items-center gap-2">
                {exs.length > 0 && (
                  <button onClick={() => setEditExamples(!editExamples)}
                    className="text-[11px] text-muted-foreground hover:text-foreground transition-colors">
                    {editExamples ? '预览' : '编辑'}
                  </button>
                )}
              </div>
            </div>
            {exs.length > 0 && !editExamples ? (
              <div className="rounded-md border bg-muted/20 p-3 max-h-[40vh] overflow-y-auto space-y-2.5">
                {exs.map((ex: any, i: number) => (
                  <div key={i} className="flex gap-2 items-start">
                    <span className="text-[10px] text-muted-foreground/30 tabular-nums min-w-[1.25rem] text-right pt-0.5 select-none">{i + 1}</span>
                    <div className="min-w-0">
                      <p className="text-sm text-muted-foreground/80 italic leading-relaxed">{ex.en || '(空)'}</p>
                      {ex.zh && <p className="text-xs text-muted-foreground/60 mt-0.5">{ex.zh}</p>}
                    </div>
                    {ex.audioUrl && (
                      <Button size="icon" variant="ghost" className="size-7 shrink-0" title="试听例句"
                        onClick={() => playAudioUrl(ex.audioUrl)}>
                        <Play className="size-3.5" />
                      </Button>
                    )}
                    <Button size="icon" variant="ghost" className="size-7 shrink-0" title="生成例句 TTS"
                      disabled={!ex.en?.trim() || ttsGenerating === `ex-${i}`}
                      onClick={() => generateExampleAudio(i)}>
                      {ttsGenerating === `ex-${i}` ? <Loader2 className="size-3.5 animate-spin" /> : <Volume2 className="size-3.5" />}
                    </Button>
                    <Badge variant="outline" className="text-[10px] px-1.5 py-0 h-5 text-muted-foreground/50 flex-shrink-0 ml-auto">
                      {ex.level === 'basic' ? '基础' : ex.level === 'advanced' ? '高级' : '中级'}
                    </Badge>
                  </div>
                ))}
              </div>
            ) : (
              <div className="space-y-2 mt-1">
                {exs.map((ex: any, i: number) => (
                  <div key={i} className="flex gap-2 items-start">
                    <div className="flex-1 space-y-1">
                      <Input value={ex.en ?? ''} onChange={e => setEx(i, 'en', e.target.value)} placeholder={`英文例句 ${i + 1}`} className="text-sm" />
                      <Input value={ex.zh ?? ''} onChange={e => setEx(i, 'zh', e.target.value)} placeholder="中文翻译" className="text-sm" />
                    </div>
                    <Select value={ex.level ?? 'basic'} onChange={e => setEx(i, 'level', e.target.value)} className="w-24 text-xs">
                      <option value="basic">基础</option><option value="intermediate">中级</option><option value="advanced">高级</option>
                    </Select>
                    {ex.audioUrl && (
                      <Button size="icon" variant="ghost" className="size-8 flex-shrink-0" title="试听例句"
                        onClick={() => playAudioUrl(ex.audioUrl)}>
                        <Play className="size-3" />
                      </Button>
                    )}
                    <Button size="icon" variant="ghost" className="size-8 flex-shrink-0" title="生成例句 TTS"
                      disabled={!ex.en?.trim() || ttsGenerating === `ex-${i}`}
                      onClick={() => generateExampleAudio(i)}>
                      {ttsGenerating === `ex-${i}` ? <Loader2 className="size-3 animate-spin" /> : <Volume2 className="size-3" />}
                    </Button>
                    <Button size="icon" variant="ghost" className="size-8 text-destructive flex-shrink-0" onClick={() => delEx(i)}><Trash2 className="size-3" /></Button>
                  </div>
                ))}
                <Button variant="outline" size="sm" onClick={addEx}><Plus className="mr-1 size-3" />添加例句</Button>
              </div>
            )}
          </div>

          {pendingDiff && (
            <div className="rounded-lg border border-amber-500/30 bg-amber-500/5 p-3 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-medium text-amber-600">AI 富化返回了 {Object.keys(pendingDiff.fields).length} 项更新</span>
                <div className="flex gap-1">
                  <Button size="sm" variant="outline" className="h-7 text-xs" onClick={acceptAllEnrichment}>全部应用</Button>
                  <Button size="sm" variant="ghost" className="h-7 text-xs text-muted-foreground" onClick={() => setPendingDiff(null)}>忽略</Button>
                </div>
              </div>
              {Object.entries(pendingDiff.fields).map(([key, value]: [string, any]) => {
                const label: Record<string, string> = { meaning: '中文释义', description: '讲解', examples: '例句' }
                const display = (item: any) => Array.isArray(item) ? `${item.length} 条` : (item || '（空）')
                return (
                  <div key={key} className="flex items-center gap-2 text-xs">
                    <span className="w-16 shrink-0 text-muted-foreground">{label[key] || key}</span>
                    <span className="min-w-0 flex-1 truncate text-muted-foreground/60 line-through">{String(display(value.old)).slice(0, 48)}</span>
                    <span className="text-amber-600">→</span>
                    <span className="min-w-0 flex-1 truncate font-medium">{String(display(value.new)).slice(0, 48)}</span>
                    <Button size="sm" variant="outline" className="h-6 shrink-0 text-xs" onClick={() => acceptEnrichmentField(key)}>采用</Button>
                  </div>
                )
              })}
            </div>
          )}

          {/* Bottom bar */}
          <div className="flex justify-end gap-2 pt-2 border-t border-border/40">
            <Button variant="outline" onClick={onClose}>取消</Button>
            <Button onClick={handleSave} disabled={saving}>{edit ? '保存' : '创建'}</Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}

// ═══════════════════════════════════════════════════════════════
// Pattern Dialog
// ═══════════════════════════════════════════════════════════════

function PatternDialog({ open, onClose, edit, onSaved }: {
  open: boolean; onClose: () => void; edit: api.SentencePatternFull | null; onSaved: () => void
}) {
  const [form, setForm] = useState<any>({})
  const [saving, setSaving] = useState(false)
  const [enriching, setEnriching] = useState(false)
  const [editDesc, setEditDesc] = useState(false)
  const [editExamples, setEditExamples] = useState(false)
  const [pendingDiff, setPendingDiff] = useState<any>(null)
  const [ttsGenerating, setTtsGenerating] = useState<string | null>(null)
  const [categories, setCategories] = useState<string[]>([])

  useEffect(() => {
    if (edit) {
      setForm(edit)
      setEditDesc(false)
      setEditExamples(false)
      setPendingDiff(null)
    } else {
      setForm({ pattern: '', meaning: '', difficulty: 'L2', category: '', examples: [] })
      setEditDesc(false)
      setEditExamples(false)
      setPendingDiff(null)
    }
  }, [edit, open])

  // 加载已有分类列表
  useEffect(() => {
    if (!open) return
    api.listPatternCategories().then(setCategories).catch(() => {})
  }, [open])

  const handleSave = async () => {
    if (!form.pattern?.trim()) return
    setSaving(true)
    try {
      if (edit) await api.updateLibraryPattern(edit.id, form)
      else await api.createLibraryPattern(form)
      toast.success('已保存')
      onSaved(); onClose()
    } catch { toast.error('保存失败') }
    finally { setSaving(false) }
  }

  const showEnrichmentDiff = (newFields: Record<string, any>) => {
    const fields: Record<string, { old: any; new: any }> = {}
    for (const [key, next] of Object.entries(newFields)) {
      const current = form[key]
      if (next === '' || next === null || next === undefined || next === current) continue
      if (Array.isArray(next) && (!next.length || JSON.stringify(next) === JSON.stringify(current))) continue
      fields[key] = { old: current, new: next }
    }
    if (!Object.keys(fields).length) {
      toast.info('AI 生成没有返回可应用的更新')
      return
    }
    setPendingDiff({ source: 'AI 生成', fields })
  }

  const acceptEnrichmentField = (key: string) => {
    if (!pendingDiff) return
    setForm((prev: any) => ({ ...prev, [key]: pendingDiff.fields[key].new }))
    if (key === 'description') setEditDesc(false)
    if (key === 'examples') setEditExamples(false)

    const fields = { ...pendingDiff.fields }
    delete fields[key]
    if (Object.keys(fields).length) setPendingDiff({ ...pendingDiff, fields })
    else {
      setPendingDiff(null)
      toast.success('AI 生成：已全部应用')
    }
  }

  const acceptAllEnrichment = () => {
    if (!pendingDiff) return
    const updates = Object.fromEntries(
      Object.entries(pendingDiff.fields).map(([key, value]: [string, any]) => [key, value.new]),
    )
    setForm((prev: any) => ({ ...prev, ...updates }))
    setEditDesc(false)
    setEditExamples(false)
    setPendingDiff(null)
    toast.success('AI 生成：已全部应用')
  }

  // AI 生成释义、例句和讲解，先展示差异，由管理员确认后再应用。
  const handleAiGenerate = async () => {
    if (!form.pattern?.trim()) return
    setEnriching(true)
    try {
      const { aiEnrichPattern } = await import('../api-content-admin')
      const result = await aiEnrichPattern({
        pattern: form.pattern.trim(),
        meaning: form.meaning ?? '',
      })
      showEnrichmentDiff({
        meaning: result.meaning?.trim(),
        description: result.description,
        examples: result.examples,
      })
    } catch { toast.error('AI 生成失败') }
    finally { setEnriching(false) }
  }

  const exs: any[] = form.examples ?? []
  const setEx = (idx: number, field: string, val: string) => {
    const arr = [...exs]; arr[idx] = { ...arr[idx], [field]: val }; setForm({ ...form, examples: arr })
  }
  const addEx = () => setForm({ ...form, examples: [...exs, { en: '', zh: '', level: 'basic' }] })
  const delEx = (idx: number) => setForm({ ...form, examples: exs.filter((_: any, i: number) => i !== idx) })
  const generateExampleAudio = async (idx: number) => {
    const text = exs[idx]?.en?.trim()
    if (!text) return
    const key = `ex-${idx}`
    setTtsGenerating(key)
    try {
      const url = await generateLibraryAudio(text, 'neutral', 'library_pattern_example', `${edit?.id ?? form.pattern ?? 'new'}-${idx}`)
      const arr = [...exs]
      arr[idx] = { ...arr[idx], audioUrl: url }
      setForm({ ...form, examples: arr })
      toast.success('例句音频已生成')
    } catch (err: any) {
      toast.error(err?.message || 'TTS 生成失败')
    } finally {
      setTtsGenerating(null)
    }
  }

  // 从句式中提取关键词（用于关联词汇展示）
  const patternWords = (form.pattern ?? '')
    .replace(/__/g, '')
    .toLowerCase()
    .split(/[^a-zA-Z'-]+/)
    .filter((w: string) => w.length > 1)
    .filter((w: string, i: number, arr: string[]) => arr.indexOf(w) === i)

  return (
    <Dialog open={open} onOpenChange={onClose}>
      <DialogContent className="w-[calc(100vw-2rem)] max-w-6xl min-w-0 max-h-[90vh] overflow-x-hidden overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{edit ? '编辑句式' : '新增句式'}</DialogTitle>
          <DialogDescription>句式如 "__ is the __ I have ever __"，用 __ 表示可替换槽位</DialogDescription>
        </DialogHeader>
        <div className="min-w-0 space-y-4">
          {/* Row 1: Pattern + Meaning */}
          <div className="flex min-w-0 gap-2">
            <div className="min-w-0 flex-1">
              <Label htmlFor="p-pattern">句式 *</Label>
              <Input id="p-pattern" value={form.pattern ?? ''} onChange={e => setForm({ ...form, pattern: e.target.value })} placeholder="__ is the __ I have ever __" className="font-mono" />
            </div>
            <div className="min-w-0 flex-1">
              <Label htmlFor="p-meaning">释义</Label>
              <Input id="p-meaning" value={form.meaning ?? ''} onChange={e => setForm({ ...form, meaning: e.target.value })} placeholder="这是我__过的最__的__" />
            </div>
          </div>

          {/* Row 2: Category + Difficulty */}
          <div className="grid grid-cols-3 gap-3">
            <div>
              <Label htmlFor="p-cat">分类</Label>
              <Select id="p-cat" value={form.category ?? ''} onChange={e => setForm({ ...form, category: e.target.value })}>
                <option value="">选择分类...</option>
                {categories.map(c => <option key={c} value={c}>{c}</option>)}
                {form.category && !categories.includes(form.category) && (
                  <option value={form.category}>{form.category} (当前)</option>
                )}
              </Select>
            </div>
            <div>
              <Label htmlFor="p-diff">难度</Label>
              <Select id="p-diff" value={form.difficulty ?? 'L2'} onChange={e => setForm({ ...form, difficulty: e.target.value })}>
                {DIFFICULTIES.map(d => <option key={d} value={d}>{d}</option>)}
              </Select>
            </div>
          </div>

          {/* 关联词汇 */}
          {patternWords.length > 0 && (
            <div>
              <Label>关联词汇</Label>
              <p className="text-[11px] text-muted-foreground/50 mb-1.5">从句式中提取的词汇（去掉 __ 槽位后）</p>
              <div className="flex flex-wrap gap-1">
                {patternWords.map((w: string) => (
                  <Badge key={w} variant="secondary" className="text-[11px] px-1.5 py-0 h-5 font-normal text-muted-foreground/70">
                    {w}
                  </Badge>
                ))}
              </div>
            </div>
          )}

          {/* Description — Markdown 预览 + 编辑切换 */}
          <div>
            <div className="flex items-center justify-between mb-1">
              <Label htmlFor="p-desc">讲解 / 描述</Label>
              <div className="flex items-center gap-2">
                <Button variant="ghost" size="sm" className="text-[11px] h-6 text-muted-foreground hover:text-foreground"
                  disabled={enriching || !form.pattern?.trim()}
                  onClick={handleAiGenerate}>
                  {enriching ? <Loader2 className="mr-1 size-3 animate-spin" /> : <Sparkles className="mr-1 size-3" />}
                  AI 生成
                </Button>
                {form.description && (
                  <button onClick={() => setEditDesc(!editDesc)}
                    className="text-[11px] text-muted-foreground hover:text-foreground transition-colors">
                    {editDesc ? '预览' : '编辑'}
                  </button>
                )}
              </div>
            </div>
            {form.description && !editDesc ? (
              <div className="rounded-md border bg-muted/20 p-3 max-h-[30vh] overflow-y-auto">
                <div className="text-sm text-muted-foreground leading-relaxed"
                  dangerouslySetInnerHTML={{ __html: renderMd(form.description) }} />
                <button
                  onClick={() => setForm((f: any) => ({ ...f, description: '' }))}
                  className="text-[10px] text-muted-foreground/40 hover:text-muted-foreground mt-2"
                >清除</button>
              </div>
            ) : (
              <Textarea id="p-desc" value={form.description ?? ''}
                onChange={e => setForm({ ...form, description: e.target.value })}
                rows={3} placeholder="句式适用场景、语气、易错点（支持 **加粗**、`代码`、- 列表）" />
            )}
          </div>

          {/* Examples — 预览 + 编辑切换 */}
          <div>
            <div className="flex items-center justify-between mb-1">
              <Label>完整例句</Label>
              <div className="flex items-center gap-2">
                {exs.length > 0 && (
                  <button onClick={() => setEditExamples(!editExamples)}
                    className="text-[11px] text-muted-foreground hover:text-foreground transition-colors">
                    {editExamples ? '预览' : '编辑'}
                  </button>
                )}
              </div>
            </div>
            {exs.length > 0 && !editExamples ? (
              <div className="rounded-md border bg-muted/20 p-3 max-h-[40vh] overflow-y-auto space-y-2.5">
                {exs.map((ex: any, i: number) => (
                  <div key={i} className="flex gap-2 items-start">
                    <span className="text-[10px] text-muted-foreground/30 tabular-nums min-w-[1.25rem] text-right pt-0.5 select-none">{i + 1}</span>
                    <div className="min-w-0">
                      <p className="text-sm text-muted-foreground/80 italic leading-relaxed">{ex.en || '(空)'}</p>
                      {ex.zh && <p className="text-xs text-muted-foreground/60 mt-0.5">{ex.zh}</p>}
                    </div>
                    {ex.audioUrl && (
                      <Button size="icon" variant="ghost" className="size-7 shrink-0" title="试听例句"
                        onClick={() => playAudioUrl(ex.audioUrl)}>
                        <Play className="size-3.5" />
                      </Button>
                    )}
                    <Button size="icon" variant="ghost" className="size-7 shrink-0" title="生成例句 TTS"
                      disabled={!ex.en?.trim() || ttsGenerating === `ex-${i}`}
                      onClick={() => generateExampleAudio(i)}>
                      {ttsGenerating === `ex-${i}` ? <Loader2 className="size-3.5 animate-spin" /> : <Volume2 className="size-3.5" />}
                    </Button>
                    <Badge variant="outline" className="text-[10px] px-1.5 py-0 h-5 text-muted-foreground/50 flex-shrink-0 ml-auto">
                      {ex.level === 'basic' ? '基础' : ex.level === 'advanced' ? '高级' : '中级'}
                    </Badge>
                  </div>
                ))}
              </div>
            ) : (
              <div className="space-y-2 mt-1">
                {exs.map((ex: any, i: number) => (
                  <div key={i} className="flex gap-2 items-start">
                    <div className="flex-1 space-y-1">
                      <Input value={ex.en ?? ''} onChange={e => setEx(i, 'en', e.target.value)} placeholder={`例句 ${i + 1}`} className="text-sm" />
                      <Input value={ex.zh ?? ''} onChange={e => setEx(i, 'zh', e.target.value)} placeholder="中文翻译" className="text-sm" />
                    </div>
                    <Select value={ex.level ?? 'basic'} onChange={e => setEx(i, 'level', e.target.value)} className="w-24 text-xs">
                      <option value="basic">基础</option><option value="intermediate">中级</option><option value="advanced">高级</option>
                    </Select>
                    {ex.audioUrl && (
                      <Button size="icon" variant="ghost" className="size-8 flex-shrink-0" title="试听例句"
                        onClick={() => playAudioUrl(ex.audioUrl)}>
                        <Play className="size-3" />
                      </Button>
                    )}
                    <Button size="icon" variant="ghost" className="size-8 flex-shrink-0" title="生成例句 TTS"
                      disabled={!ex.en?.trim() || ttsGenerating === `ex-${i}`}
                      onClick={() => generateExampleAudio(i)}>
                      {ttsGenerating === `ex-${i}` ? <Loader2 className="size-3 animate-spin" /> : <Volume2 className="size-3" />}
                    </Button>
                    <Button size="icon" variant="ghost" className="size-8 text-destructive flex-shrink-0" onClick={() => delEx(i)}><Trash2 className="size-3" /></Button>
                  </div>
                ))}
                <Button variant="outline" size="sm" onClick={addEx}><Plus className="mr-1 size-3" />添加例句</Button>
              </div>
            )}
          </div>

          {pendingDiff && (
            <div className="min-w-0 max-w-full space-y-2 overflow-hidden rounded-lg border border-amber-500/30 bg-amber-500/5 p-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-medium text-amber-600">
                  AI 生成返回了 {Object.keys(pendingDiff.fields).length} 项更新
                </span>
                <div className="flex gap-1">
                  <Button size="sm" variant="outline" className="h-7 text-xs" onClick={acceptAllEnrichment}>全部应用</Button>
                  <Button size="sm" variant="ghost" className="h-7 text-xs text-muted-foreground" onClick={() => setPendingDiff(null)}>忽略</Button>
                </div>
              </div>
              {Object.entries(pendingDiff.fields).map(([key, value]: [string, any]) => {
                const label: Record<string, string> = { meaning: '中文释义', description: '讲解', examples: '例句' }
                const display = (item: any) => Array.isArray(item) ? `${item.length} 条` : (item || '（空）')
                return (
                  <div key={key} className="grid min-w-0 max-w-full grid-cols-[4rem_minmax(0,1fr)_auto_minmax(0,1fr)_auto] items-center gap-2 text-xs">
                    <span className="text-muted-foreground">{label[key] || key}</span>
                    <span className="min-w-0 truncate text-muted-foreground line-through" title={display(value.old)}>{display(value.old)}</span>
                    <span className="text-muted-foreground">→</span>
                    <span className="min-w-0 truncate text-foreground" title={display(value.new)}>{display(value.new)}</span>
                    <Button size="sm" variant="ghost" className="h-6 shrink-0 px-2 text-xs" onClick={() => acceptEnrichmentField(key)}>采用</Button>
                  </div>
                )
              })}
            </div>
          )}

          {/* Bottom bar */}
          <div className="flex justify-end gap-2 pt-2 border-t border-border/40">
            <Button variant="outline" onClick={onClose}>取消</Button>
            <Button onClick={handleSave} disabled={saving}>{edit ? '保存' : '创建'}</Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
