import { ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../common/prisma/prisma.service';
import AdmZip = require('adm-zip');
import { createHash } from 'crypto';
import { FileAssetsService } from '../file-assets/file-assets.service';
import { DictionaryAudioService } from '../dictionary/dictionary-audio.service';
import { OperationLogService } from '../operation-log/operation-log.service';
import {
  matchCharacterBySpeakerName,
  readTeachingDialogueConfig,
  speechSpeakersFromMarkdown,
} from '../admin/teaching-dialogue';

export type ListeningTopicSkipReason = '缺少音频' | '缺少逐句时间戳';

/**
 * 听力话题能否进入发布/离线包：必须同时有音频和逐句时间戳。
 * 返回 null 表示可播放，否则返回被跳过的原因。发布校验和打包过滤共用此规则。
 */
export function getListeningTopicSkipReason(topic: {
  mediaAssetId?: string | null;
  transcript?: unknown;
}): ListeningTopicSkipReason | null {
  if (!topic.mediaAssetId) return '缺少音频';
  if (!Array.isArray(topic.transcript) || topic.transcript.length === 0) return '缺少逐句时间戳';
  return null;
}

export function isPlayableListeningTopic(topic: {
  mediaAssetId?: string | null;
  transcript?: unknown;
}): boolean {
  return getListeningTopicSkipReason(topic) === null;
}

function sha256Buffer(buffer: Buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

function jsonBuffer(value: unknown) {
  return Buffer.from(JSON.stringify(value, null, 2), 'utf8');
}

function safeFilePart(value: string) {
  return value.replace(/[^a-zA-Z0-9._-]+/g, '_').replace(/^_+|_+$/g, '') || 'file';
}

function extensionFromUrl(url: string) {
  try {
    const pathname = new URL(url).pathname;
    const match = pathname.match(/\.([a-zA-Z0-9]{1,8})$/);
    return match?.[1]?.toLowerCase() ?? null;
  } catch {
    const match = url.match(/\.([a-zA-Z0-9]{1,8})(?:\?|#|$)/);
    return match?.[1]?.toLowerCase() ?? null;
  }
}

function extensionFromMime(mime?: string | null) {
  if (!mime) return null;
  if (mime.includes('mpeg')) return 'mp3';
  if (mime.includes('wav')) return 'wav';
  if (mime.includes('ogg')) return 'ogg';
  if (mime.includes('webp')) return 'webp';
  if (mime.includes('png')) return 'png';
  if (mime.includes('jpeg')) return 'jpg';
  if (mime.includes('json')) return 'json';
  return null;
}

function stableStringify(value: any): string {
  if (value == null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(',')}}`;
}

function stableHash(value: any): string {
  const input = stableStringify(value);
  let hash = 5381;
  for (let i = 0; i < input.length; i += 1) {
    hash = ((hash << 5) + hash) ^ input.charCodeAt(i);
  }
  return (hash >>> 0).toString(36);
}

function compactKey(value: any, fallback: string) {
  if (value == null) return fallback;
  return String(value).trim() || fallback;
}

function teachingClipAssetId(clip: { assetId?: unknown; url?: unknown }) {
  const raw = String(clip?.assetId ?? '').trim() || String(clip?.url ?? '').trim();
  if (!raw) return '';
  if (raw.startsWith('asset://')) {
    try {
      return decodeURIComponent(raw.slice('asset://'.length).split(/[?#]/)[0] ?? '');
    } catch {
      return '';
    }
  }
  return raw;
}

function sanitizeTopicContentConfig(activityType: string, value: any) {
  if (!value || typeof value !== 'object') return value;
  if (activityType === 'reading') {
    const reading = value.reading;
    if (!reading || typeof reading !== 'object' || !Array.isArray(reading.questions)) return value;
    return {
      ...value,
      reading: {
        ...reading,
        questions: reading.questions.map((question: any) => {
          const { answer: _answer, correctAnswer: _correct, acceptedAnswers: _accepted, evidence: _evidence, ...publicQuestion } = question ?? {};
          return publicQuestion;
        }),
      },
    };
  }
  if (activityType === 'writing') {
    const writing = value.writing;
    if (!writing || typeof writing !== 'object') return value;
    return {
      ...value,
      writing: {
        // These supports are intentionally available to enrolled learners only.
        // The mobile writer reveals them progressively (hint → explanation →
        // reference), rather than rendering them in the question by default.
        ...writing,
        ...(Array.isArray(writing.turns)
          ? {
              turns: writing.turns.map((turn: any) => ({ ...turn })),
            }
          : {}),
        ...(Array.isArray(writing.segments)
          ? {
              segments: writing.segments.map((segment: any) => ({ ...segment })),
            }
          : {}),
      },
    };
  }
  return value;
}

function decodeTagValue(value?: string | null) {
  if (!value) return value ?? undefined;
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function warmupItemIdentity(item: any) {
  return {
    type: item?.type,
    title: item?.title,
    kind: item?.kind,
    direction: item?.direction,
    chunk: item?.chunk,
    chunkMeaning: item?.chunkMeaning,
    pattern: item?.pattern,
    patternMeaning: item?.patternMeaning,
    vocabWord: item?.vocabWord,
    vocabMeaning: item?.vocabMeaning,
    fullSentence: item?.fullSentence,
    levels: item?.levels,
  };
}

function createWarmupPracticeItemId(params: {
  packId: string;
  topicId: string;
  type: string;
  item: any;
  prompt: any;
  pattern?: any;
}) {
  const itemKey = compactKey(params.item?.id, `item-${stableHash(warmupItemIdentity(params.item))}`);
  const patternPart = params.pattern
    ? `:p-${compactKey(params.pattern.id, stableHash({
      chunk: params.pattern.chunk,
      meaning: params.pattern.meaning,
      chunkMeaning: params.pattern.chunkMeaning,
      pattern: params.pattern.pattern,
    }))}`
    : '';
  const promptKey = compactKey(
    params.prompt?.id ?? params.prompt?.vocabId,
    `prompt-${stableHash({
      zh: params.prompt?.zh,
      answer: params.prompt?.answer,
      promptZh: params.prompt?.promptZh,
      suggestedAnswer: params.prompt?.suggestedAnswer,
      targetWords: params.prompt?.targetWords,
      fullSentence: params.prompt?.fullSentence,
      levels: params.prompt?.levels,
    })}`,
  );
  return `${params.packId}:${params.topicId}:${itemKey}:${params.type}${patternPart}:i-${promptKey}`;
}

type WarmupTopicForProgress = {
  id: string;
  metadata: any;
};

@Injectable()
export class LearningService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly fileAssets: FileAssetsService,
    private readonly dictionaryAudio: DictionaryAudioService,
    private readonly operationLog: OperationLogService,
  ) {}

  /**
   * Older vocabulary rows may point directly at third-party pronunciation
   * files. An offline package needs a managed FileAsset, so migrate that one
   * resource type into COS before the package manifest is assembled.
   */
  private async ensureVocabularyPronunciationAsset(
    vocabulary: { id?: string; word?: string; audioUsUrl?: string | null; audioUkUrl?: string | null },
    field: 'audioUsUrl' | 'audioUkUrl',
  ) {
    const existingUrl = vocabulary[field]?.trim();
    if (!existingUrl || !vocabulary.id) return existingUrl ?? null;

    // Managed asset references (including legacy own-COS URLs) already have
    // a stable identity and need no migration.
    if (await this.fileAssets.findAssetByPersistentUrl(existingUrl)) return existingUrl;

    const accent = field === 'audioUsUrl' ? 'us' : 'uk';
    const filenamePrefix = `${safeFilePart(vocabulary.word || vocabulary.id)}-${accent}`;
    let managedUrl: string;
    try {
      // Third-party dictionary CDNs are too slow/unreliable during package
      // generation. Generate the managed pronunciation first; this gives the
      // package a predictable source and avoids waiting on old external URLs.
      managedUrl = await this.dictionaryAudio.generate(
        vocabulary.word || vocabulary.id,
        accent,
        'female',
        {
          bizType: 'dictionary_pronunciation_audio',
          bizId: `${vocabulary.id}:${accent}`,
          filenamePrefix,
        },
      );
    } catch (enttsError) {
      const message = enttsError instanceof Error ? enttsError.message : String(enttsError);
      throw new Error(`词条 ${vocabulary.word || vocabulary.id} 的 ${accent} 发音 ENTTS 生成失败：${message}`);
    }
    await this.prisma.vocabulary.update({
      where: { id: vocabulary.id },
      data: { [field]: managedUrl },
    });
    vocabulary[field] = managedUrl;
    return managedUrl;
  }

  private pushAsset(assets: any[], url?: string | null, role?: string) {
    if (!url || url.startsWith('blob:') || url.startsWith('data:')) return;
    const existing = assets.find((asset) => asset.url === url);
    if (existing) return existing;
    const asset: any = { url, role };
    assets.push(asset);
    return asset;
  }

  /** 地图编辑器里挂的探索热点图，进离线包，避免玩时再打 file-assets。 */
  private pushExplorationEditorAssets(assets: any[], editorData: unknown) {
    if (!editorData || typeof editorData !== 'object') return;
    const data = editorData as Record<string, unknown>;
    for (const key of ['sceneInteractions', 'explorationObjects'] as const) {
      const bag = data[key];
      if (!bag || typeof bag !== 'object') continue;
      for (const items of Object.values(bag as Record<string, unknown>)) {
        if (!Array.isArray(items)) continue;
        for (const item of items) {
          if (!item || typeof item !== 'object') continue;
          const imageUrl = (item as { imageUrl?: unknown }).imageUrl;
          if (typeof imageUrl === 'string') this.pushAsset(assets, imageUrl, 'icon');
        }
      }
    }
  }

  private isPackagedAsset(asset: any) {
    // An offline package must contain every resource used by its player.
    // Filtering out audio made a successfully installed package still depend
    // on COS at playback time.
    return Boolean(asset?.url);
  }

  private collectInkAssetAliases(inkScript?: { inkSource?: string | null; inkJson?: any; assetMap?: any } | null) {
    const assetMap = (inkScript?.assetMap ?? {}) as Record<string, any>;
    const aliases = new Set<string>();
    const addTagValue = (value?: string | null) => {
      const decoded = decodeTagValue(value?.trim());
      if (decoded && Object.prototype.hasOwnProperty.call(assetMap, decoded)) {
        aliases.add(decoded);
      }
    };

    const source = inkScript?.inkSource;
    if (typeof source === 'string') {
      const tagPattern = /^\s*#\s*(?:audio|bg):\s*(.+?)\s*$/gim;
      let match: RegExpExecArray | null;
      while ((match = tagPattern.exec(source))) {
        addTagValue(match[1]);
      }
    }

    const visit = (value: any) => {
      if (typeof value === 'string') {
        const match = value.match(/^\s*#?\s*(?:audio|bg):\s*(.+?)\s*$/i);
        if (match) addTagValue(match[1]);
        return;
      }
      if (!value || typeof value !== 'object') return;
      if (Array.isArray(value)) {
        for (const item of value) visit(item);
        return;
      }
      for (const item of Object.values(value)) visit(item);
    };
    visit(inkScript?.inkJson);

    return aliases;
  }

  private filterInkAssetMapToUsedAliases<T extends { inkSource?: string | null; inkJson?: any; assetMap?: any } | null>(inkScript: T): Record<string, any> {
    const assetMap = (inkScript?.assetMap ?? {}) as Record<string, any>;
    const entries = Object.entries(assetMap);
    if (!entries.length) return {};
    const aliases = this.collectInkAssetAliases(inkScript);
    if (!inkScript?.inkSource && !inkScript?.inkJson) return { ...assetMap };
    return Object.fromEntries(entries.filter(([alias]) => aliases.has(alias)));
  }

  private readonly storyCharacterVisualSelect = {
    id: true,
    name: true,
    displayName: true,
    role: true,
    personality: true,
    avatarUrl: true,
    spriteBaseUrl: true,
    expressions: true,
    defaultPosition: true,
    voiceBindings: {
      select: {
        id: true,
        model: true,
        params: true,
        isDefault: true,
        voiceAsset: {
          select: {
            id: true,
            externalVoiceId: true,
            displayName: true,
            language: true,
            gender: true,
            previewUrl: true,
            provider: { select: { provider: true, model: true } },
          },
        },
      },
    },
  } as const;

  /** Speakers and the chapter's selected character. Lightweight packs do not require a room NPC. */
  private collectStoryCastKeys(scripts: Array<{ inkSource?: string | null; characterId?: string | null }>) {
    const names = new Set<string>();
    const ids = new Set<string>();
    for (const script of scripts) {
      if (script.characterId) ids.add(script.characterId);
      const source = script.inkSource ?? '';
      const idInSource = source.match(/^characterId:\s*(\S+)\s*$/m)?.[1];
      if (idInSource) ids.add(idInSource);
      for (const match of source.matchAll(/^\s*#\s*speaker:\s*(.+?)\s*$/gim)) {
        const name = match[1].trim();
        if (name && name.toLowerCase() !== 'you') names.add(name);
      }
    }
    return { names: [...names], ids: [...ids] };
  }

  private async findStoryCastCharacters(scripts: Array<{ inkSource?: string | null; characterId?: string | null }>) {
    const { names, ids } = this.collectStoryCastKeys(scripts);
    if (!names.length && !ids.length) return [];
    return this.prisma.gameCharacter.findMany({
      where: {
        OR: [
          ...(ids.length ? [{ id: { in: ids } }] : []),
          ...(names.length ? [{ name: { in: names } }, { displayName: { in: names } }] : []),
        ],
      },
      select: this.storyCharacterVisualSelect,
    });
  }

  private mergeCharactersById<T extends { id: string }>(...groups: T[][]) {
    const byId = new Map<string, T>();
    for (const group of groups) {
      for (const character of group) {
        if (!byId.has(character.id)) byId.set(character.id, character);
      }
    }
    return [...byId.values()];
  }

  /**
   * Offline topic JSON must carry speaker avatars and stable clip identities.
   * Learners should not need a live GameCharacter lookup, and Native deferred
   * indexing only sees `asset://` strings in packed content.
   */
  private hydratePackedTeachingDialogue(
    topic: { teachingMarkdown?: string | null; contentConfig?: unknown; activityType: string },
    characters: Array<{ id: string; name: string; displayName: string; avatarUrl?: string | null }>,
  ) {
    const sanitized = sanitizeTopicContentConfig(topic.activityType, topic.contentConfig);
    const markdown = topic.teachingMarkdown ?? '';
    const stored = readTeachingDialogueConfig(sanitized);
    const speakers = { ...stored.speakers };
    for (const speaker of speechSpeakersFromMarkdown(markdown)) {
      const character = matchCharacterBySpeakerName(speaker, characters);
      if (!character) continue;
      speakers[speaker] = {
        characterId: character.id,
        displayName: character.displayName || character.name,
        avatarUrl: character.avatarUrl ?? speakers[speaker]?.avatarUrl ?? null,
      };
    }
    const clips = (stored.clips ?? []).map((clip) => {
      const assetId = teachingClipAssetId(clip);
      return assetId
        ? { ...clip, assetId, url: this.fileAssets.getAssetReference(assetId) }
        : clip;
    });
    if (!Object.keys(speakers).length && !clips.length) return sanitized;
    return {
      ...(sanitized && typeof sanitized === 'object' ? sanitized : {}),
      teachingDialogue: {
        ...stored,
        speakers,
        clips,
      },
    };
  }

  private async collectPackedTeachingDialogueAssets(assets: any[], contentConfig: unknown) {
    const teaching = readTeachingDialogueConfig(contentConfig);
    for (const clip of teaching.clips ?? []) {
      const assetId = teachingClipAssetId(clip);
      if (!assetId) continue;
      try {
        const signed = await this.fileAssets.getPrivateUrlByAssetId(assetId);
        const asset = this.pushAsset(assets, signed.url, 'teaching_dialogue');
        if (asset) {
          asset.assetId = assetId;
          asset.fileAssetId = assetId;
          asset.mimeType = signed.mimeType ?? asset.mimeType;
          asset.size = signed.size ?? asset.size;
        }
      } catch { /* missing clip files follow the same skip path as topic media */ }
    }
    for (const speaker of Object.values(teaching.speakers ?? {})) {
      this.pushAsset(assets, speaker?.avatarUrl, 'thumbnail');
    }
  }

  private pushCharacterVisualAssets(assets: any[], characters: Array<{
    avatarUrl?: string | null
    spriteBaseUrl?: string | null
    expressions?: unknown
    voiceBindings?: Array<{ voiceAsset?: { previewUrl?: string | null } | null }>
  }>) {
    for (const character of characters) {
      this.pushAsset(assets, character.avatarUrl, 'thumbnail');
      this.pushAsset(assets, character.spriteBaseUrl, 'sprite');
      const expressions = character.expressions && typeof character.expressions === 'object'
        ? Object.values(character.expressions as Record<string, unknown>)
        : [];
      for (const expression of expressions) {
        if (typeof expression === 'string') this.pushAsset(assets, expression, 'sprite');
        else if (expression && typeof expression === 'object') {
          this.pushAsset(assets, (expression as { spriteUrl?: string | null }).spriteUrl, 'sprite');
          this.pushAsset(assets, (expression as { avatarUrl?: string | null }).avatarUrl, 'thumbnail');
        }
      }
      for (const binding of character.voiceBindings ?? []) {
        this.pushAsset(assets, binding.voiceAsset?.previewUrl, 'voice');
      }
    }
  }

  private async collectInkAssetMapAssets(inkScript: { inkSource?: string | null; inkJson?: any; assetMap?: any } | null | undefined, assets: any[]) {
    if (!inkScript) return {};
    const usedAssetMap = this.filterInkAssetMapToUsedAliases(inkScript);
    for (const [alias, entry] of Object.entries(usedAssetMap)) {
      if ((entry as any)?.fileAssetId) {
        try {
          const result = await this.fileAssets.getAssetLongLivedUrl((entry as any).fileAssetId);
          (entry as any).signedUrl = result.url;
          const role = (entry as any).type === 'image' ? 'background' : 'voice';
          const asset = this.pushAsset(assets, result.url, role);
          if (asset) {
            asset.fileAssetId = (entry as any).fileAssetId;
            asset.mimeType = (entry as any).mimeType;
            asset.alias = alias;
          }
        } catch { /* skip failed resolution */ }
      }
    }
    return usedAssetMap;
  }

  /**
   * Legacy scene fields store a COS URL, while the offline protocol requires a
   * stable FileAsset identity. Normalize every collected scene/thumbnail URL
   * back to its FileAsset before emitting the manifest. This is the contract
   * the Capacitor installer uses to create aliases independent of URL signing.
   */
  private async attachFileAssetIdentities(assets: any[]) {
    const resolved = await Promise.all(assets.map(async (asset) => {
      if (asset.fileAssetId) {
        const signed = await this.fileAssets.getAssetLongLivedUrl(asset.fileAssetId);
        return { ...asset, url: signed.url };
      }

      const fileAsset = await this.fileAssets.findAssetByPersistentUrl(asset.url);
      if (!fileAsset) {
        throw new Error(`Offline asset is not linked to FileAsset: ${asset.url} (${asset.role ?? 'unknown'})`);
      }
      const signed = await this.fileAssets.getAssetLongLivedUrl(fileAsset.id);
      return {
        ...asset,
        url: signed.url,
        fileAssetId: fileAsset.id,
        mimeType: asset.mimeType ?? fileAsset.mimeType,
        size: asset.size ?? fileAsset.size,
      };
    }));

    // Keep every semantic reference (especially Ink aliases) in the manifest.
    // ZIP byte deduplication happens later by SHA-256; removing entries here
    // would lose the alias needed by the native player.
    assets.splice(0, assets.length, ...resolved);
  }

  /**
   * The interactive player can resolve packaged assets on-device, but Remotion
   * runs on the server. Convert legacy COS URLs to a signed URL here so the
   * same episode payload is safe to turn into a render timeline later.
   */
  private async resolveRenderableAssetUrl(url?: string | null) {
    if (!url || url.startsWith('blob:') || url.startsWith('data:')) return url ?? null;
    try {
      const asset = await this.fileAssets.findAssetByPersistentUrl(url);
      if (!asset) return url;
      return (await this.fileAssets.getAssetLongLivedUrl(asset.id)).url;
    } catch (error) {
      // Third-party/public URLs do not have a FileAsset record and may still
      // be rendered directly. Keep them intact instead of dropping a visual.
      console.warn('[story-player] unable to resolve renderable asset URL', { url, error });
      return url;
    }
  }

  private async isLearningPackFreeDownloadsEnabled() {
    const config = await this.prisma.systemConfig.findUnique({
      where: { key: 'learning_pack_free_downloads_enabled' },
      select: { value: true },
    });
    return config?.value === 'true' || config?.value === '1';
  }

  private async canAccessLearningPack(userId: string, unitId: string, options: { allowExistingProgress?: boolean } = {}) {
    const [scene, user, membership, freeDownloadsEnabled, existingProgress] = await Promise.all([
      this.prisma.scene.findUnique({
        where: { id: unitId },
        select: { id: true, isFree: true },
      }),
      this.prisma.user.findUnique({
        where: { id: userId },
        select: { role: true },
      }),
      this.prisma.userMembership.findUnique({
        where: { userId },
      }),
      this.isLearningPackFreeDownloadsEnabled(),
      options.allowExistingProgress
        ? this.prisma.userSceneProgress.findUnique({
            where: { userId_sceneId: { userId, sceneId: unitId } },
            select: { id: true },
          })
        : Promise.resolve(null),
    ]);

    if (!scene) return false;
    if (freeDownloadsEnabled || scene.isFree || user?.role === 'admin') return true;
    if (membership?.status === 'active' && membership.expiredAt > new Date()) return true;
    if (options.allowExistingProgress && existingProgress) return true;
    return false;
  }

  async assertLearningPackAccess(userId: string, unitId: string, options: { allowExistingProgress?: boolean } = {}) {
    // 先检查学习单元是否存在（避免将"不存在"误报为"权限不足"）
    const sceneExists = await this.prisma.scene.findUnique({
      where: { id: unitId },
      select: { id: true },
    });
    if (!sceneExists) {
      throw new NotFoundException('学习单元不存在');
    }
    if (await this.canAccessLearningPack(userId, unitId, options)) return;
    throw new ForbiddenException('该学习包需要会员权限');
  }

  private async getPassedPracticeTopicIdsByScene(userId: string) {
    const sessions = await this.prisma.practiceSession.findMany({
      where: { userId, status: 'analyzed' },
      select: { sceneId: true, topicId: true, analysisResult: true },
    });
    const passedByScene = new Map<string, Set<string>>();
    for (const session of sessions) {
      const score = Number((session.analysisResult as any)?.overallScore ?? 0);
      if (score <= 70) continue;
      const topicIds = passedByScene.get(session.sceneId) ?? new Set<string>();
      topicIds.add(session.topicId);
      passedByScene.set(session.sceneId, topicIds);
    }
    return passedByScene;
  }

  private getWarmupPipeline(topic: WarmupTopicForProgress) {
    const metadata = topic.metadata ?? {};
    if (metadata.outputTraining?.enabled === false) return [];
    if (Array.isArray(metadata.outputTraining?.pipeline)) return metadata.outputTraining.pipeline;
    if (metadata.enabled === false) return [];
    if (Array.isArray(metadata.pipeline)) return metadata.pipeline;
    return [];
  }

  private buildWarmupPracticeItemIds(sceneId: string, topics: WarmupTopicForProgress[]) {
    const itemIds: string[] = [];
    for (const topic of topics) {
      const pipeline = this.getWarmupPipeline(topic);
      for (const item of pipeline) {
        const type = item?.type;
        if (!type) continue;
        const push = (prompt: any, pattern?: any) => {
          itemIds.push(createWarmupPracticeItemId({
            packId: sceneId,
            topicId: topic.id,
            type,
            item,
            prompt,
            pattern,
          }));
        };

        if (type === 'chunk_substitution' || type === 'pattern_drill') {
          (Array.isArray(item.items) ? item.items : []).forEach((prompt: any) => push(prompt));
        } else if (type === 'vocab_drill') {
          (Array.isArray(item.vocabs) ? item.vocabs : []).forEach((prompt: any) => push(prompt));
        } else if (type === 'vocab_sentence_building') {
          (Array.isArray(item.patterns) ? item.patterns : []).forEach((pattern: any) => {
            (Array.isArray(pattern?.items) ? pattern.items : []).forEach((prompt: any) => push({ ...prompt, pattern }, pattern));
          });
        } else if (type === 'sentence_decomposition') {
          push({ levels: item.levels, fullSentence: item.fullSentence });
        }
      }
    }
    return itemIds;
  }

  private async getCompletedWarmupItemIdsByScene(userId: string, sceneIds: string[]) {
    if (!sceneIds.length) return new Map<string, Set<string>>();
    const progresses = await (this.prisma as any).userWarmupItemProgress.findMany({
      where: {
        userId,
        packId: { in: sceneIds },
        bestScoreRank: { gte: 2 },
      },
      select: {
        packId: true,
        itemId: true,
      },
    });

    const byScene = new Map<string, Set<string>>();
    for (const progress of progresses) {
      const itemIds = byScene.get(progress.packId) ?? new Set<string>();
      itemIds.add(progress.itemId);
      byScene.set(progress.packId, itemIds);
    }
    return byScene;
  }

  private async getCompletedActivityTopicIdsByScene(userId: string, sceneIds: string[]) {
    if (!sceneIds.length) return new Map<string, Set<string>>();
    const [topicSessions, practiceSessions, submissions] = await Promise.all([
      this.prisma.topicSession.findMany({
        where: { userId, sceneId: { in: sceneIds }, completedAt: { not: null } },
        select: { sceneId: true, topicId: true },
      }),
      this.prisma.practiceSession.findMany({
        where: { userId, sceneId: { in: sceneIds }, completedAt: { not: null } },
        select: { sceneId: true, topicId: true },
      }),
      this.prisma.trainingTopicSubmission.findMany({
        where: {
          userId,
          status: 'completed',
          topic: { sceneId: { in: sceneIds } },
        },
        select: { topicId: true, topic: { select: { sceneId: true } } },
      }),
    ]);

    const byScene = new Map<string, Set<string>>();
    const add = (sceneId: string, topicId: string) => {
      const topicIds = byScene.get(sceneId) ?? new Set<string>();
      topicIds.add(topicId);
      byScene.set(sceneId, topicIds);
    };
    topicSessions.forEach((item) => add(item.sceneId, item.topicId));
    practiceSessions.forEach((item) => add(item.sceneId, item.topicId));
    submissions.forEach((item) => add(item.topic.sceneId, item.topicId));
    return byScene;
  }

  private async getNovelProgressByScene(userId: string, sceneIds: string[]) {
    if (!sceneIds.length) return new Map<string, number>();
    const rows = await this.prisma.novelReadingProgress.findMany({
      where: { userId, novelPackage: { sceneId: { in: sceneIds } } },
      select: { percentage: true, novelPackage: { select: { sceneId: true } } },
    });
    return new Map(rows.map((row) => [row.novelPackage.sceneId, row.percentage]));
  }

  private calculateUnitCompletion(params: {
    scene: { id: string; contentMode?: string | null; trainingTopics: Array<WarmupTopicForProgress & { activityType?: string | null }> };
    progress?: { mastery?: number | null; updatedAt?: Date | null } | null;
    completedWarmupItemIds?: Set<string>;
    completedActivityTopicIds?: Set<string>;
    novelPercentage?: number;
  }) {
    const { scene, progress } = params;
    const completedActivityTopicIds = params.completedActivityTopicIds ?? new Set<string>();
    let kind: 'practice' | 'reading' | 'writing' | 'listening' | 'novel' | 'manual' = 'practice';
    let completed = 0;
    let total = 0;

    if (scene.contentMode === 'novel') {
      kind = 'novel';
      total = 100;
      completed = Math.min(100, Math.max(0, Math.round((params.novelPercentage ?? 0) * 100)));
      // EPUB locations are not perfectly stable across renderers; reaching 95% counts as read.
      if (completed >= 95) completed = 100;
    } else {
      const activityTopics = scene.trainingTopics.filter((topic) => topic.activityType && topic.activityType !== 'practice');
      if (activityTopics.length > 0) {
        const mode = scene.contentMode;
        kind = mode === 'reading' || mode === 'writing' || mode === 'listening' ? mode : 'reading';
        total = activityTopics.length;
        completed = activityTopics.filter((topic) => completedActivityTopicIds.has(topic.id)).length;
      } else {
        const warmupItemIds = this.buildWarmupPracticeItemIds(scene.id, scene.trainingTopics);
        if (warmupItemIds.length > 0) {
          kind = 'practice';
          total = warmupItemIds.length;
          const completedWarmupItemIds = params.completedWarmupItemIds ?? new Set<string>();
          completed = warmupItemIds.filter((itemId) => completedWarmupItemIds.has(itemId)).length;
        } else {
          // A topic can be a teaching document/material collection without an
          // executable task. Topic count alone must not prevent completion.
          kind = 'manual';
          total = 1;
          completed = (progress?.mastery ?? 0) >= 100 ? 1 : 0;
        }
      }
    }

    const percent = total > 0 ? Math.round((Math.min(completed, total) / total) * 100) : 0;
    const status = !progress ? 'not_started' : percent >= 100 ? 'completed' : 'in_progress';
    return {
      status,
      completedAt: status === 'completed' ? progress?.updatedAt?.toISOString?.() ?? null : null,
      completion: { kind, completed: Math.min(completed, total), total, percent },
      completionPercent: percent,
    };
  }

  private hasTrackableUnitTask(scene: {
    id: string;
    contentMode?: string | null;
    trainingTopics: Array<WarmupTopicForProgress & { activityType?: string | null }>;
  }) {
    if (scene.contentMode === 'novel') return true;
    if (scene.trainingTopics.some((topic) => topic.activityType && topic.activityType !== 'practice')) return true;
    return this.buildWarmupPracticeItemIds(scene.id, scene.trainingTopics).length > 0;
  }

  /**
   * 获取全部教材分类标签列表（供筛选下拉使用）
   */
  async getTags(packageType?: string) {
    const categories = await this.prisma.sceneCategory.findMany({
      where: {
        scenes: {
          some: packageType
            ? {
                packageType: packageType as any,
                learningPackages: { some: { status: 'published', fileAssetId: { not: null } } },
              }
            : {
                packageType: { notIn: ['story', 'nqtr'] },
                learningPackages: { some: { status: 'published', fileAssetId: { not: null } } },
              },
        },
      },
      orderBy: { sortOrder: 'asc' },
      select: { name: true, icon: true },
    });
    return categories;
  }

  /**
   * 获取全部「教材」（即 Scene）列表，附带用户进度。
   * 免费用户看到全部单元，但非免费单元标记为锁定。
   * @param params.tag 按主题分类名称过滤（可选）
   * @param params.packageType 按一级学习包类型过滤（可选）
   * @param params.search 按单元标题模糊搜索（可选）
   */
  async getLearningUnits(userId: string, params: {
    tag?: string;
    packageType?: string;
    excludePackageType?: string;
    search?: string;
    page?: number;
    pageSize?: number;
  } = {}) {
    const { tag, packageType, excludePackageType, search, page = 1, pageSize = 20 } = params;
    // 管理员拥有全部权限
    const adminCheck = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { role: true },
    });
    const isAdmin = adminCheck?.role === 'admin';

    // 检查会员状态
    const membership = await this.prisma.userMembership.findUnique({
      where: { userId },
    });
    const isMember =
      isAdmin || (membership?.status === 'active' && membership.expiredAt > new Date());
    const freeDownloadsEnabled = await this.isLearningPackFreeDownloadsEnabled();

    // 查询条件
    // 学习商店只展示发布管理中存在有效发布版本的学习包。
    const sceneWhere: any = {
      learningPackages: {
        some: { status: 'published', fileAssetId: { not: null } },
      },
    };
    if (packageType) {
      sceneWhere.packageType = packageType;
    } else if (excludePackageType) {
      // 学习计划商店排除整条剧本线（轻量 story + NQTR）
      sceneWhere.packageType = {
        notIn: excludePackageType === 'story' ? ['story', 'nqtr'] : [excludePackageType],
      };
    }
    if (search) {
      sceneWhere.title = { contains: search, mode: 'insensitive' };
    }

    const categoryWhere: any = {};
    if (tag) {
      categoryWhere.name = tag;
    }

    // 先查总数
    const total = await this.prisma.scene.count({
      where: {
        ...sceneWhere,
        category: categoryWhere,
      },
    });

    // 查全部场景（不分页，排序在 JS 中完成）
    const allScenes = await this.prisma.scene.findMany({
      where: {
        ...sceneWhere,
        category: categoryWhere,
      },
      include: {
        category: { select: { id: true, name: true, icon: true } },
        _count: { select: { trainingTopics: true, storyEpisodes: true, nqtrChapters: true, sceneVocabularies: true, sceneChunks: true } },
        sceneVocabularies: { select: { vocabularyId: true } },
        sceneChunks: { select: { chunkId: true } },
        trainingTopics: {
          select: {
            id: true,
            type: true,
            activityType: true,
            title: true,
            description: true,
            difficulty: true,
            metadata: true,
            suggestedDurationSec: true,
            _count: { select: { activeChunks: true, topicVocabs: true } },
            topicVocabs: { select: { vocabId: true } },
            activeChunks: { select: { chunkId: true } },
          },
          orderBy: { sortOrder: 'asc' },
        },
        storyEpisodes: {
          select: {
            id: true,
            title: true,
            chapterName: true,
            description: true,
            requiredOutputLevel: true,
          },
          orderBy: { sortOrder: 'asc' },
        },
        nqtrChapters: {
          select: {
            id: true,
            title: true,
            summary: true,
          },
          orderBy: { sortOrder: 'asc' },
        },
      },
    });

    // 批量查询用户场景进度
    const sceneIds = allScenes.map((s) => s.id);
    const progresses = await this.prisma.userSceneProgress.findMany({
      where: { userId, sceneId: { in: sceneIds } },
    });
    const progressMap = new Map(progresses.map((p) => [p.sceneId, p]));
    const [completedWarmupItemIdsByScene, completedActivityTopicIdsByScene, novelProgressByScene] = await Promise.all([
      this.getCompletedWarmupItemIdsByScene(userId, sceneIds),
      this.getCompletedActivityTopicIdsByScene(userId, sceneIds),
      this.getNovelProgressByScene(userId, sceneIds),
    ]);

    // 查询用户等级/输出级别
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { userLevel: true, outputLevel: true },
    });

    const fullList = allScenes.map((scene) => {
      const prog = progressMap.get(scene.id);
      const vocabIds = new Set<string>();
      const chunkIds = new Set<string>();
      if (scene.contentMode === 'novel') {
        for (const item of scene.sceneVocabularies) vocabIds.add(item.vocabularyId);
        for (const item of scene.sceneChunks) chunkIds.add(item.chunkId);
      }
      for (const t of scene.trainingTopics) {
        for (const tv of (t as any).topicVocabs ?? []) {
          if (tv.vocabId) vocabIds.add(tv.vocabId);
        }
        for (const ac of (t as any).activeChunks ?? []) {
          if (ac.chunkId) chunkIds.add(ac.chunkId);
        }
      }
      const vocabCount = vocabIds.size;
      const chunkCount = chunkIds.size;
      const warmupItemIds = this.buildWarmupPracticeItemIds(scene.id, scene.trainingTopics);
      const completedWarmupItemIds = completedWarmupItemIdsByScene.get(scene.id) ?? new Set<string>();
      const completedPracticeCount = warmupItemIds.filter((itemId) => completedWarmupItemIds.has(itemId)).length;
      const totalPracticeItems = warmupItemIds.length;
      const unitCompletion = this.calculateUnitCompletion({
        scene,
        progress: prog,
        completedWarmupItemIds,
        completedActivityTopicIds: completedActivityTopicIdsByScene.get(scene.id),
        novelPercentage: novelProgressByScene.get(scene.id),
      });

      const isUnlocked =
        freeDownloadsEnabled || (user?.userLevel ?? 1) >= scene.requiredUserLevel;
      const scriptChapters = scene.packageType === 'nqtr'
        ? scene.nqtrChapters.map((chapter) => ({
            id: chapter.id,
            title: chapter.title,
            description: chapter.summary,
            difficulty: scene.requiredOutputLevel,
          }))
        : scene.storyEpisodes.map((episode) => ({
            id: episode.id,
            title: episode.title,
            description: episode.description,
            difficulty: episode.requiredOutputLevel,
            chapterName: episode.chapterName,
          }));

      return {
        id: scene.id,
        packageType: scene.packageType,
        contentMode: scene.contentMode,
        title: scene.title,
        location: scene.location,
        description: scene.description,
        coverImage: scene.coverImage,
        categoryId: scene.category?.id ?? null,
        categoryName: scene.category?.name ?? null,
        categoryIcon: scene.category?.icon ?? null,
        topics: scene.trainingTopics.map((t: any) => ({
          id: t.id,
          type: t.type,
          activityType: t.activityType,
          title: t.title,
          description: t.description,
          difficulty: t.difficulty,
          suggestedDurationSec: t.suggestedDurationSec,
        })),
        scriptChapters,
        requiredOutputLevel: scene.requiredOutputLevel,
        requiredUserLevel: scene.requiredUserLevel,
        isFree: scene.isFree,
        isLocked: !freeDownloadsEnabled && !isMember && !scene.isFree,
        isUnlocked,
        vocabCount,
        chunkCount,
        topicCount: scene._count.trainingTopics,
        scriptCount: scene.packageType === 'nqtr'
          ? scene._count.nqtrChapters
          : scene._count.storyEpisodes,
        progress: prog
          ? {
              readiness: prog.readiness,
              mastery: prog.mastery,
              vocabLearned: prog.vocabLearned,
              vocabTotal: vocabCount,
              chunkMastered: prog.chunkMastered,
              chunkTotal: chunkCount,
              completedPracticeCount,
              totalPracticeCount: totalPracticeItems,
              completedScriptCount: prog.completedScriptCount,
            }
          : null,
        ...unitCompletion,
      };
    });

    // 🔢 Sort: "宿舍入住" pinned first, then unlocked, then locked
    fullList.sort((a, b) => {
      // "宿舍入住" always first
      const aIsDorm = a.title === '宿舍入住' ? 0 : 1
      const bIsDorm = b.title === '宿舍入住' ? 0 : 1
      if (aIsDorm !== bIsDorm) return aIsDorm - bIsDorm
      // Unlocked (not locked) before locked
      const aLocked = a.isLocked ? 1 : 0
      const bLocked = b.isLocked ? 1 : 0
      if (aLocked !== bLocked) return aLocked - bLocked
      return 0
    })

    // Paginate
    const list = fullList.slice((page - 1) * pageSize, page * pageSize)

    return {
      list,
      total,
      page,
      pageSize,
    };
  }

  /**
   * 获取用户正在学习/已完成的单元列表（有进度记录的）
   */
  async getMyLearningUnits(userId: string) {
    const progresses = await this.prisma.userSceneProgress.findMany({
      where: { userId },
      include: {
        scene: {
          include: {
            category: { select: { name: true } },
          },
        },
      },
      orderBy: { updatedAt: 'desc' },
    });
    const sceneIds = progresses.map((progress) => progress.sceneId);
    const novelProgressByScene = await this.getNovelProgressByScene(userId, sceneIds);

    return progresses.map((p) => {
      const scene = p.scene;
      const novelPercent = scene.contentMode === 'novel'
        ? Math.min(100, Math.max(0, Math.round((novelProgressByScene.get(scene.id) ?? 0) * 100)))
        : 0;
      const percent = scene.contentMode === 'novel'
        ? (novelPercent >= 95 ? 100 : novelPercent)
        : Math.min(100, Math.max(0, p.mastery ?? 0));

      return {
        id: scene.id,
        packageType: scene.packageType,
        contentMode: scene.contentMode,
        title: scene.title,
        location: scene.location,
        description: scene.description,
        coverImage: scene.coverImage,
        categoryName: scene.category?.name ?? null,
        // `my-units` is an account/plan projection. Learning material is
        // supplied exclusively by the installed package, never by this API.
        topics: [],
        // Counts and task completion are package-versioned data. The mobile
        // client replaces these placeholders from its installed SQLite pack;
        // never derive them from a Scene that may have unpublished edits.
        vocabCount: p.vocabTotal,
        chunkCount: p.chunkTotal,
        topicCount: 0,
        scriptCount: 0,
        progress: {
          readiness: p.readiness,
          mastery: p.mastery,
          vocabLearned: p.vocabLearned,
          vocabTotal: p.vocabTotal,
          chunkMastered: p.chunkMastered,
          chunkTotal: p.chunkTotal,
          completedPracticeCount: 0,
          totalPracticeCount: 0,
          completedScriptCount: p.completedScriptCount,
        },
        status: percent >= 100 ? 'completed' : 'in_progress',
        completedAt: percent >= 100 ? p.updatedAt.toISOString() : null,
        completion: scene.contentMode === 'novel'
          ? { kind: 'novel', completed: percent, total: 100, percent }
          : { kind: 'practice', completed: 0, total: 0, percent },
        completionPercent: percent,
      };
    });
  }

  /**
   * 获取某个学习单元的完整顺序内容
   */
  async getStoryEpisodePlayer(userId: string, episodeId: string) {
    const episode = await this.prisma.storyEpisode.findUnique({
      where: { id: episodeId },
      select: {
        id: true,
        sceneId: true,
        title: true,
        chapterName: true,
        description: true,
        characterName: true,
        characterRole: true,
        objectives: true,
        inkScriptId: true,
        isPreview: true,
        scene: {
          select: {
            title: true,
            location: true,
            packageType: true,
          },
        },
      },
    });
    if (!episode || episode.scene.packageType !== 'story') {
      throw new NotFoundException('剧情章节不存在');
    }

    if (!episode.isPreview) {
      await this.assertLearningPackAccess(userId, episode.sceneId, { allowExistingProgress: true });
    }
    if (!episode.inkScriptId) {
      throw new NotFoundException('章节尚未发布可播放脚本');
    }

    const inkScript = await this.prisma.inkScript.findUnique({
      where: { id: episode.inkScriptId },
      select: {
        id: true,
        key: true,
        title: true,
        inkJson: true,
        inkSource: true,
        assetMap: true,
        version: true,
        characterId: true,
      },
    });
    if (!inkScript?.inkJson) {
      throw new NotFoundException('章节脚本尚未编译');
    }

    const gameLocation = await this.prisma.gameLocation.findFirst({
      where: { sceneId: episode.sceneId },
      select: {
        backgroundUrl: true,
        rooms: {
          select: {
            commitments: {
              include: {
                character: {
                  select: this.storyCharacterVisualSelect,
                },
              },
            },
          },
        },
      },
    });
    const locationCharacters = gameLocation?.rooms.flatMap((room) => room.commitments.map((commitment) => commitment.character)) ?? [];
    const castCharacters = await this.findStoryCastCharacters([inkScript]);
    const characters = this.mergeCharactersById(castCharacters, locationCharacters);
    const resolvedAssetMap = Object.fromEntries(await Promise.all(
      Object.entries((inkScript.assetMap ?? {}) as Record<string, any>).map(async ([alias, entry]) => {
        if (!entry || typeof entry !== 'object' || !entry.fileAssetId) return [alias, entry] as const;
        try {
          const signed = await this.fileAssets.getAssetLongLivedUrl(entry.fileAssetId);
          return [alias, { ...entry, signedUrl: signed.url }] as const;
        } catch {
          // Missing/deleted FileAsset: skip for server render. On-device packs may
          // still have a local copy; Remotion just omits this visual.
          return [alias, { ...entry, signedUrl: null }] as const;
        }
      }),
    ));
    const resolvedCharacters = await Promise.all(characters.map(async (character) => {
      const expressions = await Promise.all(Object.entries((character.expressions ?? {}) as Record<string, any>).map(async ([name, expression]) => {
        if (typeof expression === 'string') return [name, await this.resolveRenderableAssetUrl(expression)] as const;
        if (!expression || typeof expression !== 'object') return [name, expression] as const;
        return [name, {
          ...expression,
          spriteUrl: await this.resolveRenderableAssetUrl(expression.spriteUrl),
          avatarUrl: await this.resolveRenderableAssetUrl(expression.avatarUrl),
        }] as const;
      }));
      const voiceBindings = await Promise.all((character.voiceBindings ?? []).map(async (binding) => ({
        ...binding,
        voiceAsset: binding.voiceAsset ? {
          ...binding.voiceAsset,
          previewUrl: await this.resolveRenderableAssetUrl(binding.voiceAsset.previewUrl),
        } : binding.voiceAsset,
      })));
      return {
        ...character,
        avatarUrl: await this.resolveRenderableAssetUrl(character.avatarUrl),
        spriteBaseUrl: await this.resolveRenderableAssetUrl(character.spriteBaseUrl),
        expressions: Object.fromEntries(expressions),
        voiceBindings,
      };
    }));

    return {
      episode: {
        id: episode.id,
        sceneId: episode.sceneId,
        sceneTitle: episode.scene.title,
        location: episode.scene.location,
        title: episode.title,
        chapterName: episode.chapterName,
        description: episode.description,
        characterName: episode.characterName,
        characterRole: episode.characterRole,
        objectives: episode.objectives,
        isPreview: episode.isPreview,
      },
      inkScript: { ...inkScript, assetMap: resolvedAssetMap },
      scene: {
        backgroundUrl: await this.resolveRenderableAssetUrl(gameLocation?.backgroundUrl),
        characters: resolvedCharacters,
      },
    };
  }

  async completeStoryEpisode(
    userId: string,
    episodeId: string,
    input: { turnCount?: number; usedChunkCount?: number; completedObjectiveCount?: number },
  ) {
    const player = await this.getStoryEpisodePlayer(userId, episodeId);
    const turnCount = Math.max(0, Math.floor(input.turnCount ?? 0));
    const usedChunkCount = Math.max(0, Math.floor(input.usedChunkCount ?? 0));
    const completedObjectiveCount = Math.max(0, Math.floor(input.completedObjectiveCount ?? 0));
    const now = new Date();

    const record = await this.prisma.storyRecord.upsert({
      where: { userId_episodeId: { userId, episodeId } },
      create: {
        userId,
        episodeId,
        passed: true,
        turnCount,
        usedChunkCount,
        completedObjectiveCount,
        completedAt: now,
        xpEarned: 10,
        aiFeedback: {
          source: 'script-player',
          sceneId: player.episode.sceneId,
        },
      },
      update: {
        passed: true,
        turnCount,
        usedChunkCount,
        completedObjectiveCount,
        completedAt: now,
        xpEarned: 10,
      },
    });

    this.operationLog.record({
      userId,
      action: 'learning.episode_complete',
      summary: '完成故事剧集',
      targetType: 'story_episode',
      targetId: episodeId,
      meta: { turnCount, usedChunkCount, completedObjectiveCount },
    });

    return record;
  }

  async getLearningUnitDetail(userId: string, unitId: string) {
    await this.assertLearningPackAccess(userId, unitId, { allowExistingProgress: true });
    const scene = await this.prisma.scene.findUnique({
      where: { id: unitId },
      include: {
        trainingTopics: {
          orderBy: { sortOrder: 'asc' },
          include: {
            mediaAsset: { select: { id: true, filename: true, mimeType: true, size: true } },
            submissions: {
              where: { userId },
              orderBy: { revision: 'desc' },
              take: 1,
              select: { id: true, revision: true, status: true, response: true, updatedAt: true },
            },
            topicPatterns: {
              include: { pattern: true },
              orderBy: { sortOrder: 'asc' },
            },
            topicVocabs: {
              include: { vocab: true },
              orderBy: { sortOrder: 'asc' },
            },
            activeChunks: {
              include: {
                chunk: {
                  include: { examples: { orderBy: { sortOrder: 'asc' } } },
                },
              },
              orderBy: { sortOrder: 'asc' },
            },
          },
        },
        sceneVocabularies: {
          orderBy: { sortOrder: 'asc' },
          include: { vocabulary: true },
        },
        sceneChunks: {
          orderBy: { sortOrder: 'asc' },
          include: { chunk: { include: { examples: { orderBy: { sortOrder: 'asc' } } } } },
        },
        scenePatterns: {
          orderBy: { sortOrder: 'asc' },
          include: { pattern: true },
        },
        nqtrChapters: {
          orderBy: { sortOrder: 'asc' },
          select: {
            id: true,
            title: true,
            summary: true,
            teachingMarkdown: true,
            sortOrder: true,
            vocabularies: {
              orderBy: { sortOrder: 'asc' },
              select: {
                vocabulary: {
                  select: {
                    id: true,
                    word: true,
                    meaning: true,
                    partOfSpeech: true,
                    phoneticUs: true,
                    phoneticUk: true,
                    audioUsUrl: true,
                    audioUkUrl: true,
                    definitionEn: true,
                    synonyms: true,
                    examples: true,
                    description: true,
                    difficulty: true,
                  },
                },
              },
            },
            chunks: {
              orderBy: { sortOrder: 'asc' },
              select: {
                chunk: {
                  select: {
                    id: true,
                    text: true,
                    meaning: true,
                    description: true,
                    category: true,
                    difficulty: true,
                    examples: { orderBy: { sortOrder: 'asc' } },
                  },
                },
              },
            },
            sentencePatterns: {
              orderBy: { sortOrder: 'asc' },
              select: {
                pattern: {
                  select: {
                    id: true,
                    pattern: true,
                    meaning: true,
                    category: true,
                    description: true,
                    slots: true,
                    examples: true,
                    difficulty: true,
                  },
                },
              },
            },
          },
        },
        storyEpisodes: {
          orderBy: { sortOrder: 'asc' },
          select: {
            id: true,
            title: true,
            chapterKey: true,
            chapterName: true,
            sortOrder: true,
            description: true,
            requiredOutputLevel: true,
            requiredUserLevel: true,
            objectives: true,
            characterName: true,
            characterRole: true,
            inkScriptId: true,
            isPreview: true,
            prerequisiteEpisodeIds: true,
            vocabularies: {
              orderBy: { sortOrder: 'asc' },
              select: {
                vocabulary: {
                  select: {
                    id: true,
                    word: true,
                    meaning: true,
                    partOfSpeech: true,
                    phoneticUs: true,
                    phoneticUk: true,
                    audioUsUrl: true,
                    audioUkUrl: true,
                    definitionEn: true,
                    synonyms: true,
                    examples: true,
                    description: true,
                    difficulty: true,
                  },
                },
              },
            },
            chunks: {
              orderBy: { sortOrder: 'asc' },
              select: {
                chunk: {
                  select: {
                    id: true,
                    text: true,
                    meaning: true,
                    description: true,
                    category: true,
                    difficulty: true,
                    examples: { orderBy: { sortOrder: 'asc' } },
                  },
                },
              },
            },
            sentencePatterns: {
              orderBy: { sortOrder: 'asc' },
              select: {
                pattern: {
                  select: {
                    id: true,
                    pattern: true,
                    meaning: true,
                    category: true,
                    description: true,
                    slots: true,
                    examples: true,
                    difficulty: true,
                  },
                },
              },
            },
            records: {
              where: { userId },
              orderBy: { createdAt: 'desc' },
              take: 1,
              select: {
                id: true,
                passed: true,
                completedObjectiveCount: true,
                usedChunkCount: true,
                turnCount: true,
                retellCompleted: true,
                xpEarned: true,
                completedAt: true,
                createdAt: true,
              },
            },
          },
        },
        prerequisiteScenes: {
          include: { prerequisite: true },
        },
        userProgresses: {
          where: { userId },
          take: 1,
        },
        category: true,
      },
    });

    if (!scene) return null;

    // 从 topics 中提取所有词汇（去重）
    const vocabMap = new Map<string, any>();
    const chunkMap = new Map<string, any>();
    const sentencePatterns: any[] = [];
    const patternIds = new Set<string>();

    for (const item of scene.contentMode === 'novel' ? scene.sceneVocabularies : []) {
      const v = item.vocabulary;
      vocabMap.set(v.id, {
        id: v.id,
        word: v.word,
        meaning: v.meaning,
        partOfSpeech: v.partOfSpeech,
        phoneticUs: v.phoneticUs,
        phoneticUk: v.phoneticUk,
        audioUsUrl: v.audioUsUrl,
        audioUkUrl: v.audioUkUrl,
        definitionEn: v.definitionEn,
        synonyms: v.synonyms,
        examples: v.examples,
        description: v.description,
        difficulty: v.difficulty,
      });
    }
    for (const item of scene.contentMode === 'novel' ? scene.sceneChunks : []) {
      const c = item.chunk;
      chunkMap.set(c.id, {
        id: c.id,
        text: c.text,
        meaning: c.meaning,
        description: c.description,
        category: c.category,
        difficulty: c.difficulty,
        examples: c.examples,
      });
    }
    const pushPattern = (pattern: any, topicId: string, topicTitle: string) => {
      const id = typeof pattern?.id === 'string' ? pattern.id : '';
      if (id) {
        if (patternIds.has(id)) return;
        patternIds.add(id);
      }
      sentencePatterns.push({ ...pattern, topicId, topicTitle });
    };

    for (const item of scene.contentMode === 'novel' ? scene.scenePatterns : []) {
      pushPattern(item.pattern, '', scene.title);
    }

    for (const topic of scene.trainingTopics) {
      for (const tv of topic.topicVocabs) {
        const v = tv.vocab;
        if (!vocabMap.has(v.id)) {
          vocabMap.set(v.id, {
            id: v.id,
            word: v.word,
            meaning: v.meaning,
            partOfSpeech: v.partOfSpeech,
            phoneticUs: v.phoneticUs,
            phoneticUk: v.phoneticUk,
            audioUsUrl: v.audioUsUrl,
            audioUkUrl: v.audioUkUrl,
            definitionEn: v.definitionEn,
            synonyms: v.synonyms,
            examples: v.examples,
            description: v.description,
            difficulty: v.difficulty,
          });
        }
      }
      for (const ac of topic.activeChunks) {
        const c = ac.chunk;
        if (!chunkMap.has(c.id)) {
          chunkMap.set(c.id, {
            id: c.id,
            text: c.text,
            meaning: c.meaning,
            description: c.description,
            category: c.category,
            difficulty: c.difficulty,
            examples: c.examples,
          });
        }
      }
      for (const tp of topic.topicPatterns) {
        pushPattern(tp.pattern, topic.id, topic.title);
      }
    }

    for (const chapter of scene.nqtrChapters) {
      for (const item of chapter.vocabularies) {
        const v = item.vocabulary;
        if (!vocabMap.has(v.id)) {
          vocabMap.set(v.id, {
            id: v.id,
            word: v.word,
            meaning: v.meaning,
            partOfSpeech: v.partOfSpeech,
            phoneticUs: v.phoneticUs,
            phoneticUk: v.phoneticUk,
            audioUsUrl: v.audioUsUrl,
            audioUkUrl: v.audioUkUrl,
            definitionEn: v.definitionEn,
            synonyms: v.synonyms,
            examples: v.examples,
            description: v.description,
            difficulty: v.difficulty,
          });
        }
      }
      for (const item of chapter.chunks) {
        const c = item.chunk;
        if (!chunkMap.has(c.id)) {
          chunkMap.set(c.id, {
            id: c.id,
            text: c.text,
            meaning: c.meaning,
            description: c.description,
            category: c.category,
            difficulty: c.difficulty,
            examples: c.examples,
          });
        }
      }
      for (const item of chapter.sentencePatterns) {
        pushPattern(item.pattern, chapter.id, chapter.title);
      }
    }

    // 剧情章节材料汇总到包级列表，供剧情包详情「剧中表达」展示。
    for (const episode of scene.storyEpisodes) {
      for (const item of episode.vocabularies) {
        const v = item.vocabulary;
        if (!vocabMap.has(v.id)) {
          vocabMap.set(v.id, {
            id: v.id,
            word: v.word,
            meaning: v.meaning,
            partOfSpeech: v.partOfSpeech,
            phoneticUs: v.phoneticUs,
            phoneticUk: v.phoneticUk,
            audioUsUrl: v.audioUsUrl,
            audioUkUrl: v.audioUkUrl,
            definitionEn: v.definitionEn,
            synonyms: v.synonyms,
            examples: v.examples,
            description: v.description,
            difficulty: v.difficulty,
          });
        }
      }
      for (const item of episode.chunks) {
        const c = item.chunk;
        if (!chunkMap.has(c.id)) {
          chunkMap.set(c.id, {
            id: c.id,
            text: c.text,
            meaning: c.meaning,
            description: c.description,
            category: c.category,
            difficulty: c.difficulty,
            examples: c.examples,
          });
        }
      }
      for (const item of episode.sentencePatterns) {
        pushPattern(item.pattern, episode.id, episode.chapterName || episode.title);
      }
    }

    const vocabularies = [...vocabMap.values()];
    const chunks = [...chunkMap.values()];

    // 用户 chunk 进度
    const chunkIds = chunks.map((c) => c.id);
    const chunkProgresses = chunkIds.length > 0
      ? await this.prisma.userChunkProgress.findMany({
          where: { userId, chunkId: { in: chunkIds } },
        })
      : [];
    const chunkProgressMap = new Map(chunkProgresses.map((p) => [p.chunkId, p]));

    // 场景掌握度
    const progress = scene.userProgresses[0] ?? null;
    const warmupItemIds = this.buildWarmupPracticeItemIds(scene.id, scene.trainingTopics);
    const completedWarmupItemIdsByScene = await this.getCompletedWarmupItemIdsByScene(userId, [scene.id]);
    const completedWarmupItemIds = completedWarmupItemIdsByScene.get(scene.id) ?? new Set<string>();
    const completedPracticeCount = warmupItemIds.filter((itemId) => completedWarmupItemIds.has(itemId)).length;
    const totalPracticeCount = warmupItemIds.length;
    const mediaUrls = new Map<string, string>();
    await Promise.all(scene.trainingTopics.map(async (topic) => {
      if (!topic.mediaAssetId) return;
      try {
        mediaUrls.set(topic.mediaAssetId, (await this.fileAssets.getPrivateUrlByAssetId(topic.mediaAssetId)).url);
      } catch {
        // Keep the topic available even when an optional media asset is missing.
      }
    }));

    return {
      id: scene.id,
      packageType: scene.packageType,
      contentMode: scene.contentMode,
      title: scene.title,
      location: scene.location,
      description: scene.description,
      coverImage: scene.coverImage,
      category: scene.category?.name ?? null,
      requiredOutputLevel: scene.requiredOutputLevel,
      requiredUserLevel: scene.requiredUserLevel,
      prerequisites: scene.prerequisiteScenes.map((ps) => ({
        id: ps.prerequisite.id,
        title: ps.prerequisite.title,
      })),

      progress: progress
        ? {
            readiness: progress.readiness,
            mastery: progress.mastery,
            vocabLearned: progress.vocabLearned,
            vocabTotal: progress.vocabTotal,
            chunkMastered: progress.chunkMastered,
            chunkTotal: progress.chunkTotal,
            completedPracticeCount,
            totalPracticeCount,
            completedScriptCount: progress.completedScriptCount,
          }
        : null,

      // 顺序学习内容
      vocabularies: vocabularies.map((v) => ({
        id: v.id,
        word: v.word,
        meaning: v.meaning,
        partOfSpeech: v.partOfSpeech,
        phoneticUs: v.phoneticUs,
        phoneticUk: v.phoneticUk,
        audioUsUrl: v.audioUsUrl,
        audioUkUrl: v.audioUkUrl,
        definitionEn: v.definitionEn,
        synonyms: v.synonyms,
        examples: v.examples,
        description: v.description,
        difficulty: v.difficulty,
      })),

      chunks: chunks.map((c) => {
        const cp = chunkProgressMap.get(c.id);
        return {
          id: c.id,
          text: c.text,
          meaning: c.meaning,
          description: c.description,
          category: c.category,
          difficulty: c.difficulty,
          masteryStatus: cp?.status ?? 'not_learned',
          examples: c.examples.map((e: any) => ({
            en: e.en,
            zh: e.zh,
            note: e.note,
            level: e.level,
          })),
        };
      }),

      sentencePatterns,

      trainingTopics: scene.trainingTopics.map((t) => ({
        id: t.id,
        type: t.type,
        activityType: t.activityType,
        sortOrder: t.sortOrder,
        title: t.title,
        description: t.description,
        teachingMarkdown: t.teachingMarkdown,
        hasTeachingDocument: Boolean(t.teachingMarkdown?.trim()),
        inkScriptId: t.inkScriptId,
        promptEn: t.promptEn,
        promptZh: t.promptZh,
        difficulty: t.difficulty,
        metadata: t.metadata,
        contentConfig: sanitizeTopicContentConfig(t.activityType, t.contentConfig),
        mediaAssetId: t.mediaAssetId,
        mediaUrl: t.mediaAssetId ? mediaUrls.get(t.mediaAssetId) ?? null : null,
        transcript: t.transcript,
        latestSubmission: t.submissions[0] ?? null,
        suggestedDurationSec: t.suggestedDurationSec,
        vocabularies: t.topicVocabs.map(({ vocab }) => ({
          id: vocab.id,
          word: vocab.word,
          meaning: vocab.meaning,
          partOfSpeech: vocab.partOfSpeech,
          phoneticUs: vocab.phoneticUs,
          phoneticUk: vocab.phoneticUk,
          audioUsUrl: vocab.audioUsUrl,
          audioUkUrl: vocab.audioUkUrl,
          definitionEn: vocab.definitionEn,
          synonyms: vocab.synonyms,
          examples: vocab.examples,
          description: vocab.description,
          difficulty: vocab.difficulty,
        })),
        sentencePatterns: t.topicPatterns.map(({ pattern }) => ({
          ...pattern,
          topicId: t.id,
          topicTitle: t.title,
        })),
        activeChunks: t.activeChunks.map((ac) => ({
          id: ac.chunk.id,
          text: ac.chunk.text,
          meaning: ac.chunk.meaning,
          description: ac.chunk.description,
          category: ac.chunk.category,
          difficulty: ac.chunk.difficulty,
          examples: ac.chunk.examples.map((example) => ({
            en: example.en,
            zh: example.zh,
            note: example.note,
            level: example.level,
          })),
        })),
      })),

      // 关联的剧本入口
      firstEpisode: scene.storyEpisodes[0]
        ? {
            ...scene.storyEpisodes[0],
            chapterTitle: scene.storyEpisodes[0].chapterName,
            episodeOrder: scene.storyEpisodes[0].sortOrder,
          }
        : null,

      storyEpisodes: await (async () => {
        const inkIds = scene.storyEpisodes
          .map((episode) => episode.inkScriptId)
          .filter((value): value is string => Boolean(value));
        const teachingByInkId = new Map<string, string>();
        if (inkIds.length > 0) {
          const scripts = await this.prisma.inkScript.findMany({
            where: { id: { in: inkIds } },
            select: { id: true, teachingMarkdown: true },
          });
          for (const script of scripts) {
            if (script.teachingMarkdown?.trim()) {
              teachingByInkId.set(script.id, script.teachingMarkdown);
            }
          }
        }

        return scene.storyEpisodes.map((episode, index) => {
          const record = episode.records[0] ?? null;
          const previousPassed =
            index === 0 || Boolean(scene.storyEpisodes[index - 1]?.records[0]?.passed);
          const prerequisiteSatisfied =
            episode.prerequisiteEpisodeIds.length > 0
              ? episode.prerequisiteEpisodeIds.every((requiredId) =>
                  scene.storyEpisodes.some((candidate) =>
                    candidate.id === requiredId && candidate.records[0]?.passed,
                  ),
                )
              : previousPassed;
          const teachingMarkdown = episode.inkScriptId
            ? teachingByInkId.get(episode.inkScriptId) ?? null
            : null;

          return {
            id: episode.id,
            chapterKey: episode.chapterKey,
            chapterName: episode.chapterName,
            sortOrder: episode.sortOrder,
            title: episode.title,
            description: episode.description,
            requiredOutputLevel: episode.requiredOutputLevel,
            requiredUserLevel: episode.requiredUserLevel,
            objectives: episode.objectives,
            characterName: episode.characterName,
            characterRole: episode.characterRole,
            inkScriptId: episode.inkScriptId,
            teachingMarkdown,
            hasTeachingDocument: Boolean(teachingMarkdown?.trim()),
            isPreview: episode.isPreview,
            prerequisiteEpisodeIds: episode.prerequisiteEpisodeIds,
            isUnlocked:
              Boolean(record?.passed) ||
              episode.isPreview ||
              prerequisiteSatisfied,
            vocabularies: episode.vocabularies.map((item) => item.vocabulary),
            chunks: episode.chunks.map((item) => item.chunk),
            sentencePatterns: episode.sentencePatterns.map((item) => item.pattern),
            record,
          };
        });
      })(),

      nqtrChapters: scene.nqtrChapters.map((chapter) => ({
        id: chapter.id,
        title: chapter.title,
        summary: chapter.summary,
        teachingMarkdown: chapter.teachingMarkdown ?? null,
        hasTeachingDocument: Boolean(chapter.teachingMarkdown?.trim()),
        sortOrder: chapter.sortOrder,
        vocabularies: chapter.vocabularies.map((item) => item.vocabulary),
        chunks: chapter.chunks.map((item) => item.chunk),
        sentencePatterns: chapter.sentencePatterns.map((item) => item.pattern),
      })),

      // 元信息
      vocabCount: vocabularies.length,
      chunkCount: chunks.length,
      topicCount: scene.trainingTopics.length,
      scriptCount: scene.packageType === 'nqtr' || scene.contentMode === 'nqtr'
        ? scene.nqtrChapters.length
        : scene.storyEpisodes.length,
    };
  }

  async getOfflineManifest(userId: string, unitId: string) {
    await this.assertLearningPackAccess(userId, unitId, { allowExistingProgress: true });
    const unitDetail = await this.getLearningUnitDetail(userId, unitId);
    if (!unitDetail) return null;

    const allTopics = await this.prisma.trainingTopic.findMany({
      where: { sceneId: unitId },
      orderBy: { sortOrder: 'asc' },
      include: {
        mediaAsset: { select: { id: true, filename: true, mimeType: true, size: true } },
        inkScript: {
          select: {
            id: true,
            key: true,
            title: true,
            inkJson: true,
            inkSource: true,
            assetMap: true,
            version: true,
            updatedAt: true,
            characterId: true,
          },
        },
        topicPatterns: { include: { pattern: true }, orderBy: { sortOrder: 'asc' } },
        topicVocabs: { include: { vocab: true }, orderBy: { sortOrder: 'asc' } },
        activeChunks: {
          include: {
            chunk: { include: { examples: { orderBy: { sortOrder: 'asc' } } } },
          },
          orderBy: { sortOrder: 'asc' },
        },
      },
    });

    // 听力包最重要的是音频：没有音频或逐句时间戳的话题不进入离线包，
    // 而不是让整个包因为个别话题失败。被跳过的话题通过 skippedTopics 返回给调用方。
    const skippedTopics: Array<{ id: string; title: string; reason: ListeningTopicSkipReason }> = [];
    const topics = unitDetail.contentMode === 'listening'
      ? allTopics.filter((topic) => {
          const reason = getListeningTopicSkipReason(topic);
          if (reason) skippedTopics.push({ id: topic.id, title: topic.title, reason });
          return !reason;
        })
      : allTopics;
    if (skippedTopics.length > 0) {
      // 离线端读取 scene.json 的 topicCount 并与话题文件数量做一致性校验，这里同步为过滤后的数量。
      (unitDetail as any).topicCount = topics.length;
    }

    const novelPackage = await this.prisma.novelPackage.findUnique({
      where: { sceneId: unitId },
      select: { id: true, epubAssetId: true, metadata: true, toc: true },
    });

    const storyEpisodes = await this.prisma.storyEpisode.findMany({
      where: { sceneId: unitId },
      orderBy: { sortOrder: 'asc' },
      select: {
        id: true,
        sceneId: true,
        title: true,
        chapterName: true,
        description: true,
        characterName: true,
        characterRole: true,
        objectives: true,
        isPreview: true,
        inkScriptId: true,
      },
    });
    // StoryEpisode 在 schema 中只有 inkScriptId，没有 Prisma relation；批量读取后映射回章节。
    const episodeInkScriptIds = storyEpisodes
      .map((episode) => episode.inkScriptId)
      .filter((id): id is string => Boolean(id));
    const episodeInkScripts = episodeInkScriptIds.length > 0
      ? await this.prisma.inkScript.findMany({
          where: { id: { in: episodeInkScriptIds } },
          select: {
            id: true,
            key: true,
            title: true,
            inkJson: true,
            inkSource: true,
            teachingMarkdown: true,
            assetMap: true,
            version: true,
            characterId: true,
          },
        })
      : [];
    const episodeInkById = new Map(episodeInkScripts.map((script) => [script.id, script]));
    const storyEpisodePlayers = storyEpisodes.map((episode) => ({
      ...episode,
      inkScript: episode.inkScriptId ? episodeInkById.get(episode.inkScriptId) ?? null : null,
    }));

    // ── Scene visual assets (shared across all topics, store once at unit level) ──
    const gameLocation = await this.prisma.gameLocation.findFirst({
      where: { sceneId: unitId },
      select: {
        backgroundUrl: true,
        bgmUrl: true,
        ambientUrl: true,
        rooms: {
          select: {
            commitments: {
              include: {
                character: {
                  select: {
                    id: true, name: true, displayName: true,
                    avatarUrl: true, spriteBaseUrl: true,
                    expressions: true, defaultPosition: true,
                  },
                },
              },
              orderBy: { startMinute: 'asc' },
            },
          },
        },
      },
    });

    const allCommitments = gameLocation?.rooms.flatMap((r) => r.commitments) ?? [];
    const locationCharacters = allCommitments.map((commitment) => commitment.character);
    // Practice topics and story episodes both resolve speakers from Ink; without this,
    // practice packs ship empty scene.characters and skip avatar/sprite FileAssets.
    const topicInkScripts = topics
      .map((topic) => topic.inkScript)
      .filter((script): script is NonNullable<typeof script> => Boolean(script));
    const castCharacters = await this.findStoryCastCharacters([
      ...episodeInkScripts,
      ...topicInkScripts,
    ]);
    const sceneCharacters = this.mergeCharactersById(castCharacters, locationCharacters);

    // Attach scene to unitDetail (one copy, not repeated per topic)
    (unitDetail as any).scene = {
      id: unitDetail.id,
      title: unitDetail.title,
      location: unitDetail.location,
      coverImage: unitDetail.coverImage,
      category: unitDetail.category,
      backgroundUrl: gameLocation?.backgroundUrl ?? null,
      characters: sceneCharacters.map((c) => ({
        id: c.id,
        name: c.name,
        displayName: c.displayName,
        avatarUrl: c.avatarUrl,
        spriteBaseUrl: c.spriteBaseUrl,
        expressions: c.expressions,
        defaultPosition: (c.defaultPosition as 'left' | 'center' | 'right') ?? 'center',
      })),
    };

    // 与线上播放器相同的数据结构写进离线包，章节可在断网时直接启动。
    (unitDetail as any).offlineStoryEpisodePlayers = storyEpisodePlayers
      .filter((episode) => Boolean(episode.inkScript?.inkJson))
      .map((episode) => ({
        episode: {
          id: episode.id,
          sceneId: episode.sceneId,
          sceneTitle: unitDetail.title,
          location: unitDetail.location,
          title: episode.title,
          chapterName: episode.chapterName,
          description: episode.description,
          characterName: episode.characterName,
          characterRole: episode.characterRole,
          objectives: episode.objectives,
          isPreview: episode.isPreview,
        },
        inkScript: episode.inkScript,
        scene: (unitDetail as any).scene,
      }));

    // ── Collect asset URLs from per-topic data (vocabs audio) + unit-level (scene/characters) ──
    const assets: any[] = [];
    this.pushAsset(assets, gameLocation?.backgroundUrl, 'background');
    this.pushAsset(assets, gameLocation?.bgmUrl, 'bgm');
    this.pushAsset(assets, gameLocation?.ambientUrl, 'sfx');
    // This is the package card/detail cover, deliberately separate from Ink
    // assetMap backgrounds and scene visuals.
    const packageCover = this.pushAsset(assets, unitDetail.coverImage, 'cover');
    if (packageCover) packageCover.source = 'package-cover';
    this.pushCharacterVisualAssets(assets, sceneCharacters);
    // ── Resolve only story episode assetMap entries actually referenced by bg:/audio: tags ──
    for (const episode of storyEpisodePlayers) {
      if (episode.inkScript) {
        episode.inkScript.assetMap = await this.collectInkAssetMapAssets(episode.inkScript, assets);
      }
    }

    // ── Resolve only topic inkScript assetMap entries actually referenced by bg:/audio: tags ──
    for (const topic of topics) {
      if (topic.inkScript) {
        topic.inkScript.assetMap = await this.collectInkAssetMapAssets(topic.inkScript, assets);
      }
    }

    const teachingCharacters = await this.prisma.gameCharacter.findMany({
      select: { id: true, name: true, displayName: true, avatarUrl: true },
    });

    let offlineNqtrBundle: any = null;
    if (this.isNqtrLearningPack(unitDetail)) {
      offlineNqtrBundle = await this.buildOfflineNqtrBundle(unitId, assets);
      (unitDetail as any).offlineNqtrBundle = offlineNqtrBundle;
      if (offlineNqtrBundle?.characters?.length) {
        // Keep training-topic / episode cast that is not on the NQTR roster so
        // practice sessions can still resolve speaker portraits offline.
        const nqtrCharacters = offlineNqtrBundle.characters.map((c: any) => ({
          id: c.id,
          name: c.name,
          displayName: c.displayName,
          role: c.role,
          personality: c.personality,
          avatarUrl: c.avatarUrl,
          spriteBaseUrl: c.spriteBaseUrl,
          expressions: c.expressions,
          defaultPosition: (c.defaultPosition as 'left' | 'center' | 'right') ?? 'center',
          voiceBindings: c.voiceBindings ?? [],
        }));
        const retainedCast = sceneCharacters
          .filter((c) => !nqtrCharacters.some((n: { id: string }) => n.id === c.id))
          .map((c) => ({
            id: c.id,
            name: c.name,
            displayName: c.displayName,
            avatarUrl: c.avatarUrl,
            spriteBaseUrl: c.spriteBaseUrl,
            expressions: c.expressions,
            defaultPosition: (c.defaultPosition as 'left' | 'center' | 'right') ?? 'center',
          }));
        (unitDetail as any).scene = {
          ...((unitDetail as any).scene ?? { id: unitDetail.id, title: unitDetail.title }),
          characters: [...nqtrCharacters, ...retainedCast],
        };
      }
    }

    const pushWarmupAudioAsset = async (item: any) => {
      const assetId = typeof item?.audioAssetId === 'string' ? item.audioAssetId.trim() : '';
      if (!assetId) return;
      try {
        const signed = await this.fileAssets.getPrivateUrlByAssetId(assetId);
        const asset = this.pushAsset(assets, signed.url, 'warmup_audio');
        if (asset) {
          asset.assetId = assetId;
          asset.mimeType = signed.mimeType ?? asset.mimeType;
          asset.size = signed.size ?? asset.size;
        }
      } catch { /* skip unavailable asset */ }
    };

    // ── topicDetails: per-topic data (each topic has its own vocabs & activeChunks) ──
    const topicDetails = await Promise.all(topics.map(async (topic) => {
      const packedContentConfig = this.hydratePackedTeachingDialogue(topic, teachingCharacters);
      await this.collectPackedTeachingDialogueAssets(assets, packedContentConfig);
      if (topic.mediaAssetId) {
        try {
          const signed = await this.fileAssets.getPrivateUrlByAssetId(topic.mediaAssetId);
          const asset = this.pushAsset(assets, signed.url, 'topic_media');
          if (asset) {
            asset.assetId = topic.mediaAssetId;
            asset.mimeType = signed.mimeType;
            asset.size = signed.size;
          }
        } catch { /* publish validation reports unavailable assets separately */ }
      }
      // 听力试卷 PDF 附件（如四级 paperPdfAssetId）打进离线包，避免学员端只能在线拉
      const paperPdfAssetId = String((topic.contentConfig as any)?.listening?.paperPdfAssetId ?? '').trim();
      if (paperPdfAssetId) {
        try {
          const signed = await this.fileAssets.getPrivateUrlByAssetId(paperPdfAssetId);
          const asset = this.pushAsset(assets, signed.url, 'listening_paper_pdf');
          if (asset) {
            asset.assetId = paperPdfAssetId;
            asset.mimeType = signed.mimeType ?? 'application/pdf';
            asset.size = signed.size;
          }
        } catch { /* publish validation / missing COS object reported separately */ }
      }
      // ── Collect warmup pipeline media assets. Audio is packaged into the offline zip. ──
      const outputTraining = (topic.metadata as any)?.outputTraining;
      if (outputTraining?.pipeline && Array.isArray(outputTraining.pipeline)) {
        for (const step of outputTraining.pipeline) {
          // Collect per-item audioUrl + imageUrl from chunk_substitution / pattern_drill
          if (step.items && Array.isArray(step.items)) {
            for (const item of step.items) {
              await pushWarmupAudioAsset(item);
              if (typeof item.imageUrl === 'string') this.pushAsset(assets, item.imageUrl, 'warmup_image');
            }
          }
          // Collect per-pattern-item audioUrl + imageUrl from vocab_sentence_building
          if (step.patterns && Array.isArray(step.patterns)) {
            for (const pattern of step.patterns) {
              if (pattern.items && Array.isArray(pattern.items)) {
                for (const item of pattern.items) {
                  await pushWarmupAudioAsset(item);
                  if (typeof item.imageUrl === 'string') this.pushAsset(assets, item.imageUrl, 'warmup_image');
                }
              }
            }
          }
          if (step.levels && Array.isArray(step.levels)) {
            for (const level of step.levels) {
              await pushWarmupAudioAsset(level);
            }
          }
        }
      }
      return {
        topic: {
          id: topic.id,
          title: topic.title,
          sortOrder: topic.sortOrder,
          promptEn: topic.promptEn,
          promptZh: topic.promptZh,
          difficulty: topic.difficulty,
          suggestedDurationSec: topic.suggestedDurationSec,
          description: topic.description,
          knowledgePoints: topic.knowledgePoints,
          teachingMarkdown: topic.teachingMarkdown,
          inkScriptId: topic.inkScriptId,
          metadata: topic.metadata,
          activityType: topic.activityType,
          contentConfig: packedContentConfig,
          mediaAssetId: topic.mediaAssetId,
          transcript: topic.transcript,
        },
        inkScript: topic.inkScript
          ? {
              id: topic.inkScript.id,
              key: topic.inkScript.key,
              title: topic.inkScript.title,
              inkJson: topic.inkScript.inkJson,
              inkSource: topic.inkScript.inkSource,
              assetMap: topic.inkScript.assetMap,
              version: topic.inkScript.version,
            }
          : null,
        sentencePatterns: topic.topicPatterns.map((tp) => tp.pattern),
        vocabularies: topic.topicVocabs.map((tv) => tv.vocab),
        activeChunks: topic.activeChunks.map((tc) => ({
          id: tc.chunk.id,
          text: tc.chunk.text,
          meaning: tc.chunk.meaning,
          description: tc.chunk.description,
          examples: tc.chunk.examples,
          masteryStatus: 'not_learned' as const,
        })),
      };
    }));

    if (novelPackage) {
      const signed = await this.fileAssets.getPrivateUrlByAssetId(novelPackage.epubAssetId);
      const asset = this.pushAsset(assets, signed.url, 'epub');
      if (asset) {
        asset.assetId = novelPackage.epubAssetId;
        asset.mimeType = signed.mimeType;
        asset.size = signed.size;
      }
      (unitDetail as any).novelPackage = {
        id: novelPackage.id,
        metadata: novelPackage.metadata,
        toc: novelPackage.toc,
        epubAssetId: novelPackage.epubAssetId,
      };
    }

    // Practice / story / nqtr packs keep knowledge on child records (topics /
    // episodes / chapters). The installed package rebuilds the package-level
    // expression list from the content index — same as learning-plan packs.
    // Only novel packs keep Scene-level knowledge on the unit detail itself.
    const { vocabularies: unitVocabs, chunks: unitChunks, sentencePatterns: unitPatterns, trainingTopics: _tt, ...unitBase } = unitDetail as any;
    const keepUnitKnowledge = unitDetail.contentMode === 'novel';
    const leanUnitDetail = keepUnitKnowledge
      ? {
          ...unitBase,
          vocabularies: unitVocabs,
          chunks: unitChunks,
          sentencePatterns: unitPatterns,
          trainingTopics: [],
        }
      : unitBase;

    const chapterVocabularies = [
      ...((unitDetail as any).storyEpisodes ?? []).flatMap((episode: any) => episode.vocabularies ?? []),
      ...((unitDetail as any).nqtrChapters ?? []).flatMap((chapter: any) => chapter.vocabularies ?? []),
    ];
    const chapterChunks = [
      ...((unitDetail as any).storyEpisodes ?? []).flatMap((episode: any) => episode.chunks ?? []),
      ...((unitDetail as any).nqtrChapters ?? []).flatMap((chapter: any) => chapter.chunks ?? []),
    ];

    // Vocabulary pronunciation is a primary offline-learning interaction.
    // Keep both accents: the client lets learners switch between US and UK
    // pronunciation, so packaging only one would make that switch depend on
    // a network request in the native app.
    const packagedVocabularies = [
      ...topicDetails.flatMap((topicDetail) => topicDetail.vocabularies ?? []),
      ...(keepUnitKnowledge ? (unitVocabs ?? []) : []),
      ...chapterVocabularies,
    ];
    const pronunciationMigrations = new Map<string, Promise<string | null>>();
    const resolvePronunciation = (vocabulary: any, field: 'audioUsUrl' | 'audioUkUrl') => {
      const key = `${vocabulary?.id ?? ''}:${field}`;
      let migration = pronunciationMigrations.get(key);
      if (!migration) {
        migration = this.ensureVocabularyPronunciationAsset(vocabulary, field);
        pronunciationMigrations.set(key, migration);
      }
      return migration;
    };
    // Each vocabulary has up to US + UK audio generation requests. Keep the
    // batch bounded for ENTTS while making large legacy packages practical.
    const VOCABULARY_AUDIO_MIGRATION_CONCURRENCY = 10;
    for (let index = 0; index < packagedVocabularies.length; index += VOCABULARY_AUDIO_MIGRATION_CONCURRENCY) {
      const batch = packagedVocabularies.slice(index, index + VOCABULARY_AUDIO_MIGRATION_CONCURRENCY);
      await Promise.all(batch.map(async (vocabulary) => {
        const [audioUsUrl, audioUkUrl] = await Promise.all([
          resolvePronunciation(vocabulary, 'audioUsUrl'),
          resolvePronunciation(vocabulary, 'audioUkUrl'),
        ]);
        vocabulary.audioUsUrl = audioUsUrl;
        vocabulary.audioUkUrl = audioUkUrl;
        this.pushAsset(assets, audioUsUrl, 'vocabulary_pronunciation_us');
        this.pushAsset(assets, audioUkUrl, 'vocabulary_pronunciation_uk');
      }));
    }

    // Vocabulary examples keep their generated TTS as durable asset:// URLs
    // inside the examples JSON. Include every referenced clip in the package
    // manifest so native installs can resolve those URLs to local files just
    // like the word's US/UK pronunciation.
    for (const vocabulary of packagedVocabularies) {
      if (!Array.isArray(vocabulary?.examples)) continue;
      for (const example of vocabulary.examples) {
        const audioUrl = typeof example?.audioUrl === 'string' ? example.audioUrl.trim() : '';
        if (audioUrl) this.pushAsset(assets, audioUrl, 'vocabulary_example_audio');
      }
    }

    const totalVocabs = topicDetails.reduce((sum, td) => sum + (td.vocabularies?.length ?? 0), 0)
      + chapterVocabularies.length
      + (keepUnitKnowledge ? (unitVocabs?.length ?? 0) : 0);
    const totalChunks = topicDetails.reduce((sum, td) => sum + (td.activeChunks?.length ?? 0), 0)
      + chapterChunks.length
      + (keepUnitKnowledge ? (unitChunks?.length ?? 0) : 0);
    const versions = [
      ...topics.map((t) => t.inkScript?.version ?? 1),
      ...storyEpisodePlayers.map((episode) => episode.inkScript?.version ?? 1),
      totalVocabs,
      totalChunks,
      unitDetail.sentencePatterns?.length ?? 0,
    ];
    const version = versions.reduce((sum, v) => sum + Number(v || 0), 1);

    // manifest IDs from child content sources (topics / chapters / novel unit)
    const allVocabIds = new Set<string>();
    const allChunkIds = new Set<string>();
    for (const td of topicDetails) {
      for (const v of td.vocabularies ?? []) allVocabIds.add(v.id);
      for (const c of td.activeChunks ?? []) allChunkIds.add(c.id);
    }
    if (keepUnitKnowledge) {
      for (const v of unitVocabs ?? []) if (v?.id) allVocabIds.add(v.id);
      for (const c of unitChunks ?? []) if (c?.id) allChunkIds.add(c.id);
    }
    for (const v of chapterVocabularies) if (v?.id) allVocabIds.add(v.id);
    for (const c of chapterChunks) if (c?.id) allChunkIds.add(c.id);

    await this.attachFileAssetIdentities(assets);

    const nqtrChapterIds = Array.isArray(offlineNqtrBundle?.chapters)
      ? offlineNqtrBundle.chapters.map((chapter: any) => chapter.id)
      : [];
    const nqtrInkIds = offlineNqtrBundle?.inkScripts
      ? Object.keys(offlineNqtrBundle.inkScripts)
      : [];

    return {
      manifest: {
        packId: unitDetail.id,
        version,
        title: unitDetail.title,
        packageType: unitDetail.packageType,
        contentMode: unitDetail.contentMode,
        updatedAt: new Date().toISOString(),
        units: [unitDetail.id],
        topics: topics.map((t) => t.id),
        vocabularies: [...allVocabIds],
        chunks: [...allChunkIds],
        sentencePatterns: unitDetail.sentencePatterns.map((item: any) => item.pattern),
        storyEpisodes: storyEpisodes.map((episode) => episode.id),
        nqtrChapters: nqtrChapterIds,
        inkScripts: [
          ...topics.map((t) => t.inkScript?.id),
          ...storyEpisodePlayers.map((episode) => episode.inkScript?.id),
          ...nqtrInkIds,
        ].filter(Boolean),
        assets,
      },
      unitDetail: leanUnitDetail,
      topicDetails,
      offlineNqtrBundle,
      skippedTopics,
    };
  }

  async buildLearningPackZip(userId: string, unitId: string, overrides?: { version?: number; title?: string }) {
    await this.assertLearningPackAccess(userId, unitId, { allowExistingProgress: true });
    const source = await this.getOfflineManifest(userId, unitId);
    if (!source) throw new NotFoundException('学习包不存在或已被删除，请刷新页面');
    const baseManifest = {
      ...source.manifest,
      source: overrides ? 'published' : 'dynamic',
      version: overrides?.version ?? source.manifest.version,
      title: overrides?.title ?? source.manifest.title,
    };
    const zip = new AdmZip();
    const checksums: Record<string, string> = {};

    const addJson = (path: string, value: unknown) => {
      const buffer = jsonBuffer(value);
      zip.addFile(path, buffer);
      checksums[path] = sha256Buffer(buffer);
    };

    addJson('content/scene.json', source.unitDetail);
    if ((source as any).offlineNqtrBundle) {
      addJson('content/nqtr.json', (source as any).offlineNqtrBundle);
      for (const script of Object.values(((source as any).offlineNqtrBundle.inkScripts ?? {}) as Record<string, any>)) {
        if (!script?.id && !script?.key) continue;
        const key = script.key || script.id;
        addJson(`content/inks/${safeFilePart(key)}.json`, script);
      }
    }

    const vocabIndex = new Map<string, any>();
    const chunkIndex = new Map<string, any>();
    const patternIndex = new Map<string, any>();

    for (const topicDetail of source.topicDetails ?? []) {
      const topicId = topicDetail?.topic?.id;
      if (!topicId) continue;
      addJson(`content/topics/${safeFilePart(topicId)}.json`, topicDetail);

      if (topicDetail.inkScript) {
        const key = topicDetail.inkScript.key || topicDetail.inkScript.id;
        addJson(`content/inks/${safeFilePart(key)}.json`, topicDetail.inkScript);
      }

      for (const vocab of topicDetail.vocabularies ?? []) {
        if (vocab?.id && !vocabIndex.has(vocab.id)) vocabIndex.set(vocab.id, vocab);
      }
      for (const chunk of (topicDetail as any).activeChunks ?? (topicDetail as any).chunks ?? []) {
        if (chunk?.id && !chunkIndex.has(chunk.id)) chunkIndex.set(chunk.id, chunk);
      }
      for (const pattern of topicDetail.sentencePatterns ?? []) {
        const key = pattern?.id ?? pattern?.pattern;
        if (key && !patternIndex.has(key)) patternIndex.set(key, pattern);
      }
    }

    addJson('content/indexes/vocab.json', [...vocabIndex.values()]);
    addJson('content/indexes/chunks.json', [...chunkIndex.values()]);
    addJson('content/indexes/patterns.json', [...patternIndex.values()]);

    const packagedAssets: any[] = [];
    const failedAssets: Array<{ url: string; reason: string }> = [];
    const assetPathBySha = new Map<string, string>();

    const assetList = (source.manifest.assets ?? []).filter((a: any) => a?.url && this.isPackagedAsset(a));
    const CONCURRENCY = 10;

    for (let i = 0; i < assetList.length; i += CONCURRENCY) {
      const batch = assetList.slice(i, i + CONCURRENCY);
      const results = await Promise.all(
        batch.map(async (asset: any) => {
          try {
            const response = await fetch(asset.url);
            if (!response.ok) {
              return { asset, ok: false as const, reason: `HTTP ${response.status}` };
            }
            const arrayBuffer = await response.arrayBuffer();
            const buffer = Buffer.from(arrayBuffer);
            const sha256 = sha256Buffer(buffer);
            const mimeType = response.headers.get('content-type')?.split(';')[0] ?? asset.mimeType ?? null;
            const ext = extensionFromUrl(asset.url) ?? extensionFromMime(mimeType) ?? 'bin';
            const role = safeFilePart(asset.role ?? 'misc');
            const path = `assets/${role}/${sha256}.${ext}`;

            return {
              asset,
              ok: true as const,
              buffer,
              sha256,
              mimeType,
              ext,
              role,
              path,
              size: buffer.byteLength,
            };
          } catch (error) {
            return {
              asset,
              ok: false as const,
              reason: error instanceof Error ? error.message : String(error),
            };
          }
        }),
      );

      for (const result of results) {
        const r = result;
        if (!r.ok) {
          failedAssets.push({ url: r.asset.url, reason: r.reason });
          continue;
        }

        const dedupPath = assetPathBySha.get(r.sha256) ?? r.path;
        if (!assetPathBySha.has(r.sha256)) {
          zip.addFile(dedupPath, r.buffer);
          checksums[dedupPath] = r.sha256;
          assetPathBySha.set(r.sha256, dedupPath);
        }

        packagedAssets.push({
          ...r.asset,
          path: dedupPath,
          sha256: r.sha256,
          mimeType: r.mimeType,
          size: r.size,
        });
      }
    }

    // Do not publish a deceptively "successful" offline package. One omitted
    // visual/audio file makes native playback incomplete, so fail generation
    // with enough identity to repair the underlying FileAsset binding.
    if (failedAssets.length > 0) {
      const details = failedAssets
        .slice(0, 10)
        .map((item) => `${item.url || '<unknown>'}: ${item.reason}`)
        .join('; ');
      throw new Error(`Offline package asset collection failed (${failedAssets.length}/${assetList.length}): ${details}`);
    }

    const manifest = {
      ...baseManifest,
      formatVersion: 1,
      contentRoot: 'content',
      generatedAt: new Date().toISOString(),
      assets: packagedAssets,
      failedAssets,
      files: checksums,
    };
    addJson('pack-manifest.json', manifest);
    addJson('checksums.json', checksums);

    const zipBuffer = zip.toBuffer();
    return {
      fileName: `${safeFilePart(baseManifest.packId)}-${baseManifest.version}.zip`,
      checksum: sha256Buffer(zipBuffer),
      manifest,
      buffer: zipBuffer,
      skippedTopics: source.skippedTopics,
    };
  }

  async getPublishedLearningPackage(unitId: string) {
    return (this.prisma as any).learningPackage.findFirst({
      where: {
        sceneId: unitId,
        status: 'published',
        fileAssetId: { not: null },
      },
      include: {
        fileAsset: true,
      },
      orderBy: { version: 'desc' },
    });
  }

  async getPublishedLearningPackageDownload(unitId: string) {
    const pack = await this.getPublishedLearningPackage(unitId);
    if (!pack?.fileAssetId) return null;
    const signed = await this.fileAssets.getPrivateUrlByAssetId(pack.fileAssetId);
    return {
      pack,
      url: signed.url,
      expiresInSeconds: signed.expiresInSeconds,
    };
  }

  async checkLearningPacks(userId: string, installed: Array<{ packId: string; version?: number; source?: string }>) {
    console.log(`[learning-pack/check] checking ${installed.length} installed packs for user ${userId}`)
    const updates: any[] = [];
    for (const pack of installed ?? []) {
      if (!pack?.packId) continue;
      try {
        await this.assertLearningPackAccess(userId, pack.packId, { allowExistingProgress: true });
        const published = await this.getPublishedLearningPackage(pack.packId);
        if (!published) {
          console.log(`[learning-pack/check]   ${pack.packId.slice(-8)}: no published version, skip`)
          continue;
        }

        const latestVersion = published.version;
        const currentVersion = Number(pack.version ?? 0);
        if (pack.source !== 'dynamic' && latestVersion <= currentVersion) {
          console.log(`[learning-pack/check]   ${pack.packId.slice(-8)}: up to date (v${currentVersion})`)
          continue;
        }

        const versionSpan = latestVersion - currentVersion;

        // V2: 检查是否有直接 delta（当前版本 → 最新版本）
        const delta = pack.source !== 'dynamic' && versionSpan > 0 && versionSpan <= 3
          ? await (this.prisma as any).deltaPackage.findUnique({
              where: { packId_fromVersion_toVersion: { packId: published.id, fromVersion: currentVersion, toVersion: latestVersion } },
              include: { fileAsset: { select: { id: true, size: true } } },
            })
          : null;

        // 降级判断
        const manifestSnapshot = published.manifestSnapshot as any;
        const totalFiles = Object.keys(manifestSnapshot?.files ?? {}).length;

        // 如果跨度 <= 3 且有 delta，走增量
        const canDelta = delta && versionSpan <= 3;

        const update: any = {
          packId: pack.packId,
          fromVersion: currentVersion,
          toVersion: latestVersion,
          updateType: canDelta ? 'delta' : 'full',
          title: published.title,
          updatedAt: published.updatedAt?.toISOString(),
        };

        if (canDelta) {
          const signedUrl = await this.fileAssets.getPrivateUrlByAssetId(delta.fileAsset.id);
          update.deltaSize = delta.fileAsset.size;
          update.deltaSizeHuman = `${(delta.fileAsset.size / 1024 / 1024).toFixed(1)} MB`;
          update.deltaDownloadUrl = signedUrl.url;
          update.deltaChecksum = delta.deltaChecksum;
          update.savingPercent = totalFiles > 0
            ? Math.round((1 - (delta.addedCount + delta.modifiedCount) / totalFiles) * 100)
            : 0;
          console.log(`[learning-pack/check]   ${pack.packId.slice(-8)}: DELTA available v${currentVersion}→v${latestVersion}, ${update.deltaSizeHuman}, save ${update.savingPercent}%`)
        } else {
          const signedUrl = await this.fileAssets.getPrivateUrlByAssetId(published.fileAssetId!);
          update.fullDownloadUrl = signedUrl.url;
          update.fullSize = published.zipSize;
          update.fullSizeHuman = published.zipSize
            ? `${(published.zipSize / 1024 / 1024).toFixed(1)} MB`
            : null;
          update.zipChecksum = published.zipChecksum;
          if (versionSpan > 3) update.fallbackReason = 'version_gap_too_large';
          console.log(`[learning-pack/check]   ${pack.packId.slice(-8)}: FULL update v${currentVersion}→v${latestVersion}, span=${versionSpan}${versionSpan > 3 ? ' (fallback: too far)' : ''}`)
        }

        updates.push(update);
      } catch {
        // Ignore packs the user can no longer access or that no longer exist.
      }
    }
    console.log(`[learning-pack/check] result: ${updates.length} updates (${updates.filter(u => u.updateType === 'delta').length} delta)`)
    return { updates };
  }

  /** V2: 获取 delta 包下载信息 */
  async getDeltaPackage(unitId: string, fromVersion: number, toVersion: number) {
    const published = await this.getPublishedLearningPackage(unitId);
    if (!published) return null;

    const delta = await (this.prisma as any).deltaPackage.findUnique({
      where: {
        packId_fromVersion_toVersion: {
          packId: published.id,
          fromVersion,
          toVersion,
        },
      },
      include: { fileAsset: { select: { id: true, size: true } } },
    });
    if (!delta) return null;

    const signedUrl = await this.fileAssets.getPrivateUrlByAssetId(delta.fileAsset.id);
    return {
      url: signedUrl.url,
      checksum: delta.deltaChecksum,
      size: delta.fileAsset.size,
    };
  }

  /**
   * 更新学习单元进度
   */
  async updateUnitProgress(
    userId: string,
    unitId: string,
    data: {
      vocabLearned?: number;
      chunkMastered?: number;
      completedPractice?: boolean;
      completedScript?: boolean;
    },
  ) {
    const scene = await this.prisma.scene.findUnique({
      where: { id: unitId },
      include: {
        _count: { select: { trainingTopics: true, storyEpisodes: true, sceneVocabularies: true, sceneChunks: true } },
        trainingTopics: {
          select: {
            _count: { select: { topicVocabs: true, activeChunks: true } },
          },
        },
      },
    });
    if (!scene) return null;

    const updateData: any = {};
    if (data.vocabLearned !== undefined) updateData.vocabLearned = data.vocabLearned;
    if (data.chunkMastered !== undefined) updateData.chunkMastered = data.chunkMastered;
    if (data.completedPractice) updateData.completedPracticeCount = { increment: 1 };
    if (data.completedScript) updateData.completedScriptCount = { increment: 1 };

    // Compute vocab/chunk totals from topics
    let totalVocab = scene.contentMode === 'novel' ? scene._count.sceneVocabularies : 0;
    let totalChunks = scene.contentMode === 'novel' ? scene._count.sceneChunks : 0;
    for (const t of scene.trainingTopics) {
      totalVocab += (t as any)._count?.topicVocabs ?? 0;
      totalChunks += (t as any)._count?.activeChunks ?? 0;
    }
    totalVocab = totalVocab || 1;
    totalChunks = totalChunks || 1;
    const totalPractices = scene._count.trainingTopics || 1;
    const totalScripts = scene._count.storyEpisodes || 1;

    const finalVocab = data.vocabLearned ?? (await this.getCurrentVocabLearned(userId, unitId));
    const finalChunk = data.chunkMastered ?? (await this.getCurrentChunkMastered(userId, unitId));

    const progressRecord = await this.prisma.userSceneProgress.upsert({
      where: { userId_sceneId: { userId, sceneId: unitId } },
      create: {
        userId,
        sceneId: unitId,
        ...updateData,
        readiness: Math.round((finalVocab / totalVocab) * 30 + (finalChunk / totalChunks) * 30),
        mastery: Math.round(
          (finalVocab / totalVocab) * 25 +
          (finalChunk / totalChunks) * 25 +
          ((data.completedPractice ? 1 : 0) / totalPractices) * 25 +
          ((data.completedScript ? 1 : 0) / totalScripts) * 25
        ),
      },
      update: {
        ...updateData,
        readiness: Math.round((finalVocab / totalVocab) * 30 + (finalChunk / totalChunks) * 30),
        mastery: Math.round(
          (finalVocab / totalVocab) * 25 +
          (finalChunk / totalChunks) * 25 +
          (1 / totalPractices) * 25 +
          (1 / totalScripts) * 25
        ),
      },
    });

    return progressRecord;
  }

  /**
   * 开始学习一个单元——创建进度记录（如果不存在），将其设为当前学习。
   * 与学习计划「进行中」一致：非剧情包、统一完成状态为 in_progress 的最多 MAX_CONCURRENT_UNITS 个。
   */
  private readonly MAX_CONCURRENT_UNITS = 3;

  private isStoryLearningPack(scene: { packageType?: string | null; contentMode?: string | null }) {
    return scene.packageType === 'story' || scene.contentMode === 'story';
  }

  private isNqtrLearningPack(scene: { packageType?: string | null; contentMode?: string | null }) {
    return scene.packageType === 'nqtr' || scene.contentMode === 'nqtr';
  }

  /** 剧本线：轻量剧情包 + NQTR，都不占用「同时 3 个学习包」名额。 */
  private isScriptLearningPack(scene: { packageType?: string | null; contentMode?: string | null }) {
    return this.isStoryLearningPack(scene) || this.isNqtrLearningPack(scene);
  }

  private async buildOfflineNqtrBundle(sceneId: string, assets: any[]) {
    const scene = await this.prisma.scene.findUnique({
      where: { id: sceneId },
      select: {
        id: true,
        nqtrMapId: true,
        nqtrTime: true,
        nqtrChrome: true,
        nqtrCast: {
          include: {
            character: {
              select: this.storyCharacterVisualSelect,
            },
          },
        },
      },
    });
    if (!scene) return null;

    const map = scene.nqtrMapId
      ? await this.prisma.gameMap.findUnique({
          where: { id: scene.nqtrMapId },
          select: {
            id: true,
            name: true,
            displayName: true,
            backgroundUrl: true,
            thumbnailUrl: true,
            icon: true,
            width: true,
            height: true,
            editorData: true,
          },
        })
      : null;

    const locations = map
      ? await this.prisma.gameLocation.findMany({
          where: { mapId: map.id },
          orderBy: { sortOrder: 'asc' },
          select: {
            id: true,
            mapId: true,
            name: true,
            displayName: true,
            description: true,
            posX: true,
            posY: true,
            icon: true,
            iconWidth: true,
            iconHeight: true,
            backgroundUrl: true,
            bgmUrl: true,
            ambientUrl: true,
            locationType: true,
            disabled: true,
            hidden: true,
            sortOrder: true,
          },
        })
      : [];

    const locationIds = locations.map((item) => item.id);
    const rooms = locationIds.length
      ? await this.prisma.gameRoom.findMany({
          where: { locationId: { in: locationIds } },
          orderBy: { sortOrder: 'asc' },
          select: {
            id: true,
            locationId: true,
            name: true,
            displayName: true,
            description: true,
            backgroundUrl: true,
            bgmUrl: true,
            ambientUrl: true,
            icon: true,
            roomType: true,
            isEntrance: true,
            disabled: true,
            hidden: true,
            inkScriptId: true,
            sortOrder: true,
          },
        })
      : [];

    const chapters = await this.prisma.nqtrChapter.findMany({
      where: { sceneId },
      orderBy: { sortOrder: 'asc' },
      include: {
        characters: { select: { characterId: true } },
        locations: { select: { locationId: true } },
        activities: {
          include: { roomLinks: { select: { roomId: true } } },
          orderBy: { title: 'asc' },
        },
        commitments: { orderBy: [{ startMinute: 'asc' }, { priority: 'desc' }] },
        quests: {
          include: {
            stages: {
              orderBy: { sortOrder: 'asc' },
              include: { actions: { orderBy: { sortOrder: 'asc' } } },
            },
          },
        },
      },
    });

    this.pushAsset(assets, map?.backgroundUrl, 'background');
    this.pushAsset(assets, map?.thumbnailUrl, 'thumbnail');
    this.pushAsset(assets, map?.icon, 'icon');
    for (const location of locations) {
      this.pushAsset(assets, location.backgroundUrl, 'background');
      this.pushAsset(assets, location.icon, 'icon');
      this.pushAsset(assets, location.bgmUrl, 'bgm');
      this.pushAsset(assets, location.ambientUrl, 'sfx');
    }
    for (const room of rooms) {
      this.pushAsset(assets, room.backgroundUrl, 'background');
      this.pushAsset(assets, room.icon, 'icon');
      this.pushAsset(assets, room.bgmUrl, 'bgm');
      this.pushAsset(assets, room.ambientUrl, 'sfx');
    }

    const inkIds = new Set<string>();
    const characterIds = new Set<string>(scene.nqtrCast.map((item) => item.characterId));
    for (const chapter of chapters) {
      for (const item of chapter.characters) characterIds.add(item.characterId);
      for (const activity of chapter.activities) {
        if (activity.inkScriptId) inkIds.add(activity.inkScriptId);
        this.pushAsset(assets, activity.iconUrl, 'icon');
      }
      for (const commitment of chapter.commitments) {
        if (commitment.characterId) characterIds.add(commitment.characterId);
        if (commitment.inkScriptId) inkIds.add(commitment.inkScriptId);
        this.pushAsset(assets, commitment.imageUrl, 'sprite');
        const slotImages = commitment.slotImages && typeof commitment.slotImages === 'object'
          ? Object.values(commitment.slotImages as Record<string, unknown>)
          : [];
        for (const url of slotImages) {
          if (typeof url === 'string') this.pushAsset(assets, url, 'sprite');
        }
      }
      for (const quest of chapter.quests) {
        this.pushAsset(assets, quest.imageUrl, 'thumbnail');
      }
    }
    for (const room of rooms) {
      if (room.inkScriptId) inkIds.add(room.inkScriptId);
    }

    const inkScripts = inkIds.size
      ? await this.prisma.inkScript.findMany({
          where: { id: { in: [...inkIds] } },
          select: {
            id: true,
            key: true,
            title: true,
            inkJson: true,
            inkSource: true,
            assetMap: true,
            version: true,
            characterId: true,
          },
        })
      : [];
    for (const script of inkScripts) {
      if (script.characterId) characterIds.add(script.characterId);
      script.assetMap = await this.collectInkAssetMapAssets(script, assets);
    }
    const inkById = Object.fromEntries(inkScripts.map((script) => [script.id, script]));

    // 出演名单 + 章节/日程/对白引用到的角色，头像/立绘/音色一并进离线包。
    const castCharacters = scene.nqtrCast.map((item) => item.character);
    const referencedCharacters = characterIds.size
      ? await this.prisma.gameCharacter.findMany({
          where: { id: { in: [...characterIds] } },
          select: this.storyCharacterVisualSelect,
        })
      : [];
    const inkCastCharacters = await this.findStoryCastCharacters(inkScripts);
    const characters = this.mergeCharactersById(castCharacters, referencedCharacters, inkCastCharacters);
    this.pushCharacterVisualAssets(assets, characters);

    const chrome = scene.nqtrChrome && typeof scene.nqtrChrome === 'object' ? scene.nqtrChrome as Record<string, any> : {};
    this.pushAsset(assets, chrome.hotspotIcon, 'icon');
    this.pushAsset(assets, chrome.activityIcon, 'icon');
    this.pushAsset(assets, chrome.talkIcon, 'icon');
    this.pushAsset(assets, chrome.statusBadgeIcon, 'icon');
    this.pushAsset(assets, chrome.pinLabelIcon, 'icon');
    const commands = chrome.commands && typeof chrome.commands === 'object' ? chrome.commands : {};
    for (const command of Object.values(commands) as Array<{ icon?: string }>) {
      if (typeof command?.icon === 'string') this.pushAsset(assets, command.icon, 'icon');
    }
    this.pushExplorationEditorAssets(assets, map?.editorData);

    return {
      time: scene.nqtrTime ?? null,
      chrome: scene.nqtrChrome ?? null,
      map,
      locations,
      rooms,
      characters,
      chapters: chapters.map((chapter) => ({
        id: chapter.id,
        title: chapter.title,
        summary: chapter.summary,
        teachingMarkdown: chapter.teachingMarkdown ?? null,
        hasTeachingDocument: Boolean(chapter.teachingMarkdown?.trim()),
        sortOrder: chapter.sortOrder,
        characterIds: chapter.characters.map((item) => item.characterId),
        locationIds: chapter.locations.map((item) => item.locationId),
        activities: chapter.activities,
        commitments: chapter.commitments,
        quests: chapter.quests,
      })),
      inkScripts: inkById,
    };
  }

  async startUnit(userId: string, unitId: string) {
    await this.assertLearningPackAccess(userId, unitId, { allowExistingProgress: true });
    const scene = await this.prisma.scene.findUnique({
      where: { id: unitId },
      select: { id: true, contentMode: true, packageType: true },
    });
    if (!scene) return null;

    // 检查该单元是否已有进度（已学过的允许继续）
    const existing = await this.prisma.userSceneProgress.findUnique({
      where: { userId_sceneId: { userId, sceneId: unitId } },
    });

    if (!existing && !this.isScriptLearningPack(scene)) {
      const currentUnits = await this.getMyLearningUnits(userId);
      const existingCount = currentUnits.filter((unit) =>
        !this.isScriptLearningPack(unit) && unit.status === 'in_progress').length;
      if (existingCount >= this.MAX_CONCURRENT_UNITS) {
        throw new ConflictException({
          code: 'LEARNING_UNIT_LIMIT_REACHED',
          message: `最多同时学习 ${this.MAX_CONCURRENT_UNITS} 个单元，请先完成当前单元`,
        });
      }
    }

    const record = await this.prisma.userSceneProgress.upsert({
      where: { userId_sceneId: { userId, sceneId: unitId } },
      create: {
        userId,
        sceneId: unitId,
        vocabLearned: 0,
        chunkMastered: 0,
        completedPracticeCount: 0,
        completedScriptCount: 0,
        readiness: 0,
        mastery: 0,
      },
      update: {},
    });

    if (!existing) {
      const completedPracticeCount = await (this.prisma as any).userWarmupItemProgress.count({
        where: {
          userId,
          packId: unitId,
          bestScoreRank: { gte: 2 },
        },
      });
      const restored = completedPracticeCount > 0
        ? await this.prisma.userSceneProgress.update({
            where: { userId_sceneId: { userId, sceneId: unitId } },
            data: { completedPracticeCount },
          })
        : record;

      this.operationLog.record({
        userId,
        action: 'learning.unit_start',
        summary: '开始学习单元',
        targetType: 'learning_unit',
        targetId: unitId,
      });
      return restored;
    }

    return record;
  }

  /** 仅供没有任何可追踪任务的资料型学习包使用。 */
  async completeUnitManually(userId: string, unitId: string) {
    await this.assertLearningPackAccess(userId, unitId, { allowExistingProgress: true });
    // Eligibility is determined by the installed package on the mobile client.
    // Do not inspect the mutable Scene here: unpublished editor changes must
    // never invalidate an offline package the user has already downloaded.
    const record = await this.prisma.userSceneProgress.upsert({
      where: { userId_sceneId: { userId, sceneId: unitId } },
      create: { userId, sceneId: unitId, readiness: 100, mastery: 100 },
      update: { readiness: 100, mastery: 100 },
    });
    this.operationLog.record({
      userId,
      action: 'learning.unit_complete',
      summary: '完成学习单元',
      targetType: 'learning_unit',
      targetId: unitId,
    });
    return record;
  }

  /**
   * 退出学习——只取消该包报名。
   *
   * 云端题目进度、答题记录和今日 run 全部保留，重新加入并下载后可恢复。
   * 退出后今日任务不再排这个包，靠未报名且未安装过滤，不靠删除云端记录。
   * 真正清空练习进度只发生在 restartUnit。
   */
  async quitUnit(userId: string, unitId: string) {
    await this.prisma.userSceneProgress.deleteMany({
      where: { userId, sceneId: unitId },
    });
    this.operationLog.record({
      userId,
      action: 'learning.unit_quit',
      summary: '退出学习单元',
      targetType: 'learning_unit',
      targetId: unitId,
    });
    return { success: true };
  }

  /**
   * 重新学习——清空该学习包的学习/练习/复习进度，回到未完成状态。
   * 与 quitUnit 不同：保留学习关系并重建初始进度记录，而不是删除。
   */
  async restartUnit(userId: string, unitId: string) {
    await this.assertLearningPackAccess(userId, unitId, { allowExistingProgress: true });
    const scene = await this.prisma.scene.findUnique({
      where: { id: unitId },
      select: { id: true },
    });
    if (!scene) throw new NotFoundException('学习包不存在');

    // 清空该学习包的所有进度，避免旧 SRS 到期题 / 旧 run 残留
    await this.prisma.userSceneProgress.deleteMany({ where: { userId, sceneId: unitId } });
    await (this.prisma as any).userWarmupItemProgress.deleteMany({ where: { userId, packId: unitId } });
    await (this.prisma as any).userDailyPracticeAttempt.deleteMany({ where: { userId, packId: unitId } });
    await (this.prisma as any).userDailyPracticeRun.deleteMany({ where: { userId, packIds: { has: unitId } } });

    // 重建初始进度，回到「未完成」
    const record = await this.prisma.userSceneProgress.create({
      data: {
        userId,
        sceneId: unitId,
        vocabLearned: 0,
        chunkMastered: 0,
        completedPracticeCount: 0,
        completedScriptCount: 0,
        readiness: 0,
        mastery: 0,
      },
    });

    this.operationLog.record({
      userId,
      action: 'learning.unit_restart',
      summary: '重新学习单元',
      targetType: 'learning_unit',
      targetId: unitId,
    });

    return record;
  }

  private async getCurrentVocabLearned(userId: string, sceneId: string): Promise<number> {
    const progress = await this.prisma.userSceneProgress.findUnique({
      where: { userId_sceneId: { userId, sceneId } },
    });
    return progress?.vocabLearned ?? 0;
  }

  private async getCurrentChunkMastered(userId: string, sceneId: string): Promise<number> {
    const progress = await this.prisma.userSceneProgress.findUnique({
      where: { userId_sceneId: { userId, sceneId } },
    });
    return progress?.chunkMastered ?? 0;
  }
}
