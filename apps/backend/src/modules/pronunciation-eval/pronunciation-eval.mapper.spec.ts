import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import { mapTencentSoeResult, parseTencentSoeResult } from './tencent-soe.mapper';
import { buildTencentSoeUrl, evalModeForText } from './tencent-soe.signature';
import { wavDurationSeconds } from './pronunciation-eval.service';

describe('Tencent SOE mapping', () => {
  it('maps sentence score, omitted words, and millisecond timings', () => {
    const mapped = mapTencentSoeResult({
      SuggestedScore: 81.4,
      PronAccuracy: 84,
      Words: [
        { Word: 'the', ReferenceWord: 'The_0', PronAccuracy: 92, MemBeginTime: 0, MemEndTime: 200, MatchTag: 0 },
        { Word: '*', PronAccuracy: 10, MemBeginTime: 200, MemEndTime: 260, MatchTag: 1 },
        { Word: 'train', ReferenceWord: 'train_1', PronAccuracy: 55, MemBeginTime: 200, MemEndTime: 500, MatchTag: 0 },
        { Word: 'is', ReferenceWord: 'is_2', PronAccuracy: -1, MemBeginTime: 0, MemEndTime: 0, MatchTag: 2 },
        { Word: 'late', ReferenceWord: 'late_3', PronAccuracy: 88, MemBeginTime: 700, MemEndTime: 1000, MatchTag: 0 },
      ],
    });

    assert.equal(Number(mapped.prob.toFixed(3)), 0.814);
    assert.deepEqual(mapped.words.map((word) => word.text), ['The', 'train', 'is', 'late']);
    assert.equal(mapped.words[2].omitted, true);
    assert.equal(mapped.words[2].prob, 0);
    assert.equal(mapped.words[1].start, 0.2);
    assert.equal(mapped.words[3].end, 1);
  });

  it('parses string payloads from websocket messages', () => {
    const parsed = parseTencentSoeResult('{"SuggestedScore":90,"Words":[]}');
    assert.equal(parsed?.SuggestedScore, 90);
  });
});

describe('Tencent SOE request helpers', () => {
  it('uses sentence mode up to 30 words and paragraph mode after that', () => {
    assert.equal(evalModeForText('The train is late.'), 1);
    assert.equal(evalModeForText(Array.from({ length: 31 }, (_, index) => `w${index}`).join(' ')), 2);
  });

  it('signs the websocket url without leaking the secret key', () => {
    const url = buildTencentSoeUrl({
      appId: '1250000000',
      secretId: 'AKIDexample',
      secretKey: 'secret-example',
      voiceId: 'voice-1',
      refText: 'thank you',
      evalMode: 1,
      scoreCoeff: 3,
      timestamp: 1722321759,
      expired: 1722408159,
      nonce: 42261112,
    });

    assert.match(url, /^wss:\/\/soe\.cloud\.tencent\.com\/soe\/api\/1250000000\?/);
    assert.match(url, /rec_mode=1/);
    assert.match(url, /ref_text=thank%20you/);
    assert.match(url, /signature=/);
    assert.equal(url.includes('secret-example'), false);
  });
});

describe('wav duration', () => {
  it('reads duration from a 16k mono wav header', () => {
    const wav = Buffer.alloc(44 + 16000 * 2);
    wav.write('RIFF', 0);
    wav.writeUInt32LE(16000, 24);
    wav.writeUInt16LE(1, 22);
    wav.writeUInt16LE(16, 34);
    assert.equal(wavDurationSeconds(wav), 1);
  });
});
