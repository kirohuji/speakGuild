import {
  buildTeachingDocumentControlBlock,
  hasTeachingDocumentSection,
  resolveTeachingDocumentLength,
  resolveTeachingDocumentSections,
  type TeachingDocumentGenerateOptions,
} from './teaching-document-options';

/** 普通写作题（消息、邮件、段落、日记、议论文）的独立教学文档提示词。 */
export function buildWritingTeachingPrompt(input: {
  title?: string;
  description?: string;
  difficulty?: string;
  promptEn?: string;
  promptZh?: string;
  genre?: string;
  minWords?: number;
  maxWords?: number;
  questionMarkdown: string;
  situation?: string;
  audience?: string;
  purpose?: string;
  requirements?: string[];
  rubric?: string[];
  referenceAnswer?: string;
  referenceExplanation?: string;
} & TeachingDocumentGenerateOptions): string {
  const length = resolveTeachingDocumentLength(input.length);
  const sections = resolveTeachingDocumentSections('writing', input.sections);
  const includeFramework = hasTeachingDocumentSection(sections, 'framework');
  const includeExpressions = hasTeachingDocumentSection(sections, 'expressions');
  const includePatterns = hasTeachingDocumentSection(sections, 'patterns');
  const includeSample = hasTeachingDocumentSection(sections, 'sample');
  const genre = ({ journal: '日记', message: '消息', email: '邮件', paragraph: '短段落', essay: '议论文' } as Record<string, string>)[input.genre ?? ''] ?? '写作';
  const requirements = input.requirements?.filter(Boolean).map((item) => `- ${item}`).join('\n') || '（未单独填写，以题目正文为准）';
  const rubric = input.rubric?.filter(Boolean).map((item) => `- ${item}`).join('\n') || '（未填写）';
  const lengthHint = {
    brief: input.genre === 'message'
      ? '消息题按精简写：全文大约 1,800–3,200 个中英文字符。讲清短消息真正用得上的结构和表达即可。'
      : '按精简写：全文大约 2,000–3,800 个中英文字符。只保留本题最必要的框架、表达和 1 篇短示范。',
    standard: input.genre === 'message'
      ? '消息题按适中写：全文大约 3,200–5,500 个中英文字符。深度要够，但不要把短消息扩写成邮件或议论文。'
      : '按适中写：全文大约 4,000–7,000 个中英文字符。以知识密度决定篇幅，不能靠重复凑字数。',
    full: input.genre === 'message'
      ? '消息题按完整写：全文大约 5,000–8,000 个中英文字符。可以多给可迁移表达，但仍按短消息来写。'
      : '按完整写：全文大约 7,000–11,000 个中英文字符。可以展开更多句型和示范拆解，不能靠重复凑字数。',
  }[length];
  const messageRule = input.genre === 'message'
    ? `\n## 消息文体的额外硬性要求\n\n这是短信、聊天消息或微信消息，不是邮件。请专门讲清：\n\n- 如何在首句直接回应事情，不需要独立的称呼行和落款；\n- 口语化但仍礼貌的道歉、说明原因、改期／确认／请求等表达；\n- 1–3 个短句或两个短段如何承载完整信息；\n- **不能**把 Dear、Best regards、签名等邮件格式写进范文或表达建议。\n\n本题通常只需 30–80 词。`
    : '';
  const densityRule = [
    includeExpressions
      ? ({ brief: '核心表达按交流功能分 2–4 个小节。', standard: '核心表达按交流功能分 3–5 个小节。', full: '核心表达按交流功能分 4–7 个小节。' }[length])
      : '',
    includePatterns
      ? ({ brief: '关键句型选 3–5 个。', standard: '关键句型选 4–7 个。', full: '关键句型选 5–10 个。' }[length])
      : '',
    includeSample
      ? ({ brief: '示范写作后只拆 3–5 处。', standard: '示范写作后拆 4–6 处。', full: '示范写作后拆 5–8 处。' }[length])
      : '',
  ].filter(Boolean).join('');
  const tableExamples = ({
    message: {
      framework: `| 直接回应事情 | **Something came up, so I can't make Saturday.**<br>首句交代变动，不必另起称呼行 |
| 提出替代安排 | **Would Sunday afternoon or Monday evening work?**<br>给出两个可选项，方便对方回复 |`,
      expression: `| **something came up**<br>临时有事，口语里很常用 | **Sorry, something came up. Can we meet later?**<br>抱歉，我这边突然有事。我们能晚点见吗？ |`,
      pattern: `| **Would ... work?**<br>礼貌询问某个时间是否合适 | **Would 3 p.m. work for you?**<br>下午三点你方便吗？ |`,
    },
    email: {
      framework: `| 先说明来意 | **I am writing to ask about the postponed meeting.**<br>开头先交代写信目的，再补细节 |
| 提出具体请求 | **Could we move it to Thursday afternoon?**<br>请求要具体，方便对方直接回复 |`,
      expression: `| **I am writing to...**<br>邮件开头说明来意 | **I am writing to confirm Friday's workshop.**<br>我写信是为了确认周五的工作坊。 |`,
      pattern: `| **Could we...**<br>礼貌提出改期或请求 | **Could we move the meeting to Thursday?**<br>我们能把会议改到周四吗？ |`,
    },
    journal: {
      framework: `| 交代当天情境 | **This morning I missed the first bus.**<br>先写发生了什么，再写感受 |
| 收束当天感受 | **Looking back, I felt more prepared than I expected.**<br>结尾回到自己的收获或心情 |`,
      expression: `| **looking back**<br>回顾当天经历时常用 | **Looking back, the delay actually helped me.**<br>回头看，这次延误其实帮到了我。 |`,
      pattern: `| **I felt...**<br>写当天感受 | **I felt more confident after the talk.**<br>谈完之后，我感觉更有信心了。 |`,
    },
    essay: {
      framework: `| 提出立场 | **I believe students should take part-time jobs.**<br>首段先给出明确观点 |
| 给出理由并举例 | **One reason is that part-time work builds responsibility.**<br>一个理由配一个具体例子 |`,
      expression: `| **one reason is that...**<br>引出论点中的一个理由 | **One reason is that the work teaches time management.**<br>一个原因是这份工作能锻炼时间管理。 |`,
      pattern: `| **I believe...**<br>明确表达立场 | **I believe schools should offer more career talks.**<br>我认为学校应该提供更多职业讲座。 |`,
    },
    paragraph: {
      framework: `| 先写中心句 | **The café near my school is my usual study place.**<br>第一句先点明这段要写什么 |
| 再补具体细节 | **It is quiet in the afternoon, and the seats are wide.**<br>随后补位置、氛围或原因 |`,
      expression: `| **my usual...**<br>介绍习惯去处时常用 | **This is my usual place to review notes.**<br>这是我常用来复习笔记的地方。 |`,
      pattern: `| **..., and ...**<br>在同一段里并列补充细节 | **The café is near the library, and it stays open late.**<br>这家咖啡店靠近图书馆，而且营业到很晚。 |`,
    },
  } as Record<string, { framework: string; expression: string; pattern: string }>)[input.genre ?? ''] ?? {
    framework: `| 先写中心句 | **The café near my school is my usual study place.**<br>第一句先点明这段要写什么 |
| 再补具体细节 | **It is quiet in the afternoon, and the seats are wide.**<br>随后补位置、氛围或原因 |`,
    expression: `| **my usual...**<br>介绍习惯去处时常用 | **This is my usual place to review notes.**<br>这是我常用来复习笔记的地方。 |`,
    pattern: `| **..., and ...**<br>在同一段里并列补充细节 | **The café is near the library, and it stays open late.**<br>这家咖啡店靠近图书馆，而且营业到很晚。 |`,
  };

  return `# 角色与任务

你是一名资深英语写作教师与学习内容编辑。请根据下面一份已经定稿的 ${genre} 题，编写可独立阅读的英语教学文档，供中文学习者在作答前理解任务、组织内容并迁移表达。

教学文档的主体必须是可迁移的英语知识：高价值词汇、搭配、句块、实用说法、语域与表达差别。先讲说法怎么用、信息怎么组织，再给例句。语法有用，放在说法之后作归纳总结。学的是英语本身。文风简洁、专业。题目正文学习者已经看过，因此不要复述题意、角色、对象、要求或评分标准，也不要把它们改写成大段“审题指导”。不要写学习计划、打卡、课后练习、鼓励口号或对生成过程的说明。不要只给一篇范文了事。
${messageRule}

${buildTeachingDocumentControlBlock({
    kind: 'writing',
    length,
    instruction: input.instruction,
    sections,
    lengthHint,
  })}

## 排版

直接输出 Markdown。只生成已勾选章节，可在每节下按题目需要增加小节。不要额外生成“这道题要完成什么”“审题”“提交前自查”“学习建议”或类似章节。

${densityRule}

左列写功能、表达或句型，下一行用 \`<br>\` 接简明中文释义或用法。右列写完整英文例句并加粗，下一行用 \`<br>\` 接自然中文翻译。

表格必须是两列。单元格内中英对照一律写成：

\`**English expression**<br>中文\`

不要把中文和英文写在同一行，不要用三列表，不要在表格外再堆一长串用法说明。示例只约束排版；具体表达必须贴合本题文体。

\`\`\`markdown
# 写作教学：题目标题
${includeFramework ? `
## 一、写作框架

按实际文体讲清自然的内容顺序。只保留写作组织所必需的信息，不重复题目已给出的背景。

| 表达功能 | 可借鉴表达 |
| --- | --- |
${tableExamples.framework}
` : ''}${includeExpressions ? `
## 二、核心表达与搭配

### 交流功能分组名

| 表达 | 例句 |
| --- | --- |
${tableExamples.expression}
` : ''}${includePatterns ? `
## 三、关键句型与语言选择

### 1. 本课关键说法

用一两句说明这个说法怎么用、适合什么场合。说法讲清后，语法可用一两句归纳。

| 句型 | 例句 |
| --- | --- |
${tableExamples.pattern}
` : ''}${includeSample ? `
## 四、示范写作与语言拆解

给出一篇符合本题词数、对象和文体的自然英文示范，然后只挑选其中最有教学价值的表达或语言选择拆解。示范不能出现题目没有要求的事实，也不能写成另一个文体。
` : ''}
\`\`\`

具体要求：
${includeFramework ? '- 「写作框架」用一张「表达功能 | 可借鉴表达」表。' : '- 本次不要生成「写作框架」。'}
${includeExpressions ? '- 「核心表达与搭配」按交流功能分小节，每节一张「表达 | 例句」表。讲清搭配、语气、结构或近义区别，不堆砌基础词；优先解释学习者容易误用、却能迁移到相似沟通场景的表达。' : '- 本次不要生成「核心表达与搭配」。'}
${includePatterns ? '- 「关键句型与语言选择」每个小节用一两句说明这个说法怎么用，再用「句型 | 例句」表给可迁移例句。比较相近说法时也只用两列表。' : '- 本次不要生成「关键句型与语言选择」。'}
${includeSample ? '- 「示范写作与语言拆解」先给范文，再拆最有教学价值的几处。若用表格，同样只用两列，并按 \`**English**<br>中文\` 书写。' : '- 本次不要生成「示范写作与语言拆解」。'}
- 所有表格使用标准 Markdown，单元格保持简洁。使用简体中文；英文表达和例句自然准确。不要使用表情符号，也不要使用“不是……而是……”这种模板化表述。

## 输入材料

题目标题：${input.title?.trim() || '（未填写）'}
题目摘要：${input.description?.trim() || '（未填写）'}
难度：${input.difficulty?.trim() || '（未填写）'}
英文提示：${input.promptEn?.trim() || '（未填写）'}
中文提示：${input.promptZh?.trim() || '（未填写）'}
文体：${genre}
目标词数：${input.minWords ?? '（未填写）'}–${input.maxWords ?? '（未填写）'}
情境：${input.situation?.trim() || '（未填写）'}
对象：${input.audience?.trim() || '（未填写）'}
沟通目的：${input.purpose?.trim() || '（未填写）'}

### 题目正文

${input.questionMarkdown.trim()}

### 写作要点

${requirements}

### 评分维度

${rubric}

### 现有参考答案（只用于核对任务与语气；不要逐句照抄或泄露成唯一答案）

${input.referenceAnswer?.trim() || '（未填写）'}

### 现有编写见解（只作背景参考）

${input.referenceExplanation?.trim() || '（未填写）'}

只返回完整 Markdown 教学文档。`;
}
