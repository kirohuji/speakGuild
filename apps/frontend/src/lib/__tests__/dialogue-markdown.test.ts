import { describe, expect, it } from 'vitest'
import { extractTeachingDialogueSpeakers, hastText, isComprehensiveDialogueHeading, isDialogueHeaders, isNarrationParagraph, parseDialogueFromCells, parseDialogueFromHast, parseTeachingDialogueSections, rehypeWrapComprehensiveDialogue, sliceHastByChars, splitDialogueBilingual, splitHastDialogue, stripNarrationLabel } from '../dialogue-markdown'
import { bindTeachingDialogueSpeakers, matchCharacterBySpeakerName, speechSpeakersFromMarkdown, teachingDialogueClipUrl } from '../teaching-dialogue'

describe('dialogue markdown', () => {
  it('recognizes the teaching dialogue table header', () => {
    expect(isDialogueHeaders(['角色', '对话内容'])).toBe(true)
    expect(isDialogueHeaders(['角色', '对话'])).toBe(true)
    expect(isDialogueHeaders(['原形', '过去式'])).toBe(false)
    expect(isNarrationParagraph('**场景：** Daniel 早上起晚了。')).toBe(true)
    expect(isNarrationParagraph('旁白：门开了。')).toBe(true)
    expect(isNarrationParagraph('英语动词会根据时态变化。')).toBe(false)
    expect(stripNarrationLabel('**场景：** Daniel 早上起晚了。')).toBe('Daniel 早上起晚了。')
    expect(isComprehensiveDialogueHeading('8. 综合对话：一个忙碌的早晨')).toBe(true)
  })

  it('splits bilingual dialogue lines and same-line translations', () => {
    expect(splitDialogueBilingual('**You look tired.**\n你看起来很累。')).toEqual({
      english: '**You look tired.**',
      chinese: '你看起来很累。',
    })
    expect(splitDialogueBilingual('**What do you usually do?** 你空闲时通常做什么？')).toEqual({
      english: '**What do you usually do?**',
      chinese: '你空闲时通常做什么？',
    })
  })

  it('splits hast dialogue content at the line break', () => {
    const split = splitHastDialogue({
      type: 'element',
      tagName: 'td',
      children: [
        { type: 'element', tagName: 'strong', children: [{ type: 'text', value: 'Hello.' }] },
        { type: 'element', tagName: 'br' },
        { type: 'text', value: '你好。' },
      ],
    })
    expect(split.english.children?.[0]?.tagName).toBe('strong')
    expect(split.chinese?.children?.[0]?.value).toBe('你好。')
  })

  it('wraps comprehensive dialogue headings into a section node', () => {
    const tree = {
      type: 'root',
      children: [
        { type: 'element', tagName: 'h1', children: [{ type: 'text', value: '8. 综合对话：一个忙碌的早晨' }] },
        { type: 'element', tagName: 'p', children: [{ type: 'text', value: '场景： 早上起晚了。' }] },
        { type: 'element', tagName: 'h1', children: [{ type: 'text', value: '下一节' }] },
      ],
    }
    rehypeWrapComprehensiveDialogue()(tree)
    expect(tree.children[0]?.tagName).toBe('dialoguesection')
    expect(tree.children[0]?.properties?.title).toBe('8. 综合对话：一个忙碌的早晨')
    expect(tree.children[0]?.children?.[0]?.tagName).toBe('p')
    expect(tree.children[1]?.tagName).toBe('h1')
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

  it('extracts comprehensive dialogue speakers and timeline items from markdown', () => {
    const markdown = [
      '# 8. 综合对话：一个忙碌的早晨',
      '',
      '**场景：** Daniel 早上起晚了。',
      '',
      '| 角色 | 对话内容 |',
      '|:---:|---|',
      '| **Emma** | **You look tired.**<br>你看起来很累。 |',
      '| **Daniel** | **I woke late.**<br>我起晚了。 |',
      '',
      '# 下一节',
    ].join('\n')

    expect(extractTeachingDialogueSpeakers(markdown)).toEqual(['场景', 'Emma', 'Daniel'])
    expect(parseTeachingDialogueSections(markdown)[0]?.items).toEqual([
      { kind: 'narration', speaker: '场景', text: 'Daniel 早上起晚了。' },
      { kind: 'speech', speaker: 'Emma', text: 'You look tired.' },
      { kind: 'speech', speaker: 'Daniel', text: 'I woke late.' },
    ])
    expect(speechSpeakersFromMarkdown(markdown)).toEqual(['Emma', 'Daniel'])
  })

  it('slices hast text for typewriter playback', () => {
    const node = {
      type: 'element',
      tagName: 'p',
      children: [
        { type: 'element', tagName: 'strong', children: [{ type: 'text', value: 'You look' }] },
        { type: 'text', value: ' tired.' },
      ],
    }
    expect(hastText(sliceHastByChars(node, 4))).toBe('You ')
    expect(hastText(sliceHastByChars(node, 99))).toBe('You look tired.')
  })

  it('matches dialogue speakers to character display names', () => {
    const characters = [
      { id: '1', name: 'emma-npc', displayName: 'Emma', avatarUrl: 'asset://emma' },
      { id: '2', name: 'Daniel', displayName: 'Daniel Cole', avatarUrl: null },
    ]
    expect(matchCharacterBySpeakerName('Emma', characters)?.id).toBe('1')
    expect(matchCharacterBySpeakerName('Daniel', characters)?.id).toBe('2')
    expect(bindTeachingDialogueSpeakers('# 综合对话\n\n| 角色 | 对话内容 |\n|---|---|\n| Emma | Hi |', characters).Emma?.displayName).toBe('Emma')
  })

  it('resolves packed teaching clips to stable asset references', () => {
    const url = teachingDialogueClipUrl({
      speakers: {},
      clips: [{ index: 0, speaker: 'Emma', kind: 'speech', text: 'Hi', assetId: 'clip-1' }],
    }, { kind: 'speech', speaker: 'Emma', text: 'Hi' }, 0)
    expect(url).toBe('asset://clip-1')
  })
})
