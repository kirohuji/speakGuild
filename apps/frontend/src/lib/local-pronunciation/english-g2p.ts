import { dictionary } from 'cmu-pronouncing-dictionary'

const ARPABET_IPA: Record<string, string> = {
  AA: 'ɑ', AE: 'æ', AH: 'ʌ', AO: 'ɔ', AW: 'aʊ', AY: 'aɪ', EH: 'ɛ', ER: 'ɝ', EY: 'eɪ',
  IH: 'ɪ', IY: 'i', OW: 'oʊ', OY: 'ɔɪ', UH: 'ʊ', UW: 'u',
  B: 'b', CH: 'tʃ', D: 'd', DH: 'ð', F: 'f', G: 'g', HH: 'h', JH: 'dʒ', K: 'k', L: 'l',
  M: 'm', N: 'n', NG: 'ŋ', P: 'p', R: 'ɹ', S: 's', SH: 'ʃ', T: 't', TH: 'θ', V: 'v', W: 'w', Y: 'j', Z: 'z', ZH: 'ʒ',
}
const VOWELS = new Set(['AA', 'AE', 'AH', 'AO', 'AW', 'AY', 'EH', 'ER', 'EY', 'IH', 'IY', 'OW', 'OY', 'UH', 'UW'])

export interface PronunciadaPhone {
  ipa: string
  nucleus: boolean
  alts: unknown[]
  tense: null
  length: null
}

export interface PronunciadaTarget {
  format: 'pronunciada-target'
  version: 1
  lang: 'en'
  text: string
  warnings: string[]
  words: Array<{
    text: string
    char_span: [number, number]
    syllables: Array<{
      text: string
      stress: number
      tone: null
      tone_lexical: null
      tone_alts: unknown[]
      phones: PronunciadaPhone[]
    }>
    alternatives: unknown[]
    uncertain: boolean
    oov: boolean
  }>
}

function lookupPhones(word: string) {
  const key = word.toLowerCase()
  return dictionary[key] ?? dictionary[key.replace(/'/g, '')] ?? null
}

function phonesFromArpabet(arpabet: string): { phones: PronunciadaPhone[]; stress: number } | null {
  const tokens = arpabet.trim().split(/\s+/).filter(Boolean)
  if (!tokens.length) return null
  let stress = 0
  const phones: PronunciadaPhone[] = []
  for (const token of tokens) {
    const stressMatch = token.match(/^(.*?)([0-2])$/)
    const base = (stressMatch?.[1] ?? token).toUpperCase()
    const digit = stressMatch ? Number(stressMatch[2]) : null
    if (digit && digit > stress) stress = digit
    const ipa = base === 'AH' && digit === 0 ? 'ə' : ARPABET_IPA[base]
    if (!ipa) return null
    phones.push({ ipa, nucleus: VOWELS.has(base), alts: [], tense: null, length: null })
  }
  return { phones, stress: stress || 1 }
}

export function tokenizeEnglish(text: string) {
  const words: Array<{ text: string; start: number; end: number }> = []
  const pattern = /[A-Za-z]+(?:'[A-Za-z]+)?|\d+/g
  let match: RegExpExecArray | null
  while ((match = pattern.exec(text))) words.push({ text: match[0], start: match.index, end: match.index + match[0].length })
  return words
}

/** Build a pronunciada target from English text. Returns null when any word cannot be converted. */
export function englishPhonesFor(text: string): PronunciadaTarget | null {
  const tokens = tokenizeEnglish(text)
  if (!tokens.length) return null
  const words: PronunciadaTarget['words'] = []
  for (const token of tokens) {
    const arpabet = lookupPhones(token.text)
    if (!arpabet) return null
    const converted = phonesFromArpabet(arpabet.split('  ')[0] ?? arpabet)
    if (!converted) return null
    words.push({
      text: token.text,
      char_span: [token.start, token.end],
      syllables: [{ text: '', stress: converted.stress, tone: null, tone_lexical: null, tone_alts: [], phones: converted.phones }],
      alternatives: [],
      uncertain: false,
      oov: false,
    })
  }
  return { format: 'pronunciada-target', version: 1, lang: 'en', text, warnings: [], words }
}
