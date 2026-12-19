import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import { DailyPracticeService } from './daily-practice.service';

function createService(prisma: any, files: any = {}, operationLog: any = { record: () => undefined }) {
  return new DailyPracticeService(prisma, files, operationLog);
}

function completeSnapshot(packId = 'pack-a') {
  return {
    run: {
      clientRunId: 'run-late',
      date: '2026-12-19',
      scope: 'single',
      packIds: [packId],
      scheduledItemIds: ['item-1'],
      completedItemIds: ['item-1'],
    },
    attempts: [{
      clientAttemptId: 'attempt-1',
      itemId: 'item-1',
      packId,
      topicId: 'topic-1',
      type: 'vocab',
      score: 'ok' as const,
      practicedAt: '2026-12-19T10:00:00.000Z',
    }],
  };
}

function createCompletePrisma({ enrolled }: { enrolled: boolean }) {
  const calls = {
    runCreated: 0,
    progressUpserted: 0,
    sceneUpdated: 0,
    sceneUpserted: 0,
    sceneCreated: 0,
  };
  const prisma: any = {
    calls,
    scene: {
      findFirst: async () => null,
      findUnique: async () => ({
        id: 'pack-a',
        trainingTopics: [{ _count: { topicVocabs: 2, activeChunks: 1 } }],
      }),
    },
    $transaction: async (fn: any) => fn({
      userDailyPracticeRun: {
        findUnique: async () => null,
        create: async ({ data }: any) => {
          calls.runCreated += 1;
          return { id: 'run-db', ...data };
        },
      },
    }),
    userDailyPracticeAttempt: {
      create: async () => ({}),
      findMany: async () => [{
        packId: 'pack-a',
        topicId: 'topic-1',
        type: 'vocab',
        score: 'ok',
        scoreRank: 2,
        practicedAt: new Date('2026-12-19T10:00:00.000Z'),
      }],
    },
    userWarmupItemProgress: {
      upsert: async ({ create }: any) => {
        calls.progressUpserted += 1;
        return { itemId: create.itemId, ...create };
      },
      findMany: async () => [{ itemId: 'item-1', packId: 'pack-a', bestScoreRank: 2 }],
      count: async () => 1,
    },
    userSceneProgress: {
      findUnique: async () => (enrolled ? { id: 'enroll-1' } : null),
      update: async ({ data }: any) => {
        calls.sceneUpdated += 1;
        return { id: 'enroll-1', ...data };
      },
      upsert: async () => {
        calls.sceneUpserted += 1;
        return {};
      },
      create: async () => {
        calls.sceneCreated += 1;
        return {};
      },
    },
  };
  return prisma;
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

describe('DailyPracticeService complete enrollment', () => {
  it('keeps practice records after quit and does not recreate enrollment', async () => {
    const prisma = createCompletePrisma({ enrolled: false });
    const service = createService(prisma, {
      normalizePersistentAssetUrls: async (body: unknown) => body,
    });

    const result = await service.complete('u1', completeSnapshot());

    assert.equal(prisma.calls.runCreated, 1);
    assert.equal(prisma.calls.progressUpserted, 1);
    assert.equal(prisma.calls.sceneUpdated, 0);
    assert.equal(prisma.calls.sceneUpserted, 0);
    assert.equal(prisma.calls.sceneCreated, 0);
    assert.equal(result.itemProgresses[0]?.itemId, 'item-1');
  });

  it('updates existing enrollment counts when the pack is still on the study plan', async () => {
    const prisma = createCompletePrisma({ enrolled: true });
    const service = createService(prisma, {
      normalizePersistentAssetUrls: async (body: unknown) => body,
    });

    await service.complete('u1', completeSnapshot());

    assert.equal(prisma.calls.sceneUpdated, 1);
    assert.equal(prisma.calls.sceneUpserted, 0);
    assert.equal(prisma.calls.sceneCreated, 0);
  });
});

