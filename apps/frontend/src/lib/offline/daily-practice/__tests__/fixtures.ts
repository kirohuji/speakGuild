/** 候选题枚举 / 索引 / 计划对拍共用的夹具。 */

export function sampleTopics(): any[] {
  return [
    {
      id: 'topic-a',
      title: '见面',
      difficulty: 'A1',
      suggestedDurationSec: 300,
      metadata: {
        outputTraining: {
          enabled: true,
          pipeline: [
            {
              id: 'cs-1', type: 'chunk_substitution', kind: 'chunk', chunk: 'nice to meet you',
              items: [{ id: 'p1', zh: '很高兴见到你' }, { id: 'p2', zh: '幸会' }],
            },
            {
              id: 'vd-1', type: 'vocab_drill',
              vocabs: [{ vocabId: 'v1', zh: '你好', targetWords: ['hello'] }, { zh: '再见', targetWords: ['bye'] }],
            },
            {
              id: 'vsb-1', type: 'vocab_sentence_building', vocabWord: 'meet',
              patterns: [
                // answer 补全分支：恰好一道缺 answer，pattern.answer 回填
                { id: 'pat-1', chunk: 'meet you', answer: 'Nice to meet you.', items: [{ id: 'a', zh: '很高兴认识你', answer: 'Great to meet you.' }, { id: 'b', zh: '认识你很高兴' }] },
                { chunk: 'meet again', items: [{ zh: '再见面', answer: 'See you again.' }] },
              ],
            },
            { id: 'pd-1', type: 'pattern_drill', pattern: 'I would like to ...', items: [{ id: 'q1', zh: '我想喝水' }] },
            { id: 'sd-1', type: 'sentence_decomposition', fullSentence: 'How are you today?', levels: [{ en: 'How are you' }] },
            { id: 'unknown-1', type: 'unknown_type', items: [{ zh: 'x' }] },
            { id: 'no-type', items: [{ zh: 'y' }] },
          ],
        },
      },
    },
    {
      id: 'topic-disabled',
      title: '关闭的话题',
      metadata: { outputTraining: { enabled: false, pipeline: [{ id: 'x', type: 'pattern_drill', items: [{ id: 'z', zh: 'z' }] }] } },
    },
    { id: 'topic-empty', title: '空话题', metadata: {} },
    { id: 'topic-no-metadata', title: '无元数据' },
    {
      id: 'topic-no-ids',
      title: '无 id 的题',
      metadata: { outputTraining: { pipeline: [{ type: 'pattern_drill', pattern: 'p', items: [{ zh: '无 id 题 1' }, { zh: '无 id 题 2' }] }] } },
    },
  ]
}

export function sampleUnit(id = 'pack-1'): any {
  return { id, title: '示例包', trainingTopics: sampleTopics() }
}
