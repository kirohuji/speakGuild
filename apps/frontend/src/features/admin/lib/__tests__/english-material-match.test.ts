import { describe, expect, it } from 'vitest'
import { countInflectedWordMatches, englishTextUsesPhrase, englishWordsMatch } from '../english-material-match'

describe('english material match', () => {
  it('treats irregular past forms as the same vocabulary item', () => {
    expect(englishWordsMatch('bought', 'buy')).toBe(true)
    expect(englishWordsMatch('built', 'build')).toBe(true)
    expect(englishWordsMatch('caught', 'catch')).toBe(true)
    expect(countInflectedWordMatches('I bought a ticket yesterday.', 'buy')).toBe(1)
    expect(englishTextUsesPhrase('I got to work at nine.', 'get to work')).toBe(true)
    expect(englishWordsMatch('us', 'use')).toBe(false)
  })
})
