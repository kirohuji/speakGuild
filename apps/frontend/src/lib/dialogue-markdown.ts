export interface HastNode {
  type?: string
  tagName?: string
  value?: string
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
