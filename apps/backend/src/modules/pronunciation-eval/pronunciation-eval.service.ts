import { BadRequestException, Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { spawn } from 'node:child_process';
import { PronunciationScoreResult } from './pronunciation-eval.types';
import { countEvalWords } from './tencent-soe.signature';
import { TencentSoeClient } from './tencent-soe.client';

const MAX_REF_TEXT_LENGTH = 800;
const MAX_AUDIO_SECONDS = 60;

@Injectable()
export class PronunciationEvalService {
  private readonly logger = new Logger(PronunciationEvalService.name);

  constructor(private readonly soeClient: TencentSoeClient) {}

  async score(audio: Buffer, originalName: string, refTextRaw: string | undefined): Promise<PronunciationScoreResult> {
    const refText = refTextRaw?.trim() ?? '';
    if (!refText) throw new BadRequestException('缺少评测文本');
    if (refText.length > MAX_REF_TEXT_LENGTH) throw new BadRequestException('评测文本过长');
    if (countEvalWords(refText) > 120) throw new BadRequestException('评测文本超过 120 个单词');
    if (!audio?.length) throw new BadRequestException('未收到音频文件');
    if (!this.soeClient.isConfigured()) {
      throw new ServiceUnavailableException('口语评测未配置');
    }

    const wav = await this.to16kWav(audio, originalName);
    const durationSeconds = wavDurationSeconds(wav);
    if (durationSeconds > MAX_AUDIO_SECONDS) {
      throw new BadRequestException('录音超过 60 秒，无法评测');
    }

    return this.soeClient.evaluateWav(wav, refText);
  }

  private to16kWav(audio: Buffer, originalName: string): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      const process = spawn('ffmpeg', [
        '-hide_banner',
        '-loglevel',
        'error',
        '-i',
        'pipe:0',
        '-ar',
        '16000',
        '-ac',
        '1',
        '-sample_fmt',
        's16',
        '-f',
        'wav',
        'pipe:1',
      ], { stdio: ['pipe', 'pipe', 'pipe'] });

      const output: Buffer[] = [];
      const errors: Buffer[] = [];
      const timeout = setTimeout(() => process.kill('SIGKILL'), 20_000);

      process.stdout.on('data', (chunk: Buffer) => output.push(chunk));
      process.stderr.on('data', (chunk: Buffer) => errors.push(chunk));
      process.once('error', (error) => {
        clearTimeout(timeout);
        reject(error);
      });
      process.once('close', (code) => {
        clearTimeout(timeout);
        const wav = Buffer.concat(output);
        if (code === 0 && wav.length > 44) {
          resolve(wav);
          return;
        }
        const detail = Buffer.concat(errors).toString('utf8').trim();
        this.logger.warn(`ffmpeg convert failed for ${originalName}: ${detail || `exit ${code}`}`);
        reject(new BadRequestException('录音无法转换成评测音频'));
      });
      process.stdin.end(audio);
    });
  }
}

export function wavDurationSeconds(wav: Buffer): number {
  if (wav.length < 44) return 0;
  const sampleRate = wav.readUInt32LE(24) || 16000;
  const channels = wav.readUInt16LE(22) || 1;
  const bitsPerSample = wav.readUInt16LE(34) || 16;
  const dataBytes = Math.max(0, wav.length - 44);
  const bytesPerSecond = sampleRate * channels * (bitsPerSample / 8);
  if (bytesPerSecond <= 0) return 0;
  return dataBytes / bytesPerSecond;
}
