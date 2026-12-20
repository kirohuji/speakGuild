const NARRATION_SPEAKERS = new Set(['旁白', '场景', '叙述', 'narrator', 'narration']);
const CJK_CHAR = /[\u3400-\u9fff]/;

export interface TeachingDialogueItem {
  kind: 'speech' | 'narration';
  speaker: string;
  text: string;
}

export interface TeachingDialogueSectionScript {
  title: string;
  items: TeachingDialogueItem[];
}

export interface TeachingDialogueSpeakerBind {
  characterId: string;
  displayName?: string;
  avatarUrl?: string | null;
}

export interface TeachingDialogueClip {
  index: number;
  speaker: string;
  kind: 'speech' | 'narration';
  text: string;
  assetId: string;
}

export interface TeachingDialogueConfig {
  speakers: Record<string, TeachingDialogueSpeakerBind>;
  clips?: TeachingDialogueClip[];
  generatedAt?: string;
}

function markdownPlain(value: string) {
  return value
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/[*_`~]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function headingFromMarkdown(line: string) {
  const match = line.match(/^\s*(#{1,6})\s+(.+?)\s*#*\s*$/);
  if (!match) return null;
  return { level: match[1]!.length, title: markdownPlain(match[2] ?? '') };
}

function splitMarkdownTableRow(line: string) {
  const trimmed = line.trim();
  if (!trimmed.startsWith('|')) return null;
  return trimmed.replace(/^\|/, '').replace(/\|$/, '').split('|').map((cell) => cell.trim());
}

function isMarkdownTableSeparator(cells: string[]) {
  return cells.length > 0 && cells.every((cell) => /^:?-{3,}:?$/.test(cell.replace(/\s+/g, '')));
}

function isDialogueHeaders(headers: string[]) {
  if (headers.length !== 2) return false;
  return headers[0] === '角色' && headers[1]!.includes('对话');
}

function isNarrationSpeaker(speaker: string) {
  return NARRATION_SPEAKERS.has(markdownPlain(speaker).toLowerCase());
}

function isComprehensiveDialogueHeading(text: string) {
  return /综合对话/.test(markdownPlain(text));
}

function stripNarrationLabel(text: string) {
  return markdownPlain(text).replace(/^(场景|旁白|叙述)\s*[:：]\s*/, '');
}

function splitDialogueBilingual(text: string) {
  const normalized = text.replace(/\r/g, '').replace(/<br\s*\/?>/gi, '\n').trim();
  if (!normalized) return { english: '', chinese: '' };
  const lines = normalized.split('\n').map((line) => line.trim()).filter(Boolean);
  if (lines.length >= 2) {
    const first = lines[0]!;
    const rest = lines.slice(1).join('\n');
    if (!CJK_CHAR.test(first) || CJK_CHAR.test(rest)) {
      return { english: first, chinese: rest };
    }
  }
  const index = normalized.search(CJK_CHAR);
  if (index > 0) {
    return {
      english: normalized.slice(0, index).replace(/[\s:：-]+$/, '').trim(),
      chinese: normalized.slice(index).trim(),
    };
  }
  return { english: normalized, chinese: '' };
}

export function parseTeachingDialogueSections(markdown: string): TeachingDialogueSectionScript[] {
  const lines = markdown.replace(/\r/g, '').split('\n');
  const sections: TeachingDialogueSectionScript[] = [];
  let current: TeachingDialogueSectionScript | null = null;
  let currentLevel = 0;
  let fence: '`' | '~' | null = null;

  const closeIfHeading = (level: number) => {
    if (current && level && level <= currentLevel) {
      if (current.items.length) sections.push(current);
      current = null;
      currentLevel = 0;
    }
  };

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? '';
    const fenceMatch = line.match(/^\s*(`{3,}|~{3,})/);
    if (fenceMatch) {
      const marker = fenceMatch[1]![0] as '`' | '~';
      fence = fence === marker ? null : fence ?? marker;
      continue;
    }
    if (fence) continue;

    const heading = headingFromMarkdown(line);
    if (heading) {
      closeIfHeading(heading.level);
      if (isComprehensiveDialogueHeading(heading.title)) {
        current = { title: heading.title, items: [] };
        currentLevel = heading.level;
      }
      continue;
    }

    if (!current) continue;

    const plain = markdownPlain(line);
    if (/^(场景|旁白|叙述)\s*[:：]/.test(plain)) {
      const speaker = plain.match(/^(场景|旁白|叙述)/)?.[1] ?? '旁白';
      const text = stripNarrationLabel(line);
      if (text) current.items.push({ kind: 'narration', speaker, text });
      continue;
    }

    const headerCells = splitMarkdownTableRow(line);
    if (!headerCells || !isDialogueHeaders(headerCells.map(markdownPlain))) continue;
    const separator = splitMarkdownTableRow(lines[index + 1] ?? '');
    if (!separator || !isMarkdownTableSeparator(separator)) continue;
    index += 1;
    while (index + 1 < lines.length) {
      const row = splitMarkdownTableRow(lines[index + 1] ?? '');
      if (!row) break;
      index += 1;
      const speaker = markdownPlain(row[0] ?? '');
      const content = (row[1] ?? '').replace(/<br\s*\/?>/gi, '\n').trim();
      if (!speaker || !content) continue;
      if (isNarrationSpeaker(speaker)) {
        current.items.push({ kind: 'narration', speaker, text: markdownPlain(content) });
        continue;
      }
      const bilingual = splitDialogueBilingual(content);
      current.items.push({
        kind: 'speech',
        speaker,
        text: markdownPlain(bilingual.english || content),
      });
    }
  }

  if (current?.items.length) sections.push(current);
  return sections;
}

export function flattenTeachingDialogueItems(markdown: string) {
  return parseTeachingDialogueSections(markdown).flatMap((section) => section.items);
}

export function speechSpeakersFromMarkdown(markdown: string) {
  const speakers: string[] = [];
  for (const item of flattenTeachingDialogueItems(markdown)) {
    if (item.kind !== 'speech' || !item.speaker || speakers.includes(item.speaker)) continue;
    speakers.push(item.speaker);
  }
  return speakers;
}

export function matchCharacterBySpeakerName<T extends { name: string; displayName: string }>(speaker: string, characters: T[]) {
  const key = speaker.trim().toLowerCase();
  return characters.find((character) => character.displayName.trim().toLowerCase() === key)
    ?? characters.find((character) => character.name.trim().toLowerCase() === key)
    ?? null;
}

export function readTeachingDialogueConfig(contentConfig: unknown): TeachingDialogueConfig {
  if (!contentConfig || typeof contentConfig !== 'object') return { speakers: {} };
  const value = (contentConfig as { teachingDialogue?: TeachingDialogueConfig }).teachingDialogue;
  if (!value || typeof value !== 'object') return { speakers: {} };
  return {
    speakers: value.speakers && typeof value.speakers === 'object' ? value.speakers : {},
    clips: Array.isArray(value.clips) ? value.clips : [],
    generatedAt: value.generatedAt,
  };
}

export function mergeTeachingDialogueConfig(contentConfig: unknown, teachingDialogue: TeachingDialogueConfig) {
  const current = contentConfig && typeof contentConfig === 'object' ? { ...(contentConfig as Record<string, unknown>) } : {};
  return JSON.parse(JSON.stringify({ ...current, teachingDialogue }));
}
