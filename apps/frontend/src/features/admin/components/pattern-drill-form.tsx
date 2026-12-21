import { useState, useEffect, useRef } from 'react'
import { Plus, Trash2, Zap, Sparkles, Volume2, Play, Loader2, ImageIcon, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Label } from '@/components/ui/label'
import { Badge } from '@/components/ui/badge'
import { toast } from 'sonner'
import { cn } from '@/lib/cn'
import { synthesizeAdminAudio, playAudioUrl } from '@/lib/admin-tts-helpers'
import { createFileAssetReference, uploadFileToCosAndComplete } from '@/features/file-assets/api'
import { WarmupItemPreview } from './warmup-item-preview'

export interface PatternDrillItem {
  id: string
  type: 'pattern_drill'
  title: string
  pattern: string
  patternMeaning?: string
  direction?: 'zh_to_en' | 'en_to_zh'
  materialRef?: { kind: 'vocab' | 'chunk' | 'pattern'; id: string; lemma: string }
  items: Array<{ zh?: string; en?: string; answer: string; hint?: string; audioUrl?: string; audioAssetId?: string; imageUrl?: string }>
}

interface Props {
  value: PatternDrillItem
  onChange: (value: PatternDrillItem) => void
  onDelete: () => void
  patterns?: { id: string; pattern: string; meaning?: string }[]
  generationContext?: Record<string, unknown>
}

const computePatternDrillTitle = (item: { pattern: string }) => {
  if (!item.pattern) return ''
  return `${item.pattern} 句型操练`
}

export function PatternDrillForm({ value, onChange, onDelete, patterns = [], generationContext }: Props) {
  const [local, setLocal] = useState<PatternDrillItem>(value)
  const [ttsGenerating, setTtsGenerating] = useState<string | null>(null)
  const [imageUploading, setImageUploading] = useState<string | null>(null)
  const [aiBusy, setAiBusy] = useState<'generate' | 'hints' | 'polish' | null>(null)
  const fileInputRefs = useRef<(HTMLInputElement | null)[]>([])

  useEffect(() => { setLocal(value) }, [value])

  const commit = (patch: Partial<PatternDrillItem>) => {
    const next = { ...local, ...patch, title: computePatternDrillTitle({ ...local, ...patch }) } as PatternDrillItem
    setLocal(next)
    onChange(next)
  }

  const addItem = () => {
    commit({ items: [...local.items, { zh: '', answer: '', hint: '' }] })
  }

  const looksEnglish = (text?: string) => /[A-Za-z]/.test(text ?? '')

  const isLegacyEnToZhItem = (item: PatternDrillItem['items'][number]) => (
    local.direction === 'en_to_zh' && !item.en && looksEnglish(item.answer) && Boolean(item.zh)
  )

  const getPromptText = (item: PatternDrillItem['items'][number]) => {
    if (local.direction !== 'en_to_zh') return item.zh ?? item.en ?? ''
    if (item.en) return item.en
    if (isLegacyEnToZhItem(item)) return item.answer
    return item.zh ?? item.answer ?? ''
  }

  const getAnswerText = (item: PatternDrillItem['items'][number]) => {
    if (local.direction !== 'en_to_zh') return item.answer ?? ''
    if (item.en) return item.answer ?? item.zh ?? ''
    if (isLegacyEnToZhItem(item)) return item.zh ?? ''
    return item.answer ?? ''
  }

  const updatePromptText = (idx: number, val: string) => {
    const current = local.items[idx]
    if (local.direction !== 'en_to_zh') {
      updateItem(idx, 'zh', val)
      return
    }
    const next = [...local.items]
    next[idx] = isLegacyEnToZhItem(current)
      ? { ...current, en: val, answer: current.zh ?? '', zh: undefined }
      : { ...current, en: val }
    commit({ items: next })
  }

  const updateAnswerText = (idx: number, val: string) => {
    const current = local.items[idx]
    if (local.direction !== 'en_to_zh') {
      updateItem(idx, 'answer', val)
      return
    }
    const next = [...local.items]
    next[idx] = isLegacyEnToZhItem(current)
      ? { ...current, en: current.answer, answer: val, zh: undefined }
      : { ...current, answer: val }
    commit({ items: next })
  }

  const updateItem = (idx: number, field: 'zh' | 'en' | 'answer' | 'hint', val: string) => {
    const next = [...local.items]
    next[idx] = { ...next[idx], [field]: val }
    commit({ items: next })
  }

  const removeItem = (idx: number) => {
    commit({ items: local.items.filter((_, i) => i !== idx) })
  }

  const handleItemImageUpload = async (idx: number, file: File) => {
    if (!file.type.startsWith('image/')) return
    const key = `img-${idx}`
    setImageUploading(key)
    try {
      const asset = await uploadFileToCosAndComplete({ file, group: 'library' })
      const next = [...local.items]
      next[idx] = { ...next[idx], imageUrl: createFileAssetReference(asset.id) }
      commit({ items: next })
    } catch (err: any) {
      toast.error(err?.message || '图片上传失败')
    } finally {
      setImageUploading(null)
    }
  }

  const removeItemImage = (idx: number) => {
    const next = [...local.items]
    next[idx] = { ...next[idx], imageUrl: undefined }
    commit({ items: next })
  }

  const generateItemAudio = async (idx: number) => {
    const item = local.items[idx]
    const text = (local.direction === 'en_to_zh' ? getPromptText(item) : getAnswerText(item)).trim()
    if (!text) return
    const key = `item-${idx}`
    setTtsGenerating(key)
    try {
      const audio = await synthesizeAdminAudio(text, 'warmup_pattern_drill', `${local.id}-${idx}`)
      const next = [...local.items]
      next[idx] = { ...next[idx], audioUrl: audio.url, audioAssetId: audio.assetId }
      commit({ items: next })
      toast.success('题目音频已生成')
    } catch (err: any) {
      toast.error(err?.message || 'TTS 生成失败')
    } finally {
      setTtsGenerating(null)
    }
  }

  const removeItemAudio = (idx: number) => {
    const next = [...local.items]
    next[idx] = { ...next[idx], audioUrl: undefined, audioAssetId: undefined }
    commit({ items: next })
    toast.success('题目音频已移除')
  }

  const aiGenerate = async () => {
    if (!local.pattern) { toast.error('请先输入或选择句型'); return }
    setAiBusy('generate')
    try {
      const { post } = await import('@/lib/request')
      const res: any = await post('/practice-ai/generate-drills', {
        type: 'pattern_drill',
        keyword: local.pattern,
        meaning: local.patternMeaning || '',
        direction: local.direction ?? 'zh_to_en',
        count: 4,
        ...(generationContext ?? {}),
      })
      if (res?.items?.length) {
        const newItems: PatternDrillItem['items'] = res.items.map((it: any) => (
          (local.direction ?? 'zh_to_en') === 'en_to_zh'
            ? { en: it.en ?? it.zh, answer: it.answer, hint: it.hint ?? '' }
            : { zh: it.zh ?? '', answer: it.answer, hint: it.hint ?? '' }
        ))
        commit({ items: newItems })
        toast.success(`已生成 ${res.items.length} 道题目`)
      }
    } catch { toast.error('AI 生成失败') }
    finally { setAiBusy(null) }
  }

  const aiGenerateHints = async (items?: PatternDrillItem['items'], overridePattern?: string) => {
    const pattern = overridePattern || local.pattern
    const targetItems = items ?? local.items
    if (!pattern) { toast.error('请先输入句型模板'); return }
    if (!targetItems.length) return
    setAiBusy('hints')
    try {
      const { post } = await import('@/lib/request')
      const res: any = await post('/practice-ai/generate-drills', {
        type: 'pattern_drill',
        keyword: pattern,
        meaning: local.patternMeaning || '',
        direction: local.direction ?? 'zh_to_en',
        generateHints: true,
        itemCount: targetItems.length,
        items: targetItems.map((it) => (
          (local.direction ?? 'zh_to_en') === 'en_to_zh'
            ? { en: getPromptText(it), answer: getAnswerText(it) }
            : { zh: getPromptText(it), answer: getAnswerText(it) }
        )),
        ...(generationContext ?? {}),
      })
      if (res?.hints?.length) {
        const updated = targetItems.map((it, i) => {
          const nextHint = String(res.hints[i] ?? '').trim()
          const previous = String(it.hint ?? '').trim()
          return { ...it, hint: nextHint || (/[\u4e00-\u9fff]/.test(previous) ? '' : previous) }
        })
        commit({ items: updated })
        toast.success(`已为 ${res.hints.length} 道题生成提示`)
      } else {
        // 自动触发时不弹错误 toast，静默处理
        if (!items) toast.error('AI 未返回教学提示，请稍后重试')
      }
    } catch {
      if (!items) toast.error('AI 生成提示失败')
    }
    finally { setAiBusy(null) }
  }

  const aiPolish = async () => {
    if (!local.pattern) { toast.error('请先输入句型模板'); return }
    if (!local.items.length) { toast.error('请先添加题目'); return }
    setAiBusy('polish')
    try {
      const { post } = await import('@/lib/request')
      const res: any = await post('/practice-ai/generate-drills', {
        type: 'pattern_drill',
        keyword: local.pattern,
        meaning: local.patternMeaning || '',
        direction: local.direction ?? 'zh_to_en',
        polish: true,
        items: local.items.map((it) => (
          (local.direction ?? 'zh_to_en') === 'en_to_zh'
            ? { en: getPromptText(it), answer: getAnswerText(it) }
            : { zh: getPromptText(it), answer: getAnswerText(it) }
        )),
        ...(generationContext ?? {}),
      })
      if (res?.items?.length) {
        commit({ items: local.items.map((it, i) => (
          (local.direction ?? 'zh_to_en') === 'en_to_zh'
            ? { ...it, en: res.items[i]?.en ?? res.items[i]?.zh ?? getPromptText(it), answer: res.items[i]?.answer ?? getAnswerText(it), zh: undefined }
            : { ...it, zh: res.items[i]?.zh ?? res.items[i]?.en ?? it.zh, answer: res.items[i]?.answer ?? it.answer }
        )) })
        toast.success(`已润色 ${res.items.length} 道题目`)
      }
    } catch { toast.error('AI 润色失败') }
    finally { setAiBusy(null) }
  }

  return (
    <div className="flex min-w-0 flex-col gap-2.5">
      <div className="flex flex-wrap items-end gap-2">
        <div className="flex flex-col gap-1">
          <Label className="text-[11px]">方向</Label>
          <div className="flex gap-1">
            <Button size="sm" variant={local.direction !== 'en_to_zh' ? 'default' : 'outline'} className="h-6 px-2 text-[11px]" onClick={() => commit({ direction: 'zh_to_en' })}>中→英</Button>
            <Button size="sm" variant={local.direction === 'en_to_zh' ? 'default' : 'outline'} className="h-6 px-2 text-[11px]" onClick={() => commit({ direction: 'en_to_zh' })}>英→中</Button>
          </div>
        </div>
        <div className="flex min-w-[12rem] flex-1 flex-col gap-1">
          <Label className="text-[11px]">句型模板</Label>
          <Input className="h-7 font-mono text-xs" value={local.pattern} onChange={e => commit({ pattern: e.target.value })}
            placeholder="e.g. I'd like to [verb]..." />
        </div>
        <div className="flex min-w-[8rem] flex-1 flex-col gap-1">
          <Label className="text-[11px]">含义</Label>
          <Input className="h-7 text-xs" value={local.patternMeaning ?? ''} onChange={e => commit({ patternMeaning: e.target.value })} placeholder="中文含义" />
        </div>
      </div>
      {patterns.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {patterns.slice(0, 8).map(p => (
            <Badge key={p.id} variant="secondary" className={cn('max-w-[220px] cursor-pointer truncate font-mono text-[10px]', local.pattern === p.pattern && 'bg-primary text-primary-foreground')}
              onClick={() => commit({ pattern: p.pattern, patternMeaning: p.meaning })}>{p.pattern}</Badge>
          ))}
        </div>
      )}

      <div className="flex flex-col gap-1.5">
        <div className="flex items-center justify-between gap-2">
          <Label className="text-[11px]">题目 {local.items.length}</Label>
          <div className="flex gap-1">
            <Button size="sm" variant="outline" className="h-6 gap-1 px-2 text-[11px]" onClick={aiGenerate} disabled={aiBusy !== null}>
              {aiBusy === 'generate' ? <Loader2 className="size-3 animate-spin" /> : <Zap className="size-3" />}
              {aiBusy === 'generate' ? '生成中' : '生成'}
            </Button>
            <Button size="sm" variant="outline" className="h-6 gap-1 px-2 text-[11px]" onClick={() => aiGenerateHints()} disabled={aiBusy !== null}>
              {aiBusy === 'hints' ? <Loader2 className="size-3 animate-spin" /> : <Zap className="size-3" />}
              {aiBusy === 'hints' ? '提示中' : '提示'}
            </Button>
            <Button size="sm" variant="outline" className="h-6 gap-1 px-2 text-[11px]" onClick={aiPolish} disabled={!local.items.length || aiBusy !== null}>
              {aiBusy === 'polish' ? <Loader2 className="size-3 animate-spin" /> : <Sparkles className="size-3" />}
              {aiBusy === 'polish' ? '润色中' : '润色'}
            </Button>
            <Button size="sm" variant="outline" className="h-6 px-2 text-[11px]" onClick={addItem}><Plus className="size-3" />添加</Button>
          </div>
        </div>
        <div className="warmup-scroll min-w-0 overflow-x-auto pb-1">
          <div className="flex min-w-max gap-2">
            {local.items.map((item, idx) => (
              <div key={idx} className="w-[20rem] shrink-0 rounded-md border border-border/60 bg-muted/15 p-2.5">
                <div className="mb-1 flex items-center justify-between gap-2">
                  <span className="text-[10px] text-muted-foreground">题 {idx + 1}</span>
                  <Button variant="ghost" size="icon-sm" className="size-5 text-destructive" onClick={() => removeItem(idx)}>
                    <Trash2 className="size-3" />
                  </Button>
                </div>
                <div className="flex flex-col gap-1">
                  <Input className="h-7 text-xs" value={getPromptText(item)} onChange={e => updatePromptText(idx, e.target.value)}
                    placeholder={local.direction === 'en_to_zh' ? '英文原文...' : `用「${local.pattern || '句型'}」表达...`} />
                  <div className="flex gap-1">
                    <Input className="h-7 text-xs flex-1" value={getAnswerText(item)} onChange={e => updateAnswerText(idx, e.target.value)}
                      placeholder={local.direction === 'en_to_zh' ? '中文答案...' : '英文答案...'} />
                    {(item.audioUrl || item.audioAssetId) && (
                      <Button size="icon-sm" variant="ghost" className="size-7 shrink-0" title="试听题目音频"
                        onClick={() => playAudioUrl(item.audioUrl, item.audioAssetId)}>
                        <Play className="size-3" />
                      </Button>
                    )}
                    {(item.audioUrl || item.audioAssetId) && (
                      <Button size="icon-sm" variant="ghost" className="size-7 shrink-0 text-destructive" title="移除题目音频"
                        onClick={() => removeItemAudio(idx)}>
                        <X className="size-3" />
                      </Button>
                    )}
                    <Button size="icon-sm" variant="ghost" className="size-7 shrink-0" title="生成题目 TTS"
                      disabled={!(local.direction === 'en_to_zh' ? getPromptText(item) : getAnswerText(item)).trim() || ttsGenerating === `item-${idx}`}
                      onClick={() => generateItemAudio(idx)}>
                      {ttsGenerating === `item-${idx}` ? <Loader2 className="size-3 animate-spin" /> : <Volume2 className="size-3" />}
                    </Button>
                    <input
                      ref={(el) => { fileInputRefs.current[idx] = el }}
                      type="file"
                      accept="image/*"
                      className="hidden"
                      onChange={(e) => { const f = e.target.files?.[0]; if (f) handleItemImageUpload(idx, f); e.target.value = '' }}
                    />
                    {item.imageUrl ? (
                      <div className="relative shrink-0">
                        <img src={item.imageUrl} alt="题目配图" className="size-7 rounded object-cover" />
                        <button
                          type="button"
                          onClick={() => removeItemImage(idx)}
                          className="absolute -right-1 -top-1 flex size-3.5 items-center justify-center rounded-full bg-destructive text-destructive-foreground"
                        >
                          <X className="size-2" />
                        </button>
                      </div>
                    ) : (
                      <Button size="icon-sm" variant="ghost" className="size-7 shrink-0" title="上传题目配图"
                        disabled={imageUploading === `img-${idx}`}
                        onClick={() => fileInputRefs.current[idx]?.click()}>
                        {imageUploading === `img-${idx}` ? <Loader2 className="size-3 animate-spin" /> : <ImageIcon className="size-3" />}
                      </Button>
                    )}
                  </div>
                  <Input className="h-7 text-xs text-muted-foreground" value={item.hint ?? ''} onChange={e => updateItem(idx, 'hint', e.target.value)}
                    placeholder="yesterday; at home" />
                  <WarmupItemPreview
                    type="pattern_drill"
                    displayText={local.pattern}
                    displayMeaning={local.patternMeaning}
                    promptZh={getPromptText(item)}
                    answer={getAnswerText(item)}
                    hint={item.hint}
                    imageUrl={item.imageUrl}
                    direction={local.direction}
                  />
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  )
}
