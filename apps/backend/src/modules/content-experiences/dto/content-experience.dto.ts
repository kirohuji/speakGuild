import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  MaxLength,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';

export const CONTENT_MODES = ['practice', 'writing', 'reading', 'listening', 'novel', 'story'] as const;

export class CreatePackageGroupDto {
  @IsString()
  slug: string;

  @IsString()
  name: string;

  @IsOptional()
  @IsString()
  description?: string;

  @IsOptional()
  @IsString()
  coverImage?: string;

  @IsOptional()
  @IsIn(CONTENT_MODES)
  contentMode?: typeof CONTENT_MODES[number];

  @IsOptional()
  @IsIn(['draft', 'published', 'archived'])
  status?: 'draft' | 'published' | 'archived';
}

export class UpdatePackageGroupDto {
  @IsOptional()
  @IsString()
  slug?: string;

  @IsOptional()
  @IsString()
  name?: string;

  @IsOptional()
  @IsString()
  description?: string;

  @IsOptional()
  @IsString()
  coverImage?: string;

  @IsOptional()
  @IsIn(CONTENT_MODES)
  contentMode?: typeof CONTENT_MODES[number];

  @IsOptional()
  @IsIn(['draft', 'published', 'archived'])
  status?: 'draft' | 'published' | 'archived';
}

export class AssignPackageGroupDto {
  @IsOptional()
  @IsString()
  groupId?: string | null;

  @IsOptional()
  @IsInt()
  @Min(0)
  sortOrder?: number;

  @IsOptional()
  @IsString()
  volumeLabel?: string;

  @IsOptional()
  @IsBoolean()
  requiredPrevious?: boolean;
}

export class AttachEpubDto {
  @IsString()
  assetId: string;
}

export class UpdateSceneKnowledgeDto {
  @IsArray()
  @IsString({ each: true })
  vocabularyIds: string[];

  @IsArray()
  @IsString({ each: true })
  chunkIds: string[];

  @IsArray()
  @IsString({ each: true })
  patternIds: string[];

  /** 存在引用冲突时仍保存：冲突材料降级为 review（复习复用），不作为新学目标 */
  @IsOptional()
  @IsBoolean()
  forceReview?: boolean;
}

export class SaveTopicSubmissionDto {
  @IsObject()
  response: Record<string, unknown>;

  @IsOptional()
  @IsIn(['draft', 'submitted', 'reviewed', 'completed'])
  status?: 'draft' | 'submitted' | 'reviewed' | 'completed';

  /** 关联当前 TopicSession，供统一 AI 评估精确读取本次提交。 */
  @IsOptional()
  @IsString()
  sessionId?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  revision?: number;
}

export class SaveNovelProgressDto {
  @IsObject()
  locator: Record<string, unknown>;

  @IsNumber()
  @Min(0)
  @Max(1)
  percentage: number;
}

export class GenerateWritingTopicDto {
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  instruction?: string;

  @IsOptional()
  @IsIn(['journal', 'message', 'email', 'paragraph', 'essay', 'dialogue', 'translation'])
  genre?: 'journal' | 'message' | 'email' | 'paragraph' | 'essay' | 'dialogue' | 'translation';

  @IsOptional()
  @IsIn(['zh_to_en', 'en_to_zh'])
  translationDirection?: 'zh_to_en' | 'en_to_zh';

  @IsOptional()
  @IsIn(['sentence', 'article'])
  translationScope?: 'sentence' | 'article';

  @IsOptional()
  @IsString()
  @MaxLength(10)
  difficulty?: string;

  @IsOptional()
  @IsInt()
  @Min(20)
  @Max(2000)
  minWords?: number;

  @IsOptional()
  @IsInt()
  @Min(20)
  @Max(3000)
  maxWords?: number;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  currentTitle?: string;

  @IsOptional()
  @IsString()
  @MaxLength(4000)
  currentPromptEn?: string;

  @IsOptional()
  @IsString()
  @MaxLength(12000)
  currentQuestionMarkdown?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(40)
  @IsString({ each: true })
  @MaxLength(200, { each: true })
  vocabulary?: string[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(30)
  @IsString({ each: true })
  @MaxLength(300, { each: true })
  chunks?: string[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  @MaxLength(300, { each: true })
  sentencePatterns?: string[];
}

export class GenerateReadingTopicDto {
  @IsOptional()
  @IsIn(['generate', 'format'])
  mode?: 'generate' | 'format';

  @IsOptional()
  @IsString()
  @MaxLength(20000)
  instruction?: string;

  @IsOptional()
  @IsString()
  @MaxLength(10)
  difficulty?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(12)
  questionCount?: number;

  @IsOptional()
  @IsInt()
  @Min(40)
  @Max(800)
  targetWordCount?: number;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  currentTitle?: string;

  @IsOptional()
  @IsString()
  @MaxLength(4000)
  currentPromptEn?: string;

  @IsOptional()
  @IsString()
  @MaxLength(12000)
  currentPassageMarkdown?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(40)
  @IsString({ each: true })
  @MaxLength(200, { each: true })
  vocabulary?: string[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(30)
  @IsString({ each: true })
  @MaxLength(300, { each: true })
  chunks?: string[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  @MaxLength(300, { each: true })
  sentencePatterns?: string[];
}

export class GenerateDialogueReferencesDto {
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  situation?: string;

  @IsArray()
  @ArrayMaxSize(8)
  turns: Array<{ aText?: string; hint?: string; referenceAnswer?: string; referenceExplanation?: string }>;

  @IsOptional()
  @IsString()
  @MaxLength(10)
  difficulty?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(40)
  @IsString({ each: true })
  @MaxLength(200, { each: true })
  vocabulary?: string[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(30)
  @IsString({ each: true })
  @MaxLength(300, { each: true })
  chunks?: string[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  @MaxLength(300, { each: true })
  sentencePatterns?: string[];

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  instruction?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(8)
  @IsString({ each: true })
  @MaxLength(40, { each: true })
  fields?: string[];
}

/** 对话 Markdown 润色入参（与 admin 导出格式一致） */
export class DialogueMarkdownAiDto {
  @IsString()
  @MaxLength(120000)
  markdown: string;
}

/** 教学文档生成的篇幅与补充要求。 */
export class TeachingDocumentGenerateOptionsDto {
  @IsOptional()
  @IsIn(['brief', 'standard', 'full'])
  length?: 'brief' | 'standard' | 'full';

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  instruction?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(8)
  @IsString({ each: true })
  @MaxLength(40, { each: true })
  sections?: string[];
}

/** 对话教学文档生成入参 */
export class GenerateDialogueTeachingDocumentDto extends TeachingDocumentGenerateOptionsDto {
  @IsString()
  @MaxLength(120000)
  markdown: string;
}

/** 普通写作题：根据题面及写作支架生成教学文档。 */
export class GenerateWritingTeachingDocumentDto extends TeachingDocumentGenerateOptionsDto {
  @IsString()
  @MaxLength(12000)
  questionMarkdown: string;

  @IsOptional() @IsString() @MaxLength(200)
  title?: string;
  @IsOptional() @IsString() @MaxLength(4000)
  description?: string;
  @IsOptional() @IsString() @MaxLength(10)
  difficulty?: string;
  @IsOptional() @IsString() @MaxLength(4000)
  promptEn?: string;
  @IsOptional() @IsString() @MaxLength(4000)
  promptZh?: string;
  @IsOptional() @IsIn(['journal', 'message', 'email', 'paragraph', 'essay'])
  genre?: 'journal' | 'message' | 'email' | 'paragraph' | 'essay';
  @IsOptional() @IsInt() @Min(1) @Max(3000)
  minWords?: number;
  @IsOptional() @IsInt() @Min(1) @Max(3000)
  maxWords?: number;
  @IsOptional() @IsString() @MaxLength(2000)
  situation?: string;
  @IsOptional() @IsString() @MaxLength(1000)
  audience?: string;
  @IsOptional() @IsString() @MaxLength(1000)
  purpose?: string;
  @IsOptional() @IsArray() @ArrayMaxSize(10) @IsString({ each: true }) @MaxLength(1000, { each: true })
  requirements?: string[];
  @IsOptional() @IsArray() @ArrayMaxSize(10) @IsString({ each: true }) @MaxLength(500, { each: true })
  rubric?: string[];
  @IsOptional() @IsString() @MaxLength(16000)
  referenceAnswer?: string;
  @IsOptional() @IsString() @MaxLength(16000)
  referenceExplanation?: string;
}

export class ReadingTeachingQuestionDto {
  @IsOptional()
  @IsString()
  @MaxLength(40)
  type?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  prompt?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(8)
  @IsString({ each: true })
  @MaxLength(500, { each: true })
  options?: string[];

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  answer?: string;

  @IsOptional()
  @IsString()
  @MaxLength(4000)
  evidence?: string;
}

/** 阅读题：根据材料正文与理解题生成教学文档 */
export class GenerateReadingTeachingDocumentDto extends TeachingDocumentGenerateOptionsDto {
  @IsString()
  @MaxLength(40000)
  passageMarkdown: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  title?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  source?: string;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  cefr?: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(20000)
  wordCount?: number;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => ReadingTeachingQuestionDto)
  questions?: ReadingTeachingQuestionDto[];
}

export class ListeningTeachingSentenceDto {
  @IsOptional()
  @IsString()
  @MaxLength(4000)
  text?: string;

  @IsOptional()
  @IsString()
  @MaxLength(4000)
  translation?: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  startMs?: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  endMs?: number;
}

/** 听力题：根据字幕生成教学文档，并回填基础话题字段 */
export class GenerateListeningTeachingDocumentDto extends TeachingDocumentGenerateOptionsDto {
  @IsOptional()
  @IsString()
  @MaxLength(200)
  title?: string;

  @IsOptional()
  @IsString()
  @MaxLength(4000)
  description?: string;

  @IsOptional()
  @IsString()
  @MaxLength(10)
  difficulty?: string;

  @IsOptional()
  @IsString()
  @MaxLength(4000)
  promptEn?: string;

  @IsOptional()
  @IsString()
  @MaxLength(4000)
  promptZh?: string;

  @IsOptional()
  @IsString()
  @MaxLength(50000)
  articleText?: string;

  @IsArray()
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => ListeningTeachingSentenceDto)
  sentences: ListeningTeachingSentenceDto[];
}

export class GenerateWritingSupportDto {
  @IsString()
  @MaxLength(12000)
  questionMarkdown: string;

  @IsIn(['journal', 'message', 'email', 'paragraph', 'essay'])
  genre: 'journal' | 'message' | 'email' | 'paragraph' | 'essay';

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  situation?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(8)
  @IsString({ each: true })
  requirements?: string[];

  @IsOptional()
  @IsString()
  @MaxLength(10)
  difficulty?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(40)
  @IsString({ each: true })
  vocabulary?: string[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(30)
  @IsString({ each: true })
  chunks?: string[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  sentencePatterns?: string[];

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  instruction?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(8)
  @IsString({ each: true })
  @MaxLength(40, { each: true })
  fields?: string[];
}

export class GenerateTranslationSupportDto {
  @IsIn(['zh_to_en', 'en_to_zh'])
  direction: 'zh_to_en' | 'en_to_zh';

  @IsOptional()
  @IsIn(['sentence', 'article'])
  scope?: 'sentence' | 'article';

  @IsOptional()
  @IsString()
  @MaxLength(300)
  sourceTitle?: string;

  @IsArray()
  @ArrayMaxSize(8)
  segments: Array<{ id?: string; source?: string; reference?: string; hint?: string; referenceExplanation?: string }>;

  @IsOptional()
  @IsString()
  @MaxLength(10)
  difficulty?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(40)
  @IsString({ each: true })
  @MaxLength(200, { each: true })
  vocabulary?: string[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(30)
  @IsString({ each: true })
  @MaxLength(300, { each: true })
  chunks?: string[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  @MaxLength(300, { each: true })
  sentencePatterns?: string[];

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  instruction?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(8)
  @IsString({ each: true })
  @MaxLength(40, { each: true })
  fields?: string[];
}

/** 翻译题：根据原文与参考译文生成教学文档 */
export class GenerateTranslationTeachingDocumentDto extends TeachingDocumentGenerateOptionsDto {
  @IsIn(['zh_to_en', 'en_to_zh'])
  direction: 'zh_to_en' | 'en_to_zh';

  @IsOptional()
  @IsIn(['sentence', 'article'])
  scope?: 'sentence' | 'article';

  @IsOptional()
  @IsString()
  @MaxLength(200)
  title?: string;

  @IsOptional()
  @IsString()
  @MaxLength(4000)
  description?: string;

  @IsOptional()
  @IsString()
  @MaxLength(10)
  difficulty?: string;

  @IsOptional()
  @IsString()
  @MaxLength(4000)
  promptEn?: string;

  @IsOptional()
  @IsString()
  @MaxLength(4000)
  promptZh?: string;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  sourceTitle?: string;

  @IsArray()
  @ArrayMaxSize(8)
  segments: Array<{ id?: string; source?: string; reference?: string; hint?: string; referenceExplanation?: string }>;
}
