import { expect, it } from 'vitest'
import {
  abstractConstructionFromAlignment,
  answersMatchExpected,
  buildWarmupJudgePromptPayload,
  resolveWarmupJudgeTarget,
  structureFitsReference,
} from '../../../../../../backend/src/modules/practice-ai/warmup-judge-target'

it.each([
  ["Let's put the plan into practice.", "Let's put the plan into practice.", true],
  ["Let's put the plan into practice", "Let's put the plan into practice.", true],
  ['The car needs washing.', 'The car needs cleaning.', false],
])('answersMatchExpected %#', (user, expected, ok) => {
  expect(answersMatchExpected(user, expected)).toBe(ok)
})

it('keeps a prototype sample when the reference still contains its lexical core', () => {
  expect(
    resolveWarmupJudgeTarget({
      targetText: 'need cleaning',
      expectedAnswer: 'The room needs cleaning.',
      relatedChunkModels: [{ structure: 'need [doing]', meaning: '需要被处理' }],
    }),
  ).toMatchObject({
    effectiveTarget: 'need cleaning',
    resolution: 'unchanged',
    relatedConstructions: ['need [doing]'],
  })
})

it('lifts need cleaning → need [doing] when the reference swaps the gerund', () => {
  expect(
    resolveWarmupJudgeTarget({
      targetText: 'need cleaning',
      expectedAnswer: 'The car needs washing.',
      relatedChunkModels: [{ structure: 'need [doing]', meaning: '需要被处理' }],
    }),
  ).toMatchObject({
    effectiveTarget: 'need [doing]',
    resolution: 'chunk_model',
  })
})

it('lifts put what I\'ve learned into practice via chunk_model when the plan is substituted', () => {
  expect(
    resolveWarmupJudgeTarget({
      targetText: "put what I've learned into practice",
      expectedAnswer: "Let's put the plan into practice.",
      relatedChunkModels: [{ structure: 'put [something] into practice', meaning: '把某事付诸实践' }],
    }),
  ).toMatchObject({
    effectiveTarget: 'put [something] into practice',
    resolution: 'chunk_model',
  })
})

it('aligns without chunk_models when the reference replaces sample fillers', () => {
  expect(
    resolveWarmupJudgeTarget({
      targetText: "put what I've learned into practice",
      expectedAnswer: "Let's put the plan into practice.",
    }),
  ).toMatchObject({
    effectiveTarget: 'put [something] into practice',
    resolution: 'aligned',
  })
})

it('does not broaden get to work into get to [place] for a prototype reference', () => {
  expect(
    resolveWarmupJudgeTarget({
      targetText: 'get to work',
      expectedAnswer: 'I usually get to work at nine.',
      relatedChunkModels: [{ structure: 'get to [place]', meaning: '到达某地' }],
    }),
  ).toMatchObject({
    effectiveTarget: 'get to work',
    resolution: 'unchanged',
  })
})

it('keeps slotted patterns unchanged', () => {
  expect(
    resolveWarmupJudgeTarget({
      targetText: 'get to [place]',
      expectedAnswer: 'I got to school.',
    }),
  ).toMatchObject({
    effectiveTarget: 'get to [place]',
    resolution: 'unchanged',
  })
})

it.each([
  [[{ structure: 'let [something] happen', meaning: '允许某事发生' }]],
  [[]],
])('trusts the reference when it realises neither the sample nor any chunk_model (chunk_substitution) %j', (relatedChunkModels) => {
  const resolved = resolveWarmupJudgeTarget({
    stepType: 'chunk_substitution',
    targetText: 'let this happen again',
    expectedAnswer: "Don't let this affect your decision.",
    relatedChunkModels,
  })
  expect(resolved).toMatchObject({ effectiveTarget: null, resolution: 'reference' })
  expect(
    buildWarmupJudgePromptPayload(
      {
        stepType: 'chunk_substitution',
        direction: 'zh_to_en',
        prompt: '别让这件事影响你的决定。',
        expectedAnswer: "Don't let this affect your decision.",
        userAnswer: "Don't let this affect your decision.",
        targetText: 'let this happen again',
      },
      resolved,
    ).targetText,
  ).toBeUndefined()
})

it('keeps the sample requirement for other step types when the reference swaps it out', () => {
  expect(
    resolveWarmupJudgeTarget({
      stepType: 'vocab_drill',
      targetText: 'enjoy',
      expectedAnswer: 'I like coffee.',
    }),
  ).toMatchObject({ effectiveTarget: 'enjoy', resolution: 'unchanged' })
})

it('aligns need cleaning vs washing into need [doing] without models', () => {
  expect(abstractConstructionFromAlignment('need cleaning', 'The car needs washing.')).toBe('need [doing]')
})

it('reports whether a structure fits a reference sentence', () => {
  expect(structureFitsReference('put [something] into practice', "Let's put the plan into practice.")).toBe(true)
  expect(structureFitsReference('need [doing]', 'The car needs washing.')).toBe(true)
  expect(structureFitsReference('get to work', 'I got to school.')).toBe(false)
})

it('puts effectiveTarget into the cloud judge payload while preserving the sample', () => {
  const resolved = resolveWarmupJudgeTarget({
    targetText: "put what I've learned into practice",
    expectedAnswer: "Let's put the plan into practice.",
    relatedChunkModels: [{ structure: 'put [something] into practice' }],
  })
  expect(
    buildWarmupJudgePromptPayload(
      {
        stepType: 'chunk_substitution',
        direction: 'zh_to_en',
        prompt: '我们把计划付诸实践吧',
        expectedAnswer: "Let's put the plan into practice.",
        userAnswer: "Let's put the plan into practice.",
        targetText: "put what I've learned into practice",
      },
      resolved,
    ),
  ).toMatchObject({
    sampleTarget: "put what I've learned into practice",
    targetText: 'put [something] into practice',
    effectiveTarget: 'put [something] into practice',
    relatedConstructions: ['put [something] into practice'],
    targetResolution: 'chunk_model',
  })
})
