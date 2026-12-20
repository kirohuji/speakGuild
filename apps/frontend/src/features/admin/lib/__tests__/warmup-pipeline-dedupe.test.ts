import { describe, expect, it } from 'vitest'
import { filterGeneratedWarmupPipeline, filterGeneratedWarmupToMissingCoverage } from '../warmup-pipeline-dedupe'

describe('warmup pipeline dedupe', () => {
  it('drops generated groups that repeat an existing target or sentence', () => {
    const existing = [{
      type: 'chunk_substitution',
      chunk: 'feel',
      direction: 'zh_to_en',
      items: [
        { zh: '我今天感觉有点累。', answer: 'I feel a little tired today.' },
        { zh: '你能感觉到这块布很软吗？', answer: 'Can you feel how soft this cloth is?' },
      ],
    }]
    const generated = [
      {
        type: 'vocab_sentence_building',
        vocabWord: 'feel',
        direction: 'zh_to_en',
        patterns: [{
          chunk: 'feel tired',
          items: [
            { zh: '我今天感觉有点累。', answer: 'I feel a little tired today.' },
            { zh: '她听到这个消息后感觉很难过。', answer: 'She felt very sad after hearing the news.' },
          ],
        }],
      },
      {
        type: 'chunk_substitution',
        chunk: 'leave',
        direction: 'zh_to_en',
        items: [
          { zh: '他们很早就离开了晚会。', answer: 'They left the party early.' },
          { zh: '我把钥匙落在办公室了。', answer: 'I left my keys in the office.' },
        ],
      },
    ]

    const kept = filterGeneratedWarmupPipeline(generated, existing)
    expect(kept).toHaveLength(1)
    expect(kept[0]?.chunk).toBe('leave')
  })

  it('drops generated groups that only repeat already covered materials', () => {
    const generated = [
      {
        type: 'chunk_substitution',
        chunk: 'feel',
        direction: 'zh_to_en',
        items: [
          { zh: '我今天感觉有点累。', answer: 'I feel a little tired today.' },
          { zh: '你能感觉到这块布很软吗？', answer: 'Can you feel how soft this cloth is?' },
        ],
      },
      {
        type: 'chunk_substitution',
        chunk: 'leave',
        direction: 'zh_to_en',
        items: [
          { zh: '他们很早就离开了晚会。', answer: 'They left the party early.' },
          { zh: '我把钥匙落在办公室了。', answer: 'I left my keys in the office.' },
        ],
      },
    ]
    const kept = filterGeneratedWarmupToMissingCoverage(generated, { vocabs: [{ word: 'leave' }] })
    expect(kept).toHaveLength(1)
    expect(kept[0]?.chunk).toBe('leave')
  })
})
