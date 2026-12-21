const ZH_SENTENCE_RE = /[^。！？!?；;]+[。！？!?；;]+["'”’」』)]*|[^。！？!?；;]+$/g
const EN_TITLE_ABBREVIATION_RE = /\b(?:Mr|Mrs|Ms|Dr|Prof|Sr|Jr|St)\.$/i
const EN_MID_ABBREVIATION_RE = /\b(?:vs|etc|approx|e\.g|i\.e)\.$/i
const EN_TIME_ABBREVIATION_RE = /\b(?:a\.m|p\.m|U\.S|U\.K)\.$/i

export type AlignLanguage = 'zh' | 'en'

function splitChineseBlock(block: string) {
  const parts = block.match(ZH_SENTENCE_RE)
  if (parts?.length) return parts.map((item) => item.trim()).filter(Boolean)
  return [block]
}

function splitEnglishBlock(block: string) {
  const sentences: string[] = []
  let current = ''
  for (let index = 0; index < block.length; index += 1) {
    current += block[index]
    if (!/[.!?]/.test(block[index])) continue
    const rest = block.slice(index + 1)
    const trailing = rest.match(/^["'”’)\]」』]+/)
    if (trailing) {
      current += trailing[0]
      index += trailing[0].length
    }
    const after = block.slice(index + 1)
    const atEnd = !after.trim()
    const nextStartsSentence = /^\s+["'“‘(\[]*[A-Z0-9]/.test(after)
    const currentSentence = current.trim()
    const keepAbbreviation = EN_TITLE_ABBREVIATION_RE.test(currentSentence)
      || EN_MID_ABBREVIATION_RE.test(currentSentence)
      || (EN_TIME_ABBREVIATION_RE.test(currentSentence) && !atEnd && !nextStartsSentence)
    if (!keepAbbreviation && (atEnd || nextStartsSentence)) {
      const sentence = current.trim()
      if (sentence) sentences.push(sentence)
      current = ''
    }
  }
  if (current.trim()) sentences.push(current.trim())
  return sentences.length ? sentences : [block]
}

export function splitAlignedSentences(text: string, language: AlignLanguage = 'zh') {
  const normalized = text.replace(/\r\n/g, '\n').trim()
  if (!normalized) return []
  const sentences: string[] = []
  for (const block of normalized.split(/\n+/).map((item) => item.trim()).filter(Boolean)) {
    sentences.push(...(language === 'en' ? splitEnglishBlock(block) : splitChineseBlock(block)))
  }
  return sentences
}

export function joinAlignedSentences(parts: string[]) {
  return parts.map((item) => item.trim()).filter(Boolean).join('\n')
}
