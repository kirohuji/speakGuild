import {
  buildTeachingDocumentControlBlock,
  hasTeachingDocumentSection,
  resolveTeachingDocumentLength,
  resolveTeachingDocumentSections,
  type TeachingDocumentGenerateOptions,
} from './teaching-document-options';

const WRITING_SECTION_BRIEFS: Record<string, string> = {
  framework: '写作框架：讲清这类文体里信息怎么排、先写什么后写什么。用可迁移的说法和短例句，不要复述本题背景。',
  expressions: '核心表达与搭配：按交流功能分组，给出本题用得上、也能带到相似场景的说法、搭配和双语例句。',
  patterns: '关键句型与语言选择：先讲说法怎么用，再给例句；说法讲清后，语法可用一两句归纳。',
  sample: '示范写作与语言拆解：给一篇符合本题词数、对象和文体的自然英文，再拆其中最有教学价值的几处。范文不能编造题目没有的事实。',
};

function writingTeachingExample(genre: string, sections: string[]) {
  const includeFramework = hasTeachingDocumentSection(sections, 'framework');
  const includeExpressions = hasTeachingDocumentSection(sections, 'expressions');
  const includePatterns = hasTeachingDocumentSection(sections, 'patterns');
  const includeSample = hasTeachingDocumentSection(sections, 'sample');
  const numeral = (index: number) => ['一', '二', '三', '四'][index] ?? String(index + 1);
  let next = 0;
  const heading = (label: string) => `## ${numeral(next++)}、${label}`;

  if (genre === 'message') {
    return `# 临时改约见面

${includeFramework ? `${heading('写作框架')}

短消息先把变动说清楚，再补原因，最后给对方一个可回复的安排。

| 表达功能 | 可借鉴表达 |
| --- | --- |
| 直接说明来不了 | **Something came up, so I can't make Saturday.**<br>首句交代变动，直接进入事情 |
| 提出替代时间 | **Would Sunday afternoon or Monday evening work?**<br>给出两个可选项，方便对方回复 |

` : ''}${includeExpressions ? `${heading('核心表达与搭配')}

### 说明临时变动

| 表达 | 例句 |
| --- | --- |
| **something came up**<br>临时有事，口语里很常用 | **Sorry, something came up. Can we meet later?**<br>抱歉，我这边突然有事。我们能晚点见吗？ |
| **can't make it**<br>来不了，比 cannot attend 更自然 | **I can't make Saturday afternoon.**<br>周六下午我来不了。 |

### 另约时间

| 表达 | 例句 |
| --- | --- |
| **Would ... work?**<br>礼貌询问某个时间是否合适 | **Would Sunday afternoon work for you?**<br>周日下午你方便吗？ |
| **let me know**<br>请对方回复 | **Let me know what works for you.**<br>你看哪个时间合适，告诉我一声。 |

` : ''}${includePatterns ? `${heading('关键句型与语言选择')}

### Would ... work?

用来礼貌询问某个时间是否合适，后面直接接时间即可。

| 句型 | 例句 |
| --- | --- |
| **Would ... work?**<br>礼貌询问某个时间是否合适 | **Would 3 p.m. work for you?**<br>下午三点你方便吗？ |

### Can we ... instead?

用来提出改期，instead 表示换成另一个安排。

| 句型 | 例句 |
| --- | --- |
| **Can we ... instead?**<br>提出换成另一个时间或安排 | **Can we meet on Sunday instead?**<br>我们改到周日见，好吗？ |

` : ''}${includeSample ? `${heading('示范写作与语言拆解')}

Hey Lin — something came up, so I can't make Saturday at 3. Would Sunday afternoon or Monday evening work for you? Let me know.

- **something came up**：自然说明临时有事，不必展开成长篇解释。
- **can't make Saturday at 3**：把原定时间说清楚，对方立刻知道改的是哪一次。
- **Would Sunday afternoon or Monday evening work?**：一次给出两个选择，方便对方直接回复。
` : ''}`.trim();
  }

  const samples: Record<string, { title: string; framework: string; expressions: string; patterns: string; sample: string }> = {
    email: {
      title: '申请调整会议时间',
      framework: `| 先说明来意 | **I am writing to ask about moving Friday's meeting.**<br>开头先交代写信目的 |
| 提出具体请求 | **Could we move it to Thursday afternoon?**<br>请求要具体，方便对方直接回复 |`,
      expressions: `| **I am writing to...**<br>邮件开头说明来意 | **I am writing to confirm Friday's workshop.**<br>我写信是为了确认周五的工作坊。 |
| **Would it be possible to...**<br>礼貌提出请求 | **Would it be possible to move the meeting to Thursday?**<br>能不能把会议改到周四？ |`,
      patterns: `| **Could we...**<br>礼貌提出改期或请求 | **Could we move the meeting to Thursday?**<br>我们能把会议改到周四吗？ |`,
      sample: `Dear Ms Chen,

I am writing to ask if we could move Friday's project meeting. Something urgent came up that morning. Could we meet on Thursday afternoon instead?

Thank you for your understanding.

Best regards,
Li Hua`,
    },
    journal: {
      title: '第一次独自坐火车',
      framework: `| 交代当天情境 | **This morning I took the train alone for the first time.**<br>先写发生了什么 |
| 收束当天感受 | **Looking back, I felt more prepared than I expected.**<br>结尾回到自己的收获或心情 |`,
      expressions: `| **looking back**<br>回顾当天经历时常用 | **Looking back, the delay actually helped me.**<br>回头看，这次延误其实帮到了我。 |
| **for the first time**<br>强调第一次做某事 | **I took the train alone for the first time.**<br>我第一次独自坐火车。 |`,
      patterns: `| **I felt...**<br>写当天感受 | **I felt more confident after I found my seat.**<br>找到座位后，我感觉更有信心了。 |`,
      sample: `This morning I took the train alone for the first time. I arrived early and checked the platform twice. When the train started moving, I felt nervous, but then I watched the fields outside the window and slowly relaxed. Looking back, I felt more confident than I expected.`,
    },
    essay: {
      title: '学生该不该做兼职',
      framework: `| 提出立场 | **I believe students should take part-time jobs.**<br>首段先给出明确观点 |
| 给出理由并举例 | **One reason is that part-time work builds responsibility.**<br>一个理由配一个具体例子 |`,
      expressions: `| **one reason is that...**<br>引出论点中的一个理由 | **One reason is that the work teaches time management.**<br>一个原因是这份工作能锻炼时间管理。 |
| **for example**<br>引出具体例子 | **For example, a student may learn to plan study time better.**<br>例如，学生可能学会更好地安排学习时间。 |`,
      patterns: `| **I believe...**<br>明确表达立场 | **I believe schools should offer more career talks.**<br>我认为学校应该提供更多职业讲座。 |`,
      sample: `I believe students should take part-time jobs. One reason is that part-time work builds responsibility. For example, a student who works in a cafe must arrive on time and finish each task carefully. Another reason is that the job helps students understand the value of money. Therefore, a suitable part-time job can be useful if study still comes first.`,
    },
    paragraph: {
      title: '学校附近的咖啡馆',
      framework: `| 先写中心句 | **The café near my school is my usual study place.**<br>第一句先点明这段要写什么 |
| 再补具体细节 | **It is quiet in the afternoon, and the seats are wide.**<br>随后补位置、氛围或原因 |`,
      expressions: `| **my usual...**<br>介绍习惯去处时常用 | **This is my usual place to review notes.**<br>这是我常用来复习笔记的地方。 |
| **stay open late**<br>营业到很晚 | **The café stays open late, so I can review after class.**<br>这家店营业到很晚，所以我下课后还能去复习。 |`,
      patterns: `| **..., and ...**<br>在同一段里并列补充细节 | **The café is near the library, and it stays open late.**<br>这家咖啡店靠近图书馆，而且营业到很晚。 |`,
      sample: `The café near my school is my usual study place. It is quiet in the afternoon, and the seats are wide. I often review notes there after class because the light is soft and the staff do not rush customers away.`,
    },
  };

  const sample = samples[genre] ?? samples.paragraph;
  return `# ${sample.title}

${includeFramework ? `${heading('写作框架')}

按这类文体把内容顺序讲清楚，只保留组织文章真正需要的信息。

| 表达功能 | 可借鉴表达 |
| --- | --- |
${sample.framework}

` : ''}${includeExpressions ? `${heading('核心表达与搭配')}

### 本题常用说法

| 表达 | 例句 |
| --- | --- |
${sample.expressions}

` : ''}${includePatterns ? `${heading('关键句型与语言选择')}

### 本课关键说法

先说明这个说法怎么用、适合什么场合，再给例句。

| 句型 | 例句 |
| --- | --- |
${sample.patterns}

` : ''}${includeSample ? `${heading('示范写作与语言拆解')}

${sample.sample}

- 先看范文如何完成任务，再拆其中最值得带走的说法。
` : ''}`.trim();
}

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
  const genreKey = input.genre ?? 'paragraph';
  const genre = ({ journal: '日记', message: '消息', email: '邮件', paragraph: '短段落', essay: '议论文' } as Record<string, string>)[genreKey] ?? '写作';
  const docTitle = input.title?.trim() || '写作练习';
  const requirements = input.requirements?.filter(Boolean).map((item) => `- ${item}`).join('\n') || '（未单独填写，以题目正文为准）';
  const rubric = input.rubric?.filter(Boolean).map((item) => `- ${item}`).join('\n') || '（未填写）';
  const selectedBriefs = sections
    .map((id) => WRITING_SECTION_BRIEFS[id])
    .filter(Boolean)
    .map((item) => `- ${item}`)
    .join('\n');
  const lengthHint = {
    brief: genreKey === 'message'
      ? '消息题按精简写：全文大约 1,800–3,200 个中英文字符。讲清短消息真正用得上的结构和表达即可。'
      : '按精简写：全文大约 2,000–3,800 个中英文字符。只保留本题最必要的框架、表达和 1 篇短示范。',
    standard: genreKey === 'message'
      ? '消息题按适中写：全文大约 3,200–5,500 个中英文字符。深度要够，但不要把短消息扩写成邮件或议论文。'
      : '按适中写：全文大约 4,000–7,000 个中英文字符。以知识密度决定篇幅，不能靠重复凑字数。',
    full: genreKey === 'message'
      ? '消息题按完整写：全文大约 5,000–8,000 个中英文字符。可以多给可迁移表达，但仍按短消息来写。'
      : '按完整写：全文大约 7,000–11,000 个中英文字符。可以展开更多句型和示范拆解，不能靠重复凑字数。',
  }[length];
  const messageRule = genreKey === 'message'
    ? '这是短信、聊天消息或微信消息。范文和表达建议按短消息来写：首句直接回应事情，口语化但仍礼貌。不要把 Dear、Best regards、签名等邮件格式写进范文。本题通常只需 30–80 词。'
    : '';

  return `# 角色与任务

你是一名资深英语写作教师与学习内容编辑。请根据下面一份已经定稿的${genre}题，编写可独立阅读的英语教学文档，供中文学习者在作答前理解任务、组织内容并迁移表达。

教学文档的主体必须是可迁移的英语知识：高价值词汇、搭配、句块、实用说法、语域与表达差别。先讲说法怎么用、信息怎么组织，再给例句。语法有用，放在说法之后作归纳总结。学的是英语本身。文风简洁、专业。题目正文学习者已经看过，因此不要复述题意、角色、对象、要求或评分标准，也不要把它们改写成大段“审题指导”。不要写学习计划、打卡、课后练习、鼓励口号或对生成过程的说明。不要只给一篇范文了事。
${messageRule ? `\n${messageRule}\n` : ''}
${buildTeachingDocumentControlBlock({
    kind: 'writing',
    length,
    instruction: input.instruction,
    sections,
    lengthHint,
  })}

## 本次要讲的内容

${selectedBriefs}

请根据本题材料自行组织文档。不要套用一份待填空的固定骨架，也不要为了凑齐未勾选的部分而扩写。若使用「一、二、三」编号，从「一」开始按本次实际写出的章节连续编号。文档标题直接用「${docTitle}」，不要加「写作教学」「写作文档」或「教学文档」这类前后缀。

## 排版习惯

直接输出 Markdown。表格用两列。左列写功能、表达或句型，下一行用 \`<br>\` 接简明中文释义或用法。右列写完整英文例句并加粗，下一行用 \`<br>\` 接自然中文翻译。单元格内中英对照写成：

\`**English expression**<br>中文\`

不要把中文和英文写在同一行，不要用三列表。使用简体中文；英文表达和例句自然准确。不要使用表情符号，也不要使用“不是……而是……”这种模板化表述。

## 例文

下面这份例文只示范密度、表格写法和讲义语气。不要照抄其中的题目、例句、小节标题或事实。请根据本题重新选择真正用得上的内容。

\`\`\`markdown
${writingTeachingExample(genreKey, sections)}
\`\`\`

## 输入材料

题目标题：${docTitle}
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
