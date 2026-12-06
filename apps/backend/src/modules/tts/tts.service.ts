import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';
import { FileAssetGroup } from '@prisma/client';
import { PrismaService } from '../../common/prisma/prisma.service';
import { TtsProviderFactory } from './tts-provider.factory';
import { SttProviderFactory } from './stt/stt-provider.factory';
import { TTS_PARAMS_SCHEMA, sanitizeTtsParams } from './tts-params.schema';
import { SynthesizeAssetDto, SynthesizeEnttsAssetDto, SynthesizeTextDto } from './dto/synthesize.dto';
import { FileAssetsService } from '../file-assets/file-assets.service';
import { AiModelService } from '../ai-model/ai-model.service';
import { SttWordTimestamp } from './stt/stt.types';
import type { TtsProviderKey } from './tts-provider.keys';

// ─── Sentence Segmentation ───────────────────────────────────

/** Output format: one segment per sentence, all timestamps in milliseconds */
export interface ListeningTranscriptSegment {
  text: string;
  translation?: string;
  startMs: number;
  endMs: number;
  words?: Array<{ token: string; startMs: number; endMs: number }>;
}

/**
 * Group word-level timestamps (nanoseconds) into sentence-level segments.
 * Splits on sentence-ending punctuation: . ! ? 。 ！ ？
 * Also splits on explicit newline characters in the text.
 * Converts nanoseconds → milliseconds.
 *
 * Words are joined into readable sentences with proper spacing:
 * - Space between words
 * - No space before punctuation (. , ! ? ; : etc.)
 * - Opening quotes/parentheses get space before, no space after
 */
export function segmentWordsIntoSentences(
  wordTimestamps: SttWordTimestamp[],
): ListeningTranscriptSegment[] {
  if (!wordTimestamps?.length) return [];

  const NS_TO_MS = 1_000_000;
  const SENTENCE_END_PUNCT = /[.!?。！？]$/;
  // Characters that should attach to the previous word (no leading space)
  const ATTACH_LEFT = /^[.,!?;:)\]}'"%\u3002\uff0c\u3001\uff1b\uff1a\u201d\u2019]$/;

  const segments: ListeningTranscriptSegment[] = [];
  let currentWords: SttWordTimestamp[] = [];

  const toMs = (ns: number) => Math.floor(ns / NS_TO_MS);

  /**
   * Join word tokens into a readable English sentence.
   * Adds spaces between words except before punctuation.
   */
  const joinWords = (words: SttWordTimestamp[]): string => {
    if (words.length === 0) return '';
    let result = words[0].text;
    for (let i = 1; i < words.length; i++) {
      const prev = words[i - 1].text;
      const curr = words[i].text;
      // No space if current word is punctuation that attaches left,
      // or if previous word was an opening quote/paren
      const prevOpens = /[(\["'\u201c\u2018]$/.test(prev);
      if (ATTACH_LEFT.test(curr) || prevOpens) {
        result += curr;
      } else {
        result += ' ' + curr;
      }
    }
    return result.trim();
  };

  const flushSegment = () => {
    if (currentWords.length === 0) return;
    const text = joinWords(currentWords);
    if (!text || !/[a-zA-Z0-9\u4e00-\u9fff]/.test(text)) {
      currentWords = [];
      return;
    }
    const startNs = currentWords[0].start_time;
    const lastWord = currentWords[currentWords.length - 1];
    const endNs = lastWord.end_time ?? lastWord.start_time;
    const segStartMs = toMs(startNs);
    const segEndMs = Math.max(toMs(endNs), segStartMs + 1);
    segments.push({
      text,
      startMs: segStartMs,
      endMs: segEndMs,
      words: currentWords.map((w) => {
        const wStart = toMs(w.start_time);
        const wEndRaw = toMs(w.end_time ?? w.start_time);
        // Ensure endMs > startMs (minimum 1ms duration) to pass validation
        const wEnd = Math.max(wEndRaw, wStart + 1);
        return { token: w.text, startMs: wStart, endMs: wEnd };
      }),
    });
    currentWords = [];
  };

  for (let i = 0; i < wordTimestamps.length; i++) {
    const w = wordTimestamps[i];
    currentWords.push(w);

    const wordText = w.text.trim();
    if (SENTENCE_END_PUNCT.test(wordText) || wordText === '\n' || wordText === '') {
      flushSegment();
    }
  }

  // Flush remaining words
  flushSegment();

  // Merge very short segments (single punctuation-only) into previous
  return segments.filter((s) => s.text.length > 0 && /[a-zA-Z0-9\u4e00-\u9fff]/.test(s.text));
}

type ListeningSttConfig = {
  provider: string;
  model?: string;
  temperature?: number;
  enableTimestamps?: boolean;
  inferenceUrl?: string;
  timeoutMs?: number;
  tencentSecretId?: string;
  tencentSecretKey?: string;
  tencentRegion?: string;
  groqApiKey?: string;
  groqBaseUrl?: string;
  minimaxApiKey?: string;
  minimaxBaseUrl?: string;
  paraformerApiKey?: string;
  paraformerBaseUrl?: string;
};

/**
 * Run STT for word timestamps (nanosecond precision).
 */
async function runSttForTimestamps(
  audioBuffer: Buffer,
  mimeType: string,
  fileName: string,
  sttFactory: SttProviderFactory,
  sttConfig: ListeningSttConfig,
  language?: string,
  audioUrl?: string,
): Promise<SttWordTimestamp[]> {
  const sttProvider = sttFactory.getProvider(sttConfig.provider);
  const result = await sttProvider.transcribe({
    audioBuffer,
    mimeType,
    fileName,
    language,
    model: sttConfig.model,
    temperature: sttConfig.temperature ?? 0.2,
    enableTimestamps: sttConfig.enableTimestamps !== false,
    inferenceUrl: sttConfig.inferenceUrl,
    timeoutMs: sttConfig.timeoutMs,
    tencentSecretId: sttConfig.tencentSecretId,
    tencentSecretKey: sttConfig.tencentSecretKey,
    tencentRegion: sttConfig.tencentRegion,
    groqApiKey: sttConfig.groqApiKey,
    groqBaseUrl: sttConfig.groqBaseUrl,
    minimaxApiKey: sttConfig.minimaxApiKey,
    minimaxBaseUrl: sttConfig.minimaxBaseUrl,
    paraformerApiKey: sttConfig.paraformerApiKey,
    paraformerBaseUrl: sttConfig.paraformerBaseUrl,
    audioUrl,
  });
  return result.wordTimestamps ?? [];
}

@Injectable()
export class TtsService {
  private readonly logger = new Logger(TtsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly factory: TtsProviderFactory,
    private readonly sttFactory: SttProviderFactory,
    private readonly fileAssetsService: FileAssetsService,
    private readonly aiModel: AiModelService,
  ) {}

  getParamsSchema() {
    return TTS_PARAMS_SCHEMA;
  }

  /**
   * Make independently generated clips comfortable to play back in sequence.
   * TTS voices (and even sentences from one voice) have different source
   * loudness, so provider-side volume alone cannot keep a practice list even.
   * ffmpeg is part of the production image; failures deliberately fall back to
   * the original provider output rather than failing a content authoring task.
   */
  private async normalizeTtsLoudness(buffer: Buffer, extension: string): Promise<Buffer> {
    const format = extension === 'wav' ? 'wav' : extension === 'flac' ? 'flac' : 'mp3';
    return new Promise((resolve, reject) => {
      const process = spawn('ffmpeg', [
        '-hide_banner', '-loglevel', 'error',
        '-i', 'pipe:0',
        '-af', 'loudnorm=I=-16:TP=-1.5:LRA=11',
        '-ar', '32000', '-ac', '1',
        '-f', format, 'pipe:1',
      ], { stdio: ['pipe', 'pipe', 'pipe'] });
      const output: Buffer[] = [];
      const errors: Buffer[] = [];
      const timeout = setTimeout(() => process.kill('SIGKILL'), 30_000);
      process.stdout.on('data', (chunk: Buffer) => output.push(chunk));
      process.stderr.on('data', (chunk: Buffer) => errors.push(chunk));
      process.once('error', reject);
      process.once('close', (code) => {
        clearTimeout(timeout);
        const normalized = Buffer.concat(output);
        if (code === 0 && normalized.length > 0) resolve(normalized);
        else reject(new Error(Buffer.concat(errors).toString('utf8').trim() || `ffmpeg exited with code ${code}`));
      });
      process.stdin.end(buffer);
    });
  }

  private async normalizeTtsResult<T extends { audioBuffer: Buffer; fileExtension: string }>(result: T): Promise<T> {
    try {
      return { ...result, audioBuffer: await this.normalizeTtsLoudness(result.audioBuffer, result.fileExtension) };
    } catch (error) {
      this.logger.warn(`TTS loudness normalization skipped: ${error instanceof Error ? error.message : String(error)}`);
      return result;
    }
  }

  /** 用户录音 → STT 转写，返回文本 + 词时间戳 + 音频 COS URL */
  async transcribeRecording(
    audioBuffer: Buffer,
    originalname: string,
    language?: string,
    temperature?: number,
    enableTimestamps?: boolean,
    providerOverride?: string,
    inferenceUrlOverride?: string,
    timeoutMsOverride?: number,
    tencentSecretIdOverride?: string,
    tencentSecretKeyOverride?: string,
    tencentRegionOverride?: string,
  ): Promise<{
    audioBase64: string;
    mimeType: string;
    text: string | null;
    wordTimestamps: Array<{ text: string; start_time: number; end_time?: number }> | null;
    audioUrl: string | null;
  }> {
    const ext = path.extname(originalname).replace('.', '') || 'webm';
    const mimeMap: Record<string, string> = {
      webm: 'audio/webm', mp4: 'audio/mp4', m4a: 'audio/mp4',
      ogg: 'audio/ogg', wav: 'audio/wav', mp3: 'audio/mpeg',
    };
    const mimeType = mimeMap[ext] ?? 'audio/webm';
    const audioBase64 = audioBuffer.toString('base64');

    // 通过工厂获取 STT 供应商（优先按 override 查 DB，其次激活项 / 环境变量）
    const sttConfig = await this.aiModel.getSttConfig(providerOverride);
    const sttProvider = this.sttFactory.getProvider(providerOverride || sttConfig.provider);

    // Paraformer 需要可公网访问 URL：先落到 COS 再签名
    let audioUrlForStt: string | undefined;
    let savedAssetRef: string | null = null;
    if (sttProvider.provider === 'paraformer') {
      const asset = await this.fileAssetsService.createAssetFromBuffer({
        buffer: audioBuffer,
        filename: originalname,
        mimeType,
        group: 'user_recording' as FileAssetGroup,
      });
      savedAssetRef = this.fileAssetsService.getAssetReference(asset.id);
      const signed = await this.fileAssetsService.getPrivateUrlByAssetId(asset.id);
      audioUrlForStt = (signed as any).url;
    }

    const result = await sttProvider.transcribe({
      audioBuffer,
      mimeType,
      fileName: originalname,
      language,
      model: sttConfig.model,
      temperature: temperature ?? sttConfig.temperature,
      enableTimestamps: enableTimestamps ?? sttConfig.enableTimestamps,
      inferenceUrl: inferenceUrlOverride || sttConfig.inferenceUrl,
      timeoutMs: timeoutMsOverride ?? sttConfig.timeoutMs,
      tencentSecretId: tencentSecretIdOverride || sttConfig.tencentSecretId,
      tencentSecretKey: tencentSecretKeyOverride || sttConfig.tencentSecretKey,
      tencentRegion: tencentRegionOverride || sttConfig.tencentRegion,
      groqApiKey: sttConfig.groqApiKey,
      groqBaseUrl: sttConfig.groqBaseUrl,
      minimaxApiKey: sttConfig.minimaxApiKey,
      minimaxBaseUrl: sttConfig.minimaxBaseUrl,
      paraformerApiKey: sttConfig.paraformerApiKey,
      paraformerBaseUrl: sttConfig.paraformerBaseUrl,
      audioUrl: audioUrlForStt,
    });

    // 转写成功后，将用户录音保存到 COS，方便后续回放
    let audioUrl: string | null = savedAssetRef;
    if (result.text && !audioUrl) {
      try {
        const asset = await this.fileAssetsService.createAssetFromBuffer({
          buffer: audioBuffer,
          filename: originalname,
          mimeType,
          group: 'user_recording' as FileAssetGroup,
        });
        audioUrl = this.fileAssetsService.getAssetReference(asset.id);
        this.logger.log(`User recording saved to COS: ${asset.id}`);
      } catch (e) {
        this.logger.warn(`Failed to save user recording to COS: ${e instanceof Error ? e.message : String(e)}`);
      }
    }

    return { audioBase64, mimeType, audioUrl, ...result };
  }
  async synthesizeText(dto: SynthesizeTextDto) {
    const providerConfig = await this.aiModel.getTtsConfig(dto.provider);
    const model = dto.model?.trim() || providerConfig.model;
    const apiKey = dto.apiKey?.trim() || providerConfig.apiKey;
    const baseUrl = dto.baseUrl?.trim() || providerConfig.baseUrl;
    const groupId = dto.groupId?.trim() || providerConfig.groupId;
    const sanitizedParams = sanitizeTtsParams(dto.provider, model, dto.params);
    const provider = this.factory.getProvider(dto.provider);
    const rawResult = await provider.generateAudio({
      id: `ephemeral-${randomUUID()}`,
      text: dto.text.trim(),
      model,
      voiceId: dto.voiceId,
      params: sanitizedParams,
      apiKey,
      baseUrl,
      groupId,
    });
    return {
      mimeType: rawResult.mimeType,
      audioBase64: rawResult.audioBuffer.toString('base64'),
      wordTimestamps: rawResult.wordTimestamps,
    };
  }

  async synthesizeAsset(dto: SynthesizeAssetDto) {
    const text = dto.text.trim();
    if (!text) throw new BadRequestException('合成文本不能为空');

    const providerConfig = await this.aiModel.getTtsConfig(dto.provider);
    const model = dto.model?.trim() || providerConfig.model;
    const apiKey = dto.apiKey?.trim() || providerConfig.apiKey;
    const baseUrl = dto.baseUrl?.trim() || providerConfig.baseUrl;
    const groupId = dto.groupId?.trim() || providerConfig.groupId;
    const sanitizedParams = sanitizeTtsParams(dto.provider, model, dto.params);
    const provider = this.factory.getProvider(dto.provider);
    const configHash = this.buildConfigHash(dto.provider, model, dto.voiceId, sanitizedParams, text);
    const generatedId = `story-line-${configHash}-${randomUUID()}`;

    const rawResult = await provider.generateAudio({
      id: generatedId,
      text,
      model,
      voiceId: dto.voiceId,
      params: sanitizedParams,
      apiKey,
      baseUrl,
      groupId,
    });

    const result = await this.normalizeTtsResult(rawResult);
    const asset = await this.fileAssetsService.createAssetFromBuffer({
      buffer: result.audioBuffer,
      filename: `${generatedId}.${result.fileExtension}`,
      mimeType: result.mimeType,
      group: FileAssetGroup.tts,
    });

    const bizType = dto.bizType?.trim() || 'tts_story_line';
    const bizId = dto.bizId?.trim() || configHash;
    await this.fileAssetsService.createSystemReference(asset.id, bizType, bizId);

    const signed = await this.fileAssetsService.getPrivateUrlByAssetId(asset.id);
    return {
      assetId: asset.id,
      url: signed.url,
      expiresInSeconds: signed.expiresInSeconds,
      mimeType: result.mimeType,
      wordTimestamps: result.wordTimestamps,
      provider: dto.provider,
      model,
      voiceId: dto.voiceId ?? null,
      configHash,
    };
  }

  /** Compatibility endpoint for authored content that explicitly selected ENTTS. */
  async synthesizeEnttsAsset(dto: SynthesizeEnttsAssetDto) {
    const text = dto.text.trim();
    if (!text) throw new BadRequestException('合成文本不能为空');
    const accent = dto.accent ?? 'us';
    const gender = dto.gender ?? 'female';
    const result = await this.synthesizeAsset({
      text,
      provider: 'entts',
      model: 'standard',
      voiceId: `en-${accent === 'uk' ? 'gb' : 'us'}-${gender}`,
      params: { accent, gender },
      bizType: dto.bizType?.trim() || 'tts_entts',
      bizId: dto.bizId?.trim() || createHash('sha256').update(`${accent}:${gender}:${text}`).digest('hex').slice(0, 24),
    });
    return {
      ...result,
      url: this.fileAssetsService.getAssetReference(result.assetId),
      accent,
      gender,
      provider: 'entts' as const,
    };
  }

  /** Generate an authored-content asset with the TTS provider activated in AI Models. */
  async synthesizeActiveAsset(params: {
    text: string;
    bizType: string;
    bizId: string;
    accent?: 'uk' | 'us' | 'neutral';
    gender?: 'female' | 'male';
    voiceSeed?: string;
  }) {
    const active = await this.aiModel.getTtsConfig();
    const config = active.config ?? {};
    const accent = params.accent === 'uk' ? 'uk' : 'us';
    const gender = params.gender ?? 'female';

    const accentKeys = params.accent === 'us'
      ? ['usVoiceIds', 'americanVoiceIds', 'voiceIdsUs', 'usVoiceId', 'americanVoiceId', 'voiceIdUs']
      : params.accent === 'uk'
        ? ['ukVoiceIds', 'britishVoiceIds', 'voiceIdsUk', 'ukVoiceId', 'britishVoiceId', 'voiceIdUk']
        : ['randomVoiceIds', 'voiceIds', 'voices'];
    const candidates: string[] = [];
    for (const key of accentKeys) {
      const value = config[key];
      if (Array.isArray(value)) candidates.push(...value.map(String));
      else if (typeof value === 'string') candidates.push(...value.split(/[\n,，]/));
    }
    const normalizedCandidates = candidates.map((voice) => voice.trim()).filter(Boolean);
    const seed = params.voiceSeed || params.bizId || params.text;
    const seedHash = [...seed].reduce((total, character) => ((total * 31) + character.codePointAt(0)!) >>> 0, 0);
    const configuredFallback = typeof config.voiceId === 'string'
      ? config.voiceId
      : typeof config.voiceName === 'string'
        ? config.voiceName
        : undefined;
    const voiceId = active.provider === 'entts'
      ? `en-${accent === 'uk' ? 'gb' : 'us'}-${gender}`
      : normalizedCandidates.length
        ? normalizedCandidates[seedHash % normalizedCandidates.length]
        : configuredFallback;
    const configuredParams = config.params && typeof config.params === 'object'
      ? { ...(config.params as Record<string, unknown>) }
      : {};
    if (active.provider === 'hume') {
      if (typeof config.voiceProvider === 'string') configuredParams.voice_provider = config.voiceProvider;
      if (typeof config.voiceKind === 'string') configuredParams.voice_kind = config.voiceKind;
    }

    return this.synthesizeAsset({
      text: params.text,
      provider: active.provider as TtsProviderKey,
      model: active.model,
      voiceId,
      params: active.provider === 'entts'
        ? { ...configuredParams, accent, gender }
        : configuredParams,
      bizType: params.bizType,
      bizId: params.bizId,
    });
  }

  // ─── Listening Pipeline ────────────────────────────────────

  /**
   * Flow A: Article text → TTS synthesis → (optional whisper fallback) → sentence segmentation.
   * Returns: COS audio asset + sentence-level transcript.
   */
  async processListeningFromText(params: {
    text: string;
    provider: string;
    model: string;
    voiceId?: string;
    ttsParams?: Record<string, unknown>;
    forceWhisperTimestamps?: boolean;
    sttProviderId?: string;
  }): Promise<{
    assetId: string;
    url: string;
    mimeType: string;
    transcript: ListeningTranscriptSegment[];
    provider: string;
    model: string;
    voiceId?: string | null;
  }> {
    const { text, provider: providerKey, model, voiceId, ttsParams, forceWhisperTimestamps, sttProviderId } = params;

    // 1. TTS synthesis via synthesizeAsset (persists to COS)
    const providerConfig = await this.aiModel.getTtsConfig(providerKey as any);
    const resolvedModel = model?.trim() || providerConfig.model;
    const resolvedApiKey = providerConfig.apiKey;
    const resolvedBaseUrl = providerConfig.baseUrl;
    const resolvedGroupId = providerConfig.groupId;
    const sanitizedParams = sanitizeTtsParams(providerKey as any, resolvedModel, ttsParams ?? {});
    const ttsProvider = this.factory.getProvider(providerKey as any);
    const configHash = this.buildConfigHash(providerKey, resolvedModel, voiceId, sanitizedParams, text);
    const generatedId = `listening-article-${configHash}-${randomUUID()}`;

    this.logger.log(`[Listening Pipeline] Synthesizing article (${text.length} chars) with ${providerKey}/${resolvedModel}`);

    const ttsResult = await ttsProvider.generateAudio({
      id: generatedId,
      text: text.trim(),
      model: resolvedModel,
      voiceId: voiceId ?? undefined,
      params: sanitizedParams,
      apiKey: resolvedApiKey,
      baseUrl: resolvedBaseUrl,
      groupId: resolvedGroupId,
    });

    // 2. Save audio to COS
    const asset = await this.fileAssetsService.createAssetFromBuffer({
      buffer: ttsResult.audioBuffer,
      filename: `${generatedId}.${ttsResult.fileExtension}`,
      mimeType: ttsResult.mimeType,
      group: FileAssetGroup.tts,
    });
    const signed = await this.fileAssetsService.getPrivateUrlByAssetId(asset.id);

    // 3. Get word timestamps
    let wordTimestamps = ttsResult.wordTimestamps;

    // If TTS didn't return word timestamps (or force enabled), run configured STT
    const sttConfig = await this.aiModel.getSttConfig(sttProviderId);
    const canRunStt = sttConfig.provider === 'whisper'
      ? Boolean(sttConfig.inferenceUrl || process.env.WHISPER_INFERENCE_URL?.trim())
      : sttConfig.provider === 'groq'
        ? Boolean(sttConfig.groqApiKey)
        : sttConfig.provider === 'minimax'
          ? Boolean(sttConfig.minimaxApiKey)
          : sttConfig.provider === 'paraformer'
            ? Boolean(sttConfig.paraformerApiKey)
            : true;
    if ((!wordTimestamps || wordTimestamps.length === 0 || forceWhisperTimestamps) && canRunStt) {
      this.logger.log(`[Listening Pipeline] Running ${sttConfig.provider} for word timestamps (TTS returned ${wordTimestamps?.length ?? 0} timestamps, force=${forceWhisperTimestamps})`);
      wordTimestamps = await runSttForTimestamps(
        ttsResult.audioBuffer,
        ttsResult.mimeType,
        `${generatedId}.${ttsResult.fileExtension}`,
        this.sttFactory,
        sttConfig,
        'en',
        (signed as any).url,
      );
    }

    // 4. Sentence segmentation
    const transcript = segmentWordsIntoSentences(wordTimestamps ?? []);
    this.logger.log(`[Listening Pipeline] Segmented into ${transcript.length} sentences`);
    if (!transcript.length) {
      throw new BadRequestException('STT 未返回可用时间轴，请更换 STT 供应商或检查超时配置后重试');
    }

    return {
      assetId: asset.id,
      url: (signed as any).url,
      mimeType: ttsResult.mimeType,
      transcript,
      provider: providerKey,
      model: resolvedModel,
      voiceId: voiceId ?? null,
    };
  }

  /**
   * Flow B: Uploaded audio file → Whisper STT → sentence segmentation.
   * Audio is saved to COS and transcript is returned.
   */
  async processListeningFromAudio(params: {
    audioBuffer: Buffer;
    fileName: string;
    language?: string;
    sttProviderId?: string;
  }): Promise<{
    assetId: string;
    url: string;
    mimeType: string;
    transcript: ListeningTranscriptSegment[];
  }> {
    const { audioBuffer, fileName, language, sttProviderId } = params;

    const ext = path.extname(fileName).replace('.', '') || 'mp3';
    const mimeMap: Record<string, string> = {
      webm: 'audio/webm', mp4: 'audio/mp4', m4a: 'audio/mp4',
      ogg: 'audio/ogg', wav: 'audio/wav', mp3: 'audio/mpeg',
    };
    const mimeType = mimeMap[ext] ?? 'audio/mpeg';

    // 1. Save uploaded audio to COS
    const asset = await this.fileAssetsService.createAssetFromBuffer({
      buffer: audioBuffer,
      filename: fileName,
      mimeType,
      group: FileAssetGroup.library,
    });
    this.logger.log(`[Listening Pipeline] Audio saved to COS: ${asset.id}`);

    return this.processListeningFromAsset({
      assetId: asset.id,
      language,
      audioBuffer,
      mimeType,
      fileName,
      sttProviderId,
    });
  }

  /**
   * Flow B (asset-first): existing COS audio → STT → sentence segmentation.
   * Used by task-center jobs after the upload endpoint already persisted the file.
   */
  async processListeningFromAsset(params: {
    assetId: string;
    language?: string;
    audioBuffer?: Buffer;
    mimeType?: string;
    fileName?: string;
    sttProviderId?: string;
  }): Promise<{
    assetId: string;
    url: string;
    mimeType: string;
    transcript: ListeningTranscriptSegment[];
  }> {
    const signed = await this.fileAssetsService.getPrivateUrlByAssetId(params.assetId);
    const mimeType = params.mimeType || signed.mimeType || 'audio/mpeg';
    const fileName = params.fileName || signed.filename || `listening-${params.assetId}.mp3`;
    const audioUrl = (signed as any).url as string;
    const sttConfig = await this.aiModel.getSttConfig(params.sttProviderId);

    // Paraformer 走公网 URL，不必先整文件下载；其它 STT 仍需要 buffer
    let audioBuffer = params.audioBuffer;
    if (!audioBuffer && sttConfig.provider !== 'paraformer') {
      this.logger.log(`[Listening Pipeline] Downloading asset ${params.assetId} for ${sttConfig.provider}`);
      const response = await fetch(audioUrl);
      if (!response.ok) {
        throw new BadRequestException(`读取音频资产失败 (${response.status})`);
      }
      audioBuffer = Buffer.from(await response.arrayBuffer());
    }
    if (!audioBuffer) audioBuffer = Buffer.alloc(0);

    this.logger.log(`[Listening Pipeline] Running ${sttConfig.provider} on asset ${params.assetId} (${audioBuffer.length || 'url-only'} bytes, timeout=${sttConfig.timeoutMs ?? 'default'}ms)`);
    const wordTimestamps = await runSttForTimestamps(
      audioBuffer,
      mimeType,
      fileName,
      this.sttFactory,
      sttConfig,
      params.language ?? 'en',
      audioUrl,
    );

    const transcript = segmentWordsIntoSentences(wordTimestamps);
    this.logger.log(`[Listening Pipeline] Segmented into ${transcript.length} sentences from asset ${params.assetId}`);
    if (!transcript.length) {
      throw new BadRequestException(`${sttConfig.provider} 未返回可用时间轴（可能超时或未配置密钥），请检查 STT 配置后重试`);
    }

    return {
      assetId: params.assetId,
      url: (signed as any).url,
      mimeType,
      transcript,
    };
  }

  private buildConfigHash(
    provider: string,
    model: string,
    voiceId?: string,
    params?: Record<string, unknown>,
    textType?: string,
  ): string {
    const key = JSON.stringify({
      provider,
      model,
      voiceId: voiceId ?? null,
      textType: textType ?? 'answer',
      params: params ? JSON.stringify(Object.keys(params).sort().reduce((acc, k) => ({ ...acc, [k]: params[k] }), {})) : null,
    });
    return createHash('sha1').update(key).digest('hex');
  }
}
