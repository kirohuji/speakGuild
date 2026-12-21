import { englishWordsMatch } from '@/features/admin/lib/english-material-match'

export type WarmupMaterialKind = 'vocab' | 'chunk' | 'pattern'

export interface WarmupMaterialRef {
  kind: WarmupMaterialKind
  id: string
  lemma: string
}

export interface WarmupMaterialPool {
  vocabs?: Array<{ id: string; word: string }>
  chunks?: Array<{ id: string; text: string }>
  patterns?: Array<{ id: string; pattern: string }>
}

type WarmupItemLike = {
  type?: string
  kind?: string
  chunk?: string
  pattern?: string
  vocabWord?: string
  sourceText?: string
  sourceKind?: string
  materialRef?: WarmupMaterialRef | null
}

const normalizeMaterialText = (value?: string) => String(value ?? '')
  .toLowerCase()
  .replace(/[’‘]/g, "'")
  .replace(/\s+/g, ' ')
  .trim()

const tokenizeMaterialWords = (value?: string) => normalizeMaterialText(value).match(/[a-z]+(?:'[a-z]+)?|\d+/g) ?? []

const lemmaPhraseMatch = (left?: string, right?: string) => {
  const leftWords = tokenizeMaterialWords(left)
  const rightWords = tokenizeMaterialWords(right)
  if (!leftWords.length || leftWords.length !== rightWords.length) return false
  return leftWords.every((word, index) => englishWordsMatch(word, rightWords[index]))
}

const poolEntryText = (
  kind: WarmupMaterialKind,
  pool: WarmupMaterialPool,
  id: string,
) => {
  if (kind === 'vocab') return pool.vocabs?.find((item) => item.id === id)?.word
  if (kind === 'chunk') return pool.chunks?.find((item) => item.id === id)?.text
  return pool.patterns?.find((item) => item.id === id)?.pattern
}

export const warmupDeclaredTarget = (item: WarmupItemLike) => {
  if (item.type === 'chunk_substitution') return String(item.chunk ?? '').trim()
  if (item.type === 'pattern_drill') return String(item.pattern ?? '').trim()
  if (item.type === 'vocab_sentence_building') return String(item.vocabWord ?? '').trim()
  return String(item.sourceText ?? '').trim()
}

const preferredKinds = (item: WarmupItemLike): WarmupMaterialKind[] => {
  if (item.type === 'chunk_substitution') return item.kind === 'word' ? ['vocab', 'chunk'] : ['chunk', 'vocab']
  if (item.type === 'pattern_drill') return ['pattern']
  if (item.type === 'vocab_sentence_building') return ['vocab']
  if (item.sourceKind === 'vocab' || item.sourceKind === 'chunk' || item.sourceKind === 'pattern') return [item.sourceKind]
  return ['vocab', 'chunk', 'pattern']
}

const findPoolMaterial = (
  kind: WarmupMaterialKind,
  text: string,
  pool: WarmupMaterialPool,
): WarmupMaterialRef | null => {
  const needle = normalizeMaterialText(text)
  if (!needle) return null
  const entries = kind === 'vocab'
    ? (pool.vocabs ?? []).map((item) => ({ id: item.id, lemma: item.word }))
    : kind === 'chunk'
      ? (pool.chunks ?? []).map((item) => ({ id: item.id, lemma: item.text }))
      : (pool.patterns ?? []).map((item) => ({ id: item.id, lemma: item.pattern }))

  const exact = entries.find((entry) => normalizeMaterialText(entry.lemma) === needle)
  if (exact) return { kind, id: exact.id, lemma: exact.lemma }

  const lemmaHit = entries.find((entry) => lemmaPhraseMatch(entry.lemma, text))
  return lemmaHit ? { kind, id: lemmaHit.id, lemma: lemmaHit.lemma } : null
}

export const resolveWarmupMaterialRef = (
  item: WarmupItemLike,
  pool: WarmupMaterialPool,
): WarmupMaterialRef | null => {
  if (item.materialRef?.id && item.materialRef.kind) {
    const liveLemma = poolEntryText(item.materialRef.kind, pool, item.materialRef.id)
    if (liveLemma) {
      return { kind: item.materialRef.kind, id: item.materialRef.id, lemma: liveLemma }
    }
    return null
  }

  const target = warmupDeclaredTarget(item)
  if (!target) return null
  for (const kind of preferredKinds(item)) {
    const hit = findPoolMaterial(kind, target, pool)
    if (hit) return hit
  }
  return null
}

export const warmupMaterialRefInPool = (
  ref: WarmupMaterialRef | null | undefined,
  pool: WarmupMaterialPool,
) => Boolean(ref?.id && poolEntryText(ref.kind, pool, ref.id))

const withDeclaredLemma = <T extends WarmupItemLike>(item: T, ref: WarmupMaterialRef): T => {
  if (item.type === 'chunk_substitution') return { ...item, chunk: ref.lemma, materialRef: ref }
  if (item.type === 'pattern_drill') return { ...item, pattern: ref.lemma, materialRef: ref }
  if (item.type === 'vocab_sentence_building') return { ...item, vocabWord: ref.lemma, materialRef: ref }
  return {
    ...item,
    sourceText: ref.lemma,
    sourceKind: ref.kind,
    materialRef: ref,
  }
}

export const attachWarmupMaterialRef = <T extends WarmupItemLike>(
  item: T,
  pool: WarmupMaterialPool,
): T => {
  const declared = warmupDeclaredTarget(item)
  if (item.materialRef?.id && item.materialRef.kind) {
    const liveLemma = poolEntryText(item.materialRef.kind, pool, item.materialRef.id)
    const storedLemma = item.materialRef.lemma
    const targetStillMatches = !declared
      || normalizeMaterialText(declared) === normalizeMaterialText(liveLemma ?? storedLemma)
      || lemmaPhraseMatch(declared, liveLemma ?? storedLemma)
    if (liveLemma && targetStillMatches) {
      return withDeclaredLemma(item, { kind: item.materialRef.kind, id: item.materialRef.id, lemma: liveLemma })
    }
    if (!liveLemma && targetStillMatches) return item
  }

  const resolved = resolveWarmupMaterialRef({ ...item, materialRef: undefined }, pool)
  if (!resolved) {
    const { materialRef: _removed, ...rest } = item
    return rest as T
  }
  return withDeclaredLemma(item, resolved)
}

export const attachWarmupMaterialRefs = <T extends WarmupItemLike>(
  pipeline: T[],
  pool: WarmupMaterialPool,
) => pipeline.map((item) => attachWarmupMaterialRef(item, pool))

export const warmupMaterialKindLabel = (kind?: WarmupMaterialKind) => (
  kind === 'vocab' ? '单词库' : kind === 'chunk' ? '句块库' : kind === 'pattern' ? '句型库' : '材料库'
)
