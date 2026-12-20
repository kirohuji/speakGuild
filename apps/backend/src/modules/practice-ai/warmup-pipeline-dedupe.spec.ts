import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import {
  buildWarmupExistingExerciseBrief,
  filterGeneratedWarmupPipeline,
  filterGeneratedWarmupToMissingCoverage,
  warmupExercisesAreNearDuplicates,
  warmupPipelineCoversMaterial,
} from './warmup-pipeline-dedupe';

describe('warmup pipeline dedupe', () => {
  it('treats the same bilingual item and close keep-frames as duplicates', () => {
    assert.equal(warmupExercisesAreNearDuplicates(
      { english: 'I feel a little tired today.', chinese: '我今天感觉有点累。', target: 'feel' },
      { english: 'I feel a little tired today.', chinese: '我今天感觉有点累。', target: 'feel' },
    ), true);
    assert.equal(warmupExercisesAreNearDuplicates(
      { english: 'Please keep the room clean.', chinese: '请把房间保持干净。', target: 'keep + 宾语 + 形容词' },
      { english: 'Please keep the desk tidy.', chinese: '请把书桌保持整洁。', target: 'keep + 宾语 + 形容词' },
    ), true);
    assert.equal(warmupExercisesAreNearDuplicates(
      { english: 'I lost my wallet on the bus yesterday.', chinese: '我昨天在公交车上丢了我的钱包。', target: 'lose' },
      { english: 'She bought a train ticket last night.', chinese: '她昨晚买了一张火车票。', target: 'buy' },
    ), false);
  });

  it('drops generated groups that reuse existing targets or sentences', () => {
    const existing = [
      {
        type: 'chunk_substitution',
        chunk: 'feel',
        direction: 'zh_to_en',
        items: [
          { zh: '我今天感觉有点累。', answer: 'I feel a little tired today.' },
          { zh: '你能感觉到这块布很软吗？', answer: 'Can you feel how soft this cloth is?' },
        ],
      },
    ];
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
    ];
    const result = filterGeneratedWarmupPipeline(generated, existing);
    assert.equal(result.pipeline.length, 1);
    assert.equal(result.pipeline[0]?.chunk, 'leave');
    assert.equal(result.droppedGroups, 1);
  });

  it('keeps only generated groups that cover still-missing materials', () => {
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
    ];
    const result = filterGeneratedWarmupToMissingCoverage(generated, { vocabs: [{ word: 'leave' }, { word: 'meet' }] });
    assert.equal(result.pipeline.length, 1);
    assert.equal(result.pipeline[0]?.chunk, 'leave');
    assert.equal(warmupPipelineCoversMaterial(result.pipeline, 'leave', 'vocab'), true);
    assert.equal(result.droppedGroups, 1);
  });

  it('lists existing sentences for the generator brief', () => {
    const brief = buildWarmupExistingExerciseBrief([
      {
        type: 'chunk_substitution',
        chunk: 'hear',
        direction: 'zh_to_en',
        items: [{ zh: '你听见那个消息了吗？', answer: 'Did you hear the news?' }],
      },
    ]);
    assert.match(brief, /EXISTING EXERCISES/);
    assert.match(brief, /Did you hear the news/);
    assert.match(brief, /Already practised targets: hear/);
  });
});
