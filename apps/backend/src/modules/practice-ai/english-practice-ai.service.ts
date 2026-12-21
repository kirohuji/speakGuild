import { buildWarmupJudgeSystem, warmupJudgeSchema, resolveWarmupAssessment, type WarmupAssessment } from './prompts/warmup-judge.prompt';
import {
  answersMatchExpected,
  buildWarmupJudgePromptPayload,
  resolveWarmupJudgeTarget,
  structureFitsReference,
  type RelatedChunkModel,
} from './warmup-judge-target';
import { BadRequestException, Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { generateObject, generateText } from 'ai';
import { z } from 'zod';
import { BindWarmupMaterialRefsDto, DialogueTurnJudgeDto, SceneRoleplayTurnDto, WarmupTurnJudgeDto } from './dto/english-feedback.dto';
import { PrismaService } from '../../common/prisma/prisma.service';
import { AiQuotaService } from '../../common/ai-quota/ai-quota.service';
import { LlmChatClient } from '../../common/llm/llm-chat.client';
import { LlmProviderFactory, type LlmConfig } from '../../common/llm/llm-provider.factory';
import { AiModelService } from '../ai-model/ai-model.service';
import {
  WARMUP_PIPELINE_ALIGNMENT_SYSTEM_PROMPT,
  buildWarmupPipelineAlignmentPrompt,
} from './prompts/warmup-pipeline.prompt';
import {
  DRILL_HINT_OUTPUT_REQUIREMENT,
  DRILL_HINT_WRITING_RULES,
  DRILL_TRANSLATION_ITEM_CONTRACT,
  buildDrillHintsSystemPrompt,
} from './prompts/drill-hints.prompt';
import { englishTextUsesPhrase, englishTextUsesTarget, englishWordsMatch } from './english-material-match';
const PLACEMENT_GOAL_PACKAGE_TYPES: Record<string, string> = {
  foundation_start: 'foundation',
  daily_scenes: 'daily',
  exam_ielts: 'exam',
  story_roleplay: 'story',
  course_system: 'course',
};

type PlacementSceneBase = {
  id: string;
  packageType: unknown;
  requiredOutputLevel: string;
  _count: { trainingTopics: number; storyEpisodes: number };
};

type DrillGenerationDto = {
  type: 'chunk_substitution' | 'vocab_sentence_building' | 'sentence_decomposition' | 'pattern_drill';
  keyword: string;
  meaning?: string;
  direction?: string;
  kind?: string;
  count?: number;
  chunks?: string[];
  topicTitle?: string;
  difficulty?: string;
  sentence?: string;
  zh?: string;
  generateSentence?: boolean;
  generateHints?: boolean;
  polish?: boolean;
  itemCount?: number;
  items?: Array<{ zh?: string; en?: string; answer?: string; hint?: string }>;
  materials?: {
    vocabs?: Array<{ id?: string; word?: string; meaning?: string }>;
    chunks?: Array<{ id?: string; text?: string; meaning?: string }>;
    patterns?: Array<{ id?: string; pattern?: string; meaning?: string }>;
  };
  usedRefs?: {
    vocabIds?: string[];
    chunkIds?: string[];
    patternIds?: string[];
  };
};

type WarmupPipelineQualityDto = {
  pipeline?: Array<Record<string, unknown>>;
  topicTitle?: string;
  difficulty?: string;
};

const WARMUP_PIPELINE_MAX_OUTPUT_TOKENS = 20_000;

@Injectable()
export class EnglishPracticeAiService {
  private readonly logger = new Logger(EnglishPracticeAiService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly quotaService: AiQuotaService,
    private readonly llmFactory: LlmProviderFactory,
    private readonly llmChat: LlmChatClient,
    private readonly aiModel: AiModelService,
  ) {}

  private async getLlmConfigOrThrow() {
    const config = await this.aiModel.getLlmConfig();
    if (!config.apiKey) throw new BadRequestException('未配置 LLM API Key');
    return config;
  }

  private async getProvider() {
    const config = await this.getLlmConfigOrThrow();
    const model = this.llmFactory.create(config);
    return () => model;
  }

  async getLlmRuntime() {
    const config = await this.getLlmConfigOrThrow();
    const model = this.llmFactory.create(config);
    return { config, provider: () => model };
  }

  private parseLevel(value: unknown) {
    const match = String(value ?? '').match(/L[1-5]/i);
    return match ? match[0].toUpperCase() : 'L1';
  }

  extractJson(text: string) {
    return text.match(/```json\s*([\s\S]*?)\s*```/)?.[1] ?? text;
  }

  prefersNativeWarmupJson(config: LlmConfig) {
    return this.llmChat.prefersNativeJsonMode(config);
  }

  /**
   * 长 JSON 流水线：通过 LlmChatClient + Adapter，避免业务层写厂商字段。
   */
  async generateHybridWarmupPipeline(config: LlmConfig, system: string, prompt: string, temperature = 0.35) {
    let lastError: unknown = null;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        this.logger.log(`[warmup-ai] JSON request provider=${config.provider} attempt=${attempt + 1} systemChars=${system.length} promptChars=${prompt.length} maxTokens=${WARMUP_PIPELINE_MAX_OUTPUT_TOKENS}`);
        const result = await this.llmChat.completeJson({
          config,
          system,
          prompt: `${prompt}\n\nReturn one complete JSON object only: {"pipeline":[...]}. Do not truncate any string or array.`,
          temperature: attempt === 0 ? temperature : 0,
          maxTokens: WARMUP_PIPELINE_MAX_OUTPUT_TOKENS,
        });
        if (!result.text) {
          throw new Error(`LLM JSON output was empty; finish_reason=${result.finishReason}, reasoningChars=${result.reasoningChars}`);
        }
        if (result.finishReason === 'length') {
          throw new Error(`LLM JSON output was truncated; finish_reason=length, chars=${result.text.length}`);
        }

        let parsed: unknown;
        try {
          parsed = JSON.parse(this.extractJson(result.text).trim());
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          throw new Error(`LLM JSON output was invalid; finish_reason=${result.finishReason}, chars=${result.text.length}, error=${message}`);
        }
        if (!parsed || typeof parsed !== 'object' || !Array.isArray((parsed as { pipeline?: unknown }).pipeline)) {
          throw new Error(`LLM JSON output schema mismatch; expected pipeline array, finish_reason=${result.finishReason}`);
        }
        return (parsed as { pipeline: Array<Record<string, unknown>> }).pipeline;
      } catch (error) {
        lastError = error;
      }
    }
    throw lastError instanceof Error ? lastError : new Error(String(lastError));
  }

  private async generateHybridWarmupQualityReview(config: LlmConfig, system: string, prompt: string) {
    let lastError: unknown = null;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const result = await this.llmChat.completeJson({
          config,
          system,
          prompt: `${prompt}\n\nReturn one complete JSON object only: {"reviews":[]}. Do not truncate any string or object.`,
          temperature: attempt === 0 ? 0.1 : 0,
          maxTokens: 12_000,
        });
        if (!result.text) throw new Error(`LLM quality JSON was empty; finish_reason=${result.finishReason}`);
        if (result.finishReason === 'length') throw new Error(`LLM quality JSON was truncated; finish_reason=length`);
        const parsed = JSON.parse(this.extractJson(result.text).trim()) as { reviews?: unknown };
        if (!Array.isArray(parsed.reviews)) throw new Error('LLM quality JSON schema mismatch; expected reviews array');
        return parsed as { reviews: any[] };
      } catch (error) {
        lastError = error;
      }
    }
    throw lastError instanceof Error ? lastError : new Error(String(lastError));
  }

  private normalizeLearningGoals(goals?: string[]) {
    const aliases: Record<string, string> = {
      arrival_roots: 'daily_scenes',
      daily_hustle: 'daily_scenes',
      people: 'daily_scenes',
      work_study: 'course_system',
      crisis_mode: 'daily_scenes',
      out_about: 'daily_scenes',
    };
    const valid = new Set(['foundation_start', 'daily_scenes', 'exam_ielts', 'story_roleplay', 'course_system']);
    return [...new Set((goals ?? [])
      .map((goal) => aliases[String(goal).trim()] ?? String(goal).trim())
      .filter((goal) => valid.has(goal)))]
      .slice(0, 3);
  }

  private levelToNumber(level: unknown) {
    const parsed = Number.parseInt(this.parseLevel(level).slice(1), 10);
    return Number.isFinite(parsed) ? parsed : 1;
  }

  private hashString(value: string) {
    let hash = 0;
    for (let i = 0; i < value.length; i += 1) {
      hash = ((hash << 5) - hash + value.charCodeAt(i)) | 0;
    }
    return Math.abs(hash);
  }

  private buildGoalPackageWeights(goals: string[]) {
    const weights = new Map<string, number>();
    goals.forEach((goal, index) => {
      const packageType = PLACEMENT_GOAL_PACKAGE_TYPES[goal];
      if (!packageType) return;
      weights.set(packageType, (weights.get(packageType) ?? 0) + (index === 0 ? 4 : index === 1 ? 2 : 1));
    });
    return weights;
  }

  private rankPlacementScenes<T extends PlacementSceneBase>(params: {
    scenes: T[];
    goals: string[];
    outputLevel: string;
    aiRecommendedIds: Set<string>;
    userId: string;
  }) {
    const packageWeights = this.buildGoalPackageWeights(params.goals);
    const targetLevel = this.levelToNumber(params.outputLevel);

    return [...params.scenes].sort((a, b) => {
      const score = (scene: T) => {
        const packageType = String(scene.packageType);
        const goalScore = packageWeights.size ? packageWeights.get(packageType) ?? 0 : 1;
        const levelDistance = Math.abs(this.levelToNumber(scene.requiredOutputLevel) - targetLevel);
        const levelScore = Math.max(0, 3 - levelDistance);
        const contentScore = Math.min(scene._count.trainingTopics + scene._count.storyEpisodes, 8) * 0.15;
        const aiScore = params.aiRecommendedIds.has(scene.id) ? 0.75 : 0;
        const tieBreaker = (this.hashString(`${params.userId}:${params.goals.join(',')}:${scene.id}`) % 1000) / 10000;
        return goalScore * 3 + levelScore + contentScore + aiScore + tieBreaker;
      };
      return score(b) - score(a);
    });
  }

  private selectPlacementRecommendations<T extends PlacementSceneBase>(params: {
    scenes: T[];
    goals: string[];
    outputLevel: string;
    aiRecommendedIds: Set<string>;
    userId: string;
  }) {
    const rankedScenes = this.rankPlacementScenes(params);
    const preferredPackageTypes = [...new Set(params.goals.map((goal) => PLACEMENT_GOAL_PACKAGE_TYPES[goal]).filter(Boolean))];
    const selected: typeof rankedScenes = [];
    const selectedIds = new Set<string>();

    for (const packageType of preferredPackageTypes) {
      if (selected.length >= 3) break;
      const scene = rankedScenes.find((item) => String(item.packageType) === packageType && !selectedIds.has(item.id));
      if (!scene) continue;
      selected.push(scene);
      selectedIds.add(scene.id);
    }

    for (const scene of rankedScenes) {
      if (selected.length >= 3) break;
      if (selectedIds.has(scene.id)) continue;
      selected.push(scene);
      selectedIds.add(scene.id);
    }

    return selected;
  }

  async assessPlacement(
    dto: {
      learningGoals: string[];
      answers: Array<{ promptId: string; prompt: string; answer: string }>;
    },
    userId: string,
  ) {
    const provider = await this.getProvider();
    const cleanGoals = this.normalizeLearningGoals(dto.learningGoals);
    const cleanAnswers = (dto.answers ?? [])
      .map((answer) => ({
        promptId: String(answer.promptId ?? ''),
        prompt: String(answer.prompt ?? '').trim(),
        answer: String(answer.answer ?? '').trim(),
      }))
      .filter((answer) => answer.prompt && answer.answer)
      .slice(0, 5);

    const scenes = await this.prisma.scene.findMany({
      select: {
        id: true,
        packageType: true,
        title: true,
        location: true,
        description: true,
        requiredOutputLevel: true,
        requiredUserLevel: true,
        category: { select: { name: true } },
        _count: { select: { trainingTopics: true, storyEpisodes: true } },
        trainingTopics: {
          select: { title: true, difficulty: true },
          orderBy: { sortOrder: 'asc' },
          take: 4,
        },
      },
      orderBy: { createdAt: 'asc' },
      take: 80,
    });

    const preferredPackageTypes = [...new Set(cleanGoals.map((goal) => PLACEMENT_GOAL_PACKAGE_TYPES[goal]).filter(Boolean))];

    const candidateText = scenes.map((scene, index) => [
      `${index + 1}. id=${scene.id}`,
      `packageType=${scene.packageType}`,
      `title=${scene.title}`,
      `category=${scene.category?.name ?? 'uncategorized'}`,
      `location=${scene.location}`,
      `requiredOutputLevel=${scene.requiredOutputLevel}`,
      `description=${scene.description ?? ''}`,
      `topics=${scene.trainingTopics.map((topic) => `${topic.title}(${topic.difficulty})`).join(' / ')}`,
    ].join(' | ')).join('\n');

    const system = `You are an English speaking placement assessor for a mobile learning app.
Evaluate the learner's written/voice-transcribed answers as speaking output evidence.
Return only JSON. Be practical, concise, and learner-friendly.

Level rubric:
- L1: short phrases/simple sentences; can handle greetings, ordering, basic needs.
- L2: can complete basic real-life tasks like check-in, shopping, appointments, simple problems.
- L3: can explain reasons, preferences, simple conflicts, and keep a short conversation coherent.
- L4: can negotiate, persuade, describe tradeoffs, and express more complex opinions.
- L5: can discuss open-ended topics naturally with nuance and strong control.

Important separation:
- Decide outputLevel from the learner's answer quality only. Do not raise or lower the level because of selected goals.
- Use selected goals only for recommendationReason, nextStep, and suggested unit ids.

Recommend learning units from the provided candidate list only. Use exact candidate ids.`;

    const user = `## Learner goals
${cleanGoals.length ? cleanGoals.join(', ') : 'not specified'}

## Preferred package types inferred from goals
${preferredPackageTypes.length ? preferredPackageTypes.join(', ') : 'not specified'}

## Assessment answers
${cleanAnswers.map((answer, index) => `Task ${index + 1}: ${answer.prompt}\nLearner: ${answer.answer}`).join('\n\n')}

## Candidate learning units
${candidateText || 'No candidates'}

Return this exact JSON shape:
{
  "outputLevel": "L1|L2|L3|L4|L5",
  "confidence": 0.72,
  "summary": "中文，2句话总结当前输出能力",
  "strengths": ["中文优势1", "中文优势2"],
  "improvements": ["中文改进1", "中文改进2"],
  "recommendedUnitIds": ["candidate scene id", "candidate scene id", "candidate scene id"],
  "recommendationReason": "中文说明为什么推荐这些学习包",
  "nextStep": "中文的一句话下一步建议"
}`;

    const result = await generateText({
      model: provider(),
      system,
      prompt: user,
      temperature: 0.25,
      maxOutputTokens: 1800,
    });

    if (result.usage) {
      this.quotaService.recordTokens(userId, result.usage.totalTokens ?? 0);
    }

    let parsed: any = null;
    try {
      parsed = JSON.parse(this.extractJson(result.text));
    } catch {
      parsed = null;
    }

    const recommendedIdValues: string[] = Array.isArray(parsed?.recommendedUnitIds)
      ? parsed.recommendedUnitIds.map((id: unknown) => String(id))
      : [];
    const recommendedIds = new Set<string>(recommendedIdValues);
    const fallbackLevel = cleanAnswers.some((answer) => answer.answer.length > 120) ? 'L3' : cleanAnswers.some((answer) => answer.answer.length > 50) ? 'L2' : 'L1';
    const outputLevel = this.parseLevel(parsed?.outputLevel ?? fallbackLevel);
    const recommendedScenes = this.selectPlacementRecommendations({
      scenes,
      goals: cleanGoals,
      outputLevel,
      aiRecommendedIds: recommendedIds,
      userId,
    });
    const finalRecommendedUnits = recommendedScenes.map((scene) => ({
      id: scene.id,
      packageType: String(scene.packageType),
      title: scene.title,
      categoryName: scene.category?.name ?? 'uncategorized',
      location: scene.location,
      description: scene.description,
      requiredOutputLevel: scene.requiredOutputLevel,
      topicCount: scene._count.trainingTopics,
      scriptCount: scene._count.storyEpisodes,
    }));

    const analysis = {
      outputLevel,
      confidence: Number(parsed?.confidence ?? 0.6),
      summary: String(parsed?.summary ?? '已根据你的测评回答生成初步画像。'),
      strengths: Array.isArray(parsed?.strengths) ? parsed.strengths.map(String).slice(0, 4) : [],
      improvements: Array.isArray(parsed?.improvements) ? parsed.improvements.map(String).slice(0, 4) : [],
      recommendationReason: String(parsed?.recommendationReason ?? '这些学习包和你的目标与当前输出水平相对匹配。'),
      nextStep: String(parsed?.nextStep ?? '建议先完成一个推荐学习包中的对话任务。'),
      recommendedUnits: finalRecommendedUnits,
      raw: result.text,
    };

    const outputLevelDetail = {
      source: 'ai_placement_assessment',
      assessedAt: new Date().toISOString(),
      confidence: analysis.confidence,
      summary: analysis.summary,
      strengths: analysis.strengths,
      improvements: analysis.improvements,
      recommendationReason: analysis.recommendationReason,
      nextStep: analysis.nextStep,
      recommendedUnits: finalRecommendedUnits.map((unit) => ({
        id: unit.id,
        packageType: unit.packageType,
        title: unit.title,
        requiredOutputLevel: unit.requiredOutputLevel,
      })),
      primaryGoal: cleanGoals[0] ?? null,
      preferredPackageTypes,
      recommendationStrategy: 'answer_level_plus_weighted_goal_mix',
      answers: cleanAnswers.map((answer) => ({
        promptId: answer.promptId,
        prompt: answer.prompt,
        answer: answer.answer,
      })),
    };

    await this.prisma.user.update({
      where: { id: userId },
      data: {
        outputLevel,
        learningGoals: cleanGoals,
        outputLevelDetail,
      },
    });

    return {
      outputLevel,
      learningGoals: cleanGoals,
      outputLevelDetail,
      analysis,
    };
  }

  /** 单轮 NPC 对话输入判定：把开放式用户输入转换为 Ink 可消费的变量 */
  async judgeDialogueTurn(dto: DialogueTurnJudgeDto, userId?: string) {
    const provider = await this.getProvider();
    const objectives = dto.objectives?.length ? dto.objectives : ['respond_to_npc'];
    const targetChunks = dto.targetChunks ?? [];
    const mode = dto.mode ?? 'communicative';
    const requiredChunks = dto.requiredChunks ?? [];
    const targetWords = dto.targetWords ?? [];
    const essentialSlots = dto.essentialSlots ?? [];

    let system = `You evaluate one turn in an English speaking practice dialogue.
Return only JSON. Be practical, learner-friendly, and tolerant of normal learner variation.

The "passed" field answers only this question: did the learner communicate the expected intent clearly enough for the NPC to understand and continue the conversation?

Evaluation rules:
- Pass when the required information or communicative intent is conveyed, even if the learner does not use a suggested target chunk.
- Pass when the learner uses a natural paraphrase, a different sentence pattern, or a slightly incomplete but understandable sentence.
- Minor grammar, spelling, punctuation, capitalization, or speech-to-text errors must not cause failure when the meaning is clear.
- Target chunks are optional learning suggestions. Track naturally used chunks in "chunksUsed", but never require exact wording and never fail a turn only because no target chunk was used.
- Count a target chunk as used when the learner uses its recognizable structure with reasonable substitutions or minor learner errors. Return the canonical target chunk text from the provided list.
- Mark "passed" false only when the response is off-topic, too vague to satisfy the intent, missing essential requested information, or genuinely hard to understand.
- Keep "objectiveCompleted" separate from "chunksUsed". An objective can be completed with zero chunks used.

Determine the user's intent, completed objectives, and naturally used target chunks.
Use short snake_case strings for intent and Ink variables.

## Correction & Retry
When the learner's response is understandable but unnatural:
1. Set "passed" to true (communication succeeded).
2. Provide a natural "correction" version.
3. Provide a more fluent "upgraded" version.
4. Set "retryRequired" to true, with a friendly "retryPrompt".
5. Identify one "focusChunk" the learner should practice.
6. List grammar issues in "grammarIssues". Be concise (1-3 items max).`;

    if (mode === 'targeted_output') {
      system += `

## Targeted Output Mode

When mode is "targeted_output", evaluate only the targets provided in the request.

- If requiredChunks are provided, the learner should use one of them or a clear equivalent structure.
- If targetWords are provided, check whether the learner naturally used those words or close inflected forms.
- If essentialSlots are provided, check whether the required meaning/content was expressed.
- Return targetWordsUsed as the target words used naturally.
- Return missingTargets as required chunks, target words, or slots that were not expressed.
- If any required target is missing, mark "passed": false unless allowParaphrase is true and the learner expressed the same meaning naturally.`;
    }

    let user = `## Context
Input node: ${dto.inputNodeId ?? 'unknown'}
Expected intent: ${dto.expectedIntent ?? 'infer_from_context'}
Judge mode: ${mode}
NPC says: ${dto.npcText}

## Practice objectives
${objectives.map((item, index) => `${index + 1}. ${item}`).join('\n')}

## Target chunks
${targetChunks.length ? targetChunks.join('\n') : 'None'}`;

    if (requiredChunks.length) {
      user += `\n\n## Required Chunks (targeted output)
${requiredChunks.join('\n')}`;
    }
    if (targetWords.length) {
      user += `\n\n## Target Words (targeted output)
${targetWords.join('\n')}`;
    }
    if (essentialSlots.length) {
      user += `\n\n## Essential Slots (targeted output)
${essentialSlots.join('\n')}`;
    }

    user += `\n\n## User response
${dto.userText}

Return this exact JSON shape:
{
  "intent": "short_snake_case_intent",
  "passed": true,
  "objectiveCompleted": ["objective text from the list"],
  "chunksUsed": ["target chunk text from the list"],
  "targetWordsUsed": ["target word used naturally"],
  "missingTargets": ["required target not expressed"],
  "inkVariables": {
    "objective_done": true,
    "user_intent": "short_snake_case_intent",
    "needs_retry": false
  },
  "feedback": "中文一句话反馈",
  "confidence": 0.86,
  "correction": "natural correction version or null",
  "upgraded": "more fluent version or null",
  "retryRequired": false,
  "retryPrompt": "friendly retry prompt in Chinese or null",
  "focusChunk": "chunk to focus on or null",
  "grammarIssues": [{"type": "grammar|collocation|chinglish|unnatural", "original": "...", "correction": "..."}]
}

Before returning JSON, check that "passed" reflects communicative success rather than target-chunk matching.
For correction/upgraded/retryRequired: only populate these when the response is understandable but unnatural. Omit or set to null when not applicable.`;

    const result = await generateText({
      model: provider(),
      system,
      prompt: user,
      temperature: 0.2,
      maxOutputTokens: 1200,
    });

    // 记录 token 消耗
    if (userId && result.usage) {
      this.quotaService.recordTokens(userId, result.usage.totalTokens ?? 0)
    }

    const jsonText = result.text.match(/```json\s*([\s\S]*?)\s*```/)?.[1] ?? result.text;
    try {
      const parsed = JSON.parse(jsonText);
      const intent = String(parsed.intent || dto.expectedIntent || 'unknown');
      const passed = Boolean(parsed.passed);
      return {
        intent,
        passed,
        objectiveCompleted: Array.isArray(parsed.objectiveCompleted) ? parsed.objectiveCompleted : [],
        chunksUsed: Array.isArray(parsed.chunksUsed) ? parsed.chunksUsed : [],
        targetWordsUsed: Array.isArray(parsed.targetWordsUsed) ? parsed.targetWordsUsed : [],
        missingTargets: Array.isArray(parsed.missingTargets) ? parsed.missingTargets : [],
        inkVariables: {
          ...(parsed.inkVariables && typeof parsed.inkVariables === 'object' ? parsed.inkVariables : {}),
          objective_done: passed,
          user_intent: intent,
          needs_retry: !passed,
        },
        feedback: String(parsed.feedback || ''),
        confidence: Number(parsed.confidence ?? 0),
        correction: parsed.correction || null,
        upgraded: parsed.upgraded || null,
        retryRequired: Boolean(parsed.retryRequired),
        retryPrompt: parsed.retryPrompt || null,
        focusChunk: parsed.focusChunk || null,
        grammarIssues: Array.isArray(parsed.grammarIssues) ? parsed.grammarIssues : [],
        raw: result.text,
      };
    } catch {
      const fallbackIntent = dto.expectedIntent || 'unknown';
      return {
        intent: fallbackIntent,
        passed: false,
        objectiveCompleted: [],
        chunksUsed: [],
        targetWordsUsed: [],
        missingTargets: targetWords.length ? [...targetWords] : [],
        inkVariables: {
          objective_done: false,
          user_intent: fallbackIntent,
          needs_retry: true,
        },
        feedback: '暂时无法稳定判断这一轮回答，请再试一次。',
        confidence: 0,
        correction: null,
        upgraded: null,
        retryRequired: false,
        retryPrompt: null,
        focusChunk: null,
        grammarIssues: [],
        raw: result.text,
      };
    }
  }

  // z.enum 会触发 AI SDK generateObject 泛型推导爆栈 (TS2589)，调用处用 as any 绕过


  private drillHintsSchema = z.object({
    hints: z.array(z.string()),
  });

  private normalizeDrillHints(hints: unknown, dto: {
    type: 'chunk_substitution' | 'vocab_sentence_building' | 'sentence_decomposition' | 'pattern_drill';
    keyword: string;
    direction?: string;
    itemCount?: number;
    items?: Array<{ zh?: string; en?: string; answer?: string; hint?: string }>;
  }) {
    const itemCount = dto.items?.length || dto.itemCount || 0;
    const normalized = Array.isArray(hints)
      ? hints.map((hint) => String(hint ?? '').trim())
      : [];
    const fallback = this.buildFallbackDrillHints(dto);
    return Array.from({ length: itemCount }, (_, index) => {
      const item = dto.items?.[index] ?? {};
      return this.sanitizeGeneratedHint(normalized[index] || fallback[index] || '', dto, item);
    });
  }

  private parseDrillHintText(text: string) {
    const cleaned = this.extractJson(text).trim();
    try {
      const parsed = JSON.parse(cleaned);
      const result = this.drillHintsSchema.safeParse(parsed);
      if (result.success) return result.data.hints;
    } catch {
      // Fall through to line-based parsing. Some providers truncate or mangle JSON.
    }

    const lines = text
      .replace(/```[\s\S]*?```/g, (block) => block.replace(/```[a-z]*\n?/gi, '').replace(/```/g, ''))
      .split(/\r?\n/)
      .map((line) => line
        .trim()
        .replace(/^[-*]\s*/, '')
        .replace(/^(?:HINT\s*)?\d+[\).:：]\s*/i, '')
        .replace(/^["'“”]+|["'“”]+$/g, '')
        .trim())
      .filter((line) => (
        line
        && !/^\{|\}|\[|\]$/.test(line)
        && !/^["']?hints?["']?\s*[:：]?$/i.test(line)
        && !/^"hints"\s*:\s*\[?$/i.test(line)
      ));

    if (lines.length) return lines;

    const quoted = [...text.matchAll(/"([^"\n]{6,})"/g)]
      .map((match) => match[1].trim())
      .filter((value) => value && value !== 'hints');
    return quoted;
  }

  private async generateDrillHintsObject(params: {
    config: LlmConfig;
    provider: () => ReturnType<LlmProviderFactory['create']>;
    system: string;
    prompt: string;
    dto: DrillGenerationDto;
  }) {
    const maxOutputTokens = Math.max(1000, (params.dto.items?.length ?? params.dto.itemCount ?? 4) * 180);
    if (this.llmChat.prefersNativeJsonMode(params.config)) {
      let lastError: unknown = null;
      for (let attempt = 0; attempt < 2; attempt += 1) {
        try {
          const chatResult = await this.llmChat.completeJson({
            config: params.config,
            system: params.system,
            prompt: `${params.prompt}\n\nReturn a complete JSON object only. It must start with {"hints":[ and must be valid JSON.`,
            temperature: attempt === 0 ? 0.2 : 0,
            maxTokens: maxOutputTokens,
          });
          if (!chatResult.text) {
            throw new Error(`LLM JSON output was empty; finish_reason=${chatResult.finishReason}`);
          }
          const parsed = JSON.parse(this.extractJson(chatResult.text).trim());
          const result = this.drillHintsSchema.safeParse(parsed);
          if (!result.success) throw new Error(`LLM JSON output schema mismatch: ${result.error.message}`);
          return result.data;
        } catch (error) {
          lastError = error;
        }
      }
      throw lastError instanceof Error ? lastError : new Error(String(lastError));
    }

    const result = await generateObject({
      model: params.provider(),
      system: params.system,
      prompt: params.prompt,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      schema: this.drillHintsSchema as any,
      temperature: 0.6,
      maxOutputTokens,
    });
    return result.object as { hints: string[] };
  }

  /** 从英文句中提取非目标支撑词，用作精简 hint（just / usually; at nine）。 */
  private extractNonTargetHintTips(english: string, target: string) {
    const wordsOf = (value: string) => value.toLowerCase().replace(/[’‘]/g, "'").match(/[a-z]+(?:'[a-z]+)?/g) ?? [];
    const targetSet = new Set(wordsOf(target));
    const stop = new Set([
      'i', 'me', 'my', 'you', 'your', 'he', 'him', 'his', 'she', 'her', 'it', 'its',
      'we', 'us', 'our', 'they', 'them', 'their', 'a', 'an', 'the', 'to', 'of', 'in',
      'on', 'at', 'for', 'and', 'or', 'but', 'with', 'from', 'this', 'that', 'these',
      'those', 'is', 'am', 'are', 'was', 'were', 'be', 'been', 'do', 'does', 'did',
      'have', 'has', 'had', 'will', 'would', 'can', 'could', 'should', 'may', 'might',
    ]);
    const preferred = new Set([
      'just', 'finally', 'usually', 'always', 'really', 'still', 'already', 'yet',
      'first', 'then', 'later', 'today', 'tomorrow', 'yesterday', 'please', 'sorry',
      'once', 'again', 'more', 'only', 'early', 'soon', 'never', 'ever', 'often',
      'sometimes', 'carefully', 'accidentally', 'eventually', 'seriously',
    ]);
    const tips: string[] = [];
    const push = (tip: string) => {
      const clean = tip.trim();
      if (!clean) return;
      if (tips.some((existing) => existing.toLowerCase() === clean.toLowerCase())) return;
      tips.push(clean);
    };

    // Multi-word non-target phrases first.
    const phrasePatterns = [
      /\bon time\b/i,
      /\bas soon as possible\b/i,
      /\bin a minute\b/i,
      /\bthis afternoon\b/i,
      /\bnext week\b/i,
      /\blast night\b/i,
      /\bbecause of (?:the )?traffic\b/i,
      /\bdon't forget(?: to)?\b/i,
      /\bhow can(?: we)?\b/i,
      /\bif that fails\b/i,
      /\bat (?:\d+|nine|ten|eleven|twelve|one|two|three|four|five|six|seven|eight)\b/i,
      /\blast week\b/i,
      /\blast weekend\b/i,
      /\bat home\b/i,
      /\bon the bus\b/i,
      /\bat (?:the )?university\b/i,
    ];
    for (const pattern of phrasePatterns) {
      const matched = english.match(pattern)?.[0];
      if (matched) push(matched);
    }

    for (const word of wordsOf(english)) {
      if (targetSet.has(word) || stop.has(word)) continue;
      if (preferred.has(word) || word.length >= 5) push(word);
      if (tips.length >= 3) break;
    }

    if (!tips.length) {
      const leftovers = wordsOf(english).filter((word) => !targetSet.has(word) && !stop.has(word));
      for (const word of leftovers.slice(0, 2)) push(word);
    }
    return tips.slice(0, 3);
  }

  private buildFallbackDrillHints(dto: {
    type: 'chunk_substitution' | 'vocab_sentence_building' | 'sentence_decomposition' | 'pattern_drill';
    keyword: string;
    direction?: string;
    itemCount?: number;
    items?: Array<{ zh?: string; en?: string; answer?: string; hint?: string }>;
  }) {
    const isEnToZh = dto.direction === 'en_to_zh';
    const items: Array<{ zh?: string; en?: string; answer?: string; hint?: string }> = dto.items?.length
      ? dto.items
      : Array.from({ length: dto.itemCount ?? 0 }, () => ({}));
    return items.map((item) => {
      const existing = String(item.hint ?? '').trim();
      if (existing && !/[\u4e00-\u9fff]/.test(existing) && /[A-Za-z]/.test(existing)) {
        return existing.split(/[；;]+/).map((part) => part.trim()).filter(Boolean).join('; ');
      }
      const english = dto.type === 'sentence_decomposition' || isEnToZh
        ? String(item.en ?? item.answer ?? '').trim()
        : String(item.answer ?? item.en ?? '').trim();
      const tips = this.extractNonTargetHintTips(english, dto.keyword);
      if (tips.length) return tips.join('; ');
      return '';
    });
  }

  /** AI 输出不能直接信任：在服务端统一守住题型、语言方向和提示泄题边界。 */
  private isEnglishSentence(value: string) {
    const text = value.trim();
    const words = text.match(/[A-Za-z]+(?:'[A-Za-z]+)?/g) ?? [];
    return words.length >= 2 && !/[\u4e00-\u9fff]/.test(text);
  }

  private isChinesePrompt(value: string) {
    const text = value.trim();
    return /[\u4e00-\u9fff]/.test(text) && (text.match(/[A-Za-z]+/g) ?? []).length <= 1;
  }

  private isStandaloneEnglishUtterance(value: string) {
    const text = value.trim();
    if (!this.isEnglishSentence(text)) return false;
    return /[.!?]["']?$/.test(text)
      || /^(?:i|you|he|she|it|we|they|there|this|that|these|those|what|what's|who|who's|how|how's|where|where's|when|when's|why|why's)\b/i.test(text);
  }

  private answerUsesTarget(answer: string, target: string) {
    return englishTextUsesTarget(answer, target);
  }

  /** 句块是固定表达：不能只命中其中几个词，英文题干/答案必须含完整句块。 */
  private englishTextUsesExactChunk(text: string, chunk: string) {
    const normalize = (value: string) => value
      .toLowerCase()
      .replace(/[’‘]/g, "'")
      .replace(/[^a-z0-9'\s]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    const normalizedText = ` ${normalize(text)} `;
    const normalizedChunk = normalize(chunk);
    return Boolean(normalizedChunk) && normalizedText.includes(` ${normalizedChunk} `);
  }

  /**
   * A short chunk must keep its lexical core. Natural inflections still count:
   * "build" is practised by "built", and "get to work" by "got to work".
   * A material which is already a complete sentence can be the anchor of a
   * conversational turn; ordered word matching covers that case too.
   */
  private englishTextUsesChunkOrSentencePattern(text: string, target: string) {
    if (this.englishTextUsesExactChunk(text, target)) return true;
    return englishTextUsesPhrase(text, target);
  }

  private isTargetRepeatedByItself(text: string, target: string) {
    const words = (value: string) => value.toLowerCase().match(/[a-z]+(?:'[a-z]+)?/g) ?? [];
    const textWords = words(text);
    const targetWords = words(target);
    return textWords.length > 0
      && textWords.length === targetWords.length
      && textWords.every((word, index) => englishWordsMatch(word, targetWords[index]));
  }

  private sanitizeGeneratedHint(rawHint: unknown, dto: DrillGenerationDto, item: { zh?: string; en?: string; answer?: string }) {
    let hint = String(rawHint ?? '').trim();
    hint = hint
      .replace(/^(?:关键词|句块线索|句型线索|搭配|结构)\s*[:：]\s*/u, '')
      .replace(/「[^」]+」用\s*/g, '')
      .replace(/先译出[^；;。]*[；;。]?/g, '')
      .replace(/把题干中的[^；;。]*[；;。]?/g, '')
      .trim()
      .replace(/^[；;]+|[；;]+$/g, '')
      .trim();

    const englishSource = dto.type === 'sentence_decomposition'
      ? String(item.en ?? item.answer ?? '')
      : dto.direction === 'en_to_zh'
        ? String(item.en ?? item.answer ?? '')
        : String(item.answer ?? item.en ?? '');
    const answer = englishSource.toLowerCase().replace(/[’‘]/g, "'");
    const target = dto.keyword.trim().toLowerCase().replace(/[’‘]/g, "'");
    const answerWords = answer.match(/[a-z]+(?:'[a-z]+)?/g) ?? [];
    const targetWords = target
      .replace(/\[[^\]]*\]|\{[^}]*\}|<[^>]*>|_{2,}|\.{2,}/g, ' ')
      .match(/[a-z]+(?:'[a-z]+)?/g) ?? [];
    const hintWords = hint.toLowerCase().match(/[a-z]+(?:'[a-z]+)?/g) ?? [];
    const normalizeEnglish = (value: string) => value.toLowerCase()
      .replace(/[’‘]/g, "'")
      .replace(/[^a-z0-9'\s]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    const normalizedHint = normalizeEnglish(hint);
    const normalizedTarget = normalizeEnglish(
      target.replace(/\[[^\]]*\]|\{[^}]*\}|<[^>]*>|_{2,}|\.{2,}/g, ' '),
    );
    const revealsWholeTarget = targetWords.length > 1 && Boolean(normalizedTarget)
      && normalizedHint.includes(normalizedTarget);
    const targetBigrams = targetWords
      .slice(0, -1)
      .map((word, index) => `${word} ${targetWords[index + 1]}`);
    const revealsTargetBigram = targetBigrams.some((pair) => normalizedHint.includes(pair));
    const leaksFullAnswer = answerWords.length >= 4
      && normalizeEnglish(answer)
      && normalizedHint.includes(normalizeEnglish(answer));
    const restatesTarget = /句块线索|句型线索|关键词|结构迁移|结构 get|结构 take|搭配 /.test(String(rawHint ?? ''));
    const hasChinese = /[\u4e00-\u9fff]/.test(hint);
    const restatesSingleTarget = targetWords.length === 1
      && hintWords.length === 1
      && englishWordsMatch(hintWords[0], targetWords[0]);
    const onlyRestatesTarget = hintWords.length > 0
      && hintWords.every((word) => targetWords.some((targetWord) => englishWordsMatch(word, targetWord)));
    const segments = hint.split(/[；;]+/).map((part) => part.trim()).filter(Boolean);
    const segmentsOk = segments.length > 0
      && segments.length <= 3
      && segments.every((part) => {
        const words = part.toLowerCase().match(/[a-z]+(?:'[a-z]+)?/g) ?? [];
        return part.length <= 28 && words.length >= 1 && words.length <= 4 && !/[\u4e00-\u9fff]/.test(part);
      });
    const valid = hint.length >= 1
      && hint.length <= 48
      && hintWords.length >= 1
      && segmentsOk
      && !hasChinese
      && !revealsWholeTarget
      && !revealsTargetBigram
      && !leaksFullAnswer
      && !restatesTarget
      && !restatesSingleTarget
      && !onlyRestatesTarget;
    if (valid) return segments.join('; ');

    const tips = this.extractNonTargetHintTips(englishSource, dto.keyword);
    if (tips.length) return tips.join('; ');
    return this.buildFallbackDrillHints({ ...dto, itemCount: 1, items: [{ ...item, hint: '' }] })[0] || '';
  }

  private sanitizeWarmupReplacementHints(raw: any) {
    if (!raw || typeof raw !== 'object') return raw;
    if (raw.type === 'chunk_substitution' || raw.type === 'pattern_drill') {
      const keyword = String(raw.type === 'chunk_substitution' ? raw.chunk ?? '' : raw.pattern ?? '').trim();
      return {
        ...raw,
        items: (Array.isArray(raw.items) ? raw.items : []).map((item: any) => ({
          ...item,
          hint: this.sanitizeGeneratedHint(item?.hint, {
            type: raw.type,
            keyword,
            direction: raw.direction,
          }, item ?? {}),
        })),
      };
    }
    if (raw.type === 'vocab_sentence_building') {
      const keyword = String(raw.vocabWord ?? '').trim();
      return {
        ...raw,
        patterns: (Array.isArray(raw.patterns) ? raw.patterns : []).map((pattern: any) => ({
          ...pattern,
          items: (Array.isArray(pattern?.items) ? pattern.items : []).map((item: any) => ({
            ...item,
            hint: this.sanitizeGeneratedHint(item?.hint, {
              type: 'vocab_sentence_building',
              keyword,
              direction: raw.direction,
            }, item ?? {}),
          })),
        })),
      };
    }
    if (raw.type === 'sentence_decomposition') {
      const keyword = String(raw.sourceText ?? '').trim();
      return {
        ...raw,
        levels: (Array.isArray(raw.levels) ? raw.levels : []).map((level: any) => ({
          ...level,
          hint: this.sanitizeGeneratedHint(level?.hint, {
            type: 'sentence_decomposition',
            keyword,
          }, { zh: level?.zh, en: level?.en, answer: level?.en }),
        })),
      };
    }
    return raw;
  }

  private normalizeGeneratedTranslationItems(rawItems: unknown, dto: DrillGenerationDto) {
    const direction = dto.direction === 'en_to_zh' ? 'en_to_zh' : 'zh_to_en';
    return (Array.isArray(rawItems) ? rawItems : []).flatMap((raw: any) => {
      const answer = String(raw?.answer ?? '').trim();
      const prompt = direction === 'en_to_zh' ? String(raw?.en ?? '').trim() : String(raw?.zh ?? '').trim();
      // The target is always checked in the English side of an item. For
      // en_to_zh exercises that is the prompt, not the Chinese answer.
      const englishText = direction === 'en_to_zh' ? prompt : answer;
      const usesTarget = dto.type === 'chunk_substitution'
        ? this.englishTextUsesChunkOrSentencePattern(englishText, dto.keyword)
        : this.answerUsesTarget(englishText, dto.keyword);
      const isValid = direction === 'en_to_zh'
        ? this.isEnglishSentence(prompt) && this.isChinesePrompt(answer) && usesTarget
        : this.isChinesePrompt(prompt) && this.isEnglishSentence(answer) && usesTarget;
      // 短句块不能单独作为完整替换答案；必须嵌入有语境的完整句。
      const targetWords = dto.keyword.match(/[A-Za-z]+(?:'[A-Za-z]+)?/g) ?? [];
      const answerWords = answer.match(/[A-Za-z]+(?:'[A-Za-z]+)?/g) ?? [];
      const fragmentOnly = direction === 'zh_to_en' && targetWords.length <= 3
        && answerWords.length <= targetWords.length + 1
        && !this.isStandaloneEnglishUtterance(dto.keyword);
      // Even a grammatical target sentence is material to practise, not the
      // complete exercise. Reject a bare echo on either translation direction.
      const repeatedTargetOnly = this.isTargetRepeatedByItself(englishText, dto.keyword);
      if (!isValid || fragmentOnly || repeatedTargetOnly) return [];
      const item = direction === 'en_to_zh'
        ? { en: prompt, answer }
        : { zh: prompt, answer };
      return [{ ...item, hint: this.sanitizeGeneratedHint(raw?.hint, dto, item) }];
    });
  }

  private normalizeSentenceDecomposition(raw: any, expectedFullSentence?: string, requireFullSentenceZh = true) {
    const fullSentence = String(raw?.fullSentence ?? expectedFullSentence ?? '').trim();
    const fullSentenceZh = String(raw?.fullSentenceZh ?? '').trim();
    const normalizeEnglish = (value: string) => value.toLowerCase().replace(/[^a-z0-9'\s]/g, ' ').replace(/\s+/g, ' ').trim();
    const expected = normalizeEnglish(expectedFullSentence ?? fullSentence);
    if (!this.isEnglishSentence(fullSentence) || (requireFullSentenceZh && !this.isChinesePrompt(fullSentenceZh))) return null;
    if (expected && normalizeEnglish(fullSentence) !== expected) return null;

    const levels = (Array.isArray(raw?.levels) ? raw.levels : []).map((level: any, index: number) => {
      const en = String(level?.en ?? '').trim();
      const zh = String(level?.zh ?? '').trim();
      const label = String(level?.label ?? '').trim() || `第 ${index + 1} 步`;
      const hint = this.sanitizeGeneratedHint(level?.hint, {
        type: 'sentence_decomposition',
        keyword: String(raw?.sourceText ?? '').trim(),
      }, { zh, en, answer: en });
      return {
        ...level,
        level: index + 1,
        label,
        en,
        zh,
        highlight: String(level?.highlight ?? '').trim(),
        hint,
      };
    }).filter((level: any) => this.isEnglishSentence(level.en) && this.isChinesePrompt(level.zh));

    const progressiveLevels = this.finalizeDecompositionLevels(levels, fullSentence, fullSentenceZh, normalizeEnglish);
    if (!progressiveLevels) return null;
    return { ...raw, fullSentence, fullSentenceZh, levels: progressiveLevels };
  }

  private finalizeDecompositionLevels(
    levels: Array<Record<string, unknown> & { en: string; zh?: string }>,
    fullSentence: string,
    fullSentenceZh: string,
    normalizeEnglish: (value: string) => string,
  ) {
    const collapsed: Array<Record<string, unknown> & { en: string; zh?: string; level?: number; label?: string }> = [];
    for (const level of levels) {
      const en = String(level.en ?? '').trim();
      if (!en) continue;
      if (collapsed.length && normalizeEnglish(String(collapsed[collapsed.length - 1].en)) === normalizeEnglish(en)) continue;
      collapsed.push({ ...level, en });
    }
    if (!collapsed.length) return null;

    const last = collapsed[collapsed.length - 1];
    if (normalizeEnglish(String(last.en)) !== normalizeEnglish(fullSentence)) {
      const previousWords = collapsed.length > 1
        ? normalizeEnglish(String(collapsed[collapsed.length - 2].en)).split(' ').filter(Boolean)
        : [];
      const fullWords = normalizeEnglish(fullSentence).split(' ').filter(Boolean);
      if (fullWords.length <= previousWords.length) return null;
      collapsed[collapsed.length - 1] = {
        ...last,
        en: fullSentence,
        zh: fullSentenceZh || last.zh,
        label: String(last.label ?? '').trim() || '完整句',
      };
    } else if (fullSentenceZh && !String(last.zh ?? '').trim()) {
      collapsed[collapsed.length - 1] = { ...last, zh: fullSentenceZh };
    }

    if (collapsed.length < 2 || collapsed.length > 3) return null;
    if (normalizeEnglish(String(collapsed[collapsed.length - 1].en)) !== normalizeEnglish(fullSentence)) return null;

    const previousWordsAreKept = (previous: string[], current: string[]) => {
      let matched = 0;
      for (const word of current) {
        if (word === previous[matched]) matched += 1;
        if (matched === previous.length) return true;
      }
      return previous.length === 0;
    };
    for (let index = 1; index < collapsed.length; index += 1) {
      const previousWords = normalizeEnglish(String(collapsed[index - 1].en)).split(' ').filter(Boolean);
      const currentWords = normalizeEnglish(String(collapsed[index].en)).split(' ').filter(Boolean);
      if (currentWords.length <= previousWords.length) return null;
      if (!previousWordsAreKept(previousWords, currentWords)) return null;
    }
    return collapsed.map((level, index) => ({
      ...level,
      level: index + 1,
      label: String(level.label ?? '').trim() || (index === collapsed.length - 1 ? '完整句' : `第 ${index + 1} 步`),
    }));
  }

  private normalizeGeneratedLongSentence(raw: any, target: string) {
    const fullSentence = String(raw?.fullSentence ?? '').trim();
    const fullSentenceZh = String(raw?.fullSentenceZh ?? '').trim();
    const wordCount = fullSentence.match(/[A-Za-z]+(?:'[A-Za-z]+)?/g)?.length ?? 0;
    return this.isEnglishSentence(fullSentence)
      && this.isChinesePrompt(fullSentenceZh)
      && wordCount >= 12
      && wordCount <= 25
      && this.answerUsesTarget(fullSentence, target)
      ? { fullSentence, fullSentenceZh }
      : { fullSentence: '', fullSentenceZh: '' };
  }

  private getDrillPromptText(item: { zh?: string; en?: string; answer?: string }, direction?: string) {
    if (direction !== 'en_to_zh') return item.zh ?? item.en ?? '';
    if (item.en) return item.en;
    if (this.looksEnglish(item.answer) && item.zh) return item.answer ?? '';
    return item.zh ?? item.answer ?? '';
  }

  private getDrillAnswerText(item: { zh?: string; en?: string; answer?: string }, direction?: string) {
    if (direction === 'en_to_zh') {
      if (item.en) return item.answer ?? item.zh ?? '';
      if (this.looksEnglish(item.answer) && item.zh) return item.zh;
    }
    return item.answer ?? '';
  }

  private looksEnglish(value?: string) {
    return /[A-Za-z]/.test(value ?? '');
  }

  private buildDrillGenerationContext(dto: DrillGenerationDto) {
    const materialLines: string[] = [];
    const used = dto.usedRefs ?? {};
    const vocabs = dto.materials?.vocabs ?? [];
    const chunks = dto.materials?.chunks ?? [];
    const patterns = dto.materials?.patterns ?? [];
    const isUsed = (id: string | undefined, ids?: string[]) => Boolean(id && ids?.includes(id));

    if (dto.topicTitle) materialLines.push(`Topic: ${dto.topicTitle}`);
    if (dto.difficulty) materialLines.push(`Difficulty: ${dto.difficulty}`);

    if (vocabs.length) {
      materialLines.push('Topic vocabulary:');
      for (const vocab of vocabs.slice(0, 30)) {
        materialLines.push(`- ${vocab.word}${vocab.meaning ? `: ${vocab.meaning}` : ''}${isUsed(vocab.id, used.vocabIds) ? ' [used]' : ' [unused]'}`);
      }
    }
    if (chunks.length) {
      materialLines.push('Topic chunks:');
      for (const chunk of chunks.slice(0, 30)) {
        materialLines.push(`- ${chunk.text}${chunk.meaning ? `: ${chunk.meaning}` : ''}${isUsed(chunk.id, used.chunkIds) ? ' [used]' : ' [unused]'}`);
      }
    }
    if (patterns.length) {
      materialLines.push('Topic sentence patterns:');
      for (const pattern of patterns.slice(0, 30)) {
        materialLines.push(`- ${pattern.pattern}${pattern.meaning ? `: ${pattern.meaning}` : ''}${isUsed(pattern.id, used.patternIds) ? ' [used]' : ' [unused]'}`);
      }
    }

    if (!materialLines.length) return '';
    return `\n\nCurrent topic material pool. Prefer unused materials when possible, but keep the required keyword/pattern. Avoid repetitive items that only change a name, pronoun, or adjective.\n${materialLines.join('\n')}`;
  }

  private addFallbackHintsToItems<T extends { zh?: string; en?: string; answer?: string; hint?: string }>(items: T[], dto: DrillGenerationDto) {
    const hints = this.buildFallbackDrillHints({ ...dto, itemCount: items.length, items });
    return items.map((item, index) => ({ ...item, hint: item.hint?.trim() || hints[index] || '' }));
  }

  /** Look up authored chunk_models that list this sample chunk as an example. */
  private async findRelatedChunkModels(targetText?: string | null): Promise<RelatedChunkModel[]> {
    const sample = (targetText ?? '').trim();
    if (!sample) return [];
    try {
      const rows = await this.prisma.chunkModelExample.findMany({
        where: { chunk: { text: { equals: sample, mode: 'insensitive' } } },
        select: {
          chunkModel: { select: { structure: true, meaning: true } },
        },
        take: 8,
      });
      const seen = new Set<string>();
      const models: RelatedChunkModel[] = [];
      for (const row of rows) {
        const structure = row.chunkModel.structure?.trim();
        if (!structure || seen.has(structure)) continue;
        seen.add(structure);
        models.push({ structure, meaning: row.chunkModel.meaning || undefined });
      }
      return models;
    } catch (error) {
      this.logger.warn(
        `[warmup-judge] chunk_model lookup failed: ${error instanceof Error ? error.message : 'unknown error'}`,
      );
      return [];
    }
  }

  /** 知识点热身单题快速判定：Zod 约束 AI 必须返回合法 JSON */
  async judgeWarmupTurn(dto: WarmupTurnJudgeDto, userId?: string) {
    const relatedFromClient = (dto.relatedChunkModels ?? [])
      .filter((model) => model?.structure?.trim())
      .map((model) => ({
        structure: model.structure.trim(),
        meaning: model.meaning?.trim() || undefined,
      }));
    const relatedChunkModels =
      relatedFromClient.length > 0
        ? relatedFromClient
        : await this.findRelatedChunkModels(dto.targetText);
    const resolved = resolveWarmupJudgeTarget({
      targetText: dto.targetText,
      expectedAnswer: dto.expectedAnswer,
      relatedChunkModels,
      stepType: dto.stepType,
    });
    const judgeDto = {
      ...dto,
      targetText: resolved.resolution === 'reference' ? undefined : resolved.effectiveTarget ?? dto.targetText,
    };
    const system = buildWarmupJudgeSystem(judgeDto);
    const prompt = JSON.stringify(buildWarmupJudgePromptPayload(dto, resolved));

    // Exact reference wording passes only when the resolved construction is also realised.
    // Prototype fillers may be dropped when effectiveTarget is a slotted frame; a mismatched
    // required word (enjoy vs "I like coffee") must still go to the model / fail locally.
    if (answersMatchExpected(dto.userAnswer, dto.expectedAnswer)) {
      const languageOk =
        (dto.direction ?? 'zh_to_en') === 'en_to_zh'
          ? /\p{Script=Han}/u.test(dto.userAnswer)
          : /[a-z]/i.test(dto.userAnswer) && !/\p{Script=Han}/u.test(dto.userAnswer);
      const effective = resolved.effectiveTarget?.trim();
      const targetOk =
        (dto.direction ?? 'zh_to_en') === 'en_to_zh' ||
        !effective ||
        structureFitsReference(effective, dto.userAnswer);
      if (languageOk && targetOk) {
        const raw: WarmupAssessment = {
          score: 'strong',
          feedback: '回答正确！',
          correction: null,
        };
        return { ...resolveWarmupAssessment(raw), raw: JSON.stringify(raw) };
      }
    }

    try {
      const { config, provider } = await this.getLlmRuntime();
      let raw: WarmupAssessment;
      if (this.llmChat.prefersNativeJsonMode(config)) {
        // DeepSeek / 百炼沿用已有原生 JSON 路径，避免强制请求 JSON Schema。
        const result = await this.llmChat.completeJson({
          config,
          system,
          prompt,
          temperature: 0.1,
          maxTokens: 600,
          thinking: 'disabled',
        });
        const usage = (result.raw as { usage?: { total_tokens?: number } })?.usage;
        if (userId && usage) {
          this.quotaService.recordTokens(userId, usage.total_tokens ?? 0);
        }
        if (result.finishReason !== 'stop' || !result.text) {
          throw new Error(`Warmup judge response incomplete: ${result.finishReason}`);
        }
        const parsed = JSON.parse(this.extractJson(result.text).trim());
        // JSON mode may omit an unused correction; required assessment fields stay strict.
        raw = warmupJudgeSchema.parse({ ...parsed, correction: parsed?.correction ?? null });
      } else {
        const result = await generateObject({
          model: provider(),
          system,
          prompt,
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          schema: warmupJudgeSchema as any, // TS2589: z.enum 泛型推导过深
          temperature: 0.1,
          maxOutputTokens: 600,
        });
        if (userId && result.usage) {
          this.quotaService.recordTokens(userId, result.usage.totalTokens ?? 0);
        }
        raw = result.object as WarmupAssessment;
      }

      const verdict = resolveWarmupAssessment(raw);
      return { ...verdict, raw: JSON.stringify(raw) };
    } catch (error) {
      if (error instanceof ServiceUnavailableException) throw error;
      this.logger.warn(`[warmup-judge] request or response validation failed: ${error instanceof Error ? error.message : 'unknown error'}`);
      // Zod 校验失败或模型调用失败 → 规则兜底
      return this.fallbackJudgeWarmupTurn(dto);
    }
  }

  /** 规则兜底：AI 返回无效 JSON 时做基础字符串比对 */
  private fallbackJudgeWarmupTurn(dto: WarmupTurnJudgeDto) {
    const userAnswer = (dto.userAnswer ?? '').trim();
    const expectedAnswer = (dto.expectedAnswer ?? '').trim();

    // 空答案直接判错
    if (!userAnswer) {
      return { passed: false, score: 'miss' as const, feedback: '请尝试用英语回答。', correction: expectedAnswer || null, raw: '' };
    }

    if (dto.direction !== 'en_to_zh' && (dto.targetText?.trim() || dto.requiredWords?.length)) {
      throw new ServiceUnavailableException('暂时无法核验目标表达，请重试；本次不计成绩。');
    }

    // Only conservative reference equality is safe during an outage. Preserve numbers/symbols.
    const normalize = (value: string) => value.normalize('NFKC').toLowerCase()
      .trim().replace(/[.!?。！？]+$/u, '').replace(/\s+/g, ' ').trim();
    const languageMatches = dto.direction === 'en_to_zh'
      ? /\p{Script=Han}/u.test(userAnswer)
      : /[a-z]/i.test(userAnswer) && !/\p{Script=Han}/u.test(userAnswer);
    const normalizedExpected = normalize(expectedAnswer);
    if (languageMatches && normalizedExpected && normalize(userAnswer) === normalizedExpected) {
      return { passed: true, score: 'strong' as const, feedback: '回答正确！', correction: null, raw: '' };
    }

    // 关键词重合不能证明语义正确；服务不可用时不写入猜测的成绩。
    throw new ServiceUnavailableException('暂时无法准确判题，请稍后重试。');
  }

  buildPracticeSessionAnalysisPrompt(session: any): { system: string; user: string } {
    const topic = session.topicSnapshot ?? {};
    const scene = session.sceneSnapshot ?? {};
    const objectives = Array.isArray(session.objectivesSnapshot) ? session.objectivesSnapshot : [];
    const chunks = Array.isArray(session.chunksSnapshot) ? session.chunksSnapshot : [];
    const vocabularies = Array.isArray(session.vocabSnapshot) ? session.vocabSnapshot : [];
    const patterns = Array.isArray(session.sentencePatternsSnapshot) ? session.sentencePatternsSnapshot : [];
    const turns = Array.isArray(session.turns) ? session.turns : [];

    const chunkText = chunks.map((chunk, index) => {
      const examples = Array.isArray(chunk.examples)
        ? chunk.examples.slice(0, 2).map((example) => example.en).filter(Boolean).join(' / ')
        : '';
      return `${index + 1}. ${chunk.text}｜${chunk.meaning}${examples ? `｜例: ${examples}` : ''}`;
    }).join('\n') || '无';

    const vocabText = vocabularies.slice(0, 30).map((vocab, index) =>
      `${index + 1}. ${vocab.word}｜${vocab.meaning}`,
    ).join('\n') || '无';

    const patternText = patterns.map((pattern, index) =>
      `${index + 1}. ${pattern.pattern}｜${pattern.meaning ?? ''}｜${pattern.example ?? ''}`,
    ).join('\n') || '无';

    const dialogueText = turns.map((turn) => {
      const judgement = turn.judgement && typeof turn.judgement === 'object'
        ? `\n  判断: ${JSON.stringify({
            passed: turn.judgement.passed,
            intent: turn.judgement.intent,
            objectiveCompleted: turn.judgement.objectiveCompleted,
            chunksUsed: turn.judgement.chunksUsed,
          })}`
        : '';
      const evaluationPriority = turn.evaluationPriority === 'supplemental'
        ? '\n  点评优先级: 补充点评（NPC 跟读）'
        : turn.evaluationPriority === 'primary'
          ? '\n  点评优先级: 重点点评（用户角色）'
          : '';
      const originalText = typeof turn.originalText === 'string' && turn.originalText.trim()
        ? `\n  原句: ${turn.originalText.trim()}`
        : '';
      const recordingMetadata = Number.isInteger(turn.recordingFrameIndex)
        ? `\n  录音帧: ${turn.recordingFrameIndex}\n  录音时长: ${turn.recordingDurationMs ?? 0}ms`
        : '';
      return `轮次 ${turn.round}:${evaluationPriority}${originalText}\n  NPC: ${turn.npcText}\n  用户: ${turn.userText}${recordingMetadata}\n  inputNodeId: ${turn.inputNodeId ?? 'N/A'}\n  已完成目标: ${(turn.objectivesCompleted ?? []).join(', ') || '无'}\n  已用 Chunk: ${(turn.chunksUsed ?? []).join(', ') || '无'}${judgement}`;
    }).join('\n\n') || '无对话';

    const system = `你是一位专业的英语口语教练。你只评估学习者实际练习过的输出，不评价仅作为上下文、没有录音的 NPC 台词。你需要结合练习话题、场景、目标 chunk、词汇、句型和对话上下文做复盘。

标记为“重点点评（用户角色）”的轮次是核心，必须优先评价；标记为“补充点评（NPC 跟读）”的轮次可以提供简短附加建议，但不得稀释核心用户台词的总结和改进建议。录音帧与时长只是练习证据，不能据此虚构发音结论。

重要：你必须逐轮分析用户的每一句话，不能只看最后一轮。整体评价要覆盖用户在整个对话过程中的表现和进步。

请用中文回答，语气鼓励但具体。只返回 JSON。`;

    const user = `## 场景上下文
场景: ${scene.title ?? ''}
类别: ${scene.category ?? ''}
地点: ${scene.location ?? ''}
说明: ${scene.description ?? '无'}

## 练习话题
标题: ${topic.title ?? ''}
英文题目: ${topic.promptEn ?? ''}
中文题目: ${topic.promptZh ?? ''}
讲解摘要: ${topic.description ?? '无'}
知识点: ${topic.knowledgePoints ?? '无'}
难度: ${topic.difficulty ?? ''}

## 任务目标
${objectives.map((objective, index) => `${index + 1}. ${objective}`).join('\n') || '无'}

## 目标 Chunk
${chunkText}

## 场景词汇
${vocabText}

## 句型
${patternText}

## 本次用户对话（共 ${turns.length} 轮，请逐轮分析）
${dialogueText}

请严格返回以下 JSON：

\`\`\`json
{
  "overallScore": 75,
  "status": "completed|needs_retry|incomplete",
  "summary": "2-3 句总结，评价用户在整段对话中的整体表现和进步",
  "objectiveAnalysis": [
    { "objective": "目标文本", "completed": true, "comment": "结合用户具体输出解释，标注在哪一轮完成的" }
  ],
  "chunkUsageAnalysis": [
    { "chunk": "目标 chunk", "used": true, "context": "用户在哪句话里自然使用；没用则说明可如何使用" }
  ],
  "vocabularyUsageAnalysis": [
    { "word": "词汇", "used": true, "suggestion": "可选，说明如何补进表达" }
  ],
  "grammarHighlights": [
    { "type": "grammar|collocation|chinglish|unnatural|logic", "original": "用户原文片段", "correction": "更自然表达", "round": 1 }
  ],
  "roundByRound": [
    { "round": 1, "comment": "一句话点评这一轮的表现" }
  ],
  "upgradedAnswer": {
    "clear": "清晰基础版",
    "natural": "自然口语版",
    "advanced": "进阶版"
  },
  "strengths": ["优势1", "优势2"],
  "improvements": ["改进1", "改进2"],
  "nextStepSuggestion": "下一步建议，最好指向具体 chunk/词汇/句型"
}
\`\`\`

注意：
- roundByRound 必须包含每一轮（共 ${turns.length} 轮），不可遗漏
- grammarHighlights 中每个问题必须标注 round 字段，指出是哪一轮出现的
- summary 要综合所有轮次，不能只评价最后一轮
- objectiveAnalysis 中如果某个目标在某一轮完成了，comment 要引用该轮用户的实际表达`;

    return { system, user };
  }

  async summarizePracticeSession(session: any, userId?: string) {
    const turns = Array.isArray(session.turns) ? session.turns : [];
    this.logger.log(`[summarize] 收到 ${turns.length} 轮对话，准备发送 AI 复盘`);
    turns.forEach((t: any) => {
      this.logger.log(`  → round=${t.round} | userText="${t.userText?.slice(0, 50)}..."`);
    });

    const provider = await this.getProvider();
    const { system, user } = this.buildPracticeSessionAnalysisPrompt(session);

    // 打印发送给 AI 的对话片段（截取关键部分）
    const dialoguePreview = turns.map((t: any) => `[round=${t.round}] NPC:${t.npcText?.slice(0, 30)}... → 用户:${t.userText?.slice(0, 30)}...`).join(' | ');
    this.logger.log(`[summarize] 对话预览: ${dialoguePreview || '无对话'}`);

    const result = await generateText({
      model: provider(),
      system,
      prompt: user,
      temperature: 0.45,
      maxOutputTokens: 2800,
    });

    // 记录 token 消耗
    if (userId && result.usage) {
      this.quotaService.recordTokens(userId, result.usage.totalTokens ?? 0)
    }

    const jsonText = result.text.match(/```json\s*([\s\S]*?)\s*```/)?.[1] ?? result.text;
    let analysis: any = null;
    try {
      analysis = JSON.parse(jsonText);
    } catch {
      analysis = null;
    }

    // 自动生成复练卡片
    if (userId && analysis) {
      try {
        await this.generateReviewCardsFromAnalysis(
          userId,
          session.id,
          analysis,
          session.topicId,
        );
      } catch (err: any) {
        this.logger.warn(`[summarize] 自动生成复练卡失败: ${err.message}`);
      }
    }

    return { analysis, raw: result.text };
  }

  /** 从分析结果自动生成复练卡片（错句/Chunk/升级/词汇） */
  private async generateReviewCardsFromAnalysis(
    userId: string,
    sessionId: string,
    analysis: any,
    topicId: string,
  ) {
    // 从 grammarHighlights 生成错句卡
    for (const issue of analysis.grammarHighlights ?? []) {
      if (issue.original && issue.correction) {
        await this.createIfNotExist({
          userId, type: 'error_sentence',
          original: issue.original, corrected: issue.correction,
          sourceType: 'PracticeSession', sourceId: sessionId,
          sourceSnapshot: { round: issue.round },
        })
      }
    }

    // 从 chunkUsageAnalysis 生成未使用的 Chunk 卡
    for (const chunk of analysis.chunkUsageAnalysis ?? []) {
      if (!chunk.used) {
        await this.createIfNotExist({
          userId, type: 'chunk', chunkText: chunk.chunk, original: chunk.chunk,
          sourceType: 'PracticeSession', sourceId: sessionId,
        })
      }
    }

    // 从 upgradedAnswer 生成升级卡
    if (analysis.upgradedAnswer?.natural) {
      await this.createIfNotExist({
        userId, type: 'upgraded',
        original: analysis.upgradedAnswer.original ?? '',
        corrected: analysis.upgradedAnswer.natural,
        sourceType: 'PracticeSession', sourceId: sessionId,
      })
    }

    // 高优先级词汇未使用 → 词汇复练卡
    await this.generateVocabReviewCards(userId, sessionId, analysis, topicId);
  }

  /** 去重创建 ExpressionItem：组合条件去重 */
  private async createIfNotExist(data: {
    userId: string;
    type: string;
    original?: string;
    corrected?: string;
    chunkText?: string;
    sourceType?: string;
    sourceId?: string;
    sourceSnapshot?: any;
  }) {
    const where: any = {
      userId: data.userId,
      sourceType: data.sourceType ?? 'PracticeSession',
      sourceId: data.sourceId ?? '',
      type: data.type as any,
    };
    if (data.type === 'error_sentence' || data.type === 'upgraded') {
      where.original = data.original ?? '';
      where.corrected = data.corrected ?? '';
    } else if (data.type === 'chunk') {
      where.chunkText = data.chunkText ?? '';
    } else if (data.type === 'word') {
      where.original = data.original ?? '';
    }

    const existing = await this.prisma.expressionItem.findFirst({ where, select: { id: true } });
    const expression = existing ?? await (this.prisma as any).expressionItem.create({ data });
    const notebook = await this.ensureUncategorizedNotebook(data.userId);
    await this.prisma.learningNotebookItem.upsert({
      where: {
        notebookId_expressionItemId: {
          notebookId: notebook.id,
          expressionItemId: expression.id,
        },
      },
      create: {
        notebookId: notebook.id,
        expressionItemId: expression.id,
      },
      update: { deletedAt: null },
    });
  }

  /** 高优先级词汇未使用 → 生成词汇复练卡 */
  private async generateVocabReviewCards(
    userId: string,
    sessionId: string,
    _analysis: any,
    topicId: string,
  ) {
    if (!topicId) return;
    try {
      const highPriorityVocabs = await (this.prisma as any).trainingTopicVocab.findMany({
        where: { topicId, vocab: { outputPriority: 'high' } },
        include: { vocab: true },
      });
      for (const tv of highPriorityVocabs) {
        const usedInTurns = await (this.prisma as any).practiceTurn.findMany({
          where: {
            sessionId,
            userText: { contains: tv.vocab.word, mode: 'insensitive' },
          },
          take: 1,
        });
        if (usedInTurns.length === 0) {
          await this.createIfNotExist({
            userId,
            type: 'word',
            original: tv.vocab.word,
            sourceType: 'PracticeSession',
            sourceId: sessionId,
          });
        }
      }
    } catch (err: any) {
      this.logger.warn(`[generateVocabReviewCards] 失败: ${err.message}`);
    }
  }

  private async ensureUncategorizedNotebook(userId: string) {
    const existing = await this.prisma.learningNotebook.findFirst({
      where: { userId, kind: 'uncategorized', deletedAt: null },
    });
    if (existing) return existing;
    return this.prisma.learningNotebook.create({
      data: {
        userId,
        name: '未分类',
        kind: 'uncategorized',
        color: 'slate',
        sortOrder: -1,
      },
    });
  }

  async generateSceneRoleplayTurn(dto: SceneRoleplayTurnDto, userId?: string) {
    const provider = await this.getProvider();
    const history = (dto.history ?? [])
      .slice(-10)
      .map((turn) => `${turn.speaker === 'npc' ? dto.characterName : 'Learner'}: ${String(turn.text).slice(0, 500)}`)
      .join('\n');
    const targets = (dto.learningTargets ?? [])
      .slice(0, 20)
      .map((target) => `- [${target.type}] ${target.text}${target.meaning ? ` — ${target.meaning}` : ''} (id=${target.id})`)
      .join('\n');

    const result = await generateText({
      model: provider(),
      system: `You are roleplaying as ${dto.characterName}, ${dto.characterRole}.
Personality: ${dto.characterPersonality || 'friendly, natural, and helpful'}.
Scene: ${dto.sceneTitle}.
Scene guidance: ${dto.scenePrompt || 'Have a natural everyday English conversation.'}

Stay in character. Reply in natural, level-friendly English using 1-3 short sentences.
Do not lecture or explain grammar inside the roleplay reply.
Gently create opportunities for the learner to use the supplied learning targets, but never force all targets into one turn.
After the reply, give one very short Chinese coaching note and report which supplied target ids the learner naturally used.
Return JSON only.`,
      prompt: `## Recent conversation
${history || '(conversation just started)'}

## Available learning targets
${targets || '(none)'}

## Learner says
${dto.userText.slice(0, 1000)}

Return:
{
  "reply": "NPC reply in English",
  "coach": "一句简短中文反馈",
  "usedTargetIds": ["exact supplied target id"],
  "suggestedReplies": ["short natural reply option", "another option"]
}`,
      temperature: 0.7,
      maxOutputTokens: 900,
    });

    if (userId && result.usage) {
      this.quotaService.recordTokens(userId, result.usage.totalTokens ?? 0);
    }

    const jsonText = this.extractJson(result.text);
    try {
      const parsed = JSON.parse(jsonText);
      return {
        reply: String(parsed.reply || 'Could you tell me a little more?'),
        coach: String(parsed.coach || ''),
        usedTargetIds: Array.isArray(parsed.usedTargetIds)
          ? parsed.usedTargetIds.map(String)
          : [],
        suggestedReplies: Array.isArray(parsed.suggestedReplies)
          ? parsed.suggestedReplies.map(String).slice(0, 3)
          : [],
      };
    } catch {
      return {
        reply: result.text.trim() || 'Could you tell me a little more?',
        coach: '',
        usedTargetIds: [],
        suggestedReplies: [],
      };
    }
  }

  /** 批量翻译：单词 + 例句列表 → { wordZh, examplesZh[] } */
  private async batchTranslate(
    word: string,
    examples: Array<{ en: string }>,
  ): Promise<{ wordZh: string; examplesZh: string[] }> {
    try {
      const provider = await this.getProvider()
      const exampleLines = examples.map((ex, i) => `${i + 1}. ${ex.en}`).join('\n')
      const { text } = await generateText({
        model: provider(),
        prompt: `Translate the following English word and sentences to Simplified Chinese.

Word: "${word}"
${examples.length ? `Examples:\n${exampleLines}` : ''}

Return ONLY a JSON object (no markdown):
{
  "wordZh": "单词的中文翻译",
  "examplesZh": ["例句1中文", "例句2中文", ...]
}`,
        temperature: 0,
        maxOutputTokens: 400,
      })
      const cleaned = text.replace(/```json\n?/g, '').replace(/```\n?/g, '').trim()
      const parsed = JSON.parse(cleaned)
      return {
        wordZh: String(parsed.wordZh ?? ''),
        examplesZh: Array.isArray(parsed.examplesZh)
          ? parsed.examplesZh.map((s: any) => String(s ?? ''))
          : [],
      }
    } catch {
      return { wordZh: '', examplesZh: [] }
    }
  }

  /**
   * On-demand learning card for word lookup.
   * Managed dictionary / external defs are evidence only — 讲解 and 例句 are AI learner content
   * (same philosophy as AdminContentAiService.enrichVocabulary). Prefer existing vocabulary corpus when present.
   */
  async enrichWord(word: string, englishDefinitions?: string): Promise<WordEnrichmentData> {
    const key = word.toLowerCase().trim();
    if (!key) {
      return { chineseTranslation: '', meanings: [], examples: [], memoryTip: '', description: '' };
    }

    const vocab = await this.prisma.vocabulary.findUnique({
      where: { word: key },
      select: {
        meaning: true,
        description: true,
        phoneticUs: true,
        phoneticUk: true,
        examples: true,
        definitionEn: true,
        partOfSpeech: true,
      },
    });
    const vocabExamples = this.normalizeVocabExamples(vocab?.examples);
    if (vocab && (vocab.description?.trim() || vocabExamples.length > 0)) {
      return {
        chineseTranslation: vocab.meaning?.trim() || '',
        phonetic: vocab.phoneticUs?.trim() || vocab.phoneticUk?.trim() || '',
        audioUrl: '',
        meanings: this.meaningsFromVocabMeaning(vocab.meaning, vocab.partOfSpeech),
        examples: vocabExamples,
        memoryTip: '',
        description: vocab.description?.trim() || '',
      };
    }

    const cached = await this.prisma.dictionaryEntry.findUnique({ where: { word: key } });
    const evidence = this.dictionaryEvidence(cached, englishDefinitions);
    const phonetic = this.preferredDictionaryIpa(cached);

    try {
      return await this.enrichLearningCardFromEvidence(key, evidence, phonetic);
    } catch (error: any) {
      this.logger.warn(`enrichWord AI failed for "${key}": ${error?.message || error}`);
      // Last resort: legacy free dictionary / pure AI tip card
      const dictResult = await this.enrichFromDictionary(key);
      if (dictResult) {
        const translated = await this.batchTranslate(word, dictResult.examples);
        return {
          chineseTranslation: translated.wordZh,
          phonetic: phonetic || dictResult.phonetic,
          audioUrl: dictResult.audioUrl,
          meanings: dictResult.meanings,
          examples: dictResult.examples.map((ex: any, i: number) => ({
            ...ex,
            zh: translated.examplesZh[i] ?? '',
          })),
          memoryTip: '',
          description: '',
        };
      }
      const ai = await this.enrichFromAI(word);
      return { ...ai, description: ai.description ?? '', phonetic: phonetic || ai.phonetic };
    }
  }

  private normalizeVocabExamples(raw: unknown): Array<{ en: string; zh: string; level: string }> {
    if (!Array.isArray(raw)) return [];
    return raw
      .map((item: any) => ({
        en: String(item?.en ?? '').trim(),
        zh: String(item?.zh ?? '').trim(),
        level: String(item?.level ?? 'intermediate'),
      }))
      .filter((item) => item.en);
  }

  private meaningsFromVocabMeaning(meaning?: string | null, partOfSpeech?: string | null) {
    const text = meaning?.trim() || '';
    if (!text) return [] as Array<{ partOfSpeech: string; chineseGloss: string }>;
    const parts = text.split(/\s*\/\s*/).map((part) => part.trim()).filter(Boolean);
    if (parts.length <= 1) {
      return [{ partOfSpeech: partOfSpeech?.trim() || '', chineseGloss: text }];
    }
    return parts.map((part) => {
      const matched = part.match(/^([a-z.]+\s*(?:v\.)?)\s+(.+)$/i);
      if (matched) return { partOfSpeech: matched[1].trim(), chineseGloss: matched[2].trim() };
      return { partOfSpeech: '', chineseGloss: part };
    });
  }

  private preferredDictionaryIpa(entry: { pronunciations?: unknown } | null | undefined): string {
    const list = Array.isArray(entry?.pronunciations) ? (entry!.pronunciations as any[]) : [];
    return (
      list.find((p) => p?.type === 'us' && p?.isPreferred)?.ipa?.trim()
      || list.find((p) => p?.type === 'us')?.ipa?.trim()
      || list.find((p) => p?.isPreferred)?.ipa?.trim()
      || list.find((p) => p?.ipa)?.ipa?.trim()
      || ''
    );
  }

  private dictionaryEvidence(
    entry: { senseClusters?: unknown; senses?: unknown } | null | undefined,
    englishDefinitions?: string,
  ): { definitions: string[]; examples: string[] } {
    const clusters = Array.isArray(entry?.senseClusters) ? (entry!.senseClusters as any[]) : [];
    const senses = clusters.length
      ? clusters
          .slice()
          .sort((a, b) => (a?.rank ?? 0) - (b?.rank ?? 0))
          .flatMap((cluster) => cluster?.senses ?? [])
      : (Array.isArray(entry?.senses) ? (entry!.senses as any[]) : []);
    const definitions = senses
      .filter((sense) => sense?.frequency !== 'uncommon')
      .map((sense) => {
        const pos = String(sense?.partOfSpeech ?? '').trim();
        const def = String(sense?.definition ?? '').trim();
        const zh = String(sense?.translations?.zh ?? '').trim();
        if (!def && !zh) return '';
        return `${pos ? `${pos}: ` : ''}${def}${zh ? ` [${zh}]` : ''}`.trim();
      })
      .filter(Boolean)
      .slice(0, 12);
    const examples = senses
      .flatMap((sense) => sense?.examples ?? [])
      .map((example: any) => String(example?.en ?? '').trim())
      .filter(Boolean)
      .slice(0, 8);
    if (!definitions.length && englishDefinitions?.trim()) {
      return {
        definitions: englishDefinitions.split(/\n+/).map((line) => line.trim()).filter(Boolean).slice(0, 12),
        examples,
      };
    }
    return { definitions, examples };
  }

  /** Learner card from dictionary evidence — do not dump raw senses/examples. */
  private async enrichLearningCardFromEvidence(
    word: string,
    evidence: { definitions: string[]; examples: string[] },
    phonetic: string,
  ): Promise<WordEnrichmentData> {
    const provider = await this.getProvider();
    const defLines = evidence.definitions.map((line, i) => `${i + 1}. ${line}`).join('\n');
    const dictExLines = evidence.examples.map((line, i) => `${i + 1}. ${line}`).join('\n');

    const prompt = `You are a senior bilingual lexicographer building a Chinese-English learner card for Chinese B1-B2 learners.

## Task
Given an English word and dictionary evidence, produce a LEARNING card. Dictionary content is evidence only — do NOT copy its full sense inventory, ordering, wording, or examples.

## Input
Word: "${word}"
Current phonetic (keep if present): ${phonetic || '(none)'}

English definitions (evidence):
${defLines || '(none)'}

Dictionary example sentences (reference only — do NOT copy; write NEW learner examples):
${dictExLines || '(none)'}

## Output Schema
Return ONLY raw JSON (no markdown):
{
  "chineseTranslation": "n. 礼物 / v. 给；提供",
  "phonetic": "标准美式IPA，带 / /；若上方已有音标则原样返回",
  "meanings": [{ "partOfSpeech": "v.", "chineseGloss": "给" }],
  "examples": [
    { "en": "原创日常英文例句", "zh": "自然中文翻译", "level": "basic" },
    { "en": "...", "zh": "...", "level": "intermediate" },
    { "en": "...", "zh": "...", "level": "advanced" }
  ],
  "description": "面向中国 B1-B2 学习者，具体、准确、详细但精炼，中文正文建议160–260字。依次写全四节：**核心含义：**、**用法提示：**、**易错点：**、**常见搭配：**，标题不能改名。冒号在加粗内，后面空一格再写正文。每节一个短段，小节间空一行。常见搭配优先3条，写成“\`English phrase\`（简短中文译法）”，用顿号连接。",
  "memoryTip": "一句话记忆技巧（中文，30字以内）"
}

## Rules
- chineseTranslation / meanings (CRITICAL — same as AdminContentAiService.enrichVocabulary):
  - Dictionary is evidence ONLY — do NOT copy its full sense inventory, ordering, wording, or long definition prose.
  - chineseTranslation: 按词性分组的简洁中文关键词. Each POS group MUST start with an allow-list abbreviation only: n. v. adj. adv. pron. prep. conj. interj. num. det. art. phr. modal v. Never "other", never Chinese POS (名词/动词), never full English POS (noun/verb). Uncertain → phr.
  - Same POS senses joined with ； ; different POS with / . Example: n. 苹果；苹果树 / v. 结果实
  - Decide sense count from the word itself (no fixed 2–3 quota): keep every modern general-English sense that materially helps Chinese B1-B2 learners; omit archaic/legal/dialectal/obscure/narrowly technical senses.
  - Each Chinese gloss is a KEYWORD, under 12 Chinese characters — no explanatory sentences, usage notes, or more than two near-synonyms in one gloss.
  - meanings[].chineseGloss follows the same under-12 keyword rule; POS abbreviations only.
- examples: exactly 3-4 NEW sentences (not copied from dictionary); mix basic/intermediate/advanced; natural daily contexts.
- description must include all four sections; do not dump a dictionary list.`;

    const { text } = await generateText({
      model: provider(),
      prompt,
      temperature: 0.35,
      maxOutputTokens: 2200,
    });

    const cleaned = this.extractJson(text).replace(/```json\n?/g, '').replace(/```\n?/g, '').trim();
    const parsed = JSON.parse(cleaned);
    const meanings = Array.isArray(parsed.meanings)
      ? parsed.meanings
          .map((item: any) => ({
            partOfSpeech: String(item?.partOfSpeech ?? '').trim(),
            chineseGloss: String(item?.chineseGloss ?? '').trim(),
          }))
          .filter((item: { chineseGloss: string }) => item.chineseGloss)
      : [];
    const examples = Array.isArray(parsed.examples)
      ? parsed.examples
          .map((item: any) => ({
            en: String(item?.en ?? '').trim(),
            zh: String(item?.zh ?? '').trim(),
            level: String(item?.level ?? 'intermediate'),
          }))
          .filter((item: { en: string }) => item.en)
          .slice(0, 6)
      : [];

    return {
      chineseTranslation: this.sanitizeLookupMeaning(String(parsed.chineseTranslation ?? '').trim()),
      phonetic: phonetic || String(parsed.phonetic ?? '').trim(),
      audioUrl: '',
      meanings: meanings.map((item) => ({
        ...item,
        partOfSpeech: item.partOfSpeech.replace(/^other\.?$/i, 'phr.'),
      })),
      examples,
      memoryTip: String(parsed.memoryTip ?? '').trim(),
      description: String(parsed.description ?? '').trim(),
    };
  }

  /** Same as AdminContentAiService.sanitizeVocabularyMeaning: never leave POS label "other". */
  private sanitizeLookupMeaning(meaning: string) {
    if (!meaning?.trim()) return '';
    return meaning
      .replace(/(^|[\s/])other\.?(?=\s|$)/gi, '$1phr.')
      .replace(/\bother\b(?=\s*[:：])/gi, 'phr.')
      .trim();
  }

  /** 批量翻译：单词 + 例句列表 → { wordZh, examplesZh[] } */
  private async enrichFromDictionary(word: string) {
    try {
      const res = await fetch(
        `https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(word)}`,
      )
      if (!res.ok) return null

      const entries: DictApiEntry[] = await res.json()
      const entry = entries[0]
      if (!entry) return null

      // 发音
      const phonetic = entry.phonetic
        ?? entry.phonetics.find((p) => p.text)?.text
        ?? undefined
      const audioUrl = entry.phonetics.find((p) => p.audio)?.audio ?? undefined

      // 义项
      const meanings = entry.meanings.flatMap((m) =>
        m.definitions.map((d) => ({
          partOfSpeech: m.partOfSpeech,
          chineseGloss: d.definition,
        })),
      )

      // 例句（去重，最多 5 条）
      const seen = new Set<string>()
      const examples = entry.meanings
        .flatMap((m) =>
          m.definitions
            .filter((d) => d.example && !seen.has(d.example))
            .map((d) => {
              seen.add(d.example!)
              return { en: d.example!, zh: '', level: 'intermediate' as const }
            }),
        )
        .slice(0, 5)

      return {
        phonetic,
        audioUrl,
        meanings: meanings.slice(0, 8),
        examples,
      }
    } catch {
      return null
    }
  }

  /** DeepSeek AI 完整回退（罕见词/短语，无词典证据时） */
  private async enrichFromAI(word: string): Promise<WordEnrichmentData> {
    const provider = await this.getProvider();

    const prompt = `请为英语单词/短语"${word}"提供学习辅助信息（与后台 enrichVocabulary 中文释义规则一致）。

请严格返回以下 JSON（不要 Markdown 代码块包裹）：

{
  "chineseTranslation": "n. 礼物 / v. 给；提供",
  "meanings": [
    { "partOfSpeech": "v.", "chineseGloss": "给" }
  ],
  "examples": [
    { "en": "自然英语例句。", "zh": "中文翻译。", "level": "basic" },
    { "en": "Intermediate example.", "zh": "中文翻译。", "level": "intermediate" },
    { "en": "Advanced/nuanced example.", "zh": "中文翻译。", "level": "advanced" }
  ],
  "description": "依次写全四节：**核心含义：**、**用法提示：**、**易错点：**、**常见搭配：**",
  "memoryTip": "一句话记忆技巧（中文，30字以内）"
}

Rules:
- chineseTranslation: 按词性分组的简洁中文关键词；POS 仅允许 n. v. adj. adv. pron. prep. conj. interj. num. det. art. phr. modal v.（禁止 other / 中文词性 / noun|verb 全词）；同词性用；，异词性用 /；义项数量由单词本身决定（不高估也不硬砍到 2–3）；每个中文义项≤12字关键词，不要词典长句/用法说明
- meanings: 与上一致，chineseGloss ≤12 字
- Exactly 3-4 examples mixing basic/intermediate/advanced
- All "zh" must be natural, accurate Chinese translations
- Use diverse real-world scenarios (daily life, study, work, travel) for examples
- description is the main 讲解; memoryTip is a short bonus tip`;

    const { text } = await generateText({
      model: provider(),
      prompt,
      temperature: 0.3,
      maxOutputTokens: 1600,
    });

    try {
      const cleaned = text.replace(/```json\n?/g, '').replace(/```\n?/g, '').trim();
      const parsed = JSON.parse(cleaned);
      return {
        chineseTranslation: this.sanitizeLookupMeaning(String(parsed.chineseTranslation ?? '').trim()),
        phonetic: String(parsed.phonetic ?? '').trim() || undefined,
        audioUrl: '',
        meanings: Array.isArray(parsed.meanings) ? parsed.meanings : [],
        examples: Array.isArray(parsed.examples) ? parsed.examples : [],
        memoryTip: String(parsed.memoryTip ?? '').trim(),
        description: String(parsed.description ?? '').trim(),
      };
    } catch {
      return { chineseTranslation: '（数据加载失败）', meanings: [], examples: [], memoryTip: '', description: '' };
    }
  }

  /**
   * Warmup batch generation only needs a usable teaching shape.
   * Target-form matching, bilingual tightness, and pedagogy are left to the
   * later AI alignment / quality review instead of dropping the whole group.
   */
  normalizeWarmupPipeline(pipeline: unknown): any[] {
    return (Array.isArray(pipeline) ? pipeline : []).flatMap((raw: any) => {
      const direction = raw?.direction === 'en_to_zh' ? 'en_to_zh' : 'zh_to_en';
      if (raw?.type === 'chunk_substitution' || raw?.type === 'pattern_drill') {
        const keyword = String(raw.type === 'chunk_substitution' ? raw.chunk ?? '' : raw.pattern ?? '').trim();
        const items = this.normalizeWarmupTranslationItems(raw.items, direction, {
          type: raw.type,
          keyword,
          meaning: raw.type === 'chunk_substitution' ? raw.chunkMeaning : raw.patternMeaning,
          direction,
          kind: raw.kind,
        });
        return keyword && items.length ? [{ ...raw, direction, items }] : [];
      }
      if (raw?.type === 'vocab_sentence_building') {
        const keyword = String(raw.vocabWord ?? '').trim();
        const patterns = (Array.isArray(raw.patterns) ? raw.patterns : [])
          .map((pattern: any) => ({
            ...pattern,
            items: this.normalizeWarmupTranslationItems(pattern?.items, direction, {
              type: 'vocab_sentence_building', keyword, meaning: raw.vocabMeaning, direction,
            }),
          }))
          .filter((pattern: any) => String(pattern.chunk ?? '').trim() && pattern.items.length);
        return keyword && patterns.length ? [{ ...raw, direction, patterns }] : [];
      }
      if (raw?.type === 'sentence_decomposition') {
        const normalized = this.normalizeWarmupSentenceDecomposition(raw);
        return normalized ? [normalized] : [];
      }
      return [];
    });
  }

  private normalizeWarmupTranslationItems(
    rawItems: unknown,
    direction: 'zh_to_en' | 'en_to_zh',
    dto: DrillGenerationDto,
  ) {
    return (Array.isArray(rawItems) ? rawItems : []).flatMap((raw: any) => {
      const answer = String(raw?.answer ?? '').trim();
      const zh = String(raw?.zh ?? '').trim();
      const en = String(raw?.en ?? '').trim();
      const prompt = direction === 'en_to_zh' ? (en || zh) : (zh || en);
      const resolvedAnswer = answer || (direction === 'en_to_zh' ? zh : en);
      if (!prompt || !resolvedAnswer) return [];
      const item = direction === 'en_to_zh'
        ? { en: prompt, answer: resolvedAnswer }
        : { zh: prompt, answer: resolvedAnswer };
      return [{ ...item, hint: this.sanitizeGeneratedHint(raw?.hint, dto, item) }];
    });
  }

  private normalizeWarmupSentenceDecomposition(raw: any) {
    const fullSentence = String(raw?.fullSentence ?? '').trim();
    const fullSentenceZh = String(raw?.fullSentenceZh ?? '').trim();
    const levels = (Array.isArray(raw?.levels) ? raw.levels : [])
      .map((level: any, index: number) => ({
        ...level,
        level: index + 1,
        label: String(level?.label ?? '').trim() || `第 ${index + 1} 步`,
        en: String(level?.en ?? '').trim(),
        zh: String(level?.zh ?? '').trim(),
        highlight: String(level?.highlight ?? '').trim(),
        hint: this.sanitizeGeneratedHint(level?.hint, {
          type: 'sentence_decomposition',
          keyword: String(raw?.sourceText ?? '').trim(),
        }, { zh: level?.zh, en: level?.en, answer: level?.en }),
      }))
      .filter((level: any) => level.en || level.zh);
    if (!fullSentence && !levels.length) return null;
    const resolvedFull = fullSentence || levels[levels.length - 1]?.en || '';
    const resolvedFullZh = fullSentenceZh || levels[levels.length - 1]?.zh || '';
    const normalizeEnglish = (value: string) => value.toLowerCase().replace(/[^a-z0-9'\s]/g, ' ').replace(/\s+/g, ' ').trim();
    const progressiveLevels = this.finalizeDecompositionLevels(levels, resolvedFull, resolvedFullZh, normalizeEnglish);
    if (!progressiveLevels) return null;
    return {
      ...raw,
      fullSentence: resolvedFull,
      fullSentenceZh: resolvedFullZh,
      levels: progressiveLevels,
    };
  }

  private warmupPipelineStructureKey(pipeline: any[]) {
    return JSON.stringify(pipeline.map((item) => {
      const base = {
        type: String(item?.type ?? ''),
        direction: String(item?.direction ?? ''),
      };
      if (item?.type === 'chunk_substitution') {
        return {
          ...base,
          chunk: String(item.chunk ?? ''),
          kind: String(item.kind ?? ''),
          itemCount: Array.isArray(item.items) ? item.items.length : 0,
        };
      }
      if (item?.type === 'pattern_drill') {
        return {
          ...base,
          pattern: String(item.pattern ?? ''),
          itemCount: Array.isArray(item.items) ? item.items.length : 0,
        };
      }
      if (item?.type === 'vocab_sentence_building') {
        return {
          ...base,
          vocabWord: String(item.vocabWord ?? ''),
          patterns: (Array.isArray(item.patterns) ? item.patterns : []).map((pattern: any) => ({
            chunk: String(pattern?.chunk ?? ''),
            itemCount: Array.isArray(pattern?.items) ? pattern.items.length : 0,
          })),
        };
      }
      if (item?.type === 'sentence_decomposition') {
        return {
          ...base,
          sourceText: String(item.sourceText ?? ''),
          sourceKind: String(item.sourceKind ?? ''),
          levelCount: Array.isArray(item.levels) ? item.levels.length : 0,
        };
      }
      return base;
    }));
  }

  private restoreWarmupPipelineMetadata(source: any[], candidate: any[]) {
    return candidate.map((item, index) => {
      const original = source[index];
      if (item.type === 'chunk_substitution') {
        return {
          ...item,
          title: original.title,
          chunk: original.chunk,
          chunkMeaning: original.chunkMeaning,
          kind: original.kind,
        };
      }
      if (item.type === 'pattern_drill') {
        return {
          ...item,
          title: original.title,
          pattern: original.pattern,
          patternMeaning: original.patternMeaning,
        };
      }
      if (item.type === 'vocab_sentence_building') {
        return {
          ...item,
          title: original.title,
          vocabWord: original.vocabWord,
          vocabMeaning: original.vocabMeaning,
          patterns: item.patterns.map((pattern: any, patternIndex: number) => ({
            ...pattern,
            chunk: original.patterns[patternIndex].chunk,
          })),
        };
      }
      if (item.type === 'sentence_decomposition') {
        return {
          ...item,
          title: original.title,
          sourceText: original.sourceText,
          sourceKind: original.sourceKind,
        };
      }
      return item;
    });
  }

  /** 二次低温修订只处理双语错配；结构或目标材料一旦漂移，就安全回退到首次生成结果。 */
  async refineWarmupPipelineAlignment(params: {
    pipeline: any[];
    topicTitle: string;
    difficulty: string;
  }) {
    if (!params.pipeline.length) return params.pipeline;
    const runtime = await this.getLlmRuntime();
    const prompt = buildWarmupPipelineAlignmentPrompt({
      topicTitle: params.topicTitle,
      difficulty: params.difficulty,
      pipeline: params.pipeline,
    });

    try {
      let refinedRaw: Array<Record<string, unknown>>;
      if (this.prefersNativeWarmupJson(runtime.config)) {
        refinedRaw = await this.generateHybridWarmupPipeline(
          runtime.config,
          WARMUP_PIPELINE_ALIGNMENT_SYSTEM_PROMPT,
          prompt,
          0,
        );
      } else {
        const { text } = await generateText({
          model: runtime.provider(),
          system: WARMUP_PIPELINE_ALIGNMENT_SYSTEM_PROMPT,
          prompt,
          temperature: 0,
          maxOutputTokens: WARMUP_PIPELINE_MAX_OUTPUT_TOKENS,
        });
        const parsed = JSON.parse(this.extractJson(text).trim()) as { pipeline?: unknown };
        if (!Array.isArray(parsed.pipeline)) throw new Error('alignment output is missing pipeline');
        refinedRaw = parsed.pipeline as Array<Record<string, unknown>>;
      }

      const refined = this.normalizeWarmupPipeline(refinedRaw);
      if (this.warmupPipelineStructureKey(refined) !== this.warmupPipelineStructureKey(params.pipeline)) {
        this.logger.warn('[warmup-align] 语义修订改变了题组结构或目标材料，已回退首次生成结果');
        return params.pipeline;
      }
      return this.restoreWarmupPipelineMetadata(params.pipeline, refined);
    } catch (error) {
      this.logger.warn(`[warmup-align] 语义修订失败，已回退首次生成结果: ${error instanceof Error ? error.message : String(error)}`);
      return params.pipeline;
    }
  }

  /**
   * Review authoring quality without persisting changes. The client shows each
   * suggested replacement beside the original and only applies it after the
   * author confirms, so AI cleanup can never silently overwrite editorial work.
   */
  async validateWarmupPipeline(dto: WarmupPipelineQualityDto) {
    const pipeline = Array.isArray(dto.pipeline) ? dto.pipeline : [];
    if (!pipeline.length) return { reviews: [] };

    const runtime = await this.getLlmRuntime();
    const items = pipeline.map((item) => ({ ...item, id: String(item.id ?? '') })).filter((item) => item.id);
    // Audio URLs and generated asset ids do not affect editorial quality, but
    // they add a surprising amount of context to a large pipeline request.
    // Keep the audit focused on learner-facing content and return quickly.
    const auditItems = items.map((item) => JSON.parse(JSON.stringify(item, (key, value) => (
      key === 'audioUrl' || key === 'audioAssetId' ? undefined : value
    ))));
    const system = `You are a meticulous ESL exercise editor for Chinese learners.
Audit the ENTIRE warmup pipeline, not isolated groups. Check: Chinese-to-English prompts are direct translations of their English answers (not vague scenarios); each target word/chunk/pattern is actually practised in the English side; every answer sounds like something a speaker would naturally say for the target's own meaning, speech act, and grammar — never a mechanically padded sentence, bare repetition, invented scene, or generic template applied to an incompatible target; directions and fields are correct; titles describe the teaching goal rather than only repeating the target; the pipeline should include meaningful variety across exercise types and both zh_to_en / en_to_zh when the material supports it.

HINT QUALITY CHECK (required):
- Hints must be English words only (e.g. usually; at nine / just / yesterday; at home). Chinese hints are invalid.
- Bad hints: restating the target chunk/pattern, writing Chinese, or using labels like 关键词：/句块线索：/句型线索：/结构迁移.
- When rewriting a replacement, rewrite every item hint to the compact non-target style.
${DRILL_HINT_WRITING_RULES}

HOMOGENEITY / DIVERSITY CHECK (required): compare every exercise with the rest of the pipeline. Flag repeated semantic scenarios, stock collocations, sentence frames, information structures, or communicative moves even when the target material differs. A change of name, subject, place, or one noun does NOT make two exercises meaningfully distinct. Assess diversity across situation, relationship between speakers, communicative purpose, tone, grammar shape, and added detail. Prefer a balanced range of everyday contexts and speech acts. When you flag homogeneity, state the repeated pattern in Chinese issues and rewrite the flagged group's examples into a genuinely different context while preserving its exact target material.

Return ONLY valid JSON:
{"reviews":[{"itemId":"existing id","severity":"high|medium|low","summary":"short Chinese diagnosis","issues":["specific Chinese issue"],"replacement":{...the COMPLETE corrected item, preserving the exact id and type}}]}

Only return a review when a change is genuinely needed. Return ZERO OR ONE review only: choose the single highest-impact issue across the entire pipeline. Prioritise a diversity/homogeneity problem when it affects multiple exercises; after the author applies or keeps it, the next quality check will identify the next issue. Every replacement must preserve the exercise type, id, target material and intended direction. Do not invent material outside the original item. Keep summary and issues concise. Do not wrap JSON in Markdown.`;
    const prompt = `Topic: ${dto.topicTitle || '未命名话题'}\nDifficulty: ${dto.difficulty || 'L2'}\n\nPipeline to audit:\n${JSON.stringify(auditItems)}`;
    try {
      let parsed: { reviews?: any[] };
      if (this.llmChat.prefersNativeJsonMode(runtime.config)) {
        parsed = await this.generateHybridWarmupQualityReview(runtime.config, system, prompt);
      } else {
        const { text } = await generateText({
          model: runtime.provider(), system, prompt, temperature: 0.1, maxOutputTokens: 8_000,
        });
        parsed = JSON.parse(this.extractJson(text).trim()) as { reviews?: any[] };
      }
      const knownIds = new Set(items.map((item) => item.id));
      const reviews = (Array.isArray(parsed.reviews) ? parsed.reviews : [])
        .filter((review) => knownIds.has(String(review?.itemId ?? '')) && review?.replacement && typeof review.replacement === 'object')
        .slice(0, 1)
        .map((review) => ({
          itemId: String(review.itemId),
          severity: ['high', 'medium', 'low'].includes(review.severity) ? review.severity : 'medium',
          summary: String(review.summary ?? '建议调整此题组').trim(),
          issues: (Array.isArray(review.issues) ? review.issues : []).map((issue) => String(issue).trim()).filter(Boolean).slice(0, 4),
          replacement: this.sanitizeWarmupReplacementHints({ ...review.replacement, id: String(review.itemId) }),
        }));
      return { reviews };
    } catch (error) {
      this.logger.warn(`Warmup pipeline quality check failed: ${error instanceof Error ? error.message : String(error)}`);
      throw new BadRequestException('质量校验失败，请稍后重试');
    }
  }

  /** Bind old warmup groups to the current topic pool and write materialRef. */
  async bindWarmupMaterialRefs(dto: BindWarmupMaterialRefsDto) {
    const pipeline = Array.isArray(dto.pipeline) ? dto.pipeline : [];
    if (!pipeline.length) return { bindings: [] };

    const pool = {
      vocabs: (dto.materials?.vocabs ?? []).filter((item) => item.id && item.word),
      chunks: (dto.materials?.chunks ?? []).filter((item) => item.id && item.text),
      patterns: (dto.materials?.patterns ?? []).filter((item) => item.id && item.pattern),
    };
    if (!pool.vocabs.length && !pool.chunks.length && !pool.patterns.length) {
      throw new BadRequestException('当前话题还没有可绑定的材料池');
    }

    const poolIds = {
      vocab: new Set(pool.vocabs.map((item) => String(item.id))),
      chunk: new Set(pool.chunks.map((item) => String(item.id))),
      pattern: new Set(pool.patterns.map((item) => String(item.id))),
    };
    const lemmaOf = (kind: 'vocab' | 'chunk' | 'pattern', id: string) => {
      if (kind === 'vocab') return pool.vocabs.find((item) => item.id === id)?.word ?? '';
      if (kind === 'chunk') return pool.chunks.find((item) => item.id === id)?.text ?? '';
      return pool.patterns.find((item) => item.id === id)?.pattern ?? '';
    };

    const compactItem = (item: Record<string, unknown>) => {
      const type = String(item.type ?? '');
      const direction = item.direction === 'en_to_zh' ? 'en_to_zh' : 'zh_to_en';
      const samples = type === 'sentence_decomposition'
        ? [item.fullSentence, ...(Array.isArray(item.levels) ? item.levels.map((level) => (level as Record<string, unknown>)?.en) : [])]
        : type === 'vocab_sentence_building'
          ? (Array.isArray(item.patterns) ? item.patterns : []).flatMap((pattern) => {
              const group = pattern as Record<string, unknown>;
              return Array.isArray(group.items)
                ? group.items.map((row) => {
                    const entry = row as Record<string, unknown>;
                    return direction === 'en_to_zh' ? entry.en : entry.answer;
                  })
                : [];
            })
          : (Array.isArray(item.items) ? item.items : []).map((row) => {
              const entry = row as Record<string, unknown>;
              return direction === 'en_to_zh' ? entry.en : entry.answer;
            });
      return {
        id: String(item.id ?? ''),
        type,
        kind: item.kind,
        direction: item.direction,
        title: item.title,
        target: item.chunk ?? item.pattern ?? item.vocabWord ?? item.sourceText ?? '',
        sourceKind: item.sourceKind,
        samples: samples.map((text) => String(text ?? '').trim()).filter(Boolean).slice(0, 4),
      };
    };

    const items = pipeline
      .map((item) => ({ ...item, id: String(item.id ?? '') }) as Record<string, unknown> & { id: string })
      .filter((item) => item.id);
    const alreadyBound = items.flatMap((item) => {
      const ref = item.materialRef as { kind?: string; id?: string; lemma?: string } | undefined;
      if (ref?.id && (ref.kind === 'vocab' || ref.kind === 'chunk' || ref.kind === 'pattern') && poolIds[ref.kind].has(ref.id)) {
        return [{
          itemId: item.id,
          materialRef: { kind: ref.kind, id: ref.id, lemma: lemmaOf(ref.kind, ref.id) || ref.lemma || '' },
          reason: `已确认绑定${ref.kind === 'vocab' ? '单词库' : ref.kind === 'chunk' ? '句块库' : '句型库'}「${lemmaOf(ref.kind, ref.id) || ref.lemma}」`,
        }];
      }
      return [];
    });
    const pending = items.filter((item) => !alreadyBound.some((binding) => binding.itemId === item.id));
    if (!pending.length) return { bindings: alreadyBound };

    const runtime = await this.getLlmRuntime();
    const system = `You bind existing ESL warmup exercise groups to ONE material from the current topic pool.
Read each group's declared target and sample English sentences. The sentences may use inflected forms, but you must bind the pool's original material.
Only use ids that appear in the pool. Never invent a material.
If a group does not practise any current pool material, return materialId null and explain why in Chinese.

Return ONLY valid JSON:
{"bindings":[{"itemId":"existing id","materialKind":"vocab"|"chunk"|"pattern"|null,"materialId":"pool id"|null,"lemma":"pool original form"|null,"reason":"short Chinese reason"}]}`;
    const prompt = `Topic: ${dto.topicTitle || '未命名话题'}
Difficulty: ${dto.difficulty || 'L2'}

Current pool:
Vocabs:
${pool.vocabs.map((item) => `- [vocab:${item.id}] ${item.word}${item.meaning ? ` (${item.meaning})` : ''}`).join('\n') || '- (none)'}
Chunks:
${pool.chunks.map((item) => `- [chunk:${item.id}] ${item.text}${item.meaning ? ` (${item.meaning})` : ''}`).join('\n') || '- (none)'}
Patterns:
${pool.patterns.map((item) => `- [pattern:${item.id}] ${item.pattern}${item.meaning ? ` (${item.meaning})` : ''}`).join('\n') || '- (none)'}

Groups to bind:
${JSON.stringify(pending.map(compactItem), null, 2)}`;

    try {
      const { text } = await generateText({
        model: runtime.provider(),
        system,
        prompt,
        temperature: 0.1,
        maxOutputTokens: 6_000,
      });
      const parsed = JSON.parse(this.extractJson(text).trim()) as { bindings?: Array<Record<string, unknown>> };
      const pendingIds = new Set(pending.map((item) => item.id));
      const aiBindings = (Array.isArray(parsed.bindings) ? parsed.bindings : [])
        .filter((binding) => pendingIds.has(String(binding?.itemId ?? '')))
        .map((binding) => {
          const itemId = String(binding.itemId);
          const kind = binding.materialKind === 'vocab' || binding.materialKind === 'chunk' || binding.materialKind === 'pattern'
            ? binding.materialKind
            : null;
          const materialId = String(binding.materialId ?? '').trim();
          const valid = Boolean(kind && materialId && poolIds[kind].has(materialId));
          return {
            itemId,
            materialRef: valid && kind
              ? { kind, id: materialId, lemma: lemmaOf(kind, materialId) }
              : null,
            reason: String(binding.reason ?? (valid ? '已绑定材料库' : '没有对应到当前材料池')).trim(),
          };
        });
      const returnedIds = new Set(aiBindings.map((binding) => binding.itemId));
      const missing = pending
        .filter((item) => !returnedIds.has(item.id))
        .map((item) => ({ itemId: item.id, materialRef: null, reason: 'AI 没有返回这组题的绑定结果' }));
      return { bindings: [...alreadyBound, ...aiBindings, ...missing] };
    } catch (error) {
      this.logger.warn(`Warmup materialRef bind failed: ${error instanceof Error ? error.message : String(error)}`);
      throw new BadRequestException('材料库绑定检查失败，请稍后重试');
    }
  }

  /** AI 生成练习题：根据关键词和题型批量生成练习项目 */
  async generateDrills(dto: DrillGenerationDto) {
    const runtime = await this.getLlmRuntime();
    const provider = runtime.provider;
    const count = Math.min(dto.count ?? 4, 8);
    const direction = dto.direction ?? 'zh_to_en';
    const kind = dto.kind ?? 'chunk';
    const generationContext = this.buildDrillGenerationContext(dto);

    // ── Generate per-item teaching hints ──
    if (dto.generateHints && dto.items?.length) {
      const system = buildDrillHintsSystemPrompt(dto.type, dto.items.length, dto.keyword);

      const isEnToZh = dto.direction === 'en_to_zh';
      const isDecomposition = dto.type === 'sentence_decomposition';
      const promptLabel = isEnToZh ? 'English prompt' : 'Chinese prompt';
      const answerLabel = isEnToZh ? 'Chinese answer' : 'English answer';
      const itemsJson = dto.items.map((it, i) => {
        if (isDecomposition) {
          return `[${i + 1}] Chinese: ${it.zh || '(missing)'} | English: ${it.en || it.answer || '(missing)'}`;
        }
        const promptText = this.getDrillPromptText(it, dto.direction);
        const answerText = this.getDrillAnswerText(it, dto.direction);
        return `[${i + 1}] ${promptLabel}: ${promptText || '(missing)'} | ${answerLabel}: ${answerText || '(missing)'}`;
      }).join('\n')
      const user = `Type: ${dto.type}, Target (already known — DO NOT tip it): "${dto.keyword}"${dto.meaning ? `, Meaning: ${dto.meaning}` : ''}, Direction: ${dto.direction ?? 'zh_to_en'}${generationContext}
For each item, give ONLY non-target English supporting words from the sentence (examples: just / finally / yesterday; at home / last night). No Chinese. No 关键词： labels.${isDecomposition ? '\nThis is sentence decomposition. For each level, tip only the English words newly added at THAT level.' : ''}
Exercises:
${itemsJson}`;

      try {
        const object = await this.generateDrillHintsObject({
          config: runtime.config,
          provider,
          system,
          prompt: user,
          dto,
        });
        return { hints: this.normalizeDrillHints(object.hints, dto) };
      } catch (error) {
        this.logger.debug(`Structured drill hint generation fell back to text JSON: ${error instanceof Error ? error.message : String(error)}`);
      }

      try {
        const { text } = await generateText({
          model: provider(),
          system,
          prompt: user,
          temperature: 0.6,
          maxOutputTokens: Math.max(500, dto.items.length * 120),
        });
        return { hints: this.normalizeDrillHints(this.parseDrillHintText(text), dto) };
      } catch (error) {
        this.logger.warn(`Text drill hint generation failed: ${error instanceof Error ? error.message : String(error)}`);
        return { hints: this.buildFallbackDrillHints(dto) };
      }
    }

    // ── Polish existing items: improve Chinese prompts and English answers ──
    if (dto.polish && dto.items?.length) {
      const system = `You are an ESL content editor for Chinese learners of English.
Polish the following exercise items to make them more natural, idiomatic, and pedagogically effective.

Rules:
- For zh_to_en, make each Chinese prompt (zh) an accurate, natural Chinese translation of its English answer — never turn it into a scenario or a communicative task.
- Refine the English answers (answer) to be more idiomatic while keeping the target keyword "${dto.keyword}".
- Keep the original meaning and difficulty level.
- For en_to_zh direction, use the "en" field for the English sentence and "answer" for Chinese — polish both accordingly.
- Fix any grammar issues, awkward phrasing, or unnatural collocations.
- Each answer MUST still naturally include the target chunk/pattern: "${dto.keyword}".
- Also rewrite each item's hint following HINT WRITING RULES: English supporting words only, such as yesterday; at home. Never write Chinese. Never restate "${dto.keyword}".
${DRILL_HINT_WRITING_RULES}
${DRILL_TRANSLATION_ITEM_CONTRACT}

Return ONLY a JSON object (no markdown):
{ "items": [{ "zh": "Chinese prompt", "en": "English prompt only for en_to_zh", "answer": "answer in the required direction", "hint": "yesterday; at home" }, ...] }`;

      const itemsJson = dto.items.map((it, i) =>
        `[${i + 1}] ZH: ${it.zh ?? ''} | EN: ${it.en ?? ''} | Answer: ${it.answer ?? ''} | Hint: ${it.hint ?? ''}`
      ).join('\n')
      const user = `Type: ${dto.type}, Keyword: "${dto.keyword}"${dto.meaning ? `, Meaning: ${dto.meaning}` : ''}, Direction: ${dto.direction ?? 'zh_to_en'}\nItems to polish:\n${itemsJson}`;

      try {
        const { text } = await generateText({
          model: provider(),
          system,
          prompt: user,
          temperature: 0.5,
          maxOutputTokens: 1500,
        });
        const cleaned = text.replace(/```json\n?/g, '').replace(/```\n?/g, '').trim();
        const parsed = JSON.parse(cleaned);
        return { items: this.normalizeGeneratedTranslationItems(parsed.items, dto) };
      } catch {
        return { items: dto.items };
      }
    }

    if (dto.type === 'chunk_substitution') {
      const system = `You are an ESL exercise generator for Chinese learners of English.
Create ${count} Chinese→English translation exercises focusing on the target word/chunk.

Rules:
- Each item has a Chinese prompt (zh) that is the direct, complete Chinese translation of the expected English answer (answer). Do NOT write a scenario, a speaking task, or extra context in zh.
- The English answer MUST naturally include the target word/chunk: "${dto.keyword}".
- If direction is "en_to_zh", swap: the prompt is the English sentence and answer is the Chinese translation.
- Keep sentences natural, practical, and at an intermediate level.
- Vary the sentence contexts (different situations, verb tenses, subjects).
- ${DRILL_HINT_OUTPUT_REQUIREMENT}
- ${DRILL_TRANSLATION_ITEM_CONTRACT}
- Use the topic material pool below. Prefer unused vocabulary/chunks when they fit.

Return ONLY a JSON object (no markdown):
For zh_to_en use { "items": [{ "zh": "完整英文句的准确中文翻译", "answer": "完整英文句", "hint": "usually; at nine" }] }.
For en_to_zh use { "items": [{ "en": "complete English sentence", "answer": "中文答案", "hint": "but; late" }] }.
Hints tip non-target parts only.`;

      const user = `Target: "${dto.keyword}"${dto.meaning ? ` (${dto.meaning})` : ''}
Direction: ${direction}
Kind: ${kind}
Count: ${count}
Prefer natural variety. If generating multiple items, keep them meaningfully different in situation and grammar shape.${generationContext}`;

      const { text } = await generateText({
        model: provider(),
        system,
        prompt: user,
        temperature: 0.7,
        maxOutputTokens: 1200,
      });
      try {
        const cleaned = this.extractJson(text).replace(/```json\n?/g, '').replace(/```\n?/g, '').trim();
        const parsed = JSON.parse(cleaned);
        return { items: this.normalizeGeneratedTranslationItems((parsed.items ?? []).slice(0, count), dto) };
      } catch {
        return { items: [] };
      }
    }

    if (dto.type === 'vocab_sentence_building') {
      const availableChunks = dto.chunks?.length ? dto.chunks.slice(0, 6).join(', ') : '';
      const system = `You are an ESL exercise generator.
Create vocabulary sentence-building exercises for the word: "${dto.keyword}".

For each pattern:
- "chunk" is a sentence starter or collocation frame using the target word (e.g., "She easily...", "I find it easy to...")
- Each pattern has 2-3 "items" with zh (the accurate Chinese translation of answer) and answer (English full sentence using the chunk)
- Vary the patterns to show different uses of the word
- ${DRILL_HINT_OUTPUT_REQUIREMENT}
- ${DRILL_TRANSLATION_ITEM_CONTRACT}
- Use the topic material pool below. Prefer unused sentence patterns/chunks when they fit.

${availableChunks ? `You may use these available chunks as inspiration: ${availableChunks}` : ''}

Return ONLY a JSON object (no markdown):
For zh_to_en use { "patterns": [{ "chunk": "sentence starter", "items": [{ "zh": "完整英文句的准确中文翻译", "answer": "完整英文句", "hint": "finally; more" }] }] }.
For en_to_zh use "en" instead of "zh" and make answer Chinese.
Hints tip non-target parts only.`;

      const user = `Word: "${dto.keyword}"${dto.meaning ? ` (${dto.meaning})` : ''}
Create 3 patterns with 2-3 items each.${generationContext}`;

      const { text } = await generateText({
        model: provider(),
        system,
        prompt: user,
        temperature: 0.7,
        maxOutputTokens: 1500,
      });
      try {
        const cleaned = this.extractJson(text).replace(/```json\n?/g, '').replace(/```\n?/g, '').trim();
        const parsed = JSON.parse(cleaned);
        let hintIndex = 0;
        const allItems = (parsed.patterns ?? []).flatMap((pattern: any) => pattern.items ?? []);
        const hints = this.buildFallbackDrillHints({ ...dto, itemCount: allItems.length, items: allItems });
        return {
          patterns: (parsed.patterns ?? []).map((pattern: any) => ({
            ...pattern,
            items: this.normalizeGeneratedTranslationItems(
              (pattern.items ?? []).map((item: any) => ({ ...item, hint: item.hint?.trim() || hints[hintIndex++] || '' })),
              dto,
            ),
          })),
        };
      } catch {
        return { patterns: [] };
      }
    }

    if (dto.type === 'sentence_decomposition') {
      // Mode 1: Generate a complex long sentence from a simple chunk/pattern
      if (dto.generateSentence) {
        const chunk = dto.keyword;
        const system = `You are an ESL exercise generator for Chinese learners of English.
Given a simple English chunk or pattern, generate a rich, natural long sentence that expands it into a realistic conversational context.

The sentence should:
- Be 12-25 words long
- Sound like natural spoken English
- Add time, place, reason, or manner to make it vivid
- Be suitable for sentence decomposition exercises
- Fit the topic material pool and difficulty below.
- MUST contain the assigned chunk/pattern exactly; do not replace it with a synonym.

Return ONLY a JSON object (no markdown):
{ "fullSentence": "the generated long English sentence", "fullSentenceZh": "Chinese translation" }`;

        const user = `Chunk: "${chunk}"${dto.meaning ? `\nMeaning: ${dto.meaning}` : ''}${generationContext}`;

        const { text } = await generateText({
          model: provider(),
          system,
          prompt: user,
          temperature: 0.7,
          maxOutputTokens: 500,
        });
        try {
          const cleaned = text.replace(/```json\n?/g, '').replace(/```\n?/g, '').trim();
          return this.normalizeGeneratedLongSentence(JSON.parse(cleaned), chunk);
        } catch {
          return { fullSentence: '', fullSentenceZh: '' };
        }
      }

      // Mode 2: Decompose a full sentence into progressive levels
      const fullSentence = dto.sentence ?? dto.keyword;
      const fullZh = dto.zh ?? '';
      const system = `You are an ESL exercise generator.
Decompose a long English sentence into 2 or 3 progressive levels, from simple to complete.
Do not output 4 or 5 levels.
Prefer 3 levels only when there is a real middle step. If the next expansion would already be the full sentence, stop at 2 levels.
Never repeat the same English sentence on two levels.

Each level builds on the previous, adding the next chunk of meaning:
- level 1: core sentence (subject + verb + essential complement, simplest grammatically complete form)
- optional level 2: add the main missing element(s) so the sentence is clearly closer to the full version, but still shorter than the full sentence
- last level: the full original sentence

Each level needs:
- "level": number 1-N
- "label": short Chinese description of what was added (e.g., "加对象", "加程度", "加时间", "加地点", "加原因", "完整句")
- "en": English sentence at this level
- "zh": Chinese translation of THIS level (progressive, not the same every level)
- "highlight": the exact newly added part (text that differentiates from previous level)
- "hint": English words newly added at THIS step only (e.g. yesterday / because of the traffic). Do not write Chinese. Do not restate the target material or reveal the full English of this level.

Return ONLY a JSON object (no markdown):
{ "levels": [{ "level": 1, "label": "...", "en": "...", "zh": "...", "highlight": "...", "hint": "yesterday" }, ...] }`;

      const user = `Full sentence: "${fullSentence}"${fullZh ? `\nChinese: ${fullZh}` : ''}${generationContext}`;

      const { text } = await generateText({
        model: provider(),
        system,
        prompt: user,
        temperature: 0.5,
        maxOutputTokens: 1500,
      });
      try {
        const cleaned = text.replace(/```json\n?/g, '').replace(/```\n?/g, '').trim();
        const normalized = this.normalizeSentenceDecomposition({
          fullSentence,
          fullSentenceZh: fullZh,
          levels: JSON.parse(cleaned).levels,
        }, fullSentence, false);
        return { levels: normalized?.levels ?? [] };
      } catch {
        return { levels: [] };
      }
    }

    if (dto.type === 'pattern_drill') {
      const system = `You are an ESL exercise generator for Chinese learners of English.
Create ${count} sentence-building exercises focusing on a target sentence pattern.

The pattern is a grammar framework with a variable slot. Learners must fill the slot to create complete sentences.

Rules:
- Each item has a Chinese prompt (zh) that is the direct, complete Chinese translation of the expected English answer (answer). Do NOT write a scenario, a speaking task, or extra context in zh.
- The English answer MUST follow the target pattern: "${dto.keyword}".
- If direction is "en_to_zh", swap: the prompt is the English sentence using the pattern, and answer is Chinese.
- Vary the slot fillers to show different real-world uses of the same pattern.
- Keep sentences practical and at an intermediate level.
- ${DRILL_HINT_OUTPUT_REQUIREMENT}
- ${DRILL_TRANSLATION_ITEM_CONTRACT}
- Use the topic material pool below. Prefer unused vocabulary/chunks when they fit.

Return ONLY a JSON object (no markdown):
For zh_to_en use { "items": [{ "zh": "完整英文句的准确中文翻译", "answer": "完整英文句", "hint": "about half an hour" }] }.
For en_to_zh use { "items": [{ "en": "complete English sentence", "answer": "中文答案", "hint": "before the meeting" }] }.
Hints tip non-target slot fillers / modifiers only, never the fixed pattern frame itself.`;

      const user = `Pattern: "${dto.keyword}"${dto.meaning ? ` (${dto.meaning})` : ''}
Direction: ${direction}
Count: ${count}
Create exercises where the learner practices this pattern with different content. Include en_to_zh when direction requests it.${generationContext}`;

      const { text } = await generateText({
        model: provider(),
        system,
        prompt: user,
        temperature: 0.7,
        maxOutputTokens: 1200,
      });
      try {
        const cleaned = this.extractJson(text).replace(/```json\n?/g, '').replace(/```\n?/g, '').trim();
        const parsed = JSON.parse(cleaned);
        return { items: this.normalizeGeneratedTranslationItems((parsed.items ?? []).slice(0, count), dto) };
      } catch {
        return { items: [] };
      }
    }

    return { items: [] };
  }
}

// ─── 类型定义 ────────────────────────────────────────────────

export interface WordEnrichmentData {
  chineseTranslation: string
  phonetic?: string
  audioUrl?: string
  meanings: Array<{ partOfSpeech: string; chineseGloss: string }>
  examples: Array<{ en: string; zh: string; level: string }>
  memoryTip: string
  /** 四小节学习讲解（词典证据 + AI 生成，非词典义项堆砌） */
  description?: string
}

interface DictApiEntry {
  word: string
  phonetic?: string
  phonetics: Array<{ text?: string; audio?: string }>
  meanings: Array<{
    partOfSpeech: string
    definitions: Array<{
      definition: string
      example?: string
      synonyms: string[]
      antonyms: string[]
    }>
    synonyms: string[]
    antonyms: string[]
  }>
}
