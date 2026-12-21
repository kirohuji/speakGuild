import { englishWordsMatch } from './english-material-match';

export type WarmupMaterialKind = 'vocab' | 'chunk' | 'pattern';

export type WarmupMaterialRef = {
  kind: WarmupMaterialKind;
  id: string;
  lemma: string;
};

export type WarmupMaterialPool = {
  vocabs?: Array<{ id?: string; word?: string }>;
  chunks?: Array<{ id?: string; text?: string }>;
  patterns?: Array<{ id?: string; pattern?: string }>;
};

type WarmupItemLike = Record<string, unknown> & {
  type?: string;
  kind?: string;
  chunk?: string;
  pattern?: string;
  vocabWord?: string;
  sourceText?: string;
  sourceKind?: string;
  materialId?: string;
  materialKind?: string;
  lemma?: string;
  materialRef?: WarmupMaterialRef | null;
};

const normalizeMaterialText = (value?: unknown) => String(value ?? '')
  .toLowerCase()
  .replace(/[’‘]/g, "'")
  .replace(/\s+/g, ' ')
  .trim();

const tokenizeMaterialWords = (value?: unknown) => normalizeMaterialText(value).match(/[a-z]+(?:'[a-z]+)?|\d+/g) ?? [];

const lemmaPhraseMatch = (left?: unknown, right?: unknown) => {
  const leftWords = tokenizeMaterialWords(left);
  const rightWords = tokenizeMaterialWords(right);
  if (!leftWords.length || leftWords.length !== rightWords.length) return false;
  return leftWords.every((word, index) => englishWordsMatch(word, rightWords[index]));
};

const poolEntryText = (kind: WarmupMaterialKind, pool: WarmupMaterialPool, id: string) => {
  if (kind === 'vocab') return pool.vocabs?.find((item) => item.id === id)?.word;
  if (kind === 'chunk') return pool.chunks?.find((item) => item.id === id)?.text;
  return pool.patterns?.find((item) => item.id === id)?.pattern;
};

const declaredTarget = (item: WarmupItemLike) => {
  if (item.type === 'chunk_substitution') return String(item.chunk ?? '').trim();
  if (item.type === 'pattern_drill') return String(item.pattern ?? '').trim();
  if (item.type === 'vocab_sentence_building') return String(item.vocabWord ?? '').trim();
  return String(item.sourceText ?? '').trim();
};

const preferredKinds = (item: WarmupItemLike): WarmupMaterialKind[] => {
  if (item.type === 'chunk_substitution') return item.kind === 'word' ? ['vocab', 'chunk'] : ['chunk', 'vocab'];
  if (item.type === 'pattern_drill') return ['pattern'];
  if (item.type === 'vocab_sentence_building') return ['vocab'];
  if (item.sourceKind === 'vocab' || item.sourceKind === 'chunk' || item.sourceKind === 'pattern') {
    return [item.sourceKind];
  }
  if (item.materialKind === 'vocab' || item.materialKind === 'chunk' || item.materialKind === 'pattern') {
    return [item.materialKind];
  }
  return ['vocab', 'chunk', 'pattern'];
};

const findExactPoolMaterial = (
  kind: WarmupMaterialKind,
  text: string,
  pool: WarmupMaterialPool,
): WarmupMaterialRef | null => {
  const needle = normalizeMaterialText(text);
  if (!needle) return null;
  const entries = kind === 'vocab'
    ? (pool.vocabs ?? []).flatMap((item) => (item.id && item.word ? [{ id: item.id, lemma: item.word }] : []))
    : kind === 'chunk'
      ? (pool.chunks ?? []).flatMap((item) => (item.id && item.text ? [{ id: item.id, lemma: item.text }] : []))
      : (pool.patterns ?? []).flatMap((item) => (item.id && item.pattern ? [{ id: item.id, lemma: item.pattern }] : []));
  const exact = entries.find((entry) => normalizeMaterialText(entry.lemma) === needle);
  return exact ? { kind, id: exact.id, lemma: exact.lemma } : null;
};

const findPoolMaterial = (
  kind: WarmupMaterialKind,
  text: string,
  pool: WarmupMaterialPool,
): WarmupMaterialRef | null => {
  const needle = normalizeMaterialText(text);
  if (!needle) return null;
  const entries = kind === 'vocab'
    ? (pool.vocabs ?? []).flatMap((item) => (item.id && item.word ? [{ id: item.id, lemma: item.word }] : []))
    : kind === 'chunk'
      ? (pool.chunks ?? []).flatMap((item) => (item.id && item.text ? [{ id: item.id, lemma: item.text }] : []))
      : (pool.patterns ?? []).flatMap((item) => (item.id && item.pattern ? [{ id: item.id, lemma: item.pattern }] : []));

  const exact = entries.find((entry) => normalizeMaterialText(entry.lemma) === needle);
  if (exact) return { kind, id: exact.id, lemma: exact.lemma };
  const lemmaHit = entries.find((entry) => lemmaPhraseMatch(entry.lemma, text));
  return lemmaHit ? { kind, id: lemmaHit.id, lemma: lemmaHit.lemma } : null;
};

const readExistingRef = (item: WarmupItemLike): WarmupMaterialRef | null => {
  const nested = item.materialRef;
  if (nested?.id && nested.kind) {
    return { kind: nested.kind, id: String(nested.id), lemma: String(nested.lemma ?? '') };
  }
  if (item.materialId && (item.materialKind === 'vocab' || item.materialKind === 'chunk' || item.materialKind === 'pattern')) {
    return {
      kind: item.materialKind,
      id: String(item.materialId),
      lemma: String(item.lemma ?? declaredTarget(item)),
    };
  }
  return null;
};

const withDeclaredLemma = (item: WarmupItemLike, ref: WarmupMaterialRef) => {
  const next = {
    ...item,
    materialRef: ref,
    materialId: ref.id,
    materialKind: ref.kind,
    lemma: ref.lemma,
  };
  if (item.type === 'chunk_substitution') return { ...next, chunk: ref.lemma };
  if (item.type === 'pattern_drill') return { ...next, pattern: ref.lemma };
  if (item.type === 'vocab_sentence_building') return { ...next, vocabWord: ref.lemma };
  return { ...next, sourceText: ref.lemma, sourceKind: ref.kind };
};

export const attachWarmupMaterialRef = (item: WarmupItemLike, pool: WarmupMaterialPool) => {
  const existing = readExistingRef(item);
  if (existing) {
    const liveLemma = poolEntryText(existing.kind, pool, existing.id);
    if (liveLemma) return withDeclaredLemma(item, { ...existing, lemma: liveLemma });
  }

  const target = declaredTarget(item) || String(item.lemma ?? '').trim();
  if (target) {
    for (const kind of preferredKinds(item)) {
      const hit = findPoolMaterial(kind, target, pool);
      if (hit) return withDeclaredLemma(item, hit);
    }
  }
  return item;
};

export const attachWarmupMaterialRefs = (pipeline: unknown, pool: WarmupMaterialPool) => (
  (Array.isArray(pipeline) ? pipeline : []).map((item) => (
    item && typeof item === 'object' ? attachWarmupMaterialRef(item as WarmupItemLike, pool) : item
  ))
);

/** 有 materialRef 时按 id 认覆盖；老题没有绑定则只做目标原文精确匹配。 */
export const resolveWarmupCoverageRef = (
  item: Record<string, unknown>,
  pool: WarmupMaterialPool,
): WarmupMaterialRef | null => {
  const typed = item as WarmupItemLike;
  const existing = readExistingRef(typed);
  if (existing) {
    const liveLemma = poolEntryText(existing.kind, pool, existing.id);
    return liveLemma ? { kind: existing.kind, id: existing.id, lemma: liveLemma } : null;
  }
  const target = declaredTarget(typed);
  if (!target) return null;
  for (const kind of preferredKinds(typed)) {
    const hit = findExactPoolMaterial(kind, target, pool);
    if (hit) return hit;
  }
  return null;
};

export const warmupItemCoversPoolMaterial = (
  item: Record<string, unknown>,
  material: { kind: WarmupMaterialKind; id?: string; text: string },
  pool?: WarmupMaterialPool,
): boolean => {
  const text = String(material.text ?? '').trim();
  if (!text && !material.id) return false;
  if (pool) {
    const resolved = resolveWarmupCoverageRef(item, pool);
    if (!resolved || resolved.kind !== material.kind) return false;
    if (material.id) return resolved.id === material.id;
    return normalizeMaterialText(resolved.lemma) === normalizeMaterialText(text);
  }
  const existing = readExistingRef(item as WarmupItemLike);
  if (existing) {
    if (existing.kind !== material.kind) return false;
    if (material.id) return existing.id === material.id;
    return normalizeMaterialText(existing.lemma || declaredTarget(item as WarmupItemLike)) === normalizeMaterialText(text);
  }
  const declared = declaredTarget(item as WarmupItemLike);
  if (!declared || normalizeMaterialText(declared) !== normalizeMaterialText(text)) return false;
  return preferredKinds(item as WarmupItemLike).includes(material.kind);
};
