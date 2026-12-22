import {
  buildTeachingDocumentControlBlock,
  hasTeachingDocumentSection,
  resolveTeachingDocumentLength,
  resolveTeachingDocumentSections,
  type TeachingDocumentGenerateOptions,
} from './teaching-document-options';

export type ReadingTeachingQuestionInput = {
  index: number;
  type: string;
  prompt: string;
  options: string[];
  answer: string;
  evidence: string;
};

const READING_SECTION_BRIEFS: Record<string, string> = {
  overview: '文章概述：按文章顺序用短段落讲清全文在说什么、核心判断是什么。不要逐句翻译，也不要复述理解题。',
  sentences: '文章结构与关键句解析：选出支撑全文骨架、以及理解题证据所依赖的句子。每句先给原句和译文，再讲这句里值得带走的说法。',
  vocabulary: '核心词汇与表达：收正文里真正能迁移的单词、句块和句型。优先理解题证据和判定答案依赖的表达。',
};

function readingTeachingExample(sections: string[]) {
  const includeOverview = hasTeachingDocumentSection(sections, 'overview');
  const includeSentences = hasTeachingDocumentSection(sections, 'sentences');
  const includeVocabulary = hasTeachingDocumentSection(sections, 'vocabulary');
  const numeral = (index: number) => ['一', '二', '三'][index] ?? String(index + 1);
  let next = 0;
  const heading = (label: string) => `## ${numeral(next++)}、${label}`;

  return `# 夜班图书馆

${includeOverview ? `${heading('文章概述')}

文章先写城市图书馆延长开放时间，再说明夜间读者主要是下班后的学生和轮班工人。作者认为延长开放能让更多人用上安静的学习空间，但也提醒夜班人手和安全成本会一起上升。

` : ''}${includeSentences ? `${heading('文章结构与关键句解析')}

| 段落 | 内容作用 |
| --- | --- |
| **第一段**<br>用开放时间变化引出主题 | **交代图书馆为什么开始讨论夜间开放**<br>后文的读者群体和成本问题都从这里展开 |
| **第二段**<br>说明谁会在夜间使用 | **把受益者落到具体人群**<br>为后文讨论公平性做铺垫 |

### 开放时间延长本身就是新闻点

> The library now stays open until midnight on weekdays.

图书馆工作日现在开放到午夜。

- **stay open until...**<br>表示持续营业到某个时间
- **on weekdays**<br>限定为工作日，不含周末

| 表达 | 例句 |
| --- | --- |
| **stay open until...**<br>持续开放到某个时间 | **The café stays open until 11 p.m.**<br>这家咖啡馆营业到晚上十一点。 |
| **on weekdays**<br>在工作日 | **The hall is quieter on weekdays.**<br>这座大厅在工作日更安静。 |

` : ''}${includeVocabulary ? `${heading('核心词汇与表达')}

### 本题常用说法

| 表达 | 例句 |
| --- | --- |
| **after-hours**<br>非营业时段的，下班后的 | **The clinic offers after-hours appointments.**<br>这家诊所提供下班后的预约。 |
| **in short supply**<br>供应不足 | **Quiet study rooms are in short supply at night.**<br>夜间安静的自习室不够用。 |
| **come at a cost**<br>需要付出代价 | **Longer hours come at a cost.**<br>延长开放时间是有代价的。 |

` : ''}`.trim();
}

/** 阅读题「教学文档」生成提示词。 */
export function buildReadingTeachingPrompt(input: {
  title?: string;
  source?: string;
  cefr?: string;
  wordCount?: number;
  passageMarkdown: string;
  questions: ReadingTeachingQuestionInput[];
} & TeachingDocumentGenerateOptions): string {
  const length = resolveTeachingDocumentLength(input.length);
  const sections = resolveTeachingDocumentSections('reading', input.sections);
  const docTitle = input.title?.trim() || '阅读练习';
  const selectedBriefs = sections
    .map((id) => READING_SECTION_BRIEFS[id])
    .filter(Boolean)
    .map((item) => `- ${item}`)
    .join('\n');
  const questions = input.questions.length
    ? input.questions.map((question) => {
      const options = question.options.length
        ? question.options.map((option, index) => `  ${String.fromCharCode(65 + index)}. ${option}`).join('\n')
        : '  （无选项）';
      return [
        `第 ${question.index} 题（${question.type}）`,
        `题干：${question.prompt || '（未填写）'}`,
        `选项：\n${options}`,
        `判定答案：${question.answer || '（未填写）'}`,
        `原文证据：${question.evidence || '（未填写）'}`,
      ].join('\n');
    }).join('\n\n')
    : '（当前没有理解题。只根据材料正文选取关键句。）';

  return `# 角色与任务

你是一名资深英语阅读教师与学习内容编辑。请根据下面一份已经定稿的阅读题，编写可独立阅读的英语教学文档，供中文学习者理解文章并迁移其中的说法。

教学文档的主体必须是可迁移的英语知识：高价值词汇、搭配、句块、实用说法。先讲句子在做什么、说法怎么用，再给例句。语法有用，放在说法之后作归纳。学的是英语本身。文风简洁、专业。学习者已经能看到原文和题目，因此不要把理解题改写成「第 1 题选 B」这类答题章节，也不要写学习计划、打卡、课后练习、鼓励口号或对生成过程的说明。

${buildTeachingDocumentControlBlock({
    kind: 'reading',
    length,
    instruction: input.instruction,
    sections,
    lengthHint: {
      brief: '按精简写：关键句大约 4–7 个；词汇与表达大约 8–14 条。概述保持简短。',
      standard: '按适中写：关键句大约 6–10 个；词汇与表达大约 12–20 条。',
      full: '按完整写：关键句大约 8–16 个；词汇与表达大约 16–28 条。重要句子可以讲得更细。',
    }[length],
  })}

## 本次要讲的内容

${selectedBriefs}

请根据本题材料自行组织文档。不要套用一份待填空的固定骨架，也不要为了凑齐未勾选的部分而扩写。若使用「一、二、三」编号，从「一」开始按本次实际写出的章节连续编号。文档标题直接用「${docTitle}」，不要加「阅读理解」「阅读教学」「教学文档」这类前后缀。

材料正文是讲解的唯一原文来源。引用句必须能在正文中找到，不要改写、合并或另编原句。理解题用来决定讲什么：被用作原文证据的句子要讲清楚题干在问什么语言信息，但不要公布选项字母。历史、科学或时事文章只讲解语言和文中已经写出的事实，不补充无法从材料确认的数据。

## 排版习惯

直接输出 Markdown。表格用两列。左列写功能、表达或句型，下一行用 \`<br>\` 接简明中文释义或用法。右列写完整英文例句并加粗，下一行用 \`<br>\` 接自然中文翻译。单元格内中英对照写成：

\`**English expression**<br>中文\`

段落作用表也用两列：左列写段落，右列写这段在做什么。不要把中文和英文写在同一行，不要用三列或四列表。关键句可先用引用块放出英文原句，再单独给中文译文；随后的表达和例句仍按上面的两列表来写。使用简体中文；英文表达和例句自然准确。不要使用表情符号，也不要使用“不是……而是……”这种模板化表述。

## 例文

下面这份例文只示范密度、表格写法和讲义语气。不要照抄其中的题目、例句、小节标题或事实。请根据本题重新选择真正用得上的内容。

\`\`\`markdown
${readingTeachingExample(sections)}
\`\`\`

## 输入材料

文章标题：${docTitle}
文章来源：${input.source?.trim() || '（未填写）'}
阅读等级：${input.cefr?.trim() || '（未填写）'}
预计词数：${input.wordCount ? String(input.wordCount) : '（未填写）'}

### 材料正文

${input.passageMarkdown.trim()}

### 理解题

${questions}

只返回完整 Markdown 教学文档。`;
}
