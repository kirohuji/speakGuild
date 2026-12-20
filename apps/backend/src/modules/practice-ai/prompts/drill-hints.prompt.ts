/**
 * =============================================================================
 * Drill Hints — 统一 AI 提示（hint）生成规则
 * =============================================================================
 *
 * 所有生成"提示（hint）"的 AI 调用共用此文件中的规则，保证输出风格一致：
 *
 *   1. 「全部 AI 生成」（generate-warmup-pipeline，批量补齐题组）
 *      → warmup-pipeline.prompt.ts 引用 DRILL_HINT_WRITING_RULES
 *   2. 单题「生成提示」和「生成全部提示」（generate-drills?generateHints=true）
 *      → buildDrillHintsSystemPrompt() 构建 system prompt
 *   3. 各题型 AI 生成时内嵌 hint
 *      → DRILL_HINT_OUTPUT_REQUIREMENT 内嵌到输出指令
 *   4. AI 润色 / 质量校验 / 例句拓展 同样遵守本规则
 *
 * 核心原则：
 *   - 提示只给英文词或很短的英文短语，不写中文；
 *   - 标题/题组已标明目标词块或句型，提示不要重复目标本身；
 *   - 提示点的是句子里「非目标」的支撑词，如 yesterday / at home / last night；
 *   - 不能泄露完整答案或完整目标表达。
 *
 * =============================================================================
 */

/** 提示写作规则（system prompt 片段，所有生成点共用） */
export const DRILL_HINT_WRITING_RULES = `## ══ HINT WRITING RULES (CRITICAL) ══
The group title / chunk / pattern / vocabWord already tells the learner WHAT to practise.
Hints must give the OTHER English words the learner still needs. Never restate the target.

Hints are English word footholds only:
- Use 1-3 short English words or compact English phrases from the sentence.
- Separate multiple tips with a semicolon and a space: yesterday; at home
- Good: yesterday; on the bus
- Good: last night; badly
- Good: at university
- Good: already; email

Never write Chinese in a hint:
- Bad: 大学
- Bad: 上周；车站
- Bad: 过去式
- Bad: 补上时间
- Bad: 注意时态
- Bad: 先说出谁教了谁

Also bad:
- 关键词：get
- repeating the target word/chunk/pattern
- long coaching sentences
- leaking the full answer

Direction notes:
- zh_to_en: give the English supporting words the learner must produce, not their Chinese translations.
- en_to_zh: still give the English words that change the Chinese wording, such as but / already / last night. Do not tip the target itself.
- sentence_decomposition: give the English words newly added at THIS level, such as small; old wood or last summer. Never write 补上...

Keep each hint short: typically 1-32 characters. One word is enough when one supporting word matters.`;

/** 题型生成时的内嵌 hint 要求（user prompt 片段，追加到 JSON 输出指令后） */
export const DRILL_HINT_OUTPUT_REQUIREMENT = `Every item MUST include a "hint" field following the HINT WRITING RULES: English words only, such as yesterday; at home / last night / already. No Chinese, no 关键词： labels, no restating the target, no full answer leak.`;

/**
 * 所有中英互译题（批量、单题生成与润色）共用的题目契约。
 * 题干是答案的准确源语言翻译；提示只负责点非目标支撑信息。
 */
export const DRILL_TRANSLATION_ITEM_CONTRACT = `## ══ TRANSLATION ITEM CONTRACT (NON-NEGOTIABLE) ══
- zh_to_en: "zh" is the accurate, natural Chinese translation of "answer". "answer" is ONE complete, natural English sentence (a complete question is allowed) using the assigned target material. They must express the SAME meaning.
- en_to_zh: "en" is ONE complete natural English sentence. "answer" is its natural Chinese meaning. Never put the English prompt in "zh".
- Never use a scenario, a communicative task, a lead-in, or a loose paraphrase as zh_to_en "zh". Bad: zh="你看到朋友在等车，想邀请他一起走，先问一句要不要一起。" + answer="The bus is coming. Shall we go?". Good: zh="公交车来了。我们走吗？" + that same answer.
- Keep the three layers separate: prompt = exact source sentence to translate; answer = reference translation; hint = English supporting words only. Never place the answer, the target English expression, or any Chinese in the hint.
- SEMANTIC-FIRST ITEM DESIGN: Before writing each item, determine what the assigned material actually means and what grammatical role it has: a word, a fixed phrase, an open frame that still needs a complement, a complete statement, a question, a response, etc. Then choose one ordinary situation in which a native speaker would genuinely use THAT expression, and write the most natural utterance for that intention. Do not apply a fixed expansion template across materials.
- Every answer must be pragmatically coherent by itself. The target must carry the main meaning; any surrounding words must be required by its grammar or directly support its specific intention. Do not manufacture a question for the listener to answer, a generic invitation, or an unrelated setting merely to make an item longer.
- PAIRWISE SEMANTIC CHECK: before returning each pair, compare actor, action/state, object, modifiers, tense/aspect, modality, negation, quantity, and question/statement intent. The source and answer must match on every applicable point. Never add or omit a proposition on either side.
- The ENGLISH side must contain the assigned word/chunk or instantiate the fixed part of the assigned pattern: for zh_to_en this is "answer"; for en_to_zh this is "en". Do not silently replace it with a synonym. Preserve a short chunk as one continuous phrase. When the assigned material is itself a full sentence, retain it as the anchor of the turn or preserve its words and grammar in order in one natural clause.
- TYPE / DIRECTION RICHNESS: when generating multiple groups or a pipeline, include both zh_to_en production and en_to_zh comprehension where natural; vary exercise types by teaching value (chunk_substitution, pattern_drill, vocab_sentence_building, sentence_decomposition) instead of stacking only one type or only one direction.
- zh must be Chinese-dominant and en/English answer must be English-dominant. Do not mix directions or return both zh and en in one item.`;

/**
 * 构建单题「生成提示」的 system prompt。
 * @param type   题型
 * @param itemCount 需要生成的 hint 数量
 * @param keyword 目标词/句块/句型（用于在规则中强调）
 */
export function buildDrillHintsSystemPrompt(type: string, itemCount: number, keyword?: string): string {
  const targetLine = keyword?.trim()
    ? `Target word/chunk/pattern: "${keyword.trim()}"\nThis target is ALREADY known from the group title. Do NOT tip it again. Give only the other English supporting words in each sentence.\n`
    : '';
  return `You are an ESL teaching assistant for Chinese learners of English.
For each exercise item below, write ONE compact English word hint.

${targetLine}${DRILL_HINT_WRITING_RULES}

Exercise type: ${type}
Return exactly ${itemCount} hints.
Return ONLY valid JSON. Do not return markdown, code fences, comments, or extra text.
The JSON schema is exactly:
{ "hints": ["yesterday; at home", "last night"] }

Every hint must be English words only. Do not write Chinese.
The word JSON must appear in your response only as part of the valid JSON object.`;
}
