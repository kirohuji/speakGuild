import { useEffect, useMemo, useState } from 'react'
import { Loader2, Volume2 } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import {
  generateTopicTeachingDialogue,
  listCharacters,
  type GameCharacter,
} from '@/features/admin/api-content-admin'
import {
  matchCharacterBySpeakerName,
  readTeachingDialogueConfig,
  speechSpeakersFromMarkdown,
  withTeachingDialogueConfig,
  type TeachingDialogueConfig,
} from '@/lib/teaching-dialogue'

export function TeachingDialogueConfigPanel({
  topicId,
  markdown,
  contentConfig,
  onContentConfigChange,
}: {
  topicId?: string
  markdown: string
  contentConfig?: unknown
  onContentConfigChange: (contentConfig: Record<string, unknown>) => void
}) {
  const speakers = useMemo(() => speechSpeakersFromMarkdown(markdown), [markdown])
  const config = readTeachingDialogueConfig(contentConfig)
  const [characters, setCharacters] = useState<GameCharacter[]>([])
  const [generating, setGenerating] = useState(false)

  useEffect(() => {
    let cancelled = false
    listCharacters()
      .then((items) => { if (!cancelled) setCharacters(items) })
      .catch(() => { if (!cancelled) setCharacters([]) })
    return () => { cancelled = true }
  }, [])

  const matched = useMemo(() => (
    speakers.map((speaker) => ({
      speaker,
      character: matchCharacterBySpeakerName(speaker, characters),
    }))
  ), [characters, speakers])

  if (!speakers.length) return null

  const generate = async () => {
    if (!topicId) {
      toast.error('请先保存教学文档，再生成对话音频')
      return
    }
    const missing = matched.filter((item) => !item.character).map((item) => item.speaker)
    if (missing.length) {
      toast.error(`角色资产里找不到：${missing.join('、')}。请在角色栏填写角色显示名`)
      return
    }
    setGenerating(true)
    try {
      const saved = await generateTopicTeachingDialogue(topicId, { teachingMarkdown: markdown })
      onContentConfigChange(withTeachingDialogueConfig(contentConfig, saved))
      toast.success('对话音频已生成')
    } catch (error: any) {
      toast.error(error?.message || '生成对话音频失败')
    } finally {
      setGenerating(false)
    }
  }

  return (
    <div className="mb-2 rounded-lg border border-border/60 bg-muted/15 px-3 py-2.5">
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <p className="text-xs font-semibold">综合对话音频</p>
          <p className="mt-0.5 truncate text-[11px] text-muted-foreground">
            {matched.map((item) => (
              item.character
                ? `${item.speaker} → ${item.character.displayName || item.character.name}`
                : `${item.speaker} 未匹配`
            )).join(' · ')}
          </p>
        </div>
        <Button type="button" size="sm" className="h-8 shrink-0 gap-1.5 text-xs" disabled={generating} onClick={() => void generate()}>
          {generating ? <Loader2 className="size-3.5 animate-spin" /> : <Volume2 className="size-3.5" />}
          生成对话音频
        </Button>
      </div>
      {config?.clips?.length ? (
        <p className="mt-2 text-[11px] text-muted-foreground">已生成 {config.clips.length} 条音频，可在预览里整段播放，或点击对话框播放这一句。</p>
      ) : null}
    </div>
  )
}

export function teachingDialogueFromContentConfig(contentConfig: unknown): TeachingDialogueConfig | null {
  return readTeachingDialogueConfig(contentConfig)
}
