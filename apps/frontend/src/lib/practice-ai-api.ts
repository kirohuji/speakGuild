import instance, { post } from './request'
import { learningContentRepository } from '@/lib/offline'

const API_BASE = (import.meta as any).env?.VITE_API_BASE_URL ?? '/api/v1/manyu'

export type TranscribeRecordingResult = {
  audioBase64: string
  mimeType: string
  text: string | null
  audioUrl: string | null
  wordTimestamps: Array<{ text: string; start_time: number; end_time?: number }> | null
}

export interface WordExampleItem {
  en: string
  zh: string
  level: 'basic' | 'intermediate' | 'advanced'
  note?: string
}

export interface WordEnrichmentResult {
  chineseTranslation: string
  phonetic?: string
  audioUrl?: string
  meanings: Array<{ partOfSpeech: string; chineseGloss: string }>
  examples: WordExampleItem[]
  memoryTip: string
  /** AI 四小节讲解（词典仅作证据）；语料库词条会直接带回 description */
  description?: string
}

/** 上传录音 → Whisper 转写 */
export const transcribeRecording = (
  audioBlob: Blob,
  filename = 'recording.webm',
  language?: string,
): Promise<TranscribeRecordingResult> => {
  const form = new FormData()
  form.append('audio', audioBlob, filename)
  if (language) form.append('language', language)
  return instance.post('/tts/transcribe-recording', form, {
    headers: { 'Content-Type': 'multipart/form-data' },
    timeout: 120_000,
  }) as any
}

/** 单词增强：AI 学习卡（讲解/例句），词典仅作证据。独立 key，避免覆盖 managed dictionary_entries。 */
const _wordCache = new Map<string, WordEnrichmentResult>()
/** v2：不再把 dictionary 义项/例句当学习卡缓存；旧 enrich: 键可忽略。 */
const enrichStoreKey = (word: string) => `enrich:v2:${word.toLowerCase().trim()}`

function isEnrichmentPayload(value: unknown): value is WordEnrichmentResult {
  if (!value || typeof value !== 'object') return false
  const record = value as Record<string, unknown>
  return typeof record.chineseTranslation === 'string'
    || typeof record.memoryTip === 'string'
    || typeof record.description === 'string'
}

export async function enrichWord(
  word: string,
  englishDefinitions?: string
): Promise<WordEnrichmentResult> {
  const key = word.toLowerCase().trim()
  if (_wordCache.has(key)) return _wordCache.get(key)!
  const storeKey = enrichStoreKey(key)
  const cachedRow = await learningContentRepository.getDictionaryEntry(storeKey)
  const cachedData = (cachedRow?.data ?? cachedRow) as WordEnrichmentResult | null
  if (cachedData && isEnrichmentPayload(cachedData)) {
    _wordCache.set(key, cachedData)
    return cachedData
  }

  try {
    const data = await post<WordEnrichmentResult>('/practice-ai/word-enrichment', {
      word: key,
      englishDefinitions,
    }, {
      dedupe: true,
      failureCooldownMs: 60_000,
    })
    _wordCache.set(key, data)
    await learningContentRepository.saveDictionaryEntry(storeKey, data)
    return data
  } catch (error) {
    if (cachedData && isEnrichmentPayload(cachedData)) return cachedData
    throw error
  }
}
