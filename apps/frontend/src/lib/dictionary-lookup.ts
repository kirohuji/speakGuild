import type { DictionaryEntry } from '@/features/admin/api-dictionary'
import { get, post } from '@/lib/request'
import { learningContentRepository } from '@/lib/offline'
import { assetCacheService } from '@/lib/offline/asset-cache.service'
import { resolveDisplayAssetUrl } from '@/lib/file-asset-reference'
import { isNative } from '@/lib/native'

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
  if (isNative()) {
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
