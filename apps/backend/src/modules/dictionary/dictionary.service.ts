import { createHash } from 'crypto';
import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../common/prisma/prisma.service';
import { DictionaryPipelineService } from './dictionary-pipeline.service';
import { DictionaryClusteringService } from './dictionary-clustering.service';
import type { CleanedExample, CleanedPronunciation, CleanedSense, SenseCluster } from './dictionary.types';
import type { PronunciationAuditFilter, PronunciationProvider, PronunciationScope } from './dto/pronunciation-audit.dto';
import { isCanonicalBroadIpa, isStandardBroadIpa, normalizeBroadIpa } from './dictionary-ipa.util';
import { DictionaryAudioService } from './dictionary-audio.service';
import {
  isManagedPronunciationAudioUrl,
  stripUnmanagedPronunciationAudio,
} from './dictionary-audio-url.util';
import { FileAssetsService } from '../file-assets/file-assets.service';
import { TtsService } from '../tts/tts.service';

const PRONUNCIATION_AUDIT_PAGE_SIZE = 100;

function isStandardIpa(value?: string): boolean {
  return isStandardBroadIpa(value);
}

@Injectable()
export class DictionaryService {
  private readonly logger = new Logger(DictionaryService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly pipeline: DictionaryPipelineService,
    private readonly clustering: DictionaryClusteringService,
    private readonly dictionaryAudio: DictionaryAudioService,
    private readonly tts: TtsService,
    private readonly fileAssets: FileAssetsService,
  ) {}

  /** Example / phrase audio via AI Models active TTS (e.g. MiniMax). Pronunciation stays on ENTTS. */
  private async synthesizeExampleAudio(params: {
    text: string;
    type: 'uk' | 'us';
    gender: 'female' | 'male';
    bizType: string;
    bizId: string;
  }) {
    const result = await this.tts.synthesizeActiveAsset({
      text: params.text,
      bizType: params.bizType,
      bizId: params.bizId,
      accent: params.type,
      gender: params.gender,
      voiceSeed: params.bizId,
    });
    this.logger.debug(
      `Example TTS via ${result.provider}/${result.model} voice=${result.voiceId ?? 'default'}`,
    );
    return this.fileAssets.getAssetReference(result.assetId);
  }

  // ════════════════════════════════════════════════════════════
  // Public: Lookup a word (cache → pipeline → store → return)
  // ════════════════════════════════════════════════════════════

  async lookupWord(word: string) {
    const key = word.toLowerCase().trim();
    if (!key) return null;

    // Check cache
    const cached = await this.prisma.dictionaryEntry.findUnique({ where: { word: key } });
    if (cached) {
      this.logger.debug(`Dictionary cache HIT: "${key}"`);
      return {
        word: cached.word,
        language: cached.language,
        sourceUrl: cached.sourceUrl,
        pronunciations: cached.pronunciations,
        senseClusters: cached.senseClusters,
        senses: cached.senses,
        entrySynonyms: cached.entrySynonyms,
        wordForms: cached.wordForms,
        aiReviewed: cached.aiReviewed,
      };
    }

    // Run full pipeline
    return this.runFullPipeline(key);
  }

  // ════════════════════════════════════════════════════════════
  // Full Pipeline Orchestrator
  // ════════════════════════════════════════════════════════════

  async runFullPipeline(word: string, onUsage?: (usage: any) => void) {
    const key = word.toLowerCase().trim();
    this.logger.log(`Starting pipeline for "${key}"`);

    // ── Stage 0: Fetch；404 才走 AI 生成，网络失败直接抛出以免误判未收录 ──
    let raw = await this.pipeline.fetchRawEntry(key);
    let generatedByAi = false;
    if (!raw) {
      this.logger.warn(`Word "${key}" not found in FreeDictionaryAPI, generating with AI`);
      raw = await this.pipeline.generateRawEntryWithAi(key, onUsage);
      generatedByAi = Boolean(raw);
    }
    if (!raw) {
      this.logger.warn(`Word "${key}" could not be built from FreeDictionaryAPI or AI`);
      return null;
    }

    const sourceUrl = generatedByAi ? '' : (raw.source?.url ?? '');

    // ── Extract entry-level meta ──
    const { entrySynonyms, wordForms } = this.pipeline.extractEntryMeta(raw);

    // ── Stage 1: Rule Filter ──
    const buckets = this.pipeline.ruleFilter(raw);

    // ── Stage 2: Pronunciation（只落 IPA；外链音频一律不入库）──
    let pronunciations = this.pipeline
      .normalizePronunciations(raw)
      .map((item) => stripUnmanagedPronunciationAudio(item));
    if (generatedByAi) {
      pronunciations = pronunciations.map((item) => ({
        ...item,
        source: 'AI generated',
        needsReview: true,
      }));
      const missingTypes = (['uk', 'us'] as const).filter((type) => !pronunciations.some((item) => item.type === type && item.ipa));
      if (missingTypes.length) {
        try {
          const generatedPronunciations = await this.pipeline.fetchPronunciationsFromProvider(key, 'ai_verify');
          for (const item of generatedPronunciations) {
            if (missingTypes.includes(item.type) && item.ipa && !pronunciations.some((existing) => existing.type === item.type)) {
              pronunciations.push(stripUnmanagedPronunciationAudio(item));
            }
          }
        } catch (err: any) {
          this.logger.warn(`AI pronunciation fallback failed for "${key}": ${err.message}`);
        }
      }
    }

    // ── Stage 3: Example Cleaning ──
    this.pipeline.cleanExamples(buckets, generatedByAi ? 'ai_generated' : 'wiktionary');

    // ── Stage 4: Embedding ──
    const embeddingMap = await this.clustering.generateEmbeddings(buckets);

    // ── Stage 5: Clustering ──
    const rawClusters = this.clustering.clusterSenses(buckets, embeddingMap);

    // ── Stage 6: Refine ──
    const refinedClusters = this.clustering.refineClusters(rawClusters, buckets, embeddingMap);

    // ── Stage 7: Label & Rank ──
    let clusters = this.clustering.labelAndRank(refinedClusters, buckets, embeddingMap);

    // ── Stage 8: Translate ──
    await this.pipeline.translateToChinese(clusters, onUsage);

    // ── Stage 9: AI Review ──
    const reviewResult = await this.pipeline.aiReview(clusters, sourceUrl, onUsage);
    clusters = reviewResult.clusters;

    // Flatten senses from clusters for the `senses` column
    const allSenses = clusters.flatMap((c) => c.senses);

    // 重跑管线时保留已有托管 ENTTS，避免无谓重生
    const existing = await this.prisma.dictionaryEntry.findUnique({
      where: { word: key },
      select: { pronunciations: true },
    });
    const existingPronunciations = Array.isArray(existing?.pronunciations)
      ? existing!.pronunciations as unknown as CleanedPronunciation[]
      : [];
    const existingManagedByType = new Map<'uk' | 'us', string>();
    for (const type of ['uk', 'us'] as const) {
      const variants = existingPronunciations.filter((item) => item.type === type);
      const selected = variants.find((item) => item.isPreferred) ?? variants[0];
      if (selected?.audioUrl && isManagedPronunciationAudioUrl(selected.audioUrl)) {
        existingManagedByType.set(type, selected.audioUrl);
      }
    }
    const pronunciationsToStore = pronunciations.map((item) => {
      const managed = existingManagedByType.get(item.type);
      return managed ? { ...item, audioUrl: managed } : item;
    });

    // ── Store（IPA + 已有托管音频；缺口由下方 ENTTS 补齐）──
    await this.prisma.dictionaryEntry.upsert({
      where: { word: key },
      create: {
        word: key,
        language: 'en',
        sourceUrl,
        pronunciations: pronunciationsToStore as any,
        senseClusters: clusters as any,
        senses: allSenses as any,
        entrySynonyms: entrySynonyms as any,
        wordForms: wordForms as any,
        rawEntry: raw as any,
        pipelineVersion: generatedByAi ? 'ai-1.0' : '1.0',
        aiReviewed: true,
        aiReviewMeta: reviewResult.meta as any,
      },
      update: {
        sourceUrl,
        pronunciations: pronunciationsToStore as any,
        senseClusters: clusters as any,
        senses: allSenses as any,
        entrySynonyms: entrySynonyms as any,
        wordForms: wordForms as any,
        rawEntry: raw as any,
        pipelineVersion: generatedByAi ? 'ai-1.0' : '1.0',
        aiReviewed: true,
        aiReviewMeta: reviewResult.meta as any,
        updatedAt: new Date(),
      },
    });

    // 根源生成：preferred us/uk 有 IPA 且无托管音频 → 大模型管理 ENTTS
    await this.ensurePreferredEnttsAudio(key);

    this.logger.log(
      `Pipeline complete for "${key}": ${clusters.length} clusters, ${allSenses.length} senses`,
    );

    return this.getPublicEntry(key);
  }

  // ════════════════════════════════════════════════════════════
  // Admin: List dictionary entries with pagination
  // ════════════════════════════════════════════════════════════

  async list(params?: {
    search?: string;
    page?: number;
    pageSize?: number;
    sceneId?: string;
    topicId?: string;
    corpus?: 'in' | 'missing';
  }) {
    const { search, page = 1, pageSize = 20, sceneId, topicId, corpus } = params ?? {};
    const andFilters: Array<Record<string, unknown>> = [];
    if (search) {
      andFilters.push({ word: { contains: search.toLowerCase().trim(), mode: 'insensitive' } });
    }
    const scopedToPackage = Boolean(sceneId?.trim() || topicId?.trim());
    if (scopedToPackage || corpus) {
      const vocabularyWords = await this.vocabularyWordSet({
        sceneId: sceneId?.trim() || undefined,
        topicId: topicId?.trim() || undefined,
      });
      if (scopedToPackage || corpus === 'in') {
        andFilters.push({ word: { in: vocabularyWords.length ? vocabularyWords : ['__none__'] } });
      } else if (corpus === 'missing') {
        andFilters.push({ word: { notIn: vocabularyWords } });
      }
    }
    const where = andFilters.length ? { AND: andFilters } : {};
    const [items, total] = await Promise.all([
      this.prisma.dictionaryEntry.findMany({
        where,
        select: {
          word: true, language: true, sourceUrl: true, pronunciations: true,
          senseClusters: true, senses: true, entrySynonyms: true, wordForms: true,
          aiReviewed: true, aiReviewMeta: true,
          pipelineVersion: true, createdAt: true, updatedAt: true,
        },
        skip: (page - 1) * pageSize,
        take: pageSize,
        orderBy: { word: 'asc' },
      }),
      this.prisma.dictionaryEntry.count({ where }),
    ]);
    const inVocabulary = scopedToPackage
      ? new Set(items.map((item) => item.word.trim().toLowerCase()))
      : new Set(await this.vocabularyWordSet());
    return {
      items: items.map((item) => ({
        ...item,
        inVocabulary: inVocabulary.has(item.word.trim().toLowerCase()),
      })),
      total,
      page,
      pageSize,
      totalPages: Math.ceil(total / pageSize),
    };
  }

  private async vocabularyWordSet(params?: { sceneId?: string; topicId?: string }) {
    const rows = await this.prisma.vocabulary.findMany({
      where: params?.topicId || params?.sceneId
        ? {
          topicVocabs: {
            some: {
              ...(params.topicId ? { topicId: params.topicId } : {}),
              ...(params.sceneId ? { topic: { sceneId: params.sceneId } } : {}),
            },
          },
        }
        : undefined,
      select: { word: true },
    });
    return [...new Set(rows.map((row) => row.word.trim().toLowerCase()).filter(Boolean))];
  }

  async pronunciationAudit(params?: { search?: string; page?: number; filter?: PronunciationAuditFilter }) {
    const { search, page = 1, filter = 'all' } = params ?? {};
    const safePage = Math.max(1, page);
    const where = search
      ? { word: { contains: search.toLowerCase().trim(), mode: 'insensitive' as const } }
      : {};

    if (filter !== 'all') {
      const entries = await this.prisma.dictionaryEntry.findMany({
        where,
        select: { word: true, sourceUrl: true, pronunciations: true },
        orderBy: { word: 'asc' },
      });
      const filteredItems = entries
        .map((entry) => this.toPronunciationAuditItem(entry))
        .filter((item) => {
          if (filter === 'missing') return item.status === 'missing';
          if (filter === 'unreviewed') {
            return [item.uk, item.us].some((accent) => (
              accent.source === 'FreeDictionaryAPI / Wiktionary'
              && accent.aiConfidence === null
            ));
          }
          if (filter === 'invalid') {
            // Keep this filter aligned with the red attention icon in the UI.
            // Besides malformed or missing IPA, attention also covers generated
            // pronunciations awaiting review and legacy data without a preferred
            // pronunciation.
            return item.status !== 'passed';
          }
          return [item.uk, item.us].some((accent) => (
            accent.ipa !== null
            && (accent.normalizedIpa === null || accent.ipa !== accent.normalizedIpa)
          ));
        });
      const total = filteredItems.length;
      const items = filteredItems.slice(
        (safePage - 1) * PRONUNCIATION_AUDIT_PAGE_SIZE,
        safePage * PRONUNCIATION_AUDIT_PAGE_SIZE,
      );
      return {
        items,
        total,
        page: safePage,
        pageSize: PRONUNCIATION_AUDIT_PAGE_SIZE,
        totalPages: Math.ceil(total / PRONUNCIATION_AUDIT_PAGE_SIZE),
        pageStats: {
          passed: items.filter((item) => item.status === 'passed').length,
          attention: items.filter((item) => item.status === 'attention').length,
          missing: items.filter((item) => item.status === 'missing').length,
          withAudio: items.filter((item) => item.uk.hasAudio && item.us.hasAudio).length,
        },
      };
    }

    const [entries, total] = await Promise.all([
      this.prisma.dictionaryEntry.findMany({
        where,
        select: { word: true, sourceUrl: true, pronunciations: true },
        skip: (safePage - 1) * PRONUNCIATION_AUDIT_PAGE_SIZE,
        take: PRONUNCIATION_AUDIT_PAGE_SIZE,
        orderBy: { word: 'asc' },
      }),
      this.prisma.dictionaryEntry.count({ where }),
    ]);
    const items = entries.map((entry) => this.toPronunciationAuditItem(entry));
    return {
      items,
      total,
      page: safePage,
      pageSize: PRONUNCIATION_AUDIT_PAGE_SIZE,
      totalPages: Math.ceil(total / PRONUNCIATION_AUDIT_PAGE_SIZE),
      pageStats: {
        passed: items.filter((item) => item.status === 'passed').length,
        attention: items.filter((item) => item.status === 'attention').length,
        missing: items.filter((item) => item.status === 'missing').length,
        withAudio: items.filter((item) => item.uk.hasAudio && item.us.hasAudio).length,
      },
    };
  }

  async normalizeNoncanonicalPronunciations() {
    const entries = await this.prisma.dictionaryEntry.findMany({
      select: { word: true, pronunciations: true },
      orderBy: { word: 'asc' },
    });
    const pending = entries.flatMap((entry) => {
      const pronunciations = Array.isArray(entry.pronunciations)
        ? entry.pronunciations as unknown as CleanedPronunciation[]
        : [];
      let pronunciationsUpdated = 0;
      let pronunciationsRemoved = 0;
      const normalizedCandidates = pronunciations.map((item) => {
        const ipa = normalizeBroadIpa(item.ipa);
        if (!ipa || ipa === item.ipa) return item;
        pronunciationsUpdated += 1;
        return { ...item, ipa };
      });
      const typesWithValidPronunciation = new Set(
        normalizedCandidates
          .filter((item) => isStandardIpa(item.ipa))
          .map((item) => item.type),
      );
      const normalized = normalizedCandidates.filter((item) => {
        const remove = typesWithValidPronunciation.has(item.type) && !isStandardIpa(item.ipa);
        if (remove) pronunciationsRemoved += 1;
        return !remove;
      });
      return pronunciationsUpdated > 0 || pronunciationsRemoved > 0
        ? [{
          word: entry.word,
          pronunciations: normalized,
          pronunciationsUpdated,
          pronunciationsRemoved,
        }]
        : [];
    });

    for (let offset = 0; offset < pending.length; offset += 50) {
      const batch = pending.slice(offset, offset + 50);
      await Promise.all(batch.map((entry) => this.prisma.dictionaryEntry.update({
        where: { word: entry.word },
        data: { pronunciations: entry.pronunciations as any },
      })));
    }

    return {
      scanned: entries.length,
      wordsUpdated: pending.length,
      pronunciationsUpdated: pending.reduce((total, entry) => total + entry.pronunciationsUpdated, 0),
      pronunciationsRemoved: pending.reduce((total, entry) => total + entry.pronunciationsRemoved, 0),
    };
  }

  async lockHighConfidencePronunciations(words: string[]) {
    const normalizedWords = [...new Set(words.map((word) => word.toLowerCase().trim()).filter(Boolean))];
    const entries = await this.prisma.dictionaryEntry.findMany({
      where: { word: { in: normalizedWords } },
      select: { word: true, pronunciations: true },
      orderBy: { word: 'asc' },
    });

    const eligible = entries.filter((entry) => {
      const pronunciations = Array.isArray(entry.pronunciations)
        ? entry.pronunciations as unknown as CleanedPronunciation[]
        : [];
      return (['uk', 'us'] as const).every((type) => {
        const variants = pronunciations.filter((item) => item?.type === type);
        const selected = variants.find((item) => item.isPreferred);
        return !!selected
          && Number(selected.aiConfidence) >= 0.9
          && isCanonicalBroadIpa(selected.ipa)
          && variants.every((item) => isStandardBroadIpa(item.ipa));
      });
    });
    const pending = eligible.filter((entry) => {
      const pronunciations = Array.isArray(entry.pronunciations)
        ? entry.pronunciations as unknown as CleanedPronunciation[]
        : [];
      return !pronunciations.some((item) => item?.locked);
    });

    for (let offset = 0; offset < pending.length; offset += 50) {
      const batch = pending.slice(offset, offset + 50);
      await Promise.all(batch.map((entry) => {
        const pronunciations = entry.pronunciations as unknown as CleanedPronunciation[];
        return this.prisma.dictionaryEntry.update({
          where: { word: entry.word },
          data: { pronunciations: pronunciations.map((item) => ({ ...item, locked: true })) as any },
        });
      }));
    }

    return {
      scanned: entries.length,
      eligible: eligible.length,
      locked: pending.length,
      alreadyLocked: eligible.length - pending.length,
    };
  }

  async refreshPronunciation(
    word: string,
    provider: PronunciationProvider,
    scope: PronunciationScope = 'all',
    options?: { surfaceProviderRateLimit?: boolean },
  ) {
    const key = word.toLowerCase().trim();
    const exists = await this.prisma.dictionaryEntry.findUnique({
      where: { word: key },
      select: { word: true, pronunciations: true },
    });
    if (!exists) throw new NotFoundException(`Word "${key}" not found`);

    const fetchedPronunciations = await this.pipeline.fetchPronunciationsFromProvider(key, provider, scope, options);
    const pronunciations = (scope === 'all'
      ? fetchedPronunciations
      : fetchedPronunciations.filter((item) => item.type === scope)
    ).map((item) => stripUnmanagedPronunciationAudio(item));
    if (pronunciations.length === 0) {
      const scopeLabel = scope === 'all' ? 'UK 或 US' : scope.toUpperCase();
      throw new BadRequestException(`${provider} 没有返回可确认的 ${scopeLabel} 标准 IPA 数据`);
    }

    const refreshedTypes = new Set(pronunciations.map((item) => item.type));
    // Fetching remote providers can take a few seconds. Re-read immediately before
    // saving so a lock set while the request was in flight is never overwritten.
    const latest = await this.prisma.dictionaryEntry.findUnique({
      where: { word: key },
      select: { pronunciations: true },
    });
    const existingPronunciations = Array.isArray(latest?.pronunciations)
      ? latest.pronunciations as unknown as CleanedPronunciation[]
      : [];
    const isLocked = existingPronunciations.some((item) => item?.locked);
    const existingManagedAudioByType = new Map<CleanedPronunciation['type'], string>();
    for (const type of refreshedTypes) {
      const variants = existingPronunciations.filter((item) => item.type === type);
      const selected = variants.find((item) => item.isPreferred) ?? variants[0];
      if (selected?.audioUrl && isManagedPronunciationAudioUrl(selected.audioUrl)) {
        existingManagedAudioByType.set(type, selected.audioUrl);
      }
    }
    const mergedPronunciations = [
      ...existingPronunciations
        .filter((item) => !refreshedTypes.has(item.type))
        .map((item) => stripUnmanagedPronunciationAudio(item)),
      ...pronunciations.map((item) => {
        const managed = existingManagedAudioByType.get(item.type);
        const withPreservedAudio = managed
          ? { ...item, audioUrl: managed }
          : stripUnmanagedPronunciationAudio(item);
        return isLocked ? { ...withPreservedAudio, locked: true } : withPreservedAudio;
      }),
    ];

    const updated = await this.prisma.dictionaryEntry.update({
      where: { word: key },
      data: { pronunciations: mergedPronunciations as any },
      select: { word: true, sourceUrl: true, pronunciations: true },
    });
    return this.toPronunciationAuditItem(updated);
  }

  async setPronunciationLocked(word: string, locked: boolean) {
    const key = word.toLowerCase().trim();
    const exists = await this.prisma.dictionaryEntry.findUnique({
      where: { word: key },
      select: { word: true, sourceUrl: true, pronunciations: true },
    });
    if (!exists) throw new NotFoundException(`Word "${key}" not found`);
    const pronunciations = Array.isArray(exists.pronunciations)
      ? exists.pronunciations as unknown as CleanedPronunciation[]
      : [];
    const updated = await this.prisma.dictionaryEntry.update({
      where: { word: key },
      data: { pronunciations: pronunciations.map((item) => ({ ...item, locked })) as any },
      select: { word: true, sourceUrl: true, pronunciations: true },
    });
    return this.toPronunciationAuditItem(updated);
  }

  async isPronunciationLocked(word: string) {
    const entry = await this.prisma.dictionaryEntry.findUnique({
      where: { word: word.toLowerCase().trim() },
      select: { pronunciations: true },
    });
    return Array.isArray(entry?.pronunciations)
      && (entry.pronunciations as unknown as CleanedPronunciation[]).some((item) => item?.locked);
  }

  async getPronunciationBatchRefreshPlan(word: string): Promise<{
    locked: boolean;
    refreshScopes: Array<'uk' | 'us'>;
    skippedScopes: Array<'uk' | 'us'>;
  }> {
    const entry = await this.prisma.dictionaryEntry.findUnique({
      where: { word: word.toLowerCase().trim() },
      select: { pronunciations: true },
    });
    const pronunciations = Array.isArray(entry?.pronunciations)
      ? entry.pronunciations as unknown as CleanedPronunciation[]
      : [];
    const locked = pronunciations.some((item) => item?.locked);
    if (locked) return { locked: true, refreshScopes: [], skippedScopes: ['uk', 'us'] };

    const skippedScopes = (['uk', 'us'] as const).filter((type) => {
      const variants = pronunciations.filter((item) => item?.type === type);
      const selected = variants.find((item) => item.isPreferred) ?? variants[0];
      return !!selected?.ipa && Number(selected.aiConfidence) >= 0.9;
    });
    const refreshScopes = (['uk', 'us'] as const).filter((type) => !skippedScopes.includes(type));
    return { locked: false, refreshScopes, skippedScopes };
  }

  async clearPronunciation(word: string, scope: PronunciationScope = 'all') {
    const key = word.toLowerCase().trim();
    const exists = await this.prisma.dictionaryEntry.findUnique({
      where: { word: key },
      select: { word: true, pronunciations: true },
    });
    if (!exists) throw new NotFoundException(`Word "${key}" not found`);

    const existingPronunciations = Array.isArray(exists.pronunciations)
      ? exists.pronunciations as unknown as CleanedPronunciation[]
      : [];
    const pronunciations = scope === 'all'
      ? []
      : existingPronunciations.filter((item) => item.type !== scope);

    const updated = await this.prisma.dictionaryEntry.update({
      where: { word: key },
      data: { pronunciations: pronunciations as any },
      select: { word: true, sourceUrl: true, pronunciations: true },
    });
    return this.toPronunciationAuditItem(updated);
  }

  async generatePronunciationAudio(
    word: string,
    type: 'uk' | 'us',
    gender: 'female' | 'male' = 'female',
  ) {
    const key = word.toLowerCase().trim();
    const exists = await this.prisma.dictionaryEntry.findUnique({
      where: { word: key },
      select: { word: true, sourceUrl: true, pronunciations: true },
    });
    if (!exists) throw new NotFoundException(`Word "${key}" not found`);
    const pronunciations = Array.isArray(exists.pronunciations)
      ? exists.pronunciations as unknown as CleanedPronunciation[]
      : [];
    const variants = pronunciations.filter((item) => item.type === type);
    const selected = variants.find((item) => item.isPreferred) ?? variants[0];
    if (!selected) throw new BadRequestException(`该单词暂无 ${type.toUpperCase()} 音标，无法关联生成音频`);
    // 仅复用托管 asset；外链视为缺口，走大模型管理 ENTTS 覆盖
    if (isManagedPronunciationAudioUrl(selected.audioUrl)) {
      return this.toPronunciationAuditItem(exists);
    }

    const audioUrl = await this.dictionaryAudio.generate(key, type, gender);
    const latest = await this.prisma.dictionaryEntry.findUnique({
      where: { word: key },
      select: { word: true, sourceUrl: true, pronunciations: true },
    });
    if (!latest) throw new NotFoundException(`Word "${key}" not found`);
    const latestPronunciations = Array.isArray(latest.pronunciations)
      ? latest.pronunciations as unknown as CleanedPronunciation[]
      : [];
    const latestVariants = latestPronunciations.filter((item) => item.type === type);
    const latestSelected = latestVariants.find((item) => item.isPreferred) ?? latestVariants[0];
    if (!latestSelected) throw new BadRequestException(`该单词的 ${type.toUpperCase()} 音标已被移除`);
    if (isManagedPronunciationAudioUrl(latestSelected.audioUrl)) {
      return this.toPronunciationAuditItem(latest);
    }

    const updated = await this.prisma.dictionaryEntry.update({
      where: { word: key },
      data: {
        pronunciations: latestPronunciations.map((item) => (
          item === latestSelected ? { ...item, audioUrl } : stripUnmanagedPronunciationAudio(item)
        )) as any,
      },
      select: { word: true, sourceUrl: true, pronunciations: true },
    });
    return this.toPronunciationAuditItem(updated);
  }

  /** Preferred us/uk with IPA and no managed audio → ENTTS via DictionaryAudioService. */
  private async ensurePreferredEnttsAudio(word: string) {
    const key = word.toLowerCase().trim();
    const entry = await this.prisma.dictionaryEntry.findUnique({
      where: { word: key },
      select: { pronunciations: true },
    });
    const pronunciations = Array.isArray(entry?.pronunciations)
      ? entry!.pronunciations as unknown as CleanedPronunciation[]
      : [];

    for (const type of ['us', 'uk'] as const) {
      const variants = pronunciations.filter((item) => item.type === type);
      const selected = variants.find((item) => item.isPreferred) ?? variants[0];
      if (!selected?.ipa?.trim()) continue;
      if (isManagedPronunciationAudioUrl(selected.audioUrl)) continue;
      try {
        await this.generatePronunciationAudio(key, type, 'female');
      } catch (error) {
        this.logger.warn(
          `ENTTS pronunciation failed for "${key}" (${type}): ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }
  }

  /** Authenticated lookup path: ensure pronunciation audio exists and return the managed entry. */
  async ensurePronunciationAudio(
    word: string,
    type: 'uk' | 'us' = 'us',
    gender: 'female' | 'male' = 'female',
  ) {
    const lookedUp = await this.lookupWord(word);
    if (!lookedUp) throw new NotFoundException(`Word "${word}" not found`);
    await this.generatePronunciationAudio(lookedUp.word, type, gender);
    return this.getPublicEntry(lookedUp.word);
  }

  /** Arbitrary insight example text → active TTS asset (no dictionary entry required). */
  async ensurePhraseAudio(
    text: string,
    type: 'uk' | 'us' = 'us',
    gender: 'female' | 'male' = 'female',
  ) {
    const exampleText = text.trim();
    if (!exampleText) throw new BadRequestException('例句英文不能为空');
    const hash = createHash('sha1').update(exampleText.toLowerCase()).digest('hex').slice(0, 16);
    const audioUrl = await this.synthesizeExampleAudio({
      text: exampleText,
      type,
      gender,
      bizType: 'insight_example_audio',
      bizId: `insight-ex:${hash}`,
    });
    return { audioUrl };
  }

  /** Authenticated lookup path: ensure one example sentence has audio on the managed entry. */
  async ensureExampleAudio(
    word: string,
    text: string,
    type: 'uk' | 'us' = 'us',
    gender: 'female' | 'male' = 'female',
  ) {
    const lookedUp = await this.lookupWord(word);
    if (!lookedUp) throw new NotFoundException(`Word "${word}" not found`);
    const key = lookedUp.word;
    const exampleText = text.trim();
    if (!exampleText) throw new BadRequestException('例句英文不能为空');
    const normalized = exampleText.toLowerCase();

    const entry = await this.prisma.dictionaryEntry.findUnique({
      where: { word: key },
      select: { senseClusters: true },
    });
    if (!entry) throw new NotFoundException(`Word "${key}" not found`);

    const clusters = Array.isArray(entry.senseClusters)
      ? structuredClone(entry.senseClusters) as unknown as SenseCluster[]
      : [];

    let matched: CleanedExample | null = null;
    for (const cluster of clusters) {
      for (const sense of cluster.senses ?? []) {
        for (const example of sense.examples ?? []) {
          if ((example.en ?? '').trim().toLowerCase() === normalized) {
            matched = example;
            break;
          }
        }
        if (matched) break;
      }
      if (matched) break;
    }

    if (matched?.audioUrl?.trim()) {
      return { audioUrl: matched.audioUrl.trim(), entry: await this.getPublicEntry(key) };
    }

    const hash = createHash('sha1').update(normalized).digest('hex').slice(0, 12);
    const audioUrl = await this.synthesizeExampleAudio({
      text: exampleText,
      type,
      gender,
      bizType: 'dictionary_example_audio',
      bizId: `dict-ex:${key}:${hash}`,
    });

    if (matched) {
      matched.audioUrl = audioUrl;
    } else {
      const targetSense = this.pickSenseForExampleAppend(clusters);
      const nextExample: CleanedExample = {
        en: exampleText,
        zh: '',
        source: 'ai_generated',
        relevance: 'medium',
        audioUrl,
      };
      if (targetSense) {
        targetSense.examples = [...(targetSense.examples ?? []), nextExample];
      } else {
        const senseId = `sense:lookup:${key}`;
        const clusterId = `cluster:lookup:${key}`;
        const sense: CleanedSense = {
          id: senseId,
          clusterId,
          definition: exampleText,
          partOfSpeech: 'other',
          examples: [nextExample],
          synonyms: [],
          antonyms: [],
          translations: { zh: '' },
          intraClusterRank: 0,
          tags: [],
          subsenses: [],
        };
        clusters.push({
          id: clusterId,
          label: 'Examples',
          posBucket: 'other',
          senses: [sense],
          rank: clusters.length,
        });
      }
    }

    await this.prisma.dictionaryEntry.update({
      where: { word: key },
      data: { senseClusters: clusters as any },
    });

    return { audioUrl, entry: await this.getPublicEntry(key) };
  }

  private pickSenseForExampleAppend(clusters: SenseCluster[]): CleanedSense | null {
    const sorted = clusters.slice().sort((a, b) => a.rank - b.rank);
    for (const cluster of sorted) {
      const sense = cluster.senses?.[0];
      if (sense) return sense;
    }
    return null;
  }

  private async getPublicEntry(word: string) {
    const key = word.toLowerCase().trim();
    const entry = await this.prisma.dictionaryEntry.findUnique({ where: { word: key } });
    if (!entry) throw new NotFoundException(`Word "${key}" not found`);
    return {
      word: entry.word,
      language: entry.language,
      sourceUrl: entry.sourceUrl,
      pronunciations: entry.pronunciations,
      senseClusters: entry.senseClusters,
      senses: entry.senses,
      entrySynonyms: entry.entrySynonyms,
      wordForms: entry.wordForms,
      aiReviewed: entry.aiReviewed,
    };
  }

  /** Migrate one legacy external pronunciation URL into the managed file library. */
  async migratePronunciationAudio(word: string, type: 'uk' | 'us') {
    const key = word.toLowerCase().trim();
    const entry = await this.prisma.dictionaryEntry.findUnique({
      where: { word: key }, select: { pronunciations: true },
    });
    if (!entry) throw new NotFoundException(`Word "${key}" not found`);
    const pronunciations = Array.isArray(entry.pronunciations)
      ? entry.pronunciations as unknown as CleanedPronunciation[] : [];
    const variants = pronunciations.filter((item) => item.type === type);
    const selected = variants.find((item) => item.isPreferred) ?? variants[0];
    const sourceUrl = selected?.audioUrl?.trim();
    if (!sourceUrl || sourceUrl.startsWith('asset://')) return { migrated: false };

    // Some historical providers (notably dictionaryapi.dev and Wikimedia) are
    // intermittently unavailable from server networks. Prefer a byte-for-byte
    // migration, but never leave playback dependent on that external host.
    let replacementUrl: string;
    let migratedFrom: 'source' | 'generated';
    try {
      const imported = await this.dictionaryAudio.importExternalAudio(
        sourceUrl, `${key}-${type}-legacy`, `${key}:${type}`,
      );
      replacementUrl = imported.url;
      migratedFrom = 'source';
    } catch (error) {
      this.logger.warn(`Unable to download legacy ${type.toUpperCase()} audio for "${key}"; generating managed fallback`, error instanceof Error ? error.message : String(error));
      const hash = [...`${key}:${type}`].reduce(
        (total, character) => ((total * 31) + character.codePointAt(0)!) >>> 0,
        0,
      );
      replacementUrl = await this.dictionaryAudio.generate(
        key, type, hash % 2 === 0 ? 'female' : 'male',
        { bizType: 'dictionary_pronunciation_audio', bizId: `${key}:${type}`, filenamePrefix: `${key}-${type}-fallback` },
      );
      migratedFrom = 'generated';
    }
    const latest = await this.prisma.dictionaryEntry.findUnique({
      where: { word: key }, select: { pronunciations: true },
    });
    const latestPronunciations = Array.isArray(latest?.pronunciations)
      ? latest.pronunciations as unknown as CleanedPronunciation[] : [];
    const latestVariants = latestPronunciations.filter((item) => item.type === type);
    const latestSelected = latestVariants.find((item) => item.isPreferred) ?? latestVariants[0];
    if (!latestSelected || latestSelected.audioUrl !== sourceUrl) return { migrated: false };
    await this.prisma.dictionaryEntry.update({
      where: { word: key },
      data: { pronunciations: latestPronunciations.map((item) => item === latestSelected
        ? { ...item, audioUrl: replacementUrl } : item) as any },
    });
    return { migrated: true, migratedFrom };
  }

  async saveManualPronunciation(word: string, type: 'uk' | 'us', value: string) {
    const key = word.toLowerCase().trim();
    const ipa = normalizeBroadIpa(value);
    if (!ipa) throw new BadRequestException('请输入有效的宽式 IPA 音标');

    const exists = await this.prisma.dictionaryEntry.findUnique({
      where: { word: key },
      select: { word: true, pronunciations: true },
    });
    if (!exists) throw new NotFoundException(`Word "${key}" not found`);

    const existingPronunciations = Array.isArray(exists.pronunciations)
      ? exists.pronunciations as unknown as CleanedPronunciation[]
      : [];
    const existingAccent = existingPronunciations.find((item) => item.type === type && item.isPreferred)
      ?? existingPronunciations.find((item) => item.type === type);
    const pronunciations: CleanedPronunciation[] = [
      ...existingPronunciations.filter((item) => item.type !== type),
      {
        type,
        ipa,
        audioUrl: existingAccent?.audioUrl,
        isPreferred: true,
        notation: 'IPA',
        source: '人工录入',
      },
    ];

    const updated = await this.prisma.dictionaryEntry.update({
      where: { word: key },
      data: { pronunciations: pronunciations as any },
      select: { word: true, sourceUrl: true, pronunciations: true },
    });
    return this.toPronunciationAuditItem(updated);
  }

  async normalizePronunciation(word: string, type: 'uk' | 'us') {
    const key = word.toLowerCase().trim();
    const exists = await this.prisma.dictionaryEntry.findUnique({
      where: { word: key },
      select: { word: true, sourceUrl: true, pronunciations: true },
    });
    if (!exists) throw new NotFoundException(`Word "${key}" not found`);

    const existingPronunciations = Array.isArray(exists.pronunciations)
      ? exists.pronunciations as unknown as CleanedPronunciation[]
      : [];
    const selected = existingPronunciations.find((item) => item.type === type && item.isPreferred)
      ?? existingPronunciations.find((item) => item.type === type);
    if (!selected) throw new BadRequestException(`该单词暂无 ${type.toUpperCase()} 音标`);
    if (!normalizeBroadIpa(selected.ipa)) {
      throw new BadRequestException(`该 ${type.toUpperCase()} 音标无法安全规范化，请手动填写`);
    }

    const normalizedCandidates = existingPronunciations.map((item) => {
      if (item.type !== type) return item;
      const ipa = normalizeBroadIpa(item.ipa);
      return ipa ? { ...item, ipa } : item;
    });
    const hasValidPronunciation = normalizedCandidates.some(
      (item) => item.type === type && isStandardIpa(item.ipa),
    );
    const pronunciations = normalizedCandidates.filter((item) => (
      item.type !== type || !hasValidPronunciation || isStandardIpa(item.ipa)
    ));
    const updated = await this.prisma.dictionaryEntry.update({
      where: { word: key },
      data: { pronunciations: pronunciations as any },
      select: { word: true, sourceUrl: true, pronunciations: true },
    });
    return this.toPronunciationAuditItem(updated);
  }

  private toPronunciationAuditItem(entry: {
    word: string;
    sourceUrl: string | null;
    pronunciations: unknown;
  }) {
    const pronunciations = Array.isArray(entry.pronunciations)
      ? entry.pronunciations as unknown as CleanedPronunciation[]
      : [];
    const locked = pronunciations.some((item) => item?.locked);
    const buildAccent = (type: 'uk' | 'us') => {
      const variants = pronunciations.filter((item) => item?.type === type);
      const pronunciation = variants.find((item) => item.isPreferred) ?? variants[0];
      if (!pronunciation) {
        return {
          ipa: null,
          normalizedIpa: null,
          source: '—',
          audioUrl: null,
          hasAudio: false,
          isIpa: false,
          isTrusted: false,
          aiConfidence: null,
          aiReason: null,
          invalidVariantIpa: null,
          issues: ['暂无该地区音标'],
        };
      }
      const invalidVariant = variants.find((item) => !isStandardIpa(item.ipa));
      const isIpa = isStandardIpa(pronunciation.ipa);
      const isCanonical = isCanonicalBroadIpa(pronunciation.ipa);
      const hasPreferred = variants.some((item) => item.isPreferred);
      const source = pronunciation.source
        ?? (!hasPreferred ? '系统推导（旧数据）' : 'FreeDictionaryAPI / Wiktionary');
      const issues: string[] = [];
      if (!isIpa) issues.push('不是统一的 /.../ IPA 格式');
      if (!pronunciation.audioUrl) issues.push('缺少发音音频');
      if (invalidVariant && invalidVariant !== pronunciation) {
        issues.push('存在精细标音或格式异常的备用变体');
      }
      if (isIpa && !isCanonical) {
        issues.push(`IPA 写法尚未规范化，可统一为 ${normalizeBroadIpa(pronunciation.ipa)}`);
      }
      if (!hasPreferred) issues.push('缺少可验证的首选发音，疑似旧版推导');
      if (pronunciation.needsReview && !locked) issues.push('该来源可能包含算法估读，建议人工复核');
      return {
        ipa: pronunciation.ipa,
        normalizedIpa: isIpa ? normalizeBroadIpa(pronunciation.ipa) : null,
        source,
        audioUrl: pronunciation.audioUrl ?? null,
        hasAudio: !!pronunciation.audioUrl,
        isIpa,
        isTrusted: isIpa
          && isCanonical
          && hasPreferred
          && (!pronunciation.needsReview || locked)
          && !invalidVariant,
        aiConfidence: pronunciation.aiConfidence ?? null,
        aiReason: pronunciation.aiReason ?? null,
        invalidVariantIpa: invalidVariant && invalidVariant !== pronunciation ? invalidVariant.ipa : null,
        issues,
      };
    };
    const uk = buildAccent('uk');
    const us = buildAccent('us');
    // 审查报告的“缺失”必须同时覆盖 IPA 与音频：任一口音缺少
    // 其中一个，就不能被视为可同步到内容语料库的完整发音资料。
    const missing = !uk.ipa || !us.ipa || !uk.hasAudio || !us.hasAudio;
    const status = missing ? 'missing' : uk.isTrusted && us.isTrusted ? 'passed' : 'attention';
    // "AI 审核" is deliberately tied to the selected, evidence-backed result.
    // A manually entered IPA, or a raw FreeDictionary/Wiktionary result, does
    // not qualify even when the entry itself was otherwise edited by an admin.
    const aiReviewed = [uk, us].every((accent) => (
      accent.source.startsWith('AI selected / ')
      && typeof accent.aiConfidence === 'number'
      && Number.isFinite(accent.aiConfidence)
    ));
    return { word: entry.word, sourceUrl: entry.sourceUrl, uk, us, status, locked, aiReviewed };
  }

  // ════════════════════════════════════════════════════════════
  // Admin: Delete a dictionary entry
  // ════════════════════════════════════════════════════════════

  async deleteWord(word: string) {
    await this.prisma.dictionaryEntry.deleteMany({
      where: { word: word.toLowerCase().trim() },
    });
  }

  // ════════════════════════════════════════════════════════════
  // Admin: Batch enrich multiple words
  // ════════════════════════════════════════════════════════════

  async batchEnrich(words: string[]) {
    const results: { word: string; success: boolean; error?: string }[] = [];
    for (const word of words) {
      try {
        const result = await this.runFullPipeline(word);
        results.push({ word, success: !!result });
      } catch (err: any) {
        results.push({ word, success: false, error: err.message });
      }
    }
    const succeeded = results.filter((r) => r.success).length;
    const failed = results.filter((r) => !r.success).length;
    return { total: words.length, succeeded, failed, errors: results.filter((r) => !r.success) };
  }

  // ════════════════════════════════════════════════════════════
  // Search: Prefix search on stored words
  // ════════════════════════════════════════════════════════════

  async search(q: string, offset = 0, limit = 20) {
    const query = q.toLowerCase().trim();
    if (!query) {
      return { items: [], total: 0, hasMore: false, offset: 0, limit };
    }
    const safeLimit = Math.min(50, Math.max(1, Math.floor(limit) || 20));
    const safeOffset = Math.max(0, Math.floor(offset) || 0);
    const where = { word: { startsWith: query, mode: 'insensitive' as const } };

    const [total, results] = await Promise.all([
      this.prisma.dictionaryEntry.count({ where }),
      this.prisma.dictionaryEntry.findMany({
        where,
        select: { word: true, senseClusters: true },
        orderBy: { word: 'asc' },
        skip: safeOffset,
        take: safeLimit,
      }),
    ]);

    const items = results.map((r) => {
      const clusters = (r.senseClusters as unknown as SenseCluster[]) ?? [];
      const primaryCluster = clusters.find((c) => c.rank === 1);
      return {
        word: r.word,
        primaryDefinition: primaryCluster?.label ?? '',
        primaryPOS: primaryCluster?.posBucket ?? 'other',
        clusterCount: clusters.length,
      };
    });

    return {
      items,
      total,
      hasMore: safeOffset + items.length < total,
      offset: safeOffset,
      limit: safeLimit,
    };
  }
}
