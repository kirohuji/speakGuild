import { ArrayMaxSize, IsArray, IsBoolean, IsIn, IsInt, IsNumber, IsObject, IsOptional, IsString, MaxLength, Min } from 'class-validator';

export class DialogueTurnJudgeDto {
  @IsString()
  topicId: string;

  @IsString()
  @IsOptional()
  inputNodeId?: string;

  @IsString()
  npcText: string;

  @IsString()
  userText: string;

  @IsString()
  @IsOptional()
  expectedIntent?: string;

  @IsArray()
  @IsOptional()
  objectives?: string[];

  @IsArray()
  @IsOptional()
  targetChunks?: string[];

  @IsString()
  @IsOptional()
  mode?: string; // 'communicative' | 'targeted_output'

  @IsArray()
  @IsOptional()
  requiredChunks?: string[];

  @IsArray()
  @IsOptional()
  targetWords?: string[];

  @IsArray()
  @IsOptional()
  essentialSlots?: string[];

  @IsBoolean()
  @IsOptional()
  allowParaphrase?: boolean;
}

export class DialogueTurnJudgeResultDto {
  @IsString()
  intent: string;

  @IsBoolean()
  passed: boolean;

  @IsArray()
  objectiveCompleted: string[];

  @IsArray()
  chunksUsed: string[];

  @IsObject()
  inkVariables: Record<string, string | number | boolean>;

  @IsString()
  feedback: string;

  @IsNumber()
  confidence: number;
}

export class SceneRoleplayTurnDto {
  @IsString()
  characterName: string;

  @IsString()
  characterRole: string;

  @IsString()
  @IsOptional()
  characterPersonality?: string;

  @IsString()
  sceneTitle: string;

  @IsString()
  @IsOptional()
  scenePrompt?: string;

  @IsString()
  userText: string;

  @IsArray()
  @IsOptional()
  history?: Array<{ speaker: 'npc' | 'user'; text: string }>;

  @IsArray()
  @IsOptional()
  learningTargets?: Array<{
    id: string;
    type: 'vocabulary' | 'chunk' | 'pattern';
    text: string;
    meaning?: string;
  }>;
}

export class WarmupTurnJudgeDto {
  @IsIn(['chunk_substitution', 'vocab_drill', 'vocab_sentence_building', 'pattern_drill', 'sentence_decomposition'])
  stepType:
    | 'chunk_substitution'
    | 'vocab_drill'
    | 'vocab_sentence_building'
    | 'pattern_drill'
    | 'sentence_decomposition';

  @IsIn(['zh_to_en', 'en_to_zh'])
  @IsOptional()
  direction?: 'zh_to_en' | 'en_to_zh';

  @IsString()
  prompt: string;

  @IsString()
  @IsOptional()
  expectedAnswer?: string;

  @IsString()
  userAnswer: string;

  @IsString()
  @IsOptional()
  targetText?: string;

  @IsArray()
  @IsString({ each: true })
  @ArrayMaxSize(20)
  @IsOptional()
  requiredWords?: string[];

  @IsString()
  @IsOptional()
  targetMeaning?: string;

  /** Optional authored chunk_model frames; cloud also resolves these from the DB when omitted. */
  @IsArray()
  @IsOptional()
  @ArrayMaxSize(10)
  relatedChunkModels?: Array<{ structure: string; meaning?: string }>;
}

export class PlacementAssessmentAnswerDto {
  @IsString()
  promptId: string;

  @IsString()
  prompt: string;

  @IsString()
  answer: string;
}

export class PlacementAssessmentDto {
  @IsArray()
  @IsString({ each: true })
  learningGoals: string[];

  @IsArray()
  answers: PlacementAssessmentAnswerDto[];
}

export class GenerateDrillsDto {
  @IsString()
  type: 'chunk_substitution' | 'vocab_sentence_building' | 'sentence_decomposition' | 'pattern_drill';

  @IsString()
  keyword: string;

  @IsString()
  @IsOptional()
  meaning?: string;

  @IsString()
  @IsOptional()
  direction?: string;

  @IsString()
  @IsOptional()
  topicTitle?: string;

  @IsString()
  @IsOptional()
  difficulty?: string;

  @IsString()
  @IsOptional()
  kind?: string;

  @IsNumber()
  @IsOptional()
  count?: number;

  @IsArray()
  @IsString({ each: true })
  @IsOptional()
  chunks?: string[];

  @IsString()
  @IsOptional()
  sentence?: string;

  @IsString()
  @IsOptional()
  zh?: string;

  @IsBoolean()
  @IsOptional()
  generateSentence?: boolean;

  @IsBoolean()
  @IsOptional()
  generateHints?: boolean;

  @IsBoolean()
  @IsOptional()
  polish?: boolean;

  @IsNumber()
  @IsOptional()
  itemCount?: number;

  @IsArray()
  @IsOptional()
  items?: Array<{ zh?: string; en?: string; answer?: string; hint?: string }>;

  @IsObject()
  @IsOptional()
  materials?: {
    vocabs?: Array<{ id?: string; word?: string; meaning?: string }>;
    chunks?: Array<{ id?: string; text?: string; meaning?: string }>;
    patterns?: Array<{ id?: string; pattern?: string; meaning?: string }>;
  };

  @IsObject()
  @IsOptional()
  usedRefs?: {
    vocabIds?: string[];
    chunkIds?: string[];
    patternIds?: string[];
  };
}

export class GenerateWarmupPipelineDto {
  @IsString()
  @IsOptional()
  topicId?: string;

  @IsString()
  @IsOptional()
  topicTitle?: string;

  @IsString()
  @IsOptional()
  difficulty?: string;

  @IsObject()
  @IsOptional()
  materials?: {
    vocabs?: Array<{ id?: string; word?: string; meaning?: string; count?: number; tier?: 'core' | 'ext' | 'carry' }>;
    chunks?: Array<{ id?: string; text?: string; meaning?: string; count?: number }>;
    patterns?: Array<{ id?: string; pattern?: string; meaning?: string; count?: number }>;
    chunkModels?: Array<{
      id?: string;
      structure?: string;
      meaning?: string;
      notes?: string[];
      examples?: Array<{ id?: string; text?: string }>;
    }>;
  };

  @IsObject()
  @IsOptional()
  structure?: {
    zhToEnItems?: number;
    enToZhItems?: number;
    patternItems?: number;
    expansionUnits?: number;
    steps?: number;
    totalItems?: number;
  };

  /**
   * 学习包组顺序约束（M2）：
   * 后端优先根据 sceneId 查引用表计算整组上下文；
   * excludedMaterialIds / reviewMaterialIds 作为显式兜底。
   */
  @IsObject()
  @IsOptional()
  constraints?: {
    sceneId?: string;
    excludedMaterialIds?: string[];
    reviewMaterialIds?: string[];
    difficulty?: string;
  };

  @IsArray()
  @IsOptional()
  previousPipeline?: Array<Record<string, unknown>>;

  /** coverage=补缺口；example_variation=按参考例句变式；practice_expand=基于现有合格题扩展题型与句型搭配。 */
  @IsOptional()
  @IsIn(['coverage', 'example_variation', 'practice_expand'])
  generationMode?: 'coverage' | 'example_variation' | 'practice_expand';

  @IsArray()
  @IsOptional()
  @ArrayMaxSize(12)
  @IsString({ each: true })
  @MaxLength(500, { each: true })
  exampleSentences?: string[];

  @IsInt()
  @IsOptional()
  @Min(1)
  requestedGroupCount?: number;

  /** 扩展时优先补齐的结构缺口。 */
  @IsOptional()
  @IsIn(['zh_to_en', 'en_to_zh', 'pattern_drill'])
  expandFocus?: 'zh_to_en' | 'en_to_zh' | 'pattern_drill';
}

export class BindWarmupMaterialRefsDto {
  @IsString()
  @IsOptional()
  topicTitle?: string;

  @IsString()
  @IsOptional()
  difficulty?: string;

  @IsArray()
  pipeline: Array<Record<string, unknown>>;

  @IsObject()
  @IsOptional()
  materials?: {
    vocabs?: Array<{ id?: string; word?: string; meaning?: string }>;
    chunks?: Array<{ id?: string; text?: string; meaning?: string }>;
    patterns?: Array<{ id?: string; pattern?: string; meaning?: string }>;
  };
}
