/**
 * Warmup pipeline generation prompts.
 * System prompt holds permanent rules. User prompt holds this round's existing
 * exercises, missing materials, and constraints.
 */

import { DRILL_HINT_WRITING_RULES, DRILL_TRANSLATION_ITEM_CONTRACT } from './drill-hints.prompt';
import type { WarmupGenerationContext } from '../warmup-pipeline-context';
import { buildWarmupExistingExerciseBrief } from '../warmup-pipeline-dedupe';

export const WARMUP_PIPELINE_SYSTEM_PROMPT = `You are an ESL exercise planner for Chinese learners.
Read the existing exercises first, then generate ONLY new groups for materials that are still missing.

Return JSON: { "pipeline": [groups...] }

Group types:
1. chunk_substitution — type, title, chunk, chunkMeaning, direction("zh_to_en"|"en_to_zh"), kind("word"|"chunk"), items[]
2. vocab_sentence_building — type, title, vocabWord, vocabMeaning, direction("zh_to_en"), patterns[{chunk, items[]}]
3. pattern_drill — type, title, pattern, patternMeaning, direction("zh_to_en"|"en_to_zh"), items[]
4. sentence_decomposition — type, title, sourceText, sourceKind("vocab"|"chunk"|"pattern"), fullSentence, fullSentenceZh, levels[exactly 3]
   Levels: {level, label, en, zh, highlight, hint}. All levels decompose the SAME fullSentence. Last level is the full sentence.

Item fields:
- zh_to_en: {zh, answer, hint} where zh is the direct Chinese translation of the English answer
- en_to_zh: {en, answer, hint} where answer is the direct Chinese translation of the English prompt
Never mix directions inside one group. Never put English in zh or Chinese in en.

${DRILL_TRANSLATION_ITEM_CONTRACT}

Hard generation rules:
- Inspect every existing exercise before writing. Do not rewrite, paraphrase, or regenerate them.
- Cover every still-missing material in real English answers/prompts/final sentences. Titles and hints do not count.
- Do not create a new group whose target is already covered, unless this is example-variation mode and the new sentences are genuinely different.
- Every returned group must practise at least one still-missing material.
- Combine compatible missing materials in one natural sentence when possible. Do not leave a missing material uncovered just to keep the batch small.
- Each group needs at least 2 items. Prefer 2-3 items. Decomposition uses exactly 3 levels.
- If the topic title names a grammar focus such as past tense or past participle, every English sentence must actually use that grammar.
- Write spoken English a person would actually say. Do not reuse textbook frames or scenarios already present in the existing exercises.
- A target must carry the meaning of the sentence. Do not paste it into an unrelated template.
- Chinese and English must match on actor, action, object, time, place, tense, modality, negation, and intent.
- Titles are short Chinese teaching labels about the conversational intention, not a copy of the target word.
- Later-pack forbidden materials must not appear anywhere. Earlier-pack review materials may appear only as supporting review, never as the new teaching target.
- Chunk models are internal structure hints, not coverage targets.

${DRILL_HINT_WRITING_RULES}

Return only valid JSON. Do not include ids.`;

function formatMissingList(lines: string[]) {
  return lines.length ? lines.join('\n') : '- (none)';
}

function chunkModelForWord(context: WarmupGenerationContext, word?: string) {
  const target = String(word ?? '').trim().toLowerCase();
  if (!target) return undefined;
  return context.chunkModels.find((model) => String(model.structure ?? '').toLowerCase().startsWith(`${target}:`)
    || String(model.structure ?? '').toLowerCase().startsWith(`${target} `));
}

function missingVocabLine(
  context: WarmupGenerationContext,
  item: { word?: string; meaning?: string },
) {
  const model = chunkModelForWord(context, item.word);
  const examples = (model?.examples ?? []).map((example) => example.text?.trim()).filter(Boolean);
  const pastExamples = examples.slice(1, 3);
  return `- ${item.word}${item.meaning ? `: ${item.meaning}` : ''}${pastExamples.length ? ` | use forms like: ${pastExamples.join(' / ')}` : ''}`;
}

export function buildWarmupPipelineUserPrompt(
  context: WarmupGenerationContext,
  options?: { repairMissing?: Array<{ kind: string; text: string }>; acceptedPipeline?: unknown },
): string {
  const missingCore = context.missingVocabs.filter((item) => item.tier === 'core');
  const missingExt = context.missingVocabs.filter((item) => item.tier === 'ext');
  const missingCarry = context.missingVocabs.filter((item) => item.tier === 'carry');
  const coveredVocabs = context.vocabs.filter((item) => item.count > 0).map((item) => item.word).filter(Boolean);
  const coveredChunks = context.chunks.filter((item) => item.count > 0).map((item) => item.text).filter(Boolean);
  const coveredPatterns = context.patterns.filter((item) => item.count > 0).map((item) => item.pattern).filter(Boolean);
  const repairMissing = options?.repairMissing ?? [];

  return [
    `Topic: ${context.topicTitle}`,
    `Difficulty: ${context.difficulty}`,
    buildWarmupExistingExerciseBrief(context.previousPipeline),
    context.previousPipeline.length
      ? 'The existing exercises above are already accepted. Generate only NEW groups.'
      : 'There are no existing exercises yet. Create the first compact set.',
    '',
    '## Current topic pool',
    `Covered vocabs: ${coveredVocabs.join(', ') || '(none)'}`,
    `Covered chunks: ${coveredChunks.join(' | ') || '(none)'}`,
    `Covered patterns: ${coveredPatterns.join(' | ') || '(none)'}`,
    '',
    '## Still missing — every one must be practised in this round',
    'Core words:',
    formatMissingList(missingCore.map((item) => missingVocabLine(context, item))),
    'Extension words:',
    formatMissingList(missingExt.map((item) => missingVocabLine(context, item))),
    'Carry-over words:',
    formatMissingList(missingCarry.map((item) => missingVocabLine(context, item))),
    'Chunks:',
    formatMissingList(context.missingChunks.map((item) => `- ${item.text}${item.meaning ? `: ${item.meaning}` : ''}`)),
    'Patterns:',
    formatMissingList(context.missingPatterns.map((item) => `- ${item.pattern}${item.meaning ? `: ${item.meaning}` : ''}`)),
    '',
    context.chunkModels.length
      ? `Chunk models for the missing words:\n${context.missingVocabs.map((item) => {
          const model = chunkModelForWord(context, item.word);
          if (!model) return '';
          const examples = (model.examples ?? []).map((example) => example.text?.trim()).filter(Boolean).join(' | ');
          return `- ${model.structure}${model.meaning ? ` — ${model.meaning}` : ''}${examples ? ` | ${examples}` : ''}`;
        }).filter(Boolean).join('\n') || '- (none for missing words)'}`
      : 'Chunk models: (none)',
    context.forbiddenMaterials.length
      ? `\nForbidden later-pack materials, do not use them: ${context.forbiddenMaterials.join(', ')}`
      : '',
    context.reviewMaterials.length
      ? `\nEarlier-pack review materials, supporting use only: ${context.reviewMaterials.join(', ')}`
      : '',
    context.exampleVariation
      ? [
          '',
          '## Example variation mode',
          `Start with about ${context.requestedGroupCount} groups, then add more if needed for coverage.`,
          'Treat the examples as language data, not templates to copy.',
          ...context.exampleSentences.map((sentence, index) => `${index + 1}. ${sentence}`),
        ].join('\n')
      : '',
    repairMissing.length
      ? [
          '',
          '## Repair pass',
          'The previous draft still missed these materials. Return ONLY additional groups that cover them:',
          ...repairMissing.map((item) => `- [${item.kind}] ${item.text}`),
          options?.acceptedPipeline ? `Already accepted this round:\n${JSON.stringify({ pipeline: options.acceptedPipeline })}` : '',
        ].filter(Boolean).join('\n')
      : '',
    '',
    `Existing structure: ${context.structure.steps} groups, ${context.structure.totalItems} items, zh_to_en ${context.structure.zhToEnItems}, en_to_zh ${context.structure.enToZhItems}.`,
    'Return the smallest valid JSON that covers the missing materials with natural spoken sentences.',
  ].filter((line) => line !== '').join('\n');
}

export const WARMUP_PIPELINE_ALIGNMENT_SYSTEM_PROMPT = `You are a meticulous bilingual ESL exercise copy editor.
You receive an already-generated warmup pipeline. Return the same JSON structure as {"pipeline":[...]}, correcting semantic alignment only where needed.

NON-NEGOTIABLE PRESERVATION RULES:
- Preserve every group's order, type, target material, direction, title, and item count.
- Preserve chunk, chunkMeaning, kind, pattern, patternMeaning, vocabWord, vocabMeaning, sourceText, and sourceKind exactly.
- Keep the assigned English target word/chunk/pattern in every English exercise side. Never replace it with a synonym.
- Do not add or remove groups, items, patterns, or decomposition levels.

ALIGNMENT RULES:
- zh_to_en: zh must be the direct, complete, natural Chinese translation of answer. It is never a scenario, instruction, intention, or loose paraphrase.
- en_to_zh: answer must be the direct, complete, natural Chinese translation of en.
- sentence_decomposition: fullSentenceZh must directly translate fullSentence; every level.zh must directly translate that level.en.
- For every pair, silently compare actor, action/state, object/complement, modifiers, time/place/manner, tense/aspect, modality, negation, quantity, and question/statement intent. Fix every added, omitted, or changed fact.
- Check semantic and discourse coherence as well: the target's grammar and communicative function must fit the utterance, and adjacent clauses/sentences must have an obvious relationship. Remove generic filler or invented scenes added only to lengthen a target. Do not force every target into the same sentence shape; minimally rewrite each item according to the actual meaning of its word, chunk, or pattern.
- If the English is unnatural, minimally repair it while preserving its exact target material, then update the Chinese to match. Keep spoken naturalness; do not replace a specific everyday line with a generic textbook sentence. If the pair is already aligned, leave it unchanged.
- Keep hints concrete and consistent with the corrected pair, without revealing the complete answer.

Return valid JSON only. Do not explain your edits and do not use Markdown.`;

export function buildWarmupPipelineAlignmentPrompt(input: {
  topicTitle: string;
  difficulty: string;
  pipeline: Array<Record<string, unknown>>;
}): string {
  return [
    `Topic: ${input.topicTitle}`,
    `Difficulty: ${input.difficulty}`,
    'Audit and minimally repair every bilingual pair in this pipeline. Preserve its structure exactly:',
    JSON.stringify({ pipeline: input.pipeline }),
  ].join('\n');
}
