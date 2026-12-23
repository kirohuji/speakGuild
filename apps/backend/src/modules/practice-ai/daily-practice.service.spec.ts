import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import { DailyPracticeService } from './daily-practice.service';

function createService(prisma: any, files: any = {}, operationLog: any = { record: () => undefined }) {
  return new DailyPracticeService(prisma, files, operationLog);
}

function completeSnapshot(packId = 'pack-a', extras: Record<string, unknown> = {}) {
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
    ...extras,
  };
}

function createCompletePrisma({
  enrolled,
  attempts,
}: {
  enrolled: boolean;
  attempts?: any[];
}) {
  const storedAttempts = attempts ?? [{
    packId: 'pack-a',
    topicId: 'topic-1',
    type: 'vocab',
    score: 'ok',
    scoreRank: 2,
    practicedAt: new Date('2026-12-19T10:00:00.000Z'),
  }];
  const warmupRecords = new Map<string, any>();
  const warmupKey = (userId: string, clientRunId: string) => `${userId}:${clientRunId}`;
  const calls = {
    runCreated: 0,
    progressUpserted: 0,
    sceneUpdated: 0,
    sceneUpserted: 0,
    sceneCreated: 0,
    lastProgress: null as any,
    lastWarmup: null as any,
    warmupRecords,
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
      practiceWarmupRecord: {
        findUnique: async ({ where }: any) => {
          const compound = where.userId_clientRunId;
          if (!compound?.userId || !compound?.clientRunId) return null;
          return warmupRecords.get(warmupKey(compound.userId, compound.clientRunId)) ?? null;
        },
        create: async ({ data }: any) => {
          const record = { id: `warmup-${warmupRecords.size + 1}`, ...data };
          warmupRecords.set(warmupKey(data.userId, data.clientRunId), record);
          calls.lastWarmup = record;
          return record;
        },
        update: async ({ where, data }: any) => {
          const previous = [...warmupRecords.values()].find((record) => record.id === where.id);
          const record = { ...previous, ...data, userId: previous.userId };
          warmupRecords.set(warmupKey(record.userId, record.clientRunId), record);
          calls.lastWarmup = record;
          return record;
        },
      },
    }),
    userDailyPracticeAttempt: {
      create: async () => ({}),
      findMany: async () => storedAttempts,
    },
    userWarmupItemProgress: {
      upsert: async ({ create }: any) => {
        calls.progressUpserted += 1;
        calls.lastProgress = create;
        return { itemId: create.itemId, ...create };
      },
      findMany: async () => [{ itemId: 'item-1', packId: 'pack-a', ...(calls.lastProgress ?? { bestScoreRank: 2 }) }],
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

describe('DailyPracticeService rebuildItemProgress', () => {
  it('rebuilds a failed review into learning with lapseCount and next due date', async () => {
    const prisma = createCompletePrisma({
      enrolled: true,
      attempts: [{
        packId: 'pack-a',
        topicId: 'topic-1',
        type: 'vocab',
        score: 'miss',
        scoreRank: 0,
        practicedAt: new Date('2026-12-19T12:00:00.000Z'),
      }],
    });
    const service = createService(prisma, {
      normalizePersistentAssetUrls: async (body: unknown) => body,
    });

    await service.complete('u1', completeSnapshot('pack-a', {
      attempts: [{
        clientAttemptId: 'attempt-miss',
        itemId: 'item-1',
        packId: 'pack-a',
        topicId: 'topic-1',
        type: 'vocab',
        score: 'miss',
        practicedAt: '2026-12-19T12:00:00.000Z',
      }],
    }));

    assert.equal(prisma.calls.lastProgress.lapseCount, 1);
    assert.equal(prisma.calls.lastProgress.reviewCount, 0);
    assert.equal(prisma.calls.lastProgress.intervalDays, 1);
    assert.equal(prisma.calls.lastProgress.status, 'learning');
    assert.equal(prisma.calls.lastProgress.lastScore, 'miss');
    assert.equal(new Date(prisma.calls.lastProgress.dueDate).toISOString().slice(0, 10), '2026-12-20');
  });

  it('keeps a completed warmup answer when a later snapshot only contains a draft', async () => {
    const prisma = createCompletePrisma({ enrolled: true });
    const files = {
      normalizePersistentAssetUrls: async (body: unknown) => body,
      syncPersistentAssetReferences: async () => undefined,
    };
    const service = createService(prisma, files);
    const completed = {
      stepId: 'item-1',
      userAnswer: '{"0":"user-recording://a","1":"user-recording://b"}',
      passed: true,
      draft: false,
      practiceCount: 1,
      score: 'strong',
    };
    const draft = {
      stepId: 'item-1',
      userAnswer: '{"0":"user-recording://a"}',
      passed: false,
      draft: true,
    };

    await service.complete('u1', completeSnapshot('pack-a', {
      warmupRecord: { topicId: 'topic-1', items: [completed], packId: 'pack-a' },
    }));
    await service.complete('u1', completeSnapshot('pack-a', {
      warmupRecord: { topicId: 'topic-1', items: [draft], packId: 'pack-a' },
    }));

    assert.equal(prisma.calls.lastWarmup.items[0].passed, true);
    assert.equal(prisma.calls.lastWarmup.items[0].draft, false);
    assert.equal(prisma.calls.lastWarmup.items[0].userAnswer, completed.userAnswer);
  });

  it('does not let another user steal a warmup record that shares the same guided clientRunId', async () => {
    const prisma = createCompletePrisma({ enrolled: true });
    const files = {
      normalizePersistentAssetUrls: async (body: unknown) => body,
      syncPersistentAssetReferences: async () => undefined,
    };
    const service = createService(prisma, files);
    const guidedRunId = 'guided:topic-1:2026-12-23';
    const yannerItem = {
      stepId: 'item-1',
      userAnswer: 'Nice to meet you, John.',
      passed: true,
      draft: false,
      practiceCount: 1,
      score: 'strong',
    };
    const dadaItem = {
      stepId: 'item-2',
      userAnswer: 'Good morning.',
      passed: true,
      draft: false,
      practiceCount: 1,
      score: 'ok',
    };

    await service.complete('yanner', completeSnapshot('pack-a', {
      run: {
        clientRunId: guidedRunId,
        date: '2026-12-23',
        scope: 'single',
        packIds: ['pack-a'],
        scheduledItemIds: ['item-1'],
        completedItemIds: ['item-1'],
      },
      warmupRecord: { topicId: 'topic-1', items: [yannerItem], packId: 'pack-a' },
    }));
    await service.complete('dada', completeSnapshot('pack-a', {
      run: {
        clientRunId: guidedRunId,
        date: '2026-12-23',
        scope: 'single',
        packIds: ['pack-a'],
        scheduledItemIds: ['item-2'],
        completedItemIds: ['item-2'],
      },
      warmupRecord: { topicId: 'topic-1', items: [dadaItem], packId: 'pack-a' },
    }));

    const yannerRecord = prisma.calls.warmupRecords.get(`yanner:${guidedRunId}`);
    const dadaRecord = prisma.calls.warmupRecords.get(`dada:${guidedRunId}`);
    assert.equal(prisma.calls.warmupRecords.size, 2);
    assert.equal(yannerRecord.userId, 'yanner');
    assert.equal(dadaRecord.userId, 'dada');
    assert.deepEqual(yannerRecord.items.map((item: any) => item.stepId), ['item-1']);
    assert.deepEqual(dadaRecord.items.map((item: any) => item.stepId), ['item-2']);
    assert.equal(yannerRecord.items[0].userAnswer, yannerItem.userAnswer);
  });
});
