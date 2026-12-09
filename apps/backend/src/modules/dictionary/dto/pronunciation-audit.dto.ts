import { Transform, Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsIn, IsInt, IsOptional, IsString, MaxLength, Min } from 'class-validator';

export const PRONUNCIATION_PROVIDERS = [
  'auto',
  'wiktionary',
  'freedictionaryapi',
  'dictionaryapi.dev',
  'datamuse',
  'ai_verify',
] as const;
export type PronunciationProvider = (typeof PRONUNCIATION_PROVIDERS)[number];

export const PRONUNCIATION_SCOPES = ['all', 'uk', 'us'] as const;
export type PronunciationScope = (typeof PRONUNCIATION_SCOPES)[number];

export const PRONUNCIATION_AUDIT_FILTERS = ['all', 'missing', 'unreviewed', 'noncanonical', 'invalid'] as const;
export type PronunciationAuditFilter = (typeof PRONUNCIATION_AUDIT_FILTERS)[number];

export class PronunciationAuditQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page = 1;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  @Transform(({ value }) => typeof value === 'string' ? value.trim() : value)
  search?: string;

  @IsOptional()
  @IsIn(PRONUNCIATION_AUDIT_FILTERS)
  filter: PronunciationAuditFilter = 'all';
}

export class RefreshPronunciationDto {
  @IsIn(PRONUNCIATION_PROVIDERS)
  provider!: PronunciationProvider;

  @IsIn(PRONUNCIATION_SCOPES)
  scope: PronunciationScope = 'all';
}

export class ManualPronunciationDto {
  @IsIn(['uk', 'us'])
  type!: 'uk' | 'us';

  @IsString()
  @MaxLength(200)
  @Transform(({ value }) => typeof value === 'string' ? value.trim() : value)
  ipa!: string;
}

export class NormalizePronunciationDto {
  @IsIn(['uk', 'us'])
  type!: 'uk' | 'us';
}

export class GeneratePronunciationAudioDto {
  @IsIn(['uk', 'us'])
  type!: 'uk' | 'us';

  @IsOptional()
  @IsIn(['female', 'male'])
  gender: 'female' | 'male' = 'female';
}

/** Authenticated user: ensure pronunciation audio exists (default US female). */
export class EnsurePronunciationAudioDto {
  @IsOptional()
  @IsIn(['uk', 'us'])
  type: 'uk' | 'us' = 'us';

  @IsOptional()
  @IsIn(['female', 'male'])
  gender: 'female' | 'male' = 'female';
}

/** Authenticated user: ensure one example sentence has playable audio. */
export class EnsureExampleAudioDto {
  @IsString()
  @MaxLength(500)
  @Transform(({ value }) => typeof value === 'string' ? value.trim() : value)
  text!: string;

  @IsOptional()
  @IsIn(['uk', 'us'])
  type: 'uk' | 'us' = 'us';

  @IsOptional()
  @IsIn(['female', 'male'])
  gender: 'female' | 'male' = 'female';
}

/** Authenticated: ensure playable audio for arbitrary insight example text (chunk/pattern). */
export class EnsurePhraseAudioDto {
  @IsString()
  @MaxLength(500)
  @Transform(({ value }) => typeof value === 'string' ? value.trim() : value)
  text!: string;

  @IsOptional()
  @IsIn(['uk', 'us'])
  type: 'uk' | 'us' = 'us';

  @IsOptional()
  @IsIn(['female', 'male'])
  gender: 'female' | 'male' = 'female';
}

export class LockHighConfidencePronunciationsDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @IsString({ each: true })
  @MaxLength(100, { each: true })
  words!: string[];
}

export class ClearPronunciationQueryDto {
  @IsIn(PRONUNCIATION_SCOPES)
  scope: PronunciationScope = 'all';
}
