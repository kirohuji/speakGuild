import instance from './request'
import type { PronunciationScoreResult } from './local-pronunciation/score-recording'

export async function scorePronunciationWithCloud(
  audioBlob: Blob,
  refText: string,
  filename = 'recording.webm',
): Promise<PronunciationScoreResult> {
  const form = new FormData()
  form.append('audio', audioBlob, filename)
  form.append('refText', refText)
  return instance.post('/pronunciation-eval/score', form, {
    headers: { 'Content-Type': 'multipart/form-data' },
    timeout: 45_000,
  }) as Promise<PronunciationScoreResult>
}
