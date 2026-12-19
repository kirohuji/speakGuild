import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import { NotFoundException } from '@nestjs/common';
import { AdminService } from './admin.service';

function createService(prisma: any) {
  return new AdminService(
    prisma,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
  );
}

function createPracticePrisma(records: any[], runs: any[] = []) {
  return {
    user: { findUnique: async () => ({ id: 'u1' }) },
    practiceWarmupRecord: {
      findMany: async (args: any = {}) => {
        let rows = records;
        const where = args.where ?? {};
        if (where.userId) rows = rows.filter((record) => record.userId === where.userId);
        if (where.id?.in) rows = rows.filter((record) => where.id.in.includes(record.id));
        if (!args.select) return rows;
        return rows.map((record) => {
          const selected: any = {};
          for (const key of Object.keys(args.select)) {
            if (args.select[key]) selected[key] = record[key];
          }
          return selected;
        });
      },
    },
    trainingTopic: {
      findMany: async () => ([{ id: 't1', title: '出行', sceneId: 'p1', scene: { id: 'p1', title: '日常口语' } }]),
    },
    scene: {
      findMany: async () => ([{ id: 'p1', title: '日常口语' }]),
    },
    userDailyPracticeRun: {
      findMany: async () => runs,
    },
  };
}

describe('AdminService.getUserPracticeRecords', () => {
  it('groups synced practice records by pack and topic', async () => {
    const prisma = createPracticePrisma([
      {
        id: 'r1',
        userId: 'u1',
        topicId: 't1',
        packId: 'p1',
        score: 90,
        feedback: null,
        clientRunId: 'today_run_1',
        createdAt: new Date('2026-12-19T01:00:00.000Z'),
        updatedAt: new Date('2026-12-19T02:00:00.000Z'),
        items: [{
          stepId: 's1',
          stepType: 'sentence_decomposition',
          zh: '火车晚点',
          answer: 'The train is late.',
          userAnswer: JSON.stringify({ 0: 'asset://a1' }),
          passed: true,
          correction: JSON.stringify([{ level: 1, en: 'The train is late.' }]),
          levelAudios: { 0: 'asset://a1' },
        }],
      },
    ], [{ clientRunId: 'today_run_1', submissionStatus: 'synced', date: new Date('2026-12-19'), mode: 'practice', stats: {} }]);
    const result = await createService(prisma).getUserPracticeRecords('u1', { page: 1, pageSize: 20 });
    assert.equal(result.total, 1);
    assert.equal(result.groups[0].packTitle, '日常口语');
    assert.equal(result.groups[0].topics[0].topicTitle, '出行');
    assert.equal(result.list[0].sync.syncStatus, 'synced');
    assert.equal(result.list[0].source, 'today');
    assert.equal(result.list[0].runSubmissionStatus, 'synced');
    assert.equal(result.list[0].items.length, 1);
    assert.equal(result.summary.syncedRecordingCount, 1);
    assert.equal(result.summary.todayCount, 1);
    assert.equal(result.summary.topicCount, 0);
  });

  it('separates today practice records from topic knowledge-point practice', async () => {
    const prisma = createPracticePrisma([
      {
        id: 'today-1',
        userId: 'u1',
        topicId: 't1',
        packId: 'p1',
        score: 90,
        feedback: null,
        clientRunId: 'today_run_1',
        createdAt: new Date('2026-12-19T01:00:00.000Z'),
        updatedAt: new Date('2026-12-19T02:00:00.000Z'),
        items: [{ zh: '火车晚点', answer: 'The train is late.', userAnswer: 'The train is late.', passed: true }],
      },
      {
        id: 'topic-1',
        userId: 'u1',
        topicId: 't1',
        packId: 'p1',
        score: 80,
        feedback: null,
        clientRunId: 'guided:t1:2026-12-19',
        createdAt: new Date('2026-12-19T03:00:00.000Z'),
        updatedAt: new Date('2026-12-19T03:00:00.000Z'),
        items: [{ zh: '我想喝水', answer: 'I want some water.', userAnswer: 'I want some water.', passed: true }],
      },
    ], [
      { clientRunId: 'today_run_1', submissionStatus: 'synced', date: new Date('2026-12-19'), mode: 'practice', stats: {} },
      { clientRunId: 'guided:t1:2026-12-19', submissionStatus: 'synced', date: new Date('2026-12-19'), mode: 'practice', stats: { source: 'guided_warmup' } },
    ]);

    const all = await createService(prisma).getUserPracticeRecords('u1', { page: 1, pageSize: 20 });
    assert.equal(all.total, 2);
    assert.equal(all.summary.todayCount, 1);
    assert.equal(all.summary.topicCount, 1);

    const today = await createService(prisma).getUserPracticeRecords('u1', { page: 1, pageSize: 20, source: 'today' });
    assert.equal(today.total, 1);
    assert.equal(today.list[0].id, 'today-1');
    assert.equal(today.list[0].source, 'today');
    assert.equal(today.list[0].runSubmissionStatus, 'synced');

    const topic = await createService(prisma).getUserPracticeRecords('u1', { page: 1, pageSize: 20, source: 'topic' });
    assert.equal(topic.total, 1);
    assert.equal(topic.list[0].id, 'topic-1');
    assert.equal(topic.list[0].source, 'topic');
    assert.equal(topic.list[0].runSubmissionStatus, null);

    const paged = await createService(prisma).getUserPracticeRecords('u1', { page: 2, pageSize: 1 });
    assert.equal(paged.total, 2);
    assert.equal(paged.list.length, 1);
    assert.equal(paged.list[0].id, 'topic-1');
    assert.equal(paged.list[0].items.length, 1);
  });

  it('throws when the user does not exist', async () => {
    const prisma = { user: { findUnique: async () => null } };
    await assert.rejects(
      () => createService(prisma).getUserPracticeRecords('missing', {}),
      NotFoundException,
    );
  });
});
