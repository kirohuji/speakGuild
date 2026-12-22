import { del, get, patch, post, put } from '@/lib/request'
import type { Chunk, Scene, SentencePatternFull, Vocabulary } from './api-content-admin'

export type ContentMode = Scene['contentMode']

export type TeachingDocumentLength = 'brief' | 'standard' | 'full'

export type TeachingDocumentKind = 'dialogue' | 'writing' | 'translation' | 'reading' | 'listening'

export type TeachingDocumentGeneratePayload = {
  length?: TeachingDocumentLength
  instruction?: string
  sections?: string[]
}

export type ExperienceAiInstructionPayload = {
  instruction?: string
  fields?: string[]
}

export interface PackageGroup {
  id: string
  slug: string
  name: string
  description?: string | null
  coverImage?: string | null
  contentMode?: ContentMode | null
  status: 'draft' | 'published' | 'archived'
  items?: Array<{
    id: string
    sceneId: string
    sortOrder: number
    volumeLabel?: string | null
    requiredPrevious: boolean
    scene: Pick<Scene, 'id' | 'title' | 'contentMode' | 'coverImage'>
  }>
}

export interface AdminSceneExperience {
  id: string
  contentMode: ContentMode
  groupItem?: {
    sortOrder: number
    volumeLabel?: string | null
    requiredPrevious: boolean
    group: PackageGroup
  } | null
  sceneVocabularies: Array<{ vocabularyId: string; vocabulary: Vocabulary }>
  sceneChunks: Array<{ chunkId: string; chunk: Chunk }>
  scenePatterns: Array<{ patternId: string; pattern: SentencePatternFull }>
  novelPackage?: {
    id: string
    epubAssetId: string
    epubUrl: string
    metadata: Record<string, any>
    toc: Array<{ label: string; href: string; children?: any[] }>
  } | null
}

export interface AiWritingTopicDraft {
  title: string
  description: string
  promptEn: string
  promptZh: string
  difficulty: string
  suggestedDurationSec: number
  contentConfig: { writing: Record<string, any> }
}

export interface AiReadingTopicDraft {
  title: string
  description: string
  promptEn: string
  promptZh: string
  difficulty: string
  suggestedDurationSec: number
  contentConfig: { reading: Record<string, any> }
}

export type AiTopicDraft = AiWritingTopicDraft | AiReadingTopicDraft

/** 组内重排后的引用冲突（规则 C：允许重排，但必须展示） */
export interface GroupReorderConflict {
  sceneId: string
  sceneTitle: string
  sortOrder: number
  conflicts: Array<{
    kind: 'vocab' | 'chunk' | 'pattern'
    materialId: string
    text: string
    source: string
    sourceSortOrder: number
  }>
}

export interface AssignGroupResult {
  experience: AdminSceneExperience
  reorderConflicts: GroupReorderConflict[]
}

/** 包级知识保存结果：正常返回 experience；引用冲突时返回 { conflicts } */
export type UpdateKnowledgeResult = AdminSceneExperience | { conflicts: Array<{
  kind: 'vocab' | 'chunk' | 'pattern'
  materialId: string
  text: string
  sourceType: 'pack' | 'topic'
  source: string
  sourceSortOrder: number
}> }

export const contentExperienceAdminApi = {
  listGroups: () => get<PackageGroup[]>('/admin/content-experiences/groups'),
  createGroup: (data: Partial<PackageGroup>) => post<PackageGroup>('/admin/content-experiences/groups', data),
  updateGroup: (id: string, data: Partial<PackageGroup>) => patch<PackageGroup>(`/admin/content-experiences/groups/${id}`, data),
  deleteGroup: (id: string) => del(`/admin/content-experiences/groups/${id}`),
  getScene: (sceneId: string) => get<AdminSceneExperience>(`/admin/content-experiences/scenes/${sceneId}`),
  assignGroup: (sceneId: string, data: { groupId?: string | null; sortOrder?: number; volumeLabel?: string; requiredPrevious?: boolean }) =>
    put<AssignGroupResult>(`/admin/content-experiences/scenes/${sceneId}/group`, data),
  updateKnowledge: (sceneId: string, data: { vocabularyIds: string[]; chunkIds: string[]; patternIds: string[]; forceReview?: boolean }) =>
    put<UpdateKnowledgeResult>(`/admin/content-experiences/scenes/${sceneId}/knowledge`, data),
  attachEpub: (sceneId: string, assetId: string) =>
    post(`/admin/content-experiences/scenes/${sceneId}/epub`, { assetId }),
  generateWritingTopic: (sceneId: string, data: Record<string, unknown>) =>
    post<AiWritingTopicDraft>(`/admin/content-experiences/scenes/${sceneId}/writing-topics/ai-draft`, data),
  generateReadingTopic: (sceneId: string, data: Record<string, unknown>) =>
    post<AiReadingTopicDraft>(`/admin/content-experiences/scenes/${sceneId}/reading-topics/ai-draft`, data),
  generateDialogueReferences: (sceneId: string, data: Record<string, unknown> & ExperienceAiInstructionPayload) =>
    post<{ turns: Array<{ hint: string; referenceAnswer: string; referenceExplanation: string }> }>(`/admin/content-experiences/scenes/${sceneId}/dialogue-references/ai-draft`, data),
  polishDialogueMarkdown: (sceneId: string, data: { markdown: string }) =>
    post<{
      markdown: string
      title: string
      situation: string
      description: string
      promptEn: string
      promptZh: string
      turns: Array<{ aText: string; hint: string; referenceAnswer: string; referenceExplanation: string }>
    }>(`/admin/content-experiences/scenes/${sceneId}/dialogue/polish`, data, { timeout: 300_000 }),
  generateDialogueTeachingDocument: (sceneId: string, data: { markdown: string } & TeachingDocumentGeneratePayload) =>
    post<{ markdown: string }>(`/admin/content-experiences/scenes/${sceneId}/dialogue/teaching-document`, data, { timeout: 300_000 }),
  generateWritingTeachingDocument: (sceneId: string, data: Record<string, unknown>) =>
    post<{ markdown: string }>(`/admin/content-experiences/scenes/${sceneId}/writing/teaching-document`, data, { timeout: 360_000 }),
  generateReadingTeachingDocument: (sceneId: string, data: {
    passageMarkdown: string
    title?: string
    source?: string
    cefr?: string
    wordCount?: number
    questions?: Array<{ type?: string; prompt?: string; options?: string[]; answer?: string; evidence?: string }>
  } & TeachingDocumentGeneratePayload) =>
    post<{ markdown: string }>(`/admin/content-experiences/scenes/${sceneId}/reading/teaching-document`, data, { timeout: 360_000 }),
  generateListeningTeachingDocument: (sceneId: string, data: {
    title?: string
    description?: string
    difficulty?: string
    promptEn?: string
    promptZh?: string
    articleText?: string
    sentences: Array<{ text?: string; translation?: string; startMs?: number; endMs?: number }>
  } & TeachingDocumentGeneratePayload) =>
    post<{ markdown: string; description?: string; promptEn?: string; promptZh?: string }>(
      `/admin/content-experiences/scenes/${sceneId}/listening/teaching-document`,
      data,
      { timeout: 360_000 },
    ),
  generateTranslationTeachingDocument: (sceneId: string, data: {
    direction: 'zh_to_en' | 'en_to_zh'
    scope?: 'sentence' | 'article'
    title?: string
    description?: string
    difficulty?: string
    promptEn?: string
    promptZh?: string
    sourceTitle?: string
    segments: Array<{ id?: string; source?: string; reference?: string; hint?: string; referenceExplanation?: string }>
  } & TeachingDocumentGeneratePayload) =>
    post<{ markdown: string }>(`/admin/content-experiences/scenes/${sceneId}/translation/teaching-document`, data, { timeout: 360_000 }),
  generateWritingSupport: (sceneId: string, data: Record<string, unknown> & ExperienceAiInstructionPayload) =>
    post<{ referenceAnswer: string; referenceExplanation: string; situation: string; requirements: string[] }>(`/admin/content-experiences/scenes/${sceneId}/writing-support/ai-draft`, data),
  generateTranslationSupport: (sceneId: string, data: Record<string, unknown> & ExperienceAiInstructionPayload) =>
    post<{ segments: Array<{ reference: string; hint: string; referenceExplanation: string }> }>(`/admin/content-experiences/scenes/${sceneId}/translation-support/ai-draft`, data, { timeout: 360_000 }),
}
