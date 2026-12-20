export interface HastNode {
  type?: string
  tagName?: string
  value?: string
  properties?: Record<string, unknown>
  children?: HastNode[]
}

export type DialogueSide = 'left' | 'right' | 'center'

export interface DialogueHastTurn {
  speaker: string
  side: DialogueSide
  kind: 'speech' | 'narration'
  content: HastNode
}

export interface DialogueCellTurn {
  speaker: string
  side: DialogueSide
  kind: 'speech' | 'narration'
  content: string
}

const NARRATION_SPEAKERS = new Set(['旁白', '场景', '叙述', 'narrator', 'narration'])

function elementChildren(node: HastNode | undefined): HastNode[] {
  return (node?.children ?? []).filter((child) => child.type === 'element' || Boolean(child.tagName))
}

export function hastText(node: HastNode | undefined): string {
  if (!node) return ''
  if (typeof node.value === 'string') return node.value
  if (node.tagName === 'br') return '\n'
  return (node.children ?? []).map(hastText).join('')
}

export function sliceHastByChars(node: HastNode, maxChars: number): HastNode {
  const state = { left: Math.max(0, maxChars) }
  return sliceHastNode(node, state) ?? { type: 'text', value: '' }
}

function sliceHastNode(node: HastNode, state: { left: number }): HastNode | null {
  if (state.left <= 0) return null
  if (typeof node.value === 'string' && !(node.children?.length)) {
    const value = node.value.slice(0, state.left)
    state.left -= value.length
    return { ...node, value }
  }
  if (node.tagName === 'br') {
    state.left -= 1
    return { ...node }
  }
  const children: HastNode[] = []
  for (const child of node.children ?? []) {
    if (state.left <= 0) break
    const sliced = sliceHastNode(child, state)
    if (sliced) children.push(sliced)
  }
  if (!children.length && (node.children?.length ?? 0) > 0) return null
  return { ...node, children }
}

function plainCell(value: string) {
  return value
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<[^>]+>/g, '')
    .replace(/[*_`~]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

export function isNarrationSpeaker(speaker: string) {
  return NARRATION_SPEAKERS.has(plainCell(speaker).toLowerCase())
}

export function isNarrationParagraph(text: string) {
  return /^(场景|旁白)\s*[:：]/.test(plainCell(text))
}

export function stripNarrationLabel(text: string) {
  return plainCell(text).replace(/^(场景|旁白|叙述)\s*[:：]\s*/, '')
}

export function isComprehensiveDialogueHeading(text: string) {
  return /综合对话/.test(plainCell(text))
}

const CJK_CHAR = /[\u3400-\u9fff]/

export function splitDialogueBilingual(text: string) {
  const normalized = text.replace(/\r/g, '').replace(/<br\s*\/?>/gi, '\n').trim()
  if (!normalized) return { english: '', chinese: '' }

  const lines = normalized.split('\n').map((line) => line.trim()).filter(Boolean)
  if (lines.length >= 2) {
    const first = lines[0]!
    const rest = lines.slice(1).join('\n')
    if (!CJK_CHAR.test(first) || CJK_CHAR.test(rest)) {
      return { english: first, chinese: rest }
    }
  }

  const index = normalized.search(CJK_CHAR)
  if (index > 0) {
    return {
      english: normalized.slice(0, index).replace(/[\s:：-]+$/, '').trim(),
      chinese: normalized.slice(index).trim(),
    }
  }

  return { english: normalized, chinese: '' }
}

function cloneHast(node: HastNode, children?: HastNode[]): HastNode {
  return { ...node, children }
}

function splitHastAtCjk(nodes: HastNode[]): { english: HastNode[]; chinese: HastNode[] } {
  const english: HastNode[] = []
  const chinese: HastNode[] = []
  let inChinese = false

  for (const node of nodes) {
    if (inChinese) {
      chinese.push(node)
      continue
    }
    if (typeof node.value === 'string' && node.type !== 'element') {
      const index = node.value.search(CJK_CHAR)
      if (index >= 0) {
        const before = node.value.slice(0, index).replace(/[\s:：-]+$/, '')
        const after = node.value.slice(index)
        if (before) english.push({ ...node, value: before })
        if (after) chinese.push({ ...node, value: after })
        inChinese = true
        continue
      }
    }
    if (node.children?.length) {
      const nested = splitHastAtCjk(node.children)
      if (nested.english.length) english.push(cloneHast(node, nested.english))
      if (nested.chinese.length) {
        chinese.push(cloneHast(node, nested.chinese))
        inChinese = true
      }
      continue
    }
    english.push(node)
  }

  return { english, chinese }
}

export function splitHastDialogue(node: HastNode): { english: HastNode; chinese: HastNode | null } {
  const children = node.children ?? []
  const breakIndex = children.findIndex((child) => child.tagName === 'br')
  if (breakIndex >= 0) {
    const englishChildren = children.slice(0, breakIndex)
    const chineseChildren = children.slice(breakIndex + 1)
    return {
      english: cloneHast(node, englishChildren.length ? englishChildren : [{ type: 'text', value: hastText({ children: englishChildren }) }]),
      chinese: chineseChildren.length ? cloneHast(node, chineseChildren) : null,
    }
  }

  if (!CJK_CHAR.test(hastText(node))) return { english: node, chinese: null }
  const split = splitHastAtCjk(children.length ? children : [node])
  if (!split.chinese.length) return { english: node, chinese: null }
  return {
    english: cloneHast(node, split.english),
    chinese: cloneHast(node, split.chinese),
  }
}

function headingLevel(tagName?: string) {
  const match = tagName?.match(/^h([1-6])$/)
  return match ? Number(match[1]) : 0
}

export function rehypeWrapComprehensiveDialogue() {
  return (tree: HastNode) => {
    const children = tree.children ?? []
    const next: HastNode[] = []

    for (let index = 0; index < children.length; index += 1) {
      const node = children[index]!
      const level = headingLevel(node.tagName)
      if (!level || !isComprehensiveDialogueHeading(hastText(node))) {
        next.push(node)
        continue
      }

      const body: HastNode[] = []
      let cursor = index + 1
      while (cursor < children.length) {
        const candidate = children[cursor]!
        const candidateLevel = headingLevel(candidate.tagName)
        if (candidateLevel && candidateLevel <= level) break
        body.push(candidate)
        cursor += 1
      }

      next.push({
        type: 'element',
        tagName: 'dialoguesection',
        properties: { title: hastText(node).trim() },
        children: body,
      })
      index = cursor - 1
    }

    tree.children = next
  }
}

export function reactNodeText(value: unknown): string {
  if (value == null || typeof value === 'boolean') return ''
  if (typeof value === 'string' || typeof value === 'number') return String(value)
  if (Array.isArray(value)) return value.map(reactNodeText).join('')
  if (typeof value === 'object' && value !== null && 'props' in value) {
    return reactNodeText((value as { props?: { children?: unknown } }).props?.children)
  }
  return ''
}

export function isDialogueHeaders(headers: string[]) {
  if (headers.length !== 2) return false
  const role = plainCell(headers[0] ?? '')
  const content = plainCell(headers[1] ?? '')
  return role === '角色' && content.includes('对话')
}

function withSides<T extends { speaker: string }>(turns: T[]): Array<T & { side: DialogueSide; kind: 'speech' | 'narration' }> {
  const speakers: string[] = []
  for (const turn of turns) {
    if (!turn.speaker || isNarrationSpeaker(turn.speaker) || speakers.includes(turn.speaker)) continue
    speakers.push(turn.speaker)
  }
  return turns.map((turn) => {
    if (isNarrationSpeaker(turn.speaker)) {
      return { ...turn, side: 'center', kind: 'narration' }
    }
    return {
      ...turn,
      side: speakers.indexOf(turn.speaker) % 2 === 1 ? 'right' : 'left',
      kind: 'speech',
    }
  })
}

export function parseDialogueFromCells(headers?: string[], rows?: string[][]): DialogueCellTurn[] | null {
  if (!headers || !rows?.length || !isDialogueHeaders(headers)) return null
  const turns = rows
    .map((row) => ({
      speaker: plainCell(row[0] ?? ''),
      content: (row[1] ?? '').replace(/<br\s*\/?>/gi, '\n').trim(),
    }))
    .filter((turn) => turn.speaker && turn.content)
  if (!turns.length) return null
  return withSides(turns)
}

export function parseDialogueFromHast(table: HastNode | undefined): DialogueHastTurn[] | null {
  if (!table) return null
  const sections = elementChildren(table)
  const thead = sections.find((section) => section.tagName === 'thead')
  const tbody = sections.find((section) => section.tagName === 'tbody')
  const looseRows = sections.filter((section) => section.tagName === 'tr')
  const headerRow = elementChildren(thead)[0] ?? looseRows[0]
  const headers = elementChildren(headerRow).map((cell) => hastText(cell).trim())
  if (!isDialogueHeaders(headers)) return null

  const bodyRows = tbody ? elementChildren(tbody).filter((row) => row.tagName === 'tr') : looseRows.slice(1)
  const turns = bodyRows.flatMap((row) => {
    const cells = elementChildren(row).filter((cell) => cell.tagName === 'td' || cell.tagName === 'th')
    const speaker = plainCell(hastText(cells[0]))
    const content = cells[1]
    if (!speaker || !content || !hastText(content).trim()) return []
    return [{ speaker, content }]
  })
  if (!turns.length) return null
  return withSides(turns)
}

export interface TeachingDialogueItem {
  kind: 'speech' | 'narration'
  speaker: string
  text: string
}

export interface TeachingDialogueSectionScript {
  title: string
  items: TeachingDialogueItem[]
}

function markdownPlain(value: string) {
  return value
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/[*_`~]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

export function normalizeDialogueMatch(value: string) {
  return markdownPlain(value).toLowerCase()
}

function headingFromMarkdown(line: string) {
  const match = line.match(/^\s*(#{1,6})\s+(.+?)\s*#*\s*$/)
  if (!match) return null
  return { level: match[1]!.length, title: markdownPlain(match[2] ?? '') }
}

function splitMarkdownTableRow(line: string) {
  const trimmed = line.trim()
  if (!trimmed.startsWith('|')) return null
  return trimmed
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((cell) => cell.trim())
}

function isMarkdownTableSeparator(cells: string[]) {
  return cells.length > 0 && cells.every((cell) => /^:?-{3,}:?$/.test(cell.replace(/\s+/g, '')))
}

function narrationSpeakerFromLine(line: string) {
  const plain = markdownPlain(line)
  const match = plain.match(/^(场景|旁白|叙述)\s*[:：]/)
  return match?.[1] ?? null
}

export function parseTeachingDialogueSections(markdown: string): TeachingDialogueSectionScript[] {
  const lines = markdown.replace(/\r/g, '').split('\n')
  const sections: TeachingDialogueSectionScript[] = []
  let current: TeachingDialogueSectionScript | null = null
  let currentLevel = 0
  let fence: '`' | '~' | null = null

  const closeIfHeading = (level: number) => {
    if (current && level && level <= currentLevel) {
      if (current.items.length) sections.push(current)
      current = null
      currentLevel = 0
    }
  }

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? ''
    const fenceMatch = line.match(/^\s*(`{3,}|~{3,})/)
    if (fenceMatch) {
      const marker = fenceMatch[1]![0] as '`' | '~'
      fence = fence === marker ? null : fence ?? marker
      continue
    }
    if (fence) continue

    const heading = headingFromMarkdown(line)
    if (heading) {
      closeIfHeading(heading.level)
      if (isComprehensiveDialogueHeading(heading.title)) {
        current = { title: heading.title, items: [] }
        currentLevel = heading.level
      }
      continue
    }

    if (!current) continue

    const narrationSpeaker = narrationSpeakerFromLine(line)
    if (narrationSpeaker) {
      const text = stripNarrationLabel(line)
      if (text) current.items.push({ kind: 'narration', speaker: narrationSpeaker, text })
      continue
    }

    const headerCells = splitMarkdownTableRow(line)
    if (!headerCells || !isDialogueHeaders(headerCells.map(markdownPlain))) continue
    const separator = splitMarkdownTableRow(lines[index + 1] ?? '')
    if (!separator || !isMarkdownTableSeparator(separator)) continue
    index += 1
    while (index + 1 < lines.length) {
      const row = splitMarkdownTableRow(lines[index + 1] ?? '')
      if (!row) break
      index += 1
      const speaker = markdownPlain(row[0] ?? '')
      const content = (row[1] ?? '').replace(/<br\s*\/?>/gi, '\n').trim()
      if (!speaker || !content) continue
      if (isNarrationSpeaker(speaker)) {
        current.items.push({ kind: 'narration', speaker, text: markdownPlain(content) })
        continue
      }
      const bilingual = splitDialogueBilingual(content)
      current.items.push({
        kind: 'speech',
        speaker,
        text: markdownPlain(bilingual.english || content),
      })
    }
  }

  if (current?.items.length) sections.push(current)
  return sections
}

export function extractTeachingDialogueSpeakers(markdown: string) {
  const speakers: string[] = []
  for (const section of parseTeachingDialogueSections(markdown)) {
    for (const item of section.items) {
      if (!item.speaker || speakers.includes(item.speaker)) continue
      speakers.push(item.speaker)
    }
  }
  return speakers
}

export function teachingDialogueItemsFromTurns(
  turns: Array<{ speaker: string; kind: 'speech' | 'narration'; content: string }>,
): TeachingDialogueItem[] {
  return turns.map((turn) => ({
    kind: turn.kind,
    speaker: turn.speaker,
    text: turn.kind === 'narration'
      ? markdownPlain(turn.content)
      : markdownPlain(splitDialogueBilingual(turn.content).english || turn.content),
  }))
}
