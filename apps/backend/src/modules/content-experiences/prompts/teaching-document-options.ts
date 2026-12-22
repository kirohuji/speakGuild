export const TEACHING_DOCUMENT_LENGTHS = ['brief', 'standard', 'full'] as const;

export type TeachingDocumentLength = (typeof TEACHING_DOCUMENT_LENGTHS)[number];

export type TeachingDocumentKind = 'dialogue' | 'writing' | 'translation' | 'reading' | 'listening';

export const TEACHING_DOCUMENT_SECTIONS = {
  translation: [
    { id: 'expressions', label: '核心表达与搭配' },
    { id: 'grammar', label: '关键句型与语法' },
    { id: 'errors', label: '常见表达错误' },
  ],
  writing: [
    { id: 'framework', label: '写作框架' },
    { id: 'expressions', label: '核心表达与搭配' },
    { id: 'patterns', label: '关键句型与语言选择' },
    { id: 'sample', label: '示范写作与语言拆解' },
  ],
  reading: [
    { id: 'overview', label: '文章概述' },
    { id: 'sentences', label: '文章结构与关键句解析' },
    { id: 'vocabulary', label: '核心词汇与表达' },
  ],
  listening: [
    { id: 'overview', label: '听力概述' },
    { id: 'sentences', label: '逐句精听与表达解析' },
    { id: 'vocabulary', label: '核心词汇与表达' },
  ],
  dialogue: [
    { id: 'chapters', label: '知识章节' },
    { id: 'cases', label: '综合 Case' },
    { id: 'summary', label: '核心表达总结' },
    { id: 'insights', label: '重要使用见解' },
  ],
} as const;

export type TeachingDocumentGenerateOptions = {
  length?: TeachingDocumentLength;
  instruction?: string;
  sections?: string[];
};

export function resolveTeachingDocumentLength(
  value: unknown,
  fallback: TeachingDocumentLength = 'standard',
): TeachingDocumentLength {
  return TEACHING_DOCUMENT_LENGTHS.includes(value as TeachingDocumentLength)
    ? (value as TeachingDocumentLength)
    : fallback;
}

export function teachingDocumentLengthLabel(length: TeachingDocumentLength): string {
  if (length === 'brief') return '精简';
  if (length === 'full') return '完整';
  return '适中';
}

export function normalizeTeachingDocumentInstruction(value: unknown): string {
  return String(value ?? '').trim().slice(0, 2000);
}

export function resolveTeachingDocumentSections(kind: TeachingDocumentKind, sections?: unknown): string[] {
  const allowed = TEACHING_DOCUMENT_SECTIONS[kind].map((item) => item.id);
  const requested = Array.isArray(sections)
    ? sections.map((item) => String(item ?? '').trim()).filter(Boolean)
    : [];
  const selected = [...new Set(requested.filter((item) => (allowed as string[]).includes(item)))];
  return selected.length ? selected : [...allowed];
}

export function hasTeachingDocumentSection(sections: string[], id: string): boolean {
  return sections.includes(id);
}

export function teachingDocumentSectionLabels(kind: TeachingDocumentKind, sections: string[]): string[] {
  return TEACHING_DOCUMENT_SECTIONS[kind]
    .filter((item) => sections.includes(item.id))
    .map((item) => item.label);
}

export function teachingDocumentMinChars(
  kind: TeachingDocumentKind,
  length: TeachingDocumentLength,
  scope?: 'sentence' | 'article',
  sections?: string[],
): number {
  let base = 600;
  if (kind === 'dialogue') base = length === 'brief' ? 220 : length === 'full' ? 400 : 300;
  else if (kind === 'writing') base = length === 'brief' ? 1000 : length === 'full' ? 2200 : 1500;
  else if (kind === 'translation') {
    if (scope === 'article') base = length === 'brief' ? 700 : length === 'full' ? 1600 : 1100;
    else base = length === 'brief' ? 400 : length === 'full' ? 1200 : 800;
  } else if (kind === 'reading') base = length === 'brief' ? 500 : 800;
  else base = length === 'brief' ? 400 : 600;

  const total = TEACHING_DOCUMENT_SECTIONS[kind].length;
  const selected = sections?.length ? sections.length : total;
  return Math.max(180, Math.round(base * Math.max(0.35, selected / total)));
}

/** 把篇幅档位、勾选章节和管理员补充要求写进提示词。 */
export function buildTeachingDocumentControlBlock(input: {
  kind: TeachingDocumentKind;
  length: TeachingDocumentLength;
  instruction?: string;
  sections?: string[];
  lengthHint: string;
}): string {
  const extra = normalizeTeachingDocumentInstruction(input.instruction);
  const sections = resolveTeachingDocumentSections(input.kind, input.sections);
  const selectedLabels = teachingDocumentSectionLabels(input.kind, sections);
  const omittedLabels = TEACHING_DOCUMENT_SECTIONS[input.kind]
    .filter((item) => !sections.includes(item.id))
    .map((item) => item.label);

  return [
    '## 本次生成控制',
    '',
    `篇幅档位：${teachingDocumentLengthLabel(input.length)}。`,
    input.lengthHint,
    `本次只生成这些章节：${selectedLabels.join('、')}。`,
    omittedLabels.length ? `不要生成这些未勾选章节：${omittedLabels.join('、')}。` : '已勾选全部默认章节。',
    '只讲本题真正用得上的内容。材料少就写短，不要为了凑结构、凑条目或凑字数扩写。',
    '学的是英语本身。先讲清说法的意思、场景用法和可迁移例句。语法有用，它是对已经见过的说法做归纳总结：说法讲完后，可用一两句点出规律。不要先抛时态名称、从句分类或公式，再围着术语展开讲解。章节名可以保留「关键句型与语法」。',
    '文风按专业教学讲义写：简洁、准确、克制。释义只写意思和必要用法，一般一句即可。小节标题用具体说法或语言点，例如 by the time...。不要把提示词里的教学理念写进正文，不要出现「英语怎么想」「脑子里先抓住」「英语会这样想」「整块带走」「内化」这类说明。不要口语评论、感叹或解释性闲话。不要为每个简单词补「比……更口语」「和……无关」这类多余辨析。',
    extra
      ? `\n管理员补充要求（优先于默认篇幅与示例结构；不得把这些要求复述进文档）：\n${extra}`
      : '',
  ].filter(Boolean).join('\n');
}
