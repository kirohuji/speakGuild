import {
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Min,
} from 'class-validator';

export const APP_RELEASE_PLATFORMS = [
  'android',
  'windows',
  'mac_arm64',
  'mac_x64',
] as const;

export type AppReleasePlatform = (typeof APP_RELEASE_PLATFORMS)[number];

export class CreateAppReleaseDto {
  @IsIn(APP_RELEASE_PLATFORMS)
  platform: AppReleasePlatform;

  @IsString()
  @Matches(/^\d+\.\d+\.\d+$/, { message: 'version 必须是 x.y.z' })
  version: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  versionCode?: number;

  @IsString()
  assetId: string;

  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @IsOptional()
  @IsString()
  releaseNotes?: string;
}

export class UpdateAppReleaseDto {
  @IsOptional()
  @IsInt()
  @Min(1)
  versionCode?: number;

  @IsOptional()
  @IsString()
  assetId?: string;

  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @IsOptional()
  @IsString()
  releaseNotes?: string;
}
