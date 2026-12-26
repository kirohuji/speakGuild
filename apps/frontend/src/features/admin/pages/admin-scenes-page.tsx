import { useState, useEffect, useMemo, useRef, useCallback } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { readQueryInt, readQueryText, TOPIC_EDITOR_QUERY_KEYS, useAdminQueryPatch } from '@/features/admin/lib/admin-query'
import {
  Plus, Trash2, Edit3, Search, Layers, MapPin,
  ChevronLeft, ChevronRight, ChevronsUpDown, X, Code2, Type, BookOpen,
  Volume2, Sparkles, ExternalLink, Loader2,
  CheckCircle2, Link2, Clock3, FileText, Settings2,
  Film, Dumbbell, Upload, Download, FileArchive, RefreshCw, ClipboardCheck,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Select } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog'
import { Skeleton } from '@/components/ui/skeleton'
import { cn } from '@/lib/cn'

import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { toast } from 'sonner'
import { MarkdownEditor } from '@/components/common/markdown-editor'
import { FileUploadField } from '@/features/admin/components/file-upload-field'
import {
  lookupWord, getBestPhonetic, getFirstAudio,
  type DictEntry,
} from '@/lib/dictionary-api'
import { enrichWord, type WordEnrichmentResult } from '@/lib/practice-ai-api'
import { AdminPagination, getPageItems, getTotalPages } from '../components/admin-pagination'
import {
  SearchSelectTable,
  type SearchSelectColumn,
} from '../components/content-authoring-fields'
import {
  listSceneCategories, createSceneCategory, updateSceneCategory, deleteSceneCategory, getSceneMaterialUsage,
  listScenes, getScene, createScene, updateScene, deleteScene,
  listVocabularies, createVocabulary, updateVocabulary, deleteVocabulary,
  listTrainingTopics, createTrainingTopic, updateTrainingTopic, deleteTrainingTopic,
  getTrainingTopic, getTrainingTopicNavigation, listAllChunks, listStories, getStory, listScriptEpisodes, deleteScriptEpisode,
  listLibraryPatterns, createLibraryVocabulary, createLibraryPattern, createLibraryChunk,
  generateTopicLanguageMaterials,
  suggestTopicSupports, suggestTopicVocabs,
  enqueueSceneTopicBatchGeneration,
  type SceneCategory, type Scene, type Vocabulary, type TrainingTopic, type Chunk, type StoryData, type SentencePatternFull, type StoryEpisode,
  type TopicClaimConflict, type SuggestedTopicSupportItem, type SuggestedVocabItem, type TopicSupportKind, type GroupMaterialUsageEntry,
} from '../api-content-admin'
import { EpisodeEditDialog } from './admin-script-page'
import { WarmupPipelineTab, buildWarmupMaterialUsage, type WarmupPipelineData } from '../components/warmup-pipeline-tab'
import { attachWarmupMaterialRefs } from '../lib/warmup-material-ref'
import { TopicTeachingWorkspace } from '../components/topic-teaching-workspace'
import { packageDataAdminApi } from '../api-package-data'
import { ContentExperiencePanel } from '../components/content-experience-panel'
import { TopicExperienceFields } from '../components/topic-experience-fields'
import { withoutWritingRequirements } from '@/features/learning/components/writing-task-card'
import { LearningPackageQualityDialog } from '../components/learning-package-quality-dialog'
import { PackageImportDialog } from '../components/package-import-dialog'
import { contentExperienceAdminApi, type PackageGroup } from '../api-content-experiences'

function packageTypeLabel(type?: Scene['packageType']) {
  if (type === 'exam') return '考试备考'
  if (type === 'story') return '故事'
  if (type === 'course') return '专项提升'
  if (type === 'foundation') return '基础学习'
  return '日常应用'
}

function countPipelineByType(pipeline: WarmupPipelineData['pipeline'] = []) {
  return pipeline.reduce((counts, item) => {
    if (item.type === 'chunk_substitution') counts.chunk += item.items.length
    else if (item.type === 'vocab_sentence_building') counts.vocab += item.patterns.reduce((sum, pattern) => sum + pattern.items.length, 0)
    else if (item.type === 'sentence_decomposition') counts.decomp += item.levels.length
    else counts.pattern += item.items.length
    return counts
  }, { chunk: 0, vocab: 0, decomp: 0, pattern: 0 })
}

function topicMaterialStats(topic: TrainingTopic) {
  const vocabs = (topic.topicVocabs ?? []).map((item) => ({
    id: item.vocab.id,
    word: item.vocab.word,
    meaning: item.vocab.meaning,
  }))
  const chunks = (topic.activeChunks ?? []).map((item) => ({
    id: item.chunk.id,
    text: item.chunk.text,
    meaning: item.chunk.meaning,
  }))
  const patterns = (topic.topicPatterns ?? []).map((item) => ({
    id: item.pattern.id,
    pattern: item.pattern.pattern,
    meaning: item.pattern.meaning,
  }))
  const pipeline = (topic.metadata?.outputTraining?.pipeline ?? []) as WarmupPipelineData['pipeline']
  const usage = buildWarmupMaterialUsage(
    { version: 1, enabled: true, pipeline },
    vocabs,
    chunks,
    patterns,
  )
  const used = usage.usedRefs.vocabIds.length + usage.usedRefs.chunkIds.length + usage.usedRefs.patternIds.length
  const total = vocabs.length + chunks.length + patterns.length
  return {
    vocabCount: vocabs.length,
    chunkCount: chunks.length,
    patternCount: patterns.length,
    types: countPipelineByType(pipeline),
    used,
    total,
    groups: [
      { label: '单词', items: usage.totals.vocabs, used: usage.usedRefs.vocabIds.length, getText: (item: { word: string }) => item.word },
      { label: '句块', items: usage.totals.chunks, used: usage.usedRefs.chunkIds.length, getText: (item: { text: string }) => item.text },
      { label: '句型', items: usage.totals.patterns, used: usage.usedRefs.patternIds.length, getText: (item: { pattern: string }) => item.pattern },
    ],
  }
}

function kindLabel(kind: TopicClaimConflict['kind']) {
  if (kind === 'vocab') return '单词'
  if (kind === 'chunk') return '句块'
  return '句型'
}

function contentModeLabel(mode?: Scene['contentMode']) {
  if (mode === 'writing') return '写作'
  if (mode === 'reading') return '阅读'
  if (mode === 'listening') return '听力'
  if (mode === 'novel') return '小说'
  if (mode === 'story') return '剧情'
  return '知识点练习'
}

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`
  if (value && typeof value === 'object') {
    return `{${Object.entries(value as Record<string, unknown>)
      .filter(([, entry]) => entry !== undefined)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, entry]) => `${JSON.stringify(key)}:${stableStringify(entry)}`)
      .join(',')}}`
  }
  return JSON.stringify(value)
}

function serializeTrainingTopicForm(form: Record<string, any>) {
  const payload = { ...form }
  delete payload.sentencePatterns
  if (payload.metadata?.outputTraining?.materialUsage?.generatedAt) {
    payload.metadata = {
      ...payload.metadata,
      outputTraining: {
        ...payload.metadata.outputTraining,
        materialUsage: {
          ...payload.metadata.outputTraining.materialUsage,
          generatedAt: '__ignored__',
        },
      },
    }
  }
  return stableStringify(payload)
}

function mergeById<T extends { id: string }>(...groups: Array<Array<T | null | undefined> | null | undefined>) {
  const map = new Map<string, T>()
  groups.flatMap((group) => group ?? []).forEach((item) => {
    if (item?.id && !map.has(item.id)) map.set(item.id, item)
  })
  return [...map.values()]
}

type TopicEditorTab = 'basic' | 'teaching' | 'training' | 'experience' | 'ink' | 'warmup'

function GroupMaterialUsageCell({ usages }: { usages: GroupMaterialUsageEntry[] }) {
  const detail = usages.map((usage) =>
    `${usage.sceneTitle} / ${usage.topicTitle ?? '包级'}（${usage.role === 'review' ? '复习' : '新学'}）`,
  ).join('；')
  return (
    <div className="flex min-w-0 items-center gap-1.5">
      <Badge variant={usages.length ? 'secondary' : 'outline'} className="shrink-0 text-[10px]">
        {usages.length} 次
      </Badge>
      <span className="max-w-[22rem] truncate text-[10px] text-muted-foreground">
        {detail || '当前组内暂无引用'}
      </span>
    </div>
  )
}

function normalizeTopicPattern(item: any): SentencePatternFull | null {
  const pattern = (item as any)?.pattern
  if (!pattern?.id) return null
  return {
    id: pattern.id,
    pattern: pattern.pattern,
    meaning: pattern.meaning ?? null,
    category: pattern.category ?? null,
    description: pattern.description ?? null,
    slots: pattern.slots,
    examples: pattern.examples,
    difficulty: pattern.difficulty ?? 'L1',
    createdAt: pattern.createdAt ?? '',
    updatedAt: pattern.updatedAt ?? '',
  }
}

let initialPatternPagePromise: Promise<SentencePatternFull[]> | null = null

/**
 * 话题编辑器只预取一页常用句式。其余内容由搜索框按需从服务端查询，
 * 并在当前网页会话内复用首次请求，避免切换学习包时重复加载。
 */
function listInitialLibraryPatterns() {
  if (!initialPatternPagePromise) {
    initialPatternPagePromise = listLibraryPatterns({ page: 1, pageSize: 100 })
      .then((result) => result.items)
      .catch((error) => {
        initialPatternPagePromise = null
        throw error
      })
  }
  return initialPatternPagePromise
}

const PACKAGE_TYPE_FILTERS: Array<{ id: Scene['packageType']; label: string }> = [
  { id: 'foundation', label: '基础学习' },
  { id: 'daily', label: '日常应用' },
  { id: 'course', label: '专项提升' },
  { id: 'exam', label: '考试备考' },
]

type PackageTypeFilter = Scene['packageType'] | 'all'

const PACKAGE_TYPE_FILTER_IDS = new Set<PackageTypeFilter>(['all', ...PACKAGE_TYPE_FILTERS.map((item) => item.id)])

function readPackageTypeFilter(value: string | null): PackageTypeFilter {
  return value && PACKAGE_TYPE_FILTER_IDS.has(value as PackageTypeFilter) ? value as PackageTypeFilter : 'all'
}

function readPositiveInt(value: string | null, fallback: number) {
  const parsed = Number(value)
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback
}

type LearningContentQueryPatch = {
  type?: string | null
  category?: string | null
  group?: string | null
  q?: string | null
  page?: string | null
  pageSize?: string | null
}

function applyLearningContentQuery(params: URLSearchParams, patch: LearningContentQueryPatch) {
  const apply = (key: string, value: string | null | undefined, omit?: string) => {
    if (value === undefined) return
    if (!value || value === omit) params.delete(key)
    else params.set(key, value)
  }
  apply('type', patch.type, 'all')
  apply('category', patch.category)
  apply('group', patch.group)
  apply('q', patch.q)
  apply('page', patch.page, '1')
  apply('pageSize', patch.pageSize, '20')
}

// ─── Category Dialog ────────────────────────────────────────

function CategoryDialog({
  open, onClose, edit, onSaved,
}: {
  open: boolean
  onClose: () => void
  edit: SceneCategory | null
  onSaved: () => void
}) {
  const [name, setName] = useState('')
  const [icon, setIcon] = useState('')
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (edit) { setName(edit.name); setIcon(edit.icon ?? '') }
    else { setName(''); setIcon('') }
  }, [edit, open])

  const handleSave = async () => {
    if (!name.trim()) return
    setSaving(true)
    try {
      if (edit) await updateSceneCategory(edit.id, { name, icon })
      else await createSceneCategory({ name, icon })
      toast.success(edit ? '分类已更新' : '分类已创建')
      onSaved()
      onClose()
    } catch { toast.error('保存失败') }
    finally { setSaving(false) }
  }

  return (
    <Dialog open={open} onOpenChange={onClose}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{edit ? '编辑分类' : '新增分类'}</DialogTitle>
          <DialogDescription className="sr-only">
            {edit ? '修改分类名称和图标。' : '创建一个新的学习包分类。'}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div>
            <Label>名称</Label>
            <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="留学生活" />
          </div>
          <div>
            <Label>图标名 (lucide)</Label>
            <Input value={icon} onChange={(e) => setIcon(e.target.value)} placeholder="GraduationCap" />
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={onClose}>取消</Button>
            <Button onClick={handleSave} disabled={saving || !name.trim()}>
              {saving ? '保存中...' : '保存'}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}

// ─── Scene Dialog ───────────────────────────────────────────

function SceneDialog({
  open, onClose, edit, categories, onSaved,
}: {
  open: boolean
  onClose: () => void
  edit: Scene | null
  categories: SceneCategory[]
  onSaved: () => void
}) {
  const [form, setForm] = useState<any>({})
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (edit) setForm(edit)
    else setForm({ categoryId: null, packageType: 'daily', contentMode: 'practice', requiredOutputLevel: 'L1', requiredUserLevel: 1 })
  }, [edit, open, categories])

  const handleSave = async () => {
    if (!form.title?.trim()) return
    setSaving(true)
    try {
      if (edit) await updateScene(edit.id, form)
      else await createScene(form)
      toast.success(edit ? '学习包已更新' : '学习包已创建')
      onSaved()
      onClose()
    } catch { toast.error('保存失败') }
    finally { setSaving(false) }
  }

  return (
    <Dialog open={open} onOpenChange={onClose}>
      <DialogContent className="sm:max-w-3xl max-h-[88vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{edit ? '编辑学习包' : '新增学习包'}</DialogTitle>
          <DialogDescription className="sr-only">
            {edit ? '修改学习包的标题、分类、类型和其他配置。' : '创建一个新的学习包。'}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-4">
            <div>
              <Label>所属分类（可选）</Label>
              <Select value={form.categoryId ?? ''} onChange={(e) => setForm({ ...form, categoryId: e.target.value || null })}>
                  <option value="">未分类</option>
                  {categories.map((c) => (
                    <option key={c.id} value={c.id}>{c.name}</option>
                  ))}
                </Select>
            </div>
            <div>
              <Label>学习包类型</Label>
              <Select value={form.packageType ?? 'daily'} onChange={(e) => setForm({ ...form, packageType: e.target.value })}>
                <option value="foundation">基础学习</option>
                <option value="daily">日常应用</option>
                <option value="course">专项提升</option>
                <option value="exam">考试备考</option>
              </Select>
            </div>
          </div>
          <div>
            <Label>内容体验</Label>
            <Select value={form.contentMode ?? 'practice'} onChange={(e) => setForm({ ...form, contentMode: e.target.value })}>
              <option value="practice">知识点练习</option>
              <option value="writing">写作包</option>
              <option value="reading">阅读包</option>
              <option value="listening">听力包</option>
              <option value="novel">小说包（EPUB）</option>
              <option value="story">剧情包</option>
            </Select>
            <p className="mt-1.5 text-xs text-muted-foreground">
              {form.packageType === 'exam'
                ? '考试包：雅思写作选「写作包」；雅思口语（含 Part 2 描述/叙事）选「知识点练习」。'
                : '一级类型表示学习目的；难度和写作、阅读等交互方式由其他字段分别控制。'}
            </p>
          </div>
          <div>
            <Label>标题</Label>
            <Input value={form.title ?? ''} onChange={(e) => setForm({ ...form, title: e.target.value })} placeholder="宿舍入住" />
          </div>
          <div>
            <MarkdownEditor
              label="描述"
              value={form.description ?? ''}
              onChange={(value) => setForm({ ...form, description: value })}
              height={160}
              preview="edit"
              placeholder="这个学习包面向什么任务、用户会遇到什么情境..."
            />
          </div>
          <div>
            <Label>封面图片</Label>
            <FileUploadField
              value={form.coverImage ?? ''}
              onChange={(url) => setForm({ ...form, coverImage: url })}
              accept="image/*"
              uploadLabel="上传封面"
              placeholder="输入封面图片 URL 或点击上传"
              previewSize="lg"
              group="scene_cover"
            />
          </div>
          <div>
            <Label>输出等级要求</Label>
            <Select value={form.requiredOutputLevel} onChange={(e) => setForm({ ...form, requiredOutputLevel: e.target.value })}>
                {['L1', 'L2', 'L3', 'L4', 'L5'].map((l) => (
                  <option key={l} value={l}>{l}</option>
                ))}
              </Select>
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={onClose}>取消</Button>
            <Button onClick={handleSave} disabled={saving || !form.title?.trim()}>保存</Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}

// ─── Vocabulary Dialog ──────────────────────────────────────

function VocabularyDialog({
  open, onClose, edit, sceneId, onSaved,
}: {
  open: boolean
  onClose: () => void
  edit: Vocabulary | null
  sceneId: string
  onSaved: () => void
}) {
  const [form, setForm] = useState<any>({})
  const [saving, setSaving] = useState(false)
  const [dictData, setDictData] = useState<DictEntry[] | null>(null)
  const [enrichData, setEnrichData] = useState<WordEnrichmentResult | null>(null)
  const [lookupLoading, setLookupLoading] = useState(false)
  const [lookupError, setLookupError] = useState('')

  useEffect(() => {
    if (edit) setForm(edit)
    else setForm({ sceneId, word: '', meaning: '', sortOrder: 0 })
    setDictData(null)
    setEnrichData(null)
    setLookupError('')
  }, [edit, open, sceneId])

  const handleLookup = async () => {
    const word = form.word?.trim()
    if (!word) return
    setLookupLoading(true)
    setLookupError('')
    try {
      const dict = await lookupWord(word)
      setDictData(dict)
      const summary = dict
        ? dict.flatMap((entry) => entry.meanings).slice(0, 3)
            .map((meaning) => `${meaning.partOfSpeech}: ${meaning.definitions[0]?.definition ?? ''}`)
            .join(' | ')
        : undefined
      const enriched = await enrichWord(word, summary)
      setEnrichData(enriched)
      if (!form.meaning?.trim() && enriched.chineseTranslation) {
        setForm((prev: any) => ({ ...prev, meaning: enriched.chineseTranslation }))
      }
    } catch (e: any) {
      setLookupError(e?.message ?? '查词失败')
      setDictData(null)
      setEnrichData(null)
    } finally {
      setLookupLoading(false)
    }
  }

  const handleSave = async () => {
    if (!form.word?.trim() || !form.meaning?.trim()) return
    setSaving(true)
    try {
      if (edit) await updateVocabulary(edit.id, form)
      else await createVocabulary(form)
      toast.success('词汇已保存')
      onSaved()
      onClose()
    } catch { toast.error('保存失败') }
    finally { setSaving(false) }
  }

  return (
    <Dialog open={open} onOpenChange={onClose}>
      <DialogContent className="sm:max-w-3xl max-h-[88vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{edit ? '编辑词汇' : '新增词汇'}</DialogTitle>
          <DialogDescription className="sr-only">
            {edit ? '修改词汇的英文、中文释义和讲解。' : '添加一个新词汇到词汇库。'}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div>
            <Label>英文</Label>
            <div className="flex gap-2">
              <Input value={form.word ?? ''} onChange={(e) => setForm({ ...form, word: e.target.value })} placeholder="dormitory" />
              <Button type="button" variant="outline" onClick={handleLookup} disabled={lookupLoading || !form.word?.trim()}>
                {lookupLoading ? <Loader2 className="mr-1.5 size-3.5 animate-spin" /> : <Sparkles className="mr-1.5 size-3.5" />}
                查词
              </Button>
            </div>
          </div>
          <div>
            <Label>中文含义</Label>
            <Input value={form.meaning ?? ''} onChange={(e) => setForm({ ...form, meaning: e.target.value })} placeholder="宿舍" />
          </div>
          <div>
            <MarkdownEditor
              label="词汇讲解"
              value={form.description ?? ''}
              onChange={(value) => setForm({ ...form, description: value })}
              height={140}
              preview="edit"
              placeholder="用法、搭配、易错点，可选..."
            />
          </div>
          {(lookupLoading || lookupError || dictData || enrichData) && (
            <VocabularyLookupPreview
              loading={lookupLoading}
              error={lookupError}
              dictData={dictData}
              enrichData={enrichData}
              onUseMeaning={(meaning) => setForm({ ...form, meaning })}
            />
          )}
          <div>
            <Label>排序</Label>
            <Input type="number" value={form.sortOrder ?? 0}
              onChange={(e) => setForm({ ...form, sortOrder: Number(e.target.value) })} />
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={onClose}>取消</Button>
            <Button onClick={handleSave} disabled={saving}>保存</Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}

function VocabularyLookupPreview({
  loading,
  error,
  dictData,
  enrichData,
  onUseMeaning,
}: {
  loading: boolean
  error: string
  dictData: DictEntry[] | null
  enrichData: WordEnrichmentResult | null
  onUseMeaning: (meaning: string) => void
}) {
  const mainEntry = dictData?.[0]
  const phonetic = mainEntry ? getBestPhonetic(mainEntry) : null
  const audioUrl = mainEntry ? getFirstAudio(mainEntry.phonetics) : null
  const firstMeaning = mainEntry?.meanings[0]
  const firstDefinition = firstMeaning?.definitions[0]

  const playAudio = () => {
    if (!audioUrl) return
    const audio = new Audio(audioUrl.startsWith('//') ? `https:${audioUrl}` : audioUrl)
    audio.play().catch(() => {})
  }

  if (loading) {
    return (
      <div className="space-y-2 rounded-lg border border-border/70 bg-muted/20 p-3">
        <Skeleton className="h-4 w-28" />
        <Skeleton className="h-4 w-full" />
        <Skeleton className="h-4 w-4/5" />
      </div>
    )
  }

  if (error) {
    return (
      <div className="rounded-lg border border-destructive/20 bg-destructive/10 p-3 text-sm text-destructive">
        {error}
      </div>
    )
  }

  if (!mainEntry && !enrichData) return null

  return (
    <div className="space-y-3 rounded-lg border border-border/70 bg-muted/20 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm font-semibold">{mainEntry?.word}</span>
          {phonetic && <span className="rounded-md bg-background px-2 py-0.5 font-ipa text-xs text-muted-foreground">{phonetic}</span>}
          {firstMeaning && <Badge variant="outline" className="text-[10px]">{firstMeaning.partOfSpeech}</Badge>}
        </div>
        {audioUrl && (
          <Button type="button" size="sm" variant="ghost" className="h-7 text-xs" onClick={playAudio}>
            <Volume2 className="mr-1 size-3.5" />
            发音
          </Button>
        )}
      </div>

      {enrichData?.chineseTranslation && (
        <div className="flex items-center justify-between gap-3 rounded-md bg-background/70 px-3 py-2">
          <div>
            <p className="text-xs text-muted-foreground">AI 中文释义</p>
            <p className="text-sm font-medium">{enrichData.chineseTranslation}</p>
          </div>
          <Button type="button" size="sm" variant="outline" onClick={() => onUseMeaning(enrichData.chineseTranslation)}>
            使用
          </Button>
        </div>
      )}

      {firstDefinition && (
        <div className="space-y-1">
          <p className="text-xs font-medium text-muted-foreground">词典释义</p>
          <p className="text-sm leading-relaxed">{firstDefinition.definition}</p>
          {firstDefinition.example && (
            <p className="text-xs italic text-muted-foreground">{firstDefinition.example}</p>
          )}
        </div>
      )}

      {enrichData?.examples?.length ? (
        <div className="space-y-1">
          <p className="text-xs font-medium text-muted-foreground">AI 例句预览</p>
          <div className="rounded-md bg-background/70 px-3 py-2">
            <p className="text-sm">{enrichData.examples[0].en}</p>
            <p className="mt-1 text-xs text-muted-foreground">{enrichData.examples[0].zh}</p>
          </div>
        </div>
      ) : null}

      {mainEntry?.sourceUrls?.[0] && (
        <a
          href={mainEntry.sourceUrls[0]}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1 text-xs text-muted-foreground transition-colors hover:text-primary"
        >
          <ExternalLink className="size-3" />
          查看完整词条
        </a>
      )}
    </div>
  )
}

// ─── Training Topic Dialog ──────────────────────────────────

function TopicSupportSuggestionPanel({
  kind,
  summary,
  items,
  selectedIds,
  addingId,
  onAdd,
  onClose,
}: {
  kind: TopicSupportKind
  summary: string
  items: SuggestedTopicSupportItem[]
  selectedIds: string[]
  addingId: string | null
  onAdd: (item: SuggestedTopicSupportItem) => void
  onClose: () => void
}) {
  const label = kind === 'pattern' ? '句型' : 'Chunk'
  return (
    <div className="mb-3 overflow-hidden rounded-lg border border-border/70 bg-background">
      <div className="flex items-start justify-between gap-3 border-b border-border/70 px-3 py-2">
        <div className="min-w-0">
          <p className="text-xs font-semibold">教学支架审查 · {label}</p>
          <p className="mt-0.5 text-xs leading-5 text-muted-foreground">{summary}</p>
        </div>
        <Button type="button" variant="ghost" size="sm" className="h-6 shrink-0 text-[10px] text-muted-foreground" onClick={onClose}>收起</Button>
      </div>
      {items.length ? (
        <div className="max-h-56 divide-y divide-border/60 overflow-y-auto">
          {items.map((item) => {
            const added = selectedIds.includes(item.materialId)
            return (
              <div key={item.materialId} className="flex items-center gap-3 px-3 py-2">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className={cn('text-sm font-medium', kind === 'pattern' ? 'font-mono' : 'font-english')}>{item.text}</span>
                    <Badge variant="outline" className="text-[10px]">{item.difficulty}</Badge>
                    {item.category && <Badge variant="secondary" className="text-[10px]">{item.category}</Badge>}
                    {item.status === 'referenced' && <Badge variant="secondary" className="text-[10px]">组内已引用</Badge>}
                    {item.status === 'new' && <Badge className="text-[10px]">建议新建</Badge>}
                  </div>
                  {item.meaning && <p className="mt-0.5 truncate text-xs text-muted-foreground">{item.meaning}</p>}
                  <p className="mt-0.5 text-xs leading-5 text-muted-foreground">{item.reason}</p>
                  {item.references?.length ? <div className="mt-1"><GroupMaterialUsageCell usages={item.references} /></div> : null}
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant={added ? 'ghost' : 'outline'}
                  className="h-7 shrink-0 text-xs"
                  disabled={added || item.status === 'referenced' || addingId !== null}
                  onClick={() => onAdd(item)}
                >
                  {addingId === item.materialId && <Loader2 data-icon="inline-start" className="animate-spin" />}
                  {added ? '已加入' : item.status === 'referenced' ? '已被引用' : item.status === 'new' ? '新建并加入' : '加入'}
                </Button>
              </div>
            )
          })}
        </div>
      ) : (
        <div className="flex items-center gap-2 px-3 py-3 text-xs text-muted-foreground">
          <CheckCircle2 className="size-4 text-primary" />当前已选材料无需补充
        </div>
      )}
    </div>
  )
}

function TrainingTopicDialog({
  open, onClose, edit, sceneId, packageType, contentMode, chunks, patterns, onOpenTopic, onCreateTopic, onSaved, initialTab = 'basic', onTabChange,
}: {
  open: boolean
  onClose: () => void
  edit: TrainingTopic | null
  sceneId: string
  packageType: Scene['packageType']
  contentMode: Scene['contentMode']
  chunks: Chunk[]
  patterns: SentencePatternFull[]
  onOpenTopic?: (topicId: string, tab: TopicEditorTab) => void
  onCreateTopic?: (initialTab: TopicEditorTab) => void
  onSaved: (topic: TrainingTopic) => void
  initialTab?: TopicEditorTab
  onTabChange?: (tab: string) => void
}) {
  const [form, setForm] = useState<any>({})
  const [saving, setSaving] = useState(false)
  const [activeTab, setActiveTab] = useState('basic')
  const [experienceHeaderControlsEl, setExperienceHeaderControlsEl] = useState<HTMLDivElement | null>(null)
  const experienceUsesWritingLayout = contentMode === 'writing' || contentMode === 'reading'
  const { searchParams, updateQuery } = useAdminQueryPatch()
  const [topicPickerOpen, setTopicPickerOpen] = useState(false)
  const [topicPickerSearch, setTopicPickerSearch] = useState('')
  const [topicPickerPage, setTopicPickerPage] = useState(1)
  const [topicPickerItems, setTopicPickerItems] = useState<TrainingTopic[]>([])
  const [topicPickerTotal, setTopicPickerTotal] = useState(0)
  const [topicPickerLoading, setTopicPickerLoading] = useState(false)
  const [topicNavigation, setTopicNavigation] = useState({ index: -1, total: 0, previousId: null as string | null, nextId: null as string | null })
  const [savedGroupMaterialUsage, setSavedGroupMaterialUsage] = useState<Record<string, GroupMaterialUsageEntry[]>>({})
  const [usageSceneTitle, setUsageSceneTitle] = useState('当前学习包')
  // 引用冲突：保存被拦截时记录冲突与待保存 payload，供“改为复习并保存”重试
  const [claimConflicts, setClaimConflicts] = useState<TopicClaimConflict[] | null>(null)
  const [conflictPayload, setConflictPayload] = useState<any>(null)
  // 关联词汇推荐（根据句型和句块）
  const [suggesting, setSuggesting] = useState(false)
  const [suggestions, setSuggestions] = useState<SuggestedVocabItem[] | null>(null)
  const [vocabSuggestionSummary, setVocabSuggestionSummary] = useState('')
  const [supportSuggesting, setSupportSuggesting] = useState<TopicSupportKind | null>(null)
  const [supportAdding, setSupportAdding] = useState<string | null>(null)
  const [supportSuggestions, setSupportSuggestions] = useState<Record<TopicSupportKind, { summary: string; items: SuggestedTopicSupportItem[] } | null>>({
    pattern: null,
    chunk: null,
  })
  const [generatingLanguageMaterials, setGeneratingLanguageMaterials] = useState(false)
  const groupedSuggestions = useMemo(() => {
    if (!suggestions?.length) return []
    const core = suggestions.filter((item) => item.group !== 'extension')
    const ext = suggestions.filter((item) => item.group === 'extension')
    return [
      { label: '核心推荐词', items: core },
      ...(ext.length ? [{ label: '扩展词（进阶）', items: ext }] : []),
    ]
  }, [suggestions])
  const [stories, setStories] = useState<StoryData[]>([])
  const [storiesLoading, setStoriesLoading] = useState(false)
  const storySearch = readQueryText(searchParams.get('storyQ'))
  const storyType = readQueryText(searchParams.get('storyType'), 'all')
  const storyPage = readQueryInt(searchParams.get('storyPage'), 1)
  const storyPageSize = readQueryInt(searchParams.get('storyPageSize'), 20)
  const [storyTotal, setStoryTotal] = useState(0)
  const storiesLoadedRef = useRef(false)
  const nextInitialTabRef = useRef<TopicEditorTab>('basic')
  const savedFormSnapshotRef = useRef('')
  // Fetch the bound story individually (bypasses pagination)
  const [boundStory, setBoundStory] = useState<StoryData | null>(null)
  // Stable key to only re-init form when a different topic is opened, not on prop reference change
  const editKey = edit?.id ?? '__new__'
  const [lastInitKey, setLastInitKey] = useState<string | null>(null)
  const [createdPatterns, setCreatedPatterns] = useState<SentencePatternFull[]>([])
  const [patternPool, setPatternPool] = useState<SentencePatternFull[]>(patterns)
  const [createdChunks, setCreatedChunks] = useState<Chunk[]>([])
  const [quickCreateKind, setQuickCreateKind] = useState<TopicSupportKind | 'vocab' | null>(null)
  const [quickCreateDraft, setQuickCreateDraft] = useState({ text: '', meaning: '' })
  const [quickCreateSaving, setQuickCreateSaving] = useState(false)

  // 过滤为当前话题绑定的材料（而非全系统材料），供 AI 生成使用
  const topicBoundPatterns = useMemo(
    () => (edit?.topicPatterns ?? []).map(normalizeTopicPattern).filter(Boolean) as SentencePatternFull[],
    [edit?.topicPatterns],
  )
  useEffect(() => {
    setPatternPool((current) => mergeById(current, patterns))
  }, [patterns])
  const selectablePatterns = useMemo(
    () => mergeById(patternPool, topicBoundPatterns, createdPatterns),
    [patternPool, topicBoundPatterns, createdPatterns],
  )
  const remotePatternSearch = useCallback(async (query: string) => {
    const result = await listLibraryPatterns({ search: query, page: 1, pageSize: 50 })
    setPatternPool((current) => mergeById(current, result.items))
    return result.items
  }, [])
  // 词汇远程搜索池：打开时只保留当前话题绑定词条，用户输入搜索词后再按需查询。
  const [vocabPool, setVocabPool] = useState<Vocabulary[]>([])
  useEffect(() => {
    if (!open) return
    const bound = (edit?.topicVocabs ?? []).map((tv: any) => tv.vocab).filter(Boolean) as Vocabulary[]
    setVocabPool(bound)
  }, [open, editKey])
  const remoteVocabSearch = useCallback(async (query: string) => {
    const items = await listVocabularies(query)
    setVocabPool((prev) => mergeById(prev, items))
    return items
  }, [])
  const selectableVocabs = useMemo(
    () => mergeById(vocabPool, (edit?.topicVocabs ?? []).map((tv: any) => tv.vocab).filter(Boolean)),
    [vocabPool, edit?.topicVocabs],
  )
  const selectableChunks = useMemo(
    () => mergeById(chunks, (edit?.activeChunks ?? []).map((ac: any) => ac.chunk).filter(Boolean), createdChunks),
    [chunks, edit?.activeChunks, createdChunks],
  )

  useEffect(() => {
    if (!open || activeTab !== 'training') return
    let cancelled = false
    getSceneMaterialUsage(sceneId)
      .then((usage) => {
        if (cancelled) return
        setSavedGroupMaterialUsage(usage.materials)
        setUsageSceneTitle(usage.currentScene.title)
      })
      .catch(() => {
        if (!cancelled) setSavedGroupMaterialUsage({})
      })
    return () => { cancelled = true }
  }, [activeTab, open, sceneId])

  const getMaterialUsage = (kind: 'pattern' | 'chunk' | 'vocab', materialId: string): GroupMaterialUsageEntry[] => {
    const topicId = form.id ?? edit?.id
    const saved = savedGroupMaterialUsage[`${kind}:${materialId}`] ?? []
    const otherUsages = topicId ? saved.filter((usage) => usage.topicId !== topicId) : saved
    const field = kind === 'pattern' ? 'patternIds' : kind === 'chunk' ? 'chunkIds' : 'vocabIds'
    if (!(form[field] ?? []).includes(materialId)) return otherUsages
    const savedRole = topicId ? saved.find((usage) => usage.topicId === topicId)?.role : undefined
    return [...otherUsages, {
      sceneId,
      sceneTitle: usageSceneTitle,
      topicId: topicId ?? null,
      topicTitle: form.title || edit?.title || '当前话题',
      role: savedRole ?? 'learn',
    }]
  }
  const boundVocabs = useMemo(
    () => selectableVocabs.filter(v => (form.vocabIds ?? []).includes(v.id)),
    [selectableVocabs, form.vocabIds],
  )
  const boundChunks = useMemo(
    () => selectableChunks.filter(c => (form.chunkIds ?? []).includes(c.id)),
    [selectableChunks, form.chunkIds],
  )
  const boundPatterns = useMemo(
    () => selectablePatterns.filter(p => (form.patternIds ?? []).includes(p.id)),
    [selectablePatterns, form.patternIds],
  )

  // Only re-init form when a genuinely different topic is opened (keyed by edit.id)
  // This prevents form reset when parent re-fetches data after save
  useEffect(() => {
    if (!open) {
      setLastInitKey(null)
      return
    }
    if (lastInitKey === editKey) return // already initialized for this topic, skip

    if (edit) {
      const writing = edit.contentConfig?.writing
      const originalForm = {
        ...edit,
        chunkIds: edit.activeChunks?.map((ac: any) => ac.chunk.id) ?? [],
        vocabIds: edit.topicVocabs?.map((tv: any) => tv.vocab.id) ?? [],
        patternIds: edit.topicPatterns?.map((tp: any) => tp.pattern.id) ?? [],
        metadata: {
          ...(edit.metadata ?? {}),
          outputTraining: edit.metadata?.outputTraining ?? { version: 1, enabled: true, pipeline: [] },
        },
      }
      const nextForm = {
        ...originalForm,
        contentConfig: writing?.questionMarkdown
          ? {
              ...edit.contentConfig,
              writing: {
                ...writing,
                questionMarkdown: withoutWritingRequirements(String(writing.questionMarkdown)),
              },
            }
          : edit.contentConfig,
      }
      setForm(nextForm)
      savedFormSnapshotRef.current = serializeTrainingTopicForm(originalForm)
    }
    else {
      const nextForm = {
        sceneId,
        type: packageType === 'exam' ? 'ielts' : 'daily',
        activityType: ['writing', 'reading', 'listening'].includes(contentMode) ? contentMode : 'practice',
        metadata: {
          ...(packageType === 'exam'
            ? contentMode === 'writing'
              ? { exam: 'IELTS', section: 'writing', part: 2, bandTarget: '6.5', questionType: 'task_2_essay' }
              : { exam: 'IELTS', section: 'speaking', part: 1, bandTarget: '6.5', questionType: 'interview' }
            : {}),
          outputTraining: { version: 1, enabled: true, pipeline: [] },
        },
        title: '',
        description: '',
        teachingMarkdown: '',
        promptEn: '',
        promptZh: '',
        difficulty: 'L2',
        suggestedDurationSec: 60,
        sortOrder: 0,
        chunkIds: [],
        vocabIds: [],
        patternIds: [],
        inkScriptId: '',
      }
      setForm(nextForm)
      savedFormSnapshotRef.current = serializeTrainingTopicForm(nextForm)
    }
    setSuggestions(null)
    setSupportSuggestions({ pattern: null, chunk: null })
    setActiveTab(initialTab === 'basic' ? nextInitialTabRef.current : initialTab)
    nextInitialTabRef.current = 'basic'
    setLastInitKey(editKey)
  }, [open, editKey, sceneId, packageType, contentMode, lastInitKey, initialTab])

  // 列表先打开弹窗，教学文档等大字段后到时只补空位，不覆盖用户已经改过的内容。
  useEffect(() => {
    if (!open || !edit?.id) return
    setForm((current: any) => {
      if (!current?.id || current.id !== edit.id) return current
      const patch: Record<string, unknown> = {}
      if (!(current.teachingMarkdown ?? '').trim() && edit.teachingMarkdown) patch.teachingMarkdown = edit.teachingMarkdown
      if (!(current.description ?? '').trim() && edit.description) patch.description = edit.description
      if (current.contentConfig == null && edit.contentConfig != null) {
        const writing = edit.contentConfig?.writing
        patch.contentConfig = writing?.questionMarkdown
          ? {
              ...edit.contentConfig,
              writing: {
                ...writing,
                questionMarkdown: withoutWritingRequirements(String(writing.questionMarkdown)),
              },
            }
          : edit.contentConfig
      }
      if (!current.mediaAssetId && edit.mediaAssetId) patch.mediaAssetId = edit.mediaAssetId
      if (current.transcript == null && edit.transcript != null) patch.transcript = edit.transcript
      if (!Object.keys(patch).length) return current
      return { ...current, ...patch }
    })
  }, [open, edit])

  useEffect(() => {
    if (!topicPickerOpen) return
    let cancelled = false
    setTopicPickerLoading(true)
    const timer = window.setTimeout(() => {
      listTrainingTopics(sceneId, {
        search: topicPickerSearch,
        page: topicPickerPage,
        pageSize: 8,
      }).then((result) => {
        if (cancelled) return
        setTopicPickerItems(result.items)
        setTopicPickerTotal(result.total)
      }).catch(() => {
        if (!cancelled) {
          setTopicPickerItems([])
          setTopicPickerTotal(0)
        }
      }).finally(() => {
        if (!cancelled) setTopicPickerLoading(false)
      })
    }, topicPickerSearch.trim() ? 250 : 0)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [sceneId, topicPickerOpen, topicPickerPage, topicPickerSearch])

  useEffect(() => {
    const topicId = edit?.id
    if (!open || !topicId) {
      setTopicNavigation({ index: -1, total: 0, previousId: null, nextId: null })
      return
    }
    let cancelled = false
    getTrainingTopicNavigation(topicId)
      .then((navigation) => { if (!cancelled) setTopicNavigation(navigation) })
      .catch(() => { if (!cancelled) setTopicNavigation({ index: -1, total: 0, previousId: null, nextId: null }) })
    return () => { cancelled = true }
  }, [edit?.id, open])

  const saveAndNavigateTopic = async (navigate?: () => void) => {
    if (!navigate || saving) return
    nextInitialTabRef.current = activeTab as TopicEditorTab
    if (serializeTrainingTopicForm(form) === savedFormSnapshotRef.current) {
      navigate()
      return
    }
    const saved = await saveTopic()
    if (!saved) {
      nextInitialTabRef.current = 'basic'
      return
    }
    navigate()
  }

  const selectTopic = (topicId: string) => {
    if (!onOpenTopic || topicId === (form.id ?? edit?.id)) {
      setTopicPickerOpen(false)
      return
    }
    const tab = activeTab as TopicEditorTab
    void saveAndNavigateTopic(() => {
      setTopicPickerOpen(false)
      onOpenTopic(topicId, tab)
    })
  }

  const openTeachingDocument = async (topicId: string) => {
    if (!onOpenTopic || topicId === (form.id ?? edit?.id) || saving) return
    const navigate = () => onOpenTopic(topicId, 'teaching')
    nextInitialTabRef.current = 'teaching'
    setActiveTab('teaching')
    if (serializeTrainingTopicForm(form) === savedFormSnapshotRef.current) {
      navigate()
      return
    }
    const saved = await saveTopic()
    if (!saved) {
      nextInitialTabRef.current = 'basic'
      return
    }
    navigate()
  }

  // Fetch the currently bound story individually (bypasses pagination)
  useEffect(() => {
    if (form.inkScriptId) {
      getStory(form.inkScriptId).then(setBoundStory).catch(() => setBoundStory(null))
    } else {
      setBoundStory(null)
    }
  }, [form.inkScriptId])

  // 弹窗关闭时重置加载标记
  useEffect(() => {
    if (!open) {
      storiesLoadedRef.current = false
      setStories([])
    }
  }, [open])

  const storyTotalPages = Math.max(1, Math.ceil(storyTotal / storyPageSize))

  // 切换到 Ink 故事 tab 时才懒加载
  const loadStoriesIfNeeded = (page = storyPage) => {
    storiesLoadedRef.current = true
    setStoriesLoading(true)
    listStories({ page, pageSize: storyPageSize })
      .then((res) => {
        setStories(res.items)
        setStoryTotal(res.total)
      })
      .catch(() => toast.error('Ink 故事加载失败'))
      .finally(() => setStoriesLoading(false))
  }

  useEffect(() => {
    if (!open || activeTab !== 'ink') return
    loadStoriesIfNeeded(storyPage)
    // Reload when the ink tab is visible and pagination query changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, activeTab, storyPage, storyPageSize])

  const selectedStory = useMemo(
    () => stories.find((story) => story.id === form.inkScriptId) ?? null,
    [form.inkScriptId, stories],
  )

  // Prefer individually-fetched bound story, fall back to list
  const displayStory = boundStory ?? selectedStory

  const storyTypes = useMemo(
    () => Array.from(new Set(stories.map((story) => story.scriptType).filter(Boolean))),
    [stories],
  )

  const filteredStories = useMemo(() => {
    const keyword = storySearch.trim().toLowerCase()
    return stories.filter((story) => {
      const matchesType = storyType === 'all' || story.scriptType === storyType
      if (!matchesType) return false
      if (!keyword) return true
      return [
        story.title,
        story.key,
        story.scriptType,
        story.trainingTopic?.title,
        story.trainingTopic?.scene?.title,
      ]
        .filter(Boolean)
        .some((text) => String(text).toLowerCase().includes(keyword))
    })
  }, [stories, storySearch, storyType])

  const storyTypeLabel = (type?: string | null) => {
    if (type === 'practice') return '练习'
    if (type === 'episode') return '关卡'
    if (type === 'side_quest') return '支线'
    if (type === 'free') return '自由'
    return type || '未分类'
  }

  const updateMetadata = (patch: Record<string, any>) => {
    const examMeta =
      form.type === 'ielts'
        ? { exam: 'IELTS', section: contentMode === 'writing' ? 'writing' : contentMode === 'listening' ? 'listening' : 'speaking' }
        : form.type === 'cet4'
          ? { exam: 'CET4', section: 'listening' }
          : form.type === 'cet6'
            ? { exam: 'CET6', section: 'listening' }
            : {}
    setForm({
      ...form,
      metadata: {
        ...(form.metadata ?? {}),
        ...patch,
        ...examMeta,
      },
    })
  }

  const withRecomputedWarmupUsage = (sourceForm: Record<string, any>) => {
    const outputTraining = sourceForm.metadata?.outputTraining as WarmupPipelineData | undefined
    if (!outputTraining?.pipeline) return sourceForm
    const pipeline = attachWarmupMaterialRefs(outputTraining.pipeline, {
      vocabs: boundVocabs,
      chunks: boundChunks,
      patterns: boundPatterns,
    })
    const nextTraining = { ...outputTraining, pipeline }
    const materialUsage = buildWarmupMaterialUsage(nextTraining, boundVocabs, boundChunks, boundPatterns)
    return {
      ...sourceForm,
      metadata: {
        ...(sourceForm.metadata ?? {}),
        outputTraining: {
          ...nextTraining,
          materialUsage,
        },
      },
    }
  }

  const saveTopic = async (opts?: { forceReview?: boolean; forceOverride?: boolean }) => {
    if (!form.title?.trim() || !form.promptEn?.trim()) {
      toast.error('请先填写标题和英文提示')
      return null
    }
    setSaving(true)
    try {
      const formWithUsage = withRecomputedWarmupUsage(form)
      const payload = { ...formWithUsage }
      delete payload.sentencePatterns // no longer used; patternIds is the new way
      if (contentMode !== 'practice') delete payload.inkScriptId
      else if (!payload.inkScriptId?.trim()) payload.inkScriptId = null
      if (!payload.mediaAssetId?.trim()) payload.mediaAssetId = null
      if (opts?.forceReview) payload.forceReview = true
      if (opts?.forceOverride) payload.forceOverride = true
      const saved = edit ? await updateTrainingTopic(edit.id, payload) : await createTrainingTopic(payload)
      // 材料引用冲突：返回 { conflicts }（不落库），弹窗让管理员选择处理方式
      if (!('id' in saved)) {
        setClaimConflicts(saved.conflicts ?? [])
        setConflictPayload(payload)
        return null
      }
      setForm((prev: any) => ({
        ...prev,
        metadata: formWithUsage.metadata,
        id: saved.id,
        sceneId: saved.sceneId,
        sortOrder: saved.sortOrder,
      }))
      setLastInitKey(saved.id)
      savedFormSnapshotRef.current = serializeTrainingTopicForm({ ...payload, id: saved.id, sceneId: saved.sceneId, sortOrder: saved.sortOrder })
      toast.success('话题已保存')
      onSaved(saved)
      return saved
    } catch (error: any) {
      toast.error(error?.message || '保存失败')
      return null
    }
    finally { setSaving(false) }
  }

  const handleSave = async () => {
    await saveTopic()
  }

  const saveAsReview = async () => {
    const payload = conflictPayload
    setClaimConflicts(null)
    setConflictPayload(null)
    if (!payload) return
    await saveTopic({ forceReview: true })
  }

  const saveAsOverride = async () => {
    const payload = conflictPayload
    setClaimConflicts(null)
    setConflictPayload(null)
    if (!payload) return
    await saveTopic({ forceOverride: true })
  }

  const runSuggestVocabs = async () => {
    if (suggesting) return
    let topicId = form.id ?? edit?.id
    if (!topicId) {
      const saved = await saveTopic()
      topicId = saved?.id
      if (!topicId) return
    }
    const patternIds = form.patternIds ?? []
    const chunkIds = form.chunkIds ?? []
    if (!(form.teachingMarkdown ?? '').trim()) {
      toast.error('请先填写教学文档，再检查关联词汇')
      return
    }
    setSuggesting(true)
    try {
      const result = await suggestTopicVocabs(topicId, {
        patternIds,
        chunkIds,
        difficulty: form.difficulty ?? 'L2',
        teachingMarkdown: form.teachingMarkdown ?? '',
      })
      setSuggestions(result.items)
      setVocabSuggestionSummary(result.summary)
      if (!result.items.length) toast.info('AI 检查后未发现需要补充的关联词汇')
    } catch (error: any) {
      toast.error(error?.message || '词汇推荐失败')
    } finally {
      setSuggesting(false)
    }
  }

  const addSuggestedVocab = async (vocabularyId: string) => {
    const ids = form.vocabIds ?? []
    if (ids.includes(vocabularyId)) return
    const suggestion = suggestions?.find((s) => s.vocabularyId === vocabularyId)
    if (suggestion?.status === 'referenced') return
    try {
      setSupportAdding(vocabularyId)
      // “new” 只在用户确认加入时才落库；已有语料则直接关联。
      const resolvedId = suggestion?.status === 'new'
        ? (await createLibraryVocabulary({
            word: suggestion.word,
            meaning: suggestion.meaning,
            difficulty: suggestion.difficulty,
            sortOrder: 0,
          })).id
        : vocabularyId
      if (suggestion) {
        setVocabPool((prev) => mergeById(prev, [{
          id: resolvedId,
        word: suggestion.word,
        meaning: suggestion.meaning ?? '',
        description: null,
        sortOrder: 0,
      } as Vocabulary]))
      }
      setForm((current: any) => ({ ...current, vocabIds: [...new Set([...(current.vocabIds ?? []), resolvedId])]}))
      toast.success(suggestion?.status === 'new' ? '已新建并加入关联词汇' : '已加入关联词汇')
    } catch (error: any) {
      toast.error(error?.message || '新增词汇失败')
    } finally {
      setSupportAdding(null)
    }
  }

  const runSuggestSupports = async (kind: TopicSupportKind) => {
    if (supportSuggesting) return
    if (!(form.teachingMarkdown ?? '').trim()) {
      toast.error('请先填写或生成教学文档，再检查语言支架')
      return
    }
    let topicId = form.id ?? edit?.id
    if (!topicId) {
      const saved = await saveTopic()
      topicId = saved?.id
      if (!topicId) return
    }
    setSupportSuggesting(kind)
    try {
      const result = await suggestTopicSupports(topicId, {
        kind,
        patternIds: form.patternIds ?? [],
        chunkIds: form.chunkIds ?? [],
        vocabIds: form.vocabIds ?? [],
        difficulty: form.difficulty ?? 'L2',
        teachingMarkdown: form.teachingMarkdown ?? '',
        count: 6,
      })
      setSupportSuggestions((current) => ({
        ...current,
        [kind]: { summary: result.summary, items: result.items },
      }))
      if (!result.items.length) toast.info(result.summary || '当前语言支架已足够，无需补充')
    } catch (error: any) {
      toast.error(error?.message || `${kind === 'pattern' ? '句型' : 'Chunk'}推荐失败`)
    } finally {
      setSupportSuggesting(null)
    }
  }

  const addSuggestedSupport = async (kind: TopicSupportKind, item: SuggestedTopicSupportItem) => {
    if (supportAdding || item.status === 'referenced') return
    setSupportAdding(item.materialId)
    try {
      let materialId = item.materialId
      if (item.status === 'new') {
        if (kind === 'pattern') {
          const created = await createLibraryPattern({
            pattern: item.text,
            meaning: item.meaning,
            description: item.description || item.reason,
            category: item.category,
            difficulty: item.difficulty,
            examples: item.examples ?? [],
          })
          materialId = created.id
          setCreatedPatterns((current) => mergeById(current, [created]))
        } else {
          const created = await createLibraryChunk({
            text: item.text,
            meaning: item.meaning,
            description: item.description || item.reason,
            category: item.category,
            difficulty: item.difficulty,
            examples: (item.examples ?? []).map((example) => ({ ...example, level: 'basic' })),
          })
          materialId = created.id
          setCreatedChunks((current) => mergeById(current, [created as Chunk]))
        }
        setSupportSuggestions((current) => ({
          ...current,
          [kind]: current[kind]
            ? {
                ...current[kind]!,
                items: current[kind]!.items.map((entry) => entry.materialId === item.materialId
                  ? { ...entry, materialId, status: 'available', source: 'library' }
                  : entry),
              }
            : null,
        }))
      }
      const field = kind === 'pattern' ? 'patternIds' : 'chunkIds'
      setForm((current: any) => {
        const ids = current[field] ?? []
        return ids.includes(materialId) ? current : { ...current, [field]: [...ids, materialId] }
      })
      toast.success(item.status === 'new'
        ? `已新建并加入关联${kind === 'pattern' ? '句型' : ' Chunk'}`
        : `已加入关联${kind === 'pattern' ? '句型' : ' Chunk'}`)
    } catch (error: any) {
      toast.error(error?.message || `新增${kind === 'pattern' ? '句型' : ' Chunk'}失败`)
    } finally {
      setSupportAdding(null)
    }
  }

  const openQuickCreate = (kind: TopicSupportKind | 'vocab') => {
    setQuickCreateDraft({ text: '', meaning: '' })
    setQuickCreateKind(kind)
  }

  const generateLanguageMaterialsFromText = async (text: string) => {
    if (generatingLanguageMaterials) return
    let topicId = form.id ?? edit?.id
    if (!topicId) {
      const saved = await saveTopic()
      topicId = saved?.id
      if (!topicId) return
    }
    setGeneratingLanguageMaterials(true)
    try {
      const result = await generateTopicLanguageMaterials(topicId, {
        text,
        teachingMarkdown: form.teachingMarkdown ?? '',
        difficulty: form.difficulty ?? 'L2',
      })
      const vocabulary = result.vocabulary ?? []
      const skippedCount = result.skipped?.length ?? 0
      if (!vocabulary.length && !result.patterns.length && !result.chunks.length) {
        toast.info(skippedCount
          ? `没有可新增的材料，已跳过 ${skippedCount} 个本包已认领项`
          : '未从教学文档中识别出可复用的词汇、句块或句型')
        return
      }
      setVocabPool((current) => mergeById(current, vocabulary))
      setCreatedPatterns((current) => mergeById(current, result.patterns))
      setCreatedChunks((current) => mergeById(current, result.chunks as Chunk[]))
      setForm((current: any) => ({
        ...current,
        vocabIds: [...new Set([...(current.vocabIds ?? []), ...vocabulary.map((item) => item.id)])],
        patternIds: [...new Set([...(current.patternIds ?? []), ...result.patterns.map((item) => item.id)])],
        chunkIds: [...new Set([...(current.chunkIds ?? []), ...result.chunks.map((item) => item.id)])],
      }))
      toast.success(`已关联 ${vocabulary.length} 个词汇、${result.chunks.length} 个句块、${result.patterns.length} 个句型${skippedCount ? `，跳过 ${skippedCount} 个本包已认领材料` : ''}`)
    } catch (error: any) {
      toast.error(error?.message || '文本生成语言材料失败')
      throw error
    } finally {
      setGeneratingLanguageMaterials(false)
    }
  }

  const saveQuickCreate = async () => {
    const text = quickCreateDraft.text.trim()
    const meaning = quickCreateDraft.meaning.trim()
    if (!quickCreateKind || !text || quickCreateSaving) return

    setQuickCreateSaving(true)
    try {
      if (quickCreateKind === 'pattern') {
        const created = await createLibraryPattern({
          pattern: text,
          meaning,
          difficulty: form.difficulty ?? 'L2',
        })
        setCreatedPatterns((current) => mergeById(current, [created]))
        setForm((current: any) => ({
          ...current,
          patternIds: [...new Set([...(current.patternIds ?? []), created.id])],
        }))
      } else if (quickCreateKind === 'chunk') {
        const created = await createLibraryChunk({
          text,
          meaning,
          category: 'general',
          difficulty: form.difficulty ?? 'L2',
          examples: [],
        })
        setCreatedChunks((current) => mergeById(current, [created as Chunk]))
        setForm((current: any) => ({
          ...current,
          chunkIds: [...new Set([...(current.chunkIds ?? []), created.id])],
        }))
      } else {
        const created = await createLibraryVocabulary({
          word: text,
          meaning,
          difficulty: form.difficulty ?? 'L2',
          sortOrder: 0,
        })
        setVocabPool((current) => mergeById(current, [created as Vocabulary]))
        setForm((current: any) => ({
          ...current,
          vocabIds: [...new Set([...(current.vocabIds ?? []), created.id])],
        }))
      }
      const label = quickCreateKind === 'pattern' ? '句型' : quickCreateKind === 'chunk' ? 'Chunk' : '词汇'
      toast.success(`${label}已建档并关联，可稍后到内容库完善`)
      setQuickCreateKind(null)
    } catch (error: any) {
      toast.error(error?.message || '快速新建失败')
    } finally {
      setQuickCreateSaving(false)
    }
  }

  // 教学文档工作台与“语言支架”页共用同一套 AI 审查结果，避免两处推荐口径不一致。
  const teachingRecommendations = {
    pattern: supportSuggestions.pattern && {
      summary: supportSuggestions.pattern.summary,
      items: supportSuggestions.pattern.items.map((item) => ({
        id: item.materialId,
        primary: item.text,
        secondary: item.meaning,
        reason: item.reason,
        status: item.status,
      })),
    },
    chunk: supportSuggestions.chunk && {
      summary: supportSuggestions.chunk.summary,
      items: supportSuggestions.chunk.items.map((item) => ({
        id: item.materialId,
        primary: item.text,
        secondary: item.meaning,
        reason: item.reason,
        status: item.status,
      })),
    },
    vocab: suggestions && {
      summary: vocabSuggestionSummary,
      items: suggestions.map((item) => ({
        id: item.vocabularyId,
        primary: item.word,
        secondary: item.meaning,
        reason: item.reason,
        status: item.status,
      })),
    },
  }

  const addTeachingRecommendation = (kind: TopicSupportKind | 'vocab', id: string) => {
    if (kind === 'vocab') {
      void addSuggestedVocab(id)
      return
    }
    const item = supportSuggestions[kind]?.items.find((candidate) => candidate.materialId === id)
    if (item) void addSuggestedSupport(kind, item)
  }

  return (
    <Dialog open={open} onOpenChange={onClose}>
      <DialogContent className={cn(
        'flex flex-col gap-0 overflow-hidden p-0',
        activeTab === 'teaching'
          ? 'h-[97vh] max-h-[97vh] w-[calc(100vw-0.5rem)] sm:max-w-[100rem]'
          : activeTab === 'warmup'
            ? 'h-[86vh] max-h-[86vh] w-[calc(100vw-4rem)] sm:max-w-[76rem]'
            : activeTab === 'experience' && experienceUsesWritingLayout
              ? 'h-[94vh] max-h-[94vh] w-[calc(100vw-2rem)] sm:max-w-[88rem]'
              : 'max-h-[94vh] w-[calc(100vw-2rem)] sm:max-w-[88rem]',
      )}>
        <DialogHeader className={cn('shrink-0 border-b px-5', activeTab === 'teaching' || activeTab === 'warmup' || (activeTab === 'experience' && experienceUsesWritingLayout) ? 'py-2.5' : 'py-4')}>
          <DialogTitle className="sr-only">{edit ? '编辑话题' : '新增话题'}</DialogTitle>
          <div className="flex flex-wrap items-start justify-between gap-3 pr-8">
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <p className="text-base font-semibold leading-none tracking-tight">{edit ? '编辑话题' : '新增话题'}</p>
                {edit && onOpenTopic && (
                  <div className="flex items-center rounded-lg border bg-muted/25 p-0.5">
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="size-7 rounded-md"
                      aria-label="切换到上一个话题"
                      title="上一个话题"
                      disabled={!topicNavigation.previousId || saving}
                      onClick={() => void saveAndNavigateTopic(topicNavigation.previousId ? () => onOpenTopic(topicNavigation.previousId!, activeTab as TopicEditorTab) : undefined)}
                    >
                      <ChevronLeft className="size-4" />
                    </Button>
                    <Popover open={topicPickerOpen} onOpenChange={setTopicPickerOpen}>
                      <PopoverTrigger asChild>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          className="h-7 max-w-[22rem] gap-1.5 rounded-md px-2 text-xs"
                          title="快速切换话题"
                        >
                          <span className="tabular-nums text-muted-foreground">
                            {topicNavigation.index >= 0 ? topicNavigation.index + 1 : '—'}/{topicNavigation.total || '—'}
                          </span>
                          <span className="max-w-52 truncate font-medium">{form.title || edit.title || '未命名话题'}</span>
                          <ChevronsUpDown className="size-3.5 shrink-0 text-muted-foreground" />
                        </Button>
                      </PopoverTrigger>
                      <PopoverContent align="start" className="w-[min(30rem,calc(100vw-2rem))] overflow-hidden p-0">
                        <div className="border-b p-3">
                          <p className="text-sm font-semibold">快速切换话题</p>
                          <div className="relative mt-2">
                            <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
                            <Input
                              value={topicPickerSearch}
                              onChange={(event) => { setTopicPickerSearch(event.target.value); setTopicPickerPage(1) }}
                              className="h-8 pl-8 text-xs"
                              placeholder="搜索标题、英文提示或中文提示"
                            />
                          </div>
                        </div>
                        <div className="max-h-[23rem] overflow-y-auto p-2">
                          {topicPickerLoading ? (
                            <div className="flex h-32 items-center justify-center text-xs text-muted-foreground">
                              <Loader2 className="mr-2 size-4 animate-spin" />加载话题…
                            </div>
                          ) : topicPickerItems.length ? topicPickerItems.map((topic, index) => {
                            const current = topic.id === (form.id ?? edit.id)
                            return (
                              <button
                                key={topic.id}
                                type="button"
                                className={cn(
                                  'flex w-full items-start gap-3 rounded-lg px-3 py-2.5 text-left transition-colors',
                                  current ? 'bg-primary/10 text-primary' : 'hover:bg-muted/70',
                                )}
                                onClick={() => selectTopic(topic.id)}
                              >
                                <span className="mt-0.5 min-w-7 text-right text-[11px] tabular-nums text-muted-foreground">
                                  {(topicPickerPage - 1) * 8 + index + 1}
                                </span>
                                <span className="min-w-0 flex-1">
                                  <span className="block truncate text-sm font-medium">{topic.title}</span>
                                  <span className="mt-0.5 block truncate text-[11px] text-muted-foreground">{topic.promptZh || topic.promptEn || '暂无提示语'}</span>
                                </span>
                                <Badge variant={current ? 'default' : 'outline'} className="shrink-0 text-[10px]">{topic.difficulty || 'L2'}</Badge>
                              </button>
                            )
                          }) : (
                            <div className="flex h-32 items-center justify-center text-xs text-muted-foreground">没有匹配的话题</div>
                          )}
                        </div>
                        {topicPickerTotal > 0 && (
                          <div className="flex items-center justify-between border-t bg-muted/15 px-3 py-2">
                            <span className="text-[11px] text-muted-foreground">共 {topicPickerTotal} 个话题</span>
                            <div className="flex items-center gap-1">
                              <Button type="button" variant="outline" size="icon" className="size-7" disabled={topicPickerPage <= 1 || topicPickerLoading} onClick={() => setTopicPickerPage((page) => page - 1)} aria-label="上一页">
                                <ChevronLeft className="size-3.5" />
                              </Button>
                              <span className="min-w-16 text-center text-[11px] tabular-nums text-muted-foreground">{topicPickerPage} / {getTotalPages(topicPickerTotal, 8)}</span>
                              <Button type="button" variant="outline" size="icon" className="size-7" disabled={topicPickerPage >= getTotalPages(topicPickerTotal, 8) || topicPickerLoading} onClick={() => setTopicPickerPage((page) => page + 1)} aria-label="下一页">
                                <ChevronRight className="size-3.5" />
                              </Button>
                            </div>
                          </div>
                        )}
                      </PopoverContent>
                    </Popover>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="size-7 rounded-md"
                      aria-label="切换到下一个话题"
                      title="下一个话题"
                      disabled={!topicNavigation.nextId || saving}
                      onClick={() => void saveAndNavigateTopic(topicNavigation.nextId ? () => onOpenTopic(topicNavigation.nextId!, activeTab as TopicEditorTab) : undefined)}
                    >
                      <ChevronRight className="size-4" />
                    </Button>
                  </div>
                )}
              </div>
              <DialogDescription className={cn('mt-1 text-xs text-muted-foreground', (activeTab === 'warmup' || (activeTab === 'experience' && experienceUsesWritingLayout)) && 'sr-only')}>
                {contentMode === 'writing' ? '设计完整写作题面、作答边界和评分标准，并实时检查考生视图。' : contentMode === 'reading' ? '编辑阅读材料与理解题，并实时检查考生视图。' : '组织练习提示、句型 Chunk，并为话题绑定可交互 Ink 故事。'}
              </DialogDescription>
            </div>
            <div className="flex flex-wrap items-center justify-end gap-1.5">
              {experienceUsesWritingLayout && activeTab === 'experience' && (
                <div ref={setExperienceHeaderControlsEl} className="flex flex-wrap items-center justify-end gap-1.5" />
              )}
              <Badge variant="outline" className="text-xs">{form.difficulty ?? 'L2'}</Badge>
              {displayStory && <Badge variant="outline" className="gap-1 text-xs"><Link2 className="size-3" />已绑定 Ink</Badge>}
            </div>
          </div>
        </DialogHeader>
        <Tabs value={activeTab} onValueChange={(v) => { setActiveTab(v); onTabChange?.(v) }} className="flex min-h-0 flex-1 flex-col">
          <div className={cn('shrink-0 border-b bg-muted/20 px-5', activeTab === 'teaching' || activeTab === 'warmup' || (activeTab === 'experience' && experienceUsesWritingLayout) ? 'py-1.5' : 'py-2.5')}>
            <TabsList className="h-9 w-full justify-start overflow-x-auto bg-background/80">
              <TabsTrigger value="basic" className="gap-1.5">
                <FileText className="size-3.5" />基础信息
              </TabsTrigger>
              <TabsTrigger value="teaching" className="gap-1.5">
                <BookOpen className="size-3.5" />教学文档
              </TabsTrigger>
              <TabsTrigger value="training" className="gap-1.5">
                <Settings2 className="size-3.5" />语言支架
              </TabsTrigger>
              {contentMode !== 'practice' && <TabsTrigger value="experience" className="gap-1.5">
                <BookOpen className="size-3.5" />{contentModeLabel(contentMode)}题型
              </TabsTrigger>}
              {contentMode === 'practice' && <TabsTrigger value="ink" className="gap-1.5">
                <Link2 className="size-3.5" />Ink 故事
              </TabsTrigger>}
              {contentMode === 'practice' && <TabsTrigger value="warmup" className="gap-1.5">
                <Dumbbell className="size-3.5" />知识点练习
              </TabsTrigger>}
            </TabsList>
          </div>

          <div className={cn(
            'min-h-0 flex-1',
            activeTab === 'warmup'
              ? 'flex flex-col overflow-hidden px-4 py-3'
              : activeTab === 'teaching'
                ? 'flex min-h-0 flex-col overflow-hidden px-1.5 py-1.5'
                : activeTab === 'experience' && experienceUsesWritingLayout
                  ? 'flex min-h-0 flex-col overflow-hidden px-3 py-2'
                  : activeTab === 'experience'
                    ? 'overflow-y-auto px-4 py-3'
                    : 'overflow-y-auto px-5 py-4',
          )}>
            <TabsContent value="basic" className="mt-0 space-y-4">
              <div className="grid gap-3 lg:grid-cols-[1fr_0.8fr]">
                <div className="space-y-1">
                  <Label>标题</Label>
                  <Input value={form.title ?? ''} onChange={(e) => setForm({ ...form, title: e.target.value })} placeholder="自我介绍" />
                </div>
                <div className="grid grid-cols-2 gap-2.5 xl:grid-cols-3">
                  <div className="space-y-1">
                    <Label>话题类型</Label>
                    <Select
                      value={form.type ?? (packageType === 'exam' ? 'ielts' : 'daily')}
                      onChange={(e) => {
                        const type = e.target.value
                        const existingWarmup = form.metadata?.outputTraining
                        const warmup = existingWarmup ?? { version: 1, enabled: true, pipeline: [] }
                        let nextMetadata: Record<string, any> = { outputTraining: warmup }
                        if (type === 'ielts') {
                          nextMetadata = contentMode === 'writing'
                            ? { exam: 'IELTS', section: 'writing', part: 2, bandTarget: '6.5', questionType: 'task_2_essay', timeLimitMinutes: 40, outputTraining: warmup }
                            : contentMode === 'listening'
                              ? { exam: 'IELTS', section: 'listening', outputTraining: warmup }
                              : { exam: 'IELTS', section: 'speaking', part: 1, bandTarget: '6.5', questionType: 'interview', outputTraining: warmup }
                        } else if (type === 'cet4') {
                          nextMetadata = { exam: 'CET4', section: 'listening', outputTraining: warmup }
                        } else if (type === 'cet6') {
                          nextMetadata = { exam: 'CET6', section: 'listening', outputTraining: warmup }
                        }
                        setForm({
                          ...form,
                          type,
                          metadata: nextMetadata,
                        })
                      }}
                    >
                      <option value="daily">日常话题</option>
                      <option value="ielts">{contentMode === 'writing' ? '雅思写作' : contentMode === 'listening' ? '雅思听力' : '雅思口语'}</option>
                      {contentMode === 'listening' && (
                        <>
                          <option value="cet4">大学英语四级</option>
                          <option value="cet6">大学英语六级</option>
                        </>
                      )}
                    </Select>
                  </div>
                  <div className="space-y-1">
                    <Label>排序</Label>
                    <Input type="number" value={form.sortOrder ?? 0}
                      onChange={(e) => setForm({ ...form, sortOrder: Number(e.target.value) })} />
                  </div>
                  <div className="space-y-1">
                    <Label>难度</Label>
                    <Select value={form.difficulty} onChange={(e) => setForm({ ...form, difficulty: e.target.value })}>
                      {['L1', 'L2', 'L3', 'L4', 'L5'].map((l) => (
                        <option key={l} value={l}>{l}</option>
                      ))}
                    </Select>
                  </div>
                </div>
              </div>
              {(form.type ?? (packageType === 'exam' ? 'ielts' : 'daily')) === 'ielts' && contentMode !== 'listening' && (
                contentMode === 'writing' ? (
                <div className="space-y-2 rounded-lg border border-border/70 bg-muted/20 p-3">
                  <p className="text-xs text-muted-foreground">雅思写作正式题。日常「短段落 / 议论文」文体请用日常话题，不要和这里混用。</p>
                  <div className="grid gap-3 md:grid-cols-4">
                  <div className="space-y-1">
                    <Label>Writing Task</Label>
                    <Select
                      value={String(form.metadata?.part ?? 2)}
                      onChange={(e) => {
                        const part = Number(e.target.value)
                        updateMetadata({
                          part,
                          questionType: part === 1
                            ? (form.metadata?.questionType === 'task_1_report' ? 'task_1_report' : 'task_1_letter')
                            : 'task_2_essay',
                          timeLimitMinutes: part === 1 ? (form.metadata?.timeLimitMinutes ?? 20) : (form.metadata?.timeLimitMinutes ?? 40),
                        })
                      }}
                    >
                      <option value="1">Task 1（书信/图表）</option>
                      <option value="2">Task 2（议论文）</option>
                    </Select>
                  </div>
                  <div className="space-y-1">
                    <Label>目标分数</Label>
                    <Input value={form.metadata?.bandTarget ?? ''} onChange={(e) => updateMetadata({ bandTarget: e.target.value })} placeholder="6.5" />
                  </div>
                  <div className="space-y-1">
                    <Label>题型</Label>
                    <Select value={form.metadata?.questionType ?? 'task_2_essay'} onChange={(e) => updateMetadata({ questionType: e.target.value })}>
                      <option value="task_1_letter">Task 1 书信</option>
                      <option value="task_1_report">Task 1 图表报告</option>
                      <option value="task_2_essay">Task 2 议论文</option>
                    </Select>
                  </div>
                  <div className="space-y-1">
                    <Label>考试时限（分钟）</Label>
                    <Input type="number" min={1} value={form.metadata?.timeLimitMinutes ?? 40} onChange={(e) => updateMetadata({ timeLimitMinutes: Number(e.target.value) })} />
                  </div>
                  </div>
                </div>
                ) : (
                <div className="space-y-2 rounded-lg border border-border/70 bg-muted/20 p-3">
                  <p className="text-xs text-muted-foreground">雅思口语。Part 2 是 cue card 独白（描述人物/地点/经历/事物），不是写作题。</p>
                  <div className="grid gap-3 md:grid-cols-5">
                  <div className="space-y-1">
                    <Label>Part</Label>
                    <Select
                      value={String(form.metadata?.part ?? 1)}
                      onChange={(e) => {
                        const part = Number(e.target.value)
                        const questionType = part === 2 ? 'cue_card' : part === 3 ? 'discussion' : 'interview'
                        updateMetadata({
                          part,
                          questionType,
                          prepSeconds: part === 2 ? (form.metadata?.prepSeconds ?? 60) : null,
                          answerSeconds: part === 2 ? (form.metadata?.answerSeconds ?? 120) : part === 1 ? (form.metadata?.answerSeconds ?? 30) : (form.metadata?.answerSeconds ?? 60),
                        })
                      }}
                    >
                      <option value="1">Part 1 问答</option>
                      <option value="2">Part 2 独白（描述/叙事）</option>
                      <option value="3">Part 3 讨论</option>
                    </Select>
                  </div>
                  <div className="space-y-1">
                    <Label>目标分数</Label>
                    <Input value={form.metadata?.bandTarget ?? ''} onChange={(e) => updateMetadata({ bandTarget: e.target.value })} placeholder="6.5" />
                  </div>
                  <div className="space-y-1">
                    <Label>题型</Label>
                    <Select value={form.metadata?.questionType ?? 'interview'} onChange={(e) => updateMetadata({ questionType: e.target.value })}>
                      <option value="interview">Part 1 访谈问答</option>
                      <option value="cue_card">Part 2 Cue card 独白</option>
                      <option value="discussion">Part 3 深入讨论</option>
                    </Select>
                  </div>
                  <div className="space-y-1">
                    <Label>准备秒数</Label>
                    <Input type="number" value={form.metadata?.prepSeconds ?? ''} onChange={(e) => updateMetadata({ prepSeconds: e.target.value ? Number(e.target.value) : null })} />
                  </div>
                  <div className="space-y-1">
                    <Label>回答秒数</Label>
                    <Input type="number" value={form.metadata?.answerSeconds ?? ''} onChange={(e) => updateMetadata({ answerSeconds: e.target.value ? Number(e.target.value) : null })} />
                  </div>
                  </div>
                </div>
                )
              )}
              <MarkdownEditor
                label="话题说明"
                value={form.description ?? ''}
                onChange={(value) => setForm({ ...form, description: value })}
                height={130}
                preview="edit"
                placeholder="这个话题训练什么能力、回答时要注意什么..."
              />
              <div className="grid gap-3 lg:grid-cols-2">
                <MarkdownEditor
                  label="英文提示"
                  value={form.promptEn ?? ''}
                  onChange={(value) => setForm({ ...form, promptEn: value })}
                  height={160}
                  preview="edit"
                  placeholder="Tell me about yourself."
                />
                <MarkdownEditor
                  label="中文提示"
                  value={form.promptZh ?? ''}
                  onChange={(value) => setForm({ ...form, promptZh: value })}
                  height={160}
                  preview="edit"
                  placeholder="请介绍一下你自己。"
                />
              </div>
            </TabsContent>

            {['writing', 'reading', 'listening'].includes(contentMode) && (
              <TabsContent value="experience" className={cn('mt-0', experienceUsesWritingLayout && 'h-full min-h-0 flex-1 flex-col data-[state=active]:flex data-[state=inactive]:hidden')}>
                <TopicExperienceFields
                  mode={contentMode as 'writing' | 'reading' | 'listening'}
                  sceneId={sceneId}
                  topicId={form.id ?? edit?.id}
                  topicType={form.type}
                  value={form.contentConfig ?? {}}
                  mediaAssetId={form.mediaAssetId}
                  transcript={form.transcript}
                  draftContext={{
                    title: form.title,
                    description: form.description,
                    promptEn: form.promptEn,
                    promptZh: form.promptZh,
                    difficulty: form.difficulty,
                    suggestedDurationSec: form.suggestedDurationSec,
                    unitTitle: usageSceneTitle,
                    teachingMarkdown: form.teachingMarkdown,
                    vocabulary: boundVocabs.map((item) => item.word),
                    chunks: boundChunks.map((item) => item.text),
                    sentencePatterns: boundPatterns.map((item) => item.pattern),
                    vocabularyItems: boundVocabs.map((item) => ({ title: item.word, meaning: item.meaning, description: item.description })),
                    chunkItems: boundChunks.map((item) => ({ title: item.text, meaning: item.meaning, description: item.description })),
                    patternItems: boundPatterns.map((item) => ({ title: item.pattern, meaning: item.meaning, description: item.description })),
                  }}
                  onApplyDraft={(draft) => setForm((current: any) => {
                    const writingDraft = draft.contentConfig && 'writing' in draft.contentConfig ? draft.contentConfig.writing : undefined
                    return {
                      ...current,
                      ...draft,
                      contentConfig: {
                        ...(current.contentConfig ?? {}),
                        ...(draft.contentConfig ?? {}),
                        writing: writingDraft
                          ? {
                              ...((current.contentConfig ?? {}).writing ?? {}),
                              ...writingDraft,
                              ...(writingDraft.questionMarkdown != null
                                ? { questionMarkdown: withoutWritingRequirements(String(writingDraft.questionMarkdown)) }
                                : {}),
                            }
                          : (writingDraft ?? (current.contentConfig ?? {}).writing),
                      },
                    }
                  })}
                  onApplyTeachingMarkdown={(teachingMarkdown) => setForm((current: any) => ({ ...current, teachingMarkdown }))}
                  onChange={(next) => setForm((current: any) => ({ ...current, ...next }))}
                  headerControlsEl={experienceUsesWritingLayout ? experienceHeaderControlsEl : undefined}
                  expectHeaderSlot={experienceUsesWritingLayout}
                />
              </TabsContent>
            )}

            <TabsContent value="teaching" className="mt-0 h-full min-h-0 flex-1 flex-col data-[state=active]:flex data-[state=inactive]:hidden">
              <TopicTeachingWorkspace
                sceneId={sceneId}
                currentTopicId={form.id ?? edit?.id}
                currentTitle={form.title ?? edit?.title ?? ''}
                currentDifficulty={form.difficulty ?? edit?.difficulty ?? 'L2'}
                value={form.teachingMarkdown ?? ''}
                contentConfig={form.contentConfig}
                onContentConfigChange={(contentConfig) => setForm((current: any) => ({ ...current, contentConfig }))}
                onChange={(teachingMarkdown) => setForm({ ...form, teachingMarkdown })}
                onTitleChange={(title) => setForm((current: any) => ({ ...current, title }))}
                onOpenDocument={(topicId) => void openTeachingDocument(topicId)}
                onCreateDocument={() => onCreateTopic?.('teaching')}
                patterns={selectablePatterns}
                chunks={selectableChunks}
                vocabs={selectableVocabs}
                selectedPatternIds={form.patternIds ?? []}
                selectedChunkIds={form.chunkIds ?? []}
                selectedVocabIds={form.vocabIds ?? []}
                onToggleMaterial={(kind, id) => {
                  const field = kind === 'pattern' ? 'patternIds' : kind === 'chunk' ? 'chunkIds' : 'vocabIds'
                  setForm((current: any) => {
                    const ids = current[field] ?? []
                    return { ...current, [field]: ids.includes(id) ? ids.filter((item: string) => item !== id) : [...ids, id] }
                  })
                }}
                onCreateMaterial={openQuickCreate}
                onSearchPatterns={remotePatternSearch}
                onSearchVocabs={remoteVocabSearch}
                onGenerateMaterials={generateLanguageMaterialsFromText}
                generatingMaterials={generatingLanguageMaterials}
              />
            </TabsContent>

            <TabsContent value="training" className="mt-0">
              <div className="rounded-lg border border-border/70 bg-muted/20 px-3 py-2.5">
                <p className="text-sm font-medium">语言支架</p>
                <p className="mt-1 text-xs text-muted-foreground">句型负责表达框架，Chunk 负责可复用表达，词汇夯实基础。</p>
              </div>
              <Tabs defaultValue="patterns" className="mt-3">
                <TabsList className="mb-4 w-full">
                  <TabsTrigger value="patterns" className="gap-1.5">
                    <Code2 className="size-3.5" />句型骨架
                  </TabsTrigger>
                  <TabsTrigger value="chunks" className="gap-1.5">
                    <Type className="size-3.5" />关联 Chunk
                  </TabsTrigger>
                  <TabsTrigger value="vocabs" className="gap-1.5">
                    <BookOpen className="size-3.5" />关联词汇
                  </TabsTrigger>
                </TabsList>

                <TabsContent value="patterns" className="mt-0">
                  <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                    <p className="text-xs text-muted-foreground">管理当前话题的表达骨架；可搜索已有句型或直接新建。</p>
                    <div className="flex flex-wrap gap-2">
                      <Button type="button" size="sm" variant="outline" className="h-8" onClick={() => openQuickCreate('pattern')}>
                        <Plus data-icon="inline-start" />新建句型
                      </Button>
                    </div>
                  </div>
                  <SearchSelectTable
                    items={selectablePatterns}
                    selectedIds={form.patternIds ?? []}
                    onToggle={(id) => {
                      const ids = form.patternIds ?? []
                      setForm({ ...form, patternIds: ids.includes(id) ? ids.filter((i: string) => i !== id) : [...ids, id] })
                    }}
                    searchPlaceholder="搜索句型或含义..."
                    searchFn={(item, q) =>
                      item.pattern.toLowerCase().includes(q) || (item.meaning ?? '').includes(q)
                    }
                    emptyText="没有匹配的句型"
                    getBadgeLabel={(item) => item.pattern}
                    remoteSearch={remotePatternSearch}
                    columns={[
                      { key: 'pattern', header: '句型', className: 'font-mono text-sm font-medium', render: (p) => p.pattern },
                      { key: 'meaning', header: '含义', className: 'text-xs text-muted-foreground max-w-[200px] truncate', render: (p) => p.meaning || '-' },
                      { key: 'difficulty', header: '等级', className: 'hidden md:table-cell', render: (p) => <Badge variant="outline" className="text-[10px]">{p.difficulty}</Badge> },
                      { key: 'usage', header: '组内引用', className: 'min-w-[18rem]', render: (p) => <GroupMaterialUsageCell usages={getMaterialUsage('pattern', p.id)} /> },
                    ]}
                  />
                </TabsContent>

                <TabsContent value="chunks" className="mt-0">
                  <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                    <p className="text-xs text-muted-foreground">管理当前话题可直接复用的表达块；可搜索已有 Chunk 或直接新建。</p>
                    <div className="flex flex-wrap gap-2">
                      <Button type="button" size="sm" variant="outline" className="h-8" onClick={() => openQuickCreate('chunk')}>
                        <Plus data-icon="inline-start" />新建 Chunk
                      </Button>
                    </div>
                  </div>
                  <SearchSelectTable
                    items={selectableChunks}
                    selectedIds={form.chunkIds ?? []}
                    onToggle={(id) => {
                      const ids = form.chunkIds ?? []
                      setForm({ ...form, chunkIds: ids.includes(id) ? ids.filter((i: string) => i !== id) : [...ids, id] })
                    }}
                    searchPlaceholder="搜索英文、中文含义或分类..."
                    searchFn={(item, q) =>
                      item.text.toLowerCase().includes(q) || item.meaning.includes(q) || (item.category ?? '').includes(q)
                    }
                    emptyText="没有匹配的 Chunk"
                    getBadgeLabel={(item) => item.text}
                    columns={[
                      { key: 'text', header: '句块', className: 'text-sm font-medium', render: (c) => c.text },
                      { key: 'meaning', header: '含义', className: 'text-xs text-muted-foreground max-w-[200px] truncate', render: (c) => c.meaning },
                      { key: 'difficulty', header: '等级', className: 'hidden md:table-cell', render: (c) => <Badge variant="outline" className="text-[10px]">{c.difficulty}</Badge> },
                      { key: 'usage', header: '组内引用', className: 'min-w-[18rem]', render: (c) => <GroupMaterialUsageCell usages={getMaterialUsage('chunk', c.id)} /> },
                    ]}
                  />
                </TabsContent>

                <TabsContent value="vocabs" className="mt-0">
                  <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                    <p className="text-xs text-muted-foreground">管理当前话题的关联词汇；可搜索已有词汇或直接新建。</p>
                    <div className="flex flex-wrap gap-2">
                      <Button type="button" size="sm" variant="outline" className="h-8" onClick={() => openQuickCreate('vocab')}>
                        <Plus data-icon="inline-start" />新建词汇
                      </Button>
                    </div>
                  </div>
                  <SearchSelectTable
                    items={selectableVocabs}
                    selectedIds={form.vocabIds ?? []}
                    onToggle={(id) => {
                      const ids = form.vocabIds ?? []
                      setForm({ ...form, vocabIds: ids.includes(id) ? ids.filter((i: string) => i !== id) : [...ids, id] })
                    }}
                    searchPlaceholder="搜索英文或中文含义..."
                    searchFn={(item, q) =>
                      item.word.toLowerCase().includes(q) || item.meaning.includes(q)
                    }
                    remoteSearch={remoteVocabSearch}
                    emptyText="没有匹配的词汇"
                    getBadgeLabel={(item) => item.word}
                    columns={[
                      { key: 'word', header: '词汇', className: 'text-sm font-medium', render: (v) => v.word },
                      { key: 'meaning', header: '含义', className: 'text-xs text-muted-foreground max-w-[200px] truncate', render: (v) => v.meaning },
                      { key: 'usage', header: '组内引用', className: 'min-w-[18rem]', render: (v) => <GroupMaterialUsageCell usages={getMaterialUsage('vocab', v.id)} /> },
                    ]}
                  />
                </TabsContent>
              </Tabs>
            </TabsContent>

            <TabsContent value="ink" className="mt-0 space-y-4">
              <div className="grid gap-4 lg:grid-cols-[0.9fr_1.1fr]">
                <div className="space-y-4">
                  <div className="rounded-lg border border-border/70 bg-muted/20 p-4">
                    <div className="flex items-center justify-between gap-3">
                      <div>
                        <p className="text-sm font-medium">当前绑定</p>
                        <p className="mt-1 text-xs text-muted-foreground">
                          不绑定时，练习会继续使用默认 AI 对话模式。
                        </p>
                      </div>
                      {selectedStory && (
                        <Button type="button" size="sm" variant="outline" onClick={() => setForm({ ...form, inkScriptId: null })}>
                          解绑
                        </Button>
                      )}
                    </div>
                    {displayStory ? (
                      <div className="mt-4 rounded-md border border-primary/20 bg-primary/5 p-3">
                        <div className="flex items-start gap-3">
                          <CheckCircle2 className="mt-0.5 size-4 text-primary" />
                          <div className="min-w-0 flex-1">
                            <p className="truncate text-sm font-semibold">{displayStory.title}</p>
                            <p className="mt-1 truncate font-mono text-xs text-muted-foreground">{displayStory.key}</p>
                            <div className="mt-2 flex flex-wrap items-center gap-2">
                              <Badge variant="outline" className="text-[10px]">{storyTypeLabel(displayStory.scriptType)}</Badge>
                              <Badge variant="secondary" className="text-[10px]">v{displayStory.version}</Badge>
                              <Button
                                variant="ghost"
                                size="sm"
                                className="h-6 gap-1 text-[10px] text-muted-foreground hover:text-foreground"
                                onClick={() => { window.location.hash = `#/admin/nqtr?tab=stories&storyId=${displayStory.id}` }}
                              >
                                <ExternalLink className="size-3" />
                                在故事工坊中编辑
                              </Button>
                            </div>
                            {displayStory.trainingTopic
                              && displayStory.trainingTopic.id !== (edit?.id ?? form.id) && (
                              <p className="mt-3 text-xs text-destructive">
                                该 Ink 已被话题「{displayStory.trainingTopic.title}」占用
                                {displayStory.trainingTopic.scene?.title
                                  ? `（学习包「${displayStory.trainingTopic.scene.title}」）`
                                  : ''}
                                ，保存前请先到原话题解绑。
                              </p>
                            )}
                          </div>
                        </div>
                      </div>
                    ) : (
                      <div className="mt-4 rounded-md border border-dashed border-border bg-background/60 p-4 text-sm text-muted-foreground">
                        还没有绑定 Ink 故事。
                      </div>
                    )}
                  </div>
                  <div className="space-y-2">
                    <Label>搜索故事</Label>
                    <div className="relative">
                      <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
                      <Input
                        className="pl-9"
                        value={storySearch}
                        onChange={(e) => updateQuery({ storyQ: e.target.value }, { storyType: 'all', storyPageSize: '20' })}
                        placeholder="搜索标题、key、类型或已绑定话题"
                      />
                    </div>
                  </div>
                  <div className="space-y-2">
                    <Label>类型筛选</Label>
                    <div className="flex flex-wrap gap-2">
                      <Button type="button" size="sm" variant={storyType === 'all' ? 'default' : 'outline'} onClick={() => updateQuery({ storyType: 'all' }, { storyType: 'all', storyPageSize: '20' })}>
                        全部
                      </Button>
                      {storyTypes.map((type) => (
                        <Button key={type} type="button" size="sm" variant={storyType === type ? 'default' : 'outline'} onClick={() => updateQuery({ storyType: type }, { storyType: 'all', storyPageSize: '20' })}>
                          {storyTypeLabel(type)}
                        </Button>
                      ))}
                    </div>
                  </div>
                </div>

                <div className="rounded-lg border border-border/70">
                  <div className="flex items-center justify-between border-b border-border/70 px-4 py-3">
                    <p className="text-sm font-medium">故事列表</p>
                    <span className="text-xs text-muted-foreground">共 {storyTotal} 个</span>
                  </div>
                  <div className="h-[350px] overflow-y-auto">
                    {storiesLoading ? (
                      <div className="space-y-2 p-3">
                        {[1, 2, 3, 4].map((i) => <Skeleton key={i} className="h-20 w-full" />)}
                      </div>
                    ) : filteredStories.length === 0 ? (
                      <div className="px-4 py-12 text-center text-sm text-muted-foreground">
                        没有匹配的 Ink 故事
                      </div>
                    ) : (
                      <div className="divide-y divide-border/70">
                        {filteredStories.map((story) => {
                          const active = form.inkScriptId === story.id
                          const currentTopicId = edit?.id ?? form.id
                          const binder = story.trainingTopic
                          const boundElsewhere = Boolean(binder && binder.id !== currentTopicId)
                          return (
                            <button
                              key={story.id}
                              type="button"
                              className={`flex w-full items-start gap-3 px-4 py-3 text-left transition-colors hover:bg-muted/40 ${active ? 'bg-primary/5' : ''} ${boundElsewhere ? 'opacity-80' : ''}`}
                              onClick={() => {
                                if (boundElsewhere && binder) {
                                  const pack = binder.scene?.title
                                  toast.warning(
                                    pack
                                      ? `该 Ink 已被话题「${binder.title}」绑定（学习包「${pack}」），保存前请先解绑`
                                      : `该 Ink 已被话题「${binder.title}」绑定，保存前请先解绑`,
                                  )
                                }
                                setForm({ ...form, inkScriptId: story.id })
                              }}
                            >
                              <span className={`mt-1 flex size-5 shrink-0 items-center justify-center rounded-full border ${active ? 'border-primary bg-primary text-primary-foreground' : 'border-border bg-background'}`}>
                                {active && <CheckCircle2 className="size-3.5" />}
                              </span>
                              <span className="min-w-0 flex-1">
                                <span className="flex flex-wrap items-center gap-2">
                                  <span className="truncate text-sm font-medium">{story.title}</span>
                                  <Badge variant={story.scriptType === 'practice' ? 'default' : 'outline'} className="text-[10px]">
                                    {storyTypeLabel(story.scriptType)}
                                  </Badge>
                                </span>
                                <span className="mt-1 block truncate font-mono text-xs text-muted-foreground">{story.key}</span>
                                <span className="mt-2 flex flex-wrap gap-1.5">
                                  <Badge variant="secondary" className="text-[10px]">v{story.version}</Badge>
                                  {binder && (
                                    <Badge
                                      variant={boundElsewhere ? 'destructive' : 'outline'}
                                      className="max-w-[280px] truncate text-[10px]"
                                      title={
                                        binder.scene?.title
                                          ? `话题「${binder.title}」· 学习包「${binder.scene.title}」`
                                          : `话题「${binder.title}」`
                                      }
                                    >
                                      {boundElsewhere ? '已被占用：' : '当前话题：'}
                                      {binder.title}
                                      {binder.scene?.title ? ` · ${binder.scene.title}` : ''}
                                    </Badge>
                                  )}
                                  <span className="text-[11px] text-muted-foreground">
                                    {new Date(story.updatedAt).toLocaleDateString('zh-CN')}
                                  </span>
                                </span>
                              </span>
                            </button>
                          )
                        })}
                      </div>
                    )}
                  </div>
                  <AdminPagination
                    total={storyTotal}
                    page={storyPage}
                    pageSize={storyPageSize}
                    onPageChange={(p) => updateQuery({ storyPage: p }, { storyType: 'all', storyPageSize: '20' })}
                    onPageSizeChange={(size) => updateQuery({ storyPageSize: size, storyPage: 1 }, { storyType: 'all', storyPageSize: '20' })}
                  />
                </div>
              </div>
            </TabsContent>

            <TabsContent value="warmup" className="mt-0 h-full min-h-0 flex-1 flex-col data-[state=active]:flex data-[state=inactive]:hidden">
              <WarmupPipelineTab
                value={form.metadata?.outputTraining ?? { version: 1, enabled: true, pipeline: [] }}
                onChange={(v) => setForm({ ...form, metadata: { ...(form.metadata ?? {}), outputTraining: v } })}
                sceneId={sceneId}
                topicId={form.id ?? edit?.id}
                vocabs={boundVocabs}
                chunks={boundChunks}
                patterns={boundPatterns}
                topicTitle={form.title || edit?.title || ''}
                difficulty={form.difficulty ?? edit?.difficulty ?? 'L2'}
              />
            </TabsContent>
          </div>
        </Tabs>
        <div className={cn(
          'flex flex-wrap items-center gap-3 border-t px-5',
          activeTab === 'warmup' ? 'justify-end py-2' : 'justify-between',
          activeTab === 'teaching' && 'py-2',
          activeTab !== 'teaching' && activeTab !== 'warmup' && 'py-3',
        )}>
          {activeTab !== 'warmup' && (
            <p className="text-xs text-muted-foreground">
              标题和英文提示为必填；Ink 可稍后绑定。
            </p>
          )}
          <div className="flex justify-end gap-2">
            <Button variant="outline" size={activeTab === 'warmup' ? 'sm' : 'default'} onClick={onClose}>取消</Button>
            <Button size={activeTab === 'warmup' ? 'sm' : 'default'} onClick={handleSave} disabled={saving || !form.title?.trim() || !form.promptEn?.trim()}>
              {saving ? '保存中...' : '保存'}
            </Button>
          </div>
        </div>
      </DialogContent>

      {/* 资源库没有目标内容时，先快速建档并关联，详细资料可稍后完善 */}
      <Dialog
        open={quickCreateKind !== null}
        onOpenChange={(nextOpen) => {
          if (!nextOpen && !quickCreateSaving) setQuickCreateKind(null)
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>
              快速新建{quickCreateKind === 'pattern' ? '句型' : quickCreateKind === 'chunk' ? ' Chunk' : '词汇'}
            </DialogTitle>
            <DialogDescription>
              新建后会自动关联当前话题。这里只需先建档，其他内容可稍后到内容库完善。
            </DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-4 py-2">
            <div className="flex flex-col gap-2">
              <Label htmlFor="quick-create-text">
                {quickCreateKind === 'pattern' ? '句型骨架' : quickCreateKind === 'chunk' ? 'Chunk 英文' : '英文词汇'}
              </Label>
              <Input
                id="quick-create-text"
                autoFocus
                value={quickCreateDraft.text}
                onChange={(event) => setQuickCreateDraft((current) => ({ ...current, text: event.target.value }))}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && quickCreateDraft.text.trim()) void saveQuickCreate()
                }}
                placeholder={quickCreateKind === 'pattern' ? 'I would like to + verb' : quickCreateKind === 'chunk' ? 'Could you tell me more about ...?' : 'collaborate'}
              />
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor="quick-create-meaning">中文释义（可稍后补）</Label>
              <Input
                id="quick-create-meaning"
                value={quickCreateDraft.meaning}
                onChange={(event) => setQuickCreateDraft((current) => ({ ...current, meaning: event.target.value }))}
                placeholder="暂时留空也可以"
              />
            </div>
            <p className="text-xs text-muted-foreground">
              将使用当前话题难度 {form.difficulty ?? 'L2'} 建档，并立即加入已选列表。
            </p>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setQuickCreateKind(null)} disabled={quickCreateSaving}>
              取消
            </Button>
            <Button type="button" onClick={() => void saveQuickCreate()} disabled={quickCreateSaving || !quickCreateDraft.text.trim()}>
              {quickCreateSaving && <Loader2 data-icon="inline-start" className="animate-spin" />}
              建档并关联
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 材料引用冲突：按顺序约束阻止保存，可选择降级为复习保存 */}
      <Dialog open={claimConflicts !== null} onOpenChange={(open) => { if (!open) { setClaimConflicts(null); setConflictPayload(null) } }}>
        <DialogContent className="sm:max-w-xl">
          <DialogHeader>
            <DialogTitle>材料引用冲突</DialogTitle>
            <DialogDescription className="sr-only">部分材料已被前序学习内容认领</DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <p className="text-sm text-muted-foreground">
              以下材料已被<b>前序学习包或本包前序话题</b>作为新学知识点使用，按顺序约束不能再作为本话题的新学目标：
            </p>
            <div className="max-h-64 space-y-1.5 overflow-y-auto rounded-lg border border-border/70 bg-muted/20 p-3">
              {(claimConflicts ?? []).map((conflict, index) => (
                <div key={`${conflict.materialId}-${index}`} className="flex items-start justify-between gap-2 text-sm">
                  <span className="min-w-0">
                    <span className="font-medium">{conflict.text}</span>
                    <span className="ml-2 text-xs text-muted-foreground">{kindLabel(conflict.kind)}</span>
                  </span>
                  <span className="shrink-0 text-xs text-muted-foreground">
                    已用于「{conflict.source}」{conflict.sourceType === 'pack' ? `（第 ${conflict.sourceSortOrder + 1} 包）` : '（本包前序话题）'}
                  </span>
                </div>
              ))}
            </div>
            <p className="text-xs text-muted-foreground">
              选择「改为复习并保存」后，这些材料仍可出现在本话题的例句/练习题中，但不再作为新学知识点（不会占用后续学习名额）。
            </p>
            <p className="text-xs text-destructive">
              选择「覆盖并保存」会从上述原学习包或话题中移除这些材料，并改由当前话题作为新学知识点认领。
            </p>
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => { setClaimConflicts(null); setConflictPayload(null) }}>返回修改</Button>
            <Button onClick={saveAsReview} disabled={saving}>
              {saving ? <Loader2 className="size-3.5 animate-spin" /> : <CheckCircle2 className="size-3.5" />}
              改为复习并保存
            </Button>
            <Button variant="destructive" onClick={saveAsOverride} disabled={saving}>
              {saving ? <Loader2 data-icon="inline-start" className="animate-spin" /> : <RefreshCw data-icon="inline-start" />}
              覆盖并保存
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </Dialog>
  )
}

// ─── Scene Detail View ──────────────────────────────────────

function SceneDetailView({ sceneId, onBack, chunks }: { sceneId: string; onBack: () => void; chunks: Chunk[] }) {
  const [searchParams, setSearchParams] = useSearchParams()
  const [scene, setScene] = useState<Scene | null>(null)
  const [vocabs, setVocabs] = useState<Vocabulary[]>([])
  const [patterns, setPatterns] = useState<SentencePatternFull[]>([])
  const [topics, setTopics] = useState<TrainingTopic[]>([])
  const [topicTotal, setTopicTotal] = useState(0)
  const [storyEpisodes, setStoryEpisodes] = useState<StoryEpisode[]>([])
  const [loading, setLoading] = useState(true)

  const [vocabDialog, setVocabDialog] = useState(false)
  const [editVocab, setEditVocab] = useState<Vocabulary | null>(null)
  const [topicDialog, setTopicDialog] = useState(false)
  const [editTopic, setEditTopic] = useState<TrainingTopic | null>(null)
  const [openingTopicId, setOpeningTopicId] = useState<string | null>(null)
  const [topicInitialTab, setTopicInitialTab] = useState<TopicEditorTab>('basic')
  const openedDeepLinkRef = useRef<string | null>(null)
  const requestedTopicIdRef = useRef<string | null>(null)
  const [storyDialog, setStoryDialog] = useState(false)
  const [editStoryEpisode, setEditStoryEpisode] = useState<StoryEpisode | null>(null)
  const topicPage = readPositiveInt(searchParams.get('topicPage'), 1)
  const topicPageSize = readPositiveInt(searchParams.get('topicPageSize'), 10)
  const updateTopicQuery = (patch: Record<string, string | number | null>) => {
    const next = new URLSearchParams(searchParams)
    for (const [key, raw] of Object.entries(patch)) {
      const value = raw == null ? '' : String(raw)
      const fallback = key === 'topicPage' ? '1' : key === 'topicPageSize' ? '10' : ''
      if (!value || value === fallback) next.delete(key)
      else next.set(key, value)
    }
    setSearchParams(next, { replace: true })
  }
  const [materialsLoading, setMaterialsLoading] = useState(false)
  const [qualityDialog, setQualityDialog] = useState(false)
  const [batchGenerating, setBatchGenerating] = useState(false)
  const materialsLoadedRef = useRef(false)

  // 词汇/句型库只在打开话题编辑器时按需加载（词汇库上万条，进详情页不预拉）
  // needVocabs=false 时只拉句型（话题编辑器词汇改为远程搜索）；小说包知识选择器才拉全量词汇
  const ensureMaterialsLoaded = useCallback(async (needVocabs = false) => {
    if (materialsLoadedRef.current) return
    materialsLoadedRef.current = true
    setMaterialsLoading(true)
    try {
      const jobs: Promise<unknown>[] = [listInitialLibraryPatterns().then(setPatterns)]
      if (needVocabs) jobs.push(listVocabularies().then(setVocabs))
      await Promise.all(jobs)
    } catch {
      materialsLoadedRef.current = false // 失败允许重试
    } finally {
      setMaterialsLoading(false)
    }
  }, [])

  const loadScene = async () => {
    setLoading(true)
    try {
      const [s, e] = await Promise.all([getScene(sceneId), listScriptEpisodes(sceneId)])
      setScene(s)
      setStoryEpisodes(e)
      // 小说包需要包级知识选择器，提前加载材料库（含全量词汇）
      if (s?.contentMode === 'novel') void ensureMaterialsLoaded(true)
    } catch {}
    finally { setLoading(false) }
  }

  const loadTopics = async (nextTopicPage = topicPage, nextTopicPageSize = topicPageSize) => {
    try {
      const topicResult = await listTrainingTopics(sceneId, { page: nextTopicPage, pageSize: nextTopicPageSize })
      setTopics(topicResult.items)
      setTopicTotal(topicResult.total)
    } catch {}
  }

  const refreshSceneStats = async () => {
    try {
      setScene(await getScene(sceneId))
    } catch {}
  }

  useEffect(() => { void loadScene() }, [sceneId])
  const topicSceneRef = useRef(sceneId)
  useEffect(() => {
    if (topicSceneRef.current === sceneId) return
    topicSceneRef.current = sceneId
    updateTopicQuery({ topicPage: 1 })
  }, [sceneId])
  useEffect(() => { void loadTopics() }, [sceneId, topicPage, topicPageSize])

  const topicTotalPages = getTotalPages(topicTotal, topicPageSize)
  const topicItems = topics
  const currentPackageTypeLabel = packageTypeLabel(scene?.packageType)

  const handleTopicSaved = (saved: TrainingTopic) => {
    void refreshSceneStats()
    void loadTopics(topicPage, topicPageSize)
    setTopics((prev) => {
      const existingIndex = prev.findIndex((topic) => topic.id === saved.id)
      if (existingIndex >= 0) {
        const next = [...prev]
        next[existingIndex] = {
          ...saved,
          exerciseCount: saved.exerciseCount ?? prev[existingIndex].exerciseCount,
          groupCount: saved.groupCount ?? prev[existingIndex].groupCount,
        }
        return next
      }
      return [...prev, saved].sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0))
    })
    if (!topics.some((topic) => topic.id === saved.id)) setTopicTotal((total) => total + 1)
    setEditTopic((current) => (!current || current.id === saved.id) ? saved : current)
  }

  /** 批量生成：为该场景所有话题补齐教学文档 + 知识点训练（后台任务） */
  const handleBatchGenerate = async () => {
    if (batchGenerating) return
    setBatchGenerating(true)
    try {
      const task = await enqueueSceneTopicBatchGeneration(sceneId)
      toast.success(task.reused ? '该学习包已有批量生成任务正在执行' : '批量生成任务已发送到任务中心', {
        action: { label: '查看任务', onClick: () => window.location.hash = '#/admin/tasks' },
      })
    } catch (error: any) {
      toast.error(error?.message || '批量生成任务创建失败')
    } finally {
      setBatchGenerating(false)
    }
  }

  const syncTopicLink = (topicId?: string, tab: string = 'basic') => {
    const next = new URLSearchParams(searchParams)
    next.set('sceneId', sceneId)
    if (topicId) {
      const linkedTab: TopicEditorTab = ['basic', 'teaching', 'training', 'experience', 'ink', 'warmup'].includes(tab)
        ? tab as TopicEditorTab
        : 'basic'
      openedDeepLinkRef.current = `${topicId}:${linkedTab}`
      next.set('topicId', topicId)
      next.set('dialog', 'topic')
      next.set('tab', linkedTab)
    } else {
      for (const key of TOPIC_EDITOR_QUERY_KEYS) next.delete(key)
    }
    setSearchParams(next, { replace: true })
  }

  const closeTopicEditor = () => {
    setTopicDialog(false)
    openedDeepLinkRef.current = null
    requestedTopicIdRef.current = null
    syncTopicLink()
  }

  const hydrateTopicDetail = async (topicId: string) => {
    try {
      const fullTopic = await getTrainingTopic(topicId)
      if (!fullTopic) throw new Error('话题不存在')
      if (requestedTopicIdRef.current !== topicId) return fullTopic
      setEditTopic(fullTopic)
      return fullTopic
    } catch (error: any) {
      toast.error(error?.message || '话题详情加载失败')
      return null
    }
  }

  const openTopicEditor = async (topic: TrainingTopic | null, initialTab: TopicEditorTab = 'basic') => {
    if (initialTab === 'training') void ensureMaterialsLoaded(false)
    if (!topic) {
      requestedTopicIdRef.current = null
      setEditTopic(null)
      setTopicInitialTab(initialTab)
      syncTopicLink()
      setTopicDialog(true)
      return
    }
    requestedTopicIdRef.current = topic.id
    setTopicInitialTab(initialTab)
    syncTopicLink(topic.id, initialTab)
    const listed = topic.title ? topic : topics.find((item) => item.id === topic.id)
    const summaryReady = Boolean(listed?.title)
    if (summaryReady && listed) {
      setEditTopic(listed)
      setTopicDialog(true)
      if (initialTab === 'warmup') return
    } else {
      setOpeningTopicId(topic.id)
    }
    try {
      const fullTopic = await hydrateTopicDetail(topic.id)
      if (requestedTopicIdRef.current !== topic.id) return
      if (fullTopic) {
        setEditTopic(fullTopic)
        setTopicDialog(true)
      }
    } finally {
      if (requestedTopicIdRef.current === topic.id) setOpeningTopicId(null)
    }
  }

  useEffect(() => {
    const linkedTopicId = searchParams.get('topicId')
    if (searchParams.get('sceneId') !== sceneId || searchParams.get('dialog') !== 'topic' || !linkedTopicId) return
    const requestedTab = searchParams.get('tab')
    const tab: TopicEditorTab = requestedTab && ['basic', 'teaching', 'training', 'experience', 'ink', 'warmup'].includes(requestedTab)
      ? requestedTab as TopicEditorTab
      : 'basic'
    const key = `${linkedTopicId}:${tab}`
    if (openedDeepLinkRef.current === key) return
    openedDeepLinkRef.current = key
    void openTopicEditor({ id: linkedTopicId } as TrainingTopic, tab)
    // openTopicEditor also normalizes the URL; this effect intentionally keys off URL values only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sceneId, searchParams])

  if (loading) return (
    <div className="flex flex-col gap-2">
      {[1, 2, 3].map((i) => <Skeleton key={i} className="h-10 w-full" />)}
    </div>
  )
  if (!scene) return <p className="text-muted-foreground py-8 text-center">学习包未找到</p>

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <Button variant="ghost" size="icon-sm" onClick={onBack} aria-label="返回学习包列表">
            <ChevronRight className="rotate-180" />
          </Button>
          <div className="min-w-0">
            <h2 className="truncate text-base font-semibold">{scene.title}</h2>
            <p className="truncate text-xs text-muted-foreground">
              {currentPackageTypeLabel} · {contentModeLabel(scene.contentMode)} · {scene.requiredOutputLevel}
              {!['story', 'novel'].includes(scene.contentMode) && (
                <>
                  {' · '}
                  <span className="tabular-nums text-foreground/80">
                    {scene.contentStats?.exerciseCount ?? 0} 题 · {scene.contentStats?.groupCount ?? 0} 组 · {topicTotal} 话题
                  </span>
                </>
              )}
            </p>
          </div>
        </div>
        {!['story', 'novel'].includes(scene.contentMode) && (
          <div className="flex flex-wrap items-center gap-1.5">
            <Button size="sm" variant="outline" onClick={() => setQualityDialog(true)}>
              <ClipboardCheck data-icon="inline-start" />
              质量审查
            </Button>
            <Button size="sm" variant="outline" onClick={() => void handleBatchGenerate()} disabled={batchGenerating || !topicTotal}>
              {batchGenerating ? <Loader2 className="animate-spin" data-icon="inline-start" /> : <Sparkles data-icon="inline-start" />}
              批量生成
            </Button>
          </div>
        )}
      </div>

      <ContentExperiencePanel scene={scene} vocabularies={vocabs} chunks={chunks} patterns={patterns} />

      {/* Training Topics — 非 story 类型的学习包 */}
      {!['story', 'novel'].includes(scene.contentMode) && (
        <Card>
          <CardHeader className="flex flex-row items-center justify-between px-3 py-2">
            <CardTitle className="flex items-center gap-2 text-sm">
              <Layers className="size-3.5" /> 训练话题
            </CardTitle>
            <Button size="sm" variant="outline" onClick={() => openTopicEditor(null)} disabled={materialsLoading}>
              {materialsLoading ? <Loader2 className="animate-spin" data-icon="inline-start" /> : <Plus data-icon="inline-start" />}
              添加
            </Button>
          </CardHeader>
          <CardContent className="p-0">
            {topicTotal === 0 ? (
              <div className="py-8 text-center">
                <p className="text-sm font-medium text-muted-foreground">暂无话题</p>
                <p className="mt-1 text-xs text-muted-foreground/60">添加后会显示在这里</p>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full table-fixed">
                  <thead>
                    <tr className="border-b border-border bg-muted/40">
                      <th className="w-[38%] px-3 py-1.5 text-left align-middle text-xs font-medium text-muted-foreground">话题</th>
                      <th className="hidden px-3 py-1.5 text-center align-middle text-xs font-medium text-muted-foreground md:table-cell">统计</th>
                      <th className="w-48 px-3 py-1.5 text-center align-middle text-xs font-medium text-muted-foreground">操作</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {topicItems.map((t) => (
                      <tr key={t.id} className="cursor-pointer transition-colors hover:bg-muted/30"
                        onClick={() => openTopicEditor(t)}>
                        <td className="w-[38%] px-3 py-1.5 align-middle">
                          <div className="min-w-0">
                            <div className="flex min-w-0 items-center gap-1.5">
                              <span className="min-w-0 truncate text-sm font-medium" title={t.title}>{t.title}</span>
                              {t.type && t.type !== 'daily' && (
                                <Badge variant="outline" className="h-5 px-1.5 text-[10px]">
                                  {t.type === 'ielts' ? (scene.contentMode === 'listening' ? '雅思听力' : '雅思')
                                    : t.type === 'cet4' ? '四级'
                                      : t.type === 'cet6' ? '六级'
                                        : t.type}
                                </Badge>
                              )}
                              <Badge variant="outline" className="h-5 px-1.5 text-[10px]">{t.difficulty}</Badge>
                              <Badge variant="secondary" className="h-5 px-1.5 text-[10px] tabular-nums">{t.exerciseCount ?? 0} 题</Badge>
                              {openingTopicId === t.id && <Loader2 className="size-3.5 animate-spin text-muted-foreground" />}
                            </div>
                            {t.promptEn && (
                              <p className="truncate text-[11px] text-muted-foreground">{t.promptEn}</p>
                            )}
                          </div>
                        </td>
                        <td className="hidden px-3 py-1.5 text-center align-middle md:table-cell">
                          {(() => {
                            const stats = topicMaterialStats(t)
                            const coverageComplete = stats.total > 0 && stats.used === stats.total
                            return (
                              <Popover>
                                <PopoverTrigger asChild>
                                  <button
                                    type="button"
                                    className="mx-auto inline-flex max-w-full flex-col items-center gap-1 rounded-xl bg-muted/35 px-2 py-1.5 transition-colors hover:bg-muted/55"
                                    onClick={(event) => event.stopPropagation()}
                                  >
                                    <span className="flex flex-wrap items-center justify-center gap-1">
                                      <Badge variant="outline" className="h-5 px-1.5 text-[10px] tabular-nums">词 {stats.vocabCount}</Badge>
                                      <Badge variant="outline" className="h-5 px-1.5 text-[10px] tabular-nums">块 {stats.chunkCount}</Badge>
                                      <Badge variant="outline" className="h-5 px-1.5 text-[10px] tabular-nums">型 {stats.patternCount}</Badge>
                                    </span>
                                    <span className="flex flex-wrap items-center justify-center gap-x-2 gap-y-0.5 text-[10px] tabular-nums text-muted-foreground">
                                      <span>替换 {stats.types.chunk}</span>
                                      <span>一词 {stats.types.vocab}</span>
                                      <span>拆解 {stats.types.decomp}</span>
                                      <span>句型 {stats.types.pattern}</span>
                                      <span className={coverageComplete ? 'text-foreground' : undefined}>
                                        覆盖 {stats.used}/{stats.total}
                                      </span>
                                    </span>
                                  </button>
                                </PopoverTrigger>
                                <PopoverContent className="w-[28rem] p-3" align="center" onClick={(event) => event.stopPropagation()}>
                                  <div className="mb-2 flex items-center justify-between gap-2">
                                    <p className="text-xs font-semibold">材料池</p>
                                    <span className="text-[10px] tabular-nums text-muted-foreground">已用 {stats.used}/{stats.total}</span>
                                  </div>
                                  <div className="flex max-h-80 flex-col gap-3 overflow-y-auto">
                                    {stats.groups.map((group) => (
                                      <div key={group.label} className="flex flex-col gap-1.5">
                                        <div className="flex items-center justify-between gap-2">
                                          <p className="text-[11px] font-medium">{group.label}</p>
                                          <span className="text-[10px] tabular-nums text-muted-foreground">{group.used}/{group.items.length}</span>
                                        </div>
                                        <div className="flex flex-wrap gap-1">
                                          {group.items.length ? group.items.map((item) => {
                                            const used = item.count > 0
                                            return (
                                              <Badge
                                                key={item.id}
                                                variant={used ? 'default' : 'outline'}
                                                className={cn('max-w-full gap-1 truncate px-1.5 text-[10px]', !used && 'text-muted-foreground')}
                                              >
                                                <span className="truncate">{group.getText(item)}</span>
                                                <span className="tabular-nums">x{item.count}</span>
                                              </Badge>
                                            )
                                          }) : (
                                            <span className="text-[10px] text-muted-foreground">暂无</span>
                                          )}
                                        </div>
                                      </div>
                                    ))}
                                  </div>
                                </PopoverContent>
                              </Popover>
                            )
                          })()}
                        </td>
                        <td className="w-48 px-3 py-1.5 text-center align-middle">
                          <div className="flex items-center justify-center gap-1">
                            <Button
                              size="sm"
                              variant="ghost"
                              className="h-6 gap-1 px-1.5 text-[11px]"
                              aria-label={`打开 ${t.title} 的教学文档`}
                              title="教学文档"
                              onClick={(e) => {
                                e.stopPropagation()
                                void openTopicEditor(t, 'teaching')
                              }}
                            >
                              <BookOpen data-icon="inline-start" />
                              文档
                            </Button>
                            {scene.contentMode === 'practice' && (
                              <Button
                                size="sm"
                                variant="ghost"
                                className="h-6 gap-1 px-1.5 text-[11px]"
                                aria-label={`打开 ${t.title} 的知识点练习`}
                                title="知识点练习"
                                onClick={(e) => {
                                  e.stopPropagation()
                                  void openTopicEditor(t, 'warmup')
                                }}
                              >
                                <Dumbbell data-icon="inline-start" />
                                练习
                              </Button>
                            )}
                            <Button size="icon-xs" variant="ghost" className="text-destructive"
                              aria-label={`删除话题 ${t.title}`}
                              onClick={async (e) => { e.stopPropagation(); await deleteTrainingTopic(t.id); void refreshSceneStats(); loadTopics() }}>
                              <Trash2 />
                            </Button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <AdminPagination
              total={topicTotal}
              page={Math.min(topicPage, topicTotalPages)}
              pageSize={topicPageSize}
              onPageChange={(nextPage) => updateTopicQuery({ topicPage: nextPage })}
              onPageSizeChange={(size) => updateTopicQuery({ topicPageSize: size, topicPage: 1 })}
              className="gap-2 px-3 py-2"
            />
          </CardContent>
        </Card>
      )}

      {/* Story Episodes — 仅 story 类型的学习包 */}
      {scene.contentMode === 'story' && (
        <Card>
          <CardHeader className="flex flex-row items-center justify-between px-3 py-2">
            <CardTitle className="flex items-center gap-2 text-sm">
              <Film className="size-3.5" /> 故事关卡 ({storyEpisodes.length})
            </CardTitle>
            <Button size="sm" variant="outline" onClick={() => { setEditStoryEpisode(null); setStoryDialog(true) }}>
              <Plus data-icon="inline-start" /> 添加
            </Button>
          </CardHeader>
          <CardContent className="p-0">
            {storyEpisodes.length === 0 ? (
              <div className="py-8 text-center">
                <p className="text-sm font-medium text-muted-foreground">暂无故事关卡</p>
                <p className="mt-1 text-xs text-muted-foreground/60">配置互动剧情对话关卡</p>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full">
                  <thead>
                    <tr className="border-b border-border bg-muted/40">
                      <th className="px-3 py-1.5 text-left text-xs font-medium text-muted-foreground">关卡</th>
                      <th className="hidden px-3 py-1.5 text-left text-xs font-medium text-muted-foreground md:table-cell">章节</th>
                      <th className="hidden px-3 py-1.5 text-left text-xs font-medium text-muted-foreground lg:table-cell">通关目标</th>
                      <th className="px-3 py-1.5 text-right text-xs font-medium text-muted-foreground">操作</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {storyEpisodes.map((episode) => (
                      <tr key={episode.id} className="transition-colors hover:bg-muted/30">
                        <td className="px-3 py-1.5">
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="text-sm font-medium">{episode.title}</span>
                              {episode.isPreview && <Badge variant="secondary" className="h-5 px-1.5 text-[10px]">体验</Badge>}
                              <Badge variant="outline" className="h-5 px-1.5 text-[10px]">{episode.requiredOutputLevel}</Badge>
                            </div>
                            <p className="max-w-xl truncate text-[11px] text-muted-foreground">
                              {episode.npcName || '未设置角色'} · {episode.description || '未设置说明'}
                            </p>
                          </div>
                        </td>
                        <td className="hidden px-3 py-1.5 md:table-cell">
                          <div className="text-sm font-medium">{episode.chapterTitle}</div>
                          <div className="text-xs text-muted-foreground">{episode.chapterId} · 第 {episode.episodeOrder} 关</div>
                        </td>
                        <td className="hidden px-3 py-1.5 text-xs text-muted-foreground lg:table-cell">
                          {episode.passObjectiveCount} 目标 · {episode.passChunkCount} Chunk · {episode.passMinDialogues} 轮
                        </td>
                        <td className="px-3 py-1.5 text-right">
                          <div className="flex justify-end gap-1">
                            <Button size="icon-xs" variant="ghost" onClick={() => { setEditStoryEpisode(episode); setStoryDialog(true) }}>
                              <Edit3 />
                            </Button>
                            <Button
                              size="icon-xs"
                              variant="ghost"
                              className="text-destructive"
                              onClick={async () => { if (confirm('确认删除这个故事关卡？')) { await deleteScriptEpisode(episode.id); loadScene() } }}
                            >
                              <Trash2 />
                            </Button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </CardContent>
        </Card>
      )}

      <TrainingTopicDialog open={topicDialog} onClose={closeTopicEditor}
        edit={editTopic} sceneId={sceneId} packageType={scene.packageType} contentMode={scene.contentMode} chunks={chunks} patterns={patterns}
        initialTab={topicInitialTab}
        onTabChange={(tab) => {
          if (editTopic?.id) syncTopicLink(editTopic.id, tab)
          if (tab === 'training') void ensureMaterialsLoaded(false)
          if (tab !== 'warmup' && editTopic?.id && editTopic.teachingMarkdown === undefined) {
            void hydrateTopicDetail(editTopic.id)
          }
        }}
        onOpenTopic={(topicId, tab) => void openTopicEditor({ id: topicId } as TrainingTopic, tab)}
        onCreateTopic={(tab) => void openTopicEditor(null, tab)}
        onSaved={handleTopicSaved} />
      <EpisodeEditDialog
        open={storyDialog}
        onClose={() => setStoryDialog(false)}
        edit={editStoryEpisode}
        defaultSceneId={sceneId}
        onSaved={loadScene}
      />
      <LearningPackageQualityDialog
        open={qualityDialog}
        scene={scene}
        onOpenChange={setQualityDialog}
        onApplied={() => { void refreshSceneStats(); void loadTopics(topicPage, topicPageSize) }}
      />
    </div>
  )
}

// ─── Main Page ──────────────────────────────────────────────

export function AdminScenesPage() {
  const navigate = useNavigate()
  const [searchParams, setSearchParams] = useSearchParams()
  const [categories, setCategories] = useState<SceneCategory[]>([])
  const [scenes, setScenes] = useState<Scene[]>([])
  const [chunks, setChunks] = useState<Chunk[]>([])
  const [groups, setGroups] = useState<PackageGroup[]>([])
  // 数据包导入/导出
  const uploadRef = useRef<HTMLInputElement>(null)
  const [uploading, setUploading] = useState(false)
  const [packageImportFile, setPackageImportFile] = useState<File | null>(null)
  const [packageImportDialog, setPackageImportDialog] = useState(false)
  const [exportingId, setExportingId] = useState<string | null>(null)
  const [updatingId, setUpdatingId] = useState<string | null>(null)
  const [deletePackageTarget, setDeletePackageTarget] = useState<Scene | null>(null)
  const [deletingPackage, setDeletingPackage] = useState(false)
  const [loading, setLoading] = useState(true)
  const selectedPackageType = readPackageTypeFilter(searchParams.get('type'))
  const selectedCat = searchParams.get('category')
  const selectedGroup = searchParams.get('group')
  const search = searchParams.get('q') ?? ''
  const page = readPositiveInt(searchParams.get('page'), 1)
  const pageSize = readPositiveInt(searchParams.get('pageSize'), 20)
  const updateListQuery = useCallback((patch: LearningContentQueryPatch) => {
    setSearchParams((current) => {
      const next = new URLSearchParams(current)
      applyLearningContentQuery(next, patch)
      return next
    }, { replace: true })
  }, [setSearchParams])

  const [catDialog, setCatDialog] = useState(false)
  const [editCat, setEditCat] = useState<SceneCategory | null>(null)
  const [sceneDialog, setSceneDialog] = useState(false)
  const [editScene, setEditScene] = useState<Scene | null>(null)

  const load = async () => {
    setLoading(true)
    try {
      const [cats, scns] = await Promise.all([
        listSceneCategories(selectedPackageType === 'all' ? undefined : selectedPackageType, 'story'),
        listScenes(selectedCat ?? undefined, selectedPackageType === 'all' ? undefined : selectedPackageType, 'story'),
      ])
      setCategories(cats); setScenes(scns)
    } catch {}
    finally { setLoading(false) }
  }

  // 句块库（含例句）与系列列表只加载一次，切换筛选不重复拉取
  useEffect(() => {
    listAllChunks().then(setChunks).catch(() => {})
    contentExperienceAdminApi.listGroups().then(setGroups).catch(() => {})
  }, [])

  const notifyContentTask = (taskId?: string) => {
    if (!taskId) return
    toast.success('学习包已导入，内容准备任务已开始')
  }

  const handlePaidChange = async (scene: Scene, paid: boolean) => {
    setUpdatingId(scene.id)
    try {
      const nextIsFree = !paid
      await updateScene(scene.id, { isFree: nextIsFree })
      setScenes((items) => items.map((item) => (
        item.id === scene.id ? { ...item, isFree: nextIsFree } : item
      )))
      toast.success(paid ? '已设为付费学习包' : '已设为免费学习包')
    } catch {
      toast.error('付费状态更新失败')
    } finally {
      setUpdatingId(null)
    }
  }

  const handleDeletePackage = async () => {
    if (!deletePackageTarget || deletingPackage) return
    setDeletingPackage(true)
    try {
      await packageDataAdminApi.delete(deletePackageTarget.id)
      toast.success(`已删除学习包「${deletePackageTarget.title}」及其关联内容`)
      setDeletePackageTarget(null)
      await load()
    } catch (err: any) {
      toast.error(err?.response?.data?.message || err?.message || '删除学习包失败')
    } finally {
      setDeletingPackage(false)
    }
  }

  useEffect(() => { load() }, [selectedCat, selectedPackageType])
  // 详情视图以 URL 的 sceneId 为唯一数据源，避免 state 与 URL 异步竞争导致返回后页面不切换
  const detailSceneId = searchParams.get('sceneId')
  useEffect(() => {
    const rawType = searchParams.get('type')
    if (rawType && readPackageTypeFilter(rawType) === 'all' && rawType !== 'all') {
      updateListQuery({ type: null })
    }
  }, [searchParams, updateListQuery])
  useEffect(() => {
    if (selectedCat && categories.length > 0 && !categories.some((category) => category.id === selectedCat)) {
      updateListQuery({ category: null, page: null })
    }
  }, [categories, selectedCat, updateListQuery])

  const groupNameById = useMemo(() => {
    const map = new Map<string, string>()
    groups.forEach((group) => map.set(group.id, group.name))
    return map
  }, [groups])

  // 按所属系列 + 搜索过滤
  const filteredScenes = useMemo(() => {
    const query = search.trim().toLowerCase()
    return scenes.filter((scene) => {
      if (selectedGroup && scene.groupId !== selectedGroup) return false
      if (!query) return true
      const groupName = scene.groupId ? groupNameById.get(scene.groupId) ?? '' : ''
      return (
        scene.title.toLowerCase().includes(query)
        || scene.category?.name?.toLowerCase().includes(query)
        || groupName.toLowerCase().includes(query)
        || packageTypeLabel(scene.packageType).toLowerCase().includes(query)
      )
    })
  }, [scenes, selectedGroup, search, groupNameById])
  const availableGroups = useMemo(() => {
    const sceneIds = new Set(scenes.map((scene) => scene.id))
    return groups.filter((group) => group.items?.some((item) => sceneIds.has(item.sceneId)))
  }, [groups, scenes])
  useEffect(() => {
    if (selectedGroup && availableGroups.length > 0 && !availableGroups.some((group) => group.id === selectedGroup)) {
      updateListQuery({ group: null, page: null })
    }
  }, [availableGroups, selectedGroup, updateListQuery])

  const totalPages = getTotalPages(filteredScenes.length, pageSize)
  const pageItems = getPageItems(filteredScenes, Math.min(page, totalPages), pageSize)

  if (detailSceneId) {
    return (
      <div className="flex flex-col gap-3">
        <SceneDetailView sceneId={detailSceneId} onBack={() => {
          const next = new URLSearchParams(searchParams)
          for (const key of ['sceneId', 'topicPage', 'topicPageSize', ...TOPIC_EDITOR_QUERY_KEYS]) next.delete(key)
          setSearchParams(next, { replace: true })
        }} chunks={chunks} />
      </div>
    )
  }

  return (
    <div className="flex min-h-0 flex-col gap-5">
      <header>
        <h1 className="text-2xl font-bold">学习包内容管理</h1>
        <p className="mt-1 text-sm text-muted-foreground">统一管理基础学习、日常应用、专项提升和考试备考内容；剧情包在独立入口管理</p>
      </header>

      <div className="admin-filters flex flex-wrap items-end gap-3">
        <div className="flex min-w-[140px] flex-col gap-1">
          <Select
            id="package-type-filter"
            value={selectedPackageType}
            onChange={(event) => {
              updateListQuery({
                type: event.target.value,
                category: null,
                group: null,
                page: null,
              })
            }}
          >
            <option value="all">全部类型</option>
            {PACKAGE_TYPE_FILTERS.map((item) => (
              <option key={item.id} value={item.id}>{item.label}</option>
            ))}
          </Select>
        </div>
        <div className="flex min-w-[200px] flex-1 flex-col gap-1">
          <div className="flex gap-2">
            <div className="min-w-0 flex-1">
              <Select
                id="category-filter"
                value={selectedCat ?? 'all'}
                disabled={categories.length === 0}
                onChange={(event) => updateListQuery({
                  category: event.target.value === 'all' ? null : event.target.value,
                  page: null,
                })}
              >
                <option value="all">全部主题</option>
                {categories.map((category) => (
                  <option key={category.id} value={category.id}>
                    {category.name}（{category._count?.scenes ?? 0}）
                  </option>
                ))}
              </Select>
            </div>
            <Button
              type="button"
              size="icon-sm"
              variant="outline"
              aria-label="编辑当前二级主题"
              title="编辑当前二级主题"
              disabled={!selectedCat}
              onClick={() => {
                const category = categories.find((item) => item.id === selectedCat)
                if (category) {
                  setEditCat(category)
                  setCatDialog(true)
                }
              }}
            >
              <Edit3 />
            </Button>
            <Button
              type="button"
              size="icon-sm"
              variant="outline"
              aria-label="删除当前二级主题"
              title="删除当前二级主题"
              disabled={!selectedCat}
              onClick={async () => {
                if (!selectedCat || !confirm('确认删除？')) return
                await deleteSceneCategory(selectedCat)
                updateListQuery({ category: null, page: null })
                await load()
              }}
            >
              <Trash2 />
            </Button>
          </div>
        </div>
        <div className="flex min-w-[180px] flex-1 flex-col gap-1">
          <Select
            id="group-filter"
            value={selectedGroup ?? 'all'}
            disabled={availableGroups.length === 0}
            aria-label="按所属系列筛选"
            onChange={(event) => updateListQuery({
              group: event.target.value === 'all' ? null : event.target.value,
              page: null,
            })}
          >
            <option value="all">
              {availableGroups.length === 0 ? '当前筛选下没有系列' : '全部系列'}
            </option>
            {availableGroups.map((group) => {
              const visibleCount = group.items?.filter((item) => scenes.some((scene) => scene.id === item.sceneId)).length ?? 0
              return (
                <option key={group.id} value={group.id}>
                  {group.name}（{visibleCount}）
                </option>
              )
            })}
          </Select>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={selectedPackageType === 'all' && !selectedCat && !selectedGroup}
            onClick={() => {
              updateListQuery({ type: null, category: null, group: null, page: null })
            }}
          >
            <X data-icon="inline-start" />
          </Button>
          <Button size="sm" variant="outline" onClick={() => { setEditCat(null); setCatDialog(true) }}>
            <Plus data-icon="inline-start" /> 新增分类
          </Button>
          <input
            ref={uploadRef}
            type="file"
            accept=".zip"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0]
              if (!file) return
              setPackageImportFile(file)
              setPackageImportDialog(true)
            }}
          />
          <Button size="sm" variant="outline" disabled={uploading}
            onClick={() => uploadRef.current?.click()}>
            {uploading ? <Loader2 className="animate-spin" data-icon="inline-start" /> : <Upload data-icon="inline-start" />}
            上传数据包
          </Button>
          <Button size="sm" onClick={() => { setEditScene(null); setSceneDialog(true) }}>
            <Plus data-icon="inline-start" /> 新增学习包
          </Button>
        </div>
      </div>

      {/* Scenes */}
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="flex items-center gap-2 text-base">
            <MapPin className="size-4" /> 学习包列表 ({filteredScenes.length})
          </CardTitle>
        </CardHeader>
        <CardContent className="p-0">
          {loading ? (
            <div className="space-y-2 p-4">
              {[1, 2, 3, 4, 5].map((i) => (
                <Skeleton key={i} className="h-14 w-full" />
              ))}
            </div>
          ) : filteredScenes.length === 0 ? (
            <div className="flex flex-col items-center py-16 text-center">
              <MapPin className="h-12 w-12 text-muted-foreground/30" />
              <p className="mt-4 text-sm font-medium text-muted-foreground">暂无学习包</p>
              <p className="mt-1 text-xs text-muted-foreground/60">新增后会显示在这里</p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead>
                  <tr className="border-b border-border bg-muted/40">
                    <th className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wider text-muted-foreground">学习包</th>
                    <th className="hidden px-4 py-3 text-left text-xs font-semibold uppercase tracking-wider text-muted-foreground md:table-cell">要求</th>
                    <th className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wider text-muted-foreground">付费</th>
                    <th className="hidden px-4 py-3 text-left text-xs font-semibold uppercase tracking-wider text-muted-foreground lg:table-cell">内容量</th>
                    <th className="px-4 py-3 text-right text-xs font-semibold uppercase tracking-wider text-muted-foreground">操作</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {pageItems.map((s) => (
                    <tr
                      key={s.id}
                      className="cursor-pointer transition-colors hover:bg-muted/30"
                      onClick={() => {
                        const next = new URLSearchParams(searchParams)
                        next.set('sceneId', s.id)
                        for (const key of TOPIC_EDITOR_QUERY_KEYS) next.delete(key)
                        setSearchParams(next, { replace: true })
                      }}
                    >
                      <td className="px-4 py-3">
                        <div className="flex min-w-0 flex-col gap-1.5">
                          <span className="truncate text-sm font-medium" title={s.title}>{s.title}</span>
                          <div className="flex flex-wrap items-center gap-1">
                            {s.category && (
                              <Badge className="bg-purple-100 text-[11px] text-purple-700">{s.category.name}</Badge>
                            )}
                            <Badge className="bg-blue-100 text-[11px] text-blue-700">
                              {packageTypeLabel(s.packageType)}
                            </Badge>
                            <Badge className="bg-emerald-100 text-[11px] text-emerald-700">
                              {contentModeLabel(s.contentMode)}
                            </Badge>
                            {s.groupId && (
                              <Badge variant="outline" className="text-[11px] text-muted-foreground">
                                {groupNameById.get(s.groupId) ?? '未命名系列'} · 第 {(s.sortOrder ?? 0) + 1} 包
                              </Badge>
                            )}
                          </div>
                        </div>
                      </td>
                      <td className="hidden px-4 py-3 md:table-cell">
                        <span className="text-xs text-muted-foreground">
                          {s.requiredOutputLevel}
                        </span>
                      </td>
                      <td className="px-4 py-3">
                        <div onClick={(e) => e.stopPropagation()}>
                          <Switch
                            checked={!s.isFree}
                            disabled={updatingId === s.id}
                            onCheckedChange={(checked) => handlePaidChange(s, checked)}
                            aria-label={s.isFree ? '设为付费' : '设为免费'}
                            title={s.isFree ? '点击设为付费' : '点击设为免费'}
                          />
                        </div>
                      </td>
                      <td className="hidden px-4 py-3 lg:table-cell">
                        <div className="flex flex-col gap-1.5">
                          <div className="flex flex-wrap items-center gap-1">
                            <Badge variant="outline" className="text-[11px] font-normal">词 {s.contentStats?.vocabCount ?? 0}</Badge>
                            <Badge variant="outline" className="text-[11px] font-normal">句块 {s.contentStats?.chunkCount ?? 0}</Badge>
                            <Badge variant="outline" className="text-[11px] font-normal">句型 {s.contentStats?.patternCount ?? 0}</Badge>
                          </div>
                          <span className="text-xs text-muted-foreground">
                            话题 {s._count?.trainingTopics ?? 0} · 练习 {s.contentStats?.exerciseCount ?? 0} 题
                            {s._count?.storyEpisodes ? ` · 故事 ${s._count.storyEpisodes}` : ''}
                          </span>
                        </div>
                      </td>
                      <td className="px-4 py-3 text-right">
                        <div className="flex justify-end gap-1">
                          <Button size="icon" variant="ghost" className="size-8" title="导出数据包"
                            disabled={exportingId === s.id}
                            onClick={async (e) => {
                              e.stopPropagation()
                              setExportingId(s.id)
                              try {
                                const buffer = await packageDataAdminApi.export(s.id)
                                const blob = new Blob([buffer], { type: 'application/zip' })
                                const url = URL.createObjectURL(blob)
                                const link = document.createElement('a')
                                link.href = url
                                link.download = `${s.packageType || 'daily'}-${(s.title || s.id).replace(/[^a-z0-9]+/g, '-').substring(0, 40)}.zip`
                                document.body.appendChild(link)
                                link.click()
                                link.remove()
                                URL.revokeObjectURL(url)
                                toast.success('导出成功')
                              } catch (err: any) {
                                toast.error(err?.message || '导出失败')
                              } finally {
                                setExportingId(null)
                              }
                            }}>
                            {exportingId === s.id ? <Loader2 className="size-3.5 animate-spin" /> : <Download className="size-3.5" />}
                          </Button>
                          <Button size="icon" variant="ghost" className="size-8" title="发送到任务中心执行内容准备"
                            disabled={updatingId === s.id}
                            onClick={async (e) => {
                              e.stopPropagation()
                              setUpdatingId(s.id)
                              try {
                                const result = await packageDataAdminApi.prepareContent(s.id)
                                notifyContentTask(result.taskId)
                                toast.success('已发送到任务中心', {
                                  action: { label: '查看', onClick: () => navigate('/admin/tasks') },
                                })
                              } catch (err: any) {
                                toast.error(err?.response?.data?.message || err?.message || '任务创建失败')
                              } finally {
                                setUpdatingId(null)
                              }
                            }}>
                            {updatingId === s.id ? <Loader2 className="size-3.5 animate-spin" /> : <Sparkles className="size-3.5" />}
                          </Button>
                          <Button size="icon" variant="ghost" className="size-8" title="重新上传覆盖数据"
                            disabled={updatingId === s.id}
                            onClick={(e) => {
                              e.stopPropagation()
                              const input = document.createElement('input')
                              input.type = 'file'
                              input.accept = '.zip'
                              input.onchange = () => {
                                const file = input.files?.[0]
                                if (!file) return
                                setPackageImportFile(file)
                                setPackageImportDialog(true)
                              }
                              input.click()
                            }}>
                            {updatingId === s.id ? <Loader2 className="size-3.5 animate-spin" /> : <RefreshCw className="size-3.5" />}
                          </Button>
                          <Button size="icon" variant="ghost" className="size-8"
                            onClick={(e) => { e.stopPropagation(); setEditScene(s); setSceneDialog(true) }}>
                            <Edit3 className="size-3.5" />
                          </Button>
                          <Button size="icon" variant="ghost" className="size-8 text-destructive"
                            disabled={deletingPackage}
                            onClick={(e) => { e.stopPropagation(); setDeletePackageTarget(s) }}>
                            <Trash2 className="size-3.5" />
                          </Button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <AdminPagination
            total={filteredScenes.length}
            page={Math.min(page, totalPages)}
            pageSize={pageSize}
            onPageChange={(nextPage) => updateListQuery({ page: String(nextPage) })}
            onPageSizeChange={(size) => updateListQuery({ pageSize: String(size), page: null })}
          />
        </CardContent>
      </Card>
      <Dialog
        open={Boolean(deletePackageTarget)}
        onOpenChange={(open) => { if (!open && !deletingPackage) setDeletePackageTarget(null) }}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Trash2 className="size-4 text-destructive" />
              确认删除学习包
            </DialogTitle>
            <DialogDescription>
              删除「{deletePackageTarget?.title}」会同时清理其中的话题、教学文档、练习、故事关卡和学习记录关联。此操作不可撤销。
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" disabled={deletingPackage} onClick={() => setDeletePackageTarget(null)}>取消</Button>
            <Button variant="destructive" disabled={deletingPackage} onClick={() => void handleDeletePackage()}>
              {deletingPackage && <Loader2 data-icon="inline-start" className="animate-spin" />}
              确认删除
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <PackageImportDialog
        key={packageImportDialog ? 'package-import-review-v2-open' : 'package-import-review-v2-closed'}
        file={packageImportFile}
        open={packageImportDialog}
        onOpenChange={(open) => {
          setPackageImportDialog(open)
          if (!open) {
            setPackageImportFile(null)
            if (uploadRef.current) uploadRef.current.value = ''
          }
        }}
        onImported={(res) => {
          notifyContentTask(res.contentPrepareTaskId)
          toast.success(`导入成功：${res.sceneTitle}（词汇${res.vocabCount}，话题${res.topicCount}）`)
          void load()
        }}
      />

      <CategoryDialog open={catDialog} onClose={() => setCatDialog(false)}
        edit={editCat} onSaved={load} />
      <SceneDialog open={sceneDialog} onClose={() => setSceneDialog(false)}
        edit={editScene} categories={categories} onSaved={load} />
    </div>
  )
}
