import { IsString, IsOptional, IsIn, IsNotEmpty, MaxLength, IsObject, IsBoolean } from 'class-validator';
import { TTS_PROVIDER_KEYS } from '../../tts/tts-provider.keys';
import { Transform } from 'class-transformer';

/**
 * Flow A: 上传文本 → TTS 合成音频 → (无词时间戳时) Whisper 提取 → 句子分段
 */
export class ListeningPipelineTextDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(50000)
  text: string;

  @IsIn(TTS_PROVIDER_KEYS)
  provider: string;

  @IsString()
  @IsNotEmpty()
  model: string;

  @IsOptional()
  @IsString()
  voiceId?: string;

  @IsOptional()
  @IsObject()
  params?: Record<string, unknown>;

  /** TTS 合成后是否强制走 Whisper 提取词时间戳（即使 TTS 已返回时间戳） */
  @IsOptional()
  @Transform(({ value }) => value === true || value === 'true' || value === '1')
  @IsBoolean()
  forceWhisperTimestamps?: boolean;

  /** AI Models 中的 STT 供应商 id 或 provider 名（whisper / groq / tencent） */
  @IsOptional()
  @IsString()
  sttProviderId?: string;
}

/** 异步任务：文本生成音频与时间轴 */
export class EnqueueListeningPipelineTextDto extends ListeningPipelineTextDto {
  @IsString()
  @IsNotEmpty()
  topicId: string;
}
