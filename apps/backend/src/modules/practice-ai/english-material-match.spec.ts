import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import { englishTextUsesPhrase, englishTextUsesTarget, englishWordsMatch } from './english-material-match';

describe('english material match', () => {
  it('accepts irregular past forms for dictionary targets', () => {
    assert.equal(englishWordsMatch('built', 'build'), true);
    assert.equal(englishWordsMatch('bought', 'buy'), true);
    assert.equal(englishWordsMatch('caught', 'catch'), true);
    assert.equal(englishWordsMatch('felt', 'feel'), true);
    assert.equal(englishWordsMatch('found', 'find'), true);
    assert.equal(englishWordsMatch('heard', 'hear'), true);
    assert.equal(englishWordsMatch('kept', 'keep'), true);
    assert.equal(englishWordsMatch('left', 'leave'), true);
    assert.equal(englishWordsMatch('lost', 'lose'), true);
    assert.equal(englishWordsMatch('made', 'make'), true);
    assert.equal(englishWordsMatch('met', 'meet'), true);
    assert.equal(englishWordsMatch('said', 'say'), true);
    assert.equal(englishWordsMatch('sent', 'send'), true);
    assert.equal(englishWordsMatch('slept', 'sleep'), true);
    assert.equal(englishWordsMatch('spent', 'spend'), true);
    assert.equal(englishWordsMatch('taught', 'teach'), true);
    assert.equal(englishWordsMatch('told', 'tell'), true);
    assert.equal(englishWordsMatch('thought', 'think'), true);
  });

  it('accepts regular inflections and rejects unrelated words', () => {
    assert.equal(englishWordsMatch('buys', 'buy'), true);
    assert.equal(englishWordsMatch('making', 'make'), true);
    assert.equal(englishWordsMatch('hoped', 'hope'), true);
    assert.equal(englishWordsMatch('builder', 'build'), false);
    assert.equal(englishWordsMatch('us', 'use'), false);
  });

  it('counts inflected sentences as using the target word', () => {
    assert.equal(englishTextUsesTarget('I bought some fruit yesterday.', 'buy'), true);
    assert.equal(englishTextUsesTarget('They built a new bridge.', 'build'), true);
    assert.equal(englishTextUsesTarget('She buys groceries every week.', 'buy'), true);
    assert.equal(englishTextUsesTarget('I visited the museum.', 'buy'), false);
  });

  it('keeps chunk order while allowing inflected verbs', () => {
    assert.equal(englishTextUsesPhrase('I got to work at nine.', 'get to work'), true);
    assert.equal(englishTextUsesPhrase('I got work to do.', 'get to work'), false);
    assert.equal(englishTextUsesPhrase('Please cheer up.', 'cheer up'), true);
  });
});
