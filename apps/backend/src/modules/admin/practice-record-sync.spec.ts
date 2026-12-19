import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import { inspectPracticeRecordItems } from './practice-record-sync';

describe('inspectPracticeRecordItems', () => {
  it('marks uploaded asset recordings as synced', () => {
    const summary = inspectPracticeRecordItems([
      {
        stepType: 'vocab_drill',
        audioUrl: 'asset://rec-1',
        userAnswer: 'hello',
        passed: true,
      },
    ]);
    assert.equal(summary.syncStatus, 'synced');
    assert.equal(summary.syncedRecordingCount, 1);
    assert.equal(summary.localRecordingCount, 0);
  });

  it('flags local recording refs and missing decomposition levels', () => {
    const summary = inspectPracticeRecordItems([
      {
        stepType: 'sentence_decomposition',
        passed: true,
        correction: JSON.stringify([{ level: 1 }, { level: 2 }]),
        userAnswer: JSON.stringify({ 0: 'user-recording://abc' }),
        levelAudios: { 0: 'user-recording://abc' },
      },
    ]);
    assert.equal(summary.syncStatus, 'incomplete');
    assert.equal(summary.localRecordingCount, 1);
    assert.equal(summary.missingRecordingCount, 1);
  });
});
