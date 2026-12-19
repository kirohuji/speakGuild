import { createHmac, randomInt } from 'node:crypto';

export type TencentSoeSignInput = {
  appId: string;
  secretId: string;
  secretKey: string;
  voiceId: string;
  refText: string;
  evalMode: number;
  scoreCoeff: number;
  timestamp?: number;
  expired?: number;
  nonce?: number;
};

export function countEvalWords(text: string): number {
  return text
    .trim()
    .split(/\s+/)
    .filter(Boolean).length;
}

export function evalModeForText(text: string): number {
  const words = countEvalWords(text);
  if (words <= 30) return 1;
  return 2;
}

export function buildTencentSoeUrl(input: TencentSoeSignInput): string {
  const timestamp = input.timestamp ?? Math.floor(Date.now() / 1000);
  const expired = input.expired ?? timestamp + 24 * 60 * 60;
  const nonce = input.nonce ?? randomInt(1, 1_000_000_000);
  const params: Record<string, string> = {
    eval_mode: String(input.evalMode),
    expired: String(expired),
    nonce: String(nonce),
    rec_mode: '1',
    ref_text: input.refText,
    score_coeff: String(input.scoreCoeff),
    secretid: input.secretId,
    server_engine_type: '16k_en',
    timestamp: String(timestamp),
    voice_format: '1',
    voice_id: input.voiceId,
  };

  const sortedKeys = Object.keys(params).sort();
  const unsignedQuery = sortedKeys.map((key) => `${key}=${params[key]}`).join('&');
  const signOrigin = `soe.cloud.tencent.com/soe/api/${input.appId}?${unsignedQuery}`;
  const signature = createHmac('sha1', input.secretKey).update(signOrigin).digest('base64');
  const encodedQuery = sortedKeys
    .map((key) => `${encodeURIComponent(key)}=${encodeURIComponent(params[key])}`)
    .join('&');

  return `wss://soe.cloud.tencent.com/soe/api/${input.appId}?${encodedQuery}&signature=${encodeURIComponent(signature)}`;
}
