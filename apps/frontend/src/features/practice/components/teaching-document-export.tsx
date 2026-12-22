import { useEffect, useMemo, useState, type ReactNode } from 'react'
import {
  Document,
  Font,
  Image,
  Page,
  pdf,
  StyleSheet,
  Text,
  View,
} from '@react-pdf/renderer'
import { Buffer } from 'buffer'
import { isNarrationParagraph, parseDialogueFromCells, splitDialogueBilingual, stripNarrationLabel, type DialogueCellTurn } from '@/lib/dialogue-markdown'
import { assignSpeakerThemes, speakerAvatarSrc } from '@/lib/dialogue-speaker'
import { teachingDialogueAvatarUrl, type TeachingDialogueConfig } from '@/lib/teaching-dialogue'
import { resolveFileAssetUrl } from '@/lib/file-asset-reference'
import { isCachedPlaybackUrl } from '@/lib/offline/asset-cache.service'
import { resolvePackDisplayUrl } from '@/lib/offline/installed-pack-media'
import { readLocalUrlBlob } from '@/lib/offline/read-local-file-blob'

export const TEACHING_DOCUMENT_A4 = {
  widthPx: Math.round((210 * 96) / 25.4),
  heightPx: Math.round((297 * 96) / 25.4),
} as const

type TeachingBlock = {
  id: string
  kind: 'heading' | 'paragraph' | 'list' | 'quote' | 'code' | 'rule' | 'table'
  text: string
  level?: 1 | 2 | 3 | 4 | 5 | 6
  headers?: string[]
  rows?: string[][]
  speakers?: string[]
}

export type TeachingDocumentPageData = TeachingBlock[]

const FONT_FAMILY = 'NotoSansSC'
const BRAND_NAME = '漫语町 · ManYuDing'
let fontRegistered = false

function ensurePdfBrowserGlobals() {
  if (typeof window === 'undefined') return
  const browserGlobal = globalThis as typeof globalThis & { Buffer?: typeof Buffer }
  browserGlobal.Buffer ??= Buffer
}

function registerFont() {
  if (fontRegistered || typeof window === 'undefined') return
  const regularSrc = new URL('/fonts/NotoSansSC-Regular.ttf', window.location.href).href
  const boldSrc = new URL('/fonts/NotoSansSC-Bold.otf', window.location.href).href
  Font.register({ family: FONT_FAMILY, fonts: [{ src: regularSrc, fontWeight: 400 }, { src: boldSrc, fontWeight: 700 }] })
  // react-pdf treats a consecutive CJK string as one "word". Returning the
  // whole value here made that string (and long URLs / identifiers) impossible
  // to wrap, so content beyond the right edge was clipped from the PDF.
  Font.registerHyphenationCallback((word) => {
    if (/[㐀-鿿぀-ヿ가-힯]/u.test(word)) return Array.from(word)
    if (word.length > 20) return word.match(/.{1,12}/gu) ?? [word]
    return [word]
  })
  fontRegistered = true
}

function normalizeInlineMarkdown(value: string) {
  return value
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/\\([\\`*_{}[\]()#+\-.!])/g, '$1')
    .trim()
}

function plainInlineText(value: string) {
  return normalizeInlineMarkdown(value)
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[`*_~]/g, '')
}

function tableCells(line: string) {
  return line.trim().replace(/^\||\|$/g, '').split('|').map((cell) => normalizeInlineMarkdown(cell))
}

function isTableDivider(line: string) {
  return /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(line)
}

function parseTeachingMarkdown(markdown: string): TeachingBlock[] {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n')
  const blocks: TeachingBlock[] = []
  let paragraph: string[] = []
  let list: string[] = []
  let code: string[] = []
  let tableHeaders: string[] | undefined
  let tableRows: string[][] = []
  let inCode = false

  const push = (kind: Exclude<TeachingBlock['kind'], 'table'>, text: string, level?: 1 | 2 | 3 | 4 | 5 | 6) => {
    const clean = kind === 'code' ? text.trim() : normalizeInlineMarkdown(text)
    if (clean) blocks.push({ id: `block-${blocks.length}`, kind, text: clean, level })
  }
  const flushParagraph = () => { if (paragraph.length) push('paragraph', paragraph.join(' ')); paragraph = [] }
  const flushList = () => { if (list.length) push('list', list.join('\n')); list = [] }
  const flushTable = () => {
    if (tableHeaders?.length) blocks.push({ id: `block-${blocks.length}`, kind: 'table', text: '', headers: tableHeaders, rows: tableRows })
    tableHeaders = undefined
    tableRows = []
  }

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!
    const tableRow = /^\s*\|.*\|\s*$/.test(line)
    if (tableHeaders && !tableRow) flushTable()
    if (/^\s*(`{3,}|~{3,})/.test(line)) {
      flushParagraph(); flushList(); flushTable()
      if (inCode) { push('code', code.join('\n')); code = [] }
      inCode = !inCode
      continue
    }
    if (inCode) { code.push(line); continue }
    const heading = line.match(/^\s*(#{1,6})\s+(.+?)\s*#*\s*$/)
    if (heading) {
      flushParagraph(); flushList(); flushTable()
      push('heading', heading[2], heading[1].length as 1 | 2 | 3 | 4 | 5 | 6)
      continue
    }
    if (/^\s*(---+|___+|\*\*\*+)\s*$/.test(line)) {
      flushParagraph(); flushList(); flushTable(); push('rule', '—')
      continue
    }
    const listItem = line.match(/^\s*([-+*]|\d+[.)])\s+(.+)$/)
    if (listItem) {
      flushParagraph(); flushTable()
      const marker = /^\d/.test(listItem[1]) ? listItem[1] : '•'
      list.push(`${marker} ${normalizeInlineMarkdown(listItem[2])}`)
      continue
    }
    const quote = line.match(/^\s*>\s?(.*)$/)
    if (quote) {
      flushParagraph(); flushList(); flushTable(); push('quote', quote[1])
      continue
    }
    if (tableRow && isTableDivider(lines[index + 1] ?? '')) {
      flushParagraph(); flushList()
      tableHeaders = tableCells(line)
      index += 1
      continue
    }
    if (tableHeaders && tableRow) {
      tableRows.push(tableCells(line))
      continue
    }
    if (!line.trim()) { flushParagraph(); flushList(); flushTable(); continue }
    paragraph.push(line.trim())
  }
  flushParagraph(); flushList(); flushTable()
  if (code.length) push('code', code.join('\n'))
  return blocks
}

/** 预览纸张内容区高度：页高减去上下内边距，再留一行余量，避免贴着页脚被裁切。 */
const PAGE_CAPACITY = TEACHING_DOCUMENT_A4.heightPx - 72 - 60 - 16
const CONTENT_WIDTH = TEACHING_DOCUMENT_A4.widthPx - 88

function glyphUnits(text: string) {
  let units = 0
  for (const char of text) units += char.charCodeAt(0) > 255 ? 1 : 0.55
  return units
}

function wrappedLines(text: string, unitsPerLine: number) {
  return text.split('\n').reduce((sum, line) => sum + Math.max(1, Math.ceil(glyphUnits(plainInlineText(line)) / unitsPerLine)), 0)
}

function tableColumnCount(block: TeachingBlock) {
  const headers = block.headers ?? []
  const rows = block.rows ?? []
  return Math.max(headers.length, ...rows.map((row) => row.length), 1)
}

function tableRowHeight(row: string[], columnCount: number) {
  const unitsPerColumn = Math.max(8, (CONTENT_WIDTH - columnCount * 18) / columnCount / 12.5)
  const lines = Math.max(1, ...row.map((cell) => wrappedLines(cell, unitsPerColumn)))
  return lines * 18.75 + 13
}

function dialogueSpeakerOrder(turns: DialogueCellTurn[]) {
  const speakers: string[] = []
  for (const turn of turns) {
    if (turn.kind !== 'speech' || !turn.speaker || speakers.includes(turn.speaker)) continue
    speakers.push(turn.speaker)
  }
  return speakers
}

function dialogueTurns(block: TeachingBlock) {
  const turns = block.kind === 'table' ? parseDialogueFromCells(block.headers, block.rows) : null
  if (!turns || !block.speakers?.length) return turns
  return turns.map((turn) => turn.kind !== 'speech' ? turn : {
    ...turn,
    side: block.speakers!.indexOf(turn.speaker) % 2 === 1 ? 'right' as const : 'left' as const,
  })
}

function dialogueTurnHeight(turn: DialogueCellTurn) {
  if (turn.kind === 'narration') {
    const units = Math.max(10, (CONTENT_WIDTH * 0.92) / 13)
    return wrappedLines(turn.content, units) * 20.2 + 28
  }
  const bilingual = splitDialogueBilingual(turn.content)
  const bubbleWidth = CONTENT_WIDTH * 0.82 - 22
  const englishLines = wrappedLines(bilingual.english || turn.content, Math.max(8, bubbleWidth / 12.5))
  const chineseLines = bilingual.chinese ? wrappedLines(bilingual.chinese, Math.max(8, bubbleWidth / 12)) : 0
  const copyHeight = 12 + 14 + englishLines * 19.4 + (chineseLines ? 3 + chineseLines * 18.6 : 0)
  return Math.max(22, copyHeight) + 8
}

function estimatedLines(block: TeachingBlock) {
  if (block.kind === 'rule') return 9
  if (block.kind === 'paragraph' && isNarrationParagraph(block.text)) return wrappedLines(block.text, CONTENT_WIDTH / 12.5) * 18 + 12
  const dialogue = dialogueTurns(block)
  if (dialogue) return dialogue.reduce((sum, turn) => sum + dialogueTurnHeight(turn), 0) + 8
  if (block.kind === 'table') {
    const columnCount = tableColumnCount(block)
    const headerHeight = tableRowHeight(block.headers ?? [], columnCount)
    const bodyHeight = (block.rows ?? []).reduce((sum, row) => sum + tableRowHeight(row, columnCount), 0)
    return headerHeight + bodyHeight + 8
  }
  if (block.kind === 'heading') {
    const level = block.level ?? 2
    const metrics = level <= 1
      ? { line: 32.4, pad: 32, unitsPerLine: CONTENT_WIDTH / 24 }
      : level === 2
        ? { line: 23.8, pad: 24, unitsPerLine: CONTENT_WIDTH / 17 }
        : { line: 20.3, pad: 16, unitsPerLine: CONTENT_WIDTH / 14 }
    return wrappedLines(block.text, metrics.unitsPerLine) * metrics.line + metrics.pad
  }
  if (block.kind === 'quote') return wrappedLines(block.text, CONTENT_WIDTH / 12.5) * 20 + 24
  if (block.kind === 'code') return wrappedLines(block.text, 64) * 16 + 30
  if (block.kind === 'list') return wrappedLines(block.text, CONTENT_WIDTH / 12.5) * 20.6 + 8
  return wrappedLines(block.text, CONTENT_WIDTH / 13) * 21.45 + 8
}

export function buildTeachingDocumentPages(markdown: string): TeachingDocumentPageData[] {
  const blocks = parseTeachingMarkdown(markdown)
  const pages: TeachingDocumentPageData[] = [[]]
  let used = 0
  const startPage = () => {
    pages.push([])
    used = 0
  }
  const add = (block: TeachingBlock, height: number) => {
    if (pages[pages.length - 1]!.length && used + height > PAGE_CAPACITY) startPage()
    pages[pages.length - 1]!.push(block)
    used += height
  }

  for (const block of blocks) {
    const dialogue = dialogueTurns(block)
    if (dialogue) {
      const speakers = dialogueSpeakerOrder(dialogue)
      let turnIndex = 0
      let part = 0
      while (turnIndex < dialogue.length) {
        const page = pages[pages.length - 1]!
        const available = page.length ? PAGE_CAPACITY - used : PAGE_CAPACITY
        const nextHeight = dialogueTurnHeight(dialogue[turnIndex]!)
        if (page.length && available < Math.min(nextHeight, PAGE_CAPACITY)) startPage()
        const room = pages[pages.length - 1]!.length ? PAGE_CAPACITY - used : PAGE_CAPACITY
        const chunkRows: string[][] = []
        let chunkHeight = 0
        while (turnIndex < dialogue.length) {
          const height = dialogueTurnHeight(dialogue[turnIndex]!)
          if (chunkRows.length > 0 && chunkHeight + height > room) break
          chunkRows.push(block.rows![turnIndex]!)
          chunkHeight += height
          turnIndex += 1
        }
        pages[pages.length - 1]!.push({
          id: part === 0 ? block.id : `${block.id}-${part}`,
          kind: 'table',
          text: '',
          headers: block.headers,
          rows: chunkRows,
          speakers,
        })
        used += chunkHeight + 8
        part += 1
      }
      continue
    }
    if (block.kind !== 'table' || !(block.rows ?? []).length) {
      add(block, estimatedLines(block))
      continue
    }
    const headers = block.headers ?? []
    const rows = block.rows ?? []
    const columnCount = tableColumnCount(block)
    const headerHeight = tableRowHeight(headers, columnCount)
    let rowIndex = 0
    let part = 0
    while (rowIndex < rows.length) {
      const page = pages[pages.length - 1]!
      const available = page.length ? PAGE_CAPACITY - used : PAGE_CAPACITY
      const nextRowHeight = tableRowHeight(rows[rowIndex]!, columnCount)
      if (page.length && available < headerHeight + Math.min(nextRowHeight, PAGE_CAPACITY - headerHeight)) startPage()
      const room = pages[pages.length - 1]!.length ? PAGE_CAPACITY - used : PAGE_CAPACITY
      const chunk: string[][] = []
      let chunkHeight = headerHeight
      while (rowIndex < rows.length) {
        const height = tableRowHeight(rows[rowIndex]!, columnCount)
        if (chunk.length > 0 && chunkHeight + height > room) break
        chunk.push(rows[rowIndex]!)
        chunkHeight += height
        rowIndex += 1
      }
      pages[pages.length - 1]!.push({
        id: part === 0 ? block.id : `${block.id}-${part}`,
        kind: 'table',
        text: '',
        headers,
        rows: chunk,
      })
      used += chunkHeight + 8
      part += 1
    }
  }

  return pages
}

export function teachingDocumentTitle(markdown: string, fallback: string) {
  const heading = parseTeachingMarkdown(markdown).find((block) => block.kind === 'heading')
  return heading ? plainInlineText(heading.text) : fallback
}

const styles = StyleSheet.create({
  page: { fontFamily: FONT_FAMILY, color: '#1f2d3d', paddingTop: 54, paddingBottom: 48, paddingHorizontal: 34, fontSize: 9.5 },
  watermark: { position: 'absolute', top: '43%', left: '13%', width: '74%', textAlign: 'center', transform: 'rotate(-28deg)', fontSize: 36, fontWeight: 700, color: '#eaf4ff' },
  header: { position: 'absolute', top: 18, left: 34, right: 34, height: 25, flexDirection: 'row', alignItems: 'center', borderBottomWidth: 0.7, borderBottomColor: '#dce5ef', paddingBottom: 7 },
  logo: { width: 20, height: 20, objectFit: 'contain' },
  brand: { marginLeft: 7, fontSize: 8.5, fontWeight: 700, color: '#1f2d3d' },
  headerTitle: { flexGrow: 1, textAlign: 'right', fontSize: 8.5, color: '#5f6f82' },
  footer: { position: 'absolute', bottom: 18, left: 34, right: 34, paddingTop: 7, borderTopWidth: 0.7, borderTopColor: '#dce5ef', flexDirection: 'row', justifyContent: 'space-between', fontSize: 8, color: '#5f6f82' },
  h1: { fontSize: 18, lineHeight: 1.35, fontWeight: 700, color: '#1f2d3d', marginTop: 0, marginBottom: 0, paddingTop: 12, paddingBottom: 12 },
  h2: { fontSize: 12.5, lineHeight: 1.4, fontWeight: 700, color: '#1f2d3d', marginTop: 0, marginBottom: 0, paddingTop: 9, paddingBottom: 9 },
  h3: { fontSize: 10.5, lineHeight: 1.45, fontWeight: 700, color: '#002e5f', marginTop: 0, marginBottom: 0, paddingTop: 6, paddingBottom: 6 },
  h4: { fontSize: 10, lineHeight: 1.45, fontWeight: 700, color: '#1f2d3d', marginTop: 5, marginBottom: 3 },
  h5: { fontSize: 9.5, lineHeight: 1.45, fontWeight: 700, color: '#1f2d3d', marginTop: 4, marginBottom: 2 },
  h6: { fontSize: 9.2, lineHeight: 1.45, fontWeight: 700, color: '#1f2d3d', marginTop: 4, marginBottom: 2 },
  paragraph: { fontSize: 9.5, lineHeight: 1.65, color: '#405063', marginBottom: 6 },
  list: { fontSize: 9.3, lineHeight: 1.65, color: '#405063', marginLeft: 10, marginBottom: 6 },
  quote: { fontSize: 9.2, lineHeight: 1.6, color: '#5f6f82', backgroundColor: '#f4f9ff', borderLeftWidth: 2.5, borderLeftColor: '#002e5f', paddingVertical: 6, paddingHorizontal: 9, marginBottom: 6 },
  code: { fontSize: 8, lineHeight: 1.5, color: '#1f2d3d', backgroundColor: '#e8eef5', padding: 8, marginBottom: 6 },
  rule: { borderTopWidth: 0.75, borderTopColor: '#dce5ef', marginTop: 0, marginBottom: 6 },
  inlineStrong: { fontWeight: 700 },
  inlineEmphasis: { fontStyle: 'italic' },
  inlineCode: { fontSize: 8.2, color: '#002e5f', backgroundColor: '#eaf4ff', paddingHorizontal: 2 },
  inlineStrike: { textDecoration: 'line-through', color: '#5f6f82' },
  inlineLink: { color: '#002e5f', textDecoration: 'underline' },
  table: { marginBottom: 6, borderWidth: 0.7, borderColor: '#dce5ef' },
  tableRow: { flexDirection: 'row' },
  tableHeaderRow: { backgroundColor: '#f4f9ff' },
  tableCell: { flexGrow: 1, flexBasis: 0, minWidth: 0, paddingVertical: 4.5, paddingHorizontal: 6, borderRightWidth: 0.5, borderBottomWidth: 0.5, borderColor: '#dce5ef' },
  tableCellLast: { borderRightWidth: 0 },
  tableCellBottom: { borderBottomWidth: 0 },
  tableCellText: { fontSize: 9.4, lineHeight: 1.5, color: '#5f6f82' },
  tableHeaderText: { fontSize: 9.75, lineHeight: 1.5, fontWeight: 700, color: '#1f2d3d' },
  dialogue: { marginBottom: 8 },
  dialogueTurn: { marginBottom: 7 },
  dialogueSpeakerLeft: { fontSize: 7, fontWeight: 400, color: '#5f6f82', marginBottom: 2 },
  dialogueSpeakerRight: { fontSize: 7, fontWeight: 400, color: '#002e5f', marginBottom: 2, textAlign: 'right' },
  dialogueBubbleLeft: { maxWidth: '78%', backgroundColor: '#f4f7fb', borderRadius: 8, paddingVertical: 6, paddingHorizontal: 8 },
  dialogueBubbleRight: { maxWidth: '78%', alignSelf: 'flex-end', backgroundColor: '#e8f1fb', borderRadius: 8, paddingVertical: 6, paddingHorizontal: 8 },
  dialogueTextLeft: { fontSize: 9.3, lineHeight: 1.5, color: '#1f2d3d', textAlign: 'left', fontWeight: 700 },
  dialogueTextChinese: { fontSize: 8.6, lineHeight: 1.5, color: '#5f6f82', textAlign: 'left', marginTop: 2 },
  dialogueTextRight: { fontSize: 9.3, lineHeight: 1.5, color: '#1f2d3d', textAlign: 'left', fontWeight: 700 },
  dialogueAvatar: { width: 18, height: 18, borderRadius: 9, marginHorizontal: 4, objectFit: 'cover' },
  dialogueNarration: { marginBottom: 8, alignItems: 'center', backgroundColor: '#f6f1e7', borderRadius: 8, borderWidth: 0.6, borderColor: '#e0d6c4', borderStyle: 'dashed', paddingVertical: 7, paddingHorizontal: 10, opacity: 0.82 },
  dialogueNarrationSpeaker: { fontSize: 7.5, fontWeight: 700, color: '#8a8175', marginBottom: 2, textAlign: 'center' },
  dialogueNarrationText: { fontSize: 9.6, lineHeight: 1.55, color: '#5c564c', textAlign: 'center' },
  narrationParagraph: { fontSize: 10, lineHeight: 1.6, color: '#5c564c', textAlign: 'center', marginBottom: 8, backgroundColor: '#f6f1e7', paddingVertical: 7, paddingHorizontal: 10, borderRadius: 8, borderWidth: 0.6, borderColor: '#e0d6c4', borderStyle: 'dashed', opacity: 0.82 },
})

function pdfInlineNodes(text: string, key: string) {
  return text.split('\n').flatMap((line, lineIndex) => {
    const nodes = lineIndex > 0 ? ['\n' as const] : []
    const parts = line.split(/(\*\*[^*]+\*\*|__[^_]+__|~~[^~]+~~|`[^`]+`|\[[^\]]+\]\([^)]*\)|\*[^*]+\*|_[^_]+_)/g)
    return [
      ...nodes,
      ...parts.map((part, partIndex) => {
        const nodeKey = `${key}-${lineIndex}-${partIndex}`
        if (!part) return null
        if (/^\*\*[^*]+\*\*$|^__[^_]+__$/.test(part)) return <Text key={nodeKey} style={styles.inlineStrong}>{part.slice(2, -2)}</Text>
        if (/^~~[^~]+~~$/.test(part)) return <Text key={nodeKey} style={styles.inlineStrike}>{part.slice(2, -2)}</Text>
        if (/^`[^`]+`$/.test(part)) return <Text key={nodeKey} style={styles.inlineCode}>{part.slice(1, -1)}</Text>
        const link = part.match(/^\[([^\]]+)\]\([^)]*\)$/)
        if (link) return <Text key={nodeKey} style={styles.inlineLink}>{link[1]}</Text>
        if (/^\*[^*]+\*$|^_[^_]+_$/.test(part)) return <Text key={nodeKey} style={styles.inlineEmphasis}>{part.slice(1, -1)}</Text>
        return <Text key={nodeKey}>{part}</Text>
      }),
    ]
  })
}

function InlineMarkdown({ text }: { text: string }) {
  return <>{pdfInlineNodes(text, 'inline')}</>
}

function fallbackDialogueAvatarSrc(speaker: string) {
  const src = speakerAvatarSrc(speaker)
  return typeof window === 'undefined' ? src : new URL(src, window.location.href).href
}

async function resolveDialogueAvatarSrc(speaker: string, config?: TeachingDialogueConfig | null) {
  const fallback = speakerAvatarSrc(speaker)
  const bound = teachingDialogueAvatarUrl(config, speaker)
  if (!bound) return fallback
  try {
    const resolved = await resolvePackDisplayUrl(bound)
    return resolved || resolveFileAssetUrl(bound) || bound || fallback
  } catch {
    return resolveFileAssetUrl(bound) || bound || fallback
  }
}

function blobToDataUrl(blob: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result || ''))
    reader.onerror = () => reject(reader.error ?? new Error('avatar'))
    reader.readAsDataURL(blob)
  })
}

async function resolvePdfDialogueAvatarSrc(speaker: string, config?: TeachingDialogueConfig | null) {
  const display = await resolveDialogueAvatarSrc(speaker, config)
  const href = /^(https?:|data:|blob:|capacitor:|file:|manyu-local:)/i.test(display)
    ? display
    : new URL(display, window.location.href).href
  if (href.startsWith('data:')) return href
  try {
    const blob = isCachedPlaybackUrl(href) || href.startsWith('blob:') || href.includes('/_capacitor_file_')
      ? await readLocalUrlBlob(href, 'image/png')
      : await fetch(href, { credentials: 'include' }).then((response) => {
        if (!response.ok) throw new Error('avatar')
        return response.blob()
      })
    return (await blobToDataUrl(blob)) || href
  } catch {
    return href.startsWith('http') || href.startsWith('data:') ? href : fallbackDialogueAvatarSrc(speaker)
  }
}

async function resolvePdfDialogueAvatars(pages: TeachingBlock[][], config?: TeachingDialogueConfig | null) {
  const speakers = new Set<string>()
  for (const blocks of pages) {
    for (const block of blocks) {
      const turns = dialogueTurns(block)
      if (!turns) continue
      for (const turn of turns) {
        if (turn.kind === 'speech' && turn.speaker) speakers.add(turn.speaker)
      }
    }
  }
  const avatars: Record<string, string> = {}
  await Promise.all([...speakers].map(async (speaker) => {
    avatars[speaker] = await resolvePdfDialogueAvatarSrc(speaker, config)
  }))
  return avatars
}

function PreviewDialogueAvatar({ speaker, config }: { speaker: string; config?: TeachingDialogueConfig | null }) {
  const fallback = speakerAvatarSrc(speaker)
  const bound = teachingDialogueAvatarUrl(config, speaker)
  const [src, setSrc] = useState(() => (bound ? (resolveFileAssetUrl(bound) || bound) : fallback))

  useEffect(() => {
    if (!bound) {
      setSrc(fallback)
      return
    }
    let cancelled = false
    void resolvePackDisplayUrl(bound).then((resolved) => {
      if (!cancelled) setSrc(resolved || resolveFileAssetUrl(bound) || bound || fallback)
    }).catch(() => {
      if (!cancelled) setSrc(resolveFileAssetUrl(bound) || bound || fallback)
    })
    return () => {
      cancelled = true
    }
  }, [bound, fallback])

  return <img className="dialogue-avatar" src={src || fallback} alt="" />
}

function PdfDialogue({ turns, avatars }: { turns: DialogueCellTurn[]; avatars?: Record<string, string> }) {
  const themes = assignSpeakerThemes(turns.filter((turn) => turn.kind === 'speech').map((turn) => turn.speaker))
  return <View style={styles.dialogue}>
    {turns.map((turn, index) => {
      if (turn.kind === 'narration') {
        return <View key={index} wrap={false} style={styles.dialogueNarration}>
          <Text style={styles.dialogueNarrationText}>{pdfInlineNodes(turn.content, `narration-${index}`)}</Text>
        </View>
      }
      const right = turn.side === 'right'
      const theme = themes.get(turn.speaker)
      return <View key={index} wrap={false} style={[styles.dialogueTurn, { flexDirection: right ? 'row-reverse' : 'row', alignItems: 'flex-start', alignSelf: right ? 'flex-end' : 'flex-start' }]}>
        <Image
          src={avatars?.[turn.speaker] || fallbackDialogueAvatarSrc(turn.speaker)}
          style={styles.dialogueAvatar}
        />
        <View style={{ maxWidth: '78%', alignItems: right ? 'flex-end' : 'flex-start' }}>
          <Text style={[styles.dialogueSpeakerLeft, { fontSize: 7.5, color: theme?.pdfName ?? '#5f6f82', textAlign: right ? 'right' : 'left' }]}>{turn.speaker}</Text>
          <View style={[styles.dialogueBubbleLeft, { backgroundColor: theme?.pdfBubble ?? '#f4f7fb', maxWidth: '100%' }]}>
            <Text style={styles.dialogueTextLeft}>{pdfInlineNodes(splitDialogueBilingual(turn.content).english, `dialogue-${index}`)}</Text>
            {splitDialogueBilingual(turn.content).chinese ? <Text style={styles.dialogueTextChinese}>{pdfInlineNodes(splitDialogueBilingual(turn.content).chinese, `dialogue-zh-${index}`)}</Text> : null}
          </View>
        </View>
      </View>
    })}
  </View>
}

function PdfTable({ block, avatars }: { block: TeachingBlock; avatars?: Record<string, string> }) {
  const dialogue = dialogueTurns(block)
  if (dialogue) return <PdfDialogue turns={dialogue} avatars={avatars} />
  const headers = block.headers ?? []
  const rows = block.rows ?? []
  const columnCount = Math.max(headers.length, ...rows.map((row) => row.length), 1)
  const allRows = [headers, ...rows]
  return <View style={styles.table}>
    {allRows.map((row, rowIndex) => <View wrap={false} key={rowIndex} style={[styles.tableRow, rowIndex === 0 ? styles.tableHeaderRow : undefined]}>
      {Array.from({ length: columnCount }, (_, columnIndex) => <View key={columnIndex} style={[
        styles.tableCell,
        columnIndex === columnCount - 1 ? styles.tableCellLast : undefined,
        rowIndex === allRows.length - 1 ? styles.tableCellBottom : undefined,
      ]}><Text style={rowIndex === 0 ? styles.tableHeaderText : styles.tableCellText}>{pdfInlineNodes(row[columnIndex] ?? '', `${rowIndex}-${columnIndex}`)}</Text></View>)}
    </View>)}
  </View>
}

function PdfBlock({ block, isFirst = false, avatars }: { block: TeachingBlock; isFirst?: boolean; avatars?: Record<string, string> }) {
  if (block.kind === 'heading') {
    const level = block.level ?? 2
    const headingStyle = level === 1 ? styles.h1 : level === 2 ? styles.h2 : level === 3 ? styles.h3 : level === 4 ? styles.h4 : level === 5 ? styles.h5 : styles.h6
    return <Text style={isFirst ? [headingStyle, { paddingTop: 6 }] : headingStyle}><InlineMarkdown text={block.text} /></Text>
  }
  if (block.kind === 'rule') return <View style={styles.rule} />
  if (block.kind === 'table') return <PdfTable block={block} avatars={avatars} />
  if (block.kind === 'code') return <Text style={styles.code}>{block.text}</Text>
  if (block.kind === 'paragraph' && isNarrationParagraph(block.text)) return <Text style={styles.narrationParagraph}>{stripNarrationLabel(block.text)}</Text>
  return <Text style={styles[block.kind]}><InlineMarkdown text={block.text} /></Text>
}

function TeachingPdfDocument({ pages, title, date, logoUrl, avatars }: { pages: TeachingBlock[][]; title: string; date: string; logoUrl: string; avatars?: Record<string, string> }) {
  return <Document title={title} author={BRAND_NAME} subject="教学文档">
    {pages.map((blocks, pageIndex) => <Page key={pageIndex} size="A4" style={styles.page} wrap={false}>
      <Text style={styles.watermark}>{BRAND_NAME}</Text>
      <View style={styles.header}>
        <Image style={styles.logo} src={logoUrl} />
        <Text style={styles.brand}>{BRAND_NAME}</Text>
        <Text style={styles.headerTitle}>{title}</Text>
      </View>
      {blocks.map((block, index) => <PdfBlock key={block.id} block={block} isFirst={index === 0} avatars={avatars} />)}
      <View style={styles.footer}>
        <Text>{date} · 教学资料</Text>
        <Text>{pageIndex + 1} / {pages.length}</Text>
      </View>
    </Page>)}
  </Document>
}

export async function buildTeachingDocumentPdfBlob(input: { markdown: string; title: string; date: string; teachingDialogue?: TeachingDialogueConfig | null }) {
  ensurePdfBrowserGlobals()
  registerFont()
  const pages = buildTeachingDocumentPages(input.markdown)
  const logoUrl = new URL('/logo.png', window.location.href).href
  const avatars = await resolvePdfDialogueAvatars(pages, input.teachingDialogue)
  return pdf(<TeachingPdfDocument pages={pages} title={input.title} date={input.date} logoUrl={logoUrl} avatars={avatars} />).toBlob()
}

const PREVIEW_CSS = `
.teaching-paper{box-sizing:border-box;position:relative;display:flex;flex-direction:column;width:${TEACHING_DOCUMENT_A4.widthPx}px;height:${TEACHING_DOCUMENT_A4.heightPx}px;padding:72px 44px 60px;color:#1c1917;background:#fff;font-family:"PingFang SC","Noto Sans SC","Microsoft YaHei",sans-serif;-webkit-font-smoothing:antialiased;overflow:hidden}
.teaching-paper *{box-sizing:border-box}.teaching-paper-watermark{position:absolute;left:10%;top:43%;width:80%;transform:rotate(-28deg);text-align:center;font-size:48px;font-weight:700;color:#f4ede6;white-space:nowrap}.teaching-paper-header{position:absolute;left:44px;right:44px;top:24px;height:34px;display:flex;align-items:center;border-bottom:1px solid #e7e1da;padding-bottom:9px;color:#57534e}.teaching-paper-logo{width:27px;height:27px;object-fit:contain}.teaching-paper-brand{margin-left:9px;font-size:11px;font-weight:700}.teaching-paper-head-title{min-width:0;margin-left:auto;max-width:48%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;text-align:right;font-size:11px;color:#78716c}.teaching-paper-body{position:relative;overflow-wrap:anywhere;word-break:break-word}.teaching-paper h1{margin:0;padding:16px 0;font-size:24px;line-height:1.35}.teaching-paper h2{margin:0;padding:12px 0;font-size:17px;line-height:1.4;color:#9a3412}.teaching-paper h3{margin:0;padding:8px 0;font-size:14px;line-height:1.45;color:#44403c}.teaching-paper .teaching-paper-body>:first-child{padding-top:8px}.teaching-paper h4{margin:6px 0 4px;font-size:13px;line-height:1.45;color:#44403c}.teaching-paper h5,.teaching-paper h6{margin:5px 0 3px;font-size:12.5px;line-height:1.45;color:#57534e}.teaching-paper p,.teaching-paper pre,.teaching-paper blockquote{white-space:pre-wrap}.teaching-paper p{margin:0 0 8px;font-size:13px;line-height:1.65}.teaching-paper .list{margin:0 0 8px 14px;font-size:12.5px}.teaching-paper blockquote{margin:0 0 8px;border-left:3px solid #fb923c;background:#faf7f2;padding:8px 12px;font-size:12.5px;line-height:1.6;color:#57534e}.teaching-paper pre{margin:0 0 8px;background:#f5f5f4;padding:11px;font:10.5px/1.5 ui-monospace,SFMono-Regular,Consolas,monospace;color:#44403c}.teaching-paper :not(pre)>code{border-radius:2px;background:#fef3c7;padding:1px 3px;color:#9a3412;font-size:.9em}.teaching-paper s{color:#78716c}.teaching-paper a{color:#9a3412;text-decoration:underline}.teaching-paper table{width:100%;margin:0 0 8px;border:1px solid #d6d3d1;border-collapse:collapse;font-size:12.5px;line-height:1.5;table-layout:fixed}.teaching-paper th,.teaching-paper td{padding:6px 8px;vertical-align:top;border:1px solid #d6d3d1;white-space:pre-wrap;overflow-wrap:anywhere;word-break:break-word}.teaching-paper th{background:#fff7ed;color:#9a3412;font-size:13px;font-weight:700;text-align:left}.teaching-paper .rule{height:1px;margin:0 0 8px;border:0;background:#d6d3d1}.teaching-paper-footer{position:absolute;left:44px;right:44px;bottom:24px;display:flex;justify-content:space-between;border-top:1px solid #e7e1da;padding-top:9px;font-size:10px;color:#a8a29e}
.teaching-paper{color:#1f2d3d}.teaching-paper-watermark{color:#eaf4ff}.teaching-paper-header,.teaching-paper-footer{border-color:#dce5ef}.teaching-paper-brand,.teaching-paper h1,.teaching-paper h2,.teaching-paper h4,.teaching-paper h5,.teaching-paper h6{color:#1f2d3d}.teaching-paper-head-title,.teaching-paper-footer,.teaching-paper blockquote,.teaching-paper s{color:#5f6f82}.teaching-paper h3,.teaching-paper a{color:#002e5f}.teaching-paper p,.teaching-paper .list{color:#405063}.teaching-paper blockquote{border-left-color:#002e5f;background:#f4f9ff}.teaching-paper pre{color:#1f2d3d;background:#e8eef5}.teaching-paper :not(pre)>code{color:#002e5f;background:#eaf4ff}.teaching-paper table,.teaching-paper th,.teaching-paper td{border-color:#dce5ef}.teaching-paper th{background:#f4f9ff;color:#1f2d3d}.teaching-paper td{color:#5f6f82}.teaching-paper .rule{background:#dce5ef}.teaching-paper .dialogue{display:flex;flex-direction:column;gap:8px;margin:0 0 8px}.teaching-paper .dialogue-turn{display:flex;max-width:82%;flex-direction:column;gap:3px}.teaching-paper .dialogue-turn.left{flex-direction:row;align-items:flex-start;margin-right:auto}.teaching-paper .dialogue-turn.right{flex-direction:row-reverse;align-items:flex-start;margin-left:auto}.teaching-paper .dialogue-avatar{width:22px;height:22px;flex:0 0 22px;align-self:flex-start;border-radius:999px;object-fit:cover;object-position:center 22%;background:#f6efe4}.teaching-paper .dialogue-copy{display:flex;min-width:0;flex-direction:column;gap:2px}.teaching-paper .dialogue-turn.right .dialogue-copy{align-items:flex-end}.teaching-paper .dialogue-speaker{padding:0 2px;font-size:10px;font-weight:400;line-height:1;color:var(--dialogue-name,#5f6f82)}.teaching-paper .dialogue-bubble{border-radius:14px;padding:7px 10px;font-size:12.5px;line-height:1.55;color:#1f2d3d;white-space:pre-wrap;background:var(--dialogue-bubble,#f4f7fb);text-align:left}.teaching-paper .dialogue-en{font-weight:700;color:#1f2d3d}.teaching-paper .dialogue-zh{margin-top:3px;font-size:12px;font-weight:400;color:#5f6f82}.teaching-paper .dialogue-turn.left .dialogue-bubble{border-top-left-radius:4px}.teaching-paper .dialogue-turn.right .dialogue-bubble{border-top-right-radius:4px}.teaching-paper .dialogue-turn.center{align-items:center;align-self:center;max-width:92%;margin:2px auto;padding:8px 12px;border-radius:12px;border:1px dashed rgba(224,214,196,.55);background:rgba(246,241,231,.45);font-style:italic;opacity:.82}.teaching-paper .dialogue-turn.center .dialogue-speaker{display:none}.teaching-paper .dialogue-turn.center .dialogue-bubble{background:transparent;padding:0;text-align:center;color:#5c564c;font-size:13px}.teaching-paper .narration{margin:0 0 8px;padding:8px 12px;border-radius:12px;border:1px dashed rgba(224,214,196,.55);background:rgba(246,241,231,.45);text-align:center;font-size:13.5px;font-style:italic;line-height:1.7;color:rgba(92,86,76,.78)}
`

function previewInlineNodes(text: string, key: string) {
  return text.split('\n').flatMap((line, lineIndex) => {
    const nodes = lineIndex > 0 ? [<br key={`${key}-br-${lineIndex}`} />] : []
    const parts = line.split(/(\*\*[^*]+\*\*|__[^_]+__|~~[^~]+~~|`[^`]+`|\[[^\]]+\]\([^)]*\)|\*[^*]+\*|_[^_]+_)/g)
    return [
      ...nodes,
      ...parts.map((part, partIndex) => {
        const nodeKey = `${key}-${lineIndex}-${partIndex}`
        if (!part) return null
        if (/^\*\*[^*]+\*\*$|^__[^_]+__$/.test(part)) return <strong key={nodeKey}>{part.slice(2, -2)}</strong>
        if (/^~~[^~]+~~$/.test(part)) return <s key={nodeKey}>{part.slice(2, -2)}</s>
        if (/^`[^`]+`$/.test(part)) return <code key={nodeKey}>{part.slice(1, -1)}</code>
        const link = part.match(/^\[([^\]]+)\]\(([^)]*)\)$/)
        if (link) return <a key={nodeKey} href={link[2]}>{link[1]}</a>
        if (/^\*[^*]+\*$|^_[^_]+_$/.test(part)) return <em key={nodeKey}>{part.slice(1, -1)}</em>
        return <span key={nodeKey}>{part}</span>
      }),
    ]
  })
}

function PreviewInlineMarkdown({ text }: { text: string }) {
  return <>{previewInlineNodes(text, 'preview')}</>
}

function PreviewBlock({ block, teachingDialogue }: { block: TeachingBlock; teachingDialogue?: TeachingDialogueConfig | null }) {
  if (block.kind === 'heading') {
    const Tag = `h${block.level ?? 2}` as 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6'
    return <Tag><PreviewInlineMarkdown text={block.text} /></Tag>
  }
  if (block.kind === 'quote') return <blockquote><PreviewInlineMarkdown text={block.text} /></blockquote>
  if (block.kind === 'code') return <pre>{block.text}</pre>
  if (block.kind === 'rule') return <div className="rule" aria-hidden />
  if (block.kind === 'paragraph' && isNarrationParagraph(block.text)) return <p className="narration">{stripNarrationLabel(block.text)}</p>
  if (block.kind === 'table') {
    const dialogue = dialogueTurns(block)
    if (dialogue) {
      const themes = assignSpeakerThemes(dialogue.filter((turn) => turn.kind === 'speech').map((turn) => turn.speaker))
      return <div className="dialogue">{dialogue.map((turn, index) => {
        const theme = themes.get(turn.speaker)
        const bilingual = splitDialogueBilingual(turn.content)
        return <div key={index} className={`dialogue-turn ${turn.side}`} style={theme ? { ['--dialogue-bubble' as string]: theme.pdfBubble, ['--dialogue-name' as string]: theme.pdfName } : undefined}>{turn.kind === 'speech' && <PreviewDialogueAvatar speaker={turn.speaker} config={teachingDialogue} />}<div className="dialogue-copy">{turn.kind === 'speech' && <div className="dialogue-speaker">{turn.speaker}</div>}<div className="dialogue-bubble">{turn.kind === 'narration' ? <PreviewInlineMarkdown text={turn.content} /> : <><div className="dialogue-en"><PreviewInlineMarkdown text={bilingual.english} /></div>{bilingual.chinese ? <div className="dialogue-zh"><PreviewInlineMarkdown text={bilingual.chinese} /></div> : null}</>}</div></div></div>
      })}</div>
    }
    return <table><thead><tr>{(block.headers ?? []).map((header, index) => <th key={index}>{previewInlineNodes(header, `h-${index}`)}</th>)}</tr></thead><tbody>{(block.rows ?? []).map((row, rowIndex) => <tr key={rowIndex}>{row.map((cell, columnIndex) => <td key={columnIndex}>{previewInlineNodes(cell, `${rowIndex}-${columnIndex}`)}</td>)}</tr>)}</tbody></table>
  }
  return <p className={block.kind}><PreviewInlineMarkdown text={block.text} /></p>
}

export function TeachingDocumentPage({ blocks, title, date, pageNumber, teachingDialogue }: { blocks: TeachingDocumentPageData; title: string; date: string; pageNumber: string; teachingDialogue?: TeachingDialogueConfig | null }) {
  return <article className="teaching-paper">
    <style>{PREVIEW_CSS}</style>
    <div className="teaching-paper-watermark" aria-hidden>{BRAND_NAME}</div>
    <header className="teaching-paper-header">
      <img className="teaching-paper-logo" src="/logo.png" alt="" />
      <span className="teaching-paper-brand">{BRAND_NAME}</span>
      <span className="teaching-paper-head-title">{title}</span>
    </header>
    <div className="teaching-paper-body">{blocks.map((block) => <PreviewBlock key={block.id} block={block} teachingDialogue={teachingDialogue} />)}</div>
    <footer className="teaching-paper-footer"><span>{date} · 教学资料</span><span>{pageNumber}</span></footer>
  </article>
}

export function TeachingDocumentPreviewFrame({ scale, children }: { scale: number; children: ReactNode }) {
  const frameStyle = useMemo(() => ({ width: TEACHING_DOCUMENT_A4.widthPx * scale, height: TEACHING_DOCUMENT_A4.heightPx * scale }), [scale])
  const stageStyle = useMemo(() => ({ width: TEACHING_DOCUMENT_A4.widthPx, height: TEACHING_DOCUMENT_A4.heightPx, transform: `scale(${scale})`, transformOrigin: 'top left' as const }), [scale])
  return <div className="mx-auto overflow-hidden bg-white" style={frameStyle}><div style={stageStyle}>{children}</div></div>
}
