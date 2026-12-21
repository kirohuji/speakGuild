import { expect, it, vi } from 'vitest'

const source = new URL('../../../../../../backend/src/modules/practice-ai/english-practice-ai.service.ts', import.meta.url).href
const { EnglishPracticeAiService } = await import(/* @vite-ignore */ source)

function service() {
  return new EnglishPracticeAiService(
    { chunkModelExample: { findMany: vi.fn(async () => []) } } as any,
    { recordTokens: vi.fn() } as any,
    { create: () => ({}) } as any,
    { prefersNativeJsonMode: () => false } as any,
    { getLlmConfig: async () => ({ apiKey: 'fake' }) } as any,
  )
}

function normalize(raw: unknown) {
  return (service() as any).normalizeSentenceDecomposition(raw, undefined, true)
}

const coherent = {
  fullSentence: 'If the train is late, I will call the hotel and reschedule my reservation.',
  fullSentenceZh: '如果火车晚点，我会给酒店打电话并更改预订。',
  levels: [
    { en: 'The train is late.', zh: '火车晚点。' },
    { en: 'If the train is late, I will call the hotel.', zh: '如果火车晚点，我会给酒店打电话。' },
    { en: 'If the train is late, I will call the hotel and reschedule my reservation.', zh: '如果火车晚点，我会给酒店打电话并更改预订。' },
  ],
}

it('keeps a decomposition whose later levels still contain the previous wording', () => {
  expect(normalize(coherent)?.levels).toHaveLength(3)
})

it('allows inserting new words while keeping the previous sequence', () => {
  expect(normalize({
    ...coherent,
    fullSentence: 'I really like those small cats at home.',
    fullSentenceZh: '我真的很喜欢家里那些小猫。',
    levels: [
      { en: 'I like cats.', zh: '我喜欢猫。' },
      { en: 'I really like cats.', zh: '我真的喜欢猫。' },
      { en: 'I really like those small cats at home.', zh: '我真的很喜欢家里那些小猫。' },
    ],
  })?.levels).toHaveLength(3)
})

it('rejects later levels that are unrelated longer sentences', () => {
  expect(normalize({
    ...coherent,
    levels: [
      { en: 'The train is late.', zh: '火车晚点。' },
      { en: 'She bought a beautiful house yesterday.', zh: '她昨天买了一栋漂亮的房子。' },
      { en: 'If the train is late, I will call the hotel and reschedule my reservation.', zh: '如果火车晚点，我会给酒店打电话并更改预订。' },
    ],
  })).toBeNull()
})

it('accepts a 2-level decomposition when the middle step would already be the full sentence', () => {
  expect(normalize({
    ...coherent,
    levels: [
      { en: 'I will call the hotel.', zh: '我会给酒店打电话。' },
      { en: 'If the train is late, I will call the hotel and reschedule my reservation.', zh: '如果火车晚点，我会给酒店打电话并更改预订。' },
    ],
  })?.levels).toHaveLength(2)
})

it('collapses a duplicated final level into 2 progressive levels', () => {
  expect(normalize({
    ...coherent,
    levels: [
      { en: 'I will call the hotel.', zh: '我会给酒店打电话。' },
      { en: 'If the train is late, I will call the hotel and reschedule my reservation.', zh: '如果火车晚点，我会给酒店打电话并更改预订。' },
      { en: 'If the train is late, I will call the hotel and reschedule my reservation.', zh: '如果火车晚点，我会给酒店打电话并更改预订。' },
    ],
  })?.levels).toHaveLength(2)
})

it('rejects decompositions with more than 3 levels', () => {
  expect(normalize({
    ...coherent,
    levels: [
      { en: 'The train is late.', zh: '火车晚点。' },
      { en: 'If the train is late, I will call the hotel.', zh: '如果火车晚点，我会给酒店打电话。' },
      { en: 'If the train is late, I will call the hotel today.', zh: '如果火车晚点，我今天会给酒店打电话。' },
      { en: 'If the train is late, I will call the hotel and reschedule my reservation.', zh: '如果火车晚点，我会给酒店打电话并更改预订。' },
    ],
  })).toBeNull()
})

it('rejects a later level that drops earlier words even if it is longer', () => {
  expect(normalize({
    ...coherent,
    levels: [
      { en: 'I like cats.', zh: '我喜欢猫。' },
      { en: 'I like those dogs in the park.', zh: '我喜欢公园里那些狗。' },
      { en: 'If the train is late, I will call the hotel and reschedule my reservation.', zh: '如果火车晚点，我会给酒店打电话并更改预订。' },
    ],
  })).toBeNull()
})
