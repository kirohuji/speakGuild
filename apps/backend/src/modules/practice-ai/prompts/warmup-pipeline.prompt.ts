/**
 * Warmup pipeline generation prompts.
 * System prompt holds permanent rules. User prompt holds this round's existing
 * exercises, missing materials, and constraints.
 */

import { DRILL_HINT_WRITING_RULES, DRILL_TRANSLATION_ITEM_CONTRACT } from './drill-hints.prompt';
import type { WarmupGenerationContext } from '../warmup-pipeline-context';
import { buildWarmupExistingExerciseBrief } from '../warmup-pipeline-dedupe';
import { buildWarmupDiversityBrief } from '../warmup-pipeline-diversity';

export const WARMUP_PIPELINE_SYSTEM_PROMPT = `You are an ESL exercise planner for Chinese learners.
Read the existing exercises first, then generate ONLY new groups for materials that are still missing.

Return JSON: { "pipeline": [groups...] }

Group types:
1. chunk_substitution — type, title, chunk, chunkMeaning, direction("zh_to_en"|"en_to_zh"), kind("word"|"chunk"), materialId, materialKind("vocab"|"chunk"), lemma, items[]
2. vocab_sentence_building — type, title, vocabWord, vocabMeaning, direction("zh_to_en"), materialId, materialKind("vocab"), lemma, patterns[{chunk, items[]}]
3. pattern_drill — type, title, pattern, patternMeaning, direction("zh_to_en"|"en_to_zh"), materialId, materialKind("pattern"), lemma, items[]
4. sentence_decomposition — type, title, sourceText, sourceKind("vocab"|"chunk"|"pattern"), materialId, materialKind, lemma, fullSentence, fullSentenceZh, levels[2 or 3]
   Levels: {level, label, en, zh, highlight, hint}. All levels decompose the SAME fullSentence. Last level is the full sentence. Each later level must add new words. Never repeat the same English sentence on two levels. If a middle step would already be the full sentence, output only 2 levels.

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
- Each group needs at least 2 items. Prefer 2-3 items. Decomposition uses 2 or 3 progressive levels. Prefer 3 only when each step is a different, longer sentence. If level 2 would duplicate the full sentence, use 2 levels.
- If the topic title names a grammar focus such as past tense or past participle, every English sentence must actually use that grammar.
- Irregular past and participle forms still count as the target verb. If the target is bind, answers such as bound are required and valid. Do not avoid the past form just to repeat the base verb.
- Use the exact item fields: zh_to_en items are {zh, answer, hint}; en_to_zh items are {en, answer, hint}. Do not rename these keys.
- Write spoken English a person would actually say. Do not reuse textbook frames or scenarios already present in the existing exercises.
- Diversity is required, not optional. Across the new groups, vary exercise type, translation direction, situation, speaker, and speech act. Do not stack only vocab_sentence_building or only zh_to_en.
- Do not copy chunk-model example sentences. Those examples only show the verb form.
- A target must carry the meaning of the sentence. Do not paste it into an unrelated template.
- Chinese and English must match on actor, action, object, time, place, tense, modality, negation, and intent.
- Titles are short Chinese teaching labels about the conversational intention, not a copy of the target word.
- Every item or decomposition level needs an English word hint, such as yesterday; at home. Never write Chinese in a hint.
- Later-pack forbidden materials must not appear anywhere. Earlier-pack review materials may appear only as supporting review, never as the new teaching target.
- Chunk models are internal structure hints, not coverage targets.
- Bind every group to one current-pool material. Copy that material's exact pool form into chunk, vocabWord, pattern, or sourceText. Put the same form in lemma.
- materialKind is vocab, chunk, or pattern. materialId must be the id of that pool material. Answers may use natural inflections such as bound for bind, but the stored target and lemma stay in the pool's original form.

${DRILL_HINT_WRITING_RULES}

Return only valid JSON. Do not invent exercise ids.`;

export const WARMUP_PIPELINE_EXPAND_SYSTEM_PROMPT = `You are an ESL exercise planner for Chinese learners.
The existing exercises are already accepted and good. Do not rewrite, replace, or paraphrase them.
Generate ONLY additional groups that give learners more ways to practise the SAME topic materials.

Return JSON: { "pipeline": [groups...] }

Group types:
1. chunk_substitution — type, title, chunk, chunkMeaning, direction("zh_to_en"|"en_to_zh"), kind("word"|"chunk"), materialId, materialKind("vocab"|"chunk"), lemma, items[]
2. vocab_sentence_building — type, title, vocabWord, vocabMeaning, direction("zh_to_en"), materialId, materialKind("vocab"), lemma, patterns[{chunk, items[]}]
3. pattern_drill — type, title, pattern, patternMeaning, direction("zh_to_en"|"en_to_zh"), materialId, materialKind("pattern"), lemma, items[]
4. sentence_decomposition — type, title, sourceText, sourceKind("vocab"|"chunk"|"pattern"), materialId, materialKind, lemma, fullSentence, fullSentenceZh, levels[2 or 3]
   Levels: {level, label, en, zh, highlight, hint}. All levels decompose the SAME fullSentence. Last level is the full sentence. Each later level must add new words. Never repeat the same English sentence on two levels. If a middle step would already be the full sentence, output only 2 levels.

Item fields:
- zh_to_en: {zh, answer, hint} where zh is the direct Chinese translation of the English answer
- en_to_zh: {en, answer, hint} where answer is the direct Chinese translation of the English prompt
Never mix directions inside one group. Never put English in zh or Chinese in en.

${DRILL_TRANSLATION_ITEM_CONTRACT}

Hard expansion rules:
- Inspect every existing exercise before writing. Keep them unchanged.
- Reuse already-covered topic words, chunks, and patterns. Repeated targets are expected and useful.
- Every new group must practise at least one current-topic material in a genuinely different way from the existing groups.
- Vary exercise type, translation direction, collocation, sentence frame, speaker, situation, and speech act.
- Prefer types and directions that the existing set underuses. If the current set is mostly vocab_sentence_building or zh_to_en, add chunk_substitution, pattern_drill, en_to_zh, and sentence_decomposition where the material supports them.
- Change the surrounding pattern: different objects, places, times, polarity, questions vs statements, and short replies. Do not keep the same "I + verb + yesterday" template.
- Do not copy existing sentences or chunk-model example sentences.
- Each group needs at least 2 items. Prefer 2-3 items. Decomposition uses 2 or 3 progressive levels. Prefer 3 only when each step is a different, longer sentence. If level 2 would duplicate the full sentence, use 2 levels.
- If the topic title names a grammar focus such as past tense or past participle, every English sentence must actually use that grammar.
- Irregular past and participle forms still count as the target verb. If the target is bind, answers such as bound are required and valid.
- Use the exact item fields: zh_to_en items are {zh, answer, hint}; en_to_zh items are {en, answer, hint}. Do not rename these keys.
- Write spoken English a person would actually say.
- A target must carry the meaning of the sentence. Do not paste it into an unrelated template.
- Chinese and English must match on actor, action, object, time, place, tense, modality, negation, and intent.
- Titles are short Chinese teaching labels about the conversational intention, not a copy of the target word.
- Every item or decomposition level needs an English word hint, such as yesterday; at home. Never write Chinese in a hint.
- Later-pack forbidden materials must not appear anywhere. Earlier-pack review materials may appear only as supporting review, never as the new teaching target.
- Chunk models are internal structure hints, not coverage targets.
- Bind every group to one current-pool material. Copy that material's exact pool form into chunk, vocabWord, pattern, or sourceText. Put the same form in lemma.
- materialKind is vocab, chunk, or pattern. materialId must be the id of that pool material. Answers may use natural inflections such as bound for bind, but the stored target and lemma stay in the pool's original form.

${DRILL_HINT_WRITING_RULES}

Return only valid JSON. Do not invent exercise ids.`;

export function warmupPipelineSystemPrompt(context: WarmupGenerationContext) {
  return context.practiceExpand ? WARMUP_PIPELINE_EXPAND_SYSTEM_PROMPT : WARMUP_PIPELINE_SYSTEM_PROMPT;
}

function formatMissingList(lines: string[]) {
  return lines.length ? lines.join('\n') : '- (none)';
}

function chunkModelForWord(context: WarmupGenerationContext, word?: string) {
  const target = String(word ?? '').trim().toLowerCase();
  if (!target) return undefined;
  return context.chunkModels.find((model) => String(model.structure ?? '').toLowerCase().startsWith(`${target}:`)
    || String(model.structure ?? '').toLowerCase().startsWith(`${target} `));
}

function missingVocabLine(item: { id?: string; word?: string; meaning?: string }) {
  return `- ${item.word}${item.meaning ? `: ${item.meaning}` : ''}${item.id ? ` [vocab:${item.id}]` : ''}`;
}

function poolMaterialLine(kind: 'vocab' | 'chunk' | 'pattern', id: string | undefined, text: string | undefined) {
  return `${text ?? ''}${id ? ` [${kind}:${id}]` : ''}`;
}

export function buildWarmupPipelineUserPrompt(
  context: WarmupGenerationContext,
  options?: {
    repairMissing?: Array<{ kind: string; text: string }>;
    acceptedPipeline?: unknown;
    diversityRepair?: boolean;
  },
): string {
  const missingCore = context.missingVocabs.filter((item) => item.tier === 'core');
  const missingExt = context.missingVocabs.filter((item) => item.tier === 'ext');
  const missingCarry = context.missingVocabs.filter((item) => item.tier === 'carry');
  const repairMissing = options?.repairMissing ?? [];

  return [
    `Topic: ${context.topicTitle}`,
    `Difficulty: ${context.difficulty}`,
    buildWarmupExistingExerciseBrief(context.previousPipeline),
    buildWarmupDiversityBrief(context.previousPipeline, options?.acceptedPipeline),
    context.previousPipeline.length
      ? 'The existing exercises above are already accepted. Generate only NEW groups.'
      : 'There are no existing exercises yet. Create the first compact set.',
    '',
    '## Current topic pool',
    `Covered vocabs: ${context.vocabs.filter((item) => item.count > 0).map((item) => poolMaterialLine('vocab', item.id, item.word)).filter(Boolean).join(', ') || '(none)'}`,
    `Covered chunks: ${context.chunks.filter((item) => item.count > 0).map((item) => poolMaterialLine('chunk', item.id, item.text)).filter(Boolean).join(' | ') || '(none)'}`,
    `Covered patterns: ${context.patterns.filter((item) => item.count > 0).map((item) => poolMaterialLine('pattern', item.id, item.pattern)).filter(Boolean).join(' | ') || '(none)'}`,
    '',
    context.practiceExpand
      ? [
          '## Practice expansion',
          `Generate about ${context.requestedGroupCount} NEW groups on top of the accepted exercises.`,
          context.expandFocus === 'zh_to_en'
            ? `Priority: the set is short of Chinese-to-English chunk substitution. Current zh_to_en chunk items: ${context.structure.zhToEnItems}. Generate ONLY chunk_substitution groups with direction zh_to_en until that gap is filled. Each group needs at least 2 items.`
            : context.expandFocus === 'en_to_zh'
              ? `Priority: the set is short of English-to-Chinese checks. Current en_to_zh chunk items: ${context.structure.enToZhItems}. Generate ONLY chunk_substitution groups with direction en_to_zh until that gap is filled. Each group needs at least 2 items.`
              : context.expandFocus === 'pattern_drill'
                ? `Priority: the set is short of pattern drills. Current pattern items: ${context.structure.patternItems}. Generate ONLY pattern_drill groups until that gap is filled. Each group needs at least 2 items.`
                : (context.missingVocabs.length + context.missingChunks.length + context.missingPatterns.length
                  ? 'Some topic materials are still missing. Cover those missing materials first, then add extra practice.'
                  : 'Coverage is already done. Expand practice with different exercise types, directions, collocations, and sentence frames.'),
          context.missingVocabs.length + context.missingChunks.length + context.missingPatterns.length
            ? `Still missing: ${[
                ...context.missingVocabs.map((item) => poolMaterialLine('vocab', item.id, item.word)),
                ...context.missingChunks.map((item) => poolMaterialLine('chunk', item.id, item.text)),
                ...context.missingPatterns.map((item) => poolMaterialLine('pattern', item.id, item.pattern)),
              ].filter(Boolean).join(' | ')}`
            : 'Reuse the covered topic materials. Do not invent materials outside the current topic pool.',
          `All current vocabs: ${context.vocabs.map((item) => poolMaterialLine('vocab', item.id, item.word)).filter(Boolean).join(', ') || '(none)'}`,
          `All current chunks: ${context.chunks.map((item) => poolMaterialLine('chunk', item.id, item.text)).filter(Boolean).join(' | ') || '(none)'}`,
          `All current patterns: ${context.patterns.map((item) => poolMaterialLine('pattern', item.id, item.pattern)).filter(Boolean).join(' | ') || '(none)'}`,
        ].join('\n')
      : [
          '## Still missing — every one must be practised in this round',
          'Core words:',
          formatMissingList(missingCore.map((item) => missingVocabLine(item))),
          'Extension words:',
          formatMissingList(missingExt.map((item) => missingVocabLine(item))),
          'Carry-over words:',
          formatMissingList(missingCarry.map((item) => missingVocabLine(item))),
          'Chunks:',
          formatMissingList(context.missingChunks.map((item) => `- ${item.text}${item.meaning ? `: ${item.meaning}` : ''}${item.id ? ` [chunk:${item.id}]` : ''}`)),
          'Patterns:',
          formatMissingList(context.missingPatterns.map((item) => `- ${item.pattern}${item.meaning ? `: ${item.meaning}` : ''}${item.id ? ` [pattern:${item.id}]` : ''}`)),
        ].join('\n'),
    '',
    context.chunkModels.length
      ? `Chunk models:\n${(context.practiceExpand ? context.vocabs : context.missingVocabs).map((item) => {
          const model = chunkModelForWord(context, item.word);
          if (!model) return '';
          const examples = (model.examples ?? []).map((example) => example.text?.trim()).filter(Boolean);
          return `- ${model.structure}${model.meaning ? ` — ${model.meaning}` : ''}${examples.length ? ` | forbidden copies: ${examples.join(' / ')}` : ''}`;
        }).filter(Boolean).join('\n') || '- (none)'}`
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
    options?.diversityRepair
      ? [
          '',
          '## Diversity repair',
          'The previous draft covered the missing materials, but the groups were too similar in type, direction, opening, or situation.',
          'Return a replacement batch for the same missing materials. Keep coverage, and make the new groups clearly different from each other and from the existing exercises.',
          options?.acceptedPipeline ? `Replace this draft:\n${JSON.stringify({ pipeline: options.acceptedPipeline })}` : '',
        ].filter(Boolean).join('\n')
      : '',
    '',
    `Existing structure: ${context.structure.steps} groups, ${context.structure.totalItems} items, zh_to_en ${context.structure.zhToEnItems}, en_to_zh ${context.structure.enToZhItems}.`,
    context.practiceExpand
      ? 'Return valid JSON with additional spoken groups that keep the same teaching targets but change type, direction, collocation, and sentence shape.'
      : 'Return valid JSON that covers every missing material with natural spoken sentences and a visibly mixed set of exercise types and directions.',
  ].filter((line) => line !== '').join('\n');
}

export const WARMUP_PIPELINE_ALIGNMENT_SYSTEM_PROMPT = `You are a meticulous bilingual ESL exercise copy editor.
You receive an already-generated warmup pipeline. Return the same JSON structure as {"pipeline":[...]}, correcting semantic alignment only where needed.

NON-NEGOTIABLE PRESERVATION RULES:
- Preserve every group's order, type, target material, direction, title, and item count.
- Preserve chunk, chunkMeaning, kind, pattern, patternMeaning, vocabWord, vocabMeaning, sourceText, sourceKind, materialId, materialKind, lemma, and materialRef exactly.
- Keep the assigned English target word/chunk/pattern in every English exercise side. Never replace it with a synonym.
- Do not add or remove groups, items, patterns, or decomposition levels.

ALIGNMENT RULES:
- zh_to_en: zh must be the direct, complete, natural Chinese translation of answer. It is never a scenario, instruction, intention, or loose paraphrase.
- en_to_zh: answer must be the direct, complete, natural Chinese translation of en.
- sentence_decomposition: fullSentenceZh must directly translate fullSentence; every level.zh must directly translate that level.en.
- For every pair, silently compare actor, action/state, object/complement, modifiers, time/place/manner, tense/aspect, modality, negation, quantity, and question/statement intent. Fix every added, omitted, or changed fact.
- Check semantic and discourse coherence as well: the target's grammar and communicative function must fit the utterance, and adjacent clauses/sentences must have an obvious relationship. Remove generic filler or invented scenes added only to lengthen a target. Do not force every target into the same sentence shape; minimally rewrite each item according to the actual meaning of its word, chunk, or pattern.
- If the English is unnatural, minimally repair it while preserving its exact target material, then update the Chinese to match. Keep spoken naturalness; do not replace a specific everyday line with a generic textbook sentence. If the pair is already aligned, leave it unchanged.
- Keep hints as English supporting words only, such as yesterday; at home. Rewrite any Chinese or coaching hint. Never reveal the complete answer.

${DRILL_HINT_WRITING_RULES}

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
