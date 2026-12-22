import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { BookOpen, Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Textarea } from '@/components/ui/textarea'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { cn } from '@/lib/cn'
import type { TeachingDocumentKind, TeachingDocumentLength } from '../api-content-experiences'

export type TeachingDocumentGenerateOptions = {
  length: TeachingDocumentLength
  instruction: string
  sections: string[]
}

const LENGTH_OPTIONS: Array<{ value: TeachingDocumentLength; label: string; hint: string }> = [
  { value: 'brief', label: '精简', hint: '只讲本题最必要的表达和易错点，适合单句或短材料。' },
  { value: 'standard', label: '适中', hint: '覆盖主要搭配、句型和常见错误，篇幅按材料需要展开。' },
  { value: 'full', label: '完整', hint: '按完整讲义展开，适合篇章、长阅读或需要更多迁移例句时。' },
]

const SECTION_OPTIONS: Record<TeachingDocumentKind, Array<{ id: string; label: string }>> = {
  translation: [
    { id: 'expressions', label: '核心表达与搭配' },
    { id: 'grammar', label: '关键句型与语法' },
    { id: 'errors', label: '常见表达错误' },
  ],
  writing: [
    { id: 'framework', label: '写作框架' },
    { id: 'expressions', label: '核心表达与搭配' },
    { id: 'patterns', label: '关键句型与语言选择' },
    { id: 'sample', label: '示范写作与语言拆解' },
  ],
  reading: [
    { id: 'overview', label: '文章概述' },
    { id: 'sentences', label: '文章结构与关键句解析' },
    { id: 'vocabulary', label: '核心词汇与表达' },
  ],
  listening: [
    { id: 'overview', label: '听力概述' },
    { id: 'sentences', label: '逐句精听与表达解析' },
    { id: 'vocabulary', label: '核心词汇与表达' },
  ],
  dialogue: [
    { id: 'chapters', label: '知识章节' },
    { id: 'cases', label: '综合 Case' },
    { id: 'summary', label: '核心表达总结' },
    { id: 'insights', label: '重要使用见解' },
  ],
}

export function TeachingDocumentGeneratePopover({
  kind,
  disabled,
  generating,
  defaultLength = 'standard',
  buttonClassName,
  title,
  trigger,
  onGenerate,
}: {
  kind: TeachingDocumentKind
  disabled?: boolean
  generating?: boolean
  defaultLength?: TeachingDocumentLength
  buttonClassName?: string
  title?: string
  trigger?: ReactNode
  onGenerate: (options: TeachingDocumentGenerateOptions) => Promise<void> | void
}) {
  const sectionOptions = SECTION_OPTIONS[kind]
  const defaultSections = useMemo(() => sectionOptions.map((item) => item.id), [sectionOptions])
  const [open, setOpen] = useState(false)
  const [length, setLength] = useState<TeachingDocumentLength>(defaultLength)
  const [instruction, setInstruction] = useState('')
  const [sections, setSections] = useState<string[]>(defaultSections)
  const selected = LENGTH_OPTIONS.find((item) => item.value === length) ?? LENGTH_OPTIONS[1]

  useEffect(() => {
    setLength(defaultLength)
  }, [defaultLength])

  useEffect(() => {
    setSections(defaultSections)
  }, [defaultSections])

  const toggleSection = (id: string, checked: boolean) => {
    setSections((current) => {
      if (checked) return current.includes(id) ? current : [...current, id]
      return current.filter((item) => item !== id)
    })
  }

  const generate = async () => {
    if (disabled || generating || !sections.length) return
    setOpen(false)
    await onGenerate({ length, instruction: instruction.trim(), sections })
  }

  return (
    <Popover open={open} onOpenChange={(next) => { if (!generating) setOpen(next) }}>
      <PopoverTrigger asChild>
        {trigger ?? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            className={cn('h-8 gap-1.5', buttonClassName)}
            disabled={disabled || generating}
            title={title}
          >
            {generating ? <Loader2 className="size-3.5 animate-spin" /> : <BookOpen className="size-3.5 text-primary" />}
            {generating ? '正在生成' : '教学文档'}
          </Button>
        )}
      </PopoverTrigger>
      <PopoverContent align="end" className="w-[min(26rem,calc(100vw-2rem))] p-4">
        <div className="flex max-h-[min(36rem,calc(100vh-6rem))] flex-col gap-3 overflow-y-auto">
          <div>
            <p className="text-sm font-semibold">生成教学文档</p>
            <p className="mt-1 text-xs leading-5 text-muted-foreground">先选篇幅和要生成的章节，再补充这次想强调或省略的内容。生成后到「教学文档」Tab 查看。</p>
          </div>
          <div className="flex flex-col gap-1.5">
            <Label className="text-xs text-muted-foreground">篇幅</Label>
            <ToggleGroup
              type="single"
              size="sm"
              variant="outline"
              value={length}
              onValueChange={(value) => { if (value) setLength(value as TeachingDocumentLength) }}
              className="w-full justify-stretch"
            >
              {LENGTH_OPTIONS.map((item) => (
                <ToggleGroupItem key={item.value} value={item.value} className="flex-1 px-2 text-xs">
                  {item.label}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
            <p className="text-[11px] leading-4 text-muted-foreground">{selected.hint}</p>
          </div>
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between gap-2">
              <Label className="text-xs text-muted-foreground">生成章节</Label>
              <button
                type="button"
                className="text-[11px] text-muted-foreground hover:text-foreground"
                onClick={() => setSections(sections.length === sectionOptions.length ? [] : defaultSections)}
              >
                {sections.length === sectionOptions.length ? '全不选' : '全选'}
              </button>
            </div>
            <div className="flex flex-col gap-1.5 rounded-md border border-border/70 p-2.5">
              {sectionOptions.map((item) => (
                <label key={item.id} className="flex cursor-pointer items-center gap-2 text-xs">
                  <input
                    type="checkbox"
                    className="size-3.5 accent-primary"
                    checked={sections.includes(item.id)}
                    onChange={(event) => toggleSection(item.id, event.target.checked)}
                  />
                  {item.label}
                </label>
              ))}
            </div>
            {!sections.length ? <p className="text-[11px] text-destructive">至少勾选一个章节后再生成。</p> : null}
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`teaching-doc-instruction-${kind}`} className="text-xs text-muted-foreground">额外要求（选填）</Label>
            <Textarea
              id={`teaching-doc-instruction-${kind}`}
              value={instruction}
              onChange={(event) => setInstruction(event.target.value)}
              className="min-h-24 resize-y text-sm"
              maxLength={2000}
              placeholder="例如：只讲这一句的时态和搭配，不要展开近义辨析。"
            />
          </div>
          <Button type="button" size="sm" className="w-full" disabled={disabled || generating || !sections.length} onClick={() => void generate()}>
            {generating ? <Loader2 className="mr-1.5 size-3.5 animate-spin" /> : <BookOpen className="mr-1.5 size-3.5" />}
            {generating ? '正在生成' : '开始生成'}
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  )
}
