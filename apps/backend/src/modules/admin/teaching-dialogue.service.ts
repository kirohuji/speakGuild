import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../common/prisma/prisma.service';
import { AiModelService } from '../ai-model/ai-model.service';
import { TtsService } from '../tts/tts.service';
import { isTtsProviderKey, type TtsProviderKey } from '../tts/tts-provider.keys';
import {
  flattenTeachingDialogueItems,
  matchCharacterBySpeakerName,
  mergeTeachingDialogueConfig,
  readTeachingDialogueConfig,
  speechSpeakersFromMarkdown,
  type TeachingDialogueConfig,
  type TeachingDialogueSpeakerBind,
} from './teaching-dialogue';

@Injectable()
export class TeachingDialogueService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ttsService: TtsService,
    private readonly aiModelService: AiModelService,
  ) {}

  async saveSpeakers(topicId: string, speakers: Record<string, string>) {
    const topic = await this.prisma.trainingTopic.findUnique({
      where: { id: topicId },
      select: { id: true, contentConfig: true },
    });
    if (!topic) throw new NotFoundException('学习话题不存在');

    const binds = await this.resolveSpeakerBinds(speakers);
    const current = readTeachingDialogueConfig(topic.contentConfig);
    const teachingDialogue: TeachingDialogueConfig = {
      ...current,
      speakers: binds,
    };
    const contentConfig = mergeTeachingDialogueConfig(topic.contentConfig, teachingDialogue);
    await this.prisma.trainingTopic.update({
      where: { id: topicId },
      data: { contentConfig },
    });
    return teachingDialogue;
  }

  async resolveCast(markdown: string) {
    return this.resolveSpeakerBindsByName(speechSpeakersFromMarkdown(markdown));
  }

  async generate(topicId: string, input?: { teachingMarkdown?: string }) {
    const topic = await this.prisma.trainingTopic.findUnique({
      where: { id: topicId },
      select: { id: true, contentConfig: true, teachingMarkdown: true },
    });
    if (!topic) throw new NotFoundException('学习话题不存在');

    const markdown = (input?.teachingMarkdown ?? topic.teachingMarkdown ?? '').trim();
    if (!markdown) throw new BadRequestException('请先编写教学文档');

    const speakers = await this.resolveCast(markdown);
    const items = flattenTeachingDialogueItems(markdown);
    if (!items.length) throw new BadRequestException('教学文档里没有综合对话');

    const missing = speechSpeakersFromMarkdown(markdown).filter((speaker) => !speakers[speaker]?.characterId);
    if (missing.length) throw new BadRequestException(`角色资产里找不到：${missing.join('、')}。请在角色栏填写角色显示名`);

    const active = await this.aiModelService.getTtsConfig();
    const preferredProvider = isTtsProviderKey(active.provider) ? active.provider : undefined;
    const clips = [];

    for (let index = 0; index < items.length; index += 1) {
      const item = items[index]!;
      if (item.kind !== 'speech') continue;
      const bind = speakers[item.speaker];
      if (!bind?.characterId) continue;
      const voice = await this.resolveCharacterVoice(bind.characterId, preferredProvider, active.model);
      if (!voice) throw new BadRequestException(`角色「${bind.displayName || item.speaker}」还没有绑定可用的 TTS 音色`);
      if (!item.text.trim()) continue;
      if (item.text.length > 800) throw new BadRequestException('单句对话过长，无法生成音频');

      const result = await this.ttsService.synthesizeAsset({
        text: item.text,
        provider: voice.provider,
        model: voice.model,
        voiceId: voice.voiceId,
        params: voice.params as Record<string, unknown> | undefined,
        bizType: 'teaching_dialogue',
        bizId: `${topicId}:${index}`,
      });
      clips.push({
        index,
        speaker: item.speaker,
        kind: item.kind,
        text: item.text,
        assetId: result.assetId,
      });
    }

    const teachingDialogue: TeachingDialogueConfig = {
      speakers,
      clips,
      generatedAt: new Date().toISOString(),
    };
    await this.prisma.trainingTopic.update({
      where: { id: topicId },
      data: { contentConfig: mergeTeachingDialogueConfig(topic.contentConfig, teachingDialogue) },
    });
    return teachingDialogue;
  }

  private async resolveSpeakerBindsByName(speakers: string[]) {
    const characters = await this.prisma.gameCharacter.findMany({
      select: { id: true, displayName: true, name: true, avatarUrl: true },
    });
    const binds: Record<string, TeachingDialogueSpeakerBind> = {};
    for (const speaker of speakers) {
      const character = matchCharacterBySpeakerName(speaker, characters);
      if (!character) continue;
      binds[speaker] = {
        characterId: character.id,
        displayName: character.displayName || character.name,
        avatarUrl: character.avatarUrl,
      };
    }
    return binds;
  }

  private async resolveSpeakerBinds(speakers: Record<string, string>) {
    const ids = [...new Set(Object.values(speakers).map((id) => id.trim()).filter(Boolean))];
    const characters = ids.length
      ? await this.prisma.gameCharacter.findMany({
          where: { id: { in: ids } },
          select: { id: true, displayName: true, name: true, avatarUrl: true },
        })
      : [];
    const byId = new Map(characters.map((character) => [character.id, character]));
    const binds: Record<string, TeachingDialogueSpeakerBind> = {};
    for (const [speaker, characterId] of Object.entries(speakers)) {
      const id = characterId?.trim();
      if (!id) continue;
      const character = byId.get(id);
      if (!character) throw new BadRequestException(`角色不存在：${speaker}`);
      binds[speaker] = {
        characterId: character.id,
        displayName: character.displayName || character.name,
        avatarUrl: character.avatarUrl,
      };
    }
    return binds;
  }

  private async findCharacterVoiceBinding(characterId: string, provider?: TtsProviderKey) {
    return this.prisma.characterVoiceBinding.findFirst({
      where: {
        characterId,
        voiceAsset: {
          isAvailable: true,
          ...(provider ? { provider: { provider } } : {}),
        },
      },
      include: { voiceAsset: { include: { provider: { select: { provider: true, model: true } } } } },
      orderBy: { isDefault: 'desc' },
    });
  }

  private async resolveCharacterVoice(characterId: string, preferredProvider: TtsProviderKey | undefined, fallbackModel: string) {
    const binding = (preferredProvider ? await this.findCharacterVoiceBinding(characterId, preferredProvider) : null)
      ?? await this.findCharacterVoiceBinding(characterId);
    if (!binding) return null;
    const provider = binding.voiceAsset.provider.provider;
    if (!isTtsProviderKey(provider)) return null;
    const providerModel = binding.voiceAsset.provider.model?.trim();
    return {
      provider,
      voiceId: binding.voiceAsset.externalVoiceId,
      model: binding.model || (provider === preferredProvider ? fallbackModel : (providerModel || fallbackModel)),
      params: binding.params && typeof binding.params === 'object' ? binding.params as Record<string, unknown> : undefined,
    };
  }
}
