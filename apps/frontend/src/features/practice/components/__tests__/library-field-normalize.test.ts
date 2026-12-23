import { expect, it, vi } from 'vitest'
import {
  alignDefinitionEn,
  alignDifficulty,
  alignExamples,
  alignPhonetic,
  alignTextMeaning,
  alignVocabularyMeaning,
} from '../../../../../../backend/src/modules/admin-tasks/jobs/library-field-normalize'
import {
  definitionNeedsWork,
  dictionaryNeedsWork,
  difficultyNeedsWork,
  examplesNeedWork,
  meaningNeedsWork,
  pronunciationNeedsWork,
  vocabularyMatchesScreen,
} from '../../../../../../backend/src/modules/admin-tasks/jobs/library-field-rules'

const batchSource = new URL('../../../../../../backend/src/modules/admin-tasks/jobs/library-field-batch.service.ts', import.meta.url).href
const { LibraryFieldBatchService } = await import(/* @vite-ignore */ batchSource)

it('aligns vocabulary meaning separators and POS labels without inventing a missing prefix', () => {
  expect(alignVocabularyMeaning('noun.苹果;苹果树/verb.结果实')).toBe('n. 苹果；苹果树 / v. 结果实')
  expect(alignVocabularyMeaning('other. 短语')).toBe('phr. 短语')
  expect(alignVocabularyMeaning('n. 苹果；苹果树 / v. 结果实')).toBe('n. 苹果；苹果树 / v. 结果实')
  expect(alignVocabularyMeaning('苹果')).toBe('苹果')
  expect(meaningNeedsWork('noun.苹果', 'normalize', 'vocabulary')).toBe(true)
  expect(meaningNeedsWork('n. 苹果', 'normalize', 'vocabulary')).toBe(false)
  expect(meaningNeedsWork('苹果', 'normalize', 'vocabulary')).toBe(false)
})

it('aligns chunk meaning separators and bilingual definitions locally', () => {
  expect(alignTextMeaning('振作起来; 别灰心')).toBe('振作起来；别灰心')
  expect(meaningNeedsWork('振作起来; 别灰心', 'normalize', 'text')).toBe(true)
  expect(alignDefinitionEn('verb: get; receive （得到）')).toBe('v.: get; receive  [得到]')
  expect(definitionNeedsWork('v.: get; receive  [得到]', 'normalize')).toBe(false)
  expect(definitionNeedsWork('verb: get （得到）', 'normalize')).toBe(true)
})

it('aligns example spacing, phonetic IPA and difficulty labels', () => {
  expect(alignExamples([{ en: '  Take   a test. ', zh: ' 参加考试。 ', level: 'B1' }])).toEqual([
    { en: 'Take a test.', zh: '参加考试。', level: 'intermediate' },
  ])
  expect(examplesNeedWork([{ en: 'Take a test.', zh: '参加考试。', level: 'intermediate' }], 'normalize')).toBe(false)
  expect(examplesNeedWork([{ en: ' Take a test. ', zh: '参加考试。', level: 'intermediate' }], 'normalize')).toBe(true)
  expect(alignPhonetic('test')).toBe('/test/')
  expect(pronunciationNeedsWork({ phoneticUs: 'test', phoneticUk: '/test/', audioUsUrl: 'us.mp3', audioUkUrl: 'uk.mp3' }, null, 'normalize')).toBe(true)
  expect(pronunciationNeedsWork({ phoneticUs: '/test/', phoneticUk: '/test/', audioUsUrl: '', audioUkUrl: 'uk.mp3' }, null, 'normalize')).toBe(true)
  expect(pronunciationNeedsWork({ phoneticUs: '', phoneticUk: '/test/', audioUsUrl: 'us.mp3', audioUkUrl: 'uk.mp3' }, null, 'normalize')).toBe(true)
  expect(pronunciationNeedsWork({ phoneticUs: '/test/', phoneticUk: '/test/', audioUsUrl: 'us.mp3', audioUkUrl: 'uk.mp3' }, null, 'normalize')).toBe(false)
  expect(alignDifficulty('l2')).toBe('L2')
  expect(difficultyNeedsWork('L2', 'normalize')).toBe(false)
  expect(difficultyNeedsWork('2', 'normalize')).toBe(true)
})

it('lets normalize screening match any selected field that can be locally tidied', () => {
  expect(vocabularyMatchesScreen({
    meaning: 'n. 苹果',
    description: '',
    examples: [{ en: 'I ate an apple.', zh: '我吃了一个苹果。', level: 'basic' }],
    definitionEn: 'n.: apple  [苹果]',
    phoneticUs: '/ˈæpl/',
    phoneticUk: '/ˈæpl/',
    audioUsUrl: 'us.mp3',
    audioUkUrl: 'uk.mp3',
    difficulty: 'L1',
  }, 'normalize', ['meaning', 'examples', 'definition', 'pronunciation', 'difficulty'])).toBe(false)

  expect(vocabularyMatchesScreen({
    meaning: 'noun. 苹果',
    description: '',
    examples: [],
    definitionEn: '',
    difficulty: 'L1',
  }, 'normalize', ['meaning'])).toBe(true)
})

it('normalizes selected vocabulary fields locally and does not call AI', async () => {
  const row = {
    id: 'id',
    word: 'apple',
    meaning: 'noun. 苹果',
    description: '',
    examples: [{ en: ' I ate an apple. ', zh: '我吃了一个苹果。', level: 'A2' }],
    definitionEn: 'noun: apple （苹果）',
    phoneticUs: 'ˈæpl',
    phoneticUk: '/ˈæpl/',
    audioUsUrl: 'us.mp3',
    audioUkUrl: '',
    difficulty: 'l1',
  }
  const update = vi.fn(async () => row)
  const ai = { regenerateLearningFields: vi.fn(), enrichVocabulary: vi.fn(), enrichChunk: vi.fn(), enrichPattern: vi.fn() }
  const service = new LibraryFieldBatchService(
    {
      vocabulary: { findMany: async () => [row], update },
      dictionaryEntry: { findMany: async () => [{ word: 'apple', pronunciations: [{ type: 'uk', ipa: '/ˈæpl/', audioUrl: 'uk.mp3', isPreferred: true }] }] },
    } as any,
    { isCanceled: async () => false } as any,
    ai as any,
    { prepareVocabularyDictionary: vi.fn() } as any,
  )
  const result = await service['processVocabularies'](
    'task',
    ['id'],
    'normalize',
    new Set(['meaning', 'examples', 'definition', 'pronunciation', 'difficulty']),
    {},
    [],
    true,
  )
  expect(result.updated).toBe(1)
  expect(ai.enrichVocabulary).not.toHaveBeenCalled()
  expect(update).toHaveBeenCalledWith({
    where: { id: 'id' },
    data: {
      meaning: 'n. 苹果',
      examples: [{ en: 'I ate an apple.', zh: '我吃了一个苹果。', level: 'basic' }],
      definitionEn: 'n.: apple  [苹果]',
      phoneticUs: '/ˈæpl/',
      audioUkUrl: 'uk.mp3',
      difficulty: 'L1',
    },
  })
})

it('screens corpus words that are missing from the dictionary', () => {
  expect(dictionaryNeedsWork(false, 'fill')).toBe(true)
  expect(dictionaryNeedsWork(true, 'fill')).toBe(false)
  expect(dictionaryNeedsWork(false, 'normalize')).toBe(true)
  expect(dictionaryNeedsWork(true, 'regenerate')).toBe(true)
  expect(vocabularyMatchesScreen({
    meaning: 'n. 苹果',
    description: '',
    examples: [],
    definitionEn: '',
    difficulty: 'L1',
  }, 'fill', ['dictionary'], undefined, false)).toBe(true)
  expect(vocabularyMatchesScreen({
    meaning: 'n. 苹果',
    description: '',
    examples: [],
    definitionEn: '',
    difficulty: 'L1',
  }, 'fill', ['dictionary'], undefined, true)).toBe(false)
})

it('creates and binds a missing dictionary entry when filling the dictionary field', async () => {
  const row = {
    id: 'id',
    word: 'apple',
    meaning: 'n. 苹果',
    description: '',
    examples: [],
    definitionEn: '',
    phoneticUs: '',
    phoneticUk: '',
    audioUsUrl: '',
    audioUkUrl: '',
    difficulty: 'L1',
  }
  const prepareVocabularyDictionary = vi.fn(async () => 'updated' as const)
  const service = new LibraryFieldBatchService(
    {
      vocabulary: {
        findMany: async () => [row],
        findUnique: async () => row,
        update: vi.fn(async () => row),
      },
      dictionaryEntry: { findMany: async () => [] },
    } as any,
    { isCanceled: async () => false } as any,
    { regenerateLearningFields: vi.fn(), enrichVocabulary: vi.fn() } as any,
    { prepareVocabularyDictionary } as any,
  )
  const result = await service['processVocabularies'](
    'task',
    ['id'],
    'fill',
    new Set(['dictionary']),
    {},
    [],
    true,
  )
  expect(result.updated).toBe(1)
  expect(prepareVocabularyDictionary).toHaveBeenCalledWith('id', {}, { fillOnly: true, refresh: false })
})
