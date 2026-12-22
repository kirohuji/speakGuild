import { useEffect, useId, useState } from 'react'
import { Loader2, Sparkles } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Textarea } from '@/components/ui/textarea'
import { cn } from '@/lib/cn'

export type ExperienceAiSupportField = {
  id: string
  label: string
  defaultChecked: boolean
}

export type ExperienceAiInstructionOptions = {
  instruction: string
  fields: string[]
}

export function ExperienceAiInstructionPopover({
  disabled,
  generating,
  title = 'AI 补全',
  description,
  placeholder = '例如：参考译文更口语一点；见解重点讲时态和搭配。',
  buttonClassName,
  buttonTitle,
  fields,
  onGenerate,
}: {
  disabled?: boolean
  generating?: boolean
  title?: string
  description: string
  placeholder?: string
  buttonClassName?: string
  buttonTitle?: string
  fields: ExperienceAiSupportField[]
  onGenerate: (options: ExperienceAiInstructionOptions) => Promise<void> | void
}) {
  const instructionId = useId()
  const [open, setOpen] = useState(false)
  const [instruction, setInstruction] = useState('')
  const [selected, setSelected] = useState<string[]>(() => fields.filter((item) => item.defaultChecked).map((item) => item.id))

  useEffect(() => {
    if (!open) return
    setSelected(fields.filter((item) => item.defaultChecked).map((item) => item.id))
  }, [open])

  const toggleField = (id: string, checked: boolean) => {
    setSelected((current) => {
      if (checked) return current.includes(id) ? current : [...current, id]
      return current.filter((item) => item !== id)
    })
  }

  const generate = async () => {
    if (disabled || generating || !selected.length) return
    setOpen(false)
    await onGenerate({ instruction: instruction.trim(), fields: selected })
  }

  return (
    <Popover open={open} onOpenChange={(next) => { if (!generating) setOpen(next) }}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          size="sm"
          variant="outline"
          className={cn('h-8 gap-1.5', buttonClassName)}
          disabled={disabled || generating}
          title={buttonTitle}
        >
          {generating ? <Loader2 className="size-3.5 animate-spin" /> : <Sparkles className="size-3.5 text-primary" />}
          {generating ? '正在补全' : 'AI 补全'}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-[min(26rem,calc(100vw-2rem))] p-4">
        <div className="flex max-h-[min(32rem,calc(100vh-6rem))] flex-col gap-3 overflow-y-auto">
          <div>
            <p className="text-sm font-semibold">{title}</p>
            <p className="mt-1 text-xs leading-5 text-muted-foreground">{description}</p>
          </div>
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between gap-2">
              <Label className="text-xs text-muted-foreground">生成内容</Label>
              <button
                type="button"
                className="text-[11px] text-muted-foreground hover:text-foreground"
                onClick={() => setSelected(selected.length === fields.length ? [] : fields.map((item) => item.id))}
              >
                {selected.length === fields.length ? '全不选' : '全选'}
              </button>
            </div>
            <div className="flex flex-col gap-1.5 rounded-md border border-border/70 p-2.5">
              {fields.map((item) => (
                <label key={item.id} className="flex cursor-pointer items-center gap-2 text-xs">
                  <input
                    type="checkbox"
                    className="size-3.5 accent-primary"
                    checked={selected.includes(item.id)}
                    onChange={(event) => toggleField(item.id, event.target.checked)}
                  />
                  {item.label}
                </label>
              ))}
            </div>
            {!selected.length ? <p className="text-[11px] text-destructive">至少勾选一项后再补全。</p> : null}
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={instructionId} className="text-xs text-muted-foreground">额外说明（选填）</Label>
            <Textarea
              id={instructionId}
              value={instruction}
              onChange={(event) => setInstruction(event.target.value)}
              className="min-h-24 resize-y text-sm"
              maxLength={2000}
              placeholder={placeholder}
            />
          </div>
          <Button type="button" size="sm" className="w-full" disabled={disabled || generating || !selected.length} onClick={() => void generate()}>
            {generating ? <Loader2 className="mr-1.5 size-3.5 animate-spin" /> : <Sparkles className="mr-1.5 size-3.5" />}
            {generating ? '正在补全' : '开始补全'}
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  )
}
