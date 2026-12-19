import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import { DailyPracticeService } from './daily-practice.service';

function createService(prisma: any) {
  return new DailyPracticeService(prisma, {} as any, {} as any);
}

describe('DailyPracticeService pack restore reads', () => {
  it('filters progress by packId and keeps unscoped sync unfiltered', async () => {
    const findMany = async ({ where }: any) => {
      assert.equal(where.userId, 'u1');
      return where.packId === 'pack-a'
        ? [{ itemId: 'a1', packId: 'pack-a' }]
        : [{ itemId: 'a1', packId: 'pack-a' }, { itemId: 'b1', packId: 'pack-b' }];
    };
    const service = createService({
      userWarmupItemProgress: { findMany },
    });

    const scoped = await service.getProgress('u1', undefined, 'pack-a');
    assert.deepEqual(scoped.items.map((item: any) => item.itemId), ['a1']);

    const all = await service.getProgress('u1');
    assert.deepEqual(all.items.map((item: any) => item.itemId), ['a1', 'b1']);
  });

  it('returns every matching run for the day and keeps the latest as run', async () => {
    const findMany = async ({ where, orderBy }: any) => {
      assert.equal(where.userId, 'u1');
      assert.deepEqual(where.packIds, { has: 'pack-a' });
      assert.equal(where.mode, undefined);
      assert.equal(where.scope, undefined);
      assert.deepEqual(orderBy, { updatedAt: 'desc' });
      return [
        { clientRunId: 'run-2', updatedAt: '2026-12-19T12:00:00.000Z' },
        { clientRunId: 'run-1', updatedAt: '2026-12-19T10:00:00.000Z' },
      ];
    };
    const service = createService({
      userDailyPracticeRun: { findMany },
    });

    const result = await service.getCurrentRun('u1', { date: '2026-12-19', packId: 'pack-a' });
    assert.equal(result.run?.clientRunId, 'run-2');
    assert.deepEqual(result.runs.map((item: any) => item.clientRunId), ['run-2', 'run-1']);
  });
});
