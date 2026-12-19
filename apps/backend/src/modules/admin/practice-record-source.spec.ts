import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import { classifyPracticeRecordSource } from './practice-record-source';

describe('classifyPracticeRecordSource', () => {
  it('treats today task run ids as today practice', () => {
    assert.equal(classifyPracticeRecordSource('today_run_1'), 'today');
    assert.equal(classifyPracticeRecordSource('run-legacy'), 'today');
  });

  it('treats guided topic practice and legacy warmup records as topic practice', () => {
    assert.equal(classifyPracticeRecordSource('guided:topic-1:2026-12-19'), 'topic');
    assert.equal(classifyPracticeRecordSource(null), 'topic');
    assert.equal(classifyPracticeRecordSource('today_run_1', { source: 'guided_warmup' }), 'topic');
  });
});
