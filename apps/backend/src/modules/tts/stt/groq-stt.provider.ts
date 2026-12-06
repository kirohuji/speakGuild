import { Injectable, Logger } from '@nestjs/common';
import { SttProvider } from './stt-provider';
import { SttTranscribeInput, SttTranscribeResult } from './stt.types';

/**
 * Groq OpenAI-compatible Whisper STT.
 * Docs: https://console.groq.com/docs/speech-to-text
 */
@Injectable()
export class GroqSttProvider extends SttProvider {
  readonly provider = 'groq';
  private readonly logger = new Logger(GroqSttProvider.name);
  private readonly NS = 1_000_000_000;

  async transcribe(input: SttTranscribeInput): Promise<SttTranscribeResult> {
    const apiKey = input.groqApiKey?.trim() || process.env.GROQ_API_KEY?.trim();
    if (!apiKey) {
      this.logger.warn('GROQ_API_KEY not configured, skipping transcription');
      return { text: null, wordTimestamps: null };
    }

    const baseUrl = (input.groqBaseUrl?.trim() || process.env.GROQ_BASE_URL?.trim() || 'https://api.groq.com/openai/v1')
      .replace(/\/$/, '');
    const endpoint = `${baseUrl}/audio/transcriptions`;
    const model = input.model?.trim() || 'whisper-large-v3-turbo';
    const enableTimestamps = input.enableTimestamps !== false;

    try {
      const form = new FormData();
      form.append('file', new Blob([new Uint8Array(input.audioBuffer)], { type: input.mimeType || 'audio/mpeg' }), input.fileName);
      form.append('model', model);
      form.append('response_format', enableTimestamps ? 'verbose_json' : 'json');
      form.append('temperature', String(input.temperature ?? 0));
      if (enableTimestamps) {
        form.append('timestamp_granularities[]', 'word');
        form.append('timestamp_granularities[]', 'segment');
      }
      const lang = input.language?.trim();
      if (lang) form.append('language', lang.split('-')[0] || lang);

      const { default: axios } = await import('axios');
      const { data } = await axios.post<any>(endpoint, form, {
        headers: { Authorization: `Bearer ${apiKey}` },
        timeout: input.timeoutMs ?? Number(process.env.GROQ_STT_TIMEOUT_MS ?? 600_000),
        validateStatus: (status) => status >= 200 && status < 300,
        maxBodyLength: Infinity,
        maxContentLength: Infinity,
      });

      if (data?.error) {
        this.logger.warn(`Groq STT error: ${JSON.stringify(data.error)}`);
        return { text: null, wordTimestamps: null };
      }

      const wordTimestamps: SttTranscribeResult['wordTimestamps'] = [];
      const segments: any[] = Array.isArray(data?.segments) ? data.segments : [];
      let fullText = typeof data?.text === 'string' ? data.text : '';

      // Prefer top-level words when Groq returns them with timestamp_granularities=word
      const topWords: any[] = Array.isArray(data?.words) ? data.words : [];
      if (topWords.length) {
        for (const w of topWords) {
          const token = String(w.word ?? w.text ?? '').trim();
          if (!token || typeof w.start !== 'number') continue;
          wordTimestamps!.push({
            text: token,
            start_time: Math.floor(w.start * this.NS),
            end_time: typeof w.end === 'number' ? Math.floor(w.end * this.NS) : undefined,
          });
        }
      } else {
        for (const seg of segments) {
          if (!fullText && seg.text) fullText += seg.text;
          for (const w of seg.words ?? []) {
            const token = String(w.word ?? w.text ?? '').trim();
            if (!token || typeof w.start !== 'number') continue;
            wordTimestamps!.push({
              text: token,
              start_time: Math.floor(w.start * this.NS),
              end_time: typeof w.end === 'number' ? Math.floor(w.end * this.NS) : undefined,
            });
          }
        }
      }

      wordTimestamps.sort((a, b) => a.start_time - b.start_time);
      return {
        text: fullText.trim() || null,
        wordTimestamps: wordTimestamps.length ? wordTimestamps : null,
      };
    } catch (error) {
      this.logger.warn(`Groq STT call failed: ${error instanceof Error ? error.message : String(error)}`);
      return { text: null, wordTimestamps: null };
    }
  }
}
