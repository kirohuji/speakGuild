import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import { LearningService } from './learning.service';

function createService(prisma: any) {
  return new LearningService(
    prisma,
    {} as any,
    {} as any,
    { record: () => undefined } as any,
  );
}

function accessibleScenePrisma(overrides: Record<string, any> = {}) {
  const deleted: string[] = [];
  const prisma: any = {
    deleted,
    scene: {
      findUnique: async () => ({
        id: 'pack-a',
        isFree: true,
        contentMode: 'practice',
        packageType: 'practice',
      }),
    },
    user: { findUnique: async () => ({ role: 'user' }) },
    userMembership: { findUnique: async () => null },
    systemConfig: { findUnique: async () => ({ value: 'true' }) },
    userSceneProgress: {
      findUnique: async () => null,
      findMany: async () => [],
      deleteMany: async ({ where }: any) => {
        deleted.push(`userSceneProgress:${where.sceneId ?? where.userId}`);
        return { count: 1 };
      },
      upsert: async ({ create }: any) => ({ id: 'progress-1', ...create, completedPracticeCount: 0 }),
      update: async ({ data }: any) => ({
        id: 'progress-1',
        userId: 'u1',
        sceneId: 'pack-a',
        completedPracticeCount: data.completedPracticeCount,
      }),
      create: async ({ data }: any) => ({ id: 'progress-1', ...data }),
    },
    userWarmupItemProgress: {
      count: async () => 0,
      deleteMany: async ({ where }: any) => {
        deleted.push(`userWarmupItemProgress:${where.packId}`);
        return { count: 23 };
      },
    },
    userDailyPracticeAttempt: {
      deleteMany: async ({ where }: any) => {
        deleted.push(`userDailyPracticeAttempt:${where.packId}`);
        return { count: 23 };
      },
    },
    userDailyPracticeRun: {
      deleteMany: async ({ where }: any) => {
        deleted.push(`userDailyPracticeRun:${where.packIds?.has}`);
        return { count: 2 };
      },
    },
    ...overrides,
  };
  return prisma;
}

describe('LearningService quit and restart', () => {
  it('quitUnit only deletes enrollment and keeps cloud practice records', async () => {
    const prisma = accessibleScenePrisma();
    const service = createService(prisma);

    const result = await service.quitUnit('u1', 'pack-a');

    assert.deepEqual(result, { success: true });
    assert.deepEqual(prisma.deleted, ['userSceneProgress:pack-a']);
  });

  it('restartUnit still clears warmup, attempts and runs', async () => {
    const prisma = accessibleScenePrisma();
    const service = createService(prisma);

    const record = await service.restartUnit('u1', 'pack-a');

    assert.equal(record.completedPracticeCount, 0);
    assert.deepEqual(prisma.deleted, [
      'userSceneProgress:pack-a',
      'userWarmupItemProgress:pack-a',
      'userDailyPracticeAttempt:pack-a',
      'userDailyPracticeRun:pack-a',
    ]);
  });

  it('startUnit restores completedPracticeCount from remaining warmup progress', async () => {
    const prisma = accessibleScenePrisma();
    prisma.userWarmupItemProgress.count = async ({ where }: any) => {
      assert.equal(where.userId, 'u1');
      assert.equal(where.packId, 'pack-a');
      assert.deepEqual(where.bestScoreRank, { gte: 2 });
      return 23;
    };
    const service = createService(prisma);

    const record = await service.startUnit('u1', 'pack-a');

    assert.equal(record.completedPracticeCount, 23);
  });
});
