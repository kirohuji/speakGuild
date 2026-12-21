import { useState, useEffect } from 'react'
import { Plus, Trash2, Zap, Volume2, Play, Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Badge } from '@/components/ui/badge'
import { toast } from 'sonner'
import { cn } from '@/lib/cn'
import { synthesizeAdminAudio, playAudioUrl } from '@/lib/admin-tts-helpers'
import { WarmupItemPreview } from './warmup-item-preview'

export interface SentenceDecompositionItem {
  id: string
  type: 'sentence_decomposition'
  title: string
  sourceText?: string
  sourceKind?: 'vocab' | 'chunk' | 'pattern'
  materialRef?: { kind: 'vocab' | 'chunk' | 'pattern'; id: string; lemma: string }
  fullSentence: string
  fullSentenceZh: string
  levels: Array<{
    level: number
    label: string
    en: string
    zh: string
    highlight?: string
    hint?: string
    audioUrl?: string
    audioAssetId?: string
  }>
}

interface Props {
  value: SentenceDecompositionItem
  onChange: (value: SentenceDecompositionItem) => void
  onDelete: () => void
  chunks?: { id: string; text: string; meaning: string }[]
  patterns?: { id: string; pattern: string; meaning?: string }[]
  generationContext?: Record<string, unknown>
}

const computeDecompTitle = (item: { fullSentence: string }) => {
  if (!item.fullSentence) return ''
  const truncated = item.fullSentence.length > 20 ? item.fullSentence.slice(0, 20) + '…' : item.fullSentence
  return `${truncated} 句子拆解`
}

export function SentenceDecompositionForm({ value, onChange, onDelete, chunks = [], patterns = [], generationContext }: Props) {
  const [local, setLocal] = useState<SentenceDecompositionItem>(value)
  // Local state for source chunk (not persisted, used for AI generation)
  const [sourceChunk, setSourceChunk] = useState('')
  const [generatingLong, setGeneratingLong] = useState(false)
  const [decomposing, setDecomposing] = useState(false)
  const [hinting, setHinting] = useState(false)
  const [ttsGenerating, setTtsGenerating] = useState<string | null>(null)

  useEffect(() => {
    // Backward compat: migrate old data (levels[last].en → fullSentence)
    const v = { ...value }
    if (!v.fullSentence && v.levels?.length > 0) {
      const last = v.levels[v.levels.length - 1]
      if (last?.en) {
        v.fullSentence = last.en
        v.fullSentenceZh = last.zh || ''
      }
    }
    v.title = computeDecompTitle(v)
    setLocal(v)
  }, [value])

  const commit = (patch: Partial<SentenceDecompositionItem>) => {
    const next = { ...local, ...patch, title: computeDecompTitle({ ...local, ...patch }) } as SentenceDecompositionItem
    setLocal(next)
    onChange(next)
  }

  const addLevel = () => {
    const nextLevel = local.levels.length + 1
    commit({
      levels: [...local.levels, {
        level: nextLevel,
        label: `第 ${nextLevel} 级`,
        en: '',
        zh: '',
        highlight: '',
        hint: '',
      }]
    })
  }

  const updateLevel = (idx: number, patch: Partial<{ level: number; label: string; en: string; zh: string; highlight: string; hint: string }>) => {
    const next = [...local.levels]
    next[idx] = { ...next[idx], ...patch }
    commit({ levels: next })
  }

  const removeLevel = (idx: number) => {
    // Re-number remaining levels
    const next = local.levels.filter((_, i) => i !== idx).map((l, i) => ({ ...l, level: i + 1 }))
    commit({ levels: next })
  }

  const generateLevelAudio = async (idx: number) => {
    const text = local.levels[idx]?.en?.trim()
    if (!text) return
    const key = `level-${idx}`
    setTtsGenerating(key)
    try {
      const audio = await synthesizeAdminAudio(text, 'warmup_sent_decomp', `${local.id}-${idx}`)
      const next = [...local.levels]
      next[idx] = { ...next[idx], audioUrl: audio.url, audioAssetId: audio.assetId }
      commit({ levels: next })
      toast.success('层级音频已生成')
    } catch (err: any) {
      toast.error(err?.message || 'TTS 生成失败')
    } finally {
      setTtsGenerating(null)
    }
  }

  const removeLevelAudio = (idx: number) => {
    const next = [...local.levels]
    next[idx] = { ...next[idx], audioUrl: undefined, audioAssetId: undefined }
    commit({ levels: next })
    toast.success('层级音频已移除')
  }

  const aiGenerateLongSentence = async () => {
    if (!sourceChunk.trim()) { toast.error('请先输入源句块或句型'); return }
    setGeneratingLong(true)
    try {
      const { post } = await import('@/lib/request')
      const res: any = await post('/practice-ai/generate-drills', {
        type: 'sentence_decomposition',
        keyword: sourceChunk.trim(),
        generateSentence: true,
        ...(generationContext ?? {}),
      })
      if (res?.fullSentence) {
        commit({ fullSentence: res.fullSentence, fullSentenceZh: res.fullSentenceZh ?? '' })
        toast.success('已生成长句')
      } else {
        toast.error('AI 未能生成长句')
      }
    } catch { toast.error('AI 生成失败') }
    finally { setGeneratingLong(false) }
  }

  const aiGenerate = async () => {
    if (!local.fullSentence) {
      toast.error('请先输入完整长句或使用 AI 生成长句')
      return
    }
    setDecomposing(true)
    try {
      const { post } = await import('@/lib/request')
      const res: any = await post('/practice-ai/generate-drills', {
        type: 'sentence_decomposition',
        keyword: local.fullSentence,
        sentence: local.fullSentence,
        zh: local.fullSentenceZh,
        count: 3,
        ...(generationContext ?? {}),
      })
      if (res?.levels?.length) {
        commit({ levels: res.levels })
        toast.success(`已生成 ${res.levels.length} 级拆解`)
      }
    } catch { toast.error('AI 生成失败') }
    finally { setDecomposing(false) }
  }

  const aiGenerateHints = async () => {
    if (!local.levels.length) {
      toast.error('请先添加拆解层级')
      return
    }
    setHinting(true)
    try {
      const { post } = await import('@/lib/request')
      const res: any = await post('/practice-ai/generate-drills', {
        type: 'sentence_decomposition',
        keyword: local.sourceText || '',
        direction: 'zh_to_en',
        generateHints: true,
        itemCount: local.levels.length,
        items: local.levels.map((level) => ({ zh: level.zh, en: level.en, answer: level.en })),
        ...(generationContext ?? {}),
      })
      if (res?.hints?.length) {
        commit({
          levels: local.levels.map((level, index) => ({
            ...level,
            hint: String(res.hints[index] ?? '').trim() || (/[\u4e00-\u9fff]/.test(level.hint ?? '') ? '' : (level.hint ?? '')),
          })),
        })
        toast.success(`已为 ${res.hints.length} 级生成提示`)
      } else {
        toast.error('AI 未返回教学提示，请稍后重试')
      }
    } catch {
      toast.error('AI 生成提示失败')
    } finally {
      setHinting(false)
    }
  }

  return (
    <div className="flex min-w-0 flex-col gap-2.5">
      <div className="flex items-center justify-end">
        <WarmupItemPreview
          type="sentence_decomposition"
          displayText={local.fullSentence}
          displayMeaning={local.fullSentenceZh}
          promptZh={local.fullSentenceZh}
          title={local.title}
          levels={local.levels}
        />
      </div>

      <div className="flex flex-col gap-1">
        <Label className="text-[11px]">源句块</Label>
        {(chunks.length > 0 || patterns.length > 0) && (
          <div className="flex flex-wrap gap-1">
            {chunks.slice(0, 6).map(c => (
              <Badge
                key={c.id}
                variant="secondary"
                className={cn('max-w-[180px] cursor-pointer truncate text-[10px]', sourceChunk === c.text && 'bg-primary text-primary-foreground')}
                onClick={() => setSourceChunk(c.text)}
              >
                {c.text}
              </Badge>
            ))}
            {patterns.slice(0, 4).map(p => (
              <Badge
                key={p.id}
                variant="secondary"
                className={cn('max-w-[180px] cursor-pointer truncate font-mono text-[10px]', sourceChunk === p.pattern && 'bg-primary text-primary-foreground')}
                onClick={() => setSourceChunk(p.pattern)}
              >
                {p.pattern}
              </Badge>
            ))}
          </div>
        )}
        <div className="flex gap-1">
          <Input
            className="h-7 flex-1 font-mono text-xs"
            value={sourceChunk}
            onChange={(e) => setSourceChunk(e.target.value)}
            placeholder="e.g. I'd like to order..."
          />
          <Button
            size="sm"
            variant="outline"
            className="h-7 shrink-0 gap-1 px-2 text-[11px]"
            onClick={aiGenerateLongSentence}
            disabled={generatingLong || !sourceChunk.trim()}
          >
            {generatingLong ? <Loader2 className="size-3 animate-spin" /> : <Zap className="size-3" />}
            {generatingLong ? '生成中' : '生成长句'}
          </Button>
        </div>
      </div>

      <div className="grid gap-2 sm:grid-cols-2">
        <div className="flex flex-col gap-1">
          <Label className="text-[11px]">英文长句</Label>
          <Input
            className="h-7 font-mono text-xs"
            value={local.fullSentence}
            onChange={(e) => commit({ fullSentence: e.target.value })}
            placeholder="e.g. She speaks English very well at the hotel every morning."
          />
        </div>
        <div className="flex flex-col gap-1">
          <Label className="text-[11px]">中文</Label>
          <Input
            className="h-7 text-xs"
            value={local.fullSentenceZh}
            onChange={(e) => commit({ fullSentenceZh: e.target.value })}
            placeholder="她每天早上在酒店英语说得很好。"
          />
        </div>
      </div>

      <div className="flex flex-col gap-1.5">
        <div className="flex items-center justify-between gap-2">
          <Label className="text-[11px]">层级 {local.levels.length}</Label>
          <div className="flex gap-1">
            <Button size="sm" variant="outline" className="h-6 gap-1 px-2 text-[11px]" onClick={aiGenerate} disabled={decomposing || generatingLong || hinting}>
              {decomposing ? <Loader2 className="size-3 animate-spin" /> : <Zap className="size-3" />}
              {decomposing ? '拆解中' : '拆解'}
            </Button>
            <Button size="sm" variant="outline" className="h-6 gap-1 px-2 text-[11px]" onClick={aiGenerateHints} disabled={hinting || decomposing || generatingLong || !local.levels.length}>
              {hinting ? <Loader2 className="size-3 animate-spin" /> : <Zap className="size-3" />}
              {hinting ? '提示中' : '提示'}
            </Button>
            <Button size="sm" variant="outline" className="h-6 px-2 text-[11px]" onClick={addLevel}>
              <Plus className="size-3" />层级
            </Button>
          </div>
        </div>
        {local.levels.length === 0 && (
          <p className="py-3 text-center text-xs text-muted-foreground">输入长句后可拆解</p>
        )}
        <div className="warmup-scroll min-w-0 overflow-x-auto pb-1">
          <div className="flex min-w-max gap-2">
            {local.levels.map((level, idx) => (
              <div key={idx} className="flex w-[22rem] shrink-0 flex-col gap-1.5 rounded-md border border-border/60 bg-muted/15 p-2.5">
                <div className="flex items-center gap-1">
                  <span className="shrink-0 text-[10px] text-muted-foreground">L{level.level}</span>
                  <Input className="h-6 flex-1 text-xs" value={level.label}
                    onChange={e => updateLevel(idx, { label: e.target.value })} placeholder="核心句 / 加地点" />
                  <Button variant="ghost" size="icon-sm" className="size-5 text-destructive" onClick={() => removeLevel(idx)}><Trash2 className="size-3" /></Button>
                </div>
                <div className="flex gap-1">
                  <Input className="h-7 flex-1 text-xs" value={level.en}
                    onChange={e => updateLevel(idx, { en: e.target.value })} placeholder="英文" />
                  {(level.audioUrl || level.audioAssetId) && (
                    <Button size="icon-sm" variant="ghost" className="size-6 shrink-0" title="试听层级音频"
                      onClick={() => playAudioUrl(level.audioUrl, level.audioAssetId)}>
                      <Play className="size-3" />
                    </Button>
                  )}
                  {(level.audioUrl || level.audioAssetId) && (
                    <Button size="icon-sm" variant="ghost" className="size-6 shrink-0 text-destructive" title="移除层级音频"
                      onClick={() => removeLevelAudio(idx)}>
                      <Trash2 className="size-3" />
                    </Button>
                  )}
                  <Button size="icon-sm" variant="ghost" className="size-6 shrink-0" title="生成层级 TTS"
                    disabled={!level.en?.trim() || ttsGenerating === `level-${idx}`}
                    onClick={() => generateLevelAudio(idx)}>
                    {ttsGenerating === `level-${idx}` ? <Loader2 className="size-3 animate-spin" /> : <Volume2 className="size-3" />}
                  </Button>
                </div>
                <Input className="h-7 text-xs" value={level.zh}
                  onChange={e => updateLevel(idx, { zh: e.target.value })} placeholder="中文" />
                <div className="grid grid-cols-2 gap-1">
                  <Input className="h-6 text-xs" value={level.highlight ?? ''}
                    onChange={e => updateLevel(idx, { highlight: e.target.value })} placeholder="高亮" />
                  <Input className="h-6 text-xs" value={level.hint ?? ''}
                    onChange={e => updateLevel(idx, { hint: e.target.value })} placeholder="提示" />
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  )
}
