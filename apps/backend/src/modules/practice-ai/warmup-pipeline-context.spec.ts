import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import {
  buildWarmupGenerationContext,
  splitWarmupConstraintClaims,
  warmupUncoveredMaterials,
} from './warmup-pipeline-context';

describe('warmup pipeline context', () => {
  it('keeps current-topic words even when a later pack also claims them', () => {
    const dto = {
      materials: {
        vocabs: [
          { id: 'v-leave', word: 'leave', meaning: '离开' },
          { id: 'v-feel', word: 'feel', meaning: '感觉' },
        ],
      },
    };
    const split = splitWarmupConstraintClaims({
      dto,
      laterLearnClaims: [
        { kind: 'vocab', materialId: 'v-leave' },
        { kind: 'vocab', materialId: 'v-future' },
      ],
      earlierClaims: [],
    });
    assert.deepEqual(split.forbiddenClaims.map((item) => item.materialId), ['v-future']);
  });

  it('recomputes coverage from existing exercises instead of trusting stale counts', () => {
    const context = buildWarmupGenerationContext({
      dto: {
        topicTitle: '过去式',
        materials: {
          vocabs: [
            { id: 'v-feel', word: 'feel', count: 0 },
            { id: 'v-leave', word: 'leave', count: 9 },
          ],
        },
        previousPipeline: [{
          type: 'chunk_substitution',
          chunk: 'feel',
          direction: 'zh_to_en',
          items: [
            { zh: '我昨天感觉很累。', answer: 'I felt tired yesterday.' },
            { zh: '你感觉好些了吗？', answer: 'Do you feel better now?' },
          ],
        }],
      },
      difficulty: 'L1',
      forbiddenMaterials: [],
      reviewMaterials: [],
      reviewClaimIds: new Set(),
    });

    assert.deepEqual(context.missingVocabs.map((item) => item.word), ['leave']);
    assert.equal(context.vocabs.find((item) => item.word === 'feel')?.count, 1);
    assert.deepEqual(
      warmupUncoveredMaterials(context, []).map((item) => item.text),
      ['leave'],
    );
  });
});
