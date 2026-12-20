import { createFileAssetReference, fileAssetIdFromUrl } from '@/lib/file-asset-reference'
import { normalizeDialogueMatch, parseTeachingDialogueSections, type TeachingDialogueItem } from '@/lib/dialogue-markdown'

export interface TeachingDialogueSpeakerBind {
  characterId: string
  displayName?: string
  avatarUrl?: string | null
}

export interface TeachingDialogueClip {
  index: number
  speaker: string
  kind: 'speech' | 'narration'
  text: string
  assetId: string
  url?: string
}

export interface TeachingDialogueConfig {
  speakers: Record<string, TeachingDialogueSpeakerBind>
  clips?: TeachingDialogueClip[]
  generatedAt?: string
}

export function readTeachingDialogueConfig(contentConfig: unknown): TeachingDialogueConfig | null {
  if (!contentConfig || typeof contentConfig !== 'object') return null
  const value = (contentConfig as { teachingDialogue?: unknown }).teachingDialogue
  if (!value || typeof value !== 'object') return null
  const speakers = (value as TeachingDialogueConfig).speakers
  if (!speakers || typeof speakers !== 'object') return { speakers: {}, clips: (value as TeachingDialogueConfig).clips }
  return value as TeachingDialogueConfig
}

export function matchCharacterBySpeakerName<T extends { name: string; displayName: string }>(speaker: string, characters: T[]) {
  const key = speaker.trim().toLowerCase()
  return characters.find((character) => character.displayName.trim().toLowerCase() === key)
    ?? characters.find((character) => character.name.trim().toLowerCase() === key)
    ?? null
}

export function speechSpeakersFromMarkdown(markdown: string) {
  const speakers: string[] = []
  for (const section of parseTeachingDialogueSections(markdown)) {
    for (const item of section.items) {
      if (item.kind !== 'speech' || !item.speaker || speakers.includes(item.speaker)) continue
      speakers.push(item.speaker)
    }
  }
  return speakers
}

export function bindTeachingDialogueSpeakers(
  markdown: string,
  characters: Array<{ id: string; name: string; displayName: string; avatarUrl?: string | null }>,
) {
  const binds: Record<string, TeachingDialogueSpeakerBind> = {}
  for (const speaker of speechSpeakersFromMarkdown(markdown)) {
    const character = matchCharacterBySpeakerName(speaker, characters)
    if (!character) continue
    binds[speaker] = {
      characterId: character.id,
      displayName: character.displayName || character.name,
      avatarUrl: character.avatarUrl,
    }
  }
  return binds
}

export function resolveTeachingDialogueConfig(
  markdown: string,
  contentConfig: unknown,
  characters: Array<{ id: string; name: string; displayName: string; avatarUrl?: string | null }>,
): TeachingDialogueConfig | null {
  const current = readTeachingDialogueConfig(contentConfig)
  const speakers = {
    ...(current?.speakers ?? {}),
    ...bindTeachingDialogueSpeakers(markdown, characters),
  }
  if (!Object.keys(speakers).length && !current?.clips?.length) return current
  return {
    speakers,
    clips: current?.clips,
    generatedAt: current?.generatedAt,
  }
}

export function teachingDialogueDisplayName(config: TeachingDialogueConfig | null | undefined, speaker: string) {
  return config?.speakers?.[speaker]?.displayName?.trim() || speaker
}

export function teachingDialogueAvatarUrl(config: TeachingDialogueConfig | null | undefined, speaker: string) {
  return config?.speakers?.[speaker]?.avatarUrl?.trim() || ''
}

export function teachingDialogueClip(config: TeachingDialogueConfig | null | undefined, item: TeachingDialogueItem, occurrence: number) {
  const clips = config?.clips ?? []
  const matched = clips.filter((clip) => (
    clip.kind === item.kind
    && clip.speaker === item.speaker
    && normalizeDialogueMatch(clip.text) === normalizeDialogueMatch(item.text)
  ))
  const clip = matched[occurrence] ?? clips.find((entry) => entry.index === occurrence && entry.speaker === item.speaker)
  if (!clip) return null
  const assetId = clip.assetId?.trim() || fileAssetIdFromUrl(clip.url) || ''
  if (!assetId && !clip.url) return null
  return {
    ...clip,
    assetId,
    url: clip.url?.trim() || (assetId ? createFileAssetReference(assetId) : ''),
  }
}

export function teachingDialogueClipUrl(config: TeachingDialogueConfig | null | undefined, item: TeachingDialogueItem, occurrence: number) {
  return teachingDialogueClip(config, item, occurrence)?.url ?? ''
}

export function withTeachingDialogueConfig(contentConfig: unknown, teachingDialogue: TeachingDialogueConfig) {
  const current = contentConfig && typeof contentConfig === 'object' ? contentConfig as Record<string, unknown> : {}
  return { ...current, teachingDialogue }
}
