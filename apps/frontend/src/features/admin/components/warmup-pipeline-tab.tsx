import { useState, useEffect, useRef, useMemo } from 'react'
import { readQueryText, useAdminQueryPatch } from '@/features/admin/lib/admin-query'
import {
  ArrowLeftRight,
  AlertTriangle,
  BarChart3,
  Braces,
  ChevronDown,
  ChevronUp,
  CheckCircle2,
  FileText,
  Link2,
  Info,
  Layers,
  ListChecks,
  Loader2,
  Plus,
  Scissors,
  Sparkles,
  Trash2,
  X,
  Volume2,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Label } from '@/components/ui/label'
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Separator } from '@/components/ui/separator'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { cn } from '@/lib/cn'
import { toast } from 'sonner'
import { synthesizeAdminAudio } from '@/lib/admin-tts-helpers'
import { getSceneMaterialContext, type SceneMaterialContext } from '@/features/admin/api-content-admin'
import { inspectWarmupGroupDuplicates } from '@/features/admin/lib/warmup-pipeline-dedupe'
import {
  attachGeneratedWarmupMaterialRef,
  attachWarmupMaterialRef,
  attachWarmupMaterialRefs,
  bindWarmupMaterialRef,
  hasWarmupMaterialRef,
  resolveWarmupMaterialRef,
  warmupDeclaredTarget,
  warmupMaterialKindLabel,
  warmupMaterialRefInPool,
  type WarmupMaterialPool,
  type WarmupMaterialRef,
} from '@/features/admin/lib/warmup-material-ref'

import {
  ChunkSubstitutionForm,
  type ChunkSubstitutionItem,
} from './chunk-substitution-form'
import {
  VocabSentenceBuildingForm,
  type VocabSentenceBuildingItem,
} from './vocab-sentence-building-form'
import {
  SentenceDecompositionForm,
  type SentenceDecompositionItem,
} from './sentence-decomposition-form'
import {
  PatternDrillForm,
  type PatternDrillItem,
} from './pattern-drill-form'

export type WarmupPipelineItem = ChunkSubstitutionItem | VocabSentenceBuildingItem | SentenceDecompositionItem | PatternDrillItem

export interface WarmupPipelineData {
  version: number
  enabled: boolean
  pipeline: WarmupPipelineItem[]
  materialUsage?: WarmupMaterialUsage
}

export interface WarmupMaterialUsage {
  generatedAt: string
  usedRefs: {
    vocabIds: string[]
    chunkIds: string[]
    patternIds: string[]
  }
  totals: {
    vocabs: Array<{ id: string; word: string; meaning?: string; count: number; tier?: 'core' | 'ext' | 'carry' }>
    chunks: Array<{ id: string; text: string; meaning?: string; count: number }>
    patterns: Array<{ id: string; pattern: string; meaning?: string; count: number }>
  }
  itemStats: Array<{
    id: string
    type: WarmupPipelineItem['type']
    title?: string
    vocabs: Array<{ id: string; word: string; meaning?: string; tier?: 'core' | 'ext' | 'carry'; count: number }>
    chunks: Array<{ id: string; text: string; meaning?: string; count: number }>
    patterns: Array<{ id: string; pattern: string; meaning?: string; count: number }>
  }>
}

interface Props {
  value: WarmupPipelineData
  onChange: (value: WarmupPipelineData) => void
  /** 学习包 id：用于后端按引用表计算组顺序约束（后序包知识点排除 / 前序包复习） */
  sceneId?: string
  topicId?: string
  vocabs?: { id: string; word: string; meaning: string; tier?: 'core' | 'ext' | 'carry' }[]
  chunks?: { id: string; text: string; meaning: string }[]
  patterns?: { id: string; pattern: string; meaning?: string }[]
  topicTitle?: string
  difficulty?: string
}

type WarmupQualityReview = {
  itemId: string
  severity: 'high' | 'medium' | 'low'
  summary: string
  issues: string[]
  replacement: WarmupPipelineItem
}

let _idCounter = Date.now()
const genId = () => `warmup_${++_idCounter}`

const itemTypeOptions: Array<{
  type: WarmupPipelineItem['type']
  label: string
  description: string
  icon: typeof ArrowLeftRight
}> = [
  {
    type: 'chunk_substitution',
    label: '句块替换',
    description: '中英互换，把词或句块练成可输出表达。',
    icon: ArrowLeftRight,
  },
  {
    type: 'vocab_sentence_building',
    label: '一词多句',
    description: '围绕核心词汇，用多种句式做输出变化。',
    icon: Layers,
  },
  {
    type: 'sentence_decomposition',
    label: '句子拆解',
    description: '从核心句逐级扩展，训练长句组织能力。',
    icon: FileText,
  },
  {
    type: 'pattern_drill',
    label: '句型操练',
    description: '固定句型框架加可变槽位，练快速套用。',
    icon: Braces,
  },
]

const WARMUP_BATCH_AI_TIMEOUT_MS = 300_000
type ValidationTone = 'ok' | 'warn' | 'error'

const warmupPoolPracticeTargets = (poolSize: number) => {
  if (poolSize <= 0) {
    return { minSteps: 3, maxSteps: 6, minQuestions: 6, recMinQuestions: 8, maxQuestions: 18 }
  }
  return {
    minSteps: 3,
    maxSteps: Math.max(6, poolSize + 4),
    minQuestions: Math.max(6, poolSize * 2),
    recMinQuestions: Math.max(8, poolSize * 2),
    maxQuestions: Math.max(18, poolSize * 4),
  }
}

type ValidationFilter = 'all' | 'coverage' | 'zh_chunk' | 'en_chunk' | 'pattern' | 'single' | 'surplus'

interface ValidationItem {
  id: string
  label: string
  detail: string
  tone: ValidationTone
  filter?: ValidationFilter
}

function newChunkSubstitution(): ChunkSubstitutionItem {
  return {
    id: genId(),
    type: 'chunk_substitution',
    title: '',
    chunk: '',
    chunkMeaning: '',
    direction: 'zh_to_en',
    kind: 'chunk',
    items: [{ zh: '', answer: '' }],
  }
}

function newVocabSentenceBuilding(): VocabSentenceBuildingItem {
  return {
    id: genId(),
    type: 'vocab_sentence_building',
    title: '',
    vocabWord: '',
    vocabMeaning: '',
    direction: 'zh_to_en',
    patterns: [{ chunk: '', items: [{ zh: '', answer: '' }] }],
  }
}

function newSentenceDecomposition(): SentenceDecompositionItem {
  return {
    id: genId(),
    type: 'sentence_decomposition',
    title: '',
    fullSentence: '',
    fullSentenceZh: '',
    levels: [],
  }
}

function newPatternDrill(): PatternDrillItem {
  return {
    id: genId(),
    type: 'pattern_drill',
    title: '',
    pattern: '',
    patternMeaning: '',
    direction: 'zh_to_en',
    items: [{ zh: '', answer: '' }],
  }
}

type HintableWarmupItem = ChunkSubstitutionItem['items'][number]
  | VocabSentenceBuildingItem['patterns'][number]['items'][number]
  | PatternDrillItem['items'][number]

const looksEnglish = (text?: string) => /[A-Za-z]/.test(text ?? '')

const isLegacyEnToZhItem = (item: HintableWarmupItem, direction?: string) => (
  direction === 'en_to_zh' && !item.en && looksEnglish(item.answer) && Boolean(item.zh)
)

const getPromptText = (item: HintableWarmupItem, direction?: string) => {
  if (direction !== 'en_to_zh') return item.zh ?? item.en ?? ''
  if (item.en) return item.en
  if (isLegacyEnToZhItem(item, direction)) return item.answer
  return item.zh ?? item.answer ?? ''
}

const getAnswerText = (item: HintableWarmupItem, direction?: string) => {
  if (direction !== 'en_to_zh') return item.answer ?? ''
  if (item.en) return item.answer ?? item.zh ?? ''
  if (isLegacyEnToZhItem(item, direction)) return item.zh ?? ''
  return item.answer ?? ''
}

const normalizeForUsage = (value: string) => value
  .toLowerCase()
  .replace(/[’‘]/g, "'")
  .replace(/\s+/g, ' ')
  .trim()

const warmupPracticeCount = (item: WarmupPipelineItem) => {
  if (item.type === 'sentence_decomposition') return item.levels.length
  if (item.type === 'vocab_sentence_building') {
    return item.patterns.reduce((sum, pattern) => sum + pattern.items.length, 0)
  }
  return item.items.length
}

const warmupGroupTargetKey = (item: WarmupPipelineItem) => {
  if (item.materialRef?.id) return `${item.type}|${item.materialRef.kind}|${item.materialRef.id}`
  if (item.type === 'chunk_substitution') {
    return `${item.type}|${item.direction ?? 'zh_to_en'}|${item.kind ?? 'chunk'}|${normalizeForUsage(item.chunk)}`
  }
  if (item.type === 'pattern_drill') {
    return `${item.type}|${item.direction ?? 'zh_to_en'}|${normalizeForUsage(item.pattern)}`
  }
  if (item.type === 'vocab_sentence_building') {
    return `${item.type}|${normalizeForUsage(item.vocabWord)}`
  }
  return `${item.type}|${item.sourceKind ?? 'any'}|${normalizeForUsage(item.sourceText || item.fullSentence)}`
}

const toWarmupMaterialPool = (
  vocabs: { id: string; word: string }[],
  chunks: { id: string; text: string }[],
  patterns: { id: string; pattern: string }[],
): WarmupMaterialPool => ({ vocabs, chunks, patterns })

const getWarmupItemText = (item: WarmupPipelineItem) => {
  if (item.type === 'sentence_decomposition') {
    return [item.title, item.sourceText, item.fullSentence, item.fullSentenceZh, ...item.levels.flatMap((level) => [level.en, level.zh, level.hint])].join('\n')
  }
  if (item.type === 'vocab_sentence_building') {
    return [
      item.vocabWord,
      item.vocabMeaning,
      ...item.patterns.flatMap((pattern) => [
        pattern.chunk,
        ...pattern.items.flatMap((it) => [getPromptText(it, item.direction), getAnswerText(it, item.direction), it.hint]),
      ]),
    ].join('\n')
  }
  if (item.type === 'chunk_substitution') {
    return [item.chunk, item.chunkMeaning, ...item.items.flatMap((it) => [getPromptText(it, item.direction), getAnswerText(it, item.direction), it.hint])].join('\n')
  }
  return [item.pattern, item.patternMeaning, ...item.items.flatMap((it) => [getPromptText(it, item.direction), getAnswerText(it, item.direction), it.hint])].join('\n')
}

/** A structured review card makes it possible to compare actual learner-facing
 * prompts, answers and hints instead of an undifferentiated text blob. */
function WarmupExerciseSnapshot({ item, variant }: { item: WarmupPipelineItem; variant: 'before' | 'after' }) {
  const target = item.type === 'chunk_substitution' ? item.chunk
    : item.type === 'pattern_drill' ? item.pattern
      : item.type === 'vocab_sentence_building' ? item.vocabWord
        : item.sourceText || item.fullSentence
  const type = item.type === 'chunk_substitution' ? (item.kind === 'word' ? '单词替换' : '句块替换')
    : item.type === 'pattern_drill' ? '句型操练'
      : item.type === 'vocab_sentence_building' ? '一词多句'
        : '句子拆解'
  const itemCount = item.type === 'sentence_decomposition' ? item.levels.length
    : item.type === 'vocab_sentence_building' ? item.patterns.reduce((total, pattern) => total + pattern.items.length, 0)
      : item.items.length
  const rows = item.type === 'sentence_decomposition'
    ? [{ prompt: '完整句', value: item.fullSentence }, { prompt: '中文意思', value: item.fullSentenceZh }, ...item.levels.map((level) => ({ prompt: `${level.label || `第 ${level.level} 层`} · 英文`, value: level.en, secondary: level.zh }))]
    : item.type === 'vocab_sentence_building'
      ? item.patterns.flatMap((pattern, patternIndex) => pattern.items.map((entry, entryIndex) => ({
          prompt: `练习 ${patternIndex + 1}-${entryIndex + 1} · ${item.direction === 'en_to_zh' ? '英文题干' : '中文题干'}`,
          value: getPromptText(entry, item.direction), answer: getAnswerText(entry, item.direction), hint: entry.hint,
        })))
      : item.items.map((entry, index) => ({
          prompt: `练习 ${index + 1} · ${item.direction === 'en_to_zh' ? '英文题干' : '中文题干'}`,
          value: getPromptText(entry, item.direction), answer: getAnswerText(entry, item.direction), hint: entry.hint,
        }))
  const color = variant === 'before'
    ? 'border-rose-200 bg-rose-50/35 dark:border-rose-900 dark:bg-rose-950/10'
    : 'border-emerald-200 bg-emerald-50/35 dark:border-emerald-900 dark:bg-emerald-950/10'
  const label = variant === 'before' ? '原练习题目' : '建议替换后'
  return <section className={cn('min-w-0 rounded-xl border p-3', color)}>
    <p className="mb-2 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">{label}</p>
    {/* Mirrors the saved exercise-list row: title → count → type/direction. */}
    <div className="mb-3 rounded-lg border border-border/70 bg-background/80">
      <div className="flex min-w-0 items-center gap-2 px-2.5 py-2">
        <span className={cn('flex size-5 shrink-0 items-center justify-center rounded-full text-[10px] font-semibold', variant === 'before' ? 'bg-rose-100 text-rose-700' : 'bg-emerald-100 text-emerald-700')}>{variant === 'before' ? '原' : '新'}</span>
        <span className="min-w-0 flex-1"><span className="block truncate text-xs font-medium">{item.title || type}</span><span className="mt-0.5 block truncate text-[10px] text-muted-foreground">{type}{'direction' in item ? ` · ${item.direction === 'en_to_zh' ? '英→中' : '中→英'}` : ''}</span></span>
        <Badge variant="outline" className="shrink-0 px-1.5 text-[10px]">{itemCount} 题</Badge>
      </div>
      <div className="border-t border-border/50 px-2.5 py-1.5 text-[10px] text-muted-foreground">目标材料：<span className="font-medium text-foreground">{target || '未标记'}</span></div>
    </div>
    <div className="space-y-2.5">
      {rows.map((row, index) => <div key={index} className="rounded-lg border border-current/10 bg-background/70 p-2.5 shadow-sm">
        <p className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">{row.prompt}</p>
        <p className="mt-1 whitespace-pre-wrap text-sm leading-6">{row.value || '—'}</p>
        {'answer' in row && <><p className="mt-2 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">标准答案</p><p className="mt-0.5 whitespace-pre-wrap text-sm leading-6">{row.answer || '—'}</p></>}
        {'secondary' in row && row.secondary && <p className="mt-1 text-xs text-muted-foreground">{row.secondary}</p>}
        {'hint' in row && row.hint && <p className="mt-2 rounded bg-muted/60 px-2 py-1 text-xs text-muted-foreground">提示：{row.hint}</p>}
      </div>)}
    </div>
  </section>
}

const normalizeDedupeText = (value?: string) => normalizeForUsage(value ?? '')
  .replace(/[^a-z0-9\u4e00-\u9fa5\s]/g, ' ')
  .replace(/\s+/g, ' ')
  .trim()

const dedupeTokens = (value: string) => new Set(normalizeDedupeText(value).split(/\s+/).filter((token) => token.length > 1))

const similarityScore = (left: string, right: string) => {
  const a = dedupeTokens(left)
  const b = dedupeTokens(right)
  if (!a.size || !b.size) return 0
  const intersection = [...a].filter((token) => b.has(token)).length
  return intersection / Math.max(a.size, b.size)
}

const isSimilarExercise = (left: string, right: string) => {
  if (!left || !right) return false
  if (left === right) return true
  return similarityScore(left, right) >= 0.86
}

const exerciseSignature = (item: HintableWarmupItem, direction?: string) => [
  normalizeDedupeText(getPromptText(item, direction)),
  normalizeDedupeText(getAnswerText(item, direction)),
].filter(Boolean).join(' => ')

function compactWarmupPipeline(pipeline: WarmupPipelineItem[]) {
  let removedCount = 0

  const keepUniqueExercises = <T extends HintableWarmupItem>(
    items: T[],
    globalSigs: string[],
    direction?: string,
    minKeep = 2,
  ) => {
    const kept: T[] = []
    const localSigs: string[] = []
    for (const item of items) {
      const signature = exerciseSignature(item, direction)
      const duplicate = signature
        ? [...localSigs, ...globalSigs].some((existing) => isSimilarExercise(signature, existing))
        : false
      if (duplicate && kept.length >= minKeep) {
        removedCount += 1
        continue
      }
      kept.push(item)
      if (signature) localSigs.push(signature)
    }
    // Return kept items AND their signatures (to feed into global tracking)
    return { kept, sigs: localSigs }
  }

  // ── Phase 1: Merge same-type groups with same target material ──
  const mergeKey = (item: WarmupPipelineItem): string | null => {
    if (item.type === 'sentence_decomposition') return null // never merge
    if (item.type === 'chunk_substitution') {
      return `${item.type}|${item.direction ?? 'zh_to_en'}|${normalizeForUsage(item.chunk)}|${item.kind ?? 'chunk'}`
    }
    if (item.type === 'pattern_drill') {
      return `${item.type}|${item.direction ?? 'zh_to_en'}|${normalizeForUsage(item.pattern)}`
    }
    if (item.type === 'vocab_sentence_building') {
      return `${item.type}|${normalizeForUsage(item.vocabWord)}`
    }
    return null
  }

  const merged = new Map<string, WarmupPipelineItem>()
  const mergeOrder: string[] = []

  for (const item of pipeline) {
    const key = mergeKey(item)
    if (key === null) {
      mergeOrder.push(`__sole__${item.id}`)
      merged.set(`__sole__${item.id}`, item)
      continue
    }

    const existing = merged.get(key)
    if (!existing) {
      mergeOrder.push(key)
      merged.set(key, item)
      continue
    }

    // Merge items from item into existing (just concatenate, dedup in Phase 2)
    if (existing.type === 'chunk_substitution' && item.type === 'chunk_substitution') {
      merged.set(key, { ...existing, items: [...existing.items, ...item.items] })
    } else if (existing.type === 'pattern_drill' && item.type === 'pattern_drill') {
      merged.set(key, { ...existing, items: [...existing.items, ...item.items] })
    } else if (existing.type === 'vocab_sentence_building' && item.type === 'vocab_sentence_building') {
      const allPatterns = [...existing.patterns, ...item.patterns]
      const patternMap = new Map<string, (typeof allPatterns)[number]>()
      for (const p of allPatterns) {
        const pk = normalizeForUsage(p.chunk)
        const ep = patternMap.get(pk)
        if (ep) {
          patternMap.set(pk, { ...ep, items: [...ep.items, ...p.items] })
        } else {
          patternMap.set(pk, p)
        }
      }
      merged.set(key, {
        ...existing,
        patterns: [...patternMap.values()].filter((p) => p.items.length > 0),
      })
    }
  }

  let nextPipeline = mergeOrder.map((key) => merged.get(key)!).filter(Boolean)

  // ── Phase 2: Fresh intra-group dedup on merged result ──
  const globalSignatures: string[] = []

  nextPipeline = nextPipeline.map((item) => {
    if (item.type === 'chunk_substitution' || item.type === 'pattern_drill') {
      const { kept } = keepUniqueExercises(item.items, globalSignatures, item.direction, Math.min(2, item.items.length))
      globalSignatures.push(...kept.map((it) => exerciseSignature(it, item.direction)).filter(Boolean))
      return { ...item, items: kept }
    }
    if (item.type === 'vocab_sentence_building') {
      const nextPatterns = item.patterns.map((pattern) => {
        const { kept } = keepUniqueExercises(pattern.items, globalSignatures, item.direction, Math.min(2, pattern.items.length))
        globalSignatures.push(...kept.map((it) => exerciseSignature(it, item.direction)).filter(Boolean))
        return { ...pattern, items: kept }
      }).filter((pattern) => pattern.items.length > 0)
      return { ...item, patterns: nextPatterns }
    }
    return item
  }).filter((item) => {
    if (item.type === 'vocab_sentence_building') return item.patterns.length > 0
    return true
  })

  return { pipeline: nextPipeline, removedCount }
}

export function buildWarmupMaterialUsage(
  value: WarmupPipelineData,
  vocabs: { id: string; word: string; meaning?: string; tier?: 'core' | 'ext' | 'carry' }[] = [],
  chunks: { id: string; text: string; meaning?: string }[] = [],
  patterns: { id: string; pattern: string; meaning?: string }[] = [],
): WarmupMaterialUsage {
  const pool = toWarmupMaterialPool(vocabs, chunks, patterns)
  const itemStats = (value.pipeline ?? []).map((item) => {
    const ref = resolveWarmupMaterialRef(item, pool)
    const count = ref ? Math.max(1, warmupPracticeCount(item)) : 0
    const vocab = ref?.kind === 'vocab' ? vocabs.find((entry) => entry.id === ref.id) : undefined
    const chunk = ref?.kind === 'chunk' ? chunks.find((entry) => entry.id === ref.id) : undefined
    const pattern = ref?.kind === 'pattern' ? patterns.find((entry) => entry.id === ref.id) : undefined
    return {
      id: item.id,
      type: item.type,
      title: item.title,
      vocabs: vocab ? [{ id: vocab.id, word: vocab.word, meaning: vocab.meaning, tier: vocab.tier, count }] : [],
      chunks: chunk ? [{ id: chunk.id, text: chunk.text, meaning: chunk.meaning, count }] : [],
      patterns: pattern ? [{ id: pattern.id, pattern: pattern.pattern, meaning: pattern.meaning, count }] : [],
    }
  })

  const totals = {
    vocabs: vocabs.map((vocab) => ({
      id: vocab.id,
      word: vocab.word,
      meaning: vocab.meaning,
      tier: vocab.tier,
      count: itemStats.reduce((sum, stat) => sum + (stat.vocabs.find((entry) => entry.id === vocab.id)?.count ?? 0), 0),
    })),
    chunks: chunks.map((chunk) => ({
      id: chunk.id,
      text: chunk.text,
      meaning: chunk.meaning,
      count: itemStats.reduce((sum, stat) => sum + (stat.chunks.find((entry) => entry.id === chunk.id)?.count ?? 0), 0),
    })),
    patterns: patterns.map((pattern) => ({
      id: pattern.id,
      pattern: pattern.pattern,
      meaning: pattern.meaning,
      count: itemStats.reduce((sum, stat) => sum + (stat.patterns.find((entry) => entry.id === pattern.id)?.count ?? 0), 0),
    })),
  }

  return {
    generatedAt: new Date().toISOString(),
    usedRefs: {
      vocabIds: totals.vocabs.filter((entry) => entry.count > 0).map((entry) => entry.id),
      chunkIds: totals.chunks.filter((entry) => entry.count > 0).map((entry) => entry.id),
      patternIds: totals.patterns.filter((entry) => entry.count > 0).map((entry) => entry.id),
    },
    totals,
    itemStats,
  }
}

export function WarmupPipelineTab({
  value,
  onChange,
  sceneId,
  topicId,
  vocabs = [],
  chunks = [],
  patterns = [],
  topicTitle,
  difficulty,
}: Props) {
  const [local, setLocal] = useState<WarmupPipelineData>(value)
  const [selectedItemId, setSelectedItemId] = useState<string | null>(value.pipeline[0]?.id ?? null)
  const { searchParams, updateQuery } = useAdminQueryPatch()
  const listView = searchParams.get('warmupView') === 'materials' ? 'materials' as const : 'groups' as const
  const typeFilterRaw = readQueryText(searchParams.get('warmupType'), 'all')
  const typeFilter = (['all', 'chunk_substitution', 'vocab_sentence_building', 'sentence_decomposition', 'pattern_drill'].includes(typeFilterRaw)
    ? typeFilterRaw
    : 'all') as 'all' | WarmupPipelineItem['type']
  const unlinkedOnly = searchParams.get('warmupUnlinked') === '1'
  const setListView = (next: 'groups' | 'materials') => updateQuery({ warmupView: next }, { warmupView: 'groups' })
  const setTypeFilter = (next: 'all' | WarmupPipelineItem['type']) => updateQuery({ warmupType: next }, { warmupType: 'all' })
  const setUnlinkedOnly = (next: boolean | ((current: boolean) => boolean)) => {
    const value = typeof next === 'function' ? next(unlinkedOnly) : next
    updateQuery({ warmupUnlinked: value ? '1' : null })
  }
  const materialScope = searchParams.get('warmupScope') === 'missing' ? 'missing' as const : 'all' as const
  const materialKindRaw = readQueryText(searchParams.get('warmupKind'))
  const materialId = readQueryText(searchParams.get('warmupMaterial'))
  const materialFilter = useMemo(() => {
    if (!materialId || (materialKindRaw !== 'vocab' && materialKindRaw !== 'chunk' && materialKindRaw !== 'pattern')) return null
    const label = materialKindRaw === 'vocab'
      ? (vocabs.find((item) => item.id === materialId)?.word ?? materialId)
      : materialKindRaw === 'chunk'
        ? (chunks.find((item) => item.id === materialId)?.text ?? materialId)
        : (patterns.find((item) => item.id === materialId)?.pattern ?? materialId)
    return { kind: materialKindRaw, id: materialId, label }
  }, [chunks, materialId, materialKindRaw, patterns, vocabs])
  const issueFilterRaw = readQueryText(searchParams.get('warmupIssue'))
  const issueFilter = (['all', 'coverage', 'zh_chunk', 'en_chunk', 'pattern', 'single', 'surplus'].includes(issueFilterRaw)
    ? issueFilterRaw
    : null) as ValidationFilter | null
  const setMaterialScope = (next: 'all' | 'missing') => updateQuery({ warmupScope: next }, { warmupScope: 'all' })
  const setMaterialFilter = (next: { kind: 'vocab' | 'chunk' | 'pattern'; id: string; label: string } | null) => {
    updateQuery({ warmupKind: next?.kind ?? null, warmupMaterial: next?.id ?? null })
  }
  const setIssueFilter = (next: ValidationFilter | null | ((current: ValidationFilter | null) => ValidationFilter | null)) => {
    const value = typeof next === 'function' ? next(issueFilter) : next
    updateQuery({ warmupIssue: value })
  }
  const [validationOpen, setValidationOpen] = useState(false)
  const [aiGeneratingMissing, setAiGeneratingMissing] = useState(false)
  const [exampleGeneratorOpen, setExampleGeneratorOpen] = useState(false)
  const [exampleSentences, setExampleSentences] = useState('')
  const [exampleGroupCount, setExampleGroupCount] = useState(1)
  const [aiHintingAll, setAiHintingAll] = useState(false)
  const [aiAudioAll, setAiAudioAll] = useState(false)
  const [compacting, setCompacting] = useState(false)
  const [bindingMaterialRefs, setBindingMaterialRefs] = useState(false)
  // AI may return several groups in one response, but only one is put into the
  // editable form at a time. This makes the author explicitly approve each
  // group before seeing the next one.
  const [reviewingItemId, setReviewingItemId] = useState<string | null>(null)
  const [reviewQueue, setReviewQueue] = useState<WarmupPipelineItem[]>([])
  const [qualityChecking, setQualityChecking] = useState(false)
  const [qualityReviews, setQualityReviews] = useState<WarmupQualityReview[]>([])
  const [qualityReviewIndex, setQualityReviewIndex] = useState(0)
  const [qualityDialogOpen, setQualityDialogOpen] = useState(false)
  const [materialContext, setMaterialContext] = useState<SceneMaterialContext | null>(null)
  const prevIdsRef = useRef<string>('')
  const localRef = useRef<WarmupPipelineData>(value)
  const generationSessionRef = useRef(false)
  const previousBatchMissingRef = useRef<number | null>(null)
  const noProgressBatchesRef = useRef(0)

  // 组顺序约束上下文（前序/后序包知识点），用于材料池展示
  useEffect(() => {
    let cancelled = false
    if (!sceneId) {
      setMaterialContext(null)
      return
    }
    setMaterialContext(null)
    getSceneMaterialContext(sceneId)
      .then((context) => { if (!cancelled) setMaterialContext(context) })
      .catch(() => { /* 非关键信息，失败静默 */ })
    return () => { cancelled = true }
  }, [sceneId])

  useEffect(() => {
    localRef.current = value
    setLocal(value)
    const ids = value.pipeline.map(item => item.id)
    const currentIds = ids.join(',')
    if (currentIds !== prevIdsRef.current) {
      prevIdsRef.current = currentIds
      setSelectedItemId((current) => current && ids.includes(current) ? current : ids[0] ?? null)
    }
  }, [value])

  const materialPool = toWarmupMaterialPool(vocabs, chunks, patterns)

  const commit = (patch: Partial<WarmupPipelineData>) => {
    const base = { ...localRef.current, ...patch }
    const pipeline = attachWarmupMaterialRefs(base.pipeline ?? [], materialPool) as WarmupPipelineItem[]
    const next = {
      ...base,
      pipeline,
      materialUsage: buildWarmupMaterialUsage({ ...base, pipeline }, vocabs, chunks, patterns),
    }
    localRef.current = next
    setLocal(next)
    onChange(next)
  }

  const updateItem = (idx: number, item: WarmupPipelineItem) => {
    const next = [...local.pipeline]
    next[idx] = hasWarmupMaterialRef(item) ? attachWarmupMaterialRef(item, materialPool) : item
    commit({ pipeline: next })
  }

  const materialUsageStats = useMemo(
    () => buildWarmupMaterialUsage(local, vocabs, chunks, patterns),
    [local, vocabs, chunks, patterns],
  )
  const materialCoverage = materialUsageStats.usedRefs

  const generationContext = useMemo(() => ({
    topicTitle: topicTitle?.trim() || undefined,
    difficulty: difficulty || undefined,
    materials: {
      vocabs: vocabs.map((vocab) => ({ id: vocab.id, word: vocab.word, meaning: vocab.meaning, tier: vocab.tier })),
      chunks: chunks.map((chunk) => ({ id: chunk.id, text: chunk.text, meaning: chunk.meaning })),
      patterns: patterns.map((pattern) => ({ id: pattern.id, pattern: pattern.pattern, meaning: pattern.meaning })),
    },
    usedRefs: materialCoverage,
  }), [topicTitle, difficulty, vocabs, chunks, patterns, materialCoverage])

  const deleteItem = (idx: number) => {
    const deletedId = local.pipeline[idx]?.id
    const next = local.pipeline.filter((_, i) => i !== idx)
    commit({ pipeline: next })
    if (selectedItemId === deletedId) {
      setSelectedItemId(next[Math.min(idx, next.length - 1)]?.id ?? null)
    }
  }

  const addItem = (type: WarmupPipelineItem['type']) => {
    let item: WarmupPipelineItem
    if (type === 'chunk_substitution') item = newChunkSubstitution()
    else if (type === 'vocab_sentence_building') item = newVocabSentenceBuilding()
    else if (type === 'sentence_decomposition') item = newSentenceDecomposition()
    else item = newPatternDrill()
    commit({ pipeline: [...local.pipeline, item] })
    setSelectedItemId(item.id)
    setListView('groups')
    setTypeFilter('all')
    setMaterialFilter(null)
  }

  const moveItem = (idx: number, dir: -1 | 1) => {
    const next = [...local.pipeline]
    const target = idx + dir
    if (target < 0 || target >= next.length) return
    ;[next[idx], next[target]] = [next[target], next[idx]]
    commit({ pipeline: next })
  }

  const compactDuplicates = (showToast = true) => {
    console.log('[compactDuplicates] clicked, pipeline length:', local.pipeline.length)
    if (compacting) {
      console.log('[compactDuplicates] already compacting, skip')
      return { pipeline: local.pipeline, removedCount: 0 }
    }
    setCompacting(true)
    try {
      const t0 = performance.now()
      const result = compactWarmupPipeline(local.pipeline)
      console.log('[compactDuplicates] done in', (performance.now() - t0).toFixed(1), 'ms, removed:', result.removedCount,
        'before:', local.pipeline.length, 'after:', result.pipeline.length)
      if (!result.removedCount) {
        const merged = result.pipeline.length !== local.pipeline.length
        const msg = merged
          ? `已合并 ${local.pipeline.length - result.pipeline.length} 个重复题组，未发现需要去重的题目`
          : '没有发现需要压缩的重复题目'
        if (showToast) toast.success(msg)
        commit({ pipeline: result.pipeline })
        return result
      }
      commit({ pipeline: result.pipeline })
      if (showToast) toast.success(`已去掉 ${result.removedCount} 条重复/相似题目`)
      return result
    } catch (err: any) {
      const msg = `去重压缩失败: ${err?.message || '未知错误'}`
      console.error('[compactDuplicates] error:', err)
      if (showToast) toast.error(msg)
      return { pipeline: local.pipeline, removedCount: 0 }
    } finally {
      setCompacting(false)
    }
  }

  const keepEnglishHint = (nextHint: unknown, previousHint?: string) => {
    const generated = String(nextHint ?? '').trim()
    if (generated) return generated
    const previous = String(previousHint ?? '').trim()
    return /[\u4e00-\u9fff]/.test(previous) ? '' : previous
  }

  const generateAllHints = async () => {
    const hintableCount = local.pipeline.reduce((sum, item) => {
      if (item.type === 'sentence_decomposition') return sum + item.levels.length
      if (item.type === 'vocab_sentence_building') {
        return sum + item.patterns.reduce((inner, pattern) => inner + pattern.items.length, 0)
      }
      return sum + item.items.length
    }, 0)

    if (!hintableCount) {
      toast.error('当前话题还没有可生成提示的题目')
      return
    }

    setAiHintingAll(true)
    try {
      const { post } = await import('@/lib/request')
      let appliedCount = 0
      const nextPipeline: WarmupPipelineItem[] = []

      for (const item of local.pipeline) {
        if (item.type === 'chunk_substitution') {
          if (!item.chunk || !item.items.length) {
            nextPipeline.push(item)
            continue
          }
          const direction = item.direction ?? 'zh_to_en'
          const res: any = await post('/practice-ai/generate-drills', {
            type: 'chunk_substitution',
            keyword: item.chunk,
            meaning: item.chunkMeaning || '',
            direction,
            kind: item.kind ?? 'chunk',
            generateHints: true,
            itemCount: item.items.length,
            items: item.items.map((it) => (
              direction === 'en_to_zh'
                ? { en: getPromptText(it, direction), answer: getAnswerText(it, direction) }
                : { zh: getPromptText(it, direction), answer: getAnswerText(it, direction) }
            )),
            ...generationContext,
          })
          const hints = Array.isArray(res?.hints) ? res.hints : []
          appliedCount += hints.filter(Boolean).length
          nextPipeline.push({
            ...item,
            items: item.items.map((it, index) => ({ ...it, hint: keepEnglishHint(hints[index], it.hint) })),
          })
          continue
        }

        if (item.type === 'pattern_drill') {
          if (!item.pattern || !item.items.length) {
            nextPipeline.push(item)
            continue
          }
          const direction = item.direction ?? 'zh_to_en'
          const res: any = await post('/practice-ai/generate-drills', {
            type: 'pattern_drill',
            keyword: item.pattern,
            meaning: item.patternMeaning || '',
            direction,
            generateHints: true,
            itemCount: item.items.length,
            items: item.items.map((it) => (
              direction === 'en_to_zh'
                ? { en: getPromptText(it, direction), answer: getAnswerText(it, direction) }
                : { zh: getPromptText(it, direction), answer: getAnswerText(it, direction) }
            )),
            ...generationContext,
          })
          const hints = Array.isArray(res?.hints) ? res.hints : []
          appliedCount += hints.filter(Boolean).length
          nextPipeline.push({
            ...item,
            items: item.items.map((it, index) => ({ ...it, hint: keepEnglishHint(hints[index], it.hint) })),
          })
          continue
        }

        if (item.type === 'vocab_sentence_building') {
          const allItems = item.patterns.flatMap((pattern) => pattern.items)
          if (!item.vocabWord || !allItems.length) {
            nextPipeline.push(item)
            continue
          }
          const direction = item.direction ?? 'zh_to_en'
          const res: any = await post('/practice-ai/generate-drills', {
            type: 'vocab_sentence_building',
            keyword: item.vocabWord,
            meaning: item.vocabMeaning || '',
            direction,
            generateHints: true,
            itemCount: allItems.length,
            items: allItems.map((it) => (
              direction === 'en_to_zh'
                ? { en: getPromptText(it, direction), answer: getAnswerText(it, direction) }
                : { zh: getPromptText(it, direction), answer: getAnswerText(it, direction) }
            )),
            ...generationContext,
          })
          const hints = Array.isArray(res?.hints) ? res.hints : []
          appliedCount += hints.filter(Boolean).length
          let hintIndex = 0
          nextPipeline.push({
            ...item,
            patterns: item.patterns.map((pattern) => ({
              ...pattern,
              items: pattern.items.map((it) => ({ ...it, hint: keepEnglishHint(hints[hintIndex++], it.hint) })),
            })),
          })
          continue
        }

        if (item.type === 'sentence_decomposition') {
          if (!item.levels.length) {
            nextPipeline.push(item)
            continue
          }
          const res: any = await post('/practice-ai/generate-drills', {
            type: 'sentence_decomposition',
            keyword: item.sourceText || '',
            direction: 'zh_to_en',
            generateHints: true,
            itemCount: item.levels.length,
            items: item.levels.map((level) => ({ zh: level.zh, en: level.en, answer: level.en })),
            ...generationContext,
          })
          const hints = Array.isArray(res?.hints) ? res.hints : []
          appliedCount += hints.filter(Boolean).length
          nextPipeline.push({
            ...item,
            levels: item.levels.map((level, index) => ({ ...level, hint: keepEnglishHint(hints[index], level.hint) })),
          })
          continue
        }

        nextPipeline.push(item)
      }

      commit({ pipeline: nextPipeline })
      if (appliedCount) toast.success(`已为 ${appliedCount} 道题生成 AI 提示`)
      else toast.error('AI 未返回教学提示，请检查题目内容后重试')
    } catch (err: any) {
      toast.error(err?.message || '批量生成 AI 提示失败')
    } finally {
      setAiHintingAll(false)
    }
  }

  const generateMissingPracticeItems = async (
    continuing = false,
    exampleInput?: { sentences: string[]; groupCount: number },
    expandExisting = false,
    expandFocus?: 'zh_to_en' | 'en_to_zh' | 'pattern_drill',
  ) => {
    const isExampleVariation = Boolean(exampleInput?.sentences.length)
    const isPracticeExpand = expandExisting && !isExampleVariation
    if (reviewingItemId && !continuing) {
      toast.error('请先审核当前 AI 题组，再继续生成')
      return
    }
    const pipelineSnapshot = localRef.current.pipeline
    const usageSnapshot = buildWarmupMaterialUsage(localRef.current, vocabs, chunks, patterns)
    const currentZhItems = pipelineSnapshot
      .filter((item): item is ChunkSubstitutionItem => item.type === 'chunk_substitution' && item.direction === 'zh_to_en')
      .reduce((sum, item) => sum + item.items.length, 0)
    const currentEnItems = pipelineSnapshot
      .filter((item): item is ChunkSubstitutionItem => item.type === 'chunk_substitution' && item.direction === 'en_to_zh')
      .reduce((sum, item) => sum + item.items.length, 0)
    const currentPatternItems = pipelineSnapshot
      .filter((item): item is PatternDrillItem => item.type === 'pattern_drill')
      .reduce((sum, item) => sum + item.items.length, 0)
    const currentExpansionUnits = pipelineSnapshot
      .filter((item) => item.type === 'vocab_sentence_building' || item.type === 'sentence_decomposition')
      .length
    const currentPracticeItems = pipelineSnapshot.reduce((sum, item) => {
      if (item.type === 'sentence_decomposition') return sum + item.levels.length
      if (item.type === 'vocab_sentence_building') return sum + item.patterns.reduce((inner, pattern) => inner + pattern.items.length, 0)
      return sum + item.items.length
    }, 0)

    const missingVocabs = usageSnapshot.totals.vocabs.filter((entry) => entry.count === 0)
    const missingChunks = usageSnapshot.totals.chunks.filter((entry) => entry.count === 0)
    const missingPatterns = usageSnapshot.totals.patterns.filter((entry) => entry.count === 0)
    const missingCount = missingVocabs.length + missingChunks.length + missingPatterns.length
    if (isPracticeExpand && !currentPracticeItems) {
      toast.error('请先准备现有题目，再扩展练习')
      return
    }
    if (!isExampleVariation && !isPracticeExpand && !missingCount) {
      generationSessionRef.current = false
      previousBatchMissingRef.current = null
      noProgressBatchesRef.current = 0
      toast.success('当前材料都已经覆盖')
      return
    }

    if (!continuing && !isExampleVariation && !isPracticeExpand) {
      generationSessionRef.current = true
      previousBatchMissingRef.current = missingCount
      noProgressBatchesRef.current = 0
    } else if (continuing && previousBatchMissingRef.current !== null) {
      noProgressBatchesRef.current = missingCount >= previousBatchMissingRef.current
        ? noProgressBatchesRef.current + 1
        : 0
      previousBatchMissingRef.current = missingCount
      if (noProgressBatchesRef.current >= 2) {
        generationSessionRef.current = false
        toast.error('连续两批没有提升材料覆盖率，已停止自动生成，请检查或手动调整当前题目')
        return
      }
    }

    // 始终发送完整材料池和当前题目。后端会按现有练习重算覆盖，只补缺口。
    const scopedVocabs = usageSnapshot.totals.vocabs
    const scopedChunks = usageSnapshot.totals.chunks
    const scopedPatterns = usageSnapshot.totals.patterns

    setAiGeneratingMissing(true)
    try {
      const { post } = await import('@/lib/request')
      const normalizeTranslationItems = (
        items: any[],
        direction: 'zh_to_en' | 'en_to_zh',
      ): Array<{ zh?: string; en?: string; answer: string; hint?: string }> => {
        return (Array.isArray(items) ? items : [])
          .map((it) => {
            const answer = String(it?.answer ?? '').trim()
            const hint = String(it?.hint ?? '').trim()
            if (direction === 'en_to_zh') {
              // en_to_zh: prompt is English (field "en"), answer is Chinese.
              // 严格拒绝放错字段的 AI 输出，不能靠前端猜测方向后继续写入。
              const rawEn = String(it?.en ?? '').trim()
              return { en: rawEn, answer, hint }
            }
            // zh_to_en: prompt is Chinese (field "zh"), answer is English.
            // If AI mistakenly used "en" field for the prompt, drop it — do NOT fallback.
            const zh = String(it?.zh ?? '').trim()
            return { zh, answer, hint }
          })
          .filter((it) => Boolean((direction === 'en_to_zh' ? it.en : it.zh)?.trim()) && Boolean(it.answer.trim()))
      }

      const readGeneratedMaterialRef = (item: any): WarmupMaterialRef | undefined => {
        if (item?.materialRef?.id && item?.materialRef?.kind) {
          return {
            kind: item.materialRef.kind,
            id: String(item.materialRef.id),
            lemma: String(item.materialRef.lemma ?? ''),
          }
        }
        if (item?.materialId && ['vocab', 'chunk', 'pattern'].includes(item.materialKind)) {
          return {
            kind: item.materialKind,
            id: String(item.materialId),
            lemma: String(item.lemma ?? ''),
          }
        }
        return undefined
      }

      const normalizeGeneratedItem = (item: any): WarmupPipelineItem | null => {
        const materialRef = readGeneratedMaterialRef(item)
        if (item?.type === 'chunk_substitution') {
          const direction: 'zh_to_en' | 'en_to_zh' = item.direction === 'en_to_zh' ? 'en_to_zh' : 'zh_to_en'
          const kind: 'word' | 'chunk' = item.kind === 'word' ? 'word' : 'chunk'
          const chunk = String(item.chunk ?? '').trim()
          const items = normalizeTranslationItems(item.items, direction)
          if (!chunk || !items.length) return null
          return attachGeneratedWarmupMaterialRef({
            id: genId(),
            type: 'chunk_substitution',
            title: String(item.title ?? `${chunk} ${kind === 'word' ? '单词替换' : '句块替换'}`).trim(),
            chunk,
            chunkMeaning: String(item.chunkMeaning ?? '').trim(),
            direction,
            kind,
            materialRef,
            items,
          }, materialPool)
        }

        if (item?.type === 'vocab_sentence_building') {
          const vocabWord = String(item.vocabWord ?? '').trim()
          const direction: 'zh_to_en' | 'en_to_zh' = item.direction === 'en_to_zh' ? 'en_to_zh' : 'zh_to_en'
          const nextPatterns = (Array.isArray(item.patterns) ? item.patterns : [])
            .map((pattern: any) => ({
              chunk: String(pattern?.chunk ?? vocabWord).trim(),
              items: normalizeTranslationItems(pattern?.items, direction),
            }))
            .filter((pattern) => pattern.chunk && pattern.items.length)
          if (!vocabWord || !nextPatterns.length) return null
          return attachGeneratedWarmupMaterialRef({
            id: genId(),
            type: 'vocab_sentence_building',
            title: String(item.title ?? `${vocabWord} 一词多句`).trim(),
            vocabWord,
            vocabMeaning: String(item.vocabMeaning ?? '').trim(),
            direction,
            materialRef,
            patterns: nextPatterns,
          }, materialPool)
        }

        if (item?.type === 'pattern_drill') {
          const direction: 'zh_to_en' | 'en_to_zh' = item.direction === 'en_to_zh' ? 'en_to_zh' : 'zh_to_en'
          const pattern = String(item.pattern ?? '').trim()
          const items = normalizeTranslationItems(item.items, direction)
          if (!pattern || !items.length) return null
          return attachGeneratedWarmupMaterialRef({
            id: genId(),
            type: 'pattern_drill',
            title: String(item.title ?? `${pattern} 句型操练`).trim(),
            pattern,
            patternMeaning: String(item.patternMeaning ?? '').trim(),
            direction,
            materialRef,
            items,
          }, materialPool)
        }

        if (item?.type === 'sentence_decomposition') {
          const fullSentence = String(item.fullSentence ?? '').trim()
          const sourceKind = ['vocab', 'chunk', 'pattern'].includes(item.sourceKind) ? item.sourceKind : undefined
          const levels = (Array.isArray(item.levels) ? item.levels : [])
            .map((level: any, index: number) => ({
              level: Number.isFinite(Number(level?.level)) ? Number(level.level) : index + 1,
              label: String(level?.label ?? `第 ${index + 1} 级`).trim(),
              en: String(level?.en ?? '').trim(),
              zh: String(level?.zh ?? '').trim(),
              highlight: String(level?.highlight ?? '').trim(),
              hint: String(level?.hint ?? '').trim(),
            }))
            .filter((level) => level.en && level.zh)
            .map((level, index) => ({ ...level, level: index + 1 }))
          if (!fullSentence || !levels.length) return null
          return attachGeneratedWarmupMaterialRef({
            id: genId(),
            type: 'sentence_decomposition',
            title: String(item.title ?? `${fullSentence.slice(0, 20)}${fullSentence.length > 20 ? '...' : ''} 句子拆解`).trim(),
            sourceText: String(item.sourceText ?? '').trim(),
            sourceKind,
            materialRef,
            fullSentence,
            fullSentenceZh: String(item.fullSentenceZh ?? '').trim(),
            levels,
          }, materialPool)
        }

        return null
      }

      const res: any = await post('/practice-ai/generate-warmup-pipeline', {
        ...(topicId ? { topicId } : {}),
        topicTitle,
        difficulty,
        ...(isExampleVariation ? {
          generationMode: 'example_variation',
          exampleSentences: exampleInput!.sentences,
          requestedGroupCount: exampleInput!.groupCount,
        } : {}),
        ...(isPracticeExpand ? {
          generationMode: 'practice_expand',
          requestedGroupCount: expandFocus ? 2 : 4,
          ...(expandFocus ? { expandFocus } : {}),
        } : {}),
        materials: {
          vocabs: scopedVocabs,
          chunks: scopedChunks,
          patterns: scopedPatterns,
        },
        // 学习包组顺序约束：后端按 sceneId 查引用表，排除后序包知识点、标记前序复习词
        constraints: {
          ...(sceneId ? { sceneId } : {}),
          difficulty,
        },
        structure: {
          zhToEnItems: currentZhItems,
          enToZhItems: currentEnItems,
          patternItems: currentPatternItems,
          expansionUnits: currentExpansionUnits,
          steps: pipelineSnapshot.length,
          totalItems: currentPracticeItems,
        },
        previousPipeline: pipelineSnapshot.map((item) => {
          const { id, audioUrl, audioAssetId, ...rest } = item as any
          // 递归清理子项中的音频字段
          const cleanItems = (arr: any[]) => arr?.map((it: any) => {
            const { audioUrl: _au, audioAssetId: _aa, ...clean } = it
            return clean
          })
          if (rest.items) rest.items = cleanItems(rest.items)
          if (rest.patterns) {
            rest.patterns = rest.patterns.map((p: any) => ({
              ...p,
              items: cleanItems(p.items ?? []),
            }))
          }
          if (rest.levels) rest.levels = cleanItems(rest.levels)
          return rest
        }),
      }, { timeout: WARMUP_BATCH_AI_TIMEOUT_MS })

      const generatedItems = (Array.isArray(res?.pipeline) ? res.pipeline : [])
        .map(normalizeGeneratedItem)
        .filter((item): item is WarmupPipelineItem => Boolean(item))
      const usefulItems = (expandFocus
        ? generatedItems.filter((item) => {
            if (expandFocus === 'pattern_drill') return item.type === 'pattern_drill'
            return item.type === 'chunk_substitution' && item.direction === expandFocus
          })
        : generatedItems)

      if (!usefulItems.length) {
        if (!isExampleVariation && !isPracticeExpand && !missingCount) {
          toast.success('当前材料都已经覆盖')
          return
        }
        toast.error(generatedItems.length
          ? '这次没有生成符合当前扩展方向的题组，请再试一次'
          : 'AI 没有生成可用题目，请稍后重试')
        return
      }

      // Do not append the whole result: render the first group in the editor
      // and keep the rest behind an explicit review gate.
      const [firstItem, ...pendingItems] = usefulItems
      const duplicateCount = usefulItems.filter((item, index) => (
        inspectWarmupGroupDuplicates(
          item as unknown as Record<string, unknown>,
          [...pipelineSnapshot, ...usefulItems.filter((_, other) => other !== index)],
        ).length > 0
      )).length
      commit({ pipeline: [...pipelineSnapshot, firstItem] })
      setSelectedItemId(firstItem.id)
      setReviewingItemId(firstItem.id)
      setReviewQueue(pendingItems)
      toast.success(duplicateCount
        ? `已生成第 1/${usefulItems.length} 个题组，其中 ${duplicateCount} 组可能重复，请检查后确认或跳过`
        : `已生成第 1/${usefulItems.length} 个题组，请在右侧检查并修改后确认`)
    } catch (err: any) {
      toast.error(err?.message || '全部 AI 生成失败')
    } finally {
      setAiGeneratingMissing(false)
    }
  }

  const generateFromExamples = async () => {
    const sentences = exampleSentences.split('\n').map((sentence) => sentence.trim()).filter(Boolean).slice(0, 12)
    if (!sentences.length) {
      toast.error('请至少输入一个参考例句')
      return
    }
    setExampleGeneratorOpen(false)
    await generateMissingPracticeItems(false, { sentences, groupCount: exampleGroupCount })
  }

  const advanceReviewedItem = (discardCurrent = false) => {
    if (!reviewingItemId) return
    const currentPipeline = discardCurrent
      ? localRef.current.pipeline.filter((item) => item.id !== reviewingItemId)
      : localRef.current.pipeline
    const [nextItem, ...remainingItems] = reviewQueue

    if (!nextItem) {
      commit({ pipeline: currentPipeline })
      setReviewingItemId(null)
      setReviewQueue([])
      setSelectedItemId(currentPipeline[currentPipeline.length - 1]?.id ?? null)
      if (generationSessionRef.current) {
        toast.success('当前批次审核完成，正在检查材料池并准备下一批')
        window.setTimeout(() => { void generateMissingPracticeItems(true) }, 0)
      } else {
        toast.success(discardCurrent ? '已跳过当前题组，审核流程完成' : '全部 AI 题组已审核完成')
      }
      return
    }

    const nextPipeline = [...currentPipeline, nextItem]
    commit({ pipeline: nextPipeline })
    setSelectedItemId(nextItem.id)
    setReviewingItemId(nextItem.id)
    setReviewQueue(remainingItems)
    const nextDuplicate = inspectWarmupGroupDuplicates(
      nextItem as unknown as Record<string, unknown>,
      [...nextPipeline.filter((item) => item.id !== nextItem.id), ...remainingItems],
    ).length > 0
    toast.success(nextDuplicate
      ? `已进入下一题组（剩余 ${remainingItems.length} 个待审核），这组可能重复，请检查后确认或跳过`
      : `已进入下一题组（剩余 ${remainingItems.length} 个待审核）`)
  }

  /** 保留当前已回显的题组，主动结束本轮 AI 自动补全并丢弃未审核队列。 */
  const endGenerationSession = () => {
    if (!reviewingItemId) return
    const pendingCount = reviewQueue.length
    generationSessionRef.current = false
    previousBatchMissingRef.current = null
    noProgressBatchesRef.current = 0
    setReviewingItemId(null)
    setReviewQueue([])
    setSelectedItemId(reviewingItemId)
    toast.success(pendingCount
      ? `已结束本次生成，保留当前题组并丢弃 ${pendingCount} 个未审核题组`
      : '已结束本次生成，当前题组已保留')
  }

  const generateAllEnglishAudio = async () => {
    const pendingCount = local.pipeline.reduce((sum, item) => {
      if (!('direction' in item) || item.direction !== 'en_to_zh') return sum
      if (item.type === 'vocab_sentence_building') {
        return sum + item.patterns.reduce((inner, pattern) => inner + pattern.items.filter((it) => getPromptText(it, item.direction).trim() && !it.audioAssetId).length, 0)
      }
      return sum + item.items.filter((it) => getPromptText(it, item.direction).trim() && !it.audioAssetId).length
    }, 0)
    if (!pendingCount) {
      toast.error('没有需要生成英文音频的英→中题目')
      return
    }

    setAiAudioAll(true)
    try {
      let generatedCount = 0
      const nextPipeline: WarmupPipelineItem[] = []
      for (const item of local.pipeline) {
        if (item.type === 'chunk_substitution' && item.direction === 'en_to_zh') {
          const items = [...item.items]
          for (let idx = 0; idx < items.length; idx += 1) {
            const text = getPromptText(items[idx], item.direction).trim()
            if (!text || items[idx].audioAssetId) continue
            const audio = await synthesizeAdminAudio(text, 'warmup_chunk_sub', `${item.id}-${idx}`)
            items[idx] = { ...items[idx], audioUrl: audio.url, audioAssetId: audio.assetId }
            generatedCount += 1
          }
          nextPipeline.push({ ...item, items })
          continue
        }
        if (item.type === 'pattern_drill' && item.direction === 'en_to_zh') {
          const items = [...item.items]
          for (let idx = 0; idx < items.length; idx += 1) {
            const text = getPromptText(items[idx], item.direction).trim()
            if (!text || items[idx].audioAssetId) continue
            const audio = await synthesizeAdminAudio(text, 'warmup_pattern_drill', `${item.id}-${idx}`)
            items[idx] = { ...items[idx], audioUrl: audio.url, audioAssetId: audio.assetId }
            generatedCount += 1
          }
          nextPipeline.push({ ...item, items })
          continue
        }
        if (item.type === 'vocab_sentence_building' && item.direction === 'en_to_zh') {
          const nextPatterns = []
          for (let pIdx = 0; pIdx < item.patterns.length; pIdx += 1) {
            const pattern = item.patterns[pIdx]
            const items = [...pattern.items]
            for (let iIdx = 0; iIdx < items.length; iIdx += 1) {
              const text = getPromptText(items[iIdx], item.direction).trim()
              if (!text || items[iIdx].audioAssetId) continue
              const audio = await synthesizeAdminAudio(text, 'warmup_vocab_build', `${item.id}-${pIdx}-${iIdx}`)
              items[iIdx] = { ...items[iIdx], audioUrl: audio.url, audioAssetId: audio.assetId }
              generatedCount += 1
            }
            nextPatterns.push({ ...pattern, items })
          }
          nextPipeline.push({ ...item, patterns: nextPatterns })
          continue
        }
        nextPipeline.push(item)
      }
      commit({ pipeline: nextPipeline })
      toast.success(`已生成 ${generatedCount} 条英文题干音频`)
    } catch (err: any) {
      toast.error(err?.message || '批量生成英文音频失败')
    } finally {
      setAiAudioAll(false)
    }
  }

  const itemNeedsMaterialRefBind = (item: WarmupPipelineItem) => (
    !hasWarmupMaterialRef(item) || !item.materialRef || !warmupMaterialRefInPool(item.materialRef, materialPool)
  )

  const bindMaterialRefs = async (itemIds?: string[]) => {
    const selected = local.pipeline.filter((item) => !itemIds || itemIds.includes(item.id))
    const targets = itemIds ? selected : selected.filter(itemNeedsMaterialRefBind)
    if (!selected.length) {
      toast.error(itemIds ? '请先选择要检查的题组' : '请先生成或添加练习题')
      return
    }
    if (!targets.length) {
      toast.success('当前题组都已绑定材料库')
      return
    }
    if (!vocabs.length && !chunks.length && !patterns.length) {
      toast.error('当前话题还没有可绑定的材料池')
      return
    }
    setBindingMaterialRefs(true)
    try {
      const { post } = await import('@/lib/request')
      const result: {
        bindings?: Array<{
          itemId: string
          materialRef?: WarmupMaterialRef | null
          reason?: string
        }>
      } = await post('/practice-ai/bind-warmup-material-refs', {
        topicTitle,
        difficulty,
        pipeline: targets,
        materials: {
          vocabs: vocabs.map((vocab) => ({ id: vocab.id, word: vocab.word, meaning: vocab.meaning })),
          chunks: chunks.map((chunk) => ({ id: chunk.id, text: chunk.text, meaning: chunk.meaning })),
          patterns: patterns.map((pattern) => ({ id: pattern.id, pattern: pattern.pattern, meaning: pattern.meaning })),
        },
      }, { timeout: WARMUP_BATCH_AI_TIMEOUT_MS })
      const bindings = Array.isArray(result?.bindings) ? result.bindings : []
      const bindingMap = new Map(bindings.map((binding) => [binding.itemId, binding]))
      let boundCount = 0
      const failedReasons: string[] = []
      const nextPipeline = local.pipeline.map((item) => {
        const binding = bindingMap.get(item.id)
        if (!binding) return item
        if (binding.materialRef?.id && binding.materialRef.kind) {
          boundCount += 1
          return bindWarmupMaterialRef(item, binding.materialRef)
        }
        failedReasons.push(`${item.title || typeLabel(item)}：${binding.reason || '没有对应到当前材料池'}`)
        return item
      })
      commit({ pipeline: nextPipeline })
      if (boundCount && !failedReasons.length) {
        toast.success(itemIds ? '已为当前题组补上材料库绑定' : `已为 ${boundCount} 个题组补上材料库绑定`)
      } else if (boundCount) {
        toast.warning(`已绑定 ${boundCount} 组，还有 ${failedReasons.length} 组未对上：${failedReasons[0]}`)
      } else {
        toast.error(failedReasons[0] || '没有题组能绑定到当前材料池')
      }
    } catch (err: any) {
      toast.error(err?.message || '材料库绑定检查失败')
    } finally {
      setBindingMaterialRefs(false)
    }
  }

  const validatePipelineQuality = async () => {
    if (!local.pipeline.length) {
      toast.error('请先生成或添加练习题')
      return
    }
    // Open first: a full-pipeline audit can take a few seconds, and otherwise
    // the user has no visible acknowledgement that the click was received.
    setQualityReviews([])
    setQualityReviewIndex(0)
    setQualityDialogOpen(true)
    setQualityChecking(true)
    try {
      const { post } = await import('@/lib/request')
      const result: { reviews?: WarmupQualityReview[] } = await post('/practice-ai/validate-warmup-pipeline', {
        topicTitle,
        difficulty,
        pipeline: local.pipeline,
      }, { timeout: WARMUP_BATCH_AI_TIMEOUT_MS })
      const reviews = (Array.isArray(result?.reviews) ? result.reviews : [])
        .filter((review) => review?.itemId && review?.replacement)
      setQualityReviews(reviews)
      setQualityReviewIndex(0)
      if (!reviews.length) {
        setQualityDialogOpen(false)
        toast.success('质量校验通过：当前练习没有发现需要修改的问题')
      }
      else {
        setQualityDialogOpen(true)
        toast.warning(`发现 ${reviews.length} 个可优化题组，请逐项确认修改`)
      }
    } catch (err: any) {
      setQualityDialogOpen(false)
      toast.error(err?.message || '质量校验失败')
    } finally {
      setQualityChecking(false)
    }
  }

  const resolveQualityReview = (applyReplacement: boolean) => {
    const review = qualityReviews[qualityReviewIndex]
    if (!review) return
    if (applyReplacement) {
      const original = local.pipeline.find((item) => item.id === review.itemId)
      if (!original || review.replacement?.type !== original.type) {
        toast.error('建议内容格式不完整，已保留原题')
      } else {
        commit({ pipeline: local.pipeline.map((item) => item.id === review.itemId ? { ...review.replacement, id: item.id } : item) })
        toast.success('已应用建议修改')
      }
    }
    const nextIndex = qualityReviewIndex + 1
    if (nextIndex >= qualityReviews.length) {
      setQualityReviews([])
      setQualityReviewIndex(0)
      toast.success('所有质量建议已处理')
    } else {
      setQualityReviewIndex(nextIndex)
    }
  }

  const typeLabel = (item: WarmupPipelineItem) => {
    if (item.type === 'chunk_substitution') return item.kind === 'word' ? '单词替换' : '句块替换'
    if (item.type === 'vocab_sentence_building') return '一词多句'
    if (item.type === 'sentence_decomposition') return '句子拆解'
    return '句型操练'
  }

  const itemCountLabel = (item: WarmupPipelineItem) => {
    return `${getItemUnitCount(item)} ${item.type === 'sentence_decomposition' ? '层' : '题'}`
  }

  const getItemUnitCount = (item: WarmupPipelineItem) => {
    if ('items' in item) return item.items.length
    if (item.type === 'vocab_sentence_building') {
      const count = item.patterns.reduce((sum, pattern) => sum + pattern.items.length, 0)
      return count
    }
    if (item.type === 'sentence_decomposition') return item.levels.length
    return 0
  }

  const getPracticeItemCount = (item: WarmupPipelineItem) => {
    if (item.type === 'sentence_decomposition') return item.levels.length
    if (item.type === 'vocab_sentence_building') {
      return item.patterns.reduce((sum, pattern) => sum + pattern.items.length, 0)
    }
    return item.items.length
  }

  const zhChunkItems = local.pipeline
    .filter((item): item is ChunkSubstitutionItem => item.type === 'chunk_substitution' && item.direction === 'zh_to_en')
    .reduce((sum, item) => sum + item.items.length, 0)
  const enChunkItems = local.pipeline
    .filter((item): item is ChunkSubstitutionItem => item.type === 'chunk_substitution' && item.direction === 'en_to_zh')
    .reduce((sum, item) => sum + item.items.length, 0)
  const patternItems = local.pipeline
    .filter((item): item is PatternDrillItem => item.type === 'pattern_drill')
    .reduce((sum, item) => sum + item.items.length, 0)
  const vocabPatternGroups = local.pipeline
    .filter((item): item is VocabSentenceBuildingItem => item.type === 'vocab_sentence_building')
    .reduce((sum, item) => sum + item.patterns.length, 0)
  const decompositionLevels = local.pipeline
    .filter((item): item is SentenceDecompositionItem => item.type === 'sentence_decomposition')
    .reduce((sum, item) => sum + item.levels.length, 0)
  const totalPracticeItems = local.pipeline.reduce((sum, item) => sum + getPracticeItemCount(item), 0)
  const practiceCountByType = local.pipeline.reduce((counts, item) => {
    counts[item.type] = (counts[item.type] ?? 0) + getPracticeItemCount(item)
    return counts
  }, {} as Record<WarmupPipelineItem['type'], number>)
  const totalHintableItems = local.pipeline.reduce((sum, item) => {
    if (item.type === 'sentence_decomposition') return sum + item.levels.length
    if (item.type === 'vocab_sentence_building') {
      return sum + item.patterns.reduce((inner, pattern) => inner + pattern.items.length, 0)
    }
    return sum + item.items.length
  }, 0)
  const singleItemSections = local.pipeline.filter((item) => getPracticeItemCount(item) === 1).length
  const materialGroups = [
    { label: '单词', items: materialUsageStats.totals.vocabs, usedIds: materialCoverage.vocabIds, getText: (item: { word: string }) => item.word },
    { label: '句块', items: materialUsageStats.totals.chunks, usedIds: materialCoverage.chunkIds, getText: (item: { text: string }) => item.text },
    { label: '句型', items: materialUsageStats.totals.patterns, usedIds: materialCoverage.patternIds, getText: (item: { pattern: string }) => item.pattern },
  ]
  const missingMaterialCount = materialGroups.reduce((sum, group) => sum + group.items.filter((item: any) => item.count === 0).length, 0)
  const totalMaterialCount =
    materialUsageStats.totals.vocabs.length
    + materialUsageStats.totals.chunks.length
    + materialUsageStats.totals.patterns.length
  const usedMaterialCount =
    materialCoverage.vocabIds.length
    + materialCoverage.chunkIds.length
    + materialCoverage.patternIds.length
  const coverageComplete = totalMaterialCount > 0 && missingMaterialCount === 0
  const getItemMaterialStats = (itemId: string) => materialUsageStats.itemStats.find((stat) => stat.id === itemId)
  const itemUnlinkedToPool = (item: WarmupPipelineItem) => !resolveWarmupMaterialRef(item, materialPool)
  const getItemUnlinkedReason = (item: WarmupPipelineItem) => {
    if (!itemUnlinkedToPool(item)) return null
    const target = warmupDeclaredTarget(item)
    if (hasWarmupMaterialRef(item) && item.materialRef && !warmupMaterialRefInPool(item.materialRef, materialPool)) {
      return `${warmupMaterialKindLabel(item.materialRef.kind)}「${item.materialRef.lemma || target || item.materialRef.id}」已不在当前话题材料池`
    }
    if (!target) return '这组题还没有填写对应的材料池目标'
    return `目标「${target}」不在当前话题材料池`
  }
  const surplusGroupIds = (() => {
    const seenTargets = new Set<string>()
    const coveredMaterials = new Set<string>()
    const surplus = new Set<string>()
    for (const item of local.pipeline) {
      const stats = getItemMaterialStats(item.id)
      const materials = [
        ...(stats?.vocabs ?? []).map((entry) => `vocab:${entry.id}`),
        ...(stats?.chunks ?? []).map((entry) => `chunk:${entry.id}`),
        ...(stats?.patterns ?? []).map((entry) => `pattern:${entry.id}`),
      ]
      const targetKey = warmupGroupTargetKey(item)
      const unlinked = itemUnlinkedToPool(item)
      const duplicate = seenTargets.has(targetKey)
      const addsCoverage = materials.some((material) => !coveredMaterials.has(material))
      if (unlinked || duplicate || !addsCoverage) surplus.add(item.id)
      seenTargets.add(targetKey)
      if (!unlinked) materials.forEach((material) => coveredMaterials.add(material))
    }
    return surplus
  })()
  const surplusGroupCount = surplusGroupIds.size
  const unlinkedGroupCount = local.pipeline.filter(itemUnlinkedToPool).length
  const linkedPipeline = local.pipeline.filter((item) => !itemUnlinkedToPool(item))
  const linkedStepCount = totalMaterialCount ? linkedPipeline.length : local.pipeline.length
  const linkedPracticeItems = totalMaterialCount
    ? linkedPipeline.reduce((sum, item) => sum + getPracticeItemCount(item), 0)
    : totalPracticeItems
  const practiceTargets = warmupPoolPracticeTargets(totalMaterialCount)
  const poolScaleHint = totalMaterialCount
    ? `材料池 ${totalMaterialCount} 项`
    : '当前还没有材料池'

  const validationItems: ValidationItem[] = [
    local.enabled
      ? { id: 'enabled', label: '启用状态', detail: '会进入学习端热身流程。', tone: 'ok' }
      : { id: 'enabled', label: '启用状态', detail: '当前停用，学习端不会展示。', tone: 'warn' },
    linkedStepCount >= practiceTargets.minSteps
      ? {
          id: 'steps',
          label: '步骤数量',
          detail: linkedStepCount <= practiceTargets.maxSteps
            ? `${poolScaleHint}，已关联 ${linkedStepCount} 步，符合推荐 ${practiceTargets.minSteps}-${practiceTargets.maxSteps} 步。`
            : surplusGroupCount
              ? `${poolScaleHint}，已关联 ${linkedStepCount} 步，超出推荐 ${practiceTargets.minSteps}-${practiceTargets.maxSteps} 步，可核对 ${surplusGroupCount} 组多余题组。`
              : `${poolScaleHint}，已关联 ${linkedStepCount} 步，超出推荐上限；当前各组都在覆盖不同材料。`,
          tone: linkedStepCount <= practiceTargets.maxSteps ? 'ok' : 'warn',
          filter: linkedStepCount <= practiceTargets.maxSteps ? 'all' : 'surplus',
        }
      : { id: 'steps', label: '步骤数量', detail: `${poolScaleHint}，至少需要 ${practiceTargets.minSteps} 个已关联练习步骤。`, tone: 'error', filter: 'all' },
    linkedPracticeItems >= practiceTargets.minQuestions
      ? {
          id: 'questions',
          label: '题目总量',
          detail: linkedPracticeItems <= practiceTargets.maxQuestions
            ? `${poolScaleHint}，已关联 ${linkedPracticeItems} 题，符合推荐 ${practiceTargets.recMinQuestions}-${practiceTargets.maxQuestions} 题。`
            : surplusGroupCount
              ? `${poolScaleHint}，已关联 ${linkedPracticeItems} 题，超出推荐 ${practiceTargets.recMinQuestions}-${practiceTargets.maxQuestions} 题，可核对 ${surplusGroupCount} 组多余题组。`
              : `${poolScaleHint}，已关联 ${linkedPracticeItems} 题，题量较大；当前各组都在覆盖不同材料。`,
          tone: linkedPracticeItems >= practiceTargets.recMinQuestions && linkedPracticeItems <= practiceTargets.maxQuestions ? 'ok' : 'warn',
          filter: linkedPracticeItems <= practiceTargets.maxQuestions ? 'all' : 'surplus',
        }
      : { id: 'questions', label: '题目总量', detail: `${poolScaleHint}，最低需要 ${practiceTargets.minQuestions} 个已关联输出条目。`, tone: 'error', filter: 'all' },
    totalMaterialCount === 0
      ? { id: 'coverage', label: '材料覆盖', detail: '当前话题还没有绑定单词、句块或句型。', tone: 'warn', filter: 'coverage' }
      : coverageComplete
        ? { id: 'coverage', label: '材料覆盖', detail: `${usedMaterialCount}/${totalMaterialCount} 已覆盖。`, tone: 'ok', filter: 'coverage' }
        : { id: 'coverage', label: '材料覆盖', detail: `${usedMaterialCount}/${totalMaterialCount} 已覆盖，还有 ${missingMaterialCount} 个材料未覆盖。`, tone: 'warn', filter: 'coverage' },
    zhChunkItems >= 3
      ? { id: 'zh_chunk', label: '中译英替换', detail: `${zhChunkItems} 题，满足核心输出要求。`, tone: 'ok', filter: 'zh_chunk' }
      : { id: 'zh_chunk', label: '中译英替换', detail: '建议至少 3 题，作为第一步输出激活。', tone: 'error', filter: 'zh_chunk' },
    enChunkItems >= 2
      ? { id: 'en_chunk', label: '英译中检查', detail: `${enChunkItems} 题，满足理解检查要求。`, tone: 'ok', filter: 'en_chunk' }
      : { id: 'en_chunk', label: '英译中检查', detail: '建议至少 2 题，用来确认能听懂/读懂。', tone: 'warn', filter: 'en_chunk' },
    patternItems >= 2
      ? { id: 'pattern', label: '句型操练', detail: `${patternItems} 题，满足结构输出要求。`, tone: 'ok', filter: 'pattern' }
      : { id: 'pattern', label: '句型操练', detail: '建议至少 2 题，补齐语法框架训练。', tone: 'warn', filter: 'pattern' },
    singleItemSections === 0
      ? { id: 'single', label: '单题 section', detail: '没有单条目练习组。', tone: 'ok', filter: 'single' }
      : { id: 'single', label: '单题 section', detail: `${singleItemSections} 组只有 1 个条目，建议扩到 2+。`, tone: 'error', filter: 'single' },
  ]

  const validationTone = validationItems.some((item) => item.tone === 'error')
    ? 'error'
    : validationItems.some((item) => item.tone === 'warn')
      ? 'warn'
      : 'ok'

  const validationLabel = validationTone === 'ok' ? '结构合理' : validationTone === 'warn' ? '需要留意' : '需要补齐'
  const validationIssueCount = validationItems.filter((item) => item.tone !== 'ok').length
  const selectedIndex = local.pipeline.findIndex((item) => item.id === selectedItemId)
  const selectedItem = selectedIndex >= 0 ? local.pipeline[selectedIndex] : null
  const activeQualityReview = qualityReviews[qualityReviewIndex]
  const qualityOriginal = activeQualityReview ? local.pipeline.find((item) => item.id === activeQualityReview.itemId) : null
  const reviewingItem = reviewingItemId
    ? local.pipeline.find((item) => item.id === reviewingItemId) ?? null
    : null
  const reviewingDuplicateReasons = reviewingItem
    ? inspectWarmupGroupDuplicates(
        reviewingItem as unknown as Record<string, unknown>,
        [...local.pipeline.filter((item) => item.id !== reviewingItemId), ...reviewQueue],
      )
    : []
  const itemMatchesMaterial = (itemId: string, filter: typeof materialFilter) => {
    if (!filter) return true
    const stats = getItemMaterialStats(itemId)
    if (!stats) return false
    if (filter.kind === 'vocab') return stats.vocabs.some((entry) => entry.id === filter.id)
    if (filter.kind === 'chunk') return stats.chunks.some((entry) => entry.id === filter.id)
    return stats.patterns.some((entry) => entry.id === filter.id)
  }
  const materialGroupCount = (kind: 'vocab' | 'chunk' | 'pattern', id: string) => (
    materialUsageStats.itemStats.filter((stat) => (
      kind === 'vocab' ? stat.vocabs.some((entry) => entry.id === id)
        : kind === 'chunk' ? stat.chunks.some((entry) => entry.id === id)
          : stat.patterns.some((entry) => entry.id === id)
    )).length
  )
  const itemMatchesIssue = (item: WarmupPipelineItem) => {
    if (!issueFilter || issueFilter === 'all') return true
    if (issueFilter === 'zh_chunk') return item.type === 'chunk_substitution' && item.direction === 'zh_to_en'
    if (issueFilter === 'en_chunk') return item.type === 'chunk_substitution' && item.direction === 'en_to_zh'
    if (issueFilter === 'pattern') return item.type === 'pattern_drill'
    if (issueFilter === 'single') return getPracticeItemCount(item) === 1
    if (issueFilter === 'surplus') return surplusGroupIds.has(item.id)
    const stats = getItemMaterialStats(item.id)
    const matched = (stats?.vocabs.length ?? 0) + (stats?.chunks.length ?? 0) + (stats?.patterns.length ?? 0)
    return matched === 0
  }
  const issueFilterLabel = issueFilter === 'coverage' ? '材料覆盖'
    : issueFilter === 'zh_chunk' ? '中译英替换'
      : issueFilter === 'en_chunk' ? '英译中检查'
        : issueFilter === 'pattern' ? '句型操练'
          : issueFilter === 'single' ? '单题 section'
            : issueFilter === 'surplus' ? '多余题组'
              : issueFilter === 'all' ? '全部题组'
                : null
  const applyIssueFilter = (item: ValidationItem) => {
    if (item.tone === 'ok' || !item.filter) return
    setValidationOpen(false)
    setMaterialFilter(null)
    setUnlinkedOnly(false)
    if (item.filter === 'coverage') {
      const unmatchedCount = local.pipeline.filter((pipelineItem) => {
        const stats = getItemMaterialStats(pipelineItem.id)
        return ((stats?.vocabs.length ?? 0) + (stats?.chunks.length ?? 0) + (stats?.patterns.length ?? 0)) === 0
      }).length
      if (!unmatchedCount) {
        setIssueFilter(null)
        setListView('materials')
        setMaterialScope(missingMaterialCount ? 'missing' : 'all')
        if (missingMaterialCount) void generateMissingPracticeItems(false)
        return
      }
    }
    setListView('groups')
    setIssueFilter(item.filter)
    if (item.filter === 'zh_chunk' || item.filter === 'en_chunk') setTypeFilter('chunk_substitution')
    else if (item.filter === 'pattern') setTypeFilter('pattern_drill')
    else setTypeFilter('all')
    if (aiGeneratingMissing || reviewingItemId) return
    if (item.filter === 'coverage') {
      void generateMissingPracticeItems(false)
      return
    }
    if (item.filter === 'single' || item.filter === 'surplus') return
    const expandFocus = item.filter === 'zh_chunk' ? 'zh_to_en'
      : item.filter === 'en_chunk' ? 'en_to_zh'
        : item.filter === 'pattern' ? 'pattern_drill'
          : undefined
    if (!local.pipeline.length) void generateMissingPracticeItems(false)
    else void generateMissingPracticeItems(false, undefined, true, expandFocus)
  }
  const filteredPipeline = local.pipeline
    .map((item, idx) => ({ item, idx }))
    .filter(({ item }) => typeFilter === 'all' || item.type === typeFilter)
    .filter(({ item }) => itemMatchesMaterial(item.id, materialFilter))
    .filter(({ item }) => itemMatchesIssue(item))
    .filter(({ item }) => !unlinkedOnly || itemUnlinkedToPool(item))
  const selectedMaterialCount = materialFilter
    ? (materialFilter.kind === 'vocab'
      ? materialUsageStats.totals.vocabs.find((entry) => entry.id === materialFilter.id)?.count
      : materialFilter.kind === 'chunk'
        ? materialUsageStats.totals.chunks.find((entry) => entry.id === materialFilter.id)?.count
        : materialUsageStats.totals.patterns.find((entry) => entry.id === materialFilter.id)?.count) ?? 0
    : 0

  useEffect(() => {
    if (!filteredPipeline.length) return
    if (selectedItemId && filteredPipeline.some(({ item }) => item.id === selectedItemId)) return
    setSelectedItemId(filteredPipeline[0].item.id)
  }, [filteredPipeline, selectedItemId])

  const renderItemForm = (item: WarmupPipelineItem, idx: number) => {
    const common = { key: item.id, onDelete: () => deleteItem(idx) }
    switch (item.type) {
      case 'chunk_substitution':
        return (
          <ChunkSubstitutionForm
            {...common}
            value={item}
            onChange={(v) => updateItem(idx, v)}
            vocabs={vocabs}
            chunks={chunks}
            generationContext={generationContext}
          />
        )
      case 'vocab_sentence_building':
        return (
          <VocabSentenceBuildingForm
            {...common}
            value={item}
            onChange={(v) => updateItem(idx, v)}
            vocabs={vocabs}
            chunks={chunks}
            generationContext={generationContext}
          />
        )
      case 'sentence_decomposition':
        return (
          <SentenceDecompositionForm
            {...common}
            value={item}
            onChange={(v) => updateItem(idx, v)}
            chunks={chunks}
            patterns={patterns}
            generationContext={generationContext}
          />
        )
      case 'pattern_drill':
        return (
          <PatternDrillForm
            {...common}
            value={item}
            onChange={(v) => updateItem(idx, v)}
            patterns={patterns}
            generationContext={generationContext}
          />
        )
    }
  }

  const renderMaterialPoolPopover = () => (
    <Popover>
      <PopoverTrigger asChild>
        <Button type="button" variant="outline" size="sm" className="h-7 gap-1 px-2 text-xs">
          <ListChecks className="size-3.5" />
          材料池
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-[30rem] p-3" align="end" side="bottom">
        <div className="mb-2 flex items-center justify-between gap-2">
          <p className="text-xs font-semibold">当前材料池与使用次数</p>
          <Badge variant="outline" className="text-[10px]">{difficulty || 'L2'}</Badge>
        </div>
        {materialContext?.groupId && (
          <div className="mb-3 space-y-1 rounded-lg border border-border/70 bg-muted/20 p-2.5">
            <div className="flex items-center justify-between gap-2">
              <p className="text-[11px] font-semibold">组约束 · {materialContext.groupName || '未命名系列'}</p>
              <span className="text-[10px] text-muted-foreground">本包顺序 {materialContext.sortOrder + 1}</span>
            </div>
            <p className="text-[10px] leading-4 text-muted-foreground">
              AI 生成会<b>排除后序包知识点</b>（防超纲），并允许复用前序包知识点作复习。
            </p>
          </div>
        )}
        <div className="space-y-3">
          {materialGroups.map((group) => (
            <div key={group.label} className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <p className="text-[11px] font-medium">{group.label}</p>
                <span className="text-[10px] text-muted-foreground">已用 {group.usedIds.length}/{group.items.length}</span>
              </div>
              <div className="flex flex-wrap gap-1">
                {group.items.length ? group.items.map((item: any) => {
                  const used = item.count > 0
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => {
                        const kind = group.label === '单词' ? 'vocab' : group.label === '句块' ? 'chunk' : 'pattern'
                        setMaterialFilter({ kind, id: item.id, label: group.getText(item) })
                        setListView('groups')
                      }}
                    >
                      <Badge
                        variant={used ? 'default' : 'outline'}
                        className={cn('max-w-full cursor-pointer gap-1 truncate px-1.5 text-[10px]', !used && 'text-muted-foreground')}
                      >
                        <span className="truncate">{group.getText(item)}</span>
                        <span className="tabular-nums">x{item.count}</span>
                      </Badge>
                    </button>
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

  const renderItemMaterialPopover = (item: WarmupPipelineItem) => {
    const stats = getItemMaterialStats(item.id)
    const summary = [
      ...(stats?.vocabs ?? []).slice(0, 2).map((entry) => entry.word),
      ...(stats?.chunks ?? []).slice(0, 1).map((entry) => entry.text),
      ...(stats?.patterns ?? []).slice(0, 1).map((entry) => entry.pattern),
    ]
    const total = (stats?.vocabs.length ?? 0) + (stats?.chunks.length ?? 0) + (stats?.patterns.length ?? 0)
    const unlinkedReason = getItemUnlinkedReason(item)
    const liveRef = resolveWarmupMaterialRef(item, materialPool)
    const linkedSummary = liveRef
      ? `${warmupMaterialKindLabel(liveRef.kind)} · ${liveRef.lemma}`
      : summary.join(' / ')

    return (
      <Popover>
        <PopoverTrigger asChild>
          <button
            type="button"
            className="mt-1 flex max-w-full items-center gap-1 text-[10px] text-muted-foreground hover:text-foreground"
            onClick={() => setSelectedItemId(item.id)}
          >
            <BarChart3 className="size-3 shrink-0" />
            <span className={cn('truncate', unlinkedReason && 'text-warning')}>
              {unlinkedReason ?? (linkedSummary || '未关联材料库')}
            </span>
            {!unlinkedReason && total > summary.length ? <span className="shrink-0">+{total - summary.length}</span> : null}
          </button>
        </PopoverTrigger>
        <PopoverContent className="w-72 p-2" align="start" side="right">
          <div className="space-y-2">
            {unlinkedReason ? (
              <p className="rounded-md border border-warning/40 bg-warning/5 px-2 py-1.5 text-[10px] leading-snug text-foreground">
                {unlinkedReason}
              </p>
            ) : liveRef ? (
              <p className="rounded-md border border-border/60 bg-muted/20 px-2 py-1.5 text-[10px] leading-snug text-muted-foreground">
                {hasWarmupMaterialRef(item)
                  ? `已绑定${warmupMaterialKindLabel(liveRef.kind)}原形「${liveRef.lemma}」`
                  : `老题按目标「${liveRef.lemma}」对应到当前材料池`}
              </p>
            ) : null}
            {[
              ['单词', stats?.vocabs ?? [], (entry: any) => entry.word],
              ['句块', stats?.chunks ?? [], (entry: any) => entry.text],
              ['句型', stats?.patterns ?? [], (entry: any) => entry.pattern],
            ].map(([label, entries, getText]) => (
              <div key={label as string}>
                <p className="mb-1 text-[10px] font-semibold text-muted-foreground">{label as string}</p>
                <div className="flex flex-wrap gap-1">
                  {(entries as any[]).length ? (entries as any[]).map((entry) => (
                    <Badge key={entry.id} variant="outline" className="max-w-full gap-1 truncate text-[10px]">
                      <span className="truncate">{(getText as (value: any) => string)(entry)}</span>
                      <span className="tabular-nums">x{entry.count}</span>
                    </Badge>
                  )) : (
                    <span className="text-[10px] text-muted-foreground">暂无匹配</span>
                  )}
                </div>
              </div>
            ))}
          </div>
        </PopoverContent>
      </Popover>
    )
  }

  return (
    <div className="flex h-full min-h-0 flex-col gap-2">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 rounded-lg border border-border/70 bg-muted/20 px-3 py-2">
        <p className="text-[11px] text-muted-foreground">
          {totalPracticeItems} 题 · {local.pipeline.length} 组 · 覆盖 {usedMaterialCount}/{totalMaterialCount || 0}
        </p>
        <div className="flex flex-wrap items-center gap-1">
          {renderMaterialPoolPopover()}
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-7 gap-1 px-2 text-xs"
            disabled={bindingMaterialRefs || aiGeneratingMissing || aiHintingAll || aiAudioAll || qualityChecking || Boolean(reviewingItemId) || local.pipeline.length === 0}
            title="用 AI 检查老题并补上材料库绑定"
            onClick={() => void bindMaterialRefs()}
          >
            {bindingMaterialRefs ? <Loader2 className="size-3.5 animate-spin" /> : <Link2 className="size-3.5" />}
            检查绑定
          </Button>
          <Button
            type="button"
            size="sm"
            className="h-7 gap-1 px-2 text-xs"
            disabled={bindingMaterialRefs || aiGeneratingMissing || aiHintingAll || aiAudioAll || qualityChecking || Boolean(reviewingItemId) || !missingMaterialCount}
            onClick={() => void generateMissingPracticeItems(false)}
          >
            {aiGeneratingMissing ? <Loader2 className="size-3.5 animate-spin" /> : <Sparkles className="size-3.5" />}
            {reviewingItemId ? `审核中 · 余 ${reviewQueue.length}` : `AI 生成${missingMaterialCount ? ` ${missingMaterialCount}` : ''}`}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-7 gap-1 px-2 text-xs"
            disabled={bindingMaterialRefs || aiGeneratingMissing || aiHintingAll || aiAudioAll || qualityChecking || Boolean(reviewingItemId) || totalPracticeItems === 0}
            title="在现有合格题目基础上，补不同题型、方向和句型搭配"
            onClick={() => void generateMissingPracticeItems(false, undefined, true)}
          >
            {aiGeneratingMissing ? <Loader2 className="size-3.5 animate-spin" /> : <Layers className="size-3.5" />}
            扩展
          </Button>
          <Popover open={exampleGeneratorOpen} onOpenChange={setExampleGeneratorOpen}>
            <PopoverTrigger asChild>
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-7 gap-1 px-2 text-xs"
                disabled={bindingMaterialRefs || aiGeneratingMissing || aiHintingAll || aiAudioAll || qualityChecking || Boolean(reviewingItemId)}
              >
                <Sparkles className="size-3.5 text-primary" />例句
              </Button>
            </PopoverTrigger>
            <PopoverContent align="end" className="flex w-[min(32rem,calc(100vw-2rem))] flex-col gap-2 p-3">
              <p className="text-sm font-semibold">例句扩展</p>
              <Textarea value={exampleSentences} onChange={(event) => setExampleSentences(event.target.value)} className="min-h-24 resize-y" maxLength={6000} placeholder={'每行一条例句'} />
              <div className="flex items-center justify-between gap-3">
                <Label className="text-xs">题组数</Label>
                <Input type="number" min={1} value={exampleGroupCount} onChange={(event) => setExampleGroupCount(Math.max(1, Number(event.target.value) || 1))} className="h-7 w-16 text-center text-xs" />
              </div>
              <Button type="button" onClick={() => void generateFromExamples()} disabled={!exampleSentences.trim()} size="sm" className="h-7 w-full text-xs">生成</Button>
            </PopoverContent>
          </Popover>
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-7 gap-1 px-2 text-xs"
            disabled={bindingMaterialRefs || qualityChecking || aiGeneratingMissing || aiHintingAll || aiAudioAll || totalPracticeItems === 0 || Boolean(reviewingItemId)}
            onClick={qualityReviews.length ? () => setQualityDialogOpen(true) : validatePipelineQuality}
          >
            {qualityChecking ? <Loader2 className="size-3.5 animate-spin" /> : <CheckCircle2 className="size-3.5" />}
            {qualityReviews.length ? `校验 ${qualityReviewIndex + 1}/${qualityReviews.length}` : '校验'}
          </Button>
          <Popover>
            <PopoverTrigger asChild>
              <Button type="button" size="sm" variant="ghost" className="h-7 gap-1 px-2 text-xs text-muted-foreground">
                更多 <ChevronDown className="size-3.5" />
              </Button>
            </PopoverTrigger>
            <PopoverContent align="end" className="w-52 space-y-1.5 p-2">
              <Button type="button" variant="ghost" className="h-8 w-full justify-start gap-2 text-xs" disabled={bindingMaterialRefs || aiGeneratingMissing || aiHintingAll || aiAudioAll || totalHintableItems === 0} onClick={generateAllHints}>
                {aiHintingAll ? <Loader2 className="size-3.5 animate-spin" /> : <Sparkles className="size-3.5" />} 生成全部提示
              </Button>
              <Button type="button" variant="ghost" className="h-8 w-full justify-start gap-2 text-xs" disabled={bindingMaterialRefs || compacting || aiGeneratingMissing || aiHintingAll || aiAudioAll || totalPracticeItems === 0} onClick={() => compactDuplicates(true)}>
                {compacting ? <Loader2 className="size-3.5 animate-spin" /> : <Scissors className="size-3.5" />} 去重压缩
              </Button>
              <Button type="button" variant="ghost" className="h-8 w-full justify-start gap-2 text-xs" disabled={bindingMaterialRefs || aiGeneratingMissing || aiHintingAll || aiAudioAll} onClick={generateAllEnglishAudio}>
                {aiAudioAll ? <Loader2 className="size-3.5 animate-spin" /> : <Volume2 className="size-3.5" />} 生成英文音频
              </Button>
            </PopoverContent>
          </Popover>
        </div>
      </div>

      <Dialog open={qualityDialogOpen} onOpenChange={setQualityDialogOpen}>
        <DialogContent className="max-h-[88vh] max-w-4xl overflow-y-auto p-0">
          {qualityChecking ? (
            <div className="flex min-h-64 flex-col items-center justify-center gap-3 px-8 py-12 text-center">
              <div className="flex size-12 items-center justify-center rounded-full bg-emerald-100 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300">
                <Loader2 className="size-6 animate-spin" />
              </div>
              <div>
                <DialogTitle>正在校验练习质量</DialogTitle>
                <DialogDescription className="mt-2 max-w-md leading-6">
                  正在检查互译准确性、材料覆盖、题型与中英方向丰富度、提示是否只点非目标支撑信息，以及题目之间是否反复使用同一种场景、搭配或句式。完成后会逐项展示原题与替换建议。
                </DialogDescription>
              </div>
            </div>
          ) : activeQualityReview && qualityOriginal ? <>
            <DialogHeader className="border-b border-border/70 bg-amber-50/70 px-6 py-5 dark:bg-amber-950/20">
              <div className="flex flex-wrap items-center gap-2">
                <Badge className="bg-amber-600 text-[10px] text-white">质量建议 {qualityReviewIndex + 1}/{qualityReviews.length}</Badge>
                <DialogTitle>{activeQualityReview.summary}</DialogTitle>
              </div>
              <DialogDescription className="pt-1">{activeQualityReview.issues.length ? activeQualityReview.issues.join(' · ') : '请比较原题与建议版本，再决定是否应用修改。'}</DialogDescription>
            </DialogHeader>
            <div className="grid gap-4 p-6 lg:grid-cols-2">
              <WarmupExerciseSnapshot item={qualityOriginal} variant="before" />
              <WarmupExerciseSnapshot item={activeQualityReview.replacement} variant="after" />
            </div>
            <DialogFooter className="border-t border-border/70 bg-muted/20 px-6 py-4 sm:justify-between">
              <Button type="button" variant="ghost" onClick={() => resolveQualityReview(false)}>保留原题，下一项</Button>
              <Button type="button" onClick={() => resolveQualityReview(true)}>应用建议修改，下一项</Button>
            </DialogFooter>
          </> : (
            <div className="px-8 py-12 text-center">
              <DialogTitle>没有可显示的质量建议</DialogTitle>
              <DialogDescription className="mt-2">请关闭后重新校验；若问题持续出现，请检查当前练习题是否仍在编辑中。</DialogDescription>
            </div>
          )}
        </DialogContent>
      </Dialog>

      {reviewingItemId && (
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 rounded-md bg-amber-50/70 px-2 py-1.5 dark:bg-amber-950/20">
          <p className="min-w-0 text-[11px] text-amber-950 dark:text-amber-100">
            {reviewingDuplicateReasons.length
              ? `这组题可能重复：${reviewingDuplicateReasons.join('；')}。请检查后确认保留，或点跳过。`
              : '检查当前题组后确认，才会展示下一题。'}
          </p>
          <div className="flex shrink-0 items-center gap-1">
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="h-6 gap-1 px-2 text-[11px] text-muted-foreground"
              title="保留当前题组，结束本次 AI 自动补全并丢弃后续未审核题组"
              onClick={endGenerationSession}
            >
              <X className="size-3" />
              结束
            </Button>
            <Button type="button" size="sm" variant="ghost" className="h-6 px-2 text-[11px]" onClick={() => advanceReviewedItem(true)}>
              跳过
            </Button>
            <Button type="button" size="sm" className="h-6 gap-1 px-2 text-[11px]" onClick={() => advanceReviewedItem()}>
              <CheckCircle2 className="size-3" />
              确认
            </Button>
          </div>
        </div>
      )}

      <div className="grid min-h-0 flex-1 grid-cols-[18.5rem_minmax(0,1fr)] gap-2">
      <aside className="flex min-h-0 flex-col rounded-lg border border-border/70 bg-muted/15">
        <div className="flex items-center justify-between gap-2 border-b border-border/60 px-2.5 py-2">
          <span className="text-[11px] text-muted-foreground">{local.enabled ? '已启用' : '已停用'}</span>
          <Switch checked={local.enabled} onCheckedChange={(enabled) => commit({ enabled })} />
        </div>

        <div className="flex shrink-0 flex-col gap-1.5 border-b border-border/60 px-2 py-2">
          <div className="grid grid-cols-2 gap-1">
            <button
              type="button"
              className={cn(
                'h-6 rounded-md border text-[11px] font-medium',
                listView === 'groups' ? 'border-primary/40 bg-primary/5 text-foreground' : 'border-border/60 bg-background text-muted-foreground',
              )}
              onClick={() => setListView('groups')}
            >
              题组
            </button>
            <button
              type="button"
              className={cn(
                'h-6 rounded-md border text-[11px] font-medium',
                listView === 'materials' ? 'border-primary/40 bg-primary/5 text-foreground' : 'border-border/60 bg-background text-muted-foreground',
              )}
              onClick={() => setListView('materials')}
            >
              材料 {usedMaterialCount}/{totalMaterialCount || 0}
            </button>
          </div>
          {listView === 'groups' ? (
            <div className="flex flex-wrap gap-1">
              {([
                ['all', '全部', totalPracticeItems],
                ['chunk_substitution', '替换', practiceCountByType.chunk_substitution ?? 0],
                ['vocab_sentence_building', '一词', practiceCountByType.vocab_sentence_building ?? 0],
                ['sentence_decomposition', '拆解', practiceCountByType.sentence_decomposition ?? 0],
                ['pattern_drill', '句型', practiceCountByType.pattern_drill ?? 0],
              ] as const).map(([value, label, count]) => (
                <button
                  key={value}
                  type="button"
                  className={cn(
                    'h-5 rounded-md border px-1.5 text-[10px]',
                    typeFilter === value ? 'border-primary/40 bg-primary/5 text-foreground' : 'border-border/60 bg-background text-muted-foreground',
                  )}
                  onClick={() => {
                    setTypeFilter(value)
                    setIssueFilter(null)
                  }}
                >
                  {label} {count}*
                </button>
              ))}
              <button
                type="button"
                className={cn(
                  'h-5 rounded-md border px-1.5 text-[10px]',
                  unlinkedOnly
                    ? 'border-warning/50 bg-warning/10 text-foreground'
                    : unlinkedGroupCount > 0
                      ? 'border-warning/40 bg-warning/5 text-warning'
                      : 'border-border/60 bg-background text-muted-foreground',
                )}
                onClick={() => {
                  setUnlinkedOnly((current) => !current)
                  setIssueFilter(null)
                  setMaterialFilter(null)
                }}
              >
                未关联 {unlinkedGroupCount}
              </button>
              <button
                type="button"
                className={cn(
                  'h-5 rounded-md border px-1.5 text-[10px]',
                  issueFilter === 'surplus'
                    ? 'border-warning/50 bg-warning/10 text-foreground'
                    : surplusGroupCount > 0
                      ? 'border-warning/40 bg-warning/5 text-warning'
                      : 'border-border/60 bg-background text-muted-foreground',
                )}
                onClick={() => {
                  setIssueFilter((current) => current === 'surplus' ? null : 'surplus')
                  setUnlinkedOnly(false)
                  setMaterialFilter(null)
                }}
              >
                多余 {surplusGroupCount}
              </button>
            </div>
          ) : (
            <div className="flex flex-wrap gap-1">
              {([
                ['all', '全部'],
                ['missing', `未覆盖 ${missingMaterialCount}`],
              ] as const).map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  className={cn(
                    'h-5 rounded-md border px-1.5 text-[10px]',
                    materialScope === value ? 'border-primary/40 bg-primary/5 text-foreground' : 'border-border/60 bg-background text-muted-foreground',
                  )}
                  onClick={() => setMaterialScope(value)}
                >
                  {label}
                </button>
              ))}
            </div>
          )}
          {materialFilter && listView === 'groups' && (
            <button
              type="button"
              className="flex h-6 items-center justify-between gap-1 rounded-md border border-primary/40 bg-primary/5 px-1.5 text-left text-[10px]"
              onClick={() => setMaterialFilter(null)}
            >
              <span className="truncate">{materialFilter.label}</span>
              <span className="shrink-0 text-muted-foreground">清除</span>
            </button>
          )}
          {issueFilter && listView === 'groups' && issueFilterLabel && (
            <button
              type="button"
              className="flex h-6 items-center justify-between gap-1 rounded-md border border-primary/40 bg-primary/5 px-1.5 text-left text-[10px]"
              onClick={() => setIssueFilter(null)}
            >
              <span className="truncate">{issueFilterLabel}</span>
              <span className="shrink-0 text-muted-foreground">清除</span>
            </button>
          )}
          {unlinkedOnly && listView === 'groups' && (
            <button
              type="button"
              className="flex h-6 items-center justify-between gap-1 rounded-md border border-warning/50 bg-warning/10 px-1.5 text-left text-[10px]"
              onClick={() => setUnlinkedOnly(false)}
            >
              <span className="truncate">未关联材料池</span>
              <span className="shrink-0 text-muted-foreground">清除</span>
            </button>
          )}
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto p-2">
          {listView === 'materials' ? (
            <div className="flex flex-col gap-2">
              {materialGroups.map((group) => {
                const kind = group.label === '单词' ? 'vocab' : group.label === '句块' ? 'chunk' : 'pattern'
                const items = group.items.filter((item: any) => materialScope === 'all' || item.count === 0)
                return (
                  <div key={group.label} className="flex flex-col gap-1">
                    <div className="flex items-center justify-between gap-2 px-0.5">
                      <p className="text-[10px] font-medium text-muted-foreground">{group.label}</p>
                      <span className="text-[10px] tabular-nums text-muted-foreground">{group.usedIds.length}/{group.items.length}</span>
                    </div>
                    {items.length ? items.map((item: any) => {
                      const used = item.count > 0
                      const groups = materialGroupCount(kind, item.id)
                      const active = materialFilter?.kind === kind && materialFilter.id === item.id
                      return (
                        <button
                          key={item.id}
                          type="button"
                          className={cn(
                            'flex items-center justify-between gap-2 rounded-md border px-1.5 py-1 text-left',
                            active ? 'border-primary/40 bg-primary/5' : 'border-border/60 bg-background hover:bg-muted/30',
                            !used && 'border-warning/40 bg-warning/5',
                          )}
                          onClick={() => {
                            setMaterialFilter({ kind, id: item.id, label: group.getText(item) })
                            setListView('groups')
                          }}
                        >
                          <span className="min-w-0 truncate text-[11px]">{group.getText(item)}</span>
                          <span className="shrink-0 text-[10px] tabular-nums text-muted-foreground">
                            {used ? `${groups}组 · x${item.count}` : '未覆盖'}
                          </span>
                        </button>
                      )
                    }) : (
                      <p className="px-1 py-1 text-[10px] text-muted-foreground">{materialScope === 'missing' ? '已全部覆盖' : '暂无'}</p>
                    )}
                  </div>
                )
              })}
            </div>
          ) : local.pipeline.length === 0 ? (
            <p className="px-2 py-6 text-center text-xs text-muted-foreground">还没有题目</p>
          ) : filteredPipeline.length === 0 ? (
            <div className="flex flex-col items-center gap-2 px-2 py-6 text-center">
              <p className="text-xs text-muted-foreground">
                {materialFilter
                  ? selectedMaterialCount === 0
                    ? `「${materialFilter.label}」还没有题目`
                    : '当前筛选下没有题组'
                  : issueFilterLabel
                    ? `「${issueFilterLabel}」下没有题组`
                    : unlinkedOnly
                      ? '没有未关联材料池的题组'
                      : issueFilter === 'surplus'
                        ? '没有可精简的多余题组'
                        : '当前筛选下没有题组'}
              </p>
              {((materialFilter && selectedMaterialCount === 0) || issueFilter === 'zh_chunk' || issueFilter === 'en_chunk' || issueFilter === 'pattern' || issueFilter === 'coverage') && (
                <Button
                  type="button"
                  size="sm"
                  className="h-6 px-2 text-[11px]"
                  disabled={aiGeneratingMissing || Boolean(reviewingItemId)}
                  onClick={() => {
                    if (issueFilter === 'zh_chunk') void generateMissingPracticeItems(false, undefined, true, 'zh_to_en')
                    else if (issueFilter === 'en_chunk') void generateMissingPracticeItems(false, undefined, true, 'en_to_zh')
                    else if (issueFilter === 'pattern') void generateMissingPracticeItems(false, undefined, true, 'pattern_drill')
                    else void generateMissingPracticeItems(false)
                  }}
                >
                  {aiGeneratingMissing ? <Loader2 className="size-3 animate-spin" /> : issueFilter && issueFilter !== 'coverage' ? <Layers className="size-3" /> : <Sparkles className="size-3" />}
                  {issueFilter && issueFilter !== 'coverage' ? '扩展补齐' : 'AI 生成'}
                </Button>
              )}
            </div>
          ) : (
            <div className="flex flex-col gap-1.5">
              {filteredPipeline.map(({ item, idx }) => {
                const active = item.id === selectedItemId
                return (
                  <div
                    key={item.id}
                    role="button"
                    tabIndex={0}
                    className={cn(
                      'group cursor-pointer rounded-md border px-1.5 py-1 transition-colors',
                      active ? 'border-primary/40 bg-primary/5' : 'border-border/60 bg-background hover:bg-muted/30',
                    )}
                    onClick={() => setSelectedItemId(item.id)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault()
                        setSelectedItemId(item.id)
                      }
                    }}
                  >
                    <div className="flex items-center gap-1">
                      <div className="flex min-w-0 flex-1 items-center gap-1.5 py-1 text-left">
                        <span className={cn(
                          'flex size-4 shrink-0 items-center justify-center rounded-full text-[10px] font-semibold tabular-nums',
                          active ? 'bg-primary text-primary-foreground' : 'bg-muted text-muted-foreground',
                        )}>
                          {idx + 1}
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="flex items-center gap-1">
                            <span className="truncate text-xs font-medium">{item.title || typeLabel(item)}</span>
                            <span className="shrink-0 text-[10px] text-muted-foreground">{itemCountLabel(item)}</span>
                          </span>
                          <span className="block truncate text-[10px] text-muted-foreground">
                            {typeLabel(item)}
                            {'direction' in item ? ` · ${item.direction === 'en_to_zh' ? '英→中' : '中→英'}` : ''}
                          </span>
                        </span>
                      </div>
                      <div className="flex shrink-0 items-center" onClick={(event) => event.stopPropagation()}>
                        <Button variant="ghost" size="icon-sm" className="size-5" disabled={idx === 0} onClick={() => moveItem(idx, -1)}>
                          <ChevronUp className="size-3" />
                        </Button>
                        <Button variant="ghost" size="icon-sm" className="size-5" disabled={idx === local.pipeline.length - 1} onClick={() => moveItem(idx, 1)}>
                          <ChevronDown className="size-3" />
                        </Button>
                        <Button variant="ghost" size="icon-sm" className="size-5 text-destructive" onClick={() => deleteItem(idx)}>
                          <Trash2 className="size-3" />
                        </Button>
                      </div>
                    </div>
                    <div className="pl-6">
                      {renderItemMaterialPopover(item)}
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </div>

        <div className="shrink-0 border-t border-border/60 px-2 py-2">
          <div className="mb-1 flex items-center justify-end">
            <Popover>
              <PopoverTrigger asChild>
                <Button variant="ghost" size="icon-sm" className="size-5 text-muted-foreground">
                  <Info className="size-3.5" />
                </Button>
              </PopoverTrigger>
              <PopoverContent className="w-[26rem] p-2" align="start" side="bottom">
                <p className="text-xs font-semibold">推荐编排</p>
                <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">
                  至少 3 步；推荐步数按材料池规模估算，大约每项材料 1 组，并可再留几组扩展，每组大约 2-4 题。先中译英，再英译中，最后用句型操练、一词多句或句子拆解收束。
                </p>
                <div className="mt-2 grid grid-cols-2 gap-1.5">
                  {itemTypeOptions.map(({ type, label, description, icon: Icon }) => (
                    <div key={type} className="rounded-md bg-muted/20 p-2">
                      <div className="flex items-center gap-1.5">
                        <Icon className="size-3.5 text-muted-foreground" />
                        <p className="text-xs font-semibold">{label}</p>
                      </div>
                      <p className="mt-1 text-[11px] leading-snug text-muted-foreground">{description}</p>
                    </div>
                  ))}
                </div>
              </PopoverContent>
            </Popover>
          </div>
          <div className="grid grid-cols-2 gap-1">
            {itemTypeOptions.map(({ type, label, icon: Icon }) => (
              <button
                key={type}
                type="button"
                className="group flex h-6 items-center gap-1 rounded-md border border-border/60 bg-background px-1.5 text-left text-[11px] font-medium transition-colors hover:border-primary/40 hover:bg-primary/5"
                onClick={() => addItem(type)}
              >
                <Icon className="size-3 text-muted-foreground transition-colors group-hover:text-primary" />
                <span className="min-w-0 flex-1 truncate">{label}</span>
                <Plus className="size-3 text-muted-foreground transition-colors group-hover:text-primary" />
              </button>
            ))}
          </div>
        </div>

        <div className="shrink-0 border-t border-border/60 px-2 py-2">
          <Popover open={validationOpen} onOpenChange={setValidationOpen}>
            <PopoverTrigger asChild>
              <button
                type="button"
                className={cn(
                  'flex w-full items-center justify-between rounded-md border px-2 py-1.5 text-left transition-colors hover:bg-muted/20',
                  validationTone === 'ok' && 'border-success/40 bg-success/5',
                  validationTone === 'warn' && 'border-warning/40 bg-warning/5',
                  validationTone === 'error' && 'border-destructive/40 bg-destructive/5',
                )}
              >
                <span className="flex min-w-0 items-center gap-1.5">
                  {validationTone === 'ok' ? (
                    <CheckCircle2 className="size-3.5 shrink-0 text-success" />
                  ) : (
                    <AlertTriangle className={cn('size-3.5 shrink-0', validationTone === 'warn' ? 'text-warning' : 'text-destructive')} />
                  )}
                  <span className="truncate text-[11px] font-medium">{validationLabel}</span>
                  <span className="shrink-0 text-[10px] tabular-nums text-muted-foreground">
                    {local.pipeline.length} 步 · {totalPracticeItems} 题
                    {validationIssueCount ? ` · ${validationIssueCount} 项` : ''}
                  </span>
                </span>
                <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
              </button>
            </PopoverTrigger>
            <PopoverContent className="w-80 p-2" align="start" side="right">
              <div className="flex flex-col gap-1.5">
                <div className="grid grid-cols-3 gap-1.5">
                  {[
                    ['中译英', `${zhChunkItems}`],
                    ['英译中', `${enChunkItems}`],
                    ['句型', `${patternItems}`],
                    ['拓展', `${vocabPatternGroups + decompositionLevels}`],
                    ['步骤', totalMaterialCount ? `${linkedStepCount}/${local.pipeline.length}` : `${local.pipeline.length}`],
                    ['总题量', totalMaterialCount ? `${linkedPracticeItems}/${totalPracticeItems}` : `${totalPracticeItems}`],
                  ].map(([label, value]) => (
                    <div key={label} className="rounded-md bg-muted/30 px-2 py-1">
                      <p className="text-[10px] text-muted-foreground">{label}</p>
                      <p className="text-xs font-semibold tabular-nums">{value}</p>
                    </div>
                  ))}
                </div>
                <Separator />
                {validationItems.map((item) => {
                  const clickable = item.tone !== 'ok' && Boolean(item.filter)
                  const content = (
                    <>
                      {item.tone === 'ok' ? (
                        <CheckCircle2 className="mt-0.5 size-3 shrink-0 text-success" />
                      ) : (
                        <AlertTriangle className={cn('mt-0.5 size-3 shrink-0', item.tone === 'warn' ? 'text-warning' : 'text-destructive')} />
                      )}
                      <div className="min-w-0">
                        <p className="text-[10px] font-medium leading-none">{item.label}</p>
                        <p className="mt-0.5 text-[10px] leading-snug text-muted-foreground">{item.detail}</p>
                      </div>
                    </>
                  )
                  if (!clickable) {
                    return (
                      <div key={item.id} className="flex gap-2 rounded-md bg-muted/20 px-2 py-1.5">
                        {content}
                      </div>
                    )
                  }
                  return (
                    <button
                      key={item.id}
                      type="button"
                      className="flex w-full gap-2 rounded-md bg-muted/20 px-2 py-1.5 text-left transition-colors hover:bg-muted/40"
                      onClick={() => applyIssueFilter(item)}
                    >
                      {content}
                    </button>
                  )
                })}
              </div>
            </PopoverContent>
          </Popover>
        </div>
      </aside>

      <section className="flex min-h-0 min-w-0 flex-col rounded-lg border border-border/70 bg-background">
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border/60 px-3 py-2">
          <p className="truncate text-xs font-semibold">
            {selectedItem ? selectedItem.title || '未命名练习' : '选择或添加练习组'}
          </p>
          {selectedItem && (
            <div className="flex shrink-0 items-center gap-2">
              <span className="text-[10px] text-muted-foreground">
                {typeLabel(selectedItem)} · {itemCountLabel(selectedItem)} · 第 {selectedIndex + 1} 步
              </span>
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-6 gap-1 px-2 text-[11px]"
                disabled={bindingMaterialRefs || aiGeneratingMissing || aiHintingAll || aiAudioAll || qualityChecking || Boolean(reviewingItemId)}
                title="用 AI 检查当前题组并补上材料库绑定"
                onClick={() => void bindMaterialRefs([selectedItem.id])}
              >
                {bindingMaterialRefs ? <Loader2 className="size-3 animate-spin" /> : <Link2 className="size-3" />}
                检查
              </Button>
            </div>
          )}
        </div>

        <div className="warmup-scroll min-h-0 min-w-0 flex-1 overflow-auto px-3 py-2.5">
          {selectedItem ? (
            renderItemForm(selectedItem, selectedIndex)
          ) : (
            <p className="px-2 py-10 text-center text-xs text-muted-foreground">从左侧添加题型</p>
          )}
        </div>
      </section>
      </div>
    </div>
  )
}
