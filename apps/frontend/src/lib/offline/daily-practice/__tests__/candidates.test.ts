import { describe, expect, it } from 'vitest'
import {
  buildPracticeIndexRows,
  buildWarmupPracticeItemIds,
  describePracticeCandidate,
  enumeratePracticeCandidates,
  entryToRef,
  locatePracticePrompt,
  refToEntry,
  resolveTopicPipeline,
} from '../candidates'
import { legacyBuildCandidates } from './legacy-build-candidates'
import { sampleUnit } from './fixtures'

function enumerateUnit(unit: any) {
  return unit.trainingTopics.flatMap((topic: any) => enumeratePracticeCandidates(unit.id, topic))
}

describe('practice candidate enumerator', () => {
  it('produces exactly the same itemIds, order and display fields as the legacy buildCandidates', () => {
    const unit = sampleUnit()
    const legacy = legacyBuildCandidates(unit)
    const next = enumerateUnit(unit)

    expect(legacy.length).toBeGreaterThan(8)
    expect(next.map((source: any) => source.ref.itemId)).toEqual(legacy.map((candidate) => candidate.itemId))
    next.forEach((source: any, index: number) => {
      const old = legacy[index]
      const display = describePracticeCandidate(source)
      expect(source.ref.type).toBe(old.type)
      expect(source.ref.topicId).toBe(old.topicId)
      expect(source.ref.promptIndex).toBe(old.promptIndex)
      expect(source.ref.patternIndex).toBe(old.patternIndex)
      expect(display).toEqual({ label: old.label, displayLabel: old.displayLabel, headerContent: old.headerContent })
      expect(source.prompt).toEqual(old.prompt)
    })
  })

  it('buildWarmupPracticeItemIds now follows runtime semantics (answer fill, no legacy metadata.pipeline)', () => {
    const unit = sampleUnit()
    const ids = buildWarmupPracticeItemIds(unit.id, unit.trainingTopics)
    expect(ids).toEqual(legacyBuildCandidates(unit).map((candidate) => candidate.itemId))

    const legacyShape = { id: 't', metadata: { pipeline: [{ type: 'pattern_drill', items: [{ id: 'x' }] }] } }
    expect(buildWarmupPracticeItemIds('p', [legacyShape])).toEqual([])
    expect(resolveTopicPipeline({ outputTraining: { enabled: false, pipeline: [{}] } })).toEqual([])
    expect(resolveTopicPipeline(undefined)).toEqual([])
  })

  it('tolerates malformed pipelines without throwing', () => {
    expect(enumeratePracticeCandidates('p', { id: 't', metadata: { outputTraining: { pipeline: 'oops' } } })).toEqual([])
    expect(enumeratePracticeCandidates('p', {
      id: 't',
      metadata: { outputTraining: { pipeline: [null, { type: 'pattern_drill', items: null }, { type: 'vocab_sentence_building', patterns: [null] }] } },
    })).toEqual([])
  })

  it('locatePracticePrompt resolves every ref back to the same item and prompt', () => {
    const unit = sampleUnit()
    for (const topic of unit.trainingTopics) {
      for (const source of enumeratePracticeCandidates(unit.id, topic)) {
        const located = locatePracticePrompt(unit.id, topic.metadata, source.ref)
        expect(located).not.toBeNull()
        expect(located!.item).toBe(source.item)
        expect(located!.prompt).toEqual(source.prompt)
        expect(describePracticeCandidate(located!)).toEqual(describePracticeCandidate(source))
      }
    }
  })

  it('locatePracticePrompt rejects a ref whose content was rewritten (stale index)', () => {
    const unit = sampleUnit()
    const topic = unit.trainingTopics[0]
    const [first] = enumeratePracticeCandidates(unit.id, topic)
    const rewritten = JSON.parse(JSON.stringify(topic.metadata))
    rewritten.outputTraining.pipeline[0].items[0] = { id: 'p1', zh: '改写后的内容' }
    // id 来自 prompt.id，内容改了但 id 不变时仍然是同一道题
    expect(locatePracticePrompt(unit.id, rewritten, first.ref)).not.toBeNull()
    rewritten.outputTraining.pipeline[0].items[0] = { id: 'other', zh: '换成别的题' }
    expect(locatePracticePrompt(unit.id, rewritten, first.ref)).toBeNull()
    rewritten.outputTraining.pipeline.length = 0
    expect(locatePracticePrompt(unit.id, rewritten, first.ref)).toBeNull()
    expect(locatePracticePrompt(unit.id, { outputTraining: { enabled: false, pipeline: topic.metadata.outputTraining.pipeline } }, first.ref)).toBeNull()
  })

  it('index rows round-trip through entry tuples', () => {
    const unit = sampleUnit()
    const { rows, itemIds } = buildPracticeIndexRows(unit.id, unit.trainingTopics.map((topic: any, index: number) => ({
      id: topic.id, metadata: topic.metadata, sortOrder: index, title: topic.title,
    })), 'T0')
    const meta = rows.find((row) => row.rowKind === 'practice_index_meta')!
    expect(meta).toMatchObject({ builtAt: 'T0', topicCount: unit.trainingTopics.length, itemCount: itemIds.length })
    expect(rows.filter((row) => row.rowKind === 'practice_index')).toHaveLength(unit.trainingTopics.length)

    const refs = rows.filter((row) => row.rowKind === 'practice_index')
      .flatMap((row) => (row.entries as any[]).map((entry) => entryToRef(unit.id, row.topicId, entry)))
    const direct = enumerateUnit(unit).map((source: any) => source.ref)
    expect(refs).toEqual(direct)
    expect(refs.map((ref) => refToEntry(ref))).toEqual(direct.map((ref: any) => refToEntry(ref)))
    expect(JSON.stringify(rows)).not.toContain('很高兴见到你')
  })
})
