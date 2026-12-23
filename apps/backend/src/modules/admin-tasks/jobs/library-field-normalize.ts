import { normalizeBroadIpa } from '../../dictionary/dictionary-ipa.util';

const POS_ALIAS: Record<string, string> = {
  n: 'n.',
  noun: 'n.',
  名词: 'n.',
  v: 'v.',
  verb: 'v.',
  动词: 'v.',
  adj: 'adj.',
  adjective: 'adj.',
  形容词: 'adj.',
  adv: 'adv.',
  adverb: 'adv.',
  副词: 'adv.',
  pron: 'pron.',
  pronoun: 'pron.',
  代词: 'pron.',
  prep: 'prep.',
  preposition: 'prep.',
  介词: 'prep.',
  conj: 'conj.',
  conjunction: 'conj.',
  连词: 'conj.',
  interj: 'interj.',
  interjection: 'interj.',
  感叹词: 'interj.',
  num: 'num.',
  numeral: 'num.',
  数词: 'num.',
  det: 'det.',
  determiner: 'det.',
  限定词: 'det.',
  art: 'art.',
  article: 'art.',
  冠词: 'art.',
  phr: 'phr.',
  phrase: 'phr.',
  短语: 'phr.',
  other: 'phr.',
  'modal v': 'modal v.',
  modal: 'modal v.',
  情态动词: 'modal v.',
};

const POS_HEAD = /^(modal\s*v\.?|n(?:oun)?\.?|v(?:erb)?\.?|adj(?:ective)?\.?|adv(?:erb)?\.?|pron(?:oun)?\.?|prep(?:osition)?\.?|conj(?:unction)?\.?|interj(?:ection)?\.?|num(?:eral)?\.?|det(?:erminer)?\.?|art(?:icle)?\.?|phr(?:ase)?\.?|other\.?|名词|动词|形容词|副词|代词|介词|连词|感叹词|数词|限定词|冠词|短语|情态动词)\s*[:：]?\s*/i;

const EXAMPLE_LEVELS = new Set(['basic', 'intermediate', 'advanced']);
const EXAMPLE_LEVEL_ALIAS: Record<string, string> = {
  a2: 'basic',
  elementary: 'basic',
  beginner: 'basic',
  b1: 'intermediate',
  b2: 'advanced',
};

type ExampleLike = {
  id?: string;
  en?: string | null;
  zh?: string | null;
  level?: string | null;
  note?: string | null;
  audioUrl?: string | null;
  sortOrder?: number;
};

function canonicalPos(raw: string): string {
  const key = raw.trim().toLowerCase().replace(/\.$/, '').replace(/\s+/g, ' ');
  return POS_ALIAS[key] ?? POS_ALIAS[raw.trim()] ?? '';
}

function collapseSpaces(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

function changed(current: string, next: string): boolean {
  return Boolean(next) && next !== current.trim();
}

/** 词汇中文释义：词性缩写、other→phr.、义项用；、不同词性用 / 。不补缺失词性。 */
export function alignVocabularyMeaning(raw: string | null | undefined): string {
  const source = collapseSpaces(raw ?? '');
  if (!source) return '';
  return source
    .split(/\s*[\/／]\s*/)
    .map((group) => {
      const senses = group.split(/\s*[;；]\s*/).map((item) => item.trim()).filter(Boolean);
      if (!senses.length) return '';
      const match = senses[0].match(POS_HEAD);
      const pos = match ? canonicalPos(match[1]) : '';
      const first = match ? senses[0].slice(match[0].length).trim() : senses[0];
      const body = [first, ...senses.slice(1)].filter(Boolean).join('；');
      return pos ? `${pos} ${body}`.trim() : body;
    })
    .filter(Boolean)
    .join(' / ');
}

/** 句块/句式中文释义只整理空白和同义分隔，不改写译法。 */
export function alignTextMeaning(raw: string | null | undefined): string {
  return collapseSpaces(raw ?? '').replace(/\s*[;；]\s*/g, '；');
}

function alignDefinitionEntry(entry: string): string {
  let text = collapseSpaces(entry);
  if (!text) return '';
  const posMatch = text.match(POS_HEAD);
  const pos = posMatch ? canonicalPos(posMatch[1]) : '';
  if (posMatch) text = text.slice(posMatch[0].length).trim();
  const translated = text.match(/\s*(?:\[([^\]]+)\]|【([^】]+)】|（([^）]+)）|\(([^)]+)\))\s*$/);
  const zh = (translated?.[1] ?? translated?.[2] ?? translated?.[3] ?? translated?.[4] ?? '').trim();
  if (translated && /[\u3400-\u9fff]/.test(zh)) {
    text = `${text.slice(0, translated.index).trim()}  [${zh}]`;
  }
  return pos ? `${pos}: ${text}`.replace(/:\s*:/, ':') : text;
}

/** 英文释义按「词性: 英文  [中文]」整理，条目之间用 ; 连接。 */
export function alignDefinitionEn(raw: string | null | undefined): string {
  const source = (raw ?? '').trim();
  if (!source) return '';
  const parts = source.includes('; ') ? source.split('; ') : source.split(/\s*[;；]\s*/);
  return parts.map(alignDefinitionEntry).filter(Boolean).join('; ');
}

function alignExampleLevel(level: string | null | undefined): string | undefined {
  const text = (level ?? '').trim();
  if (!text) return undefined;
  if (EXAMPLE_LEVELS.has(text)) return text;
  return EXAMPLE_LEVEL_ALIAS[text.toLowerCase()] ?? text;
}

export function alignExamples<T extends ExampleLike>(value: unknown): T[] {
  if (!Array.isArray(value)) return [];
  return value.map((example) => {
    const row = example && typeof example === 'object' ? example as T : {} as T;
    const next = { ...row };
    if (typeof row.en === 'string') next.en = collapseSpaces(row.en);
    if (typeof row.zh === 'string') next.zh = collapseSpaces(row.zh);
    const level = alignExampleLevel(row.level);
    if (level) next.level = level;
    return next;
  });
}

function exampleSnapshot(value: unknown) {
  return (Array.isArray(value) ? value as ExampleLike[] : []).map((example) => ({
    en: typeof example?.en === 'string' ? example.en : '',
    zh: typeof example?.zh === 'string' ? example.zh : '',
    level: typeof example?.level === 'string' ? example.level : '',
  }));
}

export function examplesNeedNormalize(value: unknown): boolean {
  if (!Array.isArray(value) || value.length === 0) return false;
  return JSON.stringify(exampleSnapshot(value)) !== JSON.stringify(exampleSnapshot(alignExamples(value)));
}

export function alignPhonetic(raw: string | null | undefined): string {
  const text = (raw ?? '').trim();
  if (!text) return '';
  return normalizeBroadIpa(text) ?? text;
}

export function buildPronunciationNormalizePatch(
  row: { phoneticUs?: string | null; phoneticUk?: string | null },
): Partial<Record<'phoneticUs' | 'phoneticUk', string>> {
  const data: Partial<Record<'phoneticUs' | 'phoneticUk', string>> = {};
  const us = alignPhonetic(row.phoneticUs);
  const uk = alignPhonetic(row.phoneticUk);
  if (changed(row.phoneticUs ?? '', us)) data.phoneticUs = us;
  if (changed(row.phoneticUk ?? '', uk)) data.phoneticUk = uk;
  return data;
}

export function alignDifficulty(raw: string | null | undefined): string {
  const text = (raw ?? '').trim();
  const match = text.match(/^(?:l|L)?\s*([1-5])$/);
  return match ? `L${match[1]}` : text;
}

export function meaningNeedsNormalize(meaning: string | null | undefined, kind: 'vocabulary' | 'text'): boolean {
  const text = meaning?.trim() ?? '';
  if (!text) return false;
  const next = kind === 'vocabulary' ? alignVocabularyMeaning(text) : alignTextMeaning(text);
  return changed(text, next);
}

export function definitionNeedsNormalize(definitionEn: string | null | undefined): boolean {
  const text = definitionEn?.trim() ?? '';
  if (!text) return false;
  return changed(text, alignDefinitionEn(text));
}

export function pronunciationMissing(
  row: { phoneticUs?: string | null; phoneticUk?: string | null; audioUsUrl?: string | null; audioUkUrl?: string | null },
): boolean {
  return !row.phoneticUs?.trim() || !row.phoneticUk?.trim() || !row.audioUsUrl?.trim() || !row.audioUkUrl?.trim();
}

export function pronunciationNeedsNormalize(
  row: { phoneticUs?: string | null; phoneticUk?: string | null; audioUsUrl?: string | null; audioUkUrl?: string | null },
): boolean {
  return pronunciationMissing(row) || Object.keys(buildPronunciationNormalizePatch(row)).length > 0;
}

export function difficultyNeedsNormalize(difficulty: string | null | undefined): boolean {
  const text = difficulty?.trim() ?? '';
  if (!text) return false;
  return changed(text, alignDifficulty(text));
}
