import { describe, expect, it } from 'vitest'
import { joinAlignedSentences, splitAlignedSentences } from '../translation-align'

describe('translation bilingual sentence alignment', () => {
  it('splits Chinese diary sentences on 。！？', () => {
    expect(splitAlignedSentences('今天早上醒来时，外面正在下雨。我本想在床上多躺几分钟，结果差点迟到。我匆忙吃完早饭，拿上雨伞便出了门。', 'zh')).toEqual([
      '今天早上醒来时，外面正在下雨。',
      '我本想在床上多躺几分钟，结果差点迟到。',
      '我匆忙吃完早饭，拿上雨伞便出了门。',
    ])
  })

  it('splits English reference sentences on periods so they can pair with Chinese', () => {
    expect(splitAlignedSentences('When I woke up this morning, it was raining outside. I wanted to stay in bed for a few more minutes, but I almost ended up being late. I hurried through breakfast, grabbed my umbrella, and headed out.', 'en')).toEqual([
      'When I woke up this morning, it was raining outside.',
      'I wanted to stay in bed for a few more minutes, but I almost ended up being late.',
      'I hurried through breakfast, grabbed my umbrella, and headed out.',
    ])
  })

  it('keeps abbreviations and already aligned lines intact', () => {
    expect(splitAlignedSentences('Mr. Li arrived at 7 a.m. Then class started.', 'en')).toEqual([
      'Mr. Li arrived at 7 a.m.',
      'Then class started.',
    ])
    expect(splitAlignedSentences('第一句。\n第二句。', 'zh')).toEqual(['第一句。', '第二句。'])
    expect(joinAlignedSentences(['第一句。', '第二句。'])).toBe('第一句。\n第二句。')
  })
})
