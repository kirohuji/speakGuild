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
}): string {
  const directionLabel = input.direction === 'zh_to_en' ? '中译英' : '英译中'
  const scopeLabel = input.scope === 'article' ? '篇章翻译' : '单句翻译'
  const sourceLang = input.direction === 'zh_to_en' ? '中文' : '英文'
  const targetLang = input.direction === 'zh_to_en' ? '英文' : '中文'
  const docTitle = input.sourceTitle?.trim() || input.title?.trim() || '翻译练习'
  const expressionHint = input.direction === 'zh_to_en'
    ? '「表达」列写可迁移的英文短语或搭配，下一行用 `<br>` 接中文释义。「例句」列写完整英文例句并加粗，下一行用 `<br>` 接自然中文翻译。'
    : '「表达」列写可迁移的中文译法，必要时下一行用 `<br>` 接对应英文。「例句」列写完整中文例句并加粗，下一行用 `<br>` 接对应英文。'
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

  const lengthHint = input.scope === 'sentence'
    ? '文档目标约 3,500–6,500 个中英文字符；单句题也要给出可迁移搭配和句型，不要写成空泛翻译技巧总论。'
    : '文档目标约 5,000–9,000 个中英文字符；按语言功能重组知识，不要逐段复述原文，也不要靠重复凑字数。'

  return `# 角色与任务

你是一名资深中英互译教师与学习内容编辑。请根据下面一份已经定稿的${directionLabel}${scopeLabel}题，编写可独立阅读的英语教学文档，供中文学习者在作答前掌握可迁移的表达、句型和常见错误。

教学文档的主体必须是可迁移的语言知识。学习者已经能看到原文，因此不要复述题意，不要写翻译思路总表，不要给整篇示范译文，也不要逐句拆解范文。不要写学习计划、打卡、课后练习、鼓励口号或对生成过程的说明。

${lengthHint}

## 固定排版

直接输出 Markdown。必须严格使用下面这一套结构，不要改大节名称，不要增加第三大节，不要使用「翻译教学：」标题前缀。

${expressionHint}

表格必须是两列。单元格内中英对照一律写成：

\`**English expression**<br>中文\`

不要把中文和英文写在同一行，不要用三列表，不要在表格外再堆一长串用法说明。

\`\`\`markdown
# ${docTitle}

## 一、核心表达与搭配

### 场景或功能分组名

| 表达 | 例句 |
| --- | --- |
| **target expression**<br>中文释义 | **Full example sentence.**<br>对应中文翻译。 |

### 另一个分组名

| 表达 | 例句 |
| --- | --- |
| **another expression**<br>中文释义 | **Another example sentence.**<br>对应中文翻译。 |

---

## 二、关键句型与语法

### 1. 本课最需要的句型或语法点

用一两句中文说明这个点在本题里怎么用。

| 时态 / 结构 | 例句 |
| --- | --- |
| **结构名称**<br>简短中文说明 | **Example sentence.**<br>对应中文翻译。 |

### 2. 另一个句型

必要时先用一两句中文说明，再给表格。

| 结构 | 例句 |
| --- | --- |
| **pattern** | **Example sentence.**<br>对应中文翻译。 |

### 3. 常见表达错误

| 不推荐的表达 | 正确表达 |
| --- | --- |
| wrong learner expression | **correct expression**<br>结构说明<br>——<br>**Example sentence.**<br>对应中文翻译。<br><br>**Another example.**<br>对应中文翻译。 |
\`\`\`

具体要求：

1. 标题只用题目或来源标题，不要加「翻译教学：」。
2. 第一节按语义分成 3–5 个小节，每节一张「表达 | 例句」表；每表大约 6–10 行，优先收本题会用到、也能迁移到相似日记／叙事场景的搭配。
3. 第二节写 5–7 个小节。前几节讲时态、连续动作、动词结构、时间原因转折、感受愿望等与本题直接相关的句型；最后一节固定为「常见表达错误」。
4. 「常见表达错误」收 6–10 条本题学习者容易写错的说法。正确表达单元格按示例写成：正确说法、结构说明、分隔线、两条双语例句。
5. 两大节之间、以及全文末尾都保留 \`---\`。
6. 使用简体中文；英文表达和例句自然准确。不要使用表情符号，也不要使用“不是……而是……”这种模板化表述。

## 输入材料

题目标题：${input.title?.trim() || '（未填写）'}
题目摘要：${input.description?.trim() || '（未填写）'}
难度：${input.difficulty?.trim() || '（未填写）'}
英文提示：${input.promptEn?.trim() || '（未填写）'}
中文提示：${input.promptZh?.trim() || '（未填写）'}
翻译方向：${directionLabel}
练习范围：${scopeLabel}
来源标题：${input.sourceTitle?.trim() || '（未填写）'}

### 原文与参考资料

${segmentsBlock}

只返回完整 Markdown 教学文档。`
}
