import { IsString, IsOptional, IsIn, IsNotEmpty, MaxLength, IsObject, IsBoolean, IsArray, ArrayMinSize, ArrayMaxSize } from 'class-validator';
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

/** 异步任务：对已上传的音频资产提取时间轴（不再次上传文件） */
export class EnqueueListeningPipelineFromAssetDto {
  @IsString()
  @IsNotEmpty()
  topicId: string;

  @IsString()
  @IsNotEmpty()
  assetId: string;

  @IsOptional()
  @IsString()
  language?: string;

  /** AI Models 中的 STT 供应商 id 或 provider 名 */
  @IsOptional()
  @IsString()
  sttProviderId?: string;
}

/** 听力字幕句子批量/单句自动翻译（走大模型管理当前激活的 LLM） */
export class TranslateListeningTranscriptDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  @IsString({ each: true })
  sentences: string[];
}

/** 异步任务：批量翻译听力字幕并回写话题 transcript */
export class EnqueueListeningTranslateTranscriptDto {
  @IsString()
  @IsNotEmpty()
  topicId: string;

  /** true=只补缺失；false=全部重译 */
  @IsOptional()
  @Transform(({ value }) => value === true || value === 'true' || value === '1')
  @IsBoolean()
  onlyMissing?: boolean;

  /**
   * 可选：提交时的字幕快照。传入则按该快照翻译并整表回写，避免覆盖管理端未保存编辑。
   * 不传则从数据库读取。
   */
  @IsOptional()
  @IsArray()
  transcript?: Array<Record<string, unknown>>;
}
