/**
 * 大包性能对比（旧：整包枚举 + O(话题×题) 统计；新：持久化索引 + 按需物化 + 单次遍历统计）。
 *
 * 默认跳过；手动运行：
 *   PowerShell:  $env:BENCH='1'; pnpm vitest run src/lib/offline/daily-practice/__tests__/plan-bench.test.ts
 * 会在控制台打印耗时与保留内存（堆差值，强制 GC 后测量）。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import v8 from 'node:v8'
import vm from 'node:vm'
import { describe, expect, it, vi } from 'vitest'
import { createFakeDb } from './fake-db'
import { legacyBuildCandidates } from './legacy-build-candidates'

const state = vi.hoisted(() => ({ db: null as any }))
vi.mock('../../unified-storage', () => ({
  localDb: new Proxy({}, { get: (_target, key) => state.db[key as string] }),
}))
vi.mock('../../learning-content.repository', () => ({ learningContentRepository: {} }))
vi.mock('../../learning.repository', () => ({ learningRepository: {} }))
vi.mock('../../learning-pack.service', () => ({ learningPackService: {} }))

import { writePackProjection } from '../../learning-pack-read-model'
import { materializeSteps } from '../materialize'
import { getPracticeIndex, resetPracticeIndexCache } from '../practice-index'
import { loadPracticeContext } from '../schedule'
import { buildTopicStats } from '../stats'

const TOPICS = 80
const ITEMS_PER_DRILL = 14

function bigTopics() {
  return Array.from({ length: TOPICS }, (_, t) => ({
    id: `t${t}`,
    title: `话题 ${t}`,
    difficulty: 'A2',
    suggestedDurationSec: 300,
    metadata: {
      outputTraining: {
        enabled: true,
        pipeline: [
          {
            id: `cs-${t}`, type: 'chunk_substitution', chunk: `chunk ${t}`,
            items: Array.from({ length: ITEMS_PER_DRILL }, (_, i) => ({ id: `cs-${t}-${i}`, zh: `替换练习 ${t}-${i}`, answer: `answer ${t} ${i} with a fairly long sentence` })),
          },
          { id: `vd-${t}`, type: 'vocab_drill', vocabs: Array.from({ length: ITEMS_PER_DRILL }, (_, i) => ({ vocabId: `v${t}-${i}`, zh: `词 ${i}`, targetWords: [`word${i}`] })) },
          {
            id: `vsb-${t}`, type: 'vocab_sentence_building', vocabWord: `w${t}`,
            patterns: Array.from({ length: 4 }, (_, p) => ({
              id: `pat-${t}-${p}`, chunk: `pattern ${p}`, answer: `pattern answer ${p}`,
              items: Array.from({ length: 4 }, (_, i) => ({ id: `vsb-${t}-${p}-${i}`, zh: `造句 ${i}`, answer: `Built sentence ${t} ${p} ${i}.` })),
            })),
          },
          { id: `pd-${t}`, type: 'pattern_drill', pattern: 'I would like to ...', items: Array.from({ length: ITEMS_PER_DRILL }, (_, i) => ({ id: `pd-${t}-${i}`, zh: `句型 ${i}` })) },
        ],
      },
    },
  }))
}

function forceGc() {
  v8.setFlagsFromString('--expose-gc')
  const gc = vm.runInNewContext('gc') as () => void
  gc()
  gc()
}

function heapMB() {
  forceGc()
  return process.memoryUsage().heapUsed / 1024 / 1024
}

function time<T>(fn: () => T, runs = 5): { ms: number; value: T } {
  let best = Infinity
  let value!: T
  for (let i = 0; i < runs; i += 1) {
    const start = performance.now()
    value = fn()
    best = Math.min(best, performance.now() - start)
  }
  return { ms: best, value }
}

async function timeAsync<T>(fn: () => Promise<T>, runs = 5): Promise<{ ms: number; value: T }> {
  let best = Infinity
  let value!: T
  for (let i = 0; i < runs; i += 1) {
    const start = performance.now()
    value = await fn()
    best = Math.min(best, performance.now() - start)
  }
  return { ms: best, value }
}

describe.skipIf(!process.env.BENCH)('today plan: legacy vs persisted index (large pack)', () => {
  it('prints timings and retained memory', async () => {
    state.db = createFakeDb()
    resetPracticeIndexCache()
    const topics = bigTopics()
    const unit = { id: 'big', title: '大包', trainingTopics: topics }
    await writePackProjection(
      { id: 'big', title: '大包', contentMode: 'practice' },
      topics.map((topic) => ({ topic, vocabularies: [], activeChunks: [], sentencePatterns: [] })),
    )
    const pack = { id: 'big', title: '大包' }

    // ── 旧：每次进入都要整包枚举 + 逐话题 filter 统计，候选题（含题目内容）整体常驻 ──
    const legacyBefore = heapMB()
    let legacy: any = time(() => {
      const candidates = legacyBuildCandidates(unit)
      const stats = topics.map((topic) => {
        const own = candidates.filter((candidate) => candidate.topicId === topic.id)
        return { topicId: topic.id, total: own.length }
      })
      return { candidates, stats }
    })
    const legacyRetainedMB = heapMB() - legacyBefore
    const total = legacy.value.candidates.length
    const legacyMs = legacy.ms
    legacy = null // 释放旧结构，避免干扰下面对新结构常驻内存的测量
    expect(total).toBeGreaterThan(4000)

    // ── 新：索引冷启动（读行）、热命中（内存）、物化 20 题、单次遍历统计 ──
    resetPracticeIndexCache()
    const newBefore = heapMB()
    const index = (await getPracticeIndex('big'))!
    const newRetainedMB = heapMB() - newBefore
    const cold = await timeAsync(async () => {
      resetPracticeIndexCache()
      return getPracticeIndex('big')
    })
    await getPracticeIndex('big')
    const warm = await timeAsync(() => getPracticeIndex('big'), 50)
    const context = await loadPracticeContext('single', [pack])
    const scheduled = context.refs.slice(0, 20).map((ref) => ({ ref, progress: { itemId: ref.itemId } as any, status: 'new' as const }))
    const materialized = await timeAsync(() => materializeSteps(context, scheduled))
    const stats = time(() => buildTopicStats(context, new Map(), materialized.value.steps, '2026-12-14'))

    expect(index.itemCount).toBe(total)
    expect(stats.value).toHaveLength(TOPICS)

    const row = (name: string, ms: number, note = '') => `${name} | ${ms.toFixed(2)} ms | ${note}`
    const report = ['', ...[
      row('旧：整包枚举 + 话题统计（每次进入/每次答题）', legacyMs, `${total} 道题，常驻 ≈ ${legacyRetainedMB.toFixed(1)} MB`),
      row('新：索引冷读取（App 启动后首次）', cold.ms, `常驻 ≈ ${newRetainedMB.toFixed(1)} MB（仅坐标）`),
      row('新：索引热命中', warm.ms, '内存直接返回'),
      row('新：物化 20 道已排程题', materialized.ms, `读取 ≤ ${new Set(scheduled.map((s) => s.ref.topicId)).size} 行 pipeline`),
      row('新：话题统计（单次遍历）', stats.ms),
    ]].join('\n')
    // vitest 可能吞掉 console 输出，同时写文件便于查看
    const out = path.join(os.tmpdir(), 'today-plan-bench.txt')
    fs.writeFileSync(out, report, 'utf8')
    console.log(report, `\n(已写入 ${out})`)
  })
})
