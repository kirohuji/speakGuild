import { describe, expect, it } from 'vitest'
import { scheduleReview, warmupScoreToReviewRating, type ReviewScheduleState } from '../spaced-repetition'

const fresh: ReviewScheduleState = { reviewCount: 0, intervalDays: 0, easeFactor: 2.5, lapseCount: 0 }
const reviewedAt = new Date('2026-12-19T12:00:00.000Z')

describe('scheduleReview', () => {
  it('maps warmup scores onto SM-2 ratings', () => {
    expect(warmupScoreToReviewRating('strong')).toBe('easy')
    expect(warmupScoreToReviewRating('ok')).toBe('good')
    expect(warmupScoreToReviewRating('weak')).toBe('again')
    expect(warmupScoreToReviewRating('miss')).toBe('again')
  })

  it('resets a failed review to a one-day learning interval and increments lapses', () => {
    const result = scheduleReview(fresh, 'again', reviewedAt)
    expect(result).toMatchObject({
      reviewCount: 0,
      intervalDays: 1,
      lapseCount: 1,
      status: 'learning',
    })
    expect(result.easeFactor).toBeCloseTo(1.96)
    expect(result.dueAt.toISOString()).toBe('2026-12-20T12:00:00.000Z')
  })

  it('schedules the first successful review for tomorrow', () => {
    const result = scheduleReview(fresh, 'good', reviewedAt)
    expect(result).toMatchObject({
      reviewCount: 1,
      intervalDays: 1,
      lapseCount: 0,
      easeFactor: 2.5,
      status: 'review',
    })
    expect(result.dueAt.toISOString()).toBe('2026-12-20T12:00:00.000Z')
  })

  it('uses a six-day interval on the second successful review', () => {
    const first = scheduleReview(fresh, 'good', reviewedAt)
    const second = scheduleReview(first, 'good', new Date('2026-12-20T12:00:00.000Z'))
    expect(second).toMatchObject({
      reviewCount: 2,
      intervalDays: 6,
      lapseCount: 0,
      status: 'review',
    })
    expect(second.dueAt.toISOString()).toBe('2026-12-26T12:00:00.000Z')
  })
})
