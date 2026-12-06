import { Injectable, Logger } from '@nestjs/common';
import { SttProvider } from './stt-provider';
import { SttTranscribeInput, SttTranscribeResult } from './stt.types';

function normalizeApiKey(value?: string | null): string | undefined {
  const trimmed = value?.trim();
  if (!trimmed) return undefined;
  return trimmed.replace(/^Bearer\s+/i, '').trim();
}

/**
 * MiniMax Speech-to-Text (asr-1.0).
 * Docs: https://platform.minimax.io/docs/api-reference/speech-to-text
 *
 * Word timestamps require:
 * - response_format=verbose_json
 * - timestamp_level=word
 * - stream=false
 *
 * Limits: ≤500s audio, ≤50MB, no raw PCM / webm.
 */
@Injectable()
export class MinimaxSttProvider extends SttProvider {
  readonly provider = 'minimax';
  private readonly logger = new Logger(MinimaxSttProvider.name);
  private readonly NS = 1_000_000_000;

  private buildEndpoint(baseUrl?: string | null): string {
    const raw = baseUrl?.trim()
      || process.env.MINIMAX_STT_BASE_URL?.trim()
      || process.env.MINIMAX_BASE_URL?.trim()
      || 'https://api.minimax.io';
    const trimmed = raw.replace(/\/$/, '');
    if (trimmed.endsWith('/v1/speech_to_text')) return trimmed;
    if (trimmed.endsWith('/v1/t2a_v2')) {
      return `${trimmed.slice(0, -'/v1/t2a_v2'.length)}/v1/speech_to_text`;
    }
    return `${trimmed}/v1/speech_to_text`;
  }

  private normalizeLanguage(language?: string): string | undefined {
    const raw = language?.trim();
    if (!raw) return undefined;
    const primary = raw.split(/[-_]/)[0]?.toLowerCase();
    if (!primary) return undefined;
    // MiniMax BCP-47-ish tags used by the API
    if (primary === 'zh' || primary === 'cmn') return 'zh';
    if (primary === 'yue') return 'yue';
    if (primary === 'en') return 'en';
    return primary;
  }

  async transcribe(input: SttTranscribeInput): Promise<SttTranscribeResult> {
    const apiKey = normalizeApiKey(input.minimaxApiKey) || normalizeApiKey(process.env.MINIMAX_API_KEY);
    if (!apiKey) {
      this.logger.warn('MINIMAX_API_KEY not configured, skipping MiniMax STT');
      return { text: null, wordTimestamps: null };
    }

    const ext = (input.fileName.split('.').pop() || '').toLowerCase();
    if (ext === 'webm' || (input.mimeType || '').includes('webm')) {
      this.logger.warn('MiniMax STT does not support webm; convert to mp3/wav/m4a/flac first');
      return { text: null, wordTimestamps: null };
    }

    const endpoint = this.buildEndpoint(input.minimaxBaseUrl);
    const model = input.model?.trim() || 'asr-1.0';
    const enableTimestamps = input.enableTimestamps !== false;
    const language = this.normalizeLanguage(input.language);

    try {
      const form = new FormData();
      const mime = input.mimeType || 'audio/mpeg';
      form.append('file', new Blob([new Uint8Array(input.audioBuffer)], { type: mime }), input.fileName || 'audio.mp3');
      form.append('model', model);
      form.append('response_format', enableTimestamps ? 'verbose_json' : 'json');
      form.append('stream', 'false');
      if (enableTimestamps) form.append('timestamp_level', 'word');

      const headers: Record<string, string> = {
        Authorization: `Bearer ${apiKey}`,
      };
      // language is an HTTP header for MiniMax ASR (not form field)
      if (language) headers.language = language;

      const { default: axios } = await import('axios');
      const { data } = await axios.post<any>(endpoint, form, {
        headers,
        timeout: input.timeoutMs ?? Number(process.env.MINIMAX_STT_TIMEOUT_MS ?? 600_000),
        validateStatus: (status) => status >= 200 && status < 300,
        maxBodyLength: Infinity,
        maxContentLength: Infinity,
      });

      if (data?.type === 'error' || data?.error) {
        this.logger.warn(`MiniMax STT error: ${JSON.stringify(data.error ?? data)}`);
        return { text: null, wordTimestamps: null };
      }

      const fullText = typeof data?.text === 'string' ? data.text.trim() : '';
      const segments: any[] = Array.isArray(data?.segments) ? data.segments : [];
      const wordTimestamps: SttTranscribeResult['wordTimestamps'] = [];

      // With timestamp_level=word, each segment is a word/char unit (start/end in seconds)
      for (const seg of segments) {
        const token = String(seg.text ?? seg.word ?? '').trim();
        if (!token || typeof seg.start !== 'number') continue;
        wordTimestamps!.push({
          text: token,
          start_time: Math.floor(seg.start * this.NS),
          end_time: typeof seg.end === 'number' ? Math.floor(seg.end * this.NS) : undefined,
        });
      }

      wordTimestamps.sort((a, b) => a.start_time - b.start_time);
      return {
        text: fullText || null,
        wordTimestamps: wordTimestamps.length ? wordTimestamps : null,
      };
    } catch (error: any) {
      const detail = error?.response?.data
        ? JSON.stringify(error.response.data)
        : error instanceof Error
          ? error.message
          : String(error);
      this.logger.warn(`MiniMax STT call failed: ${detail}`);
      return { text: null, wordTimestamps: null };
    }
  }
}
