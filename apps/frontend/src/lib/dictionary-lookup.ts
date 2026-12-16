import type { DictionaryEntry, DictionarySearchResult } from '@/features/admin/api-dictionary'
import { searchDictionary, type DictionarySearchPage } from '@/features/admin/api-dictionary'
import { get, post } from '@/lib/request'
import { learningContentRepository } from '@/lib/offline'
import { assetCacheService } from '@/lib/offline/asset-cache.service'
import { resolveDisplayAssetUrl } from '@/lib/file-asset-reference'
import { hasAppFilesystem } from '@/lib/native'

const dictionaryCache = new Map<string, DictionaryEntry | null>()

function isManagedDictionaryPayload(value: unknown): value is DictionaryEntry {
  if (!value || typeof value !== 'object') return false
  const record = value as Record<string, unknown>
  if (typeof record.chineseTranslation === 'string' || typeof record.memoryTip === 'string') return false
  return Boolean(record.word || record.senseClusters || record.senses)
}

function rememberManagedEntry(key: string, entry: DictionaryEntry) {
  dictionaryCache.set(key, entry)
  void learningContentRepository.saveDictionaryEntry(key, entry)
}

/** Managed dictionary: local SQLite → network → persist. Shared by insight + word lookup drawer. */
export async function lookupManagedDictionary(word: string): Promise<DictionaryEntry | null> {
  const key = word.toLowerCase().trim()
  if (!key) return null
  if (dictionaryCache.has(key)) return dictionaryCache.get(key)!
  const localEntry = await learningContentRepository.getDictionaryEntry(key)
  const localData = localEntry?.data ?? localEntry
  if (isManagedDictionaryPayload(localData)) {
    dictionaryCache.set(key, localData)
    return localData
  }
  try {
    const entry = await get<DictionaryEntry>(`/dictionary/${encodeURIComponent(key)}`)
    if (!isManagedDictionaryPayload(entry)) {
      dictionaryCache.set(key, null)
      return null
    }
    rememberManagedEntry(key, entry)
    return entry
  } catch {
    dictionaryCache.set(key, null)
    return null
  }
}

/** Persist an updated managed entry after ensure-audio APIs. */
export async function cacheManagedDictionaryEntry(entry: DictionaryEntry): Promise<void> {
  const key = entry.word?.toLowerCase?.()?.trim?.() || ''
  if (!key || !isManagedDictionaryPayload(entry)) return
  rememberManagedEntry(key, entry)
}

export type OfflineWordExample = {
  en: string
  zh?: string
  note?: string
  audioUrl?: string | null
}

/** Normalized offline pack / library vocab (read-only via getVocabulary). */
export type OfflineWordPack = {
  word: string
  meaning: string
  description: string
  phoneticUs: string
  phoneticUk: string
  audioUsUrl: string | null
  audioUkUrl: string | null
  examples: OfflineWordExample[]
}

function textOrEmpty(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function normalizeOfflineExamples(value: unknown): OfflineWordExample[] {
  let raw: unknown = value
  if (typeof raw === 'string') {
    const text = raw.trim()
    try {
      raw = JSON.parse(raw)
    } catch {
      return text ? [{ en: text }] : []
    }
  }
  if (!Array.isArray(raw)) return []
  return raw
    .map((item) => {
      if (typeof item === 'string') {
        const en = item.trim()
        return en ? { en } : null
      }
      if (!item || typeof item !== 'object') return null
      const record = item as Record<string, unknown>
      const en = textOrEmpty(record.en) || textOrEmpty(record.english) || textOrEmpty(record.sentence) || textOrEmpty(record.text)
      if (!en) return null
      const zh = textOrEmpty(record.zh) || textOrEmpty(record.cn) || textOrEmpty(record.chinese) || textOrEmpty(record.translation)
      const note = textOrEmpty(record.note)
      const audioUrl = textOrEmpty(record.audioUrl) || null
      return {
        en,
        ...(zh ? { zh } : {}),
        ...(note ? { note } : {}),
        ...(audioUrl ? { audioUrl } : {}),
      }
    })
    .filter(Boolean) as OfflineWordExample[]
}

/**
 * Build library save payload for lookup/search collect.
 * Prefer installed vocabulary UUID as sourceId — never word:lookup:<text>.
 */
export async function buildWordLibrarySavePayload(input: {
  word: string
  meaning?: string | null
  description?: string | null
  examples?: unknown
  phoneticUs?: string | null
  phoneticUk?: string | null
  audioUsUrl?: string | null
  audioUkUrl?: string | null
}): Promise<{ sourceId: string; contentSnapshot: Record<string, unknown> }> {
  const word = input.word.trim()
  const pack = await learningContentRepository.getVocabulary(word).catch(() => null) as Record<string, unknown> | null
  const rawId = String(pack?.id ?? '').trim().replace(/^(word|chunk|pattern):/i, '')
  const sourceId = rawId && !/^lookup:/i.test(rawId) ? rawId : `word:${word}`
  return {
    sourceId,
    contentSnapshot: {
      ...(pack && typeof pack === 'object' ? pack : {}),
      id: sourceId,
      word: String(pack?.word ?? word).trim() || word,
      meaning: input.meaning?.trim() || (typeof pack?.meaning === 'string' ? pack.meaning : '') || undefined,
      description: input.description?.trim()
        || (typeof pack?.description === 'string' ? pack.description : '')
        || undefined,
      examples: input.examples ?? pack?.examples,
      phoneticUs: input.phoneticUs ?? pack?.phoneticUs ?? undefined,
      phoneticUk: input.phoneticUk ?? pack?.phoneticUk ?? undefined,
      audioUsUrl: input.audioUsUrl ?? pack?.audioUsUrl ?? null,
      audioUkUrl: input.audioUkUrl ?? pack?.audioUkUrl ?? null,
    },
  }
}

/** Read-only: installed pack + saved expression snapshot. Does not mutate learning library. */
export async function loadOfflineWordPack(word: string): Promise<OfflineWordPack | null> {
  const key = word.trim()
  if (!key) return null
  const raw = await learningContentRepository.getVocabulary(key).catch(() => null)
  if (!raw || typeof raw !== 'object') return null
  const record = raw as Record<string, unknown>
  const resolvedWord = textOrEmpty(record.word) || key
  const meaning = textOrEmpty(record.meaning) || textOrEmpty(record.chineseTranslation)
  const description = textOrEmpty(record.description)
  const phoneticUs = textOrEmpty(record.phoneticUs) || textOrEmpty(record.phonetic)
  const phoneticUk = textOrEmpty(record.phoneticUk)
  const audioUsUrl = textOrEmpty(record.audioUsUrl) || textOrEmpty(record.audioUrl) || null
  const audioUkUrl = textOrEmpty(record.audioUkUrl) || null
  const examples = normalizeOfflineExamples(record.examples)
  if (!meaning && !description && !phoneticUs && !phoneticUk && examples.length === 0) return null
  return {
    word: resolvedWord,
    meaning,
    description,
    phoneticUs,
    phoneticUk,
    audioUsUrl,
    audioUkUrl,
    examples,
  }
}

function toSuggestion(word: string, entry?: DictionaryEntry | null, fallback?: Partial<DictionarySearchResult>): DictionarySearchResult {
  return {
    word: word.trim(),
    primaryDefinition: (entry ? firstDictionaryZh(entry) : '') || fallback?.primaryDefinition?.trim() || '',
    primaryPOS: fallback?.primaryPOS?.trim() || '',
    clusterCount: fallback?.clusterCount ?? 0,
  }
}

export const WORD_SEARCH_PAGE_SIZE = 20

export type WordSuggestionPage = {
  items: DictionarySearchResult[]
  /** Online corpus total when available; otherwise offline match total. */
  total: number
  hasMore: boolean
}

function isSuggestionWord(word: string) {
  const key = word.trim().toLowerCase()
  // enrich: / phrase: 是本地缓存键，不是可搜词条
  return Boolean(key) && !key.startsWith('enrich:') && !key.startsWith('phrase:')
}

function sortSuggestions(items: DictionarySearchResult[], lower: string) {
  return items.slice().sort((a, b) => {
    const aWord = a.word.toLowerCase()
    const bWord = b.word.toLowerCase()
    const aPrefix = aWord.startsWith(lower) ? 0 : 1
    const bPrefix = bWord.startsWith(lower) ? 0 : 1
    if (aPrefix !== bPrefix) return aPrefix - bPrefix
    if (aWord === lower) return -1
    if (bWord === lower) return 1
    return aWord.localeCompare(bWord)
  })
}

/**
 * True-paginated suggestions: each source uses offset/limit.
 * Page 0 also boosts exact offline/managed hits; later pages advance all sources together.
 */
export async function searchWordSuggestionsPage(
  query: string,
  offset = 0,
  limit = WORD_SEARCH_PAGE_SIZE,
): Promise<WordSuggestionPage> {
  const q = query.trim()
  if (!q) return { items: [], total: 0, hasMore: false }
  const lower = q.toLowerCase()
  const safeOffset = Math.max(0, offset)
  const safeLimit = Math.min(50, Math.max(1, limit))

  const emptyOnline: DictionarySearchPage = {
    items: [],
    total: 0,
    hasMore: false,
    offset: safeOffset,
    limit: safeLimit,
  }

  const [offlinePack, offlineDict, online] = await Promise.all([
    learningContentRepository.searchVocabularyPage(q, { offset: safeOffset, limit: safeLimit })
      .catch(() => ({ items: [] as any[], total: 0, hasMore: false })),
    learningContentRepository.searchDictionaryEntriesPage(q, { offset: safeOffset, limit: safeLimit })
      .catch(() => ({ items: [] as Array<{ word: string; data: any }>, total: 0, hasMore: false })),
    searchDictionary(q, { offset: safeOffset, limit: safeLimit }).catch(() => emptyOnline),
  ])

  const byWord = new Map<string, DictionarySearchResult>()

  for (const item of offlinePack.items) {
    const word = String(item?.word ?? '').trim()
    if (!isSuggestionWord(word)) continue
    byWord.set(word.toLowerCase(), toSuggestion(word, null, {
      primaryDefinition: String(item?.meaning ?? '').trim(),
      primaryPOS: '',
      clusterCount: 0,
    }))
  }

  for (const item of offlineDict.items) {
    const word = String(item.word ?? '').trim()
    if (!isSuggestionWord(word)) continue
    const data = isManagedDictionaryPayload(item.data) ? item.data : null
    const prev = byWord.get(word.toLowerCase())
    byWord.set(word.toLowerCase(), toSuggestion(word, data, prev))
  }

  for (const item of online.items) {
    const key = item.word.trim().toLowerCase()
    if (!isSuggestionWord(key)) continue
    const prev = byWord.get(key)
    byWord.set(key, toSuggestion(item.word, null, {
      primaryDefinition: prev?.primaryDefinition || item.primaryDefinition,
      primaryPOS: prev?.primaryPOS || item.primaryPOS,
      clusterCount: Math.max(prev?.clusterCount || 0, item.clusterCount || 0),
    }))
  }

  if (safeOffset === 0 && /^[a-zA-Z][a-zA-Z'-]*$/.test(q)) {
    if (!byWord.has(lower) || !byWord.get(lower)?.primaryDefinition) {
      const pack = await loadOfflineWordPack(q).catch(() => null)
      if (pack) {
        byWord.set(pack.word.toLowerCase(), toSuggestion(pack.word, null, {
          primaryDefinition: pack.meaning || byWord.get(pack.word.toLowerCase())?.primaryDefinition,
        }))
      }
    }
    if (!byWord.has(lower) || !byWord.get(lower)?.primaryDefinition) {
      const exact = await lookupManagedDictionary(q).catch(() => null)
      if (exact?.word) {
        byWord.set(exact.word.toLowerCase(), toSuggestion(exact.word, exact, byWord.get(exact.word.toLowerCase())))
      }
    }
  }

  const items = sortSuggestions([...byWord.values()], lower)
  const total = Math.max(online.total, offlinePack.total, offlineDict.total, items.length)
  const hasMore = online.hasMore || offlinePack.hasMore || offlineDict.hasMore

  return { items, total, hasMore }
}

/** @deprecated Prefer searchWordSuggestionsPage for infinite scroll. */
export async function searchWordSuggestions(query: string): Promise<DictionarySearchResult[]> {
  const page = await searchWordSuggestionsPage(query, 0, WORD_SEARCH_PAGE_SIZE)
  return page.items
}

function sortedDictionarySenses(entry: DictionaryEntry | null | undefined) {
  if (!entry) return []
  const fromClusters = (entry.senseClusters ?? [])
    .slice()
    .sort((a, b) => a.rank - b.rank)
    .flatMap((cluster) => cluster.senses ?? [])
  if (fromClusters.length) return fromClusters
  return entry.senses ?? []
}

/** First Chinese gloss from managed dictionary entry (for short lookup UI). */
export function firstDictionaryZh(entry: DictionaryEntry | null | undefined): string {
  for (const sense of sortedDictionarySenses(entry)) {
    const zh = sense.translations?.zh?.trim()
    if (zh) return zh
  }
  return ''
}

/** Learning-facing meanings from managed dictionary (common senses first). */
export function dictionaryMeanings(
  entry: DictionaryEntry | null | undefined,
): Array<{ partOfSpeech: string; chineseGloss: string }> {
  return sortedDictionarySenses(entry)
    .filter((sense) => sense.frequency !== 'uncommon')
    .map((sense) => ({
      partOfSpeech: sense.partOfSpeech?.trim() || '',
      chineseGloss: sense.translations?.zh?.trim() || sense.definition?.trim() || '',
    }))
    .filter((item) => item.chineseGloss)
}

function posTokenForHeader(partOfSpeech: string): string {
  const raw = partOfSpeech.trim().toLowerCase()
  if (!raw) return ''
  if (/^(modal\s+v\.|v\.|verb)\b/.test(raw) || raw.includes('verb')) return 'v.'
  if (/^(n\.|noun)\b/.test(raw) || raw.includes('noun')) return 'n.'
  if (/^(adj\.|adjective)\b/.test(raw) || raw.includes('adj')) return 'adj.'
  if (/^(adv\.|adverb)\b/.test(raw) || raw.includes('adv')) return 'adv.'
  if (/^(pron\.|pronoun)\b/.test(raw) || raw.includes('pron')) return 'pron.'
  if (/^(prep\.|preposition)\b/.test(raw) || raw.includes('prep')) return 'prep.'
  if (/^(conj\.|conjunction)\b/.test(raw) || raw.includes('conj')) return 'conj.'
  if (/^(interj\.|int\.|interjection)\b/.test(raw) || raw.includes('interj')) return 'interj.'
  if (/^(det\.|determiner)\b/.test(raw) || raw.includes('det')) return 'det.'
  if (/^(art\.|article)\b/.test(raw) || raw.includes('article')) return 'art.'
  if (/^(phr\.|phrase)\b/.test(raw) || raw.includes('phr')) return 'phr.'
  if (/^(num\.|number)\b/.test(raw) || raw.includes('num')) return 'num.'
  return ''
}

/**
 * Align with AdminContentAiService.enrichVocabulary learnerDefinitions:
 * each Chinese gloss is a keyword under 12 characters — not dictionary prose.
 */
function compactChineseGloss(raw: string, maxChars = 12): string {
  let text = raw.trim()
  if (!text) return ''
  // Skip English definition dumps used as faux Chinese glosses.
  if (/^[A-Za-z]/.test(text) && text.length > 24) return ''
  text = text.replace(/^（[^）]*）\s*/, '').replace(/^\([^)]*\)\s*/, '')
  text = text.split(/[；;。．、]/)[0]?.trim() || text
  text = text.replace(/\s+/g, '')
  const chars = [...text]
  if (chars.length > maxChars) return chars.slice(0, maxChars).join('')
  return text
}

/** True if the line already looks like curated POS keyword glosses (n. … / v. …). */
function looksLikeLearnerMeaning(text: string): boolean {
  return /(?:^|[/\s])(?:n|v|adj|adv|pron|prep|conj|interj|num|det|art|phr|modal\s*v)\.\s*\S/i.test(text)
}

/** Re-compact each POS gloss to ≤12 chars when an older long pack/enrich line sneaks in. */
function compactLearnerMeaningLine(text: string): string {
  const parts = text.split(/\s*\/\s*/).map((part) => part.trim()).filter(Boolean)
  if (!parts.length) return ''
  const rebuilt: string[] = []
  for (const part of parts) {
    const matched = part.match(/^(modal\s*v\.|[a-z]+\.)\s*(.+)$/i)
    if (!matched) {
      const gloss = compactChineseGloss(part)
      if (gloss) rebuilt.push(gloss)
      continue
    }
    const token = posTokenForHeader(matched[1]) || matched[1].toLowerCase().replace(/\s+/g, ' ')
    const glosses = matched[2]
      .split(/[；;]/)
      .map((item) => compactChineseGloss(item))
      .filter(Boolean)
      .slice(0, 2)
    if (!glosses.length) continue
    rebuilt.push(`${token}${glosses.join('；')}`)
  }
  return rebuilt.join(' / ')
}

/**
 * Build POS-grouped keyword line from sense items.
 * Sense count follows enrichVocabulary: no fixed 2–3 quota; each gloss ≤12 chars.
 */
function formatCompactMeaningLine(
  items: Array<{ partOfSpeech: string; chineseGloss: string }>,
): string {
  const grouped = new Map<string, string[]>()
  for (const item of items) {
    const gloss = compactChineseGloss(item.chineseGloss)
    if (!gloss) continue
    const token = posTokenForHeader(item.partOfSpeech) || 'phr.'
    const list = grouped.get(token) ?? []
    if (list.includes(gloss)) continue
    // At most two near-synonyms per POS (enrichVocabulary gloss rule).
    if (list.length >= 2) continue
    list.push(gloss)
    grouped.set(token, list)
  }
  if (grouped.size === 0) return ''
  return [...grouped.entries()]
    .map(([token, glosses]) => `${token}${glosses.join('；')}`)
    .join(' / ')
}

/**
 * Build a WordMeaningLines-compatible string: `v.给 / n.礼物`.
 * Prefer curated pack / AI learner gloss; never dump raw dictionary definition prose.
 */
export function formatWordLookupMeaning(input: {
  packMeaning?: string | null
  entry?: DictionaryEntry | null
  enrichTranslation?: string | null
  enrichMeanings?: Array<{ partOfSpeech: string; chineseGloss: string }> | null
}): string {
  const pack = input.packMeaning?.trim() || ''
  if (pack && looksLikeLearnerMeaning(pack)) {
    return compactLearnerMeaningLine(pack) || pack
  }

  const enrichLine = input.enrichTranslation?.trim() || ''
  if (enrichLine && looksLikeLearnerMeaning(enrichLine)) {
    return compactLearnerMeaningLine(enrichLine) || enrichLine
  }

  const fromEnrichMeanings = formatCompactMeaningLine(input.enrichMeanings ?? [])
  if (fromEnrichMeanings) return fromEnrichMeanings

  const fromDictionary = formatCompactMeaningLine(dictionaryMeanings(input.entry))
  if (fromDictionary) return fromDictionary

  // Curated pack/enrich without POS prefix still preferred over raw first sense.
  if (pack) return pack
  if (enrichLine) return enrichLine

  return compactChineseGloss(firstDictionaryZh(input.entry))
}

/** Example sentences from managed dictionary senses. */
export function dictionaryExamples(
  entry: DictionaryEntry | null | undefined,
): Array<{ en: string; zh: string; note?: string; audioUrl?: string }> {
  const seen = new Set<string>()
  const items: Array<{ en: string; zh: string; note?: string; audioUrl?: string }> = []
  for (const sense of sortedDictionarySenses(entry)) {
    if (sense.frequency === 'uncommon') continue
    for (const example of sense.examples ?? []) {
      const en = example.en?.trim() || ''
      if (!en) continue
      const key = en.toLowerCase()
      if (seen.has(key)) continue
      seen.add(key)
      items.push({
        en,
        zh: example.zh?.trim() || '',
        audioUrl: example.audioUrl,
      })
    }
  }
  return items
}

/** Preferred IPA for an accent, with cross-accent fallback. */
export function dictionaryPhonetic(
  entry: DictionaryEntry | null | undefined,
  type: 'us' | 'uk' = 'us',
): string {
  const list = Array.isArray(entry?.pronunciations) ? entry!.pronunciations : []
  const preferred = list.find((item) => item.type === type && item.isPreferred)?.ipa?.trim()
  if (preferred) return preferred
  const sameType = list.find((item) => item.type === type)?.ipa?.trim()
  if (sameType) return sameType
  const anyPreferred = list.find((item) => item.isPreferred)?.ipa?.trim()
  if (anyPreferred) return anyPreferred
  return list.find((item) => item.ipa?.trim())?.ipa?.trim() || ''
}

function preferredPronunciation(entry: DictionaryEntry | null | undefined, type: 'us' | 'uk' = 'us') {
  const list = Array.isArray(entry?.pronunciations) ? entry!.pronunciations : []
  const variants = list.filter((item) => item?.type === type)
  return variants.find((item) => item.isPreferred) ?? variants[0] ?? null
}

async function resolvePlayableUrl(url: string): Promise<string> {
  const trimmed = url.trim()
  if (!trimmed) return ''
  if (hasAppFilesystem()) {
    const local = await assetCacheService.resolve({
      url: trimmed,
      asFileUri: false,
    }).catch(() => null)
    if (local) return local
  }
  return resolveDisplayAssetUrl(trimmed) || trimmed
}

export async function ensurePronunciationAudio(
  word: string,
  type: 'us' | 'uk' = 'us',
): Promise<{ audioUrl: string; entry: DictionaryEntry }> {
  const key = word.toLowerCase().trim()
  let entry = await lookupManagedDictionary(key)
  const existing = preferredPronunciation(entry, type)?.audioUrl?.trim()
  if (existing) {
    return { audioUrl: await resolvePlayableUrl(existing), entry: entry! }
  }
  const data = await post<{ entry: DictionaryEntry }>(
    `/dictionary/${encodeURIComponent(key)}/audio/ensure-pronunciation`,
    { type, gender: 'female' },
  )
  entry = data.entry
  await cacheManagedDictionaryEntry(entry)
  const audioUrl = preferredPronunciation(entry, type)?.audioUrl?.trim()
  if (!audioUrl) throw new Error('Pronunciation audio unavailable')
  return { audioUrl: await resolvePlayableUrl(audioUrl), entry }
}

export async function ensureExampleAudio(
  word: string,
  text: string,
  type: 'us' | 'uk' = 'us',
): Promise<{ audioUrl: string; entry: DictionaryEntry }> {
  const key = word.toLowerCase().trim()
  const exampleText = text.trim()
  if (!exampleText) throw new Error('Example text required')

  let entry = await lookupManagedDictionary(key)
  const normalized = exampleText.toLowerCase()
  const localMatch = entry?.senseClusters
    ?.flatMap((cluster) => cluster.senses ?? [])
    .flatMap((sense) => sense.examples ?? [])
    .find((example) => (example.en ?? '').trim().toLowerCase() === normalized)
  const existing = localMatch?.audioUrl?.trim()
  if (existing) {
    return { audioUrl: await resolvePlayableUrl(existing), entry: entry! }
  }

  const data = await post<{ audioUrl: string; entry: DictionaryEntry }>(
    `/dictionary/${encodeURIComponent(key)}/audio/ensure-example`,
    { text: exampleText, type, gender: 'female' },
  )
  entry = data.entry
  await cacheManagedDictionaryEntry(entry)
  const audioUrl = data.audioUrl?.trim()
    || entry.senseClusters
      ?.flatMap((cluster) => cluster.senses ?? [])
      .flatMap((sense) => sense.examples ?? [])
      .find((example) => (example.en ?? '').trim().toLowerCase() === normalized)
      ?.audioUrl
      ?.trim()
  if (!audioUrl) throw new Error('Example audio unavailable')
  return { audioUrl: await resolvePlayableUrl(audioUrl), entry }
}

function phraseAudioCacheKey(text: string) {
  const normalized = text.trim().toLowerCase()
  let hash = 0
  for (let i = 0; i < normalized.length; i += 1) {
    hash = ((hash << 5) - hash + normalized.charCodeAt(i)) | 0
  }
  return `phrase:${(hash >>> 0).toString(16)}`
}

/** Chunk / pattern insight examples: ENTTS phrase audio with local URL cache. */
export async function ensurePhraseAudio(
  text: string,
  type: 'us' | 'uk' = 'us',
): Promise<string> {
  const exampleText = text.trim()
  if (!exampleText) throw new Error('Example text required')
  const cacheId = phraseAudioCacheKey(exampleText)
  const cached = await learningContentRepository.getDictionaryEntry(cacheId).catch(() => null)
  const cachedUrl = typeof cached?.data?.audioUrl === 'string'
    ? cached.data.audioUrl.trim()
    : typeof cached?.audioUrl === 'string'
      ? cached.audioUrl.trim()
      : ''
  if (cachedUrl) return resolvePlayableUrl(cachedUrl)

  const data = await post<{ audioUrl: string }>('/dictionary/audio/ensure-phrase', {
    text: exampleText,
    type,
    gender: 'female',
  })
  const audioUrl = data.audioUrl?.trim()
  if (!audioUrl) throw new Error('Example audio unavailable')
  await learningContentRepository.saveDictionaryEntry(cacheId, {
    word: cacheId,
    audioUrl,
    text: exampleText,
  }).catch(() => undefined)
  return resolvePlayableUrl(audioUrl)
}
