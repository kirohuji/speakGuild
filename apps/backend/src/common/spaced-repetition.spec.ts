import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import { scheduleReview, warmupScoreToReviewRating, type ReviewScheduleState } from './spaced-repetition';

const fresh: ReviewScheduleState = { reviewCount: 0, intervalDays: 0, easeFactor: 2.5, lapseCount: 0 };
const reviewedAt = new Date('2026-12-19T12:00:00.000Z');

describe('scheduleReview', () => {
  it('maps warmup scores onto SM-2 ratings', () => {
    assert.equal(warmupScoreToReviewRating('strong'), 'easy');
    assert.equal(warmupScoreToReviewRating('ok'), 'good');
    assert.equal(warmupScoreToReviewRating('miss'), 'again');
  });

  it('resets a failed review to a one-day learning interval and increments lapses', () => {
    const result = scheduleReview(fresh, 'again', reviewedAt);
    assert.equal(result.reviewCount, 0);
    assert.equal(result.intervalDays, 1);
    assert.equal(result.lapseCount, 1);
    assert.equal(result.status, 'learning');
    assert.equal(result.dueAt.toISOString(), '2026-12-20T12:00:00.000Z');
  });

  it('uses a six-day interval on the second successful review', () => {
    const first = scheduleReview(fresh, 'good', reviewedAt);
    const second = scheduleReview(first, 'good', new Date('2026-12-20T12:00:00.000Z'));
    assert.equal(second.reviewCount, 2);
    assert.equal(second.intervalDays, 6);
    assert.equal(second.dueAt.toISOString(), '2026-12-26T12:00:00.000Z');
  });
});
