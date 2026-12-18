import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

export const CLIENT_LOG_LEVELS = ['log', 'info', 'warn', 'error'] as const;
export type ClientLogLevel = (typeof CLIENT_LOG_LEVELS)[number];

export class ClientLogDeviceDto {
  @IsOptional()
  @IsString()
  @MaxLength(32)
  platform?: string;

  @IsOptional()
  @IsString()
  @MaxLength(128)
  deviceId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(128)
  deviceModel?: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  osVersion?: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  nativeVersion?: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  nativeBuild?: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  bundleVersion?: string;
}

export class ClientLogEntryDto {
  @IsOptional()
  @IsString()
  @MaxLength(64)
  ts?: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  seq?: number;

  @IsIn(CLIENT_LOG_LEVELS)
  level: ClientLogLevel;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  tag?: string;

  @IsString()
  message: string;

  @IsOptional()
  @IsString()
  @MaxLength(256)
  route?: string;
}

export class IngestClientLogsDto {
  @IsString()
  @MaxLength(128)
  sessionId: string;

  @IsOptional()
  @IsBoolean()
  isCrashRecovery?: boolean;

  @IsOptional()
  @ValidateNested()
  @Type(() => ClientLogDeviceDto)
  device?: ClientLogDeviceDto;

  @IsArray()
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => ClientLogEntryDto)
  entries: ClientLogEntryDto[];
}

export class ToggleClientLogDto {
  @IsBoolean()
  enabled: boolean;
}
