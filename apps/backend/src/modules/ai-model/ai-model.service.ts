import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { generateText } from 'ai';
import { PrismaService } from '../../common/prisma/prisma.service';
import type { AiProvider } from '@prisma/client';
import { LlmProviderFactory } from '../../common/llm/llm-provider.factory';

export type AiProviderType = 'stt' | 'tts' | 'llm';

export interface UpdateAiProviderDto {
  label?: string;
  model?: string;
  apiKey?: string;
  baseUrl?: string;
  config?: any;
  isActive?: boolean;
}

export interface CreateAiProviderDto {
  type?: AiProviderType;
  provider: string;
  label: string;
  model?: string;
  apiKey?: string;
  baseUrl?: string;
  config?: any;
}

@Injectable()
export class AiModelService {
  private readonly logger = new Logger(AiModelService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly llmFactory: LlmProviderFactory,
  ) {}

  /** 获取所有供应商 */
  async list(): Promise<AiProvider[]> {
    return this.prisma.aiProvider.findMany({ orderBy: { sortOrder: 'asc' } });
  }

  /** 获取按类型分组的所有供应商 */
  async listGrouped(): Promise<Record<AiProviderType, AiProvider[]>> {
    const all = await this.list();
    const grouped: Record<string, AiProvider[]> = { stt: [], tts: [], llm: [] };
    for (const p of all) {
      if (grouped[p.type]) grouped[p.type].push(p);
    }
    return grouped as Record<AiProviderType, AiProvider[]>;
  }

  /** 获取某类型当前激活的供应商 */
  async getActive(type: AiProviderType): Promise<AiProvider | null> {
    return this.prisma.aiProvider.findFirst({
      where: { type, isActive: true },
    });
  }

  /** 获取某个供应商 */
  async getById(id: string): Promise<AiProvider | null> {
    return this.prisma.aiProvider.findUnique({ where: { id } });
  }

  /** 更新供应商配置 */
  async update(id: string, dto: UpdateAiProviderDto): Promise<AiProvider> {
    return this.prisma.aiProvider.update({ where: { id }, data: dto });
  }

  /** 激活某个供应商（同一 type 下取消其他激活） */
  async create(dto: CreateAiProviderDto): Promise<AiProvider> {
    const type = dto.type ?? 'llm';
    if (!['stt', 'tts', 'llm'].includes(type)) {
      throw new BadRequestException('Unsupported provider type');
    }

    const provider = dto.provider.trim().toLowerCase();
    const label = dto.label.trim();
    if (!provider) throw new BadRequestException('Provider is required');
    if (!label) throw new BadRequestException('Label is required');

    const last = await this.prisma.aiProvider.findFirst({
      where: { type },
      orderBy: { sortOrder: 'desc' },
    });

    return this.prisma.aiProvider.create({
      data: {
        type,
        provider,
        label,
        model: dto.model?.trim() ?? '',
        apiKey: dto.apiKey?.trim() ?? '',
        baseUrl: dto.baseUrl?.trim() ?? '',
        config: dto.config,
        sortOrder: (last?.sortOrder ?? -1) + 1,
      },
    });
  }

  async remove(id: string): Promise<{ success: true }> {
    const provider = await this.prisma.aiProvider.findUnique({ where: { id } });
    if (!provider) throw new NotFoundException('Provider not found');
    if (['whisper', 'tencent', 'groq', 'minimax', 'cartesia', 'hume', 'elevenlabs', 'entts', 'deepseek', 'openai', 'bailian'].includes(provider.provider)) {
      throw new BadRequestException('Built-in providers cannot be deleted');
    }
    if (provider.isActive) {
      throw new BadRequestException('Active provider cannot be deleted');
    }

    await this.prisma.aiProvider.delete({ where: { id } });
    return { success: true };
  }

  async activate(id: string): Promise<AiProvider> {
    const provider = await this.prisma.aiProvider.findUnique({ where: { id } });
    if (!provider) throw new Error('Provider not found');

    // 取消同类型其他激活
    await this.prisma.aiProvider.updateMany({
      where: { type: provider.type, isActive: true },
      data: { isActive: false },
    });

    // 激活目标
    return this.prisma.aiProvider.update({
      where: { id },
      data: { isActive: true },
    });
  }

  private llmEnvFallback(provider?: string | null) {
    const name = (provider || 'deepseek').toLowerCase();
    if (name === 'openai') return process.env.OPENAI_API_KEY?.trim() || '';
    if (name === 'bailian') {
      return process.env.DASHSCOPE_API_KEY?.trim() || process.env.BAILIAN_API_KEY?.trim() || '';
    }
    return process.env.DEEPSEEK_API_KEY?.trim() || '';
  }

  /** 获取 LLM 配置（用于 LlmProviderFactory） */
  async getLlmConfig() {
    const active = await this.getActive('llm');
    const provider = active?.provider ?? 'deepseek';
    return {
      provider,
      apiKey: active?.apiKey || this.llmEnvFallback(provider),
      model: active?.model || (provider === 'bailian' ? 'qwen3.7-flash' : 'deepseek-v4'),
      baseUrl:
        active?.baseUrl
        || (provider === 'bailian'
          ? 'https://dashscope.aliyuncs.com/compatible-mode/v1'
          : provider === 'openai'
            ? 'https://api.openai.com/v1'
            : 'https://api.deepseek.com'),
    };
  }

  async testLlmProvider(id: string, prompt: string) {
    const provider = await this.getById(id);
    if (!provider) throw new NotFoundException('Provider not found');
    if (provider.type !== 'llm') throw new BadRequestException('Only LLM providers can use this test');
    const trimmedPrompt = prompt.trim();
    if (!trimmedPrompt) throw new BadRequestException('Prompt is required');

    const startedAt = Date.now();
    // 管理后台连通性测试默认关闭思考，避免百炼/DeepSeek 推理把简单测试拖到数十秒
    const model = this.llmFactory.create(
      {
        provider: provider.provider,
        apiKey: provider.apiKey || this.llmEnvFallback(provider.provider),
        model: provider.model,
        baseUrl: provider.baseUrl,
      },
      { thinking: 'disabled' },
    );
    const { text, usage } = await generateText({
      model,
      prompt: trimmedPrompt,
      maxOutputTokens: 500,
    });

    return {
      text,
      usage,
      elapsedMs: Date.now() - startedAt,
      provider: provider.provider,
      model: provider.model,
    };
  }

  /** 获取 STT 配置（含 provider 级默认参数）；可按 id 或 provider 名指定 */
  async getSttConfig(providerNameOrId?: string): Promise<{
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
  }> {
    const key = providerNameOrId?.trim();
    let selected = key
      ? await this.prisma.aiProvider.findFirst({
          where: {
            type: 'stt',
            OR: [{ id: key }, { provider: key }],
          },
        })
      : null;
    if (!selected) selected = await this.getActive('stt');

    const config = (selected?.config as any) ?? {};
    const provider = selected?.provider || process.env.STT_PROVIDER?.trim() || 'whisper';
    // 本地 .env 优先：长音频可直接把 WHISPER_TIMEOUT_MS / GROQ_STT_TIMEOUT_MS 调到 1 小时
    const envTimeoutMs = provider === 'whisper'
      ? Number(process.env.WHISPER_TIMEOUT_MS)
      : provider === 'groq'
        ? Number(process.env.GROQ_STT_TIMEOUT_MS)
        : provider === 'minimax'
          ? Number(process.env.MINIMAX_STT_TIMEOUT_MS)
          : provider === 'paraformer'
            ? Number(process.env.PARAFORMER_STT_TIMEOUT_MS)
            : NaN;
    const defaultTimeoutMs = provider === 'whisper'
      ? 3_600_000
      : provider === 'groq' || provider === 'minimax' || provider === 'paraformer'
        ? 600_000
        : undefined;
    const timeoutMs = Number.isFinite(envTimeoutMs) && envTimeoutMs > 0
      ? envTimeoutMs
      : typeof config.timeoutMs === 'number'
        ? config.timeoutMs
        : defaultTimeoutMs;

    const defaultModel = provider === 'groq'
      ? 'whisper-large-v3-turbo'
      : provider === 'minimax'
        ? 'asr-1.0'
        : provider === 'paraformer'
          ? 'paraformer-v2'
          : undefined;

    return {
      provider,
      model: selected?.model || defaultModel,
      temperature: typeof config.temperature === 'number' ? config.temperature : undefined,
      enableTimestamps: typeof config.enableTimestamps === 'boolean' ? config.enableTimestamps : undefined,
      inferenceUrl: provider === 'whisper'
        ? (selected?.baseUrl || process.env.WHISPER_INFERENCE_URL?.trim() || undefined)
        : undefined,
      timeoutMs,
      tencentSecretId: provider === 'tencent' ? (selected?.baseUrl || undefined) : undefined,
      tencentSecretKey: provider === 'tencent' ? (selected?.apiKey || undefined) : undefined,
      tencentRegion: provider === 'tencent' && typeof config.region === 'string' ? config.region : undefined,
      groqApiKey: provider === 'groq'
        ? (selected?.apiKey || process.env.GROQ_API_KEY?.trim() || undefined)
        : undefined,
      groqBaseUrl: provider === 'groq'
        ? (selected?.baseUrl || process.env.GROQ_BASE_URL?.trim() || 'https://api.groq.com/openai/v1')
        : undefined,
      minimaxApiKey: provider === 'minimax'
        ? (selected?.apiKey || process.env.MINIMAX_API_KEY?.trim() || undefined)
        : undefined,
      minimaxBaseUrl: provider === 'minimax'
        ? (selected?.baseUrl
          || process.env.MINIMAX_STT_BASE_URL?.trim()
          || process.env.MINIMAX_BASE_URL?.trim()
          || 'https://api.minimax.io')
        : undefined,
      paraformerApiKey: provider === 'paraformer'
        ? (selected?.apiKey
          || process.env.DASHSCOPE_API_KEY?.trim()
          || process.env.BAILIAN_API_KEY?.trim()
          || undefined)
        : undefined,
      paraformerBaseUrl: provider === 'paraformer'
        ? (selected?.baseUrl
          || process.env.PARAFORMER_BASE_URL?.trim()
          || process.env.DASHSCOPE_BASE_URL?.trim()
          || 'https://dashscope.aliyuncs.com')
        : undefined,
    };
  }

  /** 获取 TTS 配置（优先 AI Models 表，缺省再回退到环境变量） */
  async getTtsConfig(providerName?: string): Promise<{
    provider: string;
    model: string;
    apiKey: string;
    baseUrl: string;
    groupId?: string;
    config: Record<string, unknown>;
  }> {
    const normalizedProvider = providerName?.trim().toLowerCase();
    const provider = normalizedProvider
      ? await this.prisma.aiProvider.findFirst({ where: { type: 'tts', provider: normalizedProvider } })
      : await this.getActive('tts');
    const selectedProvider = provider?.provider || normalizedProvider || process.env.TTS_PROVIDER?.trim() || 'minimax';
    const config = ((provider?.config as Record<string, unknown> | null) ?? {}) as Record<string, unknown>;

    const envApiKey =
      selectedProvider === 'minimax'
        ? process.env.MINIMAX_API_KEY?.trim()
        : selectedProvider === 'cartesia'
          ? process.env.CARTESIA_API_KEY?.trim()
          : selectedProvider === 'hume'
            ? process.env.HUME_API_KEY?.trim()
            : selectedProvider === 'elevenlabs'
              ? process.env.ELEVENLABS_API_KEY?.trim()
              : '';

    const defaultModel =
      selectedProvider === 'entts'
        ? 'standard'
        : selectedProvider === 'cartesia'
        ? 'sonic-english'
        : selectedProvider === 'hume'
          ? '2'
          : selectedProvider === 'elevenlabs'
            ? 'eleven_multilingual_v2'
            : 'speech-2.8-hd';

    return {
      provider: selectedProvider,
      model: provider?.model || defaultModel,
      apiKey: provider?.apiKey || envApiKey || '',
      baseUrl: provider?.baseUrl || '',
      groupId: typeof config.groupId === 'string' ? config.groupId : undefined,
      config,
    };
  }

  /** 初始化内置供应商（幂等，仅在不存在时插入） */
  async seedDefaults() {
    const defaults = [
      { type: 'stt', provider: 'whisper', label: 'Whisper', model: '', apiKey: '', baseUrl: '', config: { timeoutMs: Number(process.env.WHISPER_TIMEOUT_MS ?? 3_600_000) }, sortOrder: 0 },
      { type: 'stt', provider: 'tencent', label: '腾讯云 ASR', model: '', apiKey: '', baseUrl: '', sortOrder: 1 },
      {
        type: 'stt',
        provider: 'groq',
        label: 'Groq Whisper',
        model: 'whisper-large-v3-turbo',
        apiKey: process.env.GROQ_API_KEY?.trim() || '',
        baseUrl: process.env.GROQ_BASE_URL?.trim() || 'https://api.groq.com/openai/v1',
        config: { enableTimestamps: true, temperature: 0 },
        sortOrder: 2,
      },
      {
        type: 'stt',
        provider: 'minimax',
        label: 'MiniMax ASR',
        model: 'asr-1.0',
        apiKey: process.env.MINIMAX_API_KEY?.trim() || '',
        baseUrl: process.env.MINIMAX_STT_BASE_URL?.trim() || process.env.MINIMAX_BASE_URL?.trim() || 'https://api.minimax.io',
        config: { enableTimestamps: true, timestampLevel: 'word', timeoutMs: Number(process.env.MINIMAX_STT_TIMEOUT_MS ?? 600_000) },
        sortOrder: 3,
      },
      {
        type: 'stt',
        provider: 'paraformer',
        label: '阿里云 Paraformer V2',
        model: 'paraformer-v2',
        apiKey: process.env.DASHSCOPE_API_KEY?.trim() || process.env.BAILIAN_API_KEY?.trim() || '',
        baseUrl: process.env.PARAFORMER_BASE_URL?.trim() || process.env.DASHSCOPE_BASE_URL?.trim() || 'https://dashscope.aliyuncs.com',
        config: {
          enableTimestamps: true,
          timestampAlignmentEnabled: true,
          languageHints: ['zh', 'en'],
          timeoutMs: Number(process.env.PARAFORMER_STT_TIMEOUT_MS ?? 600_000),
        },
        sortOrder: 4,
      },
      { type: 'tts', provider: 'minimax', label: 'MiniMax', model: 'speech-2.8-hd', apiKey: process.env.MINIMAX_API_KEY?.trim() || '', baseUrl: '', config: { groupId: process.env.MINIMAX_GROUP_ID?.trim() || '' }, sortOrder: 0 },
      { type: 'tts', provider: 'cartesia', label: 'Cartesia', model: '', apiKey: '', baseUrl: '', sortOrder: 1 },
      { type: 'tts', provider: 'hume', label: 'Hume AI', model: '2', apiKey: process.env.HUME_API_KEY?.trim() || '', baseUrl: '', config: { voiceName: 'Ava Song', voiceProvider: 'HUME_AI' }, sortOrder: 2 },
      { type: 'tts', provider: 'elevenlabs', label: 'ElevenLabs', model: 'eleven_multilingual_v2', apiKey: process.env.ELEVENLABS_API_KEY?.trim() || '', baseUrl: 'https://api.elevenlabs.io', config: { voiceId: process.env.ELEVENLABS_VOICE_ID?.trim() || 'JBFqnCBsd6RMkjVDRZzb' }, sortOrder: 3 },
      { type: 'tts', provider: 'entts', label: 'ENTTS', model: 'standard', apiKey: '', baseUrl: process.env.ENTTS_BASE_URL?.trim() || 'https://www.entts.com', config: { voiceId: 'en-us-female', voiceIds: ['en-us-female', 'en-us-male', 'en-gb-female', 'en-gb-male'] }, sortOrder: 4 },
      { type: 'llm', provider: 'deepseek', label: 'DeepSeek', model: 'deepseek-v4', apiKey: process.env.DEEPSEEK_API_KEY?.trim() || '', baseUrl: 'https://api.deepseek.com', sortOrder: 0 },
      { type: 'llm', provider: 'openai', label: 'OpenAI', model: 'gpt-4o', apiKey: '', baseUrl: 'https://api.openai.com/v1', sortOrder: 1 },
      {
        type: 'llm',
        provider: 'bailian',
        label: '阿里云百炼',
        model: 'qwen3.7-flash',
        apiKey: process.env.DASHSCOPE_API_KEY?.trim() || process.env.BAILIAN_API_KEY?.trim() || '',
        baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
        sortOrder: 2,
      },
    ];

    for (const def of defaults) {
      await this.prisma.aiProvider.upsert({
        where: { type_provider: { type: def.type, provider: def.provider } },
        create: def,
        update: {}, // don't overwrite user config
      });
    }

    const enttsProvider = await this.prisma.aiProvider.findUnique({
      where: { type_provider: { type: 'tts', provider: 'entts' } },
    });
    if (enttsProvider) {
      const voices = [
        { externalVoiceId: 'en-us-female', displayName: 'American English · Female', language: 'en-US', gender: 'female' },
        { externalVoiceId: 'en-us-male', displayName: 'American English · Male', language: 'en-US', gender: 'male' },
        { externalVoiceId: 'en-gb-female', displayName: 'British English · Female', language: 'en-GB', gender: 'female' },
        { externalVoiceId: 'en-gb-male', displayName: 'British English · Male', language: 'en-GB', gender: 'male' },
      ];
      for (const voice of voices) {
        await this.prisma.ttsVoiceAsset.upsert({
          where: {
            providerId_externalVoiceId: {
              providerId: enttsProvider.id,
              externalVoiceId: voice.externalVoiceId,
            },
          },
          create: {
            providerId: enttsProvider.id,
            ...voice,
            category: 'system',
            description: 'Built-in ENTTS English voice',
            visibility: 'system_shared',
            isAvailable: true,
            syncedAt: new Date(),
          },
          update: {
            ...voice,
            category: 'system',
            description: 'Built-in ENTTS English voice',
            visibility: 'system_shared',
            isAvailable: true,
            syncedAt: new Date(),
          },
        });
      }
    }

    // 确保每个 type 至少有一个激活
    for (const type of ['stt', 'tts', 'llm'] as const) {
      const active = await this.getActive(type);
      if (!active) {
        const first = await this.prisma.aiProvider.findFirst({
          where: { type },
          orderBy: { sortOrder: 'asc' },
        });
        if (first) {
          await this.prisma.aiProvider.update({
            where: { id: first.id },
            data: { isActive: true },
          });
        }
      }
    }

    this.logger.log('AI providers seeded');
  }
}
