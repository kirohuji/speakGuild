import { IsIn, IsObject, IsOptional, IsString, MaxLength } from 'class-validator'

const SURFACES = ['practice', 'insight'] as const
const PRACTICE_TYPES = ['judgment_mismatch', 'bad_prompt_or_answer', 'bad_audio', 'broken_exercise'] as const
const INSIGHT_TYPES = ['bad_explanation', 'bad_examples', 'bad_word_audio', 'bad_example_audio'] as const

export const CONTENT_ISSUE_TYPES = [...PRACTICE_TYPES, ...INSIGHT_TYPES] as const

export class CreateContentIssueDto {
  @IsIn(SURFACES)
  surface!: 'practice' | 'insight'

  @IsIn(CONTENT_ISSUE_TYPES)
  issueType!: (typeof CONTENT_ISSUE_TYPES)[number]

  @IsOptional()
  @IsString()
  @MaxLength(500)
  summary?: string

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  userNote?: string

  @IsOptional()
  @IsString()
  sceneId?: string

  @IsOptional()
  @IsString()
  topicId?: string

  @IsOptional()
  @IsString()
  packId?: string

  @IsOptional()
  @IsString()
  contentKind?: string

  @IsOptional()
  @IsString()
  contentId?: string

  @IsOptional()
  @IsString()
  itemPath?: string

  @IsOptional()
  @IsObject()
  context?: Record<string, unknown>
}
