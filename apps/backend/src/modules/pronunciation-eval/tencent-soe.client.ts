import { Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { WebSocket } from 'ws';
import { PronunciationScoreResult } from './pronunciation-eval.types';
import { mapTencentSoeResult, parseTencentSoeResult } from './tencent-soe.mapper';
import { buildTencentSoeUrl, evalModeForText } from './tencent-soe.signature';

const SOE_TIMEOUT_MS = 20_000;
const DEFAULT_SCORE_COEFF = 3;

@Injectable()
export class TencentSoeClient {
  private readonly logger = new Logger(TencentSoeClient.name);

  isConfigured(): boolean {
    return Boolean(this.appId() && this.secretId() && this.secretKey());
  }

  async evaluateWav(wav: Buffer, refText: string): Promise<PronunciationScoreResult> {
    const appId = this.appId();
    const secretId = this.secretId();
    const secretKey = this.secretKey();
    if (!appId || !secretId || !secretKey) {
      throw new ServiceUnavailableException('口语评测未配置');
    }

    const url = buildTencentSoeUrl({
      appId,
      secretId,
      secretKey,
      voiceId: randomUUID(),
      refText,
      evalMode: evalModeForText(refText),
      scoreCoeff: DEFAULT_SCORE_COEFF,
    });

    const raw = await this.evaluateOnce(url, wav);
    return mapTencentSoeResult(raw);
  }

  private appId() {
    return process.env.TENCENT_SOE_APP_ID?.trim() || '';
  }

  private secretId() {
    return process.env.TENCENT_SECRET_ID?.trim() || '';
  }

  private secretKey() {
    return process.env.TENCENT_SECRET_KEY?.trim() || '';
  }

  private evaluateOnce(url: string, wav: Buffer) {
    return new Promise<NonNullable<ReturnType<typeof parseTencentSoeResult>>>((resolve, reject) => {
      const socket = new WebSocket(url);
      let handshakeDone = false;
      let settled = false;
      let lastResult: ReturnType<typeof parseTencentSoeResult> = null;

      const finish = (error?: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        socket.removeAllListeners();
        if (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING) {
          socket.close();
        }
        if (error) reject(error);
        else if (lastResult) resolve(lastResult);
        else reject(new ServiceUnavailableException('口语评测未返回结果'));
      };

      const timer = setTimeout(() => {
        finish(new ServiceUnavailableException('口语评测超时'));
      }, SOE_TIMEOUT_MS);

      socket.on('message', (data) => {
        let message: { code?: number; message?: string; result?: unknown; final?: number };
        try {
          message = JSON.parse(data.toString());
        } catch {
          finish(new ServiceUnavailableException('口语评测返回无法解析'));
          return;
        }

        if (message.code && message.code !== 0) {
          this.logger.warn(`Tencent SOE error ${message.code}: ${message.message ?? ''}`);
          finish(new ServiceUnavailableException(message.message || '口语评测失败'));
          return;
        }

        if (!handshakeDone) {
          handshakeDone = true;
          socket.send(wav);
          socket.send(JSON.stringify({ type: 'end' }));
          return;
        }

        const parsed = parseTencentSoeResult(message.result);
        if (parsed) lastResult = parsed;
        if (message.final === 1) finish();
      });

      socket.on('error', (error) => {
        this.logger.warn(`Tencent SOE socket error: ${error.message}`);
        finish(new ServiceUnavailableException('口语评测连接失败'));
      });

      socket.on('close', () => {
        if (!settled) finish(lastResult ? undefined : new ServiceUnavailableException('口语评测连接已关闭'));
      });
    });
  }
}
