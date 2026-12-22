import {
  buildTeachingDocumentControlBlock,
  hasTeachingDocumentSection,
  resolveTeachingDocumentLength,
  resolveTeachingDocumentSections,
  type TeachingDocumentGenerateOptions,
} from './teaching-document-options';

/** 中英互译题「教学文档」生成提示词。 */
export function buildTranslationTeachingPrompt(input: {
  title?: string
  description?: string
  difficulty?: string
  promptEn?: string
  promptZh?: string
  direction: 'zh_to_en' | 'en_to_zh'
  scope: 'sentence' | 'article'
  sourceTitle?: string
  segments: Array<{
    source: string
    reference?: string
    hint?: string
    referenceExplanation?: string
  }>
} & TeachingDocumentGenerateOptions): string {
  const length = resolveTeachingDocumentLength(input.length, input.scope === 'sentence' ? 'brief' : 'standard')
  const sections = resolveTeachingDocumentSections('translation', input.sections)
  const includeExpressions = hasTeachingDocumentSection(sections, 'expressions')
  const includeGrammar = hasTeachingDocumentSection(sections, 'grammar')
  const includeErrors = hasTeachingDocumentSection(sections, 'errors')
  const directionLabel = input.direction === 'zh_to_en' ? '中译英' : '英译中'
  const scopeLabel = input.scope === 'article' ? '篇章翻译' : '单句翻译'
  const sourceLang = input.direction === 'zh_to_en' ? '中文' : '英文'
  const targetLang = input.direction === 'zh_to_en' ? '英文' : '中文'
  const docTitle = input.title?.trim() || '翻译练习'
  const expressionHint = input.direction === 'zh_to_en'
    ? '「表达」列写可迁移的英文短语或搭配，下一行用 `<br>` 接简明中文释义。「例句」列写完整英文例句并加粗，下一行用 `<br>` 接自然中文翻译。'
    : '「表达」列写可迁移的中文译法或英文原文关键词，必要时下一行用 `<br>` 接对应意思。「例句」列写完整例句并加粗，下一行用 `<br>` 接对应翻译。'
  const segmentsBlock = input.segments
    .map((segment, index) => {
      const label = input.scope === 'article' ? `第 ${index + 1} 段` : '翻译句'
      return [
        `#### ${label}`,
        `原文（${sourceLang}）：`,
        segment.source.trim() || '（未填写）',
        '',
        `参考译文（${targetLang}，仅供教学核对，不是唯一答案）：`,
        segment.reference?.trim() || '（未填写）',
        '',
        `提示（学习者可见策略，勿在文档中原样照抄成答案）：`,
        segment.hint?.trim() || '（未填写）',
        '',
        `编写见解（编辑/AI 背景，勿泄露成唯一标准）：`,
        segment.referenceExplanation?.trim() || '（未填写）',
      ].join('\n')
    })
    .join('\n\n')

  const lengthPlan = {
    brief: {
      hint: input.scope === 'sentence'
        ? '单句题按精简写：全文大约 800–1,800 个中英文字符。只保留译出这一句真正需要的搭配、1–2 个关键说法和少量易错点。'
        : '篇章题按精简写：全文大约 1,500–2,800 个中英文字符。按语言功能收核心点，不要逐段复述原文。',
      groups: '1–2 个',
      rows: '大约 4–6 行',
      grammar: '2–3 个',
      errors: '3–4 条',
    },
    standard: {
      hint: input.scope === 'sentence'
        ? '单句题按适中写：全文大约 1,600–3,000 个中英文字符。覆盖本题关键搭配和关键句型即可，不要扩成整篇翻译教程。'
        : '篇章题按适中写：全文大约 2,500–4,500 个中英文字符。按语言功能重组知识，不要逐段复述原文。',
      groups: '2–3 个',
      rows: '大约 4–7 行',
      grammar: '3–5 个',
      errors: '4–7 条',
    },
    full: {
      hint: input.scope === 'sentence'
        ? '单句题按完整写：全文大约 2,800–4,800 个中英文字符。可以多给可迁移搭配和说法，但仍围绕这一句，不要写成空泛翻译技巧总论。'
        : '篇章题按完整写：全文大约 4,000–7,000 个中英文字符。可以展开更多可迁移表达，不要靠重复凑字数。',
      groups: '3–5 个',
      rows: '大约 6–10 行',
      grammar: '5–7 个',
      errors: '6–10 条',
    },
  }[length]

  return `# 角色与任务

你是一名资深中英互译教师与学习内容编辑。请根据下面一份已经定稿的${directionLabel}${scopeLabel}题，编写可独立阅读的英语教学文档，供中文学习者在作答前掌握可迁移的表达、实用说法和常见错误。

教学文档的主体必须是可迁移的语言知识：这个场景里人们怎么说、哪些搭配能直接拿走用。学习者已经能看到原文，因此不要复述题意，不要写翻译思路总表，不要给整篇示范译文，也不要逐句拆解范文。学的是英语本身。章节名保留「关键句型与语法」：先讲说法怎么用，再给例句；说法讲清后，语法用一两句归纳。不要先讲时态定义、从句分类或公式。不要写学习计划、打卡、课后练习、鼓励口号或对生成过程的说明。

${buildTeachingDocumentControlBlock({
    kind: 'translation',
    length,
    instruction: input.instruction,
    sections,
    lengthHint: lengthPlan.hint,
  })}

## 排版

直接输出 Markdown。只生成已勾选章节，不要改已勾选章节的大节名称，不要使用「翻译教学：」标题前缀。

${expressionHint}

表格必须是两列。单元格内中英对照一律写成：

\`**English expression**<br>中文\`

不要把中文和英文写在同一行，不要用三列表，不要在表格外再堆一长串用法说明。

\`\`\`markdown
# ${docTitle}
${includeExpressions ? `
## 一、核心表达与搭配

### 场景或功能分组名

| 表达 | 例句 |
| --- | --- |
| **reach the station**<br>赶到车站 | **She reached the station just before the train left.**<br>她在火车开走前刚好赶到车站。 |
` : ''}${includeGrammar || includeErrors ? `
${includeExpressions ? '---\n' : ''}
## 二、关键句型与语法
${includeGrammar ? `
### 1. 本课关键说法

用一两句说明这个说法怎么用。说法讲清后，可用一句归纳规律。

| 句型 | 例句 |
| --- | --- |
| **useful pattern**<br>简明释义 | **Example sentence.**<br>对应中文翻译。 |
` : ''}${includeErrors ? `
### 常见表达错误

| 不推荐的表达 | 正确表达 |
| --- | --- |
| wrong learner expression | **correct expression**<br>简明说明<br>——<br>**Example sentence.**<br>对应中文翻译。 |
` : ''}` : ''}
\`\`\`

具体要求：

1. 标题只用题目标题，不要加「翻译教学：」。
${includeExpressions ? `2. 「核心表达与搭配」按语义分成 ${lengthPlan.groups} 小节，每节一张「表达 | 例句」表；每表 ${lengthPlan.rows}，优先收本题会用到、也能迁移到相似场景的搭配。材料不够就少写，不要凑数。` : '2. 本次不要生成「核心表达与搭配」。'}
${includeGrammar ? `3. 「关键句型与语法」写 ${lengthPlan.grammar} 个与本题直接相关的小节。小节标题用具体说法或句型，例如 by the time...。每个小节用一两句说明这个说法怎么用，给可迁移例句；说法讲清后，语法可用一两句归纳先后关系或常见形式。不要把小节写成时态定义课，也不要写「英语怎么想这件事」。` : '3. 本次不要生成关键句型与语法小节。'}
${includeErrors ? `4. 「常见表达错误」收 ${lengthPlan.errors} 本题学习者容易写错的说法。正确表达单元格按示例写成：正确说法、简明说明、分隔线、一到两条双语例句。` : '4. 本次不要生成「常见表达错误」。'}
5. 已勾选的大节之间、以及全文末尾都保留 \`---\`。
6. 使用简体中文；英文表达和例句自然准确。释义写意思和必要用法，保持简洁。语法若出现，放在说法之后作归纳。不要使用表情符号，也不要使用“不是……而是……”这种模板化表述。不要写「英语怎么想」「脑子里」「内化」这类提示词用语。

## 输入材料

题目标题：${input.title?.trim() || '（未填写）'}
题目摘要：${input.description?.trim() || '（未填写）'}
难度：${input.difficulty?.trim() || '（未填写）'}
英文提示：${input.promptEn?.trim() || '（未填写）'}
中文提示：${input.promptZh?.trim() || '（未填写）'}
翻译方向：${directionLabel}
练习范围：${scopeLabel}
来源标题：${input.sourceTitle?.trim() || input.title?.trim() || '（未填写）'}

### 原文与参考资料

${segmentsBlock}

只返回完整 Markdown 教学文档。`
}
