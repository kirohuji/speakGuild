import {
  buildTeachingDocumentControlBlock,
  hasTeachingDocumentSection,
  resolveTeachingDocumentLength,
  resolveTeachingDocumentSections,
  type TeachingDocumentGenerateOptions,
} from './teaching-document-options';

/**
 * 听力题「教学文档」生成提示词。
 * 输入为听力字幕（可含译文）与话题上下文，输出固定排版的精听教学 Markdown。
 */

export type ListeningTeachingSentenceInput = {
  index: number;
  text: string;
  translation?: string;
  startMs?: number;
  endMs?: number;
};

export function buildListeningTeachingPrompt(input: {
  title?: string;
  description?: string;
  promptEn?: string;
  promptZh?: string;
  difficulty?: string;
  articleText?: string;
  sentences: ListeningTeachingSentenceInput[];
} & TeachingDocumentGenerateOptions): string {
  const length = resolveTeachingDocumentLength(input.length);
  const sections = resolveTeachingDocumentSections('listening', input.sections);
  const includeOverview = hasTeachingDocumentSection(sections, 'overview');
  const includeSentences = hasTeachingDocumentSection(sections, 'sentences');
  const includeVocabulary = hasTeachingDocumentSection(sections, 'vocabulary');
  const sentences = input.sentences.length
    ? input.sentences.map((sentence) => {
      const timing =
        typeof sentence.startMs === 'number' && typeof sentence.endMs === 'number'
          ? `（${sentence.startMs}–${sentence.endMs}ms）`
          : '';
      return [
        `第 ${sentence.index} 句${timing}`,
        `英文：${sentence.text || '（未填写）'}`,
        `中文：${sentence.translation?.trim() || '（未填写）'}`,
      ].join('\n');
    }).join('\n\n')
    : '（当前没有字幕句子。请根据文章原文编写教学文档，并在文末背景说明中注明字幕尚未配置。）';

  return `# 角色与任务

你是一名资深英语听力教师与学习内容编辑，擅长把听力原文拆成中文学习者能迁移使用的词汇、句块和句型讲解。

请根据下面的**听力字幕**（及可选全文原文），编写一份完整的听力精听教学文档。

这份文档给已经能听懂慢速英语句子、但还需要系统掌握搭配和说法的中文学习者使用。学的是英语本身：先讲这句在抓什么信息、说法怎么用；语法只在说法讲清后作归纳。文风简洁、专业。

${buildTeachingDocumentControlBlock({
    kind: 'listening',
    length,
    instruction: input.instruction,
    sections,
    lengthHint: {
      brief: '按精简写：关键句大约 3–6 个；单词大约 6–10 个，句块大约 5–8 个，句型大约 4–6 个。概述保持简短。',
      standard: '按适中写：关键句大约 5–10 个；单词大约 8–14 个，句块大约 6–12 个，句型大约 5–8 个。',
      full: '按完整写：关键句大约 6–14 个；单词大约 10–20 个，句块大约 8–16 个，句型大约 6–12 个。',
    }[length],
  })}

## 一、文档排版

直接输出 Markdown。只生成已勾选章节，不要改已勾选章节的名称。未勾选的大节整节省略。
${includeOverview ? '需要生成「## 一、听力概述」。' : '不要生成「听力概述」。'}
${includeSentences ? '需要生成「## 二、逐句精听与表达解析」。' : '不要生成「逐句精听与表达解析」。'}
${includeVocabulary ? '需要生成「## 三、核心词汇与表达」。' : '不要生成「核心词汇与表达」。'}

\`\`\`markdown
# 听力精听：话题标题

主题：用一句话说明这段听力讨论的主题范围。
${includeOverview ? `
## 一、听力概述

用若干自然段按听力顺序概述内容，写清人物、场景、事件、原因和结果。概述必须覆盖全文，不能只写开头。

核心信息：用一段话概括听者应抓住的关键信息点。
` : ''}${includeSentences ? `
## 二、逐句精听与表达解析

| 句序 | 核心内容 | 听力作用 |
| --- | --- | --- |
| 第 1 句 | …… | …… |

### 1. 用中文概括这句的表达功能

> 从字幕逐字摘出的英文原句。

对应的准确中文译文。

表达见解：

- **英文表达**：中文释义，并说明它在这句里的用法。

句子理解：

小节标题，例如 Would you mind...

用中文简明说明这个说法在这句里的意思和用法，再给 1–2 条可迁移例句。英文例句用加粗，中文紧随其后。

- **Would you mind closing the window?** 你介意把窗关上吗？
` : ''}${includeVocabulary ? `
## 三、核心词汇与表达

### 1. 核心单词

| 单词 | 中文含义 | 使用见解 |
| --- | --- | --- |
| delay | 延误；推迟 | 可用于交通、航班、会议 |

### 2. 常用句块

| 句块 | 中文含义 | 使用见解 |
| --- | --- | --- |
| on behalf of... | 代表…… | 正式场合代人发言或致谢 |

### 3. 实用句型

| 句型 | 中文含义 | 使用见解 | 例句 |
| --- | --- | --- | --- |
| I'm calling to... | 我打电话是为了…… | 电话开场说明来意 | **I'm calling to confirm our appointment.** 我打电话是为了确认预约。 |
` : ''}
听力背景说明：说明场景、题材或考试边界（如四级听力）。若字幕有明显残缺或疑似识别错误，在这里说明已按上下文做了必要规范。
\`\`\`

## 二、怎么使用字幕

字幕英文是讲解的唯一原文来源。引用句必须能在字幕中找到，不要改写、合并或另编原句。

若某句中文译文缺失，请自行给出准确译文，但英文引用仍必须来自字幕。

标记为间隔／静音的句子不要当作教学内容讲解，直接跳过。
${includeSentences ? `
## 三、关键句的讲解密度

第二节要覆盖听力的信息骨架。关键句数量按本次篇幅档位控制；句子少就少讲，句子多就继续写，不要为了凑数重复。

每一句都按同一套内部顺序写全：

1. \`### 序号. 中文功能标题\`
2. 用引用块放英文原句
3. 单独一段中文译文
4. \`表达见解：\` 下列出本句值得记住的单词和搭配
5. \`句子理解：\` 下讲解 1–3 个真正出现在该句里、值得拿走用的说法，说明意思和用法。说法讲清后，语法可用一两句归纳
` : ''}
${includeVocabulary ? `
## 四、第三节的选词标准

只收这段听力里真正值得迁移的语言。条目数量按本次篇幅档位控制。材料本身较少时按实际数量写。
` : ''}
## 五、写作限制

- 使用简体中文，保留英文原文、搭配和例句。
- 不要写学习计划、打卡、背诵建议、课后练习或鼓励口号。
${includeSentences ? '- 不要逐句把全文翻译一遍来代替关键句解析。' : '- 不要逐句把全文翻译一遍。'}
- 不使用表情符号。
- 全文使用标准 Markdown 表格。

## 六、输出前检查

确认：

- 标题是 \`# 听力精听：\` 加话题标题。
- 已勾选大节的名称完全一致，未勾选大节没有出现。
${includeSentences ? '- 每条关键句都有英文引用、中文译文、表达见解、句子理解。' : '- 本次不要求逐句精听解析。'}
- 文末有「听力背景说明：」。
- 文档可以独立阅读。

只返回这份 Markdown。不要写开场白、修改说明或对提示词的解释。

## 输入

话题标题：${input.title?.trim() || '（未填写，请根据听力拟定）'}
当前话题说明：${input.description?.trim() || '（未填写）'}
当前英文提示：${input.promptEn?.trim() || '（未填写）'}
当前中文提示：${input.promptZh?.trim() || '（未填写）'}
难度：${input.difficulty?.trim() || '（未填写）'}

### 文章原文（可选）

${input.articleText?.trim() || '（未提供）'}

### 听力字幕

${sentences}
`;
}

/** 根据听力材料生成基础话题字段（话题说明 / 中英文提示） */
export function buildListeningTopicFieldsPrompt(input: {
  title?: string;
  description?: string;
  promptEn?: string;
  promptZh?: string;
  difficulty?: string;
  articleText?: string;
  sentences: Array<{ text: string; translation?: string }>;
}): string {
  const preview = input.sentences
    .slice(0, 40)
    .map((sentence, index) => `${index + 1}. ${sentence.text}${sentence.translation ? ` / ${sentence.translation}` : ''}`)
    .join('\n');

  return `你是英语听力学习产品的内容编辑。请根据听力字幕，为管理端「基础信息」生成三个字段。

返回一个 JSON 对象，不要 markdown，不要解释：
{
  "description": "中文话题说明，2-4 句，说明听力和场景，适合放在准备页",
  "promptEn": "一句简短英文开场提示，告诉学员进入后做什么，例如 Listen sentence by sentence and check the meaning when needed.",
  "promptZh": "一句简短中文开场提示，对应准备页中文提示"
}

要求：
- description 用简体中文，面向学员，不要写管理员备注。
- promptEn / promptZh 要短，适合准备页卡片，不要复述整段听力。
- 不要输出教学文档正文。
- 若当前已有提示，可在其基础上润色，但必须更贴合本段听力。

话题标题：${input.title?.trim() || '（未填写）'}
当前话题说明：${input.description?.trim() || '（未填写）'}
当前英文提示：${input.promptEn?.trim() || '（未填写）'}
当前中文提示：${input.promptZh?.trim() || '（未填写）'}
难度：${input.difficulty?.trim() || '（未填写）'}
文章原文摘要：${(input.articleText ?? '').trim().slice(0, 1200) || '（未提供）'}

听力字幕：
${preview || '（无字幕）'}
`;
}
