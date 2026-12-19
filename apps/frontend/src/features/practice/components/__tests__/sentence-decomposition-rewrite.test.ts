import { expect, it, vi } from 'vitest'

const source = new URL('../../../../../../backend/src/modules/admin/admin-content-ai.service.ts', import.meta.url).href
const { AdminContentAiService } = await import(/* @vite-ignore */ source)

const fullSentence = 'She has overcome her fear of water and now swims every morning.'
const fullSentenceZh = '她已经克服了对水的恐惧，现在每天早上都游泳。'
const levels = [
  { level: 1, label: '核心句', en: 'She has overcome her fear.', zh: '她已经克服了恐惧。', highlight: '', hint: '先说克服了什么' },
  { level: 2, label: '加对象', en: 'She has overcome her fear of water.', zh: '她已经克服了对水的恐惧。', highlight: 'of water', hint: '补上对水' },
  { level: 3, label: '完整句', en: fullSentence, zh: fullSentenceZh, highlight: 'and now swims every morning', hint: '补上现在每天早上游泳' },
]

it('rebuilds sentence decomposition from one full sentence instead of a translation item', async () => {
  const generateDrills = vi.fn()
    .mockResolvedValueOnce({ fullSentence, fullSentenceZh })
    .mockResolvedValueOnce({ levels })
  const service = new AdminContentAiService(
    {} as any,
    {} as any,
    {} as any,
    { generateDrills } as any,
  )

  const result = await service.rewriteWarmupPipelineItem({
    stepType: 'sentence_decomposition',
    issueType: 'broken_exercise',
    targetText: 'overcome / overcame / overcome',
    item: {
      id: 'md:topic:04-overcome-form-ladder',
      type: 'sentence_decomposition',
      sourceKind: 'pattern',
      sourceText: 'overcome / overcame / overcome',
      en: 'She has overcome her fear of the water and now swims every morning.',
      answer: '她已经克服了对水的恐惧，现在每天早上都游泳。',
      hint: 'water；every morning',
      fullSentence: "We've finally overcome the biggest difficulty.",
      fullSentenceZh: '我们终于克服了最大的困难。',
      levels: [
        { en: 'We must overcome these technical issues.', zh: '我们必须克服这些技术问题。' },
        { en: 'He eventually overcame his fear of flying.', zh: '他最终克服了对飞行的恐惧。' },
        { en: "We've finally overcome the biggest difficulty.", zh: '我们终于克服了最大的困难。' },
      ],
    },
  })

  expect(generateDrills).toHaveBeenNthCalledWith(1, expect.objectContaining({
    type: 'sentence_decomposition',
    keyword: 'overcome',
    generateSentence: true,
  }))
  expect(generateDrills).toHaveBeenNthCalledWith(2, expect.objectContaining({
    type: 'sentence_decomposition',
    sentence: fullSentence,
    zh: fullSentenceZh,
  }))
  expect(result.fullSentence).toBe(fullSentence)
  expect(result.levels).toEqual(levels)
  expect(result.en).toBeUndefined()
  expect(result.answer).toBeUndefined()
  expect(result.hint).toBeUndefined()
})
