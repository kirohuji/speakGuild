import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import {
  buildWarmupDiversityBrief,
  summarizeWarmupDiversity,
  warmupBatchLacksDiversity,
} from './warmup-pipeline-diversity';

describe('warmup pipeline diversity', () => {
  it('prefers the types and direction that existing exercises underuse', () => {
    const snapshot = summarizeWarmupDiversity([
      { type: 'vocab_sentence_building', direction: 'zh_to_en', vocabWord: 'feel', patterns: [{ items: [{ answer: 'I felt tired yesterday.' }] }] },
      { type: 'vocab_sentence_building', direction: 'zh_to_en', vocabWord: 'hear', patterns: [{ items: [{ answer: 'I heard the news.' }] }] },
      { type: 'chunk_substitution', direction: 'zh_to_en', chunk: 'find', items: [{ answer: 'I found my keys.' }] },
    ]);
    assert.ok(snapshot.preferredTypes.includes('sentence_decomposition'));
    assert.deepEqual(snapshot.preferredDirections, ['en_to_zh']);
  });

  it('flags a generated batch that stays on one type and one direction', () => {
    assert.equal(warmupBatchLacksDiversity([
      { type: 'vocab_sentence_building', direction: 'zh_to_en', items: [] },
      { type: 'vocab_sentence_building', direction: 'zh_to_en', items: [] },
      { type: 'vocab_sentence_building', direction: 'zh_to_en', items: [] },
    ]), true);
    assert.equal(warmupBatchLacksDiversity([
      { type: 'chunk_substitution', direction: 'en_to_zh', items: [{ en: 'I left my phone at home.' }] },
      { type: 'pattern_drill', direction: 'zh_to_en', items: [{ answer: 'She said she was tired.' }] },
      { type: 'sentence_decomposition', fullSentence: 'We met at the station last week.' },
    ]), false);
  });

  it('writes a diversity brief from the current pipeline', () => {
    const brief = buildWarmupDiversityBrief([
      { type: 'vocab_sentence_building', direction: 'zh_to_en', vocabWord: 'meet', patterns: [{ items: [{ answer: 'I met her at university.' }, { answer: 'I met him at work.' }] }] },
    ]);
    assert.match(brief, /Diversity plan/);
    assert.match(brief, /en_to_zh/);
    assert.match(brief, /Do not copy teaching-model example sentences/);
  });
});
