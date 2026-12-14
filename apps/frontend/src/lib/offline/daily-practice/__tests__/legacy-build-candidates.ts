/**
 * 重构前 daily-practice.repository.buildCandidates 的原样拷贝（仅测试用）。
 * 它是 itemId / 排序 / 展示字段的黄金参照：新枚举器必须与它逐项一致。
 */
import { sentenceBuildingPrompts } from '@/features/practice/lib/warmup-reference'
import { createWarmupPracticeItemId } from '../../warmup-practice-item-id'

function typeLabel(type: string, item: any) {
  if (type === 'chunk_substitution') return (item.kind ?? 'chunk') === 'word' ? '词汇替换' : '句块替换'
  if (type === 'vocab_drill') return '词汇输出'
  if (type === 'vocab_sentence_building') return '一词多句'
  if (type === 'pattern_drill') return '句型操练'
  if (type === 'sentence_decomposition') return '句子拆解'
  return '知识点练习'
}

export function legacyBuildCandidates(unit: any): any[] {
  const candidates: any[] = []
  for (const topic of unit.trainingTopics ?? []) {
    const outputTraining = topic.metadata?.outputTraining
    const pipeline = outputTraining?.enabled === false
      ? []
      : (outputTraining?.pipeline ?? [])
    for (const item of pipeline) {
      const type = item.type
      const push = (prompt: any, promptIndex: number, extra: Record<string, any> = {}) => {
        const itemId = createWarmupPracticeItemId({
          packId: unit.id,
          topicId: topic.id,
          type,
          item,
          prompt,
          pattern: extra.pattern,
        })
        candidates.push({
          itemId,
          packId: unit.id,
          packTitle: unit.title,
          topicId: topic.id,
          topicTitle: topic.title,
          type,
          item,
          prompt,
          promptIndex,
          label: item.title || item.chunk || item.pattern || prompt?.zh || '知识点练习',
          displayLabel: typeLabel(type, item),
          headerContent: item.chunk || item.pattern || item.vocabWord || prompt?.targetWords?.join(', ') || prompt?.promptZh || item.levels?.[0]?.en || item.fullSentence || item.title || '',
          ...extra,
        })
      }

      if (type === 'chunk_substitution') {
        for (const [idx, prompt] of (item.items ?? []).entries()) push(prompt, idx)
      } else if (type === 'vocab_drill') {
        for (const [idx, prompt] of (item.vocabs ?? []).entries()) push(prompt, idx)
      } else if (type === 'vocab_sentence_building') {
        for (const [patternIndex, pattern] of (item.patterns ?? []).entries()) {
          for (const [idx, prompt] of sentenceBuildingPrompts<any>(pattern).entries()) push({ ...prompt, pattern }, idx, {
            pattern,
            patternIndex,
            label: `${item.vocabWord || '词汇'} + ${pattern.chunk || item.vocabWord || ''}`,
            headerContent: item.vocabWord || pattern.chunk || prompt.zh || '',
          })
        }
      } else if (type === 'pattern_drill') {
        for (const [idx, prompt] of (item.items ?? []).entries()) push(prompt, idx)
      } else if (type === 'sentence_decomposition') {
        push({ levels: item.levels, fullSentence: item.fullSentence }, 0)
      }
    }
  }
  return candidates
}
