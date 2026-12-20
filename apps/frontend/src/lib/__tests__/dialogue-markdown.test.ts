import { describe, expect, it } from 'vitest'
import { isDialogueHeaders, isNarrationParagraph, parseDialogueFromCells, parseDialogueFromHast } from '../dialogue-markdown'

describe('dialogue markdown', () => {
  it('recognizes the teaching dialogue table header', () => {
    expect(isDialogueHeaders(['角色', '对话内容'])).toBe(true)
    expect(isDialogueHeaders(['角色', '对话'])).toBe(true)
    expect(isDialogueHeaders(['原形', '过去式'])).toBe(false)
    expect(isNarrationParagraph('**场景：** Daniel 早上起晚了。')).toBe(true)
    expect(isNarrationParagraph('旁白：门开了。')).toBe(true)
    expect(isNarrationParagraph('英语动词会根据时态变化。')).toBe(false)
  })

  it('assigns the first speaker to the left and the second to the right', () => {
    const turns = parseDialogueFromCells(
      ['角色', '对话内容'],
      [
        ['**Emma**', '**You look tired.**<br>你看起来很累。'],
        ['**Daniel**', '**I woke late.**<br>我起晚了。'],
        ['**Emma**', '**What time did you get up?**'],
      ],
    )
    expect(turns?.map((turn) => [turn.speaker, turn.side])).toEqual([
      ['Emma', 'left'],
      ['Daniel', 'right'],
      ['Emma', 'left'],
    ])
    expect(turns?.[0]?.content).toContain('\n你看起来很累。')
  })

  it('keeps narration centered without changing speaker sides', () => {
    const turns = parseDialogueFromCells(
      ['角色', '对话内容'],
      [
        ['旁白', 'Daniel 早上起晚了。'],
        ['**Emma**', '**You look tired.**'],
        ['**Daniel**', '**I woke late.**'],
      ],
    )
    expect(turns?.map((turn) => [turn.speaker, turn.side, turn.kind])).toEqual([
      ['旁白', 'center', 'narration'],
      ['Emma', 'left', 'speech'],
      ['Daniel', 'right', 'speech'],
    ])
  })

  it('parses a rendered dialogue table from hast', () => {
    const table = {
      type: 'element',
      tagName: 'table',
      children: [
        {
          type: 'element',
          tagName: 'thead',
          children: [{
            type: 'element',
            tagName: 'tr',
            children: [
              { type: 'element', tagName: 'th', children: [{ type: 'text', value: '角色' }] },
              { type: 'element', tagName: 'th', children: [{ type: 'text', value: '对话内容' }] },
            ],
          }],
        },
        {
          type: 'element',
          tagName: 'tbody',
          children: [
            {
              type: 'element',
              tagName: 'tr',
              children: [
                { type: 'element', tagName: 'td', children: [{ type: 'element', tagName: 'strong', children: [{ type: 'text', value: 'A' }] }] },
                { type: 'element', tagName: 'td', children: [{ type: 'element', tagName: 'strong', children: [{ type: 'text', value: 'Hello.' }] }] },
              ],
            },
            {
              type: 'element',
              tagName: 'tr',
              children: [
                { type: 'element', tagName: 'td', children: [{ type: 'element', tagName: 'strong', children: [{ type: 'text', value: 'B' }] }] },
                { type: 'element', tagName: 'td', children: [{ type: 'element', tagName: 'strong', children: [{ type: 'text', value: 'Hi.' }] }] },
              ],
            },
          ],
        },
      ],
    }
    expect(parseDialogueFromHast(table)?.map((turn) => [turn.speaker, turn.side])).toEqual([
      ['A', 'left'],
      ['B', 'right'],
    ])
  })
})
