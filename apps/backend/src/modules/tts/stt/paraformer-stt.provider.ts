import { Injectable, Logger } from '@nestjs/common';
import { SttProvider } from './stt-provider';
import { SttTranscribeInput, SttTranscribeResult } from './stt.types';

/**
 * 阿里云百炼 Paraformer 非实时语音识别（异步 file_url）。
 * Docs: https://help.aliyun.com/zh/model-studio/paraformer-recorded-speech-recognition-restful-api
 *
 * - 模型默认 paraformer-v2（固定返回句/词时间戳，begin_time/end_time 单位 ms）
 * - 需可公网访问的 HTTP(S) 音频 URL（可用 COS 签名 URL）
 * - 流程：提交任务 → 轮询 → 下载 transcription_url JSON
 */
@Injectable()
export class ParaformerSttProvider extends SttProvider {
  readonly provider = 'paraformer';
  private readonly logger = new Logger(ParaformerSttProvider.name);
  private readonly NS_PER_MS = 1_000_000;

  private resolveApiRoot(baseUrl?: string | null): string {
    const raw = (baseUrl?.trim()
      || process.env.PARAFORMER_BASE_URL?.trim()
      || process.env.DASHSCOPE_BASE_URL?.trim()
      || 'https://dashscope.aliyuncs.com')
      .replace(/\/$/, '');
    // Allow pasting either root or .../api/v1
    if (raw.endsWith('/api/v1')) return raw;
    return `${raw}/api/v1`;
  }

  private languageHints(language?: string): string[] {
    const primary = language?.trim().split(/[-_]/)[0]?.toLowerCase();
    if (!primary) return ['zh', 'en'];
    if (primary === 'zh' || primary === 'cmn') return ['zh', 'en'];
    if (primary === 'yue') return ['yue', 'zh', 'en'];
    if (['en', 'ja', 'ko', 'de', 'fr', 'ru'].includes(primary)) return [primary];
    return ['zh', 'en'];
  }

  private sleep(ms: number) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  async transcribe(input: SttTranscribeInput): Promise<SttTranscribeResult> {
    const apiKey = input.paraformerApiKey?.trim()
      || process.env.DASHSCOPE_API_KEY?.trim()
      || process.env.BAILIAN_API_KEY?.trim();
    if (!apiKey) {
      this.logger.warn('DASHSCOPE_API_KEY not configured, skipping Paraformer STT');
      return { text: null, wordTimestamps: null };
    }

    const audioUrl = input.audioUrl?.trim();
    if (!audioUrl) {
      this.logger.warn('Paraformer STT requires a publicly reachable audioUrl (COS signed URL)');
      return { text: null, wordTimestamps: null };
    }

    const apiRoot = this.resolveApiRoot(input.paraformerBaseUrl);
    const model = input.model?.trim() || 'paraformer-v2';
    const timeoutMs = input.timeoutMs ?? Number(process.env.PARAFORMER_STT_TIMEOUT_MS ?? 600_000);
    const pollIntervalMs = Number(process.env.PARAFORMER_POLL_INTERVAL_MS ?? 2_000);
    const startedAt = Date.now();

    try {
      const { default: axios } = await import('axios');
      const submit = await axios.post<any>(
        `${apiRoot}/services/audio/asr/transcription`,
        {
          model,
          input: { file_urls: [audioUrl] },
          parameters: {
            channel_id: [0],
            language_hints: this.languageHints(input.language),
            timestamp_alignment_enabled: true,
          },
        },
        {
          headers: {
            Authorization: `Bearer ${apiKey}`,
            'Content-Type': 'application/json',
            'X-DashScope-Async': 'enable',
          },
          timeout: Math.min(timeoutMs, 60_000),
          validateStatus: (s) => s >= 200 && s < 300,
        },
      );

      const taskId = submit.data?.output?.task_id as string | undefined;
      if (!taskId) {
        this.logger.warn(`Paraformer submit missing task_id: ${JSON.stringify(submit.data)}`);
        return { text: null, wordTimestamps: null };
      }

      let transcriptionUrl: string | undefined;
      while (Date.now() - startedAt < timeoutMs) {
        const query = await axios.post<any>(
          `${apiRoot}/tasks/${taskId}`,
          {},
          {
            headers: { Authorization: `Bearer ${apiKey}` },
            timeout: 30_000,
            validateStatus: (s) => s >= 200 && s < 300,
          },
        );
        const status = String(query.data?.output?.task_status || '');
        if (status === 'SUCCEEDED') {
          const results: any[] = Array.isArray(query.data?.output?.results) ? query.data.output.results : [];
          const ok = results.find((r) => r.subtask_status === 'SUCCEEDED' && r.transcription_url)
            || results.find((r) => r.transcription_url);
          if (!ok?.transcription_url) {
            this.logger.warn(`Paraformer succeeded but no transcription_url: ${JSON.stringify(query.data?.output)}`);
            return { text: null, wordTimestamps: null };
          }
          if (ok.code || ok.subtask_status === 'FAILED') {
            this.logger.warn(`Paraformer subtask failed: ${JSON.stringify(ok)}`);
            return { text: null, wordTimestamps: null };
          }
          transcriptionUrl = String(ok.transcription_url);
          break;
        }
        if (status === 'FAILED' || status === 'CANCELED' || status === 'UNKNOWN') {
          this.logger.warn(`Paraformer task ${taskId} ended with ${status}: ${JSON.stringify(query.data)}`);
          return { text: null, wordTimestamps: null };
        }
        await this.sleep(pollIntervalMs);
      }

      if (!transcriptionUrl) {
        this.logger.warn(`Paraformer task ${taskId} timed out after ${timeoutMs}ms`);
        return { text: null, wordTimestamps: null };
      }

      const resultRes = await axios.get<any>(transcriptionUrl, {
        timeout: 60_000,
        validateStatus: (s) => s >= 200 && s < 300,
      });
      const payload = resultRes.data;
      const transcripts: any[] = Array.isArray(payload?.transcripts) ? payload.transcripts : [];
      const wordTimestamps: SttTranscribeResult['wordTimestamps'] = [];
      const textParts: string[] = [];

      for (const tr of transcripts) {
        if (typeof tr.text === 'string' && tr.text.trim()) textParts.push(tr.text.trim());
        const sentences: any[] = Array.isArray(tr.sentences) ? tr.sentences : [];
        for (const sentence of sentences) {
          const words: any[] = Array.isArray(sentence.words) ? sentence.words : [];
          if (words.length) {
            for (const w of words) {
              const token = `${String(w.text ?? '').trim()}${String(w.punctuation ?? '')}`.trim();
              if (!token || typeof w.begin_time !== 'number') continue;
              wordTimestamps!.push({
                text: token,
                start_time: Math.floor(w.begin_time * this.NS_PER_MS),
                end_time: typeof w.end_time === 'number'
                  ? Math.floor(w.end_time * this.NS_PER_MS)
                  : undefined,
              });
            }
          } else if (typeof sentence.text === 'string' && typeof sentence.begin_time === 'number') {
            // Fallback: sentence-level only
            wordTimestamps!.push({
              text: String(sentence.text).trim(),
              start_time: Math.floor(sentence.begin_time * this.NS_PER_MS),
              end_time: typeof sentence.end_time === 'number'
                ? Math.floor(sentence.end_time * this.NS_PER_MS)
                : undefined,
            });
          }
        }
      }

      wordTimestamps.sort((a, b) => a.start_time - b.start_time);
      const fullText = textParts.join(' ').trim()
        || wordTimestamps.map((w) => w.text).join(' ').replace(/\s+/g, ' ').trim();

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
      this.logger.warn(`Paraformer STT call failed: ${detail}`);
      return { text: null, wordTimestamps: null };
    }
  }
}
