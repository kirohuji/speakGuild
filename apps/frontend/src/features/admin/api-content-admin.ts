import { get, post, patch, put, del as _delete } from '@/lib/request'
import type { TeachingDialogueConfig } from '@/lib/teaching-dialogue'
import type { NqtrChrome, NqtrTimeSettings } from './components/maps/nqtr-model'

export interface PreviewDialogueTurnResult {
  intent: string
  passed: boolean
  objectiveCompleted: string[]
  chunksUsed: string[]
  inkVariables: Record<string, string | number | boolean>
  feedback: string
  confidence: number
  raw?: string
}

export async function judgePreviewDialogueTurn(data: {
  topicId: string
  inputNodeId?: string
  npcText: string
  userText: string
  objectives?: string[]
  targetChunks?: string[]
}): Promise<PreviewDialogueTurnResult> {
  return post('/admin/content/preview/dialogue-turn', data)
}

export interface SceneRoleplayTurnResult {
  reply: string
  coach: string
  usedTargetIds: string[]
  suggestedReplies: string[]
}

export async function generateSceneRoleplayTurn(data: {
  characterName: string
  characterRole: string
  characterPersonality?: string
  sceneTitle: string
  scenePrompt?: string
  userText: string
  history?: Array<{ speaker: 'npc' | 'user'; text: string }>
  learningTargets?: Array<{
    id: string
    type: 'vocabulary' | 'chunk' | 'pattern'
    text: string
    meaning?: string
  }>
}): Promise<SceneRoleplayTurnResult> {
  return post('/practice-ai/scene-roleplay-turn', data)
}

// ─── Scene Categories ───────────────────────────────────────

export interface SceneCategory {
  id: string
  name: string
  icon: string | null
  sortOrder: number
  _count?: { scenes: number }
}

export async function listSceneCategories(packageType?: Scene['packageType'], excludePackageType?: Scene['packageType']): Promise<SceneCategory[]> {
  return get('/admin/content/scene-categories', {
    ...(packageType ? { packageType } : {}),
    ...(excludePackageType ? { excludePackageType } : {}),
  })
}

export async function createSceneCategory(data: Partial<SceneCategory>): Promise<SceneCategory> {
  return post('/admin/content/scene-categories', data)
}

export async function updateSceneCategory(id: string, data: Partial<SceneCategory>): Promise<SceneCategory> {
  return patch(`/admin/content/scene-categories/${id}`, data)
}

export async function deleteSceneCategory(id: string): Promise<void> {
  return _delete(`/admin/content/scene-categories/${id}`)
}

// ─── Scenes ──────────────────────────────────────────────────

export interface Scene {
  id: string
  categoryId: string | null
  packageType: 'daily' | 'exam' | 'story' | 'course' | 'foundation' | 'nqtr'
  contentMode: 'practice' | 'writing' | 'reading' | 'listening' | 'novel' | 'story' | 'nqtr'
  title: string
  location: string | null
  description: string | null
  coverImage?: string | null
  requiredOutputLevel: string
  requiredUserLevel: number
  isFree: boolean
  nqtrMapId?: string | null
  nqtrTime?: NqtrTimeSettings | null
  nqtrChrome?: NqtrChrome | null
  nqtrCast?: { characterId: string }[]
  category?: { id: string; name: string } | null
  /** 所属学习包组与组内顺序（层 1 顺序约束字段） */
  groupId?: string | null
  sortOrder?: number
  group?: { id: string; name: string } | null
  _count?: { trainingTopics: number; storyEpisodes?: number }
  contentStats?: { vocabCount?: number; chunkCount?: number; patternCount?: number; exerciseCount: number; groupCount?: number }
  trainingTopics?: TrainingTopic[]
}

// ─── 学习包组顺序约束（引用表上下文） ───────────────────────

export type MaterialKind = 'vocab' | 'chunk' | 'pattern'

export interface MaterialClaimInfo {
  kind: MaterialKind
  materialId: string
  role: 'learn' | 'review'
  topicId: string | null
  text: string
}

export interface GroupSceneInfo {
  sceneId: string
  title: string
  sortOrder: number
  claims: MaterialClaimInfo[]
}

export interface SceneMaterialContext {
  groupId: string | null
  groupName: string | null
  sortOrder: number
  /** 组内前序包（含认领材料，learn + review） */
  earlierScenes: GroupSceneInfo[]
  /** 组内后序包（含认领材料，仅 learn 为禁止项） */
  laterScenes: GroupSceneInfo[]
}

export interface GroupMaterialUsageEntry {
  sceneId: string
  sceneTitle: string
  topicId: string | null
  topicTitle: string | null
  role: 'learn' | 'review'
}

export interface GroupMaterialUsage {
  groupId: string | null
  groupName: string | null
  currentScene: { id: string; title: string }
  materials: Record<string, GroupMaterialUsageEntry[]>
}

export interface TopicClaimConflict {
  kind: MaterialKind
  materialId: string
  text: string
  sourceType: 'pack' | 'topic'
  source: string
  sourceSortOrder: number
}

export type TopicSaveResult = TrainingTopic | { conflicts: TopicClaimConflict[] }

export async function getSceneMaterialContext(sceneId: string): Promise<SceneMaterialContext> {
  return get(`/admin/content/scenes/${sceneId}/material-context`)
}

export async function getSceneMaterialUsage(sceneId: string): Promise<GroupMaterialUsage> {
  return get(`/admin/content/scenes/${sceneId}/material-usage`)
}

export async function generateTopicLanguageMaterials(topicId: string, data: { text?: string; teachingMarkdown?: string; difficulty?: string }): Promise<{
  vocabulary: Vocabulary[]
  patterns: SentencePatternFull[]
  chunks: Chunk[]
  skipped?: Array<{ kind: 'vocab' | 'chunk' | 'pattern'; text: string; reason: string }>
}> {
  return post(`/admin/content/training-topics/${topicId}/generate-language-materials`, data, { timeout: 300_000 })
}

export interface SuggestedVocabItem {
  vocabularyId: string
  word: string
  meaning: string
  partOfSpeech: string
  difficulty: string
  status: 'available' | 'referenced' | 'new'
  references: GroupMaterialUsageEntry[]
  reason: string
  score: number
  group: 'core' | 'extension'
}

export async function suggestTopicVocabs(
  topicId: string,
  data: { patternIds?: string[]; chunkIds?: string[]; difficulty?: string; teachingMarkdown?: string; count?: number },
): Promise<{ summary: string; items: SuggestedVocabItem[] }> {
  return post(`/admin/content/training-topics/${topicId}/suggest-vocabs`, data, { timeout: 240_000 })
}

export type TopicSupportKind = 'pattern' | 'chunk'

export interface SuggestedTopicSupportItem {
  materialId: string
  text: string
  meaning: string
  description?: string
  category: string
  difficulty: string
  status: 'available' | 'referenced' | 'new'
  references?: GroupMaterialUsageEntry[]
  source: 'library' | 'generated'
  examples?: Array<{ en: string; zh: string }>
  reason: string
  score: number
}

export async function suggestTopicSupports(
  topicId: string,
  data: {
    kind: TopicSupportKind
    patternIds?: string[]
    chunkIds?: string[]
    vocabIds?: string[]
    difficulty?: string
    teachingMarkdown?: string
    count?: number
  },
): Promise<{ kind: TopicSupportKind; summary: string; items: SuggestedTopicSupportItem[] }> {
  return post(`/admin/content/training-topics/${topicId}/suggest-supports`, data)
}

export async function listScenes(categoryId?: string, packageType?: Scene['packageType'], excludePackageType?: Scene['packageType']): Promise<Scene[]> {
  const params: Record<string, string> = {}
  if (categoryId) params.categoryId = categoryId
  if (packageType) params.packageType = packageType
  if (excludePackageType) params.excludePackageType = excludePackageType
  return get('/admin/content/scenes', Object.keys(params).length ? params : undefined)
}

export async function getScene(id: string): Promise<Scene> {
  return get(`/admin/content/scenes/${id}`)
}

export async function createScene(data: Partial<Scene>): Promise<Scene> {
  return post('/admin/content/scenes', data)
}

export async function updateScene(id: string, data: Partial<Scene> & { characterIds?: string[] }): Promise<Scene> {
  return patch(`/admin/content/scenes/${id}`, data)
}

export async function deleteScene(id: string): Promise<void> {
  return _delete(`/admin/content/scenes/${id}`)
}

// ─── Vocabulary ──────────────────────────────────────────────

export interface Vocabulary {
  id: string
  word: string
  meaning: string
  description?: string | null
  sortOrder: number
  tier?: 'core' | 'ext' | 'carry'
}

export async function listVocabularies(search?: string): Promise<Vocabulary[]> {
  return get(`/admin/content/vocabularies${search ? `?search=${encodeURIComponent(search)}` : ''}`)
}

export async function createVocabulary(data: Partial<Vocabulary>): Promise<Vocabulary> {
  return post('/admin/content/vocabularies', data)
}

export async function updateVocabulary(id: string, data: Partial<Vocabulary>): Promise<Vocabulary> {
  return patch(`/admin/content/vocabularies/${id}`, data)
}

export async function deleteVocabulary(id: string): Promise<void> {
  return _delete(`/admin/content/vocabularies/${id}`)
}

// ─── Training Topics ─────────────────────────────────────────

export interface TrainingTopic {
  id: string
  sceneId: string
  type?: 'daily' | 'ielts' | 'cet4' | 'cet6'
  activityType?: 'practice' | 'writing' | 'reading' | 'listening'
  title: string
  description?: string | null
  teachingMarkdown?: string | null
  promptEn: string
  promptZh: string
  suggestedDurationSec: number
  difficulty: string
  metadata?: any
  contentConfig?: Record<string, any> | null
  mediaAssetId?: string | null
  transcript?: Array<{
    id?: string
    text: string
    translation?: string
    speaker?: string
    startMs: number
    endMs: number
    words?: Array<{ token: string; startMs: number; endMs: number }>
  }> | null
  sentencePatterns: SentencePattern[]  // still sent as sentencePatterns from API for compat
  inkScriptId?: string | null
  sortOrder: number
  exerciseCount?: number
  groupCount?: number
  scene?: { id: string; title: string; packageType?: string }
  activeChunks?: Array<{
    id: string
    sortOrder?: number
    chunk: {
      id: string
      text: string
      meaning: string
      description?: string | null
      category?: string | null
      difficulty?: string
      examples?: ChunkExample[]
    }
  }>
  topicPatterns?: Array<{
    id: string
    sortOrder: number
    pattern: {
      id: string
      pattern: string
      meaning?: string | null
      category?: string | null
      description?: string | null
      slots?: unknown
      examples?: unknown
      difficulty?: string
      createdAt?: string
      updatedAt?: string
    }
  }>
  topicVocabs?: { id: string; vocab: Vocabulary; sortOrder: number }[]
}

export function listTrainingTopics(sceneId?: string, options?: { detail?: 'summary' | 'full'; search?: string }): Promise<TrainingTopic[]>
export function listTrainingTopics(sceneId: string | undefined, options: { detail?: 'summary' | 'full'; search?: string; page: number; pageSize: number }): Promise<PaginatedResult<TrainingTopic>>
export async function listTrainingTopics(
  sceneId?: string,
  options?: { detail?: 'summary' | 'full'; search?: string; page?: number; pageSize?: number },
): Promise<TrainingTopic[] | PaginatedResult<TrainingTopic>> {
  return get('/admin/content/training-topics', {
    ...(sceneId ? { sceneId } : {}),
    ...(options?.detail === 'full' ? { detail: 'full' } : {}),
    ...(options?.search?.trim() ? { search: options.search.trim() } : {}),
    ...(options?.page ? { page: options.page } : {}),
    ...(options?.pageSize ? { pageSize: options.pageSize } : {}),
  })
}

export interface TopicTeachingDocument {
  id: string
  title: string
  difficulty: string
  sortOrder: number
  teachingMarkdown?: string | null
  contentConfig?: Record<string, unknown> | null
  createdAt: string
}

export function listTopicTeachingDocuments(sceneId: string): Promise<TopicTeachingDocument[]> {
  return get('/admin/content/training-topics/teaching-documents', { sceneId })
}

export function saveTopicTeachingDialogue(topicId: string, speakers: Record<string, string>) {
  return patch<TeachingDialogueConfig>(`/admin/content/training-topics/${topicId}/teaching-dialogue`, { speakers })
}

export function generateTopicTeachingDialogue(topicId: string, data?: { teachingMarkdown?: string }) {
  return post<TeachingDialogueConfig>(
    `/admin/content/training-topics/${topicId}/teaching-dialogue/generate`,
    data ?? {},
    { timeout: 180000 },
  )
}

export async function createTrainingTopic(data: any): Promise<TopicSaveResult> {
  return post('/admin/content/training-topics', data)
}

export async function updateTrainingTopic(id: string, data: any): Promise<TopicSaveResult> {
  return patch(`/admin/content/training-topics/${id}`, data)
}

export async function deleteTrainingTopic(id: string): Promise<void> {
  return _delete(`/admin/content/training-topics/${id}`)
}

export async function getTrainingTopic(id: string): Promise<TrainingTopic> {
  return get(`/admin/content/training-topics/${id}`)
}

export interface TrainingTopicNavigation {
  index: number
  total: number
  previousId: string | null
  nextId: string | null
}

export async function getTrainingTopicNavigation(id: string): Promise<TrainingTopicNavigation> {
  return get(`/admin/content/training-topics/${id}/navigation`)
}

// ─── Chunks ──────────────────────────────────────────────────

export interface Chunk {
  id: string
  text: string
  meaning: string
  description?: string | null
  category: string | null
  difficulty: string
  examples?: ChunkExample[]
  _count?: { userProgresses: number }
}

export interface ChunkExample {
  id?: string
  en: string
  zh: string
  note?: string | null
  level?: string
  sceneId?: string | null
  sortOrder?: number
}

export interface SentencePattern {
  pattern: string
  meaning: string
  slots: string[]
  example: string
  difficulty: string
}

export async function listAllChunks(): Promise<Chunk[]> {
  return get('/admin/content/chunks')
}

export async function createChunk(data: Partial<Chunk>): Promise<Chunk> {
  return post('/admin/content/chunks', data)
}

export async function updateChunk(id: string, data: Partial<Chunk>): Promise<Chunk> {
  return patch(`/admin/content/chunks/${id}`, data)
}

export async function deleteChunk(id: string): Promise<void> {
  return _delete(`/admin/content/chunks/${id}`)
}

// ─── Script Episodes ─────────────────────────────────────────

export interface StoryEpisode {
  id: string
  chapterId: string
  chapterTitle: string
  episodeOrder: number
  title: string
  description?: string | null
  backgroundUrl?: string | null
  sceneId: string
  requiredOutputLevel: string
  requiredUserLevel: number
  vocabRequiredCount: number
  vocabTotalCount: number
  chunkRequiredCount: number
  chunkTotalCount: number
  prerequisiteEpisodes: string[]
  objectives: string[]
  passObjectiveCount: number
  passChunkCount: number
  passRetellRequired: boolean
  passMinDialogues: number
  rewards: any
  npcName: string
  npcRole: string
  npcPersonality: string | null
  inkScriptId: string | null
  isPreview: boolean
  scene?: { id: string; title: string }
  coreChunks?: { id: string; chunkId?: string; chunk?: Chunk }[]
  coreVocabularies?: { id: string; vocabId?: string; vocab?: Vocabulary }[]
  corePatterns?: { id: string; patternId?: string; pattern?: SentencePatternFull }[]
  _count?: { records: number; dialogues: number }
}

export async function listScriptEpisodes(sceneId?: string): Promise<StoryEpisode[]> {
  return get('/admin/content/script-episodes', sceneId ? { sceneId } : undefined)
}

export async function getScriptEpisode(id: string): Promise<StoryEpisode> {
  return get(`/admin/content/script-episodes/${id}`)
}

export async function createScriptEpisode(data: any): Promise<StoryEpisode> {
  return post('/admin/content/script-episodes', data)
}

export async function updateScriptEpisode(id: string, data: any): Promise<StoryEpisode> {
  return patch(`/admin/content/script-episodes/${id}`, data)
}

export async function deleteScriptEpisode(id: string): Promise<void> {
  return _delete(`/admin/content/script-episodes/${id}`)
}

// ─── Achievement Definitions ─────────────────────────────────

export interface AchievementDef {
  id: string
  key: string
  title: string
  description: string
  category: string
  rarity: string
  icon: string | null
  condition: any
  rewardXp: number
  rewardTitle: string | null
  sortOrder: number
  isHidden: boolean
  hintText: string | null
  _count?: { userAchievements: number }
}

export async function listAchievementDefs(): Promise<AchievementDef[]> {
  return get('/admin/content/achievements')
}

export async function createAchievementDef(data: any): Promise<AchievementDef> {
  return post('/admin/content/achievements', data)
}

export async function updateAchievementDef(id: string, data: any): Promise<AchievementDef> {
  return patch(`/admin/content/achievements/${id}`, data)
}

export async function deleteAchievementDef(id: string): Promise<void> {
  return _delete(`/admin/content/achievements/${id}`)
}

// ─── Game Characters (角色管理) ───────────────────────────────

export interface GameCharacter {
  id: string
  name: string
  displayName: string
  role: string
  personality?: string | null
  avatarUrl?: string | null
  spriteBaseUrl?: string | null
  expressions?: any
  defaultPosition?: string | null
  voiceBindings?: CharacterVoiceBinding[]
  commitments?: { id: string; room: { id: string; displayName: string; location: { id: string; displayName: string } } }[]
  owner?: { id: string; name: string; email: string } | null
}

export interface TtsVoiceAsset {
  id: string
  providerId: string
  externalVoiceId: string
  displayName: string
  category: string
  language?: string | null
  gender?: string | null
  description?: string | null
  previewUrl?: string | null
  metadata?: Record<string, unknown> | null
  isAvailable: boolean
  provider: { id: string; provider: string; label: string; model: string; isActive: boolean }
  _count?: { characterBindings: number }
  owner?: { id: string; name: string; email: string } | null
}

export interface CharacterVoiceBinding {
  id: string
  characterId: string
  voiceAssetId: string
  model?: string | null
  params?: Record<string, unknown> | null
  isDefault: boolean
  voiceAsset: TtsVoiceAsset
}

export function listCharacters(): Promise<GameCharacter[]>
export function listCharacters(params: { search?: string; page: number; pageSize: number }): Promise<PaginatedResult<GameCharacter>>
export async function listCharacters(params?: { search?: string; page: number; pageSize: number }): Promise<GameCharacter[] | PaginatedResult<GameCharacter>> {
  return get('/admin/content/characters', params)
}

export async function createCharacter(data: Partial<GameCharacter>): Promise<GameCharacter> {
  return post('/admin/content/characters', data)
}

export async function updateCharacter(id: string, data: Partial<GameCharacter>): Promise<GameCharacter> {
  return patch(`/admin/content/characters/${id}`, data)
}

export async function deleteCharacter(id: string): Promise<void> {
  return _delete(`/admin/content/characters/${id}`)
}

export function listTtsVoices(providerId?: string): Promise<TtsVoiceAsset[]>
export function listTtsVoices(params: { providerId?: string; search?: string; page: number; pageSize: number }): Promise<PaginatedResult<TtsVoiceAsset>>
export async function listTtsVoices(input?: string | { providerId?: string; search?: string; page: number; pageSize: number }): Promise<TtsVoiceAsset[] | PaginatedResult<TtsVoiceAsset>> {
  return get('/admin/content/tts-voices', typeof input === 'string' ? { providerId: input } : input)
}

export async function createTtsVoice(data: Partial<TtsVoiceAsset>): Promise<TtsVoiceAsset> {
  return post('/admin/content/tts-voices', data)
}

export async function syncTtsVoices(providerId: string): Promise<{ synced: number }> {
  return post(`/admin/content/tts-voices/sync/${providerId}`, {})
}

export async function updateTtsVoice(id: string, data: Partial<TtsVoiceAsset>): Promise<TtsVoiceAsset> {
  return patch(`/admin/content/tts-voices/${id}`, data)
}

export async function deleteTtsVoice(id: string): Promise<void> {
  return _delete(`/admin/content/tts-voices/${id}`)
}

export async function saveCharacterVoiceBinding(characterId: string, data: { voiceAssetId: string; model?: string; params?: Record<string, unknown>; isDefault?: boolean }): Promise<CharacterVoiceBinding> {
  return post(`/admin/content/characters/${characterId}/voice-bindings`, data)
}

export async function deleteCharacterVoiceBinding(characterId: string, bindingId: string): Promise<void> {
  return _delete(`/admin/content/characters/${characterId}/voice-bindings/${bindingId}`)
}

// ─── Game Maps (地图管理) ─────────────────────────────────────

export interface GameMapData {
  id: string
  name: string
  displayName: string
  backgroundUrl?: string | null
  thumbnailUrl?: string | null
  icon?: string | null
  width: number
  height: number
  editorData?: any
  requiredOutputLevel: string
  requiredChapterId?: string | null
  disabled: boolean
  hidden: boolean
  isPreview: boolean
  sortOrder: number
  locations?: GameLocationData[]
}

export interface GameLocationData {
  id: string
  mapId: string
  name: string
  displayName: string
  description?: string | null
  posX: number
  posY: number
  icon?: string | null
  iconWidth?: number
  iconHeight?: number
  backgroundUrl?: string | null
  locationType: string
  sceneId?: string | null
  requiredOutputLevel: string
  disabled: boolean
  hidden: boolean
  isPreview: boolean
  sortOrder: number
  map?: { id: string; displayName: string }
  rooms?: GameRoomData[]
}

export interface GameRoomData {
  id: string
  locationId: string
  name: string
  displayName: string
  description?: string | null
  backgroundUrl?: string | null
  inkScriptId?: string | null
  icon?: string | null
  roomType: string
  isEntrance: boolean
  disabled: boolean
  hidden: boolean
  requiredOutputLevel: string
  isPreview: boolean
  sortOrder: number
  location?: { id: string; displayName: string; map?: { id: string; displayName: string } }
  npcs?: { id: string; character: GameCharacter; sortOrder: number }[]
}

export async function listMaps(): Promise<GameMapData[]> {
  return get('/admin/content/maps')
}

export async function createMap(data: Partial<GameMapData>): Promise<GameMapData> {
  return post('/admin/content/maps', data)
}

export async function updateMap(id: string, data: Partial<GameMapData>): Promise<GameMapData> {
  return patch(`/admin/content/maps/${id}`, data)
}

export async function deleteMap(id: string): Promise<void> {
  return _delete(`/admin/content/maps/${id}`)
}

export async function listLocations(mapId?: string): Promise<GameLocationData[]> {
  return get('/admin/content/locations', mapId ? { mapId } : undefined)
}

export async function createLocation(data: Partial<GameLocationData>): Promise<GameLocationData> {
  return post('/admin/content/locations', data)
}

export async function updateLocation(id: string, data: Partial<GameLocationData>): Promise<GameLocationData> {
  return patch(`/admin/content/locations/${id}`, data)
}

export async function deleteLocation(id: string): Promise<void> {
  return _delete(`/admin/content/locations/${id}`)
}

// ─── Game Rooms (房间管理 — NQTR Navigation: Map→Location→Room) ──

export async function listRooms(locationId?: string): Promise<GameRoomData[]> {
  return get('/admin/content/rooms', locationId ? { locationId } : undefined)
}

export async function createRoom(data: Partial<GameRoomData>): Promise<GameRoomData> {
  return post('/admin/content/rooms', data)
}

export async function updateRoom(id: string, data: Partial<GameRoomData>): Promise<GameRoomData> {
  return patch(`/admin/content/rooms/${id}`, data)
}

export async function deleteRoom(id: string): Promise<void> {
  return _delete(`/admin/content/rooms/${id}`)
}

// ─── Stories / Ink Scripts (故事管理) ──────────────────────────

export interface StoryData {
  id: string
  key: string
  title: string
  scriptType: string
  inkJson: any
  inkSource?: string | null
  teachingMarkdown?: string | null
  episodeId?: string | null
  locationId?: string | null
  characterId?: string | null
  topicId?: string | null
  version: number
  createdAt: string
  updatedAt: string
  owner?: { id: string; name: string; email: string } | null
  trainingTopic?: {
    id: string
    title: string
    teachingMarkdown?: string | null
    scene?: {
      id: string
      title: string
      packageType?: string
      category?: { id: string; name: string } | null
    } | null
  } | null
  _count?: { trainingTopic: number }
}

export interface StoryListResponse {
  items: StoryData[]
  total: number
  page: number
  pageSize: number
  totalPages: number
}

export interface StoryFilters {
  scriptTypes: string[]
  packageTypes: string[]
  categories: { id: string; name: string }[]
}

export async function listStories(params?: {
  search?: string
  scriptType?: string
  scope?: 'practice' | 'narrative'
  packageType?: string
  categoryId?: string
  page?: number
  pageSize?: number
}): Promise<StoryListResponse> {
  return get('/admin/content/stories', params)
}

export async function getStoryFilters(): Promise<StoryFilters> {
  return get('/admin/content/stories/filters')
}

export async function getStory(id: string): Promise<StoryData> {
  return get(`/admin/content/stories/${id}`)
}

export async function createStory(data: Partial<StoryData>): Promise<StoryData> {
  return post('/admin/content/stories', data)
}

export async function updateStory(id: string, data: Partial<StoryData>): Promise<StoryData> {
  return patch(`/admin/content/stories/${id}`, data)
}

export async function deleteStory(id: string): Promise<void> {
  return _delete(`/admin/content/stories/${id}`)
}

export async function deleteStoriesByScene(sceneId: string): Promise<{ success: boolean; count: number }> {
  return _delete(`/admin/content/stories/by-scene/${sceneId}`)
}

// ─── Story AI Tools ──────────────────────────────────────────

export interface AiGenerateStoryResult {
  inkSource: string
}

export async function aiGenerateStory(data: {
  topicId: string
  storyKey: string
  title: string
  goalPrompt?: string
  characterNames?: string[]
  characterPersonality?: string
  characterRole?: string
  characterDisplayName?: string
  locationName?: string
  locationBackgroundUrl?: string
}): Promise<AiGenerateStoryResult> {
  return post('/admin/content/stories/ai-generate', data)
}

export interface TranslateStoryResult {
  inkSource: string
  translatedCount: number
}

export async function translateStory(id: string): Promise<TranslateStoryResult> {
  return post(`/admin/content/stories/${id}/translate`)
}

export interface GenerateStoryAudioResult {
  inkSource: string
  generatedCount: number
  errorCount: number
  errors?: string[]
  skippedSpeakers?: string[]
}

export async function generateStoryAudio(id: string): Promise<GenerateStoryAudioResult> {
  return post(`/admin/content/stories/${id}/generate-audio`)
}

export interface PolishChange {
  before: string
  after: string
  reason: string
}

export interface GenerateTeachingMarkdownResult {
  markdown: string
  changes: PolishChange[]
}

export async function generateTeachingMarkdown(id: string): Promise<GenerateTeachingMarkdownResult> {
  return post(`/admin/content/stories/${id}/generate-teaching`, undefined, { timeout: 300_000 })
}

export async function enqueueWarmupPipelineGeneration(id: string): Promise<{ id: string; bullJobId?: string; reused?: boolean }> {
  return post(`/admin/content/training-topics/${id}/generate-warmup-task`)
}

export async function enqueueSceneTopicBatchGeneration(sceneId: string): Promise<{ id: string; bullJobId?: string; reused?: boolean }> {
  return post(`/admin/content/scenes/${sceneId}/generate-topic-batch`)
}

// ═══ Content Library: Vocabulary, Chunk, Sentence Pattern ═══

export interface VocabularyFull {
  id: string; word: string; meaning: string; partOfSpeech?: string | null;
  phoneticUs?: string | null; phoneticUk?: string | null;
  audioUsUrl?: string | null; audioUkUrl?: string | null;
  definitionEn?: string | null; synonyms: string[];
  tags?: string[];
  examples?: any; description?: string | null;
  difficulty: string; sortOrder: number;
  inDictionary?: boolean;
}

export interface ChunkFull {
  id: string; text: string; meaning: string; description?: string | null;
  audioUrl?: string | null;
  category: string; difficulty: string;
  examples: { id: string; en: string; zh: string; note?: string | null; audioUrl?: string | null; level: string; sortOrder: number }[];
  createdAt: string;
}

export interface SentencePatternFull {
  id: string; pattern: string; meaning?: string | null;
  category?: string | null; description?: string | null;
  slots?: any; examples?: any; difficulty: string;
  createdAt: string; updatedAt: string;
}

export interface PaginatedResult<T> {
  items: T[]; total: number; page: number; pageSize: number; totalPages: number;
}

/** 与内容库词汇列表同一套筛选；后台按命中的全部记录执行，不受分页限制。 */
export interface LibraryVocabularyScope {
  search?: string;
  matchType?: 'fuzzy' | 'exact';
  difficulty?: string;
  pronunciationStatus?: 'missing-phonetic' | 'missing-audio' | 'incomplete';
  qualityIssue?: 'meaning-other' | 'english-only-definition' | 'missing-pos-prefix';
  tag?: string;
  sceneId?: string;
  topicId?: string;
  screenMode?: 'fill' | 'regenerate' | 'normalize';
  screenFields?: string[];
}

/** 与句块 / 句式列表同一套筛选；后台按命中的全部记录执行，不受分页限制。 */
export interface LibraryTextScope {
  search?: string;
  difficulty?: string;
  sceneId?: string;
  topicId?: string;
  screenMode?: 'fill' | 'regenerate' | 'normalize';
  screenFields?: string[];
}

// ─── Vocabulary ──────────────────────────────────────────────

export function listLibraryVocabularies(params?: {
  search?: string; matchType?: 'fuzzy' | 'exact'; difficulty?: string;
  pronunciationStatus?: 'missing-phonetic' | 'missing-audio' | 'incomplete';
  qualityIssue?: 'meaning-other' | 'english-only-definition' | 'missing-pos-prefix';
  tag?: string;
  sceneId?: string;
  topicId?: string;
  screenMode?: 'fill' | 'regenerate' | 'normalize';
  screenFields?: string;
  page?: number; pageSize?: number
}): Promise<PaginatedResult<VocabularyFull>> {
  return get('/admin/content/library/vocabularies', params);
}

export function listLibraryVocabularyTags(): Promise<Array<{ tag: string; count: number }>> {
  return get('/admin/content/library/vocabularies/tags');
}

export function syncOxford5kVocabularyTags(): Promise<{
  tag: string;
  oxfordUnique: number;
  matched: number;
  updated: number;
  skipped: number;
  missingInLibrary: number;
}> {
  return post('/admin/content/library/vocabularies/tags/oxford-5k/sync');
}
export function createLibraryVocabulary(data: Partial<VocabularyFull>): Promise<VocabularyFull> {
  return post('/admin/content/library/vocabularies', data);
}
export function updateLibraryVocabulary(id: string, data: Partial<VocabularyFull>): Promise<VocabularyFull> {
  return patch(`/admin/content/library/vocabularies/${id}`, data);
}
export function deleteLibraryVocabulary(id: string): Promise<void> {
  return _delete(`/admin/content/library/vocabularies/${id}`);
}

/** 上传 CSV 批量导入词汇，返回 { taskId, wordCount }，在任务中心查看进度 */
export function importVocabularyCsv(file: File): Promise<{ taskId: string; wordCount: number }> {
  const formData = new FormData();
  formData.append('file', file);
  return post('/admin/content/library/vocabularies/import-csv', formData, {
    // The shared client defaults to application/json; explicitly select the
    // multipart transformer so the browser sends a boundary and Multer sees it.
    headers: { 'Content-Type': 'multipart/form-data' },
  });
}

export function enqueueLibraryFieldBatch(
  kind: 'vocabulary' | 'chunk' | 'pattern',
  body: (LibraryVocabularyScope | LibraryTextScope) & {
    mode: 'fill' | 'regenerate' | 'normalize';
    fields: string[];
  },
): Promise<{ taskId: string }> {
  const path = kind === 'vocabulary' ? 'vocabularies' : kind === 'chunk' ? 'chunks' : 'patterns';
  return post(`/admin/content/library/${path}/field-batch`, body);
}

/** 使用大模型管理中当前激活的 TTS，为本页缺失音频的词汇例句创建批量补全任务 */
export function enqueueLibraryVocabularyExampleAudioCurrentPage(params: {
  page: number;
  pageSize?: number;
  search?: string;
  matchType?: 'fuzzy' | 'exact';
  difficulty?: string;
  pronunciationStatus?: 'missing-phonetic' | 'missing-audio' | 'incomplete';
  qualityIssue?: 'meaning-other' | 'english-only-definition' | 'missing-pos-prefix';
  tag?: string;
  sceneId?: string;
  topicId?: string;
}): Promise<{ id: string; totalItems: number }> {
  return post('/admin/tasks/library-vocabularies/generate-current-page-example-audio', undefined, { params });
}

/** 使用当前激活的 TTS 生成单条例句音频（返回 asset://，需保存词汇后生效） */
export function generateLibraryVocabularyExampleAudio(data: {
  text: string;
  type?: 'uk' | 'us';
  gender?: 'female' | 'male';
  bizId?: string;
}): Promise<{ assetId: string; url: string; type: 'uk' | 'us'; gender: 'female' | 'male'; provider: string; model: string }> {
  return post('/admin/content/library/vocabularies/example-audio/generate', data);
}

export function enrichVocabulary(id: string): Promise<VocabularyFull> {
  return post(`/admin/content/library/vocabularies/${id}/enrich`);
}

export interface AiEnrichResult {
  phoneticUs: string;
  phoneticUk: string;
  definitionTranslations: string[];
  learnerDefinitions: string[];
  generatedExamples: { en: string; zh: string; level: string }[];
  meaning: string;
  description: string;
  difficulty: string;
}

export function aiEnrichVocabulary(data: {
  word: string;
  definitions: string[];
  examples: { en: string }[];
  phoneticUs?: string;
  phoneticUk?: string;
  descriptionDraft?: string;
}): Promise<AiEnrichResult> {
  return post('/admin/content/library/vocabularies/ai-enrich', data);
}

// ─── Pattern AI Enrich ───────────────────────────────────────

export interface PatternAiEnrichResult {
  meaning: string;
  examples: { en: string; zh: string; level: string }[];
  description: string;
}

export function aiEnrichPattern(data: {
  pattern: string;
  meaning: string;
}): Promise<PatternAiEnrichResult> {
  return post('/admin/content/library/patterns/ai-enrich', data);
}

// ─── Chunk ───────────────────────────────────────────────────

export function listLibraryChunks(params?: {
  search?: string; difficulty?: string; sceneId?: string; topicId?: string;
  screenMode?: 'fill' | 'regenerate' | 'normalize'; screenFields?: string; page?: number; pageSize?: number
}): Promise<PaginatedResult<ChunkFull>> {
  return get('/admin/content/library/chunks', params);
}
type LibraryChunkWriteData = Omit<Partial<ChunkFull>, 'examples'> & {
  examples?: Array<{ en: string; zh: string; note?: string | null; level?: string; sortOrder?: number }>
}

export function createLibraryChunk(data: LibraryChunkWriteData): Promise<ChunkFull> {
  return post('/admin/content/library/chunks', data);
}
export function updateLibraryChunk(id: string, data: LibraryChunkWriteData): Promise<ChunkFull> {
  return patch(`/admin/content/library/chunks/${id}`, data);
}
export function deleteLibraryChunk(id: string): Promise<void> {
  return _delete(`/admin/content/library/chunks/${id}`);
}

// ─── Chunk AI Enrich ─────────────────────────────────────────

export interface ChunkAiEnrichResult {
  meaning: string;
  description: string;
  examples: { en: string; zh: string; level: string }[];
}

export function aiEnrichChunk(data: {
  text: string;
  meaning: string;
}): Promise<ChunkAiEnrichResult> {
  return post('/admin/content/library/chunks/ai-enrich', data);
}

/** 获取所有已有的句块分类 */
export function listChunkCategories(): Promise<string[]> {
  return get('/admin/content/library/chunks/categories');
}

// ─── Sentence Pattern ────────────────────────────────────────

export function listLibraryPatterns(params?: {
  search?: string; difficulty?: string; sceneId?: string; topicId?: string;
  screenMode?: 'fill' | 'regenerate' | 'normalize'; screenFields?: string; page?: number; pageSize?: number
}): Promise<PaginatedResult<SentencePatternFull>> {
  return get('/admin/content/library/patterns', params);
}
export function createLibraryPattern(data: Partial<SentencePatternFull>): Promise<SentencePatternFull> {
  return post('/admin/content/library/patterns', data);
}
export function updateLibraryPattern(id: string, data: Partial<SentencePatternFull>): Promise<SentencePatternFull> {
  return patch(`/admin/content/library/patterns/${id}`, data);
}
export function deleteLibraryPattern(id: string): Promise<void> {
  return _delete(`/admin/content/library/patterns/${id}`);
}

/** 获取所有已有的句式分类 */
export function listPatternCategories(): Promise<string[]> {
  return get('/admin/content/library/patterns/categories');
}

// ═══ File Assets 资源库管理 ═══

export interface FileAssetItem {
  id: string
  sha256: string
  bucket: string
  region: string
  cosKey: string
  group: string
  size: number
  mimeType: string
  filename: string
  referenceCount: number
  createdAt: string
  previewUrl: string | null
}

export interface FileAssetDetail extends FileAssetItem {
  references: {
    id: string
    bizType: string
    bizId: string
    createdById: string | null
    createdByName: string | null
    createdAt: string
  }[]
}

export interface FileAssetListResponse {
  items: FileAssetItem[]
  total: number
  page: number
  pageSize: number
  totalPages: number
}

export interface FileAssetGroupStat {
  group: string
  count: number
}

export function listFileAssets(params?: {
  group?: string
  search?: string
  page?: number
  pageSize?: number
}): Promise<FileAssetListResponse> {
  return get('/admin/file-assets', params)
}

export function getFileAssetDetail(id: string): Promise<FileAssetDetail> {
  return get(`/admin/file-assets/${id}`)
}

export function getFileAssetGroupStats(): Promise<FileAssetGroupStat[]> {
  return get('/admin/file-assets/groups')
}

export function inspectUnusedFileAssets(minAgeDays = 7): Promise<{ id: string }> {
  return post('/admin/file-assets/maintenance/inspect', { minAgeDays })
}

export function cleanupInspectedFileAssets(inspectionTaskId: string): Promise<{ id: string }> {
  return post('/admin/file-assets/maintenance/cleanup', { inspectionTaskId })
}

// ═══ Story Asset Registry (assetMap) ═══

export interface StoryAssetEntry {
  fileAssetId: string
  type: 'image' | 'audio'
  mimeType: string
  signedUrl?: string | null
}

export interface StoryAssetMap {
  storyId: string
  assets: Record<string, StoryAssetEntry>
}

export function getStoryAssets(storyId: string): Promise<StoryAssetMap> {
  return get(`/admin/content/stories/${storyId}/assets`)
}

export function addStoryAsset(
  storyId: string,
  data: { alias: string; fileAssetId: string; type: 'image' | 'audio' },
): Promise<{ storyId: string; alias: string; entry: StoryAssetEntry }> {
  return post(`/admin/content/stories/${storyId}/assets`, data)
}

export function removeStoryAsset(storyId: string, alias: string): Promise<{ storyId: string; alias: string; removed: boolean }> {
  return _delete(`/admin/content/stories/${storyId}/assets/${alias}`)
}

// ─── Listening Pipeline ──────────────────────────────────────

/** Transcript segment returned from listening pipeline */
export interface ListeningTranscriptSegment {
  text: string
  translation?: string
  startMs: number
  endMs: number
  words?: Array<{ token: string; startMs: number; endMs: number }>
}

/** Flow A: Upload article text → TTS → whisper fallback → sentence segmentation */
export interface ListeningPipelineTextResult {
  assetId: string
  url: string
  mimeType: string
  transcript: ListeningTranscriptSegment[]
  provider: string
  model: string
  voiceId?: string | null
}

export function listeningPipelineFromText(data: {
  text: string
  provider: string
  model: string
  voiceId?: string
  params?: Record<string, unknown>
  forceWhisperTimestamps?: boolean
}): Promise<ListeningPipelineTextResult> {
  return post('/admin/content/listening/pipeline/text', data)
}

export interface ListeningPipelineEnqueueResult {
  id: string
  bullJobId?: string
  reused?: boolean
  title?: string
  status?: string
}

/** Enqueue Flow A into task center; writes mediaAssetId + transcript to the topic when done. */
export function enqueueListeningPipelineFromText(data: {
  topicId: string
  text: string
  provider: string
  model: string
  voiceId?: string
  params?: Record<string, unknown>
  forceWhisperTimestamps?: boolean
  sttProviderId?: string
}): Promise<ListeningPipelineEnqueueResult> {
  return post('/admin/content/listening/pipeline/text/enqueue', data)
}

/** 听力字幕：走大模型管理当前激活 LLM，同步翻译（适合单句） */
export async function translateListeningTranscript(sentences: string[]): Promise<{ translations: string[] }> {
  const result = await post<any>('/admin/content/listening/translate-transcript', { sentences }, {
    timeout: 230_000,
  })
  const translations = Array.isArray(result?.translations)
    ? result.translations
    : Array.isArray(result?.data?.translations)
      ? result.data.translations
      : Array.isArray(result)
        ? result
        : []
  return { translations: translations.map((item: unknown) => String(item ?? '').trim()) }
}

/** 听力字幕批量翻译入队任务中心，完成后回写话题 transcript */
export function enqueueListeningTranslateTranscript(data: {
  topicId: string
  onlyMissing?: boolean
  transcript?: ListeningTranscriptSegment[]
}): Promise<ListeningPipelineEnqueueResult> {
  return post('/admin/content/listening/translate-transcript/enqueue', data)
}

/** Flow B: Upload audio file → STT → sentence segmentation */
export interface ListeningPipelineAudioResult {
  assetId: string
  url: string
  mimeType: string
  transcript: ListeningTranscriptSegment[]
}

export async function listeningPipelineFromAudio(
  audioFile: File | Blob,
  language?: string,
  sttProviderId?: string,
): Promise<ListeningPipelineAudioResult> {
  const form = new FormData()
  form.append('audio', audioFile, (audioFile as File).name || 'audio.mp3')
  if (language) form.append('language', language)
  if (sttProviderId) form.append('sttProviderId', sttProviderId)
  // Use raw axios instance for multipart (Content-Type must not be forced to JSON)
  const { default: instance } = await import('@/lib/request')
  return instance.post('/admin/content/listening/pipeline/audio', form, {
    headers: { 'Content-Type': 'multipart/form-data' },
    timeout: 300_000,
  }) as any
}

/** Enqueue Flow B into task center after uploading audio to COS. */
export async function enqueueListeningPipelineFromAudio(
  topicId: string,
  audioFile: File | Blob,
  language?: string,
  sttProviderId?: string,
): Promise<ListeningPipelineEnqueueResult> {
  const form = new FormData()
  form.append('audio', audioFile, (audioFile as File).name || 'audio.mp3')
  form.append('topicId', topicId)
  if (language) form.append('language', language)
  if (sttProviderId) form.append('sttProviderId', sttProviderId)
  const { default: instance } = await import('@/lib/request')
  return instance.post('/admin/content/listening/pipeline/audio/enqueue', form, {
    headers: { 'Content-Type': 'multipart/form-data' },
    timeout: 120_000,
  }) as any
}

/** Enqueue Flow B using an already-uploaded audio asset (no re-upload). */
export async function enqueueListeningPipelineFromExistingAudio(
  topicId: string,
  assetId: string,
  language?: string,
  sttProviderId?: string,
): Promise<ListeningPipelineEnqueueResult> {
  return post('/admin/content/listening/pipeline/audio/enqueue-from-asset', {
    topicId,
    assetId,
    language,
    sttProviderId,
  })
}

export interface NqtrActivity {
  id: string
  key: string
  title: string
  minutes: number
  startMinute?: number | null
  endMinute?: number | null
  timeFrom?: number | null
  timeTo?: number | null
  trigger: 'click' | 'auto'
  inkScriptId?: string | null
  iconUrl?: string | null
  availableFromDate?: number | null
  availableUntilDate?: number | null
  questId?: string | null
  questAction?: 'start' | 'continue' | null
  hiddenFlag?: string | null
  disabledFlag?: string | null
  roomLinks?: { roomId: string }[]
}

export interface NqtrCommitment {
  id: string
  key: string
  characterId: string
  roomId: string
  startMinute: number
  endMinute: number
  timeFrom?: number | null
  timeTo?: number | null
  priority: number
  trigger: 'click' | 'auto'
  inkScriptId?: string | null
  imageUrl?: string | null
  slotImages?: Record<string, string> | null
  questId?: string | null
  questAction?: 'start' | 'continue' | null
  character?: { id: string; displayName: string }
  room?: { id: string; displayName: string; location?: { displayName: string } | null }
}

export interface NqtrQuestStageAction {
  id?: string
  sortOrder?: number
  kind: 'add_activity' | 'add_commitment'
  phase?: 'on_start' | 'on_continue'
  activityId?: string | null
  commitmentId?: string | null
  roomId?: string | null
}

export interface NqtrQuestStage {
  id?: string
  stageKey: string
  title: string
  description?: string | null
  sortOrder?: number
  deltaDays?: number | null
  startNote?: string | null
  requiredFlags?: Record<string, string | number | boolean> | null
  actions?: NqtrQuestStageAction[]
}

export interface NqtrQuest {
  id: string
  key: string
  title: string
  summary?: string | null
  imageUrl?: string | null
  stages: NqtrQuestStage[]
}

export function listActivities(sceneId: string, chapterId?: string): Promise<NqtrActivity[]> {
  return get('/admin/content/activities', { sceneId, ...(chapterId ? { chapterId } : {}) })
}
export function createActivity(data: Partial<NqtrActivity> & { roomIds?: string[] }): Promise<NqtrActivity> {
  return post('/admin/content/activities', data)
}
export function updateActivity(id: string, data: Partial<NqtrActivity> & { roomIds?: string[] }): Promise<NqtrActivity> {
  return patch(`/admin/content/activities/${id}`, data)
}
export function deleteActivity(id: string): Promise<void> {
  return _delete(`/admin/content/activities/${id}`)
}

export function listCommitments(sceneId: string, chapterId?: string): Promise<NqtrCommitment[]> {
  return get('/admin/content/commitments', { sceneId, ...(chapterId ? { chapterId } : {}) })
}
export function createCommitment(data: Partial<NqtrCommitment>): Promise<NqtrCommitment> {
  return post('/admin/content/commitments', data)
}
export function updateCommitment(id: string, data: Partial<NqtrCommitment>): Promise<NqtrCommitment> {
  return patch(`/admin/content/commitments/${id}`, data)
}
export function deleteCommitment(id: string): Promise<void> {
  return _delete(`/admin/content/commitments/${id}`)
}

export function listQuests(sceneId: string, chapterId?: string): Promise<NqtrQuest[]> {
  return get('/admin/content/quests', { sceneId, ...(chapterId ? { chapterId } : {}) })
}
export function createQuest(data: Partial<NqtrQuest>): Promise<NqtrQuest> {
  return post('/admin/content/quests', data)
}
export function updateQuest(id: string, data: Partial<NqtrQuest>): Promise<NqtrQuest> {
  return patch(`/admin/content/quests/${id}`, data)
}
export function deleteQuest(id: string): Promise<void> {
  return _delete(`/admin/content/quests/${id}`)
}

export interface NqtrChapter {
  id: string
  sceneId: string
  sortOrder: number
  title: string
  summary?: string | null
  teachingMarkdown?: string | null
  characters: { characterId: string }[]
  locations: { locationId: string }[]
  coreChunks?: { id: string; chunkId?: string; chunk?: Chunk }[]
  coreVocabularies?: { id: string; vocabId?: string; vocab?: Vocabulary }[]
  corePatterns?: { id: string; patternId?: string; pattern?: SentencePatternFull }[]
}

export function listNqtrChapters(sceneId: string): Promise<NqtrChapter[]> {
  return get('/admin/content/nqtr-chapters', { sceneId })
}
export function createNqtrChapter(data: {
  sceneId: string
  title: string
  summary?: string
  teachingMarkdown?: string | null
  characterIds?: string[]
  locationIds?: string[]
  vocabIds?: string[]
  chunkIds?: string[]
  patternIds?: string[]
}): Promise<NqtrChapter> {
  return post('/admin/content/nqtr-chapters', data)
}
export function updateNqtrChapter(id: string, data: {
  title?: string
  summary?: string | null
  teachingMarkdown?: string | null
  characterIds?: string[]
  locationIds?: string[]
  vocabIds?: string[]
  chunkIds?: string[]
  patternIds?: string[]
}): Promise<NqtrChapter> {
  return patch(`/admin/content/nqtr-chapters/${id}`, data)
}
export function deleteNqtrChapter(id: string): Promise<void> {
  return _delete(`/admin/content/nqtr-chapters/${id}`)
}

export type { NqtrSave, NqtrSaveWrite } from '@/features/nqtr/api/nqtr-save-api'
export { readNqtrSave, writeNqtrSave } from '@/features/nqtr/api/nqtr-save-api'
