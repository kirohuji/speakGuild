import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { TencentSoeClient } from './tencent-soe.client';

function loadBackendEnv() {
  const envPath = resolve(process.cwd(), '.env');
  if (!existsSync(envPath)) return;
  for (const line of readFileSync(envPath, 'utf8').split('\n')) {
    const match = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (!match || process.env[match[1]]) continue;
    process.env[match[1]] = match[2].replace(/\s+#.*$/, '').trim();
  }
}

describe('Tencent SOE live API', () => {
  it('scores a short English wav against the reference sentence', async (t) => {
    loadBackendEnv();
    const wavPath = process.env.SOE_LIVE_WAV?.trim() || '/tmp/soe-thankyou.wav';
    const client = new TencentSoeClient();
    if (!client.isConfigured() || !existsSync(wavPath)) {
      t.skip('SOE credentials or live wav are missing');
      return;
    }

    const result = await client.evaluateWav(readFileSync(wavPath), 'thank you');
    assert.equal(typeof result.prob, 'number');
    assert.ok(result.prob >= 0 && result.prob <= 1);
    assert.ok(result.words.length >= 1);
    assert.ok(result.words.every((word) => typeof word.text === 'string' && word.text.length > 0));
  });
});
