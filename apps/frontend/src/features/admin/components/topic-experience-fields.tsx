import { useMemo, useState, useRef, useEffect, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { CaseUpper, ClipboardCheck, Download, Eye, FilePenLine, FileText, Headphones, Languages, Lightbulb, Loader2, Minus, Plus, Scissors, Sparkles, Trash2, Upload, Play, Pause, Clock, Music, FileAudio, GripVertical, Volume2, Split, ChevronLeft, ChevronRight, X, Timer, History } from 'lucide-react'
import { toast } from 'sonner'
import { MarkdownRenderer } from '@/components/common/markdown-renderer'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Select } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { cn } from '@/lib/cn'
import { getFileAssetPrivateUrl } from '@/features/file-assets/api'
import { createFileAssetReference, getFileAssetContentUrl } from '@/lib/file-asset-reference'
import { ListeningPaperPdfPreview } from '@/features/learning/components/listening-paper-pdf-preview'
import { synthesizeAsset, synthesizeEnttsAsset, type TtsProviderKey } from '@/lib/tts-api'
import { usePreferencesStore } from '@/stores/preferences.store'
import { type Scene, type TrainingTopic } from '../api-content-admin'
import { contentExperienceAdminApi, type AiTopicDraft, type TeachingDocumentGeneratePayload } from '../api-content-experiences'
import { TeachingDocumentGeneratePopover, type TeachingDocumentGenerateOptions } from './teaching-document-generate-popover'
import { ExperienceAiInstructionPopover, type ExperienceAiInstructionOptions, type ExperienceAiSupportField } from './experience-ai-instruction-popover'
import {
  enqueueListeningPipelineFromText,
  enqueueListeningPipelineFromExistingAudio,
  enqueueListeningTranslateTranscript,
  getTrainingTopic,
  translateListeningTranscript,
  type ListeningTranscriptSegment,
} from '../api-content-admin'
import { uploadFileToCosAndComplete } from '@/features/file-assets/api'
import { adminTasksApi } from '../api-admin-tasks'
import { listAiProviders, type AiProviderItem } from '../api-ai-models'
import { joinAlignedSentences, splitAlignedSentences } from '../lib/translation-align'
import { FileUploadField } from './file-upload-field'
import { withoutWritingRequirements } from '@/features/learning/components/writing-task-card'
import { ReadingLearnerPhonePreview } from './reading-learner-phone-preview'
import { WritingLearnerPhonePreview } from './writing-learner-phone-preview'
import { VnLineAudioGenerator } from './vn-line-audio-generator'

type Props = {
  mode: Exclude<Scene['contentMode'], 'practice' | 'novel' | 'story'>
  value: Record<string, any>
  mediaAssetId?: string | null
  transcript?: TrainingTopic['transcript']
  sceneId: string
  topicId?: string
  /** 话题类型（如 cet4），用于四级听力试卷 PDF 等类型专属附件 */
  topicType?: string
  draftContext?: {
    title?: string
    description?: string
    promptEn?: string
    promptZh?: string
    difficulty?: string
    suggestedDurationSec?: number
    unitTitle?: string
    teachingMarkdown?: string
    vocabulary?: string[]
    chunks?: string[]
    sentencePatterns?: string[]
    vocabularyItems?: Array<{ title: string; meaning?: string | null; description?: string | null }>
    chunkItems?: Array<{ title: string; meaning?: string | null; description?: string | null }>
    patternItems?: Array<{ title: string; meaning?: string | null; description?: string | null }>
  }
  onApplyDraft?: (draft: AiTopicDraft) => void
  /** 体验题（对话／写作／阅读／翻译／听力）生成教学文档后写回话题 teachingMarkdown */
  onApplyTeachingMarkdown?: (markdown: string) => void
  onChange: (next: { contentConfig?: Record<string, any>; mediaAssetId?: string | null; transcript?: TrainingTopic['transcript'] }) => void
  headerControlsEl?: HTMLElement | null
  expectHeaderSlot?: boolean
}

const lines = (value: string) => value.split('\n').map((item) => item.trim()).filter(Boolean)

const toTeachingDocumentPayload = (options: TeachingDocumentGenerateOptions): TeachingDocumentGeneratePayload => ({
  length: options.length,
  instruction: options.instruction || undefined,
  sections: options.sections,
})

const toExperienceAiInstructionPayload = (options: ExperienceAiInstructionOptions) => ({
  instruction: options.instruction || undefined,
  fields: options.fields,
})

const supportField = (id: string, label: string, missing: boolean): ExperienceAiSupportField => ({
  id,
  label,
  defaultChecked: missing,
})

type DialogueTurn = {
  aText: string
  hint: string
  referenceAnswer?: string
  referenceExplanation?: string
  aAudioUrl?: string
  referenceAudioUrl?: string
}

const markdownValue = (value?: string) => value?.trim() || '（未填写）'

function buildDialogueMarkdown({
  title,
  description,
  promptEn,
  promptZh,
  situation,
  turns,
}: {
  title?: string
  description?: string
  promptEn?: string
  promptZh?: string
  situation?: string
  turns: DialogueTurn[]
}) {
  const dialogueSections = turns.length
    ? turns.map((turn, index) => [
        `### 第 ${index + 1} 轮`,
        '',
        '**A 台词**',
        '',
        markdownValue(turn.aText),
        '',
        '**B 中文提示**',
        '',
        markdownValue(turn.hint),
        '',
        '**B 参考答案**',
        '',
        markdownValue(turn.referenceAnswer),
        '',
        '**参考见解**',
        '',
        markdownValue(turn.referenceExplanation),
      ].join('\n')).join('\n\n')
    : '（暂无对话轮次）'

  return [
    `# ${markdownValue(title)}`,
    '',
    '## 情境描述',
    '',
    markdownValue(situation),
    '',
    '## 对话轮次',
    '',
    dialogueSections,
    '',
    '## 话题说明',
    '',
    markdownValue(description),
    '',
    '### 英文提示',
    '',
    markdownValue(promptEn),
    '',
    '### 中文提示',
    '',
    markdownValue(promptZh),
    '',
  ].join('\n')
}

function safeDownloadFilename(title: string | undefined, fallback: string, ext: string) {
  const safeTitle = title
    ?.trim()
    .replace(/[<>:"/\\|?*\u0000-\u001F]/g, '-')
    .replace(/[. ]+$/g, '')
  return `${safeTitle || fallback}.${ext.replace(/^\./, '')}`
}

function safeMarkdownFilename(title?: string) {
  return safeDownloadFilename(title, '对话写作题', 'md')
}

function downloadTextFile(content: string, filename: string, mimeType: string) {
  const url = URL.createObjectURL(new Blob([`\uFEFF${content}`], { type: `${mimeType};charset=utf-8` }))
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  URL.revokeObjectURL(url)
}

export function TopicExperienceFields({ mode, value, mediaAssetId, transcript, sceneId, topicId, topicType, draftContext, onApplyDraft, onApplyTeachingMarkdown, onChange, headerControlsEl, expectHeaderSlot }: Props) {
  if (mode === 'writing') {
    return (
      <WritingFields
        sceneId={sceneId}
        context={draftContext}
        value={value.writing ?? {}}
        onApplyDraft={onApplyDraft}
        onApplyTeachingMarkdown={onApplyTeachingMarkdown}
        onChange={(writing) => onChange({ contentConfig: { ...value, writing } })}
        headerControlsEl={headerControlsEl}
        expectHeaderSlot={expectHeaderSlot}
      />
    )
  }
  if (mode === 'reading') {
    return (
      <ReadingFields
        sceneId={sceneId}
        context={draftContext}
        value={value.reading ?? { questions: [] }}
        onApplyDraft={onApplyDraft}
        onApplyTeachingMarkdown={onApplyTeachingMarkdown}
        onChange={(reading) => onChange({ contentConfig: { ...value, reading } })}
        headerControlsEl={headerControlsEl}
        expectHeaderSlot={expectHeaderSlot}
      />
    )
  }
  return (
    <ListeningFields
      sceneId={sceneId}
      topicId={topicId}
      topicType={topicType}
      context={draftContext}
      value={value.listening ?? {}}
      mediaAssetId={mediaAssetId}
      transcript={transcript ?? []}
      onApplyDraft={onApplyDraft}
      onApplyTeachingMarkdown={onApplyTeachingMarkdown}
      onChange={(next) => onChange({ contentConfig: { ...value, listening: next.listening }, mediaAssetId: next.mediaAssetId, transcript: next.transcript })}
    />
  )
}

function WritingFields({
  value,
  sceneId,
  context,
  onApplyDraft,
  onApplyTeachingMarkdown,
  onChange,
  headerControlsEl,
  expectHeaderSlot,
}: {
  value: Record<string, any>
  sceneId: string
  context?: Props['draftContext']
  onApplyDraft?: (draft: AiTopicDraft) => void
  onApplyTeachingMarkdown?: (markdown: string) => void
  onChange: (value: Record<string, any>) => void
  headerControlsEl?: HTMLElement | null
  expectHeaderSlot?: boolean
}) {
  const [instruction, setInstruction] = useState('')
  const [generating, setGenerating] = useState(false)
  const [generatingReferences, setGeneratingReferences] = useState(false)
  const [generatingSupport, setGeneratingSupport] = useState(false)
  const [generatingDialogueAudio, setGeneratingDialogueAudio] = useState(false)
  const [polishingDialogue, setPolishingDialogue] = useState(false)
  const [generatingTeachingDoc, setGeneratingTeachingDoc] = useState(false)
  const [dialogueVoiceConfigOpen, setDialogueVoiceConfigOpen] = useState(false)
  const [previewOpen, setPreviewOpen] = useState(false)
  const isDialogue = value.genre === 'dialogue'
  const isTranslation = value.genre === 'translation'
  const isMessage = value.genre === 'message'
  const isParagraph = value.genre === 'paragraph'
  const isEssay = value.genre === 'essay'
  const isFormal = value.genre === 'essay' || value.genre === 'email'
  const defaultMinWords = isDialogue ? 40 : isMessage ? 30 : isParagraph ? 80 : isEssay ? 150 : 80
  const defaultMaxWords = isDialogue ? 120 : isMessage ? 80 : isParagraph ? 120 : isEssay ? 220 : 180

  const applyWritingGenre = (nextGenre: string) => {
    const reset: Record<string, any> = { genre: nextGenre }
    if (nextGenre === 'translation') {
      reset.questionMarkdown = undefined
      reset.candidateRole = undefined
      reset.audience = undefined
      reset.purpose = undefined
      reset.requirements = undefined
      reset.rubric = undefined
      reset.turns = undefined
      reset.situation = undefined
      reset.direction = 'zh_to_en'
      reset.scope = 'sentence'
      reset.sourceTitle = context?.title?.trim() || ''
      reset.sourceText = ''
      reset.segments = [{ id: 's1', source: '', reference: '', hint: '', referenceExplanation: '' }]
      reset.minWords = 0
      reset.maxWords = 500
    } else if (nextGenre === 'dialogue') {
      reset.questionMarkdown = undefined
      reset.candidateRole = undefined
      reset.audience = undefined
      reset.purpose = undefined
      reset.requirements = undefined
      reset.rubric = undefined
      reset.minWords = 40
      reset.maxWords = 120
    } else if (nextGenre === 'message') {
      reset.turns = undefined
      reset.direction = undefined
      reset.scope = undefined
      reset.sourceTitle = undefined
      reset.sourceText = undefined
      reset.segments = undefined
      reset.minWords = 30
      reset.maxWords = 80
    } else if (nextGenre === 'email') {
      reset.turns = undefined
      reset.direction = undefined
      reset.scope = undefined
      reset.sourceTitle = undefined
      reset.sourceText = undefined
      reset.segments = undefined
      reset.minWords = 80
      reset.maxWords = 180
    } else if (value.genre === 'dialogue' || value.genre === 'translation') {
      reset.turns = undefined
      reset.situation = undefined
      reset.direction = undefined
      reset.scope = undefined
      reset.sourceTitle = undefined
      reset.sourceText = undefined
      reset.segments = undefined
      reset.questionMarkdown = ''
      reset.minWords = 80
      reset.maxWords = 180
    } else if (nextGenre === 'paragraph') {
      reset.minWords = 80
      reset.maxWords = 120
    } else if (nextGenre === 'essay') {
      reset.minWords = 150
      reset.maxWords = 220
    } else if (nextGenre === 'journal') {
      reset.minWords = 80
      reset.maxWords = 180
    }
    onChange({ ...value, ...reset })
  }

  const generateDraft = async () => {
    if (generating) return
    setGenerating(true)
    try {
      const draft = await contentExperienceAdminApi.generateWritingTopic(sceneId, {
        instruction: instruction.trim() || undefined,
        genre: value.genre ?? 'paragraph',
        translationDirection: value.direction ?? 'zh_to_en',
        translationScope: value.scope ?? 'sentence',
        minWords: isTranslation ? undefined : Number(value.minWords) || defaultMinWords,
        maxWords: isTranslation ? undefined : Number(value.maxWords) || defaultMaxWords,
        difficulty: context?.difficulty,
        currentTitle: context?.title,
        currentPromptEn: context?.promptEn,
        currentQuestionMarkdown: isDialogue || isTranslation ? undefined : value.questionMarkdown,
        vocabulary: context?.vocabulary,
        chunks: context?.chunks,
        sentencePatterns: context?.sentencePatterns,
      })
      onApplyDraft?.(draft)
      toast.success('AI 题目已回填，请检查后保存')
    } catch (error: any) {
      toast.error(error?.message || 'AI 写作题生成失败')
    } finally {
      setGenerating(false)
    }
  }

  const requirements: string[] = value.requirements ?? []
  const turns: DialogueTurn[] = value.turns ?? []
  const dialogueAudio = value.dialogueAudio ?? {}
  const ttsBackend = usePreferencesStore((state) => state.ttsBackend)
  const generateEnttsLine = async (text: string, speaker: 'a' | 'b', lineIndex: number) => {
    const config = dialogueAudio[speaker] ?? {}
    const result = await synthesizeEnttsAsset({
      text,
      accent: config.enttsAccent === 'uk' ? 'uk' : 'us',
      gender: config.enttsGender === 'male' ? 'male' : 'female',
      bizId: `${sceneId}:dialogue:${lineIndex}:${speaker}`,
    })
    return result.url
  }

  const generateMissingDialogueAudio = async () => {
    if (generatingDialogueAudio || !turns.length) return
    const missingCount = turns.reduce((count, turn) => count + Number(Boolean(turn.aText.trim() && !turn.aAudioUrl)) + Number(Boolean(turn.referenceAnswer?.trim() && !turn.referenceAudioUrl)), 0)
    if (!missingCount) { toast.success('所有可生成台词都已有音频'); return }
    setGeneratingDialogueAudio(true)
    try {
      const synthesizeLine = async (text: string, speaker: 'a' | 'b', lineIndex: number) => {
        const config = { ...ttsBackend, ...(dialogueAudio[speaker] ?? {}) }
        if (config.source === 'entts') {
          return generateEnttsLine(text, speaker, lineIndex)
        }
        const result = await synthesizeAsset({
          text,
          provider: config.provider as TtsProviderKey,
          model: config.model,
          voiceId: config.voiceId,
          params: config.params,
          bizType: 'tts_writing_dialogue',
          bizId: `${sceneId}:dialogue:${lineIndex}:${speaker}`,
        })
        return createFileAssetReference(result.assetId)
      }
      const nextTurns = await Promise.all(turns.map(async (turn, index) => ({
        ...turn,
        aAudioUrl: turn.aAudioUrl || !turn.aText.trim() ? turn.aAudioUrl : await synthesizeLine(turn.aText.trim(), 'a', index * 2),
        referenceAudioUrl: turn.referenceAudioUrl || !turn.referenceAnswer?.trim() ? turn.referenceAudioUrl : await synthesizeLine(turn.referenceAnswer.trim(), 'b', index * 2 + 1),
      })))
      onChange({ ...value, turns: nextTurns })
      toast.success(`已生成 ${missingCount} 段对话音频`)
    } catch (error: any) {
      toast.error(error?.message || '批量生成对话音频失败')
    } finally {
      setGeneratingDialogueAudio(false)
    }
  }

  const generateDialogueReferences = async (options: ExperienceAiInstructionOptions) => {
    if (generatingReferences || !turns.length) return
    if (turns.some((turn) => !turn.aText.trim())) { toast.error('请先填写每轮 A 的台词'); return }
    setGeneratingReferences(true)
    try {
      const result = await contentExperienceAdminApi.generateDialogueReferences(sceneId, {
        situation: value.situation,
        turns,
        difficulty: context?.difficulty,
        vocabulary: context?.vocabulary,
        chunks: context?.chunks,
        sentencePatterns: context?.sentencePatterns,
        ...toExperienceAiInstructionPayload(options),
      })
      onChange({
        ...value,
        turns: turns.map((turn, index) => ({
          ...turn,
          hint: options.fields.includes('hint') ? (result.turns[index]?.hint || turn.hint) : turn.hint,
          referenceAnswer: options.fields.includes('referenceAnswer') ? (result.turns[index]?.referenceAnswer || turn.referenceAnswer) : turn.referenceAnswer,
          referenceExplanation: options.fields.includes('explanation') ? (result.turns[index]?.referenceExplanation || turn.referenceExplanation) : turn.referenceExplanation,
        })),
      })
      toast.success('已按勾选项补全对话资料')
    } catch (error: any) {
      toast.error(error?.message || 'AI 补全参考答案失败')
    } finally {
      setGeneratingReferences(false)
    }
  }

  const generateWritingSupport = async (options: ExperienceAiInstructionOptions) => {
    if (generatingSupport || !String(value.questionMarkdown ?? '').trim()) return
    setGeneratingSupport(true)
    try {
      const result = await contentExperienceAdminApi.generateWritingSupport(sceneId, {
        questionMarkdown: value.questionMarkdown,
        genre: value.genre ?? 'paragraph',
        situation: value.situation,
        requirements,
        difficulty: context?.difficulty,
        vocabulary: context?.vocabulary,
        chunks: context?.chunks,
        sentencePatterns: context?.sentencePatterns,
        ...toExperienceAiInstructionPayload(options),
      })
      onChange({
        ...value,
        situation: options.fields.includes('situation') ? (result.situation || value.situation) : value.situation,
        requirements: options.fields.includes('requirements') ? (result.requirements.length ? result.requirements : requirements) : requirements,
        referenceAnswer: options.fields.includes('referenceAnswer') ? (result.referenceAnswer || value.referenceAnswer) : value.referenceAnswer,
        referenceExplanation: options.fields.includes('explanation') ? (result.referenceExplanation || value.referenceExplanation) : value.referenceExplanation,
      })
      toast.success('已按勾选项补全写作资料')
    } catch (error: any) {
      toast.error(error?.message || 'AI 补全写作资料失败')
    } finally {
      setGeneratingSupport(false)
    }
  }

  const currentDialogueMarkdown = () => buildDialogueMarkdown({
    title: context?.title,
    description: context?.description,
    promptEn: context?.promptEn,
    promptZh: context?.promptZh,
    situation: value.situation ?? value.purpose,
    turns,
  })

  const exportDialogueMarkdown = () => {
    downloadTextFile(currentDialogueMarkdown(), safeMarkdownFilename(context?.title), 'text/markdown')
    toast.success('对话内容已导出为 Markdown')
  }

  const polishDialogueMarkdown = async () => {
    if (polishingDialogue || generatingTeachingDoc || !turns.length) return
    if (turns.some((turn) => !turn.aText.trim())) {
      toast.error('请先填写每轮 A 的台词')
      return
    }
    setPolishingDialogue(true)
    try {
      const result = await contentExperienceAdminApi.polishDialogueMarkdown(sceneId, {
        markdown: currentDialogueMarkdown(),
      })
      const nextWriting = {
        ...value,
        situation: result.situation || value.situation,
        turns: result.turns.map((turn, index) => ({
          ...turn,
          aAudioUrl: turns[index]?.aAudioUrl,
          referenceAudioUrl: turns[index]?.referenceAudioUrl,
        })),
      }
      // 一次回填话题字段 + 对话写作配置，避免与 onChange 分两次 setState 互相覆盖
      onApplyDraft?.({
        title: result.title || context?.title || '',
        description: result.description || context?.description || '',
        promptEn: result.promptEn || context?.promptEn || '',
        promptZh: result.promptZh || context?.promptZh || '',
        difficulty: context?.difficulty || 'L2',
        suggestedDurationSec: context?.suggestedDurationSec || 600,
        contentConfig: { writing: nextWriting },
      })
      toast.success('对话已润色并回填，请检查后保存')
    } catch (error: any) {
      toast.error(error?.message || 'AI 润色对话失败')
    } finally {
      setPolishingDialogue(false)
    }
  }

  const generateDialogueTeachingDocument = async (options: TeachingDocumentGenerateOptions) => {
    if (generatingTeachingDoc || polishingDialogue || !turns.length) return
    if (turns.some((turn) => !turn.aText.trim())) {
      toast.error('请先填写每轮 A 的台词')
      return
    }
    setGeneratingTeachingDoc(true)
    try {
      const result = await contentExperienceAdminApi.generateDialogueTeachingDocument(sceneId, {
        markdown: currentDialogueMarkdown(),
        ...toTeachingDocumentPayload(options),
      })
      onApplyTeachingMarkdown?.(result.markdown)
      toast.success('教学文档已生成，请到「教学文档」Tab 查看后保存')
    } catch (error: any) {
      toast.error(error?.message || 'AI 生成教学文档失败')
    } finally {
      setGeneratingTeachingDoc(false)
    }
  }

  const generateWritingTeachingDocument = async (options: TeachingDocumentGenerateOptions) => {
    const questionMarkdown = String(value.questionMarkdown ?? '').trim()
    if (generatingTeachingDoc || generatingSupport) return
    if (questionMarkdown.length < 40) {
      toast.error('请先完善题目正文后再生成教学文档')
      return
    }
    setGeneratingTeachingDoc(true)
    try {
      const result = await contentExperienceAdminApi.generateWritingTeachingDocument(sceneId, {
        questionMarkdown,
        title: context?.title,
        description: context?.description,
        difficulty: context?.difficulty,
        promptEn: context?.promptEn,
        promptZh: context?.promptZh,
        genre: value.genre ?? 'paragraph',
        minWords: Number(value.minWords) || defaultMinWords,
        maxWords: Number(value.maxWords) || defaultMaxWords,
        situation: value.situation,
        audience: value.audience,
        purpose: value.purpose,
        requirements,
        rubric: value.rubric,
        referenceAnswer: value.referenceAnswer,
        referenceExplanation: value.referenceExplanation,
        ...toTeachingDocumentPayload(options),
      })
      onApplyTeachingMarkdown?.(result.markdown)
      toast.success('教学文档已生成，请到「教学文档」Tab 查看后保存')
    } catch (error: any) {
      toast.error(error?.message || 'AI 生成教学文档失败')
    } finally {
      setGeneratingTeachingDoc(false)
    }
  }

  const headerControls = (
    <>
      <Button
        type="button"
        size="sm"
        variant={previewOpen ? 'secondary' : 'outline'}
        className="h-8 gap-1.5"
        onClick={() => setPreviewOpen((open) => !open)}
        aria-pressed={previewOpen}
      >
        <Eye className="size-3.5" />
        考生视图
      </Button>
      <div className="w-[8.5rem]">
        <Select value={value.genre ?? 'paragraph'} onChange={(event) => applyWritingGenre(event.target.value)} className="h-8 text-xs" aria-label="文体">
          <option value="message">消息</option>
          <option value="journal">日记</option>
          <option value="email">邮件 / 书信</option>
          <option value="paragraph">短段落（基础）</option>
          <option value="essay">议论文 / 观点文</option>
          <option value="dialogue">对话</option>
          <option value="translation">中英互译</option>
        </Select>
      </div>
      {!isTranslation && (
        <div className="flex items-center gap-1">
          <Input type="number" min={20} value={value.minWords ?? defaultMinWords} onChange={(event) => onChange({ ...value, minWords: Number(event.target.value) })} className="h-8 w-14 px-1.5 text-xs" aria-label="最少词数" />
          <span className="text-[11px] text-muted-foreground">–</span>
          <Input type="number" min={20} value={value.maxWords ?? defaultMaxWords} onChange={(event) => onChange({ ...value, maxWords: Number(event.target.value) })} className="h-8 w-14 px-1.5 text-xs" aria-label="最多词数" />
          <span className="text-[11px] text-muted-foreground">词</span>
        </div>
      )}
    </>
  )
  const writingAssistant = (
    <Popover>
      <PopoverTrigger asChild>
        <Button type="button" size="sm" variant="outline" className="h-8 gap-1.5" title="描述题目要求，由 AI 生成完整题目"><Sparkles className="size-3.5 text-primary" />AI 命题助手</Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-[min(40rem,calc(100vw-2rem))] space-y-3 p-4">
        <p className="text-sm font-semibold">AI 命题助手</p>
        <Textarea value={instruction} onChange={(event) => setInstruction(event.target.value)} className="min-h-52 resize-y border-0 bg-muted/35 shadow-none focus-visible:ring-0" maxLength={2000} placeholder={isTranslation ? '单句例：B1，中译英单句。主题：第一次租房。只要一句，如“这是我第一次租房。”\n篇章例：B1，中译英篇章。写一篇 8 段日常日记：按一天顺序推进，每段 1–3 句，最后一段收束当天感受。不要把多件事塞进同一段。' : isDialogue ? '例如：两个学生在食堂讨论周末计划，A 邀请 B 去爬山，B 有事但想改天。' : isMessage ? '例如：B1，消息。约好周末看电影但周六有事，给同学发短消息改期，给两个新时间，像微信聊天，不要写成邮件。词数 40–70。' : isParagraph ? '例如：B1，短段落。介绍你最常去的一家咖啡店：先写中心句，再补位置、氛围和你喜欢它的一个原因。只写一段，80–120 词。' : isEssay ? '例如：B2，议论文。有人认为学生应多做兼职，你是否同意？写多段短文：明确立场、给出两个理由并各举一例。150–220 词。' : '例如：B1 学生收到学校社团延期通知，需要给组织者写一封邮件，说明影响、提出两个问题并建议新的时间。'} />
        <Button type="button" onClick={generateDraft} disabled={generating} size="sm" className="w-full">{generating ? <Loader2 className="mr-1.5 size-3.5 animate-spin" /> : <Sparkles className="mr-1.5 size-3.5" />}{generating ? '正在命题' : '生成完整题目'}</Button>
      </PopoverContent>
    </Popover>
  )

  return (
    <div className="relative h-full min-h-0 overflow-hidden">
      {headerControlsEl ? createPortal(<div className="flex flex-wrap items-center justify-end gap-1.5">{headerControls}</div>, headerControlsEl) : null}
      <div className={cn(
        'flex h-full min-h-0 min-w-0 flex-col transition-[padding] duration-300 ease-out',
        previewOpen && 'pr-[calc(19rem+0.75rem)]',
      )}>
      {!headerControlsEl && !expectHeaderSlot && (
        <div className="flex flex-wrap items-center justify-end gap-1.5 rounded-xl border border-border/70 bg-muted/[0.16] px-3 py-2">{headerControls}</div>
      )}

      {/* ====== 对话模式专属 UI ====== */}
      {isTranslation ? (
        <TranslationFields
          value={value}
          sceneId={sceneId}
          context={context}
          onApplyTeachingMarkdown={onApplyTeachingMarkdown}
          onChange={onChange}
          assistant={writingAssistant}
        />
      ) : isDialogue ? (
        <DialogueWritingFields
          value={value}
          sceneId={sceneId}
          onChange={onChange}
          assistant={writingAssistant}
          dialogueVoiceConfigOpen={dialogueVoiceConfigOpen}
          onToggleVoiceConfig={() => setDialogueVoiceConfigOpen((open) => !open)}
          generatingReferences={generatingReferences}
          generatingDialogueAudio={generatingDialogueAudio}
          polishingDialogue={polishingDialogue}
          generatingTeachingDoc={generatingTeachingDoc}
          onExportMarkdown={exportDialogueMarkdown}
          onPolish={polishDialogueMarkdown}
          onGenerateTeachingDoc={generateDialogueTeachingDocument}
          onGenerateAudio={generateMissingDialogueAudio}
          onGenerateReferences={generateDialogueReferences}
          generateEnttsLine={generateEnttsLine}
        />
      ) : (
        <ProseWritingFields
          value={value}
          onChange={onChange}
          assistant={writingAssistant}
          isMessage={isMessage}
          isFormal={isFormal}
          generatingSupport={generatingSupport}
          generatingTeachingDoc={generatingTeachingDoc}
          onGenerateSupport={generateWritingSupport}
          onGenerateTeachingDoc={generateWritingTeachingDocument}
        />
      )}

      </div>

      <div
        className={cn(
          'absolute inset-y-0 right-0 z-10 w-[19rem] bg-background transition-transform duration-300 ease-out',
          previewOpen ? 'translate-x-0' : 'pointer-events-none translate-x-full',
        )}
      >
        <WritingLearnerPhonePreview
          value={value}
          context={context}
          isDialogue={isDialogue}
          isTranslation={isTranslation}
          turns={turns}
          onClose={() => setPreviewOpen(false)}
        />
      </div>
      {!previewOpen && (
        <button
          type="button"
          onClick={() => setPreviewOpen(true)}
          className="absolute right-0 top-1/2 z-20 flex -translate-y-1/2 flex-col items-center gap-1 rounded-l-md border border-r-0 border-border/70 bg-background px-1.5 py-3 text-[11px] font-medium text-muted-foreground shadow-sm hover:bg-muted/40 hover:text-foreground"
          aria-label="展开考生视图"
        >
          <Eye className="size-3.5 text-primary" />
          <span className="[writing-mode:vertical-rl]">考生视图</span>
        </button>
      )}
    </div>
  )
}

type TranslationSegment = { id: string; source: string; reference: string; hint?: string; referenceExplanation?: string }
type TranslationTextView = 'zh' | 'en' | 'bilingual'

function LivePreviewMarkdownEditor({
  value,
  onChange,
  placeholder,
}: {
  value: string
  onChange: (value: string) => void
  placeholder?: string
}) {
  const [editing, setEditing] = useState(() => !value.trim())
  const inputRef = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    if (!editing) return
    const el = inputRef.current
    if (!el) return
    el.style.height = '0px'
    el.style.height = `${Math.max(el.scrollHeight, 120)}px`
    el.focus()
  }, [editing, value])

  const beginEdit = () => setEditing(true)

  if (!editing) {
    return (
      <div
        className="min-h-0 flex-1 cursor-text overflow-y-auto"
        tabIndex={0}
        onClick={beginEdit}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === 'Backspace' || event.key === 'Delete' || event.key.length === 1) {
            event.preventDefault()
            beginEdit()
          }
        }}
      >
        {value.trim() ? (
          <MarkdownRenderer
            content={value}
            className="text-sm leading-6 prose-headings:my-2 prose-p:my-1 prose-ul:my-1 prose-ol:my-1 prose-li:my-0.5"
          />
        ) : (
          <p className="whitespace-pre-wrap text-sm leading-6 text-muted-foreground/45">{placeholder}</p>
        )}
      </div>
    )
  }

  return (
    <textarea
      ref={inputRef}
      value={value}
      placeholder={placeholder}
      className="min-h-0 w-full flex-1 resize-none overflow-y-auto border-0 bg-transparent p-0 text-sm leading-6 text-foreground shadow-none outline-none ring-0 placeholder:text-muted-foreground/40"
      onChange={(event) => onChange(event.target.value)}
      onBlur={() => setEditing(false)}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault()
          setEditing(false)
        }
      }}
    />
  )
}

function AutoGrowLine({
  value,
  onChange,
  placeholder,
  className,
}: {
  value: string
  onChange: (value: string) => void
  placeholder?: string
  className?: string
}) {
  const ref = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    el.style.height = '0px'
    el.style.height = `${el.scrollHeight}px`
  }, [value])
  return (
    <textarea
      ref={ref}
      value={value}
      rows={1}
      onChange={(event) => onChange(event.target.value)}
      placeholder={placeholder}
      className={cn(
        'block w-full resize-none overflow-hidden border-0 bg-transparent p-0 text-sm leading-6 shadow-none outline-none ring-0 placeholder:text-muted-foreground/40 focus:ring-0',
        className,
      )}
    />
  )
}

function TranslationTextEditor({
  direction,
  view,
  source,
  reference,
  sourceLabel,
  referenceLabel,
  onChangeSource,
  onChangeReference,
}: {
  direction: 'zh_to_en' | 'en_to_zh'
  view: TranslationTextView
  source: string
  reference: string
  sourceLabel: string
  referenceLabel: string
  onChangeSource: (value: string) => void
  onChangeReference: (value: string) => void
}) {
  const chinese = direction === 'zh_to_en' ? source : reference
  const english = direction === 'zh_to_en' ? reference : source
  const setChinese = (next: string) => (direction === 'zh_to_en' ? onChangeSource(next) : onChangeReference(next))
  const setEnglish = (next: string) => (direction === 'zh_to_en' ? onChangeReference(next) : onChangeSource(next))
  const chineseLabel = direction === 'zh_to_en' ? sourceLabel : `${referenceLabel}（仅后台 / AI）`
  const englishLabel = direction === 'zh_to_en' ? `${referenceLabel}（仅后台 / AI）` : sourceLabel
  const zhSentences = splitAlignedSentences(chinese, 'zh')
  const enSentences = splitAlignedSentences(english, 'en')
  const pairCount = Math.max(zhSentences.length, enSentences.length, 1)
  const pairs = Array.from({ length: pairCount }, (_, index) => ({
    zh: zhSentences[index] ?? '',
    en: enSentences[index] ?? '',
  }))

  const updatePair = (index: number, patch: { zh?: string; en?: string }) => {
    const next = pairs.map((pair, pairIndex) => pairIndex === index ? { ...pair, ...patch } : pair)
    if (patch.zh !== undefined) setChinese(joinAlignedSentences(next.map((pair) => pair.zh)))
    if (patch.en !== undefined) setEnglish(joinAlignedSentences(next.map((pair) => pair.en)))
  }

  if (view === 'zh' || view === 'en') {
    const isZh = view === 'zh'
    return (
      <div className="flex min-h-0 flex-1 flex-col px-3 pb-2.5">
        <p className="mb-1.5 shrink-0 text-[11px] text-muted-foreground">{isZh ? chineseLabel : englishLabel}</p>
        <textarea
          value={isZh ? chinese : english}
          onChange={(event) => (isZh ? setChinese(event.target.value) : setEnglish(event.target.value))}
          className="min-h-0 flex-1 resize-none border-0 bg-transparent p-0 text-sm leading-7 text-foreground outline-none placeholder:text-muted-foreground/40 focus:ring-0"
          placeholder={isZh ? '输入中文' : 'Enter English'}
        />
      </div>
    )
  }

  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-3">
      <div className="mb-2 flex items-center gap-3 text-[11px] text-muted-foreground">
        <span>{chineseLabel}</span>
        <span className="text-border">/</span>
        <span>{englishLabel}</span>
      </div>
      <div className="space-y-3">
        {pairs.map((pair, index) => (
          <div key={index} className="min-w-0">
            <AutoGrowLine
              value={pair.zh}
              onChange={(zh) => updatePair(index, { zh })}
              placeholder="中文"
              className="text-foreground"
            />
            <AutoGrowLine
              value={pair.en}
              onChange={(en) => updatePair(index, { en })}
              placeholder="English"
              className="mt-0.5 text-muted-foreground"
            />
          </div>
        ))}
      </div>
    </div>
  )
}

function DialogueSpeakerVoiceConfig({
  speaker,
  config,
  onChange,
}: {
  speaker: 'A' | 'B'
  config?: Record<string, any>
  onChange: (config: Record<string, any>) => void
}) {
  const source = config?.source === 'entts' ? 'entts' : 'model'
  return (
    <div className="min-w-0">
      <div className="mb-2 flex items-center justify-between gap-2"><p className="text-xs font-semibold text-foreground">{speaker} 的声音（所有 {speaker} 台词一致）</p><Select value={source} onChange={(event) => onChange({ ...config, source: event.target.value })} className="h-8 w-32 text-xs"><option value="model">模型 TTS</option><option value="entts">免费 ENTTS</option></Select></div>
      {source === 'entts' ? <div className="grid grid-cols-2 gap-2 rounded-md border border-border bg-background p-3"><label className="space-y-1"><span className="text-[11px] text-muted-foreground">口音</span><Select value={config?.enttsAccent === 'uk' ? 'uk' : 'us'} onChange={(event) => onChange({ ...config, source: 'entts', enttsAccent: event.target.value })} className="h-8 text-xs"><option value="us">美式英语</option><option value="uk">英式英语</option></Select></label><label className="space-y-1"><span className="text-[11px] text-muted-foreground">性别</span><Select value={config?.enttsGender === 'male' ? 'male' : 'female'} onChange={(event) => onChange({ ...config, source: 'entts', enttsGender: event.target.value })} className="h-8 text-xs"><option value="female">女声</option><option value="male">男声</option></Select></label><p className="col-span-2 text-[11px] leading-4 text-muted-foreground">复用词典例句的 ENTTS 免费音频生成；一键生成会为该角色的所有缺失台词使用此口音和性别。</p></div> : <VnLineAudioGenerator text="voice configuration" speaker={speaker} configOnly characterTtsProvider={config?.provider} characterTtsModel={config?.model} characterTtsVoice={config?.voiceId} characterTtsParams={config?.params} onChange={() => undefined} onTtsConfigChange={(next) => onChange({ ...config, ...next, source: 'model' })} />}
    </div>
  )
}

type DialogueWritingView = 'a' | 'b' | 'split'

function DialogueWritingFields({
  value,
  sceneId,
  onChange,
  assistant,
  dialogueVoiceConfigOpen,
  onToggleVoiceConfig,
  generatingReferences,
  generatingDialogueAudio,
  polishingDialogue,
  generatingTeachingDoc,
  onExportMarkdown,
  onPolish,
  onGenerateTeachingDoc,
  onGenerateAudio,
  onGenerateReferences,
  generateEnttsLine,
}: {
  value: Record<string, any>
  sceneId: string
  onChange: (value: Record<string, any>) => void
  assistant?: ReactNode
  dialogueVoiceConfigOpen: boolean
  onToggleVoiceConfig: () => void
  generatingReferences: boolean
  generatingDialogueAudio: boolean
  polishingDialogue: boolean
  generatingTeachingDoc: boolean
  onExportMarkdown: () => void
  onPolish: () => void
  onGenerateTeachingDoc: (options: TeachingDocumentGenerateOptions) => void
  onGenerateAudio: () => void
  onGenerateReferences: (options: ExperienceAiInstructionOptions) => void
  generateEnttsLine: (text: string, speaker: 'a' | 'b', lineIndex: number) => Promise<string>
}) {
  const [activeIndex, setActiveIndex] = useState(0)
  const [textView, setTextView] = useState<DialogueWritingView>('split')
  const [requirementsOpen, setRequirementsOpen] = useState(false)
  const [explanationEpoch, setExplanationEpoch] = useState(0)
  const turns: DialogueTurn[] = value.turns ?? []
  const dialogueAudio = value.dialogueAudio ?? {}
  const requirements: string[] = value.requirements ?? []
  useEffect(() => {
    setActiveIndex((current) => Math.min(current, Math.max(turns.length - 1, 0)))
  }, [turns.length])
  const safeIndex = Math.min(activeIndex, Math.max(turns.length - 1, 0))
  const activeTurn = turns[safeIndex]
  const updateTurn = (index: number, patch: Partial<DialogueTurn>) => {
    onChange({ ...value, turns: turns.map((turn, itemIndex) => itemIndex === index ? { ...turn, ...patch } : turn) })
  }
  const addTurn = () => {
    onChange({ ...value, turns: [...turns, { aText: '', hint: '', referenceAnswer: '', referenceExplanation: '' }] })
    setActiveIndex(turns.length)
  }
  const removeTurn = (index: number) => {
    const next = turns.filter((_, itemIndex) => itemIndex !== index)
    onChange({ ...value, turns: next })
    setActiveIndex((current) => Math.min(current, Math.max(next.length - 1, 0)))
  }
  const busy = polishingDialogue || generatingTeachingDoc || generatingReferences || generatingDialogueAudio

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      <div className="flex shrink-0 items-start gap-2">
        <Label className="mt-2 shrink-0 text-xs text-muted-foreground">情境</Label>
        <Textarea
          value={value.situation ?? value.purpose ?? ''}
          onChange={(event) => onChange({ ...value, situation: event.target.value })}
          placeholder="例如：你和朋友 A 在咖啡店闲聊，A 问你周末有什么安排"
          className="min-h-[4.5rem] min-w-0 flex-1 resize-y text-sm"
        />
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-1.5">
        <Popover open={requirementsOpen} onOpenChange={setRequirementsOpen}>
          <PopoverTrigger asChild>
            <Button type="button" size="sm" variant="outline" className={cn('h-8 gap-1.5 text-xs', requirements.length ? 'text-primary' : 'text-muted-foreground')}>
              <Lightbulb className="size-3.5" />
              写作要点
              {requirements.length ? <span className="size-1.5 rounded-full bg-primary" /> : null}
            </Button>
          </PopoverTrigger>
          <PopoverContent align="start" className="w-[min(40rem,calc(100vw-2rem))] space-y-3 p-4">
            <div>
              <p className="text-sm font-semibold">写作要点（选填）</p>
              <p className="mt-0.5 text-xs leading-5 text-muted-foreground">给考生的可观察要求，每行一条。</p>
            </div>
            <Textarea
              value={requirements.join('\n')}
              onChange={(event) => onChange({ ...value, requirements: lines(event.target.value) })}
              className="min-h-52 resize-y text-sm"
              placeholder={'用自然的日常口语，不要太正式\n必要时给出具体信息（时间、地点等）'}
            />
          </PopoverContent>
        </Popover>
        <div className="ml-auto flex flex-wrap items-center gap-1.5">
          {assistant}
          <Button type="button" size="sm" variant="outline" className="h-8 gap-1.5" onClick={onExportMarkdown}>
            <Download className="size-3.5" />导出
          </Button>
          <Button type="button" size="sm" variant="outline" className="h-8 gap-1.5" disabled={busy || !turns.length} onClick={onPolish}>
            {polishingDialogue ? <Loader2 className="size-3.5 animate-spin" /> : <Sparkles className="size-3.5 text-primary" />}
            {polishingDialogue ? '正在润色' : '润色'}
          </Button>
          <TeachingDocumentGeneratePopover
            kind="dialogue"
            disabled={busy || !turns.length}
            generating={generatingTeachingDoc}
            onGenerate={onGenerateTeachingDoc}
          />
          <Button type="button" size="sm" variant="outline" className="h-8 gap-1.5" onClick={onToggleVoiceConfig}>
            <Volume2 className="size-3.5 text-primary" />声音
          </Button>
          <Button type="button" size="sm" variant="outline" className="h-8 gap-1.5" disabled={generatingDialogueAudio || !turns.length} onClick={onGenerateAudio}>
            {generatingDialogueAudio ? <Loader2 className="size-3.5 animate-spin" /> : <Volume2 className="size-3.5 text-primary" />}
            {generatingDialogueAudio ? '正在生成' : '补全音频'}
          </Button>
          <ExperienceAiInstructionPopover
            disabled={generatingReferences || !turns.length}
            generating={generatingReferences}
            description="勾选要生成的内容。已有内容的项默认不勾选。提示会参考见解里的可借鉴表达，且不会写出 B 的原句。"
            placeholder="例如：B 的回复更口语；提示根据可借鉴表达来写；见解重点讲礼貌请求。"
            buttonTitle="按勾选项补全对话提示、参考答案与见解"
            fields={[
              supportField('hint', '提示', turns.some((turn) => !turn.hint.trim())),
              supportField('referenceAnswer', '参考答案', turns.some((turn) => !turn.referenceAnswer?.trim())),
              supportField('explanation', '见解', turns.some((turn) => !turn.referenceExplanation?.trim())),
            ]}
            onGenerate={onGenerateReferences}
          />
        </div>
      </div>
      {dialogueVoiceConfigOpen && (
        <div className="grid shrink-0 gap-3 bg-muted/[0.12] p-3 md:grid-cols-2">
          <DialogueSpeakerVoiceConfig speaker="A" config={dialogueAudio.a} onChange={(a) => onChange({ ...value, dialogueAudio: { ...dialogueAudio, a } })} />
          <DialogueSpeakerVoiceConfig speaker="B" config={dialogueAudio.b} onChange={(b) => onChange({ ...value, dialogueAudio: { ...dialogueAudio, b } })} />
        </div>
      )}

      <div className="grid min-h-0 flex-1 grid-cols-[10.5rem_minmax(0,1fr)]">
        <aside className="flex min-h-0 flex-col border-0 bg-muted/[0.12]">
          <div className="flex h-8 shrink-0 items-center justify-between gap-1 px-2">
            <p className="truncate text-[11px] text-muted-foreground">轮次 {turns.length}</p>
            <Button type="button" size="icon" variant="ghost" className="size-6 rounded-none" title="添加一轮对话" onClick={addTurn}>
              <Plus className="size-3" />
            </Button>
          </div>
          <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
            {turns.length ? turns.map((turn, index) => {
              const current = index === safeIndex
              const hasLine = Boolean(turn.aText.trim())
              const hasExplanation = Boolean(turn.referenceExplanation?.trim())
              const statusLabel = hasExplanation ? '有见解' : hasLine ? '待写见解' : '未填写'
              return (
                <button
                  key={`turn-${index}`}
                  type="button"
                  aria-pressed={current}
                  onClick={() => setActiveIndex(index)}
                  className={cn(
                    'w-full border-x-0 border-t-0 px-2 py-1.5 text-left outline-none transition-colors',
                    current ? 'border-b-0 bg-primary/[0.08]' : 'border-b border-border/50 hover:bg-muted/40',
                  )}
                >
                  <div className="flex items-center gap-1.5">
                    <span className={cn('w-4 shrink-0 text-[11px] tabular-nums', current ? 'font-semibold text-primary' : 'text-muted-foreground')}>
                      {String(index + 1).padStart(2, '0')}
                    </span>
                    <span
                      title={statusLabel}
                      className={cn(
                        'ml-auto size-1.5 shrink-0 rounded-full',
                        hasExplanation ? 'bg-emerald-500' : hasLine ? 'bg-amber-400' : 'bg-muted-foreground/30',
                      )}
                    />
                  </div>
                  <p className={cn('mt-0.5 line-clamp-2 pl-5 text-[11px] leading-4', current ? 'text-foreground' : 'text-muted-foreground')}>
                    {turn.aText.trim() || '未填写 A 台词'}
                  </p>
                </button>
              )
            }) : (
              <p className="px-2 py-3 text-[11px] leading-4 text-muted-foreground">还没有对话轮次</p>
            )}
          </div>
        </aside>

        <section className="flex min-h-0 min-w-0 flex-col border-0 bg-background">
          <div className="flex h-8 shrink-0 items-center justify-between gap-2 px-3">
            <div className="flex min-w-0 items-center gap-2">
              <span className="text-[11px] tabular-nums text-muted-foreground">{turns.length ? String(safeIndex + 1).padStart(2, '0') : '—'}</span>
              <p className="truncate text-xs font-medium">本轮对话</p>
              <span
                className={cn(
                  'size-1.5 shrink-0 rounded-full',
                  activeTurn?.referenceExplanation?.trim() ? 'bg-emerald-500' : activeTurn?.aText.trim() ? 'bg-amber-400' : 'bg-muted-foreground/30',
                )}
                title={activeTurn?.referenceExplanation?.trim() ? '有见解' : activeTurn?.aText.trim() ? '待写见解' : '未填写'}
              />
            </div>
            <div className="flex shrink-0 items-center gap-1">
              <Button type="button" size="sm" variant="ghost" className="h-6 gap-1 px-2 text-[11px]" disabled={safeIndex === 0 || !turns.length} onClick={() => setActiveIndex(safeIndex - 1)}>
                <ChevronLeft className="size-3.5" />上一轮
              </Button>
              <span className="min-w-10 text-center text-[10px] tabular-nums text-muted-foreground">{turns.length ? `${safeIndex + 1}/${turns.length}` : '0/0'}</span>
              <Button type="button" size="sm" variant="ghost" className="h-6 gap-1 px-2 text-[11px]" disabled={!turns.length || safeIndex >= turns.length - 1} onClick={() => setActiveIndex(safeIndex + 1)}>
                下一轮<ChevronRight className="size-3.5" />
              </Button>
              <Button type="button" size="icon" variant="ghost" className="size-6 text-muted-foreground hover:text-destructive" disabled={!turns.length} onClick={() => removeTurn(safeIndex)}>
                <Trash2 className="size-3.5" />
              </Button>
            </div>
          </div>
          {activeTurn ? (
            <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,0.92fr)_minmax(0,1.08fr)] gap-0">
              <div className="flex min-h-0 flex-col border-0">
                <div className="flex shrink-0 items-center justify-between gap-2 px-3 py-2">
                  <div className="flex rounded-md border border-border/70 bg-background p-0.5">
                    {([
                      ['a', 'A 说'],
                      ['b', 'B 回应'],
                      ['split', '对照'],
                    ] as const).map(([mode, label]) => (
                      <Button
                        key={mode}
                        type="button"
                        size="sm"
                        variant={textView === mode ? 'secondary' : 'ghost'}
                        className="h-6 px-2 text-[11px]"
                        onClick={() => setTextView(mode)}
                      >
                        {label}
                      </Button>
                    ))}
                  </div>
                </div>
                <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-3 pb-2.5">
                  {(textView === 'a' || textView === 'split') && (
                    <div className="flex flex-col gap-2">
                      <p className="text-[11px] text-muted-foreground">A 说（考生可见）</p>
                      <Textarea
                        value={activeTurn.aText}
                        onChange={(event) => updateTurn(safeIndex, { aText: event.target.value })}
                        className="min-h-20 resize-y text-sm"
                        placeholder="A 的台词（英文）"
                      />
                      <VnLineAudioGenerator
                        text={activeTurn.aText}
                        audioUrl={activeTurn.aAudioUrl}
                        speaker="A"
                        characterTtsProvider={dialogueAudio.a?.provider}
                        characterTtsModel={dialogueAudio.a?.model}
                        characterTtsVoice={dialogueAudio.a?.voiceId}
                        characterTtsParams={dialogueAudio.a?.params}
                        storyKey={`writing:${sceneId}`}
                        sceneName="dialogue"
                        lineIndex={safeIndex * 2}
                        onChange={(aAudioUrl) => updateTurn(safeIndex, { aAudioUrl })}
                        onTtsConfigChange={(a) => onChange({ ...value, dialogueAudio: { ...dialogueAudio, a } })}
                        hideConfig
                        customGenerate={dialogueAudio.a?.source === 'entts' ? (text) => generateEnttsLine(text, 'a', safeIndex * 2) : undefined}
                      />
                    </div>
                  )}
                  {(textView === 'b' || textView === 'split') && (
                    <div className="flex flex-col gap-2">
                      <p className="text-[11px] text-muted-foreground">B 提示（考生可见）</p>
                      <Textarea
                        value={activeTurn.hint}
                        onChange={(event) => updateTurn(safeIndex, { hint: event.target.value })}
                        className="min-h-16 resize-y text-sm"
                        placeholder="中文提示，告诉学习者 B 应该回复什么"
                      />
                      <p className="text-[11px] text-muted-foreground">B 参考答案（仅后台 / AI）</p>
                      <Textarea
                        value={activeTurn.referenceAnswer ?? ''}
                        onChange={(event) => updateTurn(safeIndex, { referenceAnswer: event.target.value })}
                        className="min-h-20 resize-y text-sm"
                        placeholder="B 的自然英文参考回复（仅 AI 评估可见）"
                      />
                      <VnLineAudioGenerator
                        text={activeTurn.referenceAnswer ?? ''}
                        audioUrl={activeTurn.referenceAudioUrl}
                        speaker="B · 参考回复"
                        characterTtsProvider={dialogueAudio.b?.provider}
                        characterTtsModel={dialogueAudio.b?.model}
                        characterTtsVoice={dialogueAudio.b?.voiceId}
                        characterTtsParams={dialogueAudio.b?.params}
                        storyKey={`writing:${sceneId}`}
                        sceneName="dialogue"
                        lineIndex={safeIndex * 2 + 1}
                        onChange={(referenceAudioUrl) => updateTurn(safeIndex, { referenceAudioUrl })}
                        onTtsConfigChange={(b) => onChange({ ...value, dialogueAudio: { ...dialogueAudio, b } })}
                        hideConfig
                        customGenerate={dialogueAudio.b?.source === 'entts' ? (text) => generateEnttsLine(text, 'b', safeIndex * 2 + 1) : undefined}
                      />
                    </div>
                  )}
                </div>
              </div>
              <div className="flex min-h-0 flex-col border-0 bg-muted/[0.08] px-3 py-2.5">
                <div className="mb-1.5 flex shrink-0 items-center justify-between gap-2">
                  <Label className="text-xs">见解</Label>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="h-6 px-1.5 text-[11px] text-muted-foreground"
                    disabled={!turns.some((turn) => turn.referenceExplanation?.trim())}
                    onClick={() => {
                      onChange({ ...value, turns: turns.map((turn) => ({ ...turn, referenceExplanation: '' })) })
                      setExplanationEpoch((current) => current + 1)
                    }}
                  >
                    全部清空
                  </Button>
                </div>
                <LivePreviewMarkdownEditor
                  key={`dialogue-explanation-${safeIndex}-${explanationEpoch}`}
                  value={activeTurn.referenceExplanation ?? ''}
                  onChange={(referenceExplanation) => updateTurn(safeIndex, { referenceExplanation })}
                  placeholder={'### 结构\n- 先回应对方\n- 再补具体信息\n\n### 可借鉴表达\n- **I was wondering if …**：礼貌提出请求'}
                />
              </div>
            </div>
          ) : (
            <div className="flex min-h-0 flex-1 items-center justify-center px-4 text-sm text-muted-foreground">
              先在左侧添加一轮对话
            </div>
          )}
        </section>
      </div>
    </div>
  )
}

type ProseWritingView = 'task' | 'answer' | 'split'

function ProseWritingFields({
  value,
  onChange,
  assistant,
  isMessage,
  isFormal,
  generatingSupport,
  generatingTeachingDoc,
  onGenerateSupport,
  onGenerateTeachingDoc,
}: {
  value: Record<string, any>
  onChange: (value: Record<string, any>) => void
  assistant?: ReactNode
  isMessage: boolean
  isFormal: boolean
  generatingSupport: boolean
  generatingTeachingDoc: boolean
  onGenerateSupport: (options: ExperienceAiInstructionOptions) => void
  onGenerateTeachingDoc: (options: TeachingDocumentGenerateOptions) => void
}) {
  const [textView, setTextView] = useState<ProseWritingView>('split')
  const [requirementsOpen, setRequirementsOpen] = useState(false)
  const [rubricOpen, setRubricOpen] = useState(false)
  const [explanationEpoch, setExplanationEpoch] = useState(0)
  const requirements: string[] = value.requirements ?? []
  const questionMarkdown = withoutWritingRequirements(String(value.questionMarkdown ?? ''))
  const referenceAnswer = String(value.referenceAnswer ?? '')
  const referenceExplanation = String(value.referenceExplanation ?? '')
  const hasQuestion = Boolean(questionMarkdown.trim())
  const hasAnswer = Boolean(referenceAnswer.trim())
  const hasExplanation = Boolean(referenceExplanation.trim())
  const statusLabel = hasExplanation ? '有见解' : hasQuestion || hasAnswer ? '待写见解' : '未填写'
  const situationPlaceholder = isMessage
    ? '例如：你约了同学周末看电影，但周六临时有事，需要发一条微信改期'
    : '例如：按时间顺序写一次周末经历，先交代背景，再写关键事件和结果'
  const requirementsPlaceholder = isMessage
    ? '开门见山说明来意\n写清时间或原因\n提出明确下一步'
    : '说明相关背景\n完成明确的沟通动作\n覆盖指定细节'
  const answerPlaceholder = isMessage
    ? 'Hey Alex, sorry I can\'t make the movie this weekend — something came up on Saturday.\nCan we do next Sunday afternoon, or next weekend? Tell me what works for you!'
    : 'Write a complete, natural English response here.'
  const explanationPlaceholder = isMessage
    ? '### 结构\n\n- 先道歉并说明改期\n- 再给两个可选时间\n- 最后请对方回复\n\n### 可借鉴表达\n\n- **something came up**：自然说明有事\n- **Can we do …?**：提出改期'
    : '### 结构\n\n- 开头点明经历\n- 按时间顺序推进\n- 结尾收束感受或愿望\n\n### 可借鉴表达\n\n- **took off / landed**：描述飞行过程\n- **I was nervous, but …**：写出感受变化\n\n### 为什么这样写\n\n时间线清楚，细节支撑感受，结尾有认识。'

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      <div className="flex shrink-0 items-start gap-2">
        <Label className="mt-2 shrink-0 text-xs text-muted-foreground">情境</Label>
        <Textarea
          value={value.situation ?? value.purpose ?? ''}
          onChange={(event) => onChange({ ...value, situation: event.target.value })}
          placeholder={situationPlaceholder}
          className="min-h-[4.5rem] min-w-0 flex-1 resize-y text-sm"
        />
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-1.5">
        <Popover open={requirementsOpen} onOpenChange={setRequirementsOpen}>
          <PopoverTrigger asChild>
            <Button type="button" size="sm" variant="outline" className={cn('h-8 gap-1.5 text-xs', requirements.length ? 'text-primary' : 'text-muted-foreground')}>
              <Lightbulb className="size-3.5" />
              写作要点
              {requirements.length ? <span className="size-1.5 rounded-full bg-primary" /> : null}
            </Button>
          </PopoverTrigger>
          <PopoverContent align="start" className="w-[min(40rem,calc(100vw-2rem))] space-y-3 p-4">
            <div>
              <p className="text-sm font-semibold">写作要点（选填）</p>
              <p className="mt-0.5 text-xs leading-5 text-muted-foreground">给考生的可观察要求，每行一条。</p>
            </div>
            <Textarea
              value={requirements.join('\n')}
              onChange={(event) => onChange({ ...value, requirements: lines(event.target.value) })}
              className="min-h-52 resize-y text-sm"
              placeholder={requirementsPlaceholder}
            />
          </PopoverContent>
        </Popover>
        {isFormal && (
          <Popover open={rubricOpen} onOpenChange={setRubricOpen}>
            <PopoverTrigger asChild>
              <Button type="button" size="sm" variant="outline" className="h-8 gap-1.5 text-xs">
                <ClipboardCheck className="size-3.5" />
                评分标准
              </Button>
            </PopoverTrigger>
            <PopoverContent align="start" className="w-[min(40rem,calc(100vw-2rem))] space-y-3 p-4">
              <div>
                <p className="text-sm font-semibold">评分标准</p>
                <p className="mt-0.5 text-xs leading-5 text-muted-foreground">用于 AI 反馈参考，不展示给考生。每行一条。</p>
              </div>
              <Textarea
                value={(value.rubric ?? ['任务完成', '结构与衔接', '词汇与表达', '语法准确性', '语域与得体性']).join('\n')}
                onChange={(event) => onChange({ ...value, rubric: lines(event.target.value) })}
                className="min-h-52 resize-y text-sm"
              />
            </PopoverContent>
          </Popover>
        )}
        <div className="ml-auto flex flex-wrap items-center gap-1.5">
          {assistant}
          <TeachingDocumentGeneratePopover
            kind="writing"
            disabled={generatingTeachingDoc || generatingSupport || questionMarkdown.trim().length < 40}
            generating={generatingTeachingDoc}
            title="根据当前题目生成教学文档，生成后到「教学文档」Tab 查看"
            onGenerate={onGenerateTeachingDoc}
          />
          <ExperienceAiInstructionPopover
            disabled={generatingSupport || generatingTeachingDoc || !questionMarkdown.trim()}
            generating={generatingSupport}
            description="勾选要生成的内容。已有内容的项默认不勾选。可补充这次想强调的文体、语气或讲解重点。"
            placeholder="例如：参考答案更短；见解重点讲开头回应和改期表达。"
            buttonTitle="按勾选项补全参考答案、见解与写作支架"
            fields={[
              supportField('referenceAnswer', '参考答案', !referenceAnswer.trim()),
              supportField('explanation', '见解', !referenceExplanation.trim()),
              supportField('situation', '情境', !String(value.situation ?? '').trim()),
              supportField('requirements', '写作要求', !requirements.length),
            ]}
            onGenerate={onGenerateSupport}
          />
        </div>
      </div>

      <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,0.92fr)_minmax(0,1.08fr)]">
        <section className="flex min-h-0 min-w-0 flex-col bg-background">
          <div className="flex h-8 shrink-0 items-center justify-between gap-2 px-3">
            <div className="flex min-w-0 items-center gap-2">
              <p className="truncate text-xs font-medium">题目与参考答案</p>
              <span
                className={cn(
                  'size-1.5 shrink-0 rounded-full',
                  hasExplanation ? 'bg-emerald-500' : hasQuestion || hasAnswer ? 'bg-amber-400' : 'bg-muted-foreground/30',
                )}
                title={statusLabel}
              />
            </div>
            <div className="flex rounded-md border border-border/70 bg-background p-0.5">
              {([
                ['task', '题目'],
                ['answer', '参考答案'],
                ['split', '对照'],
              ] as const).map(([mode, label]) => (
                <Button
                  key={mode}
                  type="button"
                  size="sm"
                  variant={textView === mode ? 'secondary' : 'ghost'}
                  className="h-6 px-2 text-[11px]"
                  onClick={() => setTextView(mode)}
                >
                  {label}
                </Button>
              ))}
            </div>
          </div>
          {textView === 'task' ? (
            <div className="flex min-h-0 flex-1 flex-col px-3 pb-2.5">
              <p className="mb-1.5 shrink-0 text-[11px] text-muted-foreground">题目正文（考生可见）</p>
              <LivePreviewMarkdownEditor
                value={questionMarkdown}
                onChange={(next) => onChange({ ...value, questionMarkdown: withoutWritingRequirements(next) })}
                placeholder={'### 情境\n\n请阅读材料并完成写作。\n\n### 写作任务\n\n明确表达观点，并使用材料中的信息支持回答。'}
              />
            </div>
          ) : textView === 'answer' ? (
            <div className="flex min-h-0 flex-1 flex-col px-3 pb-2.5">
              <p className="mb-1.5 shrink-0 text-[11px] text-muted-foreground">英文参考答案（仅后台 / AI）</p>
              <LivePreviewMarkdownEditor
                value={referenceAnswer}
                onChange={(next) => onChange({ ...value, referenceAnswer: next })}
                placeholder={answerPlaceholder}
              />
            </div>
          ) : (
            <div className="grid min-h-0 flex-1 grid-rows-2">
              <div className="flex min-h-0 flex-col px-3 pb-2">
                <p className="mb-1.5 shrink-0 text-[11px] text-muted-foreground">题目正文（考生可见）</p>
                <LivePreviewMarkdownEditor
                  value={questionMarkdown}
                  onChange={(next) => onChange({ ...value, questionMarkdown: withoutWritingRequirements(next) })}
                  placeholder={'### 情境\n\n请阅读材料并完成写作。\n\n### 写作任务\n\n明确表达观点，并使用材料中的信息支持回答。'}
                />
              </div>
              <div className="flex min-h-0 flex-col bg-muted/[0.08] px-3 py-2">
                <p className="mb-1.5 shrink-0 text-[11px] text-muted-foreground">英文参考答案（仅后台 / AI）</p>
                <LivePreviewMarkdownEditor
                  value={referenceAnswer}
                  onChange={(next) => onChange({ ...value, referenceAnswer: next })}
                  placeholder={answerPlaceholder}
                />
              </div>
            </div>
          )}
        </section>

        <section className="flex min-h-0 min-w-0 flex-col bg-muted/[0.08] px-3 py-2.5">
          <div className="mb-1.5 flex shrink-0 items-center justify-between gap-2">
            <Label className="text-xs">见解</Label>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="h-6 px-1.5 text-[11px] text-muted-foreground"
              disabled={!referenceExplanation.trim()}
              onClick={() => {
                onChange({ ...value, referenceExplanation: '' })
                setExplanationEpoch((current) => current + 1)
              }}
            >
              全部清空
            </Button>
          </div>
          <LivePreviewMarkdownEditor
            key={`writing-explanation-${explanationEpoch}`}
            value={referenceExplanation}
            onChange={(referenceExplanationNext) => onChange({ ...value, referenceExplanation: referenceExplanationNext })}
            placeholder={explanationPlaceholder}
          />
        </section>
      </div>
    </div>
  )
}

function TranslationFields({
  value,
  sceneId,
  context,
  onApplyTeachingMarkdown,
  onChange,
  assistant,
}: {
  value: Record<string, any>
  sceneId: string
  context?: Props['draftContext']
  onApplyTeachingMarkdown?: (markdown: string) => void
  onChange: (value: Record<string, any>) => void
  assistant?: ReactNode
}) {
  const [generatingSupport, setGeneratingSupport] = useState(false)
  const [generatingTeachingDoc, setGeneratingTeachingDoc] = useState(false)
  const [activeIndex, setActiveIndex] = useState(0)
  const [hintOpen, setHintOpen] = useState(false)
  const [explanationEpoch, setExplanationEpoch] = useState(0)
  const [textView, setTextView] = useState<'zh' | 'en' | 'bilingual'>('bilingual')
  const scope = value.scope === 'article' ? 'article' : 'sentence'
  const direction = value.direction === 'en_to_zh' ? 'en_to_zh' : 'zh_to_en'
  const segments: TranslationSegment[] = Array.isArray(value.segments) && value.segments.length
    ? value.segments
    : [{ id: 's1', source: '', reference: '', hint: '', referenceExplanation: '' }]
  useEffect(() => {
    setActiveIndex((current) => Math.min(current, Math.max(segments.length - 1, 0)))
  }, [segments.length])
  useEffect(() => {
    setHintOpen(false)
  }, [activeIndex])
  const updateSegment = (index: number, patch: Partial<TranslationSegment>) => {
    const next = segments.map((segment, itemIndex) => itemIndex === index ? { ...segment, ...patch } : segment)
    onChange({ ...value, segments: next, sourceText: next.map((segment) => segment.source).filter(Boolean).join('\n\n') })
  }
  const setScope = (nextScope: 'sentence' | 'article') => {
    const nextSegments = nextScope === 'sentence' ? [segments[0] ?? { id: 's1', source: '', reference: '', hint: '', referenceExplanation: '' }] : segments
    onChange({ ...value, scope: nextScope, segments: nextSegments, sourceText: nextSegments.map((segment) => segment.source).filter(Boolean).join('\n\n') })
  }
  const sourceLabel = direction === 'zh_to_en' ? '中文原文' : '英文原文'
  const referenceLabel = direction === 'zh_to_en' ? '英文参考译文' : '中文参考译文'
  const emptySegment = (): TranslationSegment => ({ id: `s${Date.now()}`, source: '', reference: '', hint: '', referenceExplanation: '' })
  const defaultSourceTitle = String(context?.title ?? '').trim()
  const sourceTitle = String(value.sourceTitle ?? '').trim() || defaultSourceTitle

  const generateTranslationSupport = async (options: ExperienceAiInstructionOptions) => {
    if (generatingSupport || generatingTeachingDoc) return
    if (segments.some((segment) => !segment.source.trim())) {
      toast.error('请先填写每段原文')
      return
    }
    setGeneratingSupport(true)
    try {
      const result = await contentExperienceAdminApi.generateTranslationSupport(sceneId, {
        direction,
        scope,
        sourceTitle,
        segments,
        difficulty: context?.difficulty,
        vocabulary: context?.vocabulary,
        chunks: context?.chunks,
        sentencePatterns: context?.sentencePatterns,
        ...toExperienceAiInstructionPayload(options),
      })
      onChange({
        ...value,
        segments: segments.map((segment, index) => ({
          ...segment,
          reference: options.fields.includes('reference') ? (result.segments[index]?.reference || segment.reference) : segment.reference,
          hint: options.fields.includes('hint') ? (result.segments[index]?.hint || segment.hint) : segment.hint,
          referenceExplanation: options.fields.includes('explanation') ? (result.segments[index]?.referenceExplanation || segment.referenceExplanation) : segment.referenceExplanation,
        })),
        sourceText: segments.map((segment) => segment.source).filter(Boolean).join('\n\n'),
      })
      toast.success('已按勾选项补全翻译资料')
    } catch (error: any) {
      toast.error(error?.message || 'AI 补全翻译资料失败')
    } finally {
      setGeneratingSupport(false)
    }
  }

  const generateTranslationTeachingDocument = async (options: TeachingDocumentGenerateOptions) => {
    if (generatingTeachingDoc || generatingSupport) return
    if (segments.some((segment) => !segment.source.trim())) {
      toast.error('请先填写每段原文后再生成教学文档')
      return
    }
    setGeneratingTeachingDoc(true)
    try {
      const result = await contentExperienceAdminApi.generateTranslationTeachingDocument(sceneId, {
        direction,
        scope,
        title: context?.title,
        description: context?.description,
        difficulty: context?.difficulty,
        promptEn: context?.promptEn,
        promptZh: context?.promptZh,
        sourceTitle,
        segments,
        ...toTeachingDocumentPayload(options),
      })
      onApplyTeachingMarkdown?.(result.markdown)
      toast.success('教学文档已生成，请到「教学文档」Tab 查看后保存')
    } catch (error: any) {
      toast.error(error?.message || 'AI 生成教学文档失败')
    } finally {
      setGeneratingTeachingDoc(false)
    }
  }

  const safeIndex = Math.min(activeIndex, Math.max(segments.length - 1, 0))
  const activeSegment = segments[safeIndex]
  const unitLabel = scope === 'article' ? '段' : '句'
  const removeSegment = (index: number) => {
    const next = segments.filter((_, itemIndex) => itemIndex !== index)
    const fallback = next.length ? next : [{ id: 's1', source: '', reference: '', hint: '', referenceExplanation: '' }]
    onChange({ ...value, segments: fallback, sourceText: fallback.map((item) => item.source).filter(Boolean).join('\n\n') })
    setActiveIndex((current) => Math.min(current, fallback.length - 1))
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      <div className="flex shrink-0 items-center gap-2">
        <Label className="shrink-0 text-xs text-muted-foreground">来源标题</Label>
        <Input value={sourceTitle} onChange={(event) => onChange({ ...value, sourceTitle: event.target.value })} placeholder={defaultSourceTitle || '与标题相同'} className="h-8 min-w-0 flex-1 text-sm" />
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-1.5">
        <div className="w-[7.5rem]">
          <Select value={direction} onChange={(event) => onChange({ ...value, direction: event.target.value })} className="h-8 text-xs" aria-label="翻译方向">
            <option value="zh_to_en">中文 → 英文</option>
            <option value="en_to_zh">英文 → 中文</option>
          </Select>
        </div>
        <div className="w-[7.25rem]">
          <Select value={scope} onChange={(event) => { setScope(event.target.value as 'sentence' | 'article'); setActiveIndex(0) }} className="h-8 text-xs" aria-label="练习范围">
            <option value="sentence">单个句子</option>
            <option value="article">一篇短文</option>
          </Select>
        </div>
        <div className="ml-auto flex flex-wrap items-center gap-1.5">
          {assistant}
          <TeachingDocumentGeneratePopover
            kind="translation"
            disabled={generatingTeachingDoc || generatingSupport || segments.some((segment) => !segment.source.trim())}
            generating={generatingTeachingDoc}
            defaultLength={scope === 'sentence' ? 'brief' : 'standard'}
            title="根据当前原文生成教学文档，生成后到「教学文档」Tab 查看"
            onGenerate={generateTranslationTeachingDocument}
          />
          <ExperienceAiInstructionPopover
            disabled={generatingSupport || generatingTeachingDoc || !segments.some((segment) => segment.source.trim())}
            generating={generatingSupport}
            description={direction === 'en_to_zh'
              ? '勾选要生成的内容。已有内容的项默认不勾选。提示只给 1–2 个关键中文词语。见解由 AI 根据本段原文和译文撰写，并保留英文。'
              : '勾选要生成的内容。已有内容的项默认不勾选。提示只给 1–2 个关键英语表达。见解由 AI 根据本段原文和译文撰写，并保留英文。'}
            placeholder={direction === 'en_to_zh'
              ? '例如：参考译文更口语；提示写成 赶到车站; 末班车。'
              : '例如：参考译文更口语；提示写成 although; as planned。'}
            buttonTitle="按勾选项补全参考译文、提示和见解"
            fields={[
              supportField('reference', '参考译文', segments.some((segment) => segment.source.trim() && !segment.reference.trim())),
              supportField('hint', '提示', segments.some((segment) => segment.source.trim() && !segment.hint?.trim())),
              supportField('explanation', '见解', segments.some((segment) => segment.source.trim() && !segment.referenceExplanation?.trim())),
            ]}
            onGenerate={generateTranslationSupport}
          />
        </div>
      </div>

      <div className="grid min-h-0 flex-1 grid-cols-[10.5rem_minmax(0,1fr)]">
        <aside className="flex min-h-0 flex-col border-0 bg-muted/[0.12]">
          <div className="flex h-8 shrink-0 items-center justify-between gap-1 px-2">
            <p className="truncate text-[11px] text-muted-foreground">{scope === 'article' ? '段落' : '句子'} {segments.length}</p>
            {scope === 'article' && (
              <Button
                type="button"
                size="icon"
                variant="ghost"
                className="size-6 rounded-none"
                title="添加段落"
                onClick={() => {
                  onChange({ ...value, segments: [...segments, emptySegment()] })
                  setActiveIndex(segments.length)
                }}
              >
                <Plus className="size-3" />
              </Button>
            )}
          </div>
          <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
            {segments.map((segment, index) => {
              const current = index === safeIndex
              const hasSource = Boolean(segment.source.trim())
              const hasExplanation = Boolean(segment.referenceExplanation?.trim())
              const statusLabel = hasExplanation ? '有见解' : hasSource ? '待写见解' : '未填写'
              return (
                <button
                  key={`${segment.id}-${index}`}
                  type="button"
                  aria-pressed={current}
                  onClick={() => setActiveIndex(index)}
                  className={cn(
                    'w-full border-x-0 border-t-0 px-2 py-1.5 text-left outline-none transition-colors',
                    current ? 'border-b-0 bg-primary/[0.08]' : 'border-b border-border/50 hover:bg-muted/40',
                  )}
                >
                  <div className="flex items-center gap-1.5">
                    <span className={cn('w-4 shrink-0 text-[11px] tabular-nums', current ? 'font-semibold text-primary' : 'text-muted-foreground')}>
                      {String(index + 1).padStart(2, '0')}
                    </span>
                    <span
                      title={statusLabel}
                      className={cn(
                        'ml-auto size-1.5 shrink-0 rounded-full',
                        hasExplanation ? 'bg-emerald-500' : hasSource ? 'bg-amber-400' : 'bg-muted-foreground/30',
                      )}
                    />
                  </div>
                  <p className={cn('mt-0.5 line-clamp-2 pl-5 text-[11px] leading-4', current ? 'text-foreground' : 'text-muted-foreground')}>
                    {segment.source.trim() || '未填写原文'}
                  </p>
                </button>
              )
            })}
          </div>
        </aside>

        <section className="flex min-h-0 min-w-0 flex-col border-0 bg-background">
          <div className="flex h-8 shrink-0 items-center justify-between gap-2 px-3">
            <div className="flex min-w-0 items-center gap-2">
              <span className="text-[11px] tabular-nums text-muted-foreground">{String(safeIndex + 1).padStart(2, '0')}</span>
              <p className="truncate text-xs font-medium">
                {scope === 'article' ? '原文与译文' : '本句'}
              </p>
              <span
                className={cn(
                  'size-1.5 shrink-0 rounded-full',
                  activeSegment?.referenceExplanation?.trim() ? 'bg-emerald-500' : activeSegment?.source.trim() ? 'bg-amber-400' : 'bg-muted-foreground/30',
                )}
                title={activeSegment?.referenceExplanation?.trim() ? '有见解' : activeSegment?.source.trim() ? '待写见解' : '未填写'}
              />
            </div>
            <div className="flex shrink-0 items-center gap-1">
              <Button type="button" size="sm" variant="ghost" className="h-6 gap-1 px-2 text-[11px]" disabled={safeIndex === 0} onClick={() => setActiveIndex(safeIndex - 1)}>
                <ChevronLeft className="size-3.5" />上一{unitLabel}
              </Button>
              <span className="min-w-10 text-center text-[10px] tabular-nums text-muted-foreground">{safeIndex + 1}/{segments.length}</span>
              <Button type="button" size="sm" variant="ghost" className="h-6 gap-1 px-2 text-[11px]" disabled={safeIndex >= segments.length - 1} onClick={() => setActiveIndex(safeIndex + 1)}>
                下一{unitLabel}<ChevronRight className="size-3.5" />
              </Button>
              {scope === 'article' && (
                <Button type="button" size="icon" variant="ghost" className="size-6 text-muted-foreground hover:text-destructive" onClick={() => removeSegment(safeIndex)}>
                  <Trash2 className="size-3.5" />
                </Button>
              )}
            </div>
          </div>
          {activeSegment && (
            <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,0.92fr)_minmax(0,1.08fr)] gap-0">
              <div className="flex min-h-0 flex-col border-0">
                <div className="flex shrink-0 items-center justify-between gap-2 px-3 py-2">
                  <div className="flex rounded-md border border-border/70 bg-background p-0.5">
                    {([
                      ['zh', '纯中文'],
                      ['en', '纯英文'],
                      ['bilingual', '双语'],
                    ] as const).map(([mode, label]) => (
                      <Button
                        key={mode}
                        type="button"
                        size="sm"
                        variant={textView === mode ? 'secondary' : 'ghost'}
                        className="h-6 px-2 text-[11px]"
                        onClick={() => setTextView(mode)}
                      >
                        {label}
                      </Button>
                    ))}
                  </div>
                  <Popover open={hintOpen} onOpenChange={setHintOpen}>
                    <PopoverTrigger asChild>
                      <Button type="button" size="sm" variant="ghost" className={cn('h-6 gap-1 px-1.5 text-[11px]', activeSegment.hint?.trim() ? 'text-primary' : 'text-muted-foreground')}>
                        <Lightbulb className="size-3" />
                        提示
                        {activeSegment.hint?.trim() ? <span className="size-1.5 rounded-full bg-primary" /> : null}
                      </Button>
                    </PopoverTrigger>
                    <PopoverContent align="end" className="w-[min(22rem,calc(100vw-2rem))] space-y-2 p-3">
                      <div>
                        <p className="text-xs font-semibold">给考生的提示</p>
                        <p className="mt-0.5 text-[11px] leading-4 text-muted-foreground">选填。考生点提示时看到，支持 Markdown。</p>
                      </div>
                      <Textarea
                        value={activeSegment.hint ?? ''}
                        onChange={(event) => updateSegment(safeIndex, { hint: event.target.value })}
                        className="min-h-24 resize-y text-sm"
                        placeholder={direction === 'en_to_zh' ? '例如：赶到车站; 末班车' : '例如：although; as planned'}
                      />
                    </PopoverContent>
                  </Popover>
                </div>
                <TranslationTextEditor
                  direction={direction}
                  view={textView}
                  source={activeSegment.source}
                  reference={activeSegment.reference}
                  sourceLabel={sourceLabel}
                  referenceLabel={referenceLabel}
                  onChangeSource={(source) => updateSegment(safeIndex, { source })}
                  onChangeReference={(reference) => updateSegment(safeIndex, { reference })}
                />
              </div>
              <div className="flex min-h-0 flex-col border-0 bg-muted/[0.08] px-3 py-2.5">
                <div className="mb-1.5 flex shrink-0 items-center justify-between gap-2">
                  <Label className="text-xs">见解</Label>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="h-6 px-1.5 text-[11px] text-muted-foreground"
                    disabled={!segments.some((segment) => segment.referenceExplanation?.trim())}
                    onClick={() => {
                      onChange({
                        ...value,
                        segments: segments.map((segment) => ({ ...segment, referenceExplanation: '' })),
                      })
                      setExplanationEpoch((current) => current + 1)
                    }}
                  >
                    全部清空
                  </Button>
                </div>
                <LivePreviewMarkdownEditor
                  key={`${activeSegment.id}-${explanationEpoch}`}
                  value={activeSegment.referenceExplanation ?? ''}
                  onChange={(referenceExplanation) => updateSegment(safeIndex, { referenceExplanation })}
                  placeholder={'### 结构\n\n### 可借鉴表达'}
                />
              </div>
            </div>
          )}
        </section>
      </div>
    </div>
  )
}

function ReadingFields({
  value,
  sceneId,
  context,
  onApplyDraft,
  onApplyTeachingMarkdown,
  onChange,
  headerControlsEl,
  expectHeaderSlot,
}: {
  value: Record<string, any>
  sceneId: string
  context?: Props['draftContext']
  onApplyDraft?: (draft: AiTopicDraft) => void
  onApplyTeachingMarkdown?: (markdown: string) => void
  onChange: (value: Record<string, any>) => void
  headerControlsEl?: HTMLElement | null
  expectHeaderSlot?: boolean
}) {
  const [assistantMode, setAssistantMode] = useState<'generate' | 'format'>('generate')
  const [generateInstruction, setGenerateInstruction] = useState('')
  const [formatMaterial, setFormatMaterial] = useState('')
  const [generating, setGenerating] = useState(false)
  const [generatingTeachingDoc, setGeneratingTeachingDoc] = useState(false)
  const [previewOpen, setPreviewOpen] = useState(false)
  const [activeIndex, setActiveIndex] = useState(0)
  const isFormatMode = assistantMode === 'format'
  const questions: any[] = value.questions ?? []
  useEffect(() => {
    setActiveIndex((current) => Math.min(current, Math.max(questions.length - 1, 0)))
  }, [questions.length])
  const safeIndex = Math.min(activeIndex, Math.max(questions.length - 1, 0))
  const activeQuestion = questions[safeIndex]
  const updateQuestion = (index: number, patch: Record<string, any>) => onChange({ ...value, questions: questions.map((question, itemIndex) => itemIndex === index ? { ...question, ...patch } : question) })
  const addQuestion = () => {
    onChange({ ...value, questions: [...questions, { type: 'choice', prompt: '', options: ['', ''], answer: '', evidence: '' }] })
    setActiveIndex(questions.length)
  }
  const removeQuestion = (index: number) => {
    const next = questions.filter((_, itemIndex) => itemIndex !== index)
    onChange({ ...value, questions: next })
    setActiveIndex((current) => Math.min(current, Math.max(next.length - 1, 0)))
  }
  const addOption = (index: number) => {
    const options = questions[index]?.options ?? []
    updateQuestion(index, { options: [...options, ''] })
  }
  const updateOption = (questionIndex: number, optionIndex: number, option: string) => {
    const previous = questions[questionIndex]
    const options = (previous?.options ?? []).map((item: string, index: number) => index === optionIndex ? option : item)
    updateQuestion(questionIndex, { options, answer: previous.answer === previous.options?.[optionIndex] ? option : previous.answer })
  }

  const generateDraft = async () => {
    const instruction = (isFormatMode ? formatMaterial : generateInstruction).trim()
    if (isFormatMode && instruction.length < 80) {
      toast.error('请粘贴较完整的原文、题目和参考答案')
      return
    }
    setGenerating(true)
    try {
      const draft = await contentExperienceAdminApi.generateReadingTopic(sceneId, {
        mode: assistantMode,
        instruction: instruction || undefined,
        difficulty: context?.difficulty,
        questionCount: Math.min(8, Math.max(2, questions.length || 4)),
        // 仅「生成」模式需要目标词数；排版导入以粘贴正文为准，且避免把过小的 wordCount 直接传给校验
        ...(isFormatMode ? {} : { targetWordCount: Math.min(800, Math.max(40, Number(value.wordCount) || 140)) }),
        currentTitle: context?.title,
        currentPromptEn: context?.promptEn,
        currentPassageMarkdown: value.questionMarkdown,
        vocabulary: context?.vocabulary,
        chunks: context?.chunks,
        sentencePatterns: context?.sentencePatterns,
      })
      onApplyDraft?.(draft)
      toast.success(isFormatMode ? '已排版导入，请继续人工审题' : '阅读题已生成，请继续人工审题')
    } catch (error: any) {
      toast.error(error?.message || (isFormatMode ? 'AI 排版失败' : 'AI 命题失败'))
    } finally {
      setGenerating(false)
    }
  }

  const generateReadingTeachingDocument = async (options: TeachingDocumentGenerateOptions) => {
    const passageMarkdown = String(value.questionMarkdown ?? '').trim()
    if (generatingTeachingDoc || generating) return
    if (passageMarkdown.length < 80) {
      toast.error('请先完善阅读材料后再生成教学文档')
      return
    }
    setGeneratingTeachingDoc(true)
    try {
      const wordCount = Number(value.wordCount)
      const result = await contentExperienceAdminApi.generateReadingTeachingDocument(sceneId, {
        passageMarkdown,
        title: context?.title,
        source: value.source,
        cefr: value.cefr,
        wordCount: Number.isFinite(wordCount) && wordCount > 0 ? wordCount : undefined,
        questions: questions.map((question) => ({
          type: question.type,
          prompt: question.prompt,
          options: question.options,
          answer: question.answer,
          evidence: question.evidence,
        })),
        ...toTeachingDocumentPayload(options),
      })
      onApplyTeachingMarkdown?.(result.markdown)
      toast.success('教学文档已生成，请到「教学文档」Tab 查看后保存')
    } catch (error: any) {
      toast.error(error?.message || 'AI 生成教学文档失败')
    } finally {
      setGeneratingTeachingDoc(false)
    }
  }

  const headerControls = (
    <>
      <Button
        type="button"
        size="sm"
        variant={previewOpen ? 'secondary' : 'outline'}
        className="h-8 gap-1.5"
        onClick={() => setPreviewOpen((open) => !open)}
        aria-pressed={previewOpen}
      >
        <Eye className="size-3.5" />
        考生视图
      </Button>
      <Input value={value.source ?? ''} onChange={(event) => onChange({ ...value, source: event.target.value })} className="h-8 w-36 text-xs" placeholder="文章来源" aria-label="文章来源" />
      <Input type="number" min={1} value={value.wordCount ?? ''} onChange={(event) => onChange({ ...value, wordCount: Number(event.target.value) })} className="h-8 w-20 px-1.5 text-xs" placeholder="词数" aria-label="预计词数" />
      <Input value={value.cefr ?? ''} onChange={(event) => onChange({ ...value, cefr: event.target.value })} className="h-8 w-20 px-1.5 text-xs" placeholder="B1" aria-label="阅读等级" />
    </>
  )

  const readingAssistant = (
    <Popover>
      <PopoverTrigger asChild>
        <Button type="button" size="sm" variant="outline" className="h-8 gap-1.5"><Sparkles className="size-3.5 text-primary" />AI 命题助手</Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-[min(40rem,calc(100vw-2rem))] space-y-3 p-4">
        <div className="flex items-center justify-between gap-3">
          <p className="text-sm font-semibold">AI 命题助手</p>
          <label className="flex shrink-0 items-center gap-2 text-[11px] text-muted-foreground">
            <span className={cn(!isFormatMode && 'font-medium text-foreground')}>生成</span>
            <Switch checked={isFormatMode} onCheckedChange={(checked) => setAssistantMode(checked ? 'format' : 'generate')} aria-label="切换生成或排版导入" />
            <span className={cn(isFormatMode && 'font-medium text-foreground')}>排版导入</span>
          </label>
        </div>
        <Textarea
          value={isFormatMode ? formatMaterial : generateInstruction}
          onChange={(event) => (isFormatMode ? setFormatMaterial(event.target.value) : setGenerateInstruction(event.target.value))}
          className={cn('resize-y border-0 bg-muted/35 shadow-none focus-visible:ring-0', isFormatMode ? 'min-h-64' : 'min-h-52')}
          maxLength={isFormatMode ? 20000 : 2000}
          placeholder={isFormatMode
            ? '粘贴完整内容，例如：英文原文段落 + Choose correct answers… 选择题 + 答案详解。断行、全角空格、[page] 标记都可以直接贴进来；详解会写入「原文证据」。'
            : '例如：B1，约 140 词。主题：第一次坐火车晚点，主角如何调整入住时间。生成 4 道理解题，含选择、判断和一道简答。'}
        />
        <Button type="button" onClick={generateDraft} disabled={generating} size="sm" className="w-full">
          {generating ? <Loader2 className="mr-1.5 size-3.5 animate-spin" /> : <Sparkles className="mr-1.5 size-3.5" />}
          {generating ? (isFormatMode ? '正在排版' : '正在命题') : (isFormatMode ? '排版并填入' : '生成完整题目')}
        </Button>
      </PopoverContent>
    </Popover>
  )

  return (
    <div className="relative h-full min-h-0 overflow-hidden">
      {headerControlsEl ? createPortal(<div className="flex flex-wrap items-center justify-end gap-1.5">{headerControls}</div>, headerControlsEl) : null}
      <div className={cn(
        'flex h-full min-h-0 min-w-0 flex-col transition-[padding] duration-300 ease-out',
        previewOpen && 'pr-[calc(19rem+0.75rem)]',
      )}>
        {!headerControlsEl && !expectHeaderSlot && (
          <div className="mb-2 flex flex-wrap items-center justify-end gap-1.5 rounded-xl border border-border/70 bg-muted/[0.16] px-3 py-2">{headerControls}</div>
        )}

        <div className="flex min-h-0 flex-1 flex-col gap-2">
          <div className="flex shrink-0 flex-wrap items-center gap-1.5">
            <p className="mr-auto text-xs font-medium text-muted-foreground">材料与理解题</p>
            {readingAssistant}
            <TeachingDocumentGeneratePopover
              kind="reading"
              disabled={generatingTeachingDoc || generating || !String(value.questionMarkdown ?? '').trim()}
              generating={generatingTeachingDoc}
              title="根据当前材料生成教学文档，生成后到「教学文档」Tab 查看"
              onGenerate={generateReadingTeachingDocument}
            />
          </div>

          <div className="grid min-h-0 flex-1 grid-cols-[10.5rem_minmax(0,1fr)]">
            <aside className="flex min-h-0 flex-col border-0 bg-muted/[0.12]">
              <div className="flex h-8 shrink-0 items-center justify-between gap-1 px-2">
                <p className="truncate text-[11px] text-muted-foreground">题目 {questions.length}</p>
                <Button type="button" size="icon" variant="ghost" className="size-6 rounded-none" title="添加题目" onClick={addQuestion}>
                  <Plus className="size-3" />
                </Button>
              </div>
              <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
                {questions.length ? questions.map((question, index) => {
                  const current = index === safeIndex
                  const hasPrompt = Boolean(String(question.prompt ?? '').trim())
                  const hasAnswer = Boolean(String(question.answer ?? '').trim())
                  const statusLabel = hasPrompt && hasAnswer ? '已填写' : hasPrompt ? '待补答案' : '未填写'
                  return (
                    <button
                      key={`question-${index}`}
                      type="button"
                      aria-pressed={current}
                      onClick={() => setActiveIndex(index)}
                      className={cn(
                        'w-full border-x-0 border-t-0 px-2 py-1.5 text-left outline-none transition-colors',
                        current ? 'border-b-0 bg-primary/[0.08]' : 'border-b border-border/50 hover:bg-muted/40',
                      )}
                    >
                      <div className="flex items-center gap-1.5">
                        <span className={cn('w-4 shrink-0 text-[11px] tabular-nums', current ? 'font-semibold text-primary' : 'text-muted-foreground')}>
                          {String(index + 1).padStart(2, '0')}
                        </span>
                        <span
                          title={statusLabel}
                          className={cn(
                            'ml-auto size-1.5 shrink-0 rounded-full',
                            hasPrompt && hasAnswer ? 'bg-emerald-500' : hasPrompt ? 'bg-amber-400' : 'bg-muted-foreground/30',
                          )}
                        />
                      </div>
                      <p className={cn('mt-0.5 line-clamp-2 pl-5 text-[11px] leading-4', current ? 'text-foreground' : 'text-muted-foreground')}>
                        {String(question.prompt ?? '').trim() || '未填写题干'}
                      </p>
                    </button>
                  )
                }) : (
                  <p className="px-2 py-3 text-[11px] leading-4 text-muted-foreground">还没有理解题</p>
                )}
              </div>
            </aside>

            <section className="flex min-h-0 min-w-0 flex-col border-0 bg-background">
              <div className="flex h-8 shrink-0 items-center justify-between gap-2 px-3">
                <div className="flex min-w-0 items-center gap-2">
                  <span className="text-[11px] tabular-nums text-muted-foreground">{questions.length ? String(safeIndex + 1).padStart(2, '0') : '—'}</span>
                  <p className="truncate text-xs font-medium">本题</p>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <Button type="button" size="sm" variant="ghost" className="h-6 gap-1 px-2 text-[11px]" disabled={safeIndex === 0 || !questions.length} onClick={() => setActiveIndex(safeIndex - 1)}>
                    <ChevronLeft className="size-3.5" />上一题
                  </Button>
                  <span className="min-w-10 text-center text-[10px] tabular-nums text-muted-foreground">{questions.length ? `${safeIndex + 1}/${questions.length}` : '0/0'}</span>
                  <Button type="button" size="sm" variant="ghost" className="h-6 gap-1 px-2 text-[11px]" disabled={!questions.length || safeIndex >= questions.length - 1} onClick={() => setActiveIndex(safeIndex + 1)}>
                    下一题<ChevronRight className="size-3.5" />
                  </Button>
                  <Button type="button" size="icon" variant="ghost" className="size-6 text-muted-foreground hover:text-destructive" disabled={!questions.length} onClick={() => removeQuestion(safeIndex)}>
                    <Trash2 className="size-3.5" />
                  </Button>
                </div>
              </div>
              <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1.08fr)_minmax(0,0.92fr)]">
                <div className="flex min-h-0 flex-col px-3 py-2.5">
                  {activeQuestion ? (
                    <>
                      <div className="min-h-0 shrink space-y-3 overflow-y-auto">
                        <div className="flex items-center gap-2">
                          <Select className="h-8 w-32 text-xs" value={activeQuestion.type ?? 'choice'} onChange={(event) => updateQuestion(safeIndex, { type: event.target.value, options: event.target.value === 'choice' ? (activeQuestion.options?.length ? activeQuestion.options : ['', '']) : [] })}>
                            <option value="choice">单项选择</option>
                            <option value="boolean">判断题</option>
                            <option value="short">简答题</option>
                            <option value="open">开放回答</option>
                          </Select>
                        </div>
                        <Input value={activeQuestion.prompt ?? ''} onChange={(event) => updateQuestion(safeIndex, { prompt: event.target.value })} placeholder="根据文章，作者为什么……？" className="h-8 text-sm" />
                        {activeQuestion.type === 'choice' && (
                          <div className="space-y-2">
                            <div className="flex items-center justify-between">
                              <p className="text-[11px] text-muted-foreground">点击字母设置正确答案</p>
                              <Button type="button" size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => addOption(safeIndex)}><Plus className="mr-1 size-3.5" />选项</Button>
                            </div>
                            {(activeQuestion.options ?? []).map((option: string, optionIndex: number) => (
                              <div key={optionIndex} className="flex items-center gap-2">
                                <button
                                  type="button"
                                  onClick={() => updateQuestion(safeIndex, { answer: option })}
                                  className={cn('flex size-8 shrink-0 items-center justify-center rounded-full text-xs font-semibold', activeQuestion.answer === option && option ? 'bg-primary text-primary-foreground' : 'bg-muted text-muted-foreground')}
                                  aria-label={`将选项 ${optionIndex + 1} 设为正确答案`}
                                >{String.fromCharCode(65 + optionIndex)}</button>
                                <Input className="h-8 flex-1 text-sm" value={option} onChange={(event) => updateOption(safeIndex, optionIndex, event.target.value)} placeholder={`选项 ${String.fromCharCode(65 + optionIndex)}`} />
                                <Button type="button" size="icon" variant="ghost" className="size-8 text-muted-foreground" onClick={() => updateQuestion(safeIndex, { options: activeQuestion.options.filter((_: string, itemIndex: number) => itemIndex !== optionIndex), answer: activeQuestion.answer === option ? '' : activeQuestion.answer })}><Trash2 className="size-3.5" /></Button>
                              </div>
                            ))}
                          </div>
                        )}
                        {activeQuestion.type === 'boolean' && (
                          <div className="grid grid-cols-2 gap-2">{['正确', '错误'].map((option) => <Button key={option} type="button" size="sm" variant={activeQuestion.answer === option ? 'default' : 'outline'} onClick={() => updateQuestion(safeIndex, { answer: option })}>{option}</Button>)}</div>
                        )}
                        {['short', 'open'].includes(activeQuestion.type) && <Textarea value={activeQuestion.answer ?? ''} onChange={(event) => updateQuestion(safeIndex, { answer: event.target.value })} className="min-h-20 text-sm" placeholder="参考答案，用于反馈和判定" />}
                      </div>
                      <div className="mt-3 flex min-h-[12rem] flex-1 flex-col border-t border-border/50 pt-2.5">
                        <Label className="mb-1.5 shrink-0 text-xs">见解</Label>
                        <LivePreviewMarkdownEditor
                          key={`reading-evidence-${safeIndex}`}
                          value={activeQuestion.evidence ?? ''}
                          onChange={(evidence) => updateQuestion(safeIndex, { evidence })}
                          placeholder={'原文证据 / 答案详解\n\n支持 Markdown'}
                        />
                      </div>
                    </>
                  ) : (
                    <p className="py-10 text-center text-xs text-muted-foreground">从左侧添加或选择一道理解题</p>
                  )}
                </div>
                <div className="flex min-h-0 min-w-0 flex-col bg-muted/[0.08] px-3 py-2.5">
                  <div className="mb-1.5 flex h-6 shrink-0 items-center">
                    <p className="truncate text-xs font-medium">阅读材料</p>
                  </div>
                  <LivePreviewMarkdownEditor
                    value={value.questionMarkdown ?? ''}
                    onChange={(questionMarkdown) => onChange({ ...value, questionMarkdown })}
                    placeholder={'## A Rainy Delay\n\nMaya arrived at the station twenty minutes early, but a storm delayed her train...'}
                  />
                </div>
              </div>
            </section>
          </div>
        </div>
      </div>

      <div
        className={cn(
          'absolute inset-y-0 right-0 z-10 w-[19rem] bg-background transition-transform duration-300 ease-out',
          previewOpen ? 'translate-x-0' : 'pointer-events-none translate-x-full',
        )}
      >
        <ReadingLearnerPhonePreview value={value} context={context} onClose={() => setPreviewOpen(false)} />
      </div>
      {!previewOpen && (
        <button
          type="button"
          onClick={() => setPreviewOpen(true)}
          className="absolute right-0 top-1/2 z-20 flex -translate-y-1/2 flex-col items-center gap-1 rounded-l-md border border-r-0 border-border/70 bg-background px-1.5 py-3 text-[11px] font-medium text-muted-foreground shadow-sm hover:bg-muted/40 hover:text-foreground"
          aria-label="展开考生视图"
        >
          <Eye className="size-3.5 text-primary" />
          <span className="[writing-mode:vertical-rl]">考生视图</span>
        </button>
      )}
    </div>
  )
}

type ListeningSource = 'text' | 'audio'

function ListeningFields({
  sceneId,
  topicId,
  topicType,
  context,
  value,
  mediaAssetId,
  transcript,
  onApplyDraft,
  onApplyTeachingMarkdown,
  onChange,
}: {
  sceneId: string
  topicId?: string
  topicType?: string
  context?: Props['draftContext']
  value: Record<string, any>
  mediaAssetId?: string | null
  transcript: NonNullable<TrainingTopic['transcript']>
  onApplyDraft?: (draft: AiTopicDraft) => void
  onApplyTeachingMarkdown?: (markdown: string) => void
  onChange: (next: { listening: Record<string, any>; mediaAssetId?: string | null; transcript: NonNullable<TrainingTopic['transcript']> }) => void
}) {
  // -- Pipeline state --
  const [pipelineLoading, setPipelineLoading] = useState(false)
  const [uploadingAudio, setUploadingAudio] = useState(false)
  const [activeTaskId, setActiveTaskId] = useState<string | null>(null)
  const [sourceTab, setSourceTab] = useState<ListeningSource>('text')
  const [articleText, setArticleText] = useState(value.articleText ?? '')
  const [ttsProviders, setTtsProviders] = useState<AiProviderItem[]>([])
  const [sttProviders, setSttProviders] = useState<AiProviderItem[]>([])
  const [selectedProviderId, setSelectedProviderId] = useState('')
  const [selectedSttProviderId, setSelectedSttProviderId] = useState('')
  const [ttsVoiceId, setTtsVoiceId] = useState('')
  const [ttsSpeed, setTtsSpeed] = useState(1.0)
  const [forceWhisper, setForceWhisper] = useState(false)
  const [audioUrl, setAudioUrl] = useState<string | null>(null)
  const [isPlaying, setIsPlaying] = useState(false)
  const [currentTime, setCurrentTime] = useState(0)
  const [translatingAll, setTranslatingAll] = useState(false)
  const [translatingIndex, setTranslatingIndex] = useState<number | null>(null)
  const [splitMode, setSplitMode] = useState(false)
  const [timingEditMode, setTimingEditMode] = useState(false)
  const [generatingTeachingDoc, setGeneratingTeachingDoc] = useState(false)
  const audioRef = useRef<HTMLAudioElement | null>(null)
  const pollCancelRef = useRef(false)
  const rafRef = useRef<number | null>(null)
  const showPaperPdf = topicType === 'cet4'
  const paperPdfAssetId = typeof value.paperPdfAssetId === 'string' ? value.paperPdfAssetId.trim() : ''
  const [paperPdfPreviewOpen, setPaperPdfPreviewOpen] = useState(false)
  const [paperPdfPreviewUrl, setPaperPdfPreviewUrl] = useState<string | null>(null)
  const [paperPdfPreviewLoading, setPaperPdfPreviewLoading] = useState(false)
  const [paperPdfZoomPage, setPaperPdfZoomPage] = useState<number | null>(null)

  const openPaperPdfPreview = async () => {
    if (!paperPdfAssetId || paperPdfPreviewLoading) return
    setPaperPdfPreviewOpen(true)
    setPaperPdfPreviewLoading(true)
    setPaperPdfPreviewUrl(null)
    try {
      let url = getFileAssetContentUrl(paperPdfAssetId)
      try {
        const fresh = await getFileAssetPrivateUrl(paperPdfAssetId)
        if (typeof fresh?.url === 'string' && fresh.url.trim()) url = fresh.url.trim()
      } catch {
        // keep content URL fallback
      }
      if (!url) throw new Error('无法打开试卷 PDF')
      setPaperPdfPreviewUrl(url)
    } catch (error: any) {
      toast.error(error?.message || '无法打开试卷 PDF')
      setPaperPdfPreviewOpen(false)
    } finally {
      setPaperPdfPreviewLoading(false)
    }
  }

  const MIN_SENTENCE_DURATION_MS = 80

  /** 每个句间边界只保留一条：最初 ms → 最新 ms + 净增减 */
  type TimingEditLogEntry = {
    at: string
    afterSegIndex: number
    originalMs: number
    currentMs: number
    deltaMs: number
    leftText: string
    rightText: string
  }

  const timingEditLog: TimingEditLogEntry[] = useMemo(() => {
    const raw = Array.isArray(value.timingEditLog) ? value.timingEditLog : []
    const byBoundary = new Map<number, TimingEditLogEntry>()
    for (const item of raw) {
      if (!item || typeof item.afterSegIndex !== 'number') continue
      const originalMs = typeof item.originalMs === 'number'
        ? item.originalMs
        : (typeof item.fromMs === 'number' ? item.fromMs : null)
      const currentMs = typeof item.currentMs === 'number'
        ? item.currentMs
        : (typeof item.toMs === 'number' ? item.toMs : null)
      if (originalMs == null || currentMs == null) continue
      const prev = byBoundary.get(item.afterSegIndex)
      if (!prev) {
        byBoundary.set(item.afterSegIndex, {
          at: typeof item.at === 'string' ? item.at : new Date().toISOString(),
          afterSegIndex: item.afterSegIndex,
          originalMs,
          currentMs,
          deltaMs: currentMs - originalMs,
          leftText: String(item.leftText ?? ''),
          rightText: String(item.rightText ?? ''),
        })
      } else {
        // 旧追加式日志：保留最早 original，取最新 current
        byBoundary.set(item.afterSegIndex, {
          ...prev,
          at: typeof item.at === 'string' ? item.at : prev.at,
          currentMs,
          deltaMs: currentMs - prev.originalMs,
          leftText: String(item.leftText ?? prev.leftText),
          rightText: String(item.rightText ?? prev.rightText),
        })
      }
    }
    return [...byBoundary.values()].filter((e) => e.deltaMs !== 0)
  }, [value.timingEditLog])

  const joinWordsText = (ws: Array<{ token?: string }>) => {
    if (!ws.length) return ''
    let result = ws[0]?.token ?? ''
    for (let i = 1; i < ws.length; i++) {
      const prev = ws[i - 1]?.token ?? ''
      const curr = ws[i]?.token ?? ''
      if (/^[.,!?;:)\]}'"]$/.test(curr) || /[(\["']$/.test(prev)) result += curr
      else result += ` ${curr}`
    }
    return result.trim()
  }

  /** 静音间隔阈值：句间超过该毫秒数时插入「间隔」句 */
  const SILENCE_GAP_MS = 5000

  const isGapSegment = (seg: any) =>
    Boolean(seg?._isGap) || /^\[间隔/.test(String(seg?.text ?? '').trim())

  const GAP_SEGMENT_TEXT = '[间隔 .....]'
  const GAP_SEGMENT_TRANSLATION = '……'

  useEffect(() => () => {
    pollCancelRef.current = true
    if (rafRef.current != null) cancelAnimationFrame(rafRef.current)
  }, [])

  // 播放时用 rAF 跟 audio.currentTime 对齐，比 onTimeUpdate（~4Hz）更实时
  useEffect(() => {
    const tick = () => {
      const audio = audioRef.current
      if (audio && !audio.paused && !audio.ended) {
        setCurrentTime(audio.currentTime * 1000)
        rafRef.current = requestAnimationFrame(tick)
      } else {
        rafRef.current = null
      }
    }
    if (isPlaying) {
      if (rafRef.current != null) cancelAnimationFrame(rafRef.current)
      rafRef.current = requestAnimationFrame(tick)
    } else if (rafRef.current != null) {
      cancelAnimationFrame(rafRef.current)
      rafRef.current = null
      if (audioRef.current) setCurrentTime(audioRef.current.currentTime * 1000)
    }
    return () => {
      if (rafRef.current != null) {
        cancelAnimationFrame(rafRef.current)
        rafRef.current = null
      }
    }
  }, [isPlaying])

  const refreshTopicFromServer = async (id: string) => {
    const topic = await getTrainingTopic(id)
    const listening = (topic.contentConfig as any)?.listening ?? value
    onChange({
      listening: {
        ...listening,
        defaultRate: listening.defaultRate ?? 1,
        pauseMs: listening.pauseMs ?? 400,
      },
      mediaAssetId: topic.mediaAssetId,
      transcript: (topic.transcript as any) ?? [],
    })
    if (topic.mediaAssetId) {
      try {
        const { url } = await getFileAssetPrivateUrl(topic.mediaAssetId)
        setAudioUrl(url)
      } catch {
        // keep previous url if refresh fails
      }
    }
  }

  const waitForListeningTask = async (taskId: string) => {
    setActiveTaskId(taskId)
    // 覆盖本地 Whisper 最长约 1 小时超时 + 余量
    for (let attempt = 0; attempt < 1900; attempt++) {
      if (pollCancelRef.current) return
      const task = await adminTasksApi.get(taskId)
      if (task.status === 'completed') {
        if (topicId) await refreshTopicFromServer(topicId)
        toast.success(
          task.type === 'listening-translate-transcript'
            ? '字幕翻译已完成并写回话题'
            : '听力音频与时间轴已生成并写回话题',
        )
        setActiveTaskId(null)
        return
      }
      if (task.status === 'failed' || task.status === 'canceled') {
        setActiveTaskId(null)
        throw new Error(task.errorMessage || (task.status === 'canceled' ? '任务已取消' : '任务失败'))
      }
      await new Promise((resolve) => setTimeout(resolve, 2000))
    }
    setActiveTaskId(null)
    throw new Error('任务仍在后台执行，请前往任务中心查看')
  }

  // Load TTS / STT providers on mount（STT 来自大模型管理，含 Whisper / Groq / 腾讯云）
  useEffect(() => {
    listAiProviders().then((p) => {
      const tts = (p.tts ?? []).filter((item) => ['minimax', 'cartesia', 'hume', 'elevenlabs', 'entts'].includes(item.provider))
      setTtsProviders(tts)
      const active = tts.find((item) => item.isActive) ?? tts[0]
      if (active) {
        setSelectedProviderId(active.id)
        const config = active.config ?? {}
        const voices = Array.isArray(config.voiceIds) ? config.voiceIds
          : typeof config.voiceId === 'string' ? [config.voiceId] : []
        if (voices.length > 0) setTtsVoiceId(String(voices[0]))
      }

      const stt = (p.stt ?? []).filter((item) => ['whisper', 'groq', 'minimax', 'paraformer', 'tencent'].includes(item.provider))
      setSttProviders(stt)
      // 听力时间轴优先可选词级时间戳供应商：Groq / Paraformer / MiniMax / Whisper
      const preferredStt = stt.find((item) => item.isActive && item.provider !== 'tencent')
        ?? stt.find((item) => item.provider === 'groq')
        ?? stt.find((item) => item.provider === 'paraformer')
        ?? stt.find((item) => item.provider === 'minimax')
        ?? stt.find((item) => item.provider === 'whisper')
        ?? stt.find((item) => item.isActive)
        ?? stt[0]
      if (preferredStt) setSelectedSttProviderId(preferredStt.id)
    }).catch(() => {})
  }, [])

  // Load existing audio URL from mediaAssetId on mount
  useEffect(() => {
    if (mediaAssetId && !audioUrl) {
      getFileAssetPrivateUrl(mediaAssetId).then(({ url }) => setAudioUrl(url)).catch(() => {})
    }
  }, [mediaAssetId]) // eslint-disable-line react-hooks/exhaustive-deps

  const selectedProvider = ttsProviders.find((p) => p.id === selectedProviderId)
  const selectedSttProvider = sttProviders.find((p) => p.id === selectedSttProviderId)
  const sttLabel = (item: AiProviderItem) => {
    if (item.provider === 'groq') return `Groq Whisper${item.model ? ` · ${item.model}` : ''}`
    if (item.provider === 'paraformer') return `阿里云 Paraformer${item.model ? ` · ${item.model}` : ''}`
    if (item.provider === 'minimax') return `MiniMax ASR${item.model ? ` · ${item.model}` : ''}`
    if (item.provider === 'whisper') return 'Whisper（本地）'
    if (item.provider === 'tencent') return '腾讯云 ASR'
    return item.label || item.provider
  }

  const duration = useMemo(() => {
    const t = transcript as any[]
    if (!t?.length) return 0
    return t.reduce((max: number, s: any) => Math.max(max, s.endMs ?? 0), 0)
  }, [transcript])

  const wordCount = useMemo(
    () => (transcript as any[]).reduce((sum: number, s: any) => sum + (Array.isArray(s.words) ? s.words.length : 0), 0),
    [transcript],
  )

  const isActiveWord = (word: { startMs?: number; endMs?: number }, nextStartMs?: number) => {
    const start = typeof word.startMs === 'number' ? word.startMs : -1
    if (start < 0) return false
    const end = typeof word.endMs === 'number' && word.endMs > start
      ? word.endMs
      : (typeof nextStartMs === 'number' ? nextStartMs : start + 250)
    return currentTime >= start && currentTime < end
  }

  const handleGenerateFromText = async () => {
    if (!topicId) { toast.error('请先保存话题后再生成音频与时间轴'); return }
    if (!articleText.trim()) { toast.error('请先粘贴英文文章'); return }
    if (!selectedProvider) { toast.error('请先选择 TTS 供应商'); return }
    setPipelineLoading(true)
    try {
      const params: Record<string, unknown> = { speed: ttsSpeed }
      if (selectedProvider.provider === 'minimax') {
        params.subtitle_enable = true
        params.subtitle_type = 'word'
      }
      onChange({
        listening: { ...value, defaultRate: 1, pauseMs: 400, articleText: articleText.trim() },
        mediaAssetId,
        transcript,
      })
      const task = await enqueueListeningPipelineFromText({
        topicId,
        text: articleText.trim(),
        provider: selectedProvider.provider,
        model: selectedProvider.model,
        voiceId: ttsVoiceId || undefined,
        params,
        forceWhisperTimestamps: forceWhisper,
        sttProviderId: selectedSttProviderId || undefined,
      })
      toast.success(task.reused ? '该话题已有听力生成任务正在执行' : '已发送到任务中心生成音频与时间轴', {
        action: { label: '查看任务', onClick: () => { window.location.hash = `#/admin/tasks?taskId=${task.id}` } },
      })
      await waitForListeningTask(task.id)
    } catch (e: any) {
      toast.error(e?.message || '音频生成失败')
    } finally {
      setPipelineLoading(false)
    }
  }

  const handleUploadAudioOnly = async (file: File) => {
    if (uploadingAudio || pipelineLoading) return
    setUploadingAudio(true)
    try {
      const asset = await uploadFileToCosAndComplete({ file, group: 'library' })
      const { url } = await getFileAssetPrivateUrl(asset.id)
      setAudioUrl(url)
      onChange({ listening: value, mediaAssetId: asset.id, transcript })
      toast.success('音频已上传，请保存话题；需要时间轴时再点「提取时间轴」')
    } catch (e: any) {
      toast.error(e?.message || '音频上传失败')
    } finally {
      setUploadingAudio(false)
    }
  }

  const handleExtractTimelineFromExistingAudio = async () => {
    if (!topicId) { toast.error('请先保存话题后再提取时间轴'); return }
    if (!mediaAssetId) { toast.error('请先上传音频'); return }
    if (!selectedSttProviderId) { toast.error('请先选择 STT 供应商（可在大模型管理配置 Groq / Whisper）'); return }
    setPipelineLoading(true)
    try {
      const task = await enqueueListeningPipelineFromExistingAudio(topicId, mediaAssetId, 'en', selectedSttProviderId)
      toast.success(task.reused ? '该话题已有听力时间轴任务正在执行' : '已发送到任务中心提取时间轴', {
        action: { label: '查看任务', onClick: () => { window.location.hash = `#/admin/tasks?taskId=${task.id}` } },
      })
      await waitForListeningTask(task.id)
    } catch (e: any) {
      toast.error(e?.message || '时间轴提取失败')
    } finally {
      setPipelineLoading(false)
    }
  }

  const updateSegment = (index: number, patch: Partial<ListeningTranscriptSegment>) => {
    const next = (transcript as any[]).map((seg, i) => i === index ? { ...seg, ...patch } : seg)
    onChange({ listening: value, mediaAssetId, transcript: next })
  }

  const deleteSegment = (index: number) => {
    const next = (transcript as any[]).filter((_, i) => i !== index)
    onChange({ listening: value, mediaAssetId, transcript: next })
  }

  const truncatePreview = (text: unknown, max = 28) => {
    const s = String(text ?? '').trim()
    if (s.length <= max) return s
    return `${s.slice(0, max)}…`
  }

  /** 按旧→新句区间线性缩放词时间戳，并夹紧到新区间内 */
  const remapSegmentWords = (
    words: Array<{ token?: string; startMs?: number; endMs?: number }> | undefined,
    oldStart: number,
    oldEnd: number,
    newStart: number,
    newEnd: number,
  ) => {
    if (!Array.isArray(words) || words.length === 0) return words
    const oldDur = Math.max(1, oldEnd - oldStart)
    const newDur = Math.max(1, newEnd - newStart)
    return words.map((w) => {
      const map = (t: number) => Math.round(newStart + ((t - oldStart) / oldDur) * newDur)
      const rawStart = typeof w.startMs === 'number' ? w.startMs : oldStart
      const rawEnd = typeof w.endMs === 'number' ? w.endMs : oldEnd
      let startMs = map(rawStart)
      let endMs = map(rawEnd)
      startMs = Math.max(newStart, Math.min(startMs, newEnd - 1))
      endMs = Math.max(startMs + 1, Math.min(endMs, newEnd))
      return { ...w, startMs, endMs }
    })
  }

  /**
   * 调整句子 i 与 i+1 之间的共享边界：
   * transcript[i].endMs = transcript[i+1].startMs = boundary（零和，整段总时长不变）
   */
  const adjustSentenceBoundary = (afterSegIndex: number, nextBoundaryMs: number) => {
    const arr = transcript as any[]
    if (afterSegIndex < 0 || afterSegIndex >= arr.length - 1) return

    const left = arr[afterSegIndex]
    const right = arr[afterSegIndex + 1]
    const leftStart = typeof left?.startMs === 'number' ? left.startMs : 0
    const rightEnd = typeof right?.endMs === 'number' ? right.endMs : leftStart + MIN_SENTENCE_DURATION_MS * 2
    const fromMs = typeof left?.endMs === 'number' ? left.endMs : leftStart
    const lo = leftStart + MIN_SENTENCE_DURATION_MS
    const hi = rightEnd - MIN_SENTENCE_DURATION_MS
    if (hi < lo) return

    const toMs = Math.max(lo, Math.min(Math.round(nextBoundaryMs), hi))
    if (toMs === fromMs) return

    const leftOldEnd = typeof left?.endMs === 'number' ? left.endMs : fromMs
    const rightOldStart = typeof right?.startMs === 'number' ? right.startMs : fromMs

    const nextLeft = {
      ...left,
      endMs: toMs,
      words: remapSegmentWords(left?.words, leftStart, leftOldEnd, leftStart, toMs),
    }
    const nextRight = {
      ...right,
      startMs: toMs,
      words: remapSegmentWords(right?.words, rightOldStart, rightEnd, toMs, rightEnd),
    }

    const nextTranscript = [
      ...arr.slice(0, afterSegIndex),
      nextLeft,
      nextRight,
      ...arr.slice(afterSegIndex + 2),
    ]

    const existing = timingEditLog.find((e) => e.afterSegIndex === afterSegIndex)
    const originalMs = existing?.originalMs ?? fromMs
    const deltaMs = toMs - originalMs
    const nextEntry: TimingEditLogEntry | null = deltaMs === 0
      ? null
      : {
          at: new Date().toISOString(),
          afterSegIndex,
          originalMs,
          currentMs: toMs,
          deltaMs,
          leftText: truncatePreview(left?.text),
          rightText: truncatePreview(right?.text),
        }

    const nextLog = [
      ...timingEditLog.filter((e) => e.afterSegIndex !== afterSegIndex),
      ...(nextEntry ? [nextEntry] : []),
    ]

    onChange({
      listening: { ...value, timingEditLog: nextLog },
      mediaAssetId,
      transcript: nextTranscript,
    })
  }

  /** 改本句 start → 动与上一句的边界；首句 start 锁定 */
  const adjustSegmentStart = (index: number, nextStartMs: number) => {
    if (index <= 0) return
    adjustSentenceBoundary(index - 1, nextStartMs)
  }

  /** 改本句 end → 动与下一句的边界；末句 end 锁定 */
  const adjustSegmentEnd = (index: number, nextEndMs: number) => {
    const arr = transcript as any[]
    if (index < 0 || index >= arr.length - 1) return
    adjustSentenceBoundary(index, nextEndMs)
  }

  const getSegmentTimingSummaries = (index: number) => {
    const startEntry = timingEditLog.find((e) => e.afterSegIndex === index - 1) ?? null
    const endEntry = timingEditLog.find((e) => e.afterSegIndex === index) ?? null
    return { startEntry, endEntry }
  }

  const clearSegmentTimingLog = (index: number) => {
    const nextLog = timingEditLog.filter(
      (e) => e.afterSegIndex !== index && e.afterSegIndex !== index - 1,
    )
    onChange({
      listening: { ...value, timingEditLog: nextLog },
      mediaAssetId,
      transcript,
    })
  }

  /** 把每句原文的首个小写字母改成大写（跳过开头的引号等标点，不动数字开头和间隔句）。 */
  const capitalizeListeningSentences = () => {
    const capitalizeFirst = (text: string) =>
      text.replace(/^([^\p{L}\p{N}]*)(\p{Ll})/u, (_m, prefix: string, ch: string) => `${prefix}${ch.toUpperCase()}`)
    let changed = 0
    const next = (transcript as any[]).map((seg) => {
      const text = String(seg?.text ?? '')
      if (!text.trim() || /^\[间隔/.test(text.trim())) return seg
      const nextText = capitalizeFirst(text)
      if (nextText === text) return seg
      changed += 1
      const words = Array.isArray(seg.words) && seg.words.length > 0
        ? seg.words.map((word: any, wi: number) => (
            wi === 0 && typeof word?.token === 'string' ? { ...word, token: capitalizeFirst(word.token) } : word
          ))
        : seg.words
      return { ...seg, text: nextText, words }
    })
    if (changed === 0) {
      toast.info('所有句子首字母已是大写')
      return
    }
    onChange({ listening: value, mediaAssetId, transcript: next })
    toast.success(`已将 ${changed} 句的首字母改为大写`)
  }

  const exportListeningTranscriptTxt = () => {
    const lines = (transcript as any[])
      .map((seg) => String(seg?.text ?? '').trim())
      .filter((text) => text && !/^\[间隔/.test(text))
    if (!lines.length) {
      toast.error('暂无句子原文可导出')
      return
    }
    const body = lines.map((text, index) => `${index + 1}. ${text}`).join('\n')
    downloadTextFile(body, safeDownloadFilename(context?.title, '听力句子原文', 'txt'), 'text/plain')
    toast.success(`已导出 ${lines.length} 句原文`)
  }

  const generateListeningTeachingDocument = async (options: TeachingDocumentGenerateOptions) => {
    if (generatingTeachingDoc) return
    const sentences = (transcript as any[])
      .map((seg) => ({
        text: String(seg?.text ?? '').trim(),
        translation: String(seg?.translation ?? '').trim() || undefined,
        startMs: typeof seg?.startMs === 'number' ? seg.startMs : undefined,
        endMs: typeof seg?.endMs === 'number' ? seg.endMs : undefined,
      }))
      .filter((seg) => seg.text && !/^\[间隔/.test(seg.text))
    const sourceText = String(articleText || value.articleText || '').trim()
    if (!sentences.length && sourceText.length < 40) {
      toast.error('请先生成或完善听力字幕后再生成教学文档')
      return
    }
    setGeneratingTeachingDoc(true)
    try {
      const result = await contentExperienceAdminApi.generateListeningTeachingDocument(sceneId, {
        title: context?.title,
        description: context?.description,
        difficulty: context?.difficulty,
        promptEn: context?.promptEn,
        promptZh: context?.promptZh,
        articleText: sourceText || undefined,
        sentences,
        ...toTeachingDocumentPayload(options),
      })
      onApplyTeachingMarkdown?.(result.markdown)
      if (result.description || result.promptEn || result.promptZh) {
        onApplyDraft?.({
          title: context?.title || '',
          description: result.description || context?.description || '',
          promptEn: result.promptEn || context?.promptEn || '',
          promptZh: result.promptZh || context?.promptZh || '',
          difficulty: context?.difficulty || 'L2',
          suggestedDurationSec: context?.suggestedDurationSec || 600,
          contentConfig: {},
        } as AiTopicDraft)
      }
      toast.success('教学文档已生成，并已更新话题说明 / 中英文提示，请到对应 Tab 查看后保存')
    } catch (error: any) {
      toast.error(error?.message || 'AI 生成听力教学文档失败')
    } finally {
      setGeneratingTeachingDoc(false)
    }
  }

  /** 检查句间静音：超过 5 秒则插入一条「间隔」段，方便学员感知长停顿 */
  const handleInsertSilenceGaps = () => {
    const arr = (transcript as any[]).filter((seg) => !isGapSegment(seg))
    if (arr.length === 0) {
      toast.message('没有可检查的句子')
      return
    }

    const next: any[] = []
    let inserted = 0

    const pushGap = (startMs: number, endMs: number) => {
      const gapMs = endMs - startMs
      if (gapMs < SILENCE_GAP_MS) return
      next.push({
        text: GAP_SEGMENT_TEXT,
        translation: GAP_SEGMENT_TRANSLATION,
        startMs,
        endMs,
        words: [],
        _isGap: true,
      })
      inserted += 1
    }

    // 开头：第一句前有长静音
    const firstStart = typeof arr[0]?.startMs === 'number' ? arr[0].startMs : 0
    if (firstStart >= SILENCE_GAP_MS) pushGap(0, firstStart)

    for (let i = 0; i < arr.length; i++) {
      const seg = arr[i]
      if (i > 0) {
        const prev = arr[i - 1]
        const gapStart = typeof prev?.endMs === 'number' ? prev.endMs : 0
        const gapEnd = typeof seg?.startMs === 'number' ? seg.startMs : gapStart
        pushGap(gapStart, gapEnd)
      }
      next.push(seg)
    }

    // 即使没有新增间隔，也把旧文案（如 [间隔 5.2s]）统一成新格式
    const prevGaps = (transcript as any[]).filter((seg) => isGapSegment(seg))
    const needsRewrite = prevGaps.some(
      (seg) => String(seg?.text ?? '').trim() !== GAP_SEGMENT_TEXT
        || String(seg?.translation ?? '').trim() !== GAP_SEGMENT_TRANSLATION,
    )

    if (inserted === 0 && !needsRewrite) {
      toast.message('未发现超过 5 秒的句间静音')
      return
    }
    onChange({ listening: value, mediaAssetId, transcript: next })
    if (inserted > 0) {
      toast.success(`已插入 ${inserted} 条间隔句，请记得保存话题`)
    } else {
      toast.success('已更新间隔句文案，请记得保存话题')
    }
  }

  const handleTranslateAll = async (onlyMissing = false) => {
    if (!topicId) {
      toast.error('请先保存话题后再批量翻译')
      return
    }
    const arr = transcript as any[]
    const targets = arr
      .map((seg, index) => ({
        index,
        text: String(seg?.text ?? '').trim(),
        hasTranslation: Boolean(String(seg?.translation ?? '').trim()),
        isGap: isGapSegment(seg),
      }))
      .filter((item) => item.text && !item.isGap && (!onlyMissing || !item.hasTranslation))
    if (targets.length === 0) {
      toast.message(onlyMissing ? '所有句子已有翻译' : '没有可翻译的句子')
      return
    }
    setTranslatingAll(true)
    try {
      const task = await enqueueListeningTranslateTranscript({
        topicId,
        onlyMissing,
        transcript: arr,
      })
      toast.success(task.reused ? '该话题已有翻译任务正在执行' : `已发送到任务中心翻译 ${targets.length} 句`, {
        action: { label: '查看任务', onClick: () => { window.location.hash = `#/admin/tasks?taskId=${task.id}` } },
      })
      setActiveTaskId(task.id)
      await waitForListeningTask(task.id)
    } catch (e: any) {
      toast.error(e?.message || '提交翻译任务失败')
    } finally {
      setTranslatingAll(false)
    }
  }

  /** 在词边界切开：words / startMs / endMs / text 同步拆分 */
  const splitAtWordBoundary = (segIndex: number, afterWordIndex: number) => {
    const arr = transcript as any[]
    const seg = arr[segIndex]
    const words: Array<{ token: string; startMs: number; endMs: number }> = Array.isArray(seg?.words) ? seg.words : []
    if (afterWordIndex < 0 || afterWordIndex >= words.length - 1) return

    const part1Words = words.slice(0, afterWordIndex + 1)
    const part2Words = words.slice(afterWordIndex + 1)
    const part1 = {
      text: joinWordsText(part1Words),
      translation: undefined,
      startMs: part1Words[0]?.startMs ?? seg.startMs,
      endMs: part1Words[part1Words.length - 1]?.endMs ?? seg.endMs,
      words: part1Words,
      _splitPairId: `split-${Date.now()}-${segIndex}`,
    }
    const part2 = {
      text: joinWordsText(part2Words),
      translation: undefined,
      startMs: part2Words[0]?.startMs ?? seg.startMs,
      endMs: part2Words[part2Words.length - 1]?.endMs ?? seg.endMs,
      words: part2Words,
      _splitPairId: part1._splitPairId,
    }
    const next = [...arr.slice(0, segIndex), part1, part2, ...arr.slice(segIndex + 1)]
    onChange({ listening: value, mediaAssetId, transcript: next })
  }

  const handleTranslateOne = async (index: number) => {
    const seg = (transcript as any[])[index]
    if (isGapSegment(seg)) {
      toast.message('间隔句无需翻译')
      return
    }
    const text = String(seg?.text ?? '').trim()
    if (!text) {
      toast.error('该句没有英文文本')
      return
    }
    setTranslatingIndex(index)
    try {
      const { translations } = await translateListeningTranscript([text])
      const zh = translations[0]?.trim()
      if (!zh) throw new Error('未返回翻译结果')
      updateSegment(index, { translation: zh })
      toast.success('已翻译该句，请记得保存话题')
    } catch (e: any) {
      toast.error(e?.message || '自动翻译失败')
    } finally {
      setTranslatingIndex(null)
    }
  }

  // Merge adjacent segments: combines two rows into one, preserving word timestamps
  const mergeSegments = (index: number) => {
    const arr = transcript as any[]
    if (index < 0 || index >= arr.length - 1) return
    const a = arr[index]
    const b = arr[index + 1]
    const merged = {
      text: (a.text + ' ' + b.text).trim(),
      translation: [a.translation, b.translation].filter(Boolean).join(' | ') || undefined,
      startMs: a.startMs,
      endMs: b.endMs,
      words: [...(a.words ?? []), ...(b.words ?? [])],
      // track original sentences for split
      _parts: [
        { text: a.text, translation: a.translation, startMs: a.startMs, endMs: a.endMs, words: a.words },
        { text: b.text, translation: b.translation, startMs: b.startMs, endMs: b.endMs, words: b.words },
      ],
    }
    const next = [...arr.slice(0, index), merged, ...arr.slice(index + 2)]
    onChange({ listening: value, mediaAssetId, transcript: next })
  }

  // Split a merged segment back into its original parts using word timestamps
  const splitSegment = (index: number) => {
    const arr = transcript as any[]
    const seg = arr[index]
    if (!seg?._parts?.length) return
    const next = [...arr.slice(0, index), ...seg._parts.map((p: any) => ({ ...p })), ...arr.slice(index + 1)]
    onChange({ listening: value, mediaAssetId, transcript: next })
  }

  // Split a segment at sentence-ending punctuation using word timestamps
  const splitAtPunctuation = (index: number) => {
    const arr = transcript as any[]
    const seg = arr[index]
    const words: any[] = seg.words ?? []
    if (words.length < 2) return

    const SENTENCE_END = /[.!?。！？]$/
    let splitIdx = -1
    for (let i = 0; i < words.length - 1; i++) {
      if (SENTENCE_END.test((words[i].token ?? '').trim())) {
        splitIdx = i
        break
      }
    }
    if (splitIdx < 0) return // no split point found

    const part1Words = words.slice(0, splitIdx + 1)
    const part2Words = words.slice(splitIdx + 1)
    const joinText = (ws: any[]) => {
      let result = ws[0]?.token ?? ''
      for (let i = 1; i < ws.length; i++) {
        const prev = ws[i - 1].token
        const curr = ws[i].token
        if (/^[.,!?;:)\]}'"]$/.test(curr) || /[(\["']$/.test(prev)) {
          result += curr
        } else {
          result += ' ' + curr
        }
      }
      return result.trim()
    }

    const part1 = {
      text: joinText(part1Words),
      startMs: part1Words[0]?.startMs ?? seg.startMs,
      endMs: part1Words[part1Words.length - 1]?.endMs ?? seg.endMs,
      words: part1Words,
    }
    const part2 = {
      text: joinText(part2Words),
      startMs: part2Words[0]?.startMs ?? seg.startMs,
      endMs: part2Words[part2Words.length - 1]?.endMs ?? seg.endMs,
      words: part2Words,
    }

    const next = [...arr.slice(0, index), part1, part2, ...arr.slice(index + 1)]
    onChange({ listening: value, mediaAssetId, transcript: next })
  }

  const togglePlay = () => {
    if (!audioRef.current) return
    if (isPlaying) {
      audioRef.current.pause()
    } else {
      audioRef.current.play().catch(() => {})
    }
  }

  const seekTo = (startMs: number) => {
    if (!audioRef.current) return
    audioRef.current.currentTime = startMs / 1000
    audioRef.current.play().catch(() => {})
  }

  const formatTime = (ms: number) => {
    const totalSec = Math.floor(ms / 1000)
    const min = Math.floor(totalSec / 60)
    const sec = totalSec % 60
    const tenths = Math.floor((ms % 1000) / 100)
    return `${min}:${String(sec).padStart(2, '0')}.${tenths}`
  }

  const formatTimePrecise = (ms: number) => {
    const safe = Math.max(0, Math.round(ms))
    const totalSec = Math.floor(safe / 1000)
    const min = Math.floor(totalSec / 60)
    const sec = totalSec % 60
    const millis = safe % 1000
    return `${min}:${String(sec).padStart(2, '0')}.${String(millis).padStart(3, '0')}`
  }

  const hasTranscript = (transcript as any[])?.length > 0

  return (
    <div className="space-y-5">
      {showPaperPdf && (
        <div className="rounded-xl border border-border/70 bg-amber-500/[0.04] p-4">
          <div className="mb-3 flex items-center gap-2">
            <FileText className="size-4 text-amber-700" />
            <div>
              <p className="text-sm font-semibold">四级听力试卷 PDF</p>
              <p className="mt-0.5 text-xs text-muted-foreground">
                作为附件上传后，学员端可在准备页查看 / 下载
              </p>
            </div>
          </div>
          <div className="flex flex-col gap-3">
            <FileUploadField
              value={paperPdfAssetId ? createFileAssetReference(paperPdfAssetId) : ''}
              accept="application/pdf,.pdf"
              uploadLabel="上传试卷 PDF"
              group="library"
              placeholder="上传或粘贴 PDF 资源"
              onUploaded={(_ref, assetId) => {
                onChange({
                  listening: { ...value, paperPdfAssetId: assetId },
                  mediaAssetId,
                  transcript,
                })
                toast.success('试卷 PDF 已上传，请保存话题')
              }}
              onChange={(url) => {
                if (!url) {
                  onChange({
                    listening: { ...value, paperPdfAssetId: null },
                    mediaAssetId,
                    transcript,
                  })
                }
              }}
            />
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="w-fit gap-1.5"
              disabled={!paperPdfAssetId || paperPdfPreviewLoading}
              onClick={() => void openPaperPdfPreview()}
            >
              {paperPdfPreviewLoading ? <Loader2 className="size-3.5 animate-spin" /> : <Eye className="size-3.5" />}
              {paperPdfPreviewLoading ? '正在打开预览' : '预览试卷'}
            </Button>
          </div>

          <Dialog
            open={paperPdfPreviewOpen}
            onOpenChange={(open) => {
              if (!open && paperPdfZoomPage !== null) {
                setPaperPdfZoomPage(null)
                return
              }
              setPaperPdfPreviewOpen(open)
              if (!open) {
                setPaperPdfPreviewUrl(null)
                setPaperPdfPreviewLoading(false)
                setPaperPdfZoomPage(null)
              }
            }}
          >
            <DialogContent
              onEscapeKeyDown={(event) => {
                if (paperPdfZoomPage !== null) {
                  event.preventDefault()
                  setPaperPdfZoomPage(null)
                }
              }}
              className={cn(
                'flex h-[100svh] max-w-none flex-col gap-0 overflow-hidden rounded-none border-0 p-0 text-foreground sm:h-[92svh] sm:max-w-6xl sm:rounded-2xl [&>button:last-child]:top-[calc(0.75rem+env(safe-area-inset-top,0px))]',
                paperPdfZoomPage !== null && '[&>button:last-child]:hidden',
              )}
            >
              <DialogTitle className="sr-only">四级听力试卷预览</DialogTitle>
              <div className="flex shrink-0 items-center gap-3 px-4 pb-3 pr-16 pt-[calc(0.75rem+env(safe-area-inset-top,0px))]">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-semibold">四级听力试卷预览</p>
                  <p className="mt-0.5 text-xs text-muted-foreground">确认上传内容是否正确；可点击页面放大查看</p>
                </div>
                <span className="shrink-0 rounded-full bg-primary/10 px-3 py-1 text-xs font-semibold text-primary">PDF</span>
              </div>
              <ListeningPaperPdfPreview
                url={paperPdfPreviewOpen ? paperPdfPreviewUrl : null}
                loading={paperPdfPreviewLoading}
                title="四级听力试卷预览"
                zoomPage={paperPdfZoomPage}
                onZoomPageChange={setPaperPdfZoomPage}
              />
            </DialogContent>
          </Dialog>
        </div>
      )}

      {/* Source Selection */}
      <div className="rounded-xl border border-border/70 bg-sky-500/[0.04] p-4">
        <div className="mb-3 flex items-center gap-2">
          <Headphones className="size-4 text-sky-600" />
          <p className="text-sm font-semibold">音频源</p>
        </div>

        <Tabs value={sourceTab} onValueChange={(v) => setSourceTab(v as ListeningSource)}>
          <TabsList className="mb-4">
            <TabsTrigger value="text" className="gap-1.5">
              <FilePenLine className="size-3.5" />
              文本生成
            </TabsTrigger>
            <TabsTrigger value="audio" className="gap-1.5">
              <FileAudio className="size-3.5" />
              上传音频
            </TabsTrigger>
          </TabsList>

          <TabsContent value="text" className="space-y-4">
            <div>
              <Label>英文文章</Label>
              <Textarea
                value={articleText}
                onChange={(e) => setArticleText(e.target.value)}
                placeholder="Paste an English article here, e.g.: The sun was setting behind the mountains..."
                className="min-h-[180px] font-mono text-sm"
                disabled={pipelineLoading}
              />
            </div>

            <div className="grid gap-4 md:grid-cols-3">
              <div>
                <Label>TTS 供应商</Label>
                <Select
                  value={selectedProviderId}
                  onChange={(e) => setSelectedProviderId(e.target.value)}
                  disabled={pipelineLoading}
                >
                  {ttsProviders.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.provider === 'minimax' ? 'MiniMax' : p.provider === 'cartesia' ? 'Cartesia' : p.provider}
                      {p.isActive ? ' (active)' : ''} - {p.model}
                    </option>
                  ))}
                  {ttsProviders.length === 0 && <option value="">请先在 AI Models 配置 TTS</option>}
                </Select>
              </div>

              <div>
                <Label>Voice ID</Label>
                <Input
                  value={ttsVoiceId}
                  onChange={(e) => setTtsVoiceId(e.target.value)}
                  placeholder={selectedProvider?.provider === 'minimax' ? 'English_expressive_narrator' : 'Voice ID'}
                  disabled={pipelineLoading}
                />
              </div>

              <div>
                <Label>语速</Label>
                <Input
                  type="number"
                  min={0.5}
                  max={2}
                  step={0.1}
                  value={ttsSpeed}
                  onChange={(e) => setTtsSpeed(Number(e.target.value))}
                  disabled={pipelineLoading}
                />
              </div>
            </div>

            <div>
              <Label>STT 供应商（补时间轴）</Label>
              <Select
                value={selectedSttProviderId}
                onChange={(e) => setSelectedSttProviderId(e.target.value)}
                disabled={pipelineLoading}
              >
                {sttProviders.map((p) => (
                  <option key={p.id} value={p.id}>
                    {sttLabel(p)}{p.isActive ? ' (active)' : ''}
                  </option>
                ))}
                {sttProviders.length === 0 && <option value="">请先在 AI Models 配置 STT</option>}
              </Select>
            </div>

            <div className="flex items-center gap-3">
              <Switch
                id="force-whisper"
                checked={forceWhisper}
                onCheckedChange={setForceWhisper}
                disabled={pipelineLoading}
              />
              <Label htmlFor="force-whisper" className="cursor-pointer text-sm text-muted-foreground">
                强制用上方 STT 重提词时间戳（即使 TTS 已返回）
              </Label>
            </div>

            {!topicId && (
              <p className="text-xs text-amber-700">请先保存话题，再发送到任务中心生成。</p>
            )}
            <Button
              onClick={handleGenerateFromText}
              disabled={pipelineLoading || !articleText.trim() || !selectedProvider || !topicId}
              className="gap-2"
            >
              {pipelineLoading ? (
                <><Loader2 className="size-4 animate-spin" /> {activeTaskId ? '任务执行中...' : '提交任务...'}</>
              ) : (
                <><Music className="size-4" /> 生成音频与时间轴</>
              )}
            </Button>
            {activeTaskId && (
              <Button
                variant="link"
                className="h-auto px-0 text-xs"
                onClick={() => { window.location.hash = `#/admin/tasks?taskId=${activeTaskId}` }}
              >
                在任务中心查看进度
              </Button>
            )}
          </TabsContent>

          <TabsContent value="audio" className="space-y-4">
            <div className="rounded-lg border border-dashed border-border/70 p-6 text-center">
              <FileAudio className="mx-auto mb-2 size-10 text-muted-foreground" />
              <p className="text-sm text-muted-foreground">
                分两步：先上传 MP3 / WAV / M4A，再按需用 STT 提取逐句时间轴
              </p>
              <p className="mt-1 text-xs text-muted-foreground">
                长音频建议选 Groq Whisper；本地 Whisper 需把 WHISPER_TIMEOUT_MS 调大后重启后端
              </p>
              {mediaAssetId ? (
                <p className="mt-3 text-xs font-medium text-emerald-700">
                  已绑定音频，可先保存话题；需要时间轴时再点下方「提取时间轴」
                </p>
              ) : (
                <p className="mt-3 text-xs text-muted-foreground">尚未上传音频</p>
              )}
            </div>

            <input
              type="file"
              accept="audio/*,.mp3,.m4a,.wav,.ogg"
              id="listening-audio-upload"
              className="hidden"
              onChange={async (e) => {
                const file = e.target.files?.[0]
                if (!file) return
                if (file.size > 100 * 1024 * 1024) {
                  toast.error('文件不能超过 100MB')
                  return
                }
                await handleUploadAudioOnly(file)
                e.target.value = ''
              }}
            />
            <Button
              variant="outline"
              className="w-full gap-2"
              disabled={uploadingAudio || pipelineLoading}
              onClick={() => document.getElementById('listening-audio-upload')?.click()}
            >
              {uploadingAudio ? (
                <><Loader2 className="size-4 animate-spin" /> 正在上传音频...</>
              ) : (
                <><Upload className="size-4" /> {mediaAssetId ? '重新上传音频' : '上传音频'}</>
              )}
            </Button>

            <div>
              <Label>STT 供应商</Label>
              <Select
                value={selectedSttProviderId}
                onChange={(e) => setSelectedSttProviderId(e.target.value)}
                disabled={pipelineLoading || uploadingAudio}
              >
                {sttProviders.map((p) => (
                  <option key={p.id} value={p.id}>
                    {sttLabel(p)}{p.isActive ? ' (active)' : ''}
                  </option>
                ))}
                {sttProviders.length === 0 && <option value="">请先在 AI Models 配置 STT（含 Groq）</option>}
              </Select>
              {selectedSttProvider?.provider === 'groq' && (
                <p className="mt-1 text-[11px] text-muted-foreground">
                  Groq 直传上限约 25MB（免费档）/ 100MB（开发档）；请在大模型管理填写 GROQ_API_KEY
                </p>
              )}
              {selectedSttProvider?.provider === 'minimax' && (
                <p className="mt-1 text-[11px] text-amber-700">
                  MiniMax ASR 单次上限 500 秒 / 50MB；超长听力需切段或改用 Groq / Paraformer / 本地 Whisper
                </p>
              )}
              {selectedSttProvider?.provider === 'paraformer' && (
                <p className="mt-1 text-[11px] text-muted-foreground">
                  异步转写，需 COS 签名 URL 可被百炼拉取；Key 用 DASHSCOPE_API_KEY（华北2 北京）
                </p>
              )}
              {selectedSttProvider?.provider === 'tencent' && (
                <p className="mt-1 text-[11px] text-amber-700">
                  腾讯云 ASR 通常不返回词级时间戳，听力逐句对齐效果可能较差
                </p>
              )}
            </div>

            {!topicId && (
              <p className="text-xs text-amber-700">请先保存话题，再发送到任务中心提取时间轴。</p>
            )}
            {!mediaAssetId && (
              <p className="text-xs text-muted-foreground">上传音频后，才能提取时间轴。</p>
            )}
            <Button
              className="w-full gap-2"
              disabled={pipelineLoading || uploadingAudio || !topicId || !mediaAssetId || !selectedSttProviderId}
              onClick={() => void handleExtractTimelineFromExistingAudio()}
            >
              {pipelineLoading ? (
                <><Loader2 className="size-4 animate-spin" /> {activeTaskId ? '任务执行中...' : '提交任务...'}</>
              ) : (
                <><Clock className="size-4" /> 提取时间轴</>
              )}
            </Button>
            {activeTaskId && (
              <Button
                variant="link"
                className="h-auto px-0 text-xs"
                onClick={() => { window.location.hash = `#/admin/tasks?taskId=${activeTaskId}` }}
              >
                在任务中心查看进度
              </Button>
            )}
          </TabsContent>
        </Tabs>
      </div>

      {/* Playback Settings */}
      <div className="grid gap-4 md:grid-cols-3">
        <div>
          <Label>默认语速</Label>
          <Input
            type="number"
            min={0.5}
            max={2}
            step={0.1}
            value={value.defaultRate ?? 1}
            onChange={(e) => onChange({ listening: { ...value, defaultRate: Number(e.target.value) }, mediaAssetId, transcript })}
          />
        </div>
        <div>
          <Label>句间停顿（ms）</Label>
          <Input
            type="number"
            min={0}
            value={value.pauseMs ?? 400}
            onChange={(e) => onChange({ listening: { ...value, pauseMs: Number(e.target.value) }, mediaAssetId, transcript })}
          />
        </div>
        <div className="rounded-lg border border-border/70 px-3 py-2">
          <p className="text-xs text-muted-foreground">时间轴</p>
          <p className="mt-1 text-sm font-semibold">
            {(transcript as any[])?.length ?? 0} 句
            {wordCount > 0 ? ` · ${wordCount} 词` : ''}
            {' · '}{(duration / 1000).toFixed(1)} 秒
          </p>
        </div>
      </div>

      {/* Audio Player */}
      {audioUrl && (
        <div className="rounded-xl border border-border/70 bg-muted/20 p-4">
          <div className="flex items-center gap-3">
            <Button
              size="icon"
              variant="outline"
              className="size-10 shrink-0 rounded-full"
              onClick={togglePlay}
            >
              {isPlaying ? <Pause className="size-4" /> : <Play className="size-4" />}
            </Button>
            <div className="min-w-0 flex-1">
              <audio
                ref={audioRef}
                src={audioUrl}
                onPlay={() => setIsPlaying(true)}
                onPause={() => setIsPlaying(false)}
                onEnded={() => {
                  setIsPlaying(false)
                  if (audioRef.current) setCurrentTime(audioRef.current.currentTime * 1000)
                }}
                onSeeked={() => {
                  if (audioRef.current) setCurrentTime(audioRef.current.currentTime * 1000)
                }}
                className="hidden"
              />
              <div className="h-2 w-full rounded-full bg-muted">
                <div
                  className="h-full rounded-full bg-sky-500"
                  style={{ width: duration > 0 ? `${Math.min(100, (currentTime / duration) * 100)}%` : '0%' }}
                />
              </div>
              <div className="mt-1 flex justify-between text-xs text-muted-foreground">
                <span>{formatTime(currentTime)}</span>
                <span>{formatTime(duration)}</span>
              </div>
            </div>
            <Badge variant="secondary" className="shrink-0">
              <Clock className="mr-1 size-3" />
              {(duration / 1000).toFixed(1)}s
            </Badge>
          </div>
        </div>
      )}

      {/* Sentence List (Drag to merge) */}
      {hasTranscript && (
        <div className="rounded-xl border border-border/70">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 bg-muted/30 px-4 py-3">
            <div className="flex items-center gap-2">
              <GripVertical className="size-4 text-muted-foreground" />
              <p className="text-sm font-semibold">句子列表</p>
              <Badge variant="secondary" className="text-xs">
                {(transcript as any[]).length} 句{wordCount > 0 ? ` · ${wordCount} 词` : ''}
              </Badge>
              {splitMode && (
                <Badge variant="outline" className="border-amber-400/60 text-[10px] text-amber-700">
                  分割模式：点词间切开
                </Badge>
              )}
              {timingEditMode && (
                <Badge variant="outline" className="border-sky-400/60 text-[10px] text-sky-700">
                  时间戳：改开头动上句、改结尾动下句
                </Badge>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-7 gap-1.5 text-xs"
                title="把每句原文的首字母改为大写"
                disabled={!((transcript as any[]) || []).some((seg: any) => String(seg?.text ?? '').trim() && !/^\[间隔/.test(String(seg?.text ?? '').trim()))}
                onClick={capitalizeListeningSentences}
              >
                <CaseUpper className="size-3.5" />
                首字母大写
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-7 gap-1.5 text-xs"
                title="导出句子原文列表为 TXT"
                disabled={!((transcript as any[]) || []).some((seg: any) => String(seg?.text ?? '').trim() && !/^\[间隔/.test(String(seg?.text ?? '').trim()))}
                onClick={exportListeningTranscriptTxt}
              >
                <Download className="size-3.5" />
                导出 TXT
              </Button>
              <TeachingDocumentGeneratePopover
                kind="listening"
                disabled={generatingTeachingDoc || translatingAll || !((transcript as any[])?.length > 0 || String(articleText || value.articleText || '').trim())}
                generating={generatingTeachingDoc}
                buttonClassName="h-7 text-xs"
                title="根据字幕生成教学文档，并回填话题说明 / 中英文提示"
                onGenerate={generateListeningTeachingDocument}
              />
              <Button
                type="button"
                size="sm"
                variant={timingEditMode ? 'default' : 'outline'}
                className={cn('h-7 gap-1.5 text-xs', timingEditMode && 'bg-sky-600 hover:bg-sky-600/90')}
                onClick={() => {
                  setTimingEditMode((v) => {
                    const next = !v
                    if (next) setSplitMode(false)
                    return next
                  })
                }}
              >
                <Clock className="size-3.5" />
                {timingEditMode ? '退出时间戳' : '调整时间戳'}
              </Button>
              <Button
                type="button"
                size="sm"
                variant={splitMode ? 'default' : 'outline'}
                className={cn('h-7 gap-1.5 text-xs', splitMode && 'bg-amber-600 hover:bg-amber-600/90')}
                onClick={() => {
                  setSplitMode((v) => {
                    const next = !v
                    if (next) setTimingEditMode(false)
                    return next
                  })
                }}
              >
                <Scissors className="size-3.5" />
                {splitMode ? '退出分割' : '分割模式'}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-7 gap-1.5 text-xs"
                title="检查句间静音，超过 5 秒则插入间隔句"
                onClick={handleInsertSilenceGaps}
              >
                <Timer className="size-3.5" />
                检查间隔
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-7 gap-1.5 text-xs"
                disabled={translatingAll || translatingIndex != null || !topicId}
                onClick={() => void handleTranslateAll(true)}
              >
                {translatingAll ? <Loader2 className="size-3.5 animate-spin" /> : <Languages className="size-3.5" />}
                补全缺失翻译
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-7 gap-1.5 text-xs"
                disabled={translatingAll || translatingIndex != null || !topicId}
                onClick={() => void handleTranslateAll(false)}
              >
                {translatingAll ? <Loader2 className="size-3.5 animate-spin" /> : <Sparkles className="size-3.5" />}
                全部自动翻译
              </Button>
            </div>
          </div>

          <div className="max-h-[520px] overflow-y-auto">
            {(transcript as any[]).map((seg: any, index: number) => {
              const isCurrent = currentTime >= seg.startMs && currentTime < seg.endMs
              const isMerged = !!seg._parts?.length
              const totalDur = seg.endMs - seg.startMs
              const parts = seg._parts as any[] | undefined
              const words: Array<{ token: string; startMs: number; endMs: number }> = Array.isArray(seg.words) ? seg.words : []
              const hasMultiSentence = !isMerged && words.length > 1 &&
                /[.!?。！？]/.test(words.map((w) => w.token).join(''))
              const showSplitDivider = splitMode && index > 0
              const isGap = isGapSegment(seg)
              const canEditStart = timingEditMode && index > 0
              const canEditEnd = timingEditMode && index < (transcript as any[]).length - 1
              const { startEntry, endEntry } = getSegmentTimingSummaries(index)
              const wasAdjusted = Boolean(startEntry || endEntry)

              return (
              <div key={`${seg.startMs}-${seg.endMs}-${index}`}>
              {showSplitDivider && (
                <div className="relative flex items-center px-4 py-1">
                  <div className="h-px flex-1 border-t border-dashed border-amber-400/80" />
                  <Button
                    type="button"
                    size="icon"
                    variant="outline"
                    className="absolute left-1/2 size-6 -translate-x-1/2 rounded-full border-amber-400/70 bg-background text-amber-700 hover:bg-amber-50"
                    title="删除此分割（合并回一句）"
                    onClick={() => mergeSegments(index - 1)}
                  >
                    <X className="size-3.5" />
                  </Button>
                  <div className="h-px flex-1 border-t border-dashed border-amber-400/80" />
                </div>
              )}
              <div
                draggable={!splitMode && !timingEditMode && !isGap}
                onDragStart={(e) => {
                  if (splitMode || timingEditMode || isGap) return
                  e.dataTransfer.setData('text/plain', String(index))
                  e.dataTransfer.effectAllowed = 'move'
                  ;(e.currentTarget as HTMLElement).classList.add('opacity-40')
                }}
                onDragEnd={(e) => {
                  (e.currentTarget as HTMLElement).classList.remove('opacity-40')
                }}
                onDragOver={(e) => {
                  if (splitMode || timingEditMode || isGap) return
                  e.preventDefault()
                  e.dataTransfer.dropEffect = 'move'
                  ;(e.currentTarget as HTMLElement).classList.add('ring-2', 'ring-emerald-400')
                }}
                onDragLeave={(e) => {
                  ;(e.currentTarget as HTMLElement).classList.remove('ring-2', 'ring-emerald-400')
                }}
                onDrop={(e) => {
                  if (splitMode || timingEditMode || isGap) return
                  e.preventDefault()
                  ;(e.currentTarget as HTMLElement).classList.remove('ring-2', 'ring-emerald-400')
                  const fromIdx = parseInt(e.dataTransfer.getData('text/plain'))
                  if (Number.isFinite(fromIdx) && fromIdx !== index && fromIdx >= 0 && fromIdx < (transcript as any[]).length) {
                    // Merge: put source at target's position, preserving order
                    const targetIdx = fromIdx < index ? index - 1 : index
                    mergeSegments(Math.min(fromIdx, targetIdx))
                  }
                }}
                onClick={(e) => {
                  // Don't seek if clicking on inputs/buttons/word chips
                  const target = e.target as HTMLElement
                  if (target.closest('input,button,[data-word-chip],[data-split-gap],[data-timing-edit]')) return
                  seekTo(seg.startMs)
                }}
                className={cn(
                  'group flex cursor-pointer items-start gap-3 border-b border-border/50 px-4 py-3 transition-all select-none',
                  'hover:bg-muted/30',
                  isCurrent && 'bg-sky-500/[0.08] ring-1 ring-inset ring-sky-500/20',
                  isMerged && 'border-l-2 border-l-amber-400/60',
                  isGap && 'border-l-2 border-l-violet-400/70 bg-violet-500/[0.04]',
                  (splitMode || timingEditMode) && 'cursor-default',
                  timingEditMode && wasAdjusted && 'border-l-2 border-l-sky-400/70',
                )}
              >
                {/* Row number + timestamp */}
                <div className="flex shrink-0 items-center gap-1.5">
                  <span className={cn(
                    'grid size-5 place-items-center rounded text-[10px] font-semibold transition-colors',
                    isGap ? 'bg-violet-100 text-violet-700 dark:bg-violet-900/30 dark:text-violet-300'
                    : isCurrent ? 'bg-sky-500 text-white'
                    : isMerged ? 'bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-400'
                    : 'bg-muted text-muted-foreground group-hover:bg-sky-500/20 group-hover:text-sky-600',
                  )}>
                    {isGap ? <Timer className="size-3" /> : isMerged ? `${index + 1}-${index + (parts?.length ?? 2)}` : String(index + 1).padStart(2, '0')}
                  </span>
                  <span className={cn(
                    'text-xs font-mono tabular-nums',
                    isCurrent ? 'text-sky-600' : 'text-muted-foreground',
                  )}>
                    {formatTime(seg.startMs)}
                  </span>
                  <Volume2 className={cn(
                    'size-3 opacity-0 transition-opacity group-hover:opacity-100',
                    isCurrent ? 'text-sky-500 opacity-100' : 'text-muted-foreground',
                  )} />
                </div>

                {/* Text + translation + word chips + proportional bar */}
                <div className="min-w-0 flex-1 space-y-1.5" onClick={(e) => e.stopPropagation()}>
                  {words.length > 0 ? (
                    <div className={cn('flex flex-wrap items-baseline gap-y-1.5', splitMode ? 'gap-x-0' : 'gap-x-1')}>
                      {words.map((word, wi) => {
                        const active = isActiveWord(word, words[wi + 1]?.startMs)
                        const passed = typeof word.endMs === 'number'
                          ? currentTime >= word.endMs
                          : currentTime > (word.startMs ?? 0)
                        return (
                          <span key={`${word.startMs}-${wi}`} className="inline-flex items-center">
                            <button
                              type="button"
                              data-word-chip
                              title={`${word.token} · ${formatTime(word.startMs)}${typeof word.endMs === 'number' ? `–${formatTime(word.endMs)}` : ''} (${word.startMs}ms)`}
                              onClick={() => {
                                if (splitMode) return
                                seekTo(word.startMs)
                              }}
                              className={cn(
                                'rounded px-1 py-0.5 text-sm font-medium transition-colors',
                                active
                                  ? 'bg-sky-500 text-white shadow-sm'
                                  : passed && isCurrent
                                    ? 'bg-sky-500/15 text-sky-800 dark:text-sky-200'
                                    : isMerged
                                      ? 'text-amber-800 hover:bg-amber-500/10 dark:text-amber-200'
                                      : 'text-foreground hover:bg-muted',
                                splitMode && 'cursor-default',
                              )}
                            >
                              {word.token}
                            </button>
                            {splitMode && wi < words.length - 1 && (
                              <button
                                type="button"
                                data-split-gap
                                title="在此切开"
                                onClick={() => splitAtWordBoundary(index, wi)}
                                className="group/gap mx-0.5 flex h-6 w-2.5 items-stretch justify-center rounded-sm hover:bg-amber-500/15"
                              >
                                <span className="w-px bg-amber-400/50 transition-colors group-hover/gap:bg-amber-600" />
                              </button>
                            )}
                          </span>
                        )
                      })}
                    </div>
                  ) : (
                    <Input
                      value={seg.text}
                      onChange={(e) => updateSegment(index, { text: e.target.value })}
                      className={cn(
                        'h-auto border-0 bg-transparent p-0 text-sm font-medium shadow-none focus-visible:ring-0',
                        isMerged && 'text-amber-800 dark:text-amber-200',
                      )}
                      placeholder="句子文本"
                    />
                  )}
                  {words.length > 0 && (
                    <Input
                      value={seg.text}
                      onChange={(e) => updateSegment(index, { text: e.target.value })}
                      className="h-auto border-0 bg-transparent p-0 text-[11px] text-muted-foreground/80 shadow-none focus-visible:ring-0"
                      placeholder="整句文本（可编辑）"
                    />
                  )}
                  <div className="flex items-start gap-1">
                    <Input
                      value={seg.translation ?? ''}
                      onChange={(e) => updateSegment(index, { translation: e.target.value || undefined })}
                      className="h-auto min-w-0 flex-1 border-0 bg-transparent p-0 text-xs text-muted-foreground shadow-none focus-visible:ring-0"
                      placeholder="翻译（可选）"
                    />
                    <Button
                      type="button"
                      size="icon"
                      variant="ghost"
                      className="size-6 shrink-0 text-muted-foreground hover:text-sky-600"
                      title="AI 翻译本句"
                      disabled={translatingAll || translatingIndex != null}
                      onClick={() => void handleTranslateOne(index)}
                    >
                      {translatingIndex === index
                        ? <Loader2 className="size-3.5 animate-spin" />
                        : <Languages className="size-3.5" />}
                    </Button>
                  </div>
                  {/* Proportional time bar for merged segments */}
                  {isMerged && parts && totalDur > 0 && (
                    <div className="flex h-1.5 w-full overflow-hidden rounded-full bg-muted">
                      {parts.map((part: any, pi: number) => {
                        const partDur = part.endMs - part.startMs
                        const pct = Math.max(1, Math.round((partDur / totalDur) * 100))
                        return (
                          <div
                            key={pi}
                            className="h-full first:rounded-l-full last:rounded-r-full"
                            style={{
                              width: `${pct}%`,
                              backgroundColor: pi === 0 ? '#f59e0b' : '#fbbf24',
                            }}
                            title={`${part.text} (${formatTime(part.startMs)}–${formatTime(part.endMs)})`}
                          />
                        )
                      })}
                    </div>
                  )}
                </div>

                {/* Actions */}
                <div className="flex shrink-0 items-start gap-1" onClick={(e) => e.stopPropagation()}>
                  {timingEditMode ? (
                    <div data-timing-edit className="mr-1 flex flex-col items-end gap-1.5">
                      {wasAdjusted && (
                        <Popover>
                          <PopoverTrigger asChild>
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              className="h-5 gap-1 border-sky-400/50 px-1.5 text-[9px] text-sky-700"
                            >
                              <History className="size-3" />
                              修改记录
                            </Button>
                          </PopoverTrigger>
                          <PopoverContent align="end" className="w-64 space-y-2 p-3 text-xs">
                            <p className="font-medium text-foreground">本句时间戳净变化</p>
                            {startEntry && (
                              <div className="rounded-md border border-border/60 bg-muted/30 px-2 py-1.5 font-mono tabular-nums">
                                <p className="text-[10px] text-muted-foreground">开头</p>
                                <p>
                                  {startEntry.originalMs}
                                  <span className="mx-1 text-muted-foreground">→</span>
                                  {startEntry.currentMs}
                                  <span className={cn('ml-1.5', startEntry.deltaMs >= 0 ? 'text-emerald-700' : 'text-amber-700')}>
                                    {startEntry.deltaMs >= 0 ? '+' : ''}{startEntry.deltaMs}ms
                                  </span>
                                </p>
                              </div>
                            )}
                            {endEntry && (
                              <div className="rounded-md border border-border/60 bg-muted/30 px-2 py-1.5 font-mono tabular-nums">
                                <p className="text-[10px] text-muted-foreground">结尾</p>
                                <p>
                                  {endEntry.originalMs}
                                  <span className="mx-1 text-muted-foreground">→</span>
                                  {endEntry.currentMs}
                                  <span className={cn('ml-1.5', endEntry.deltaMs >= 0 ? 'text-emerald-700' : 'text-amber-700')}>
                                    {endEntry.deltaMs >= 0 ? '+' : ''}{endEntry.deltaMs}ms
                                  </span>
                                </p>
                              </div>
                            )}
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              className="h-6 w-full text-[11px] text-muted-foreground"
                              onClick={() => clearSegmentTimingLog(index)}
                            >
                              清除本句痕迹
                            </Button>
                          </PopoverContent>
                        </Popover>
                      )}
                      <div className="flex items-center gap-0.5">
                        <span className="w-7 text-right text-[9px] text-muted-foreground">起</span>
                        <Button
                          type="button"
                          size="icon"
                          variant="ghost"
                          className="size-5"
                          disabled={!canEditStart}
                          title={canEditStart ? '−100ms（上一句变长）' : '首句开头锁定'}
                          onClick={() => adjustSegmentStart(index, seg.startMs - 100)}
                        >
                          <Minus className="size-3" />
                        </Button>
                        <Input
                          type="number"
                          defaultValue={seg.startMs}
                          key={`start-${index}-${seg.startMs}`}
                          disabled={!canEditStart}
                          title={canEditStart ? `${formatTimePrecise(seg.startMs)} · 改开头会同步上一句 end` : '首句开头锁定（整段起点）'}
                          onBlur={(e) => {
                            const n = Number(e.target.value)
                            if (Number.isFinite(n) && n !== seg.startMs) adjustSegmentStart(index, n)
                          }}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
                          }}
                          className="h-6 w-[72px] px-1 text-center font-mono text-[10px] tabular-nums"
                        />
                        <Button
                          type="button"
                          size="icon"
                          variant="ghost"
                          className="size-5"
                          disabled={!canEditStart}
                          title={canEditStart ? '+100ms（上一句变短）' : '首句开头锁定'}
                          onClick={() => adjustSegmentStart(index, seg.startMs + 100)}
                        >
                          <Plus className="size-3" />
                        </Button>
                        <Button
                          type="button"
                          size="icon"
                          variant="ghost"
                          className="size-5 text-sky-600"
                          title="试听本句开头"
                          onClick={() => seekTo(seg.startMs)}
                        >
                          <Volume2 className="size-3" />
                        </Button>
                      </div>
                      <div className="flex items-center gap-0.5">
                        <span className="w-7 text-right text-[9px] text-muted-foreground">止</span>
                        <Button
                          type="button"
                          size="icon"
                          variant="ghost"
                          className="size-5"
                          disabled={!canEditEnd}
                          title={canEditEnd ? '−100ms（下一句变长）' : '末句结尾锁定'}
                          onClick={() => adjustSegmentEnd(index, seg.endMs - 100)}
                        >
                          <Minus className="size-3" />
                        </Button>
                        <Input
                          type="number"
                          defaultValue={seg.endMs}
                          key={`end-${index}-${seg.endMs}`}
                          disabled={!canEditEnd}
                          title={canEditEnd ? `${formatTimePrecise(seg.endMs)} · 改结尾会同步下一句 start` : '末句结尾锁定（整段终点）'}
                          onBlur={(e) => {
                            const n = Number(e.target.value)
                            if (Number.isFinite(n) && n !== seg.endMs) adjustSegmentEnd(index, n)
                          }}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
                          }}
                          className="h-6 w-[72px] px-1 text-center font-mono text-[10px] tabular-nums"
                        />
                        <Button
                          type="button"
                          size="icon"
                          variant="ghost"
                          className="size-5"
                          disabled={!canEditEnd}
                          title={canEditEnd ? '+100ms（下一句变短）' : '末句结尾锁定'}
                          onClick={() => adjustSegmentEnd(index, seg.endMs + 100)}
                        >
                          <Plus className="size-3" />
                        </Button>
                        <span className="w-5" />
                      </div>
                      <div className="flex flex-wrap justify-end gap-1 text-[9px] font-mono tabular-nums text-muted-foreground/80">
                        <button type="button" className="rounded border border-border/60 px-1 hover:bg-muted disabled:opacity-40" disabled={!canEditStart} onClick={() => adjustSegmentStart(index, seg.startMs - 20)}>起−20</button>
                        <button type="button" className="rounded border border-border/60 px-1 hover:bg-muted disabled:opacity-40" disabled={!canEditStart} onClick={() => adjustSegmentStart(index, seg.startMs + 20)}>起+20</button>
                        <button type="button" className="rounded border border-border/60 px-1 hover:bg-muted disabled:opacity-40" disabled={!canEditEnd} onClick={() => adjustSegmentEnd(index, seg.endMs - 20)}>止−20</button>
                        <button type="button" className="rounded border border-border/60 px-1 hover:bg-muted disabled:opacity-40" disabled={!canEditEnd} onClick={() => adjustSegmentEnd(index, seg.endMs + 20)}>止+20</button>
                      </div>
                      <span className="text-[9px] font-mono tabular-nums text-muted-foreground/50">
                        {formatTimePrecise(seg.startMs)}–{formatTimePrecise(seg.endMs)}
                      </span>
                    </div>
                  ) : (
                    <div className="flex flex-col items-end gap-0.5 text-[10px] font-mono tabular-nums text-muted-foreground/60">
                      {wasAdjusted && (
                        <Popover>
                          <PopoverTrigger asChild>
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              className="mb-0.5 h-5 gap-1 border-sky-400/40 px-1.5 text-[9px] text-sky-700"
                            >
                              <History className="size-3" />
                              修改记录
                            </Button>
                          </PopoverTrigger>
                          <PopoverContent align="end" className="w-64 space-y-2 p-3 text-xs">
                            <p className="font-medium text-foreground">本句时间戳净变化</p>
                            {startEntry && (
                              <div className="rounded-md border border-border/60 bg-muted/30 px-2 py-1.5 font-mono tabular-nums">
                                <p className="text-[10px] text-muted-foreground">开头</p>
                                <p>
                                  {startEntry.originalMs}
                                  <span className="mx-1 text-muted-foreground">→</span>
                                  {startEntry.currentMs}
                                  <span className={cn('ml-1.5', startEntry.deltaMs >= 0 ? 'text-emerald-700' : 'text-amber-700')}>
                                    {startEntry.deltaMs >= 0 ? '+' : ''}{startEntry.deltaMs}ms
                                  </span>
                                </p>
                              </div>
                            )}
                            {endEntry && (
                              <div className="rounded-md border border-border/60 bg-muted/30 px-2 py-1.5 font-mono tabular-nums">
                                <p className="text-[10px] text-muted-foreground">结尾</p>
                                <p>
                                  {endEntry.originalMs}
                                  <span className="mx-1 text-muted-foreground">→</span>
                                  {endEntry.currentMs}
                                  <span className={cn('ml-1.5', endEntry.deltaMs >= 0 ? 'text-emerald-700' : 'text-amber-700')}>
                                    {endEntry.deltaMs >= 0 ? '+' : ''}{endEntry.deltaMs}ms
                                  </span>
                                </p>
                              </div>
                            )}
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              className="h-6 w-full text-[11px] text-muted-foreground"
                              onClick={() => clearSegmentTimingLog(index)}
                            >
                              清除本句痕迹
                            </Button>
                          </PopoverContent>
                        </Popover>
                      )}
                      <span>{seg.startMs}ms</span>
                      <span>{seg.endMs}ms</span>
                    </div>
                  )}

                  {/* Split merged */}
                  {isMerged && !timingEditMode && (
                    <Button size="icon" variant="ghost" className="size-7 text-amber-600 hover:text-amber-700"
                      title="拆分回原句" onClick={() => splitSegment(index)}>
                      <Split className="size-3.5" />
                    </Button>
                  )}

                  {/* Split at punctuation in words */}
                  {hasMultiSentence && !timingEditMode && (
                    <Button size="icon" variant="ghost" className="size-7 text-muted-foreground hover:text-sky-600"
                      title="在标点处拆分" onClick={() => splitAtPunctuation(index)}>
                      <Split className="size-3.5" />
                    </Button>
                  )}

                  {!timingEditMode && (
                    <Button size="icon" variant="ghost"
                      className="size-7 text-muted-foreground hover:text-destructive"
                      onClick={() => deleteSegment(index)}>
                      <Trash2 className="size-3.5" />
                    </Button>
                  )}
                </div>
              </div>
              </div>
            )})}
          </div>
        </div>
      )}

      {!hasTranscript && !pipelineLoading && (
        <div className="rounded-xl border border-dashed border-border/70 py-12 text-center">
          <Headphones className="mx-auto size-10 text-muted-foreground/40" />
          <p className="mt-3 text-sm text-muted-foreground">尚未生成字幕时间轴</p>
          <p className="mt-1 text-xs text-muted-foreground/60">
            粘贴英文文章生成音频，或上传已有音频文件，系统将自动提取逐句时间轴
          </p>
        </div>
      )}
    </div>
  )
}
