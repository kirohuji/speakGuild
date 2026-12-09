import type { ReactNode } from 'react'
import { Infinity } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { cn } from '@/lib/cn'

/** 逐句/精听循环次数：1 / 2 / 3 / 无限 */
export type LoopMode = '1' | '2' | '3' | 'infinite'

/** 字幕显示模式：原文 / 译文 / 双语 / 不显示 */
export type DisplayMode = 'original' | 'translation' | 'bilingual' | 'none'

const defaultGapOptions = [0, 2, 4, 8] as const

const loopOptions: Array<{ value: LoopMode; labelKey: string }> = [
  { value: '1', labelKey: 'audio.loopTimes1' },
  { value: '2', labelKey: 'audio.loopTimes2' },
  { value: '3', labelKey: 'audio.loopTimes3' },
  { value: 'infinite', labelKey: 'audio.loopInfinite' },
]

const displayModeOptions: Array<{ value: DisplayMode; labelKey: string }> = [
  { value: 'original', labelKey: 'audio.displayOriginal' },
  { value: 'translation', labelKey: 'audio.displayTranslation' },
  { value: 'bilingual', labelKey: 'audio.displayBilingual' },
  { value: 'none', labelKey: 'audio.displayNone' },
]

function formatGapSeconds(seconds: number) {
  return Number.isInteger(seconds) ? String(seconds) : seconds.toFixed(1)
}

/**
 * 逐句播放设置弹窗（句间间隔 + 循环次数 + 可选自动下一句 / 字幕）。
 *
 * 由剧本播放器（跟读剧场）抽出的公共组件，听力精听页等逐句播放场景复用。
 */
export function MixedPlaybackSettingsDialog({
  open,
  onOpenChange,
  gapSeconds,
  onGapSecondsChange,
  gapOptions = defaultGapOptions,
  loopMode,
  onLoopModeChange,
  autoNextSentence,
  onAutoNextSentenceChange,
  displayMode,
  onDisplayModeChange,
  showCurrentTranslation,
  onShowCurrentTranslationChange,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Optional — omit to hide gap section. */
  gapSeconds?: number
  onGapSecondsChange?: (value: number) => void
  /** Gap choices in seconds. Default: 0 / 2 / 4 / 8. */
  gapOptions?: readonly number[]
  loopMode: LoopMode
  onLoopModeChange: (value: LoopMode) => void
  /** 可选：播完当前句循环后是否自动下一句（无限循环时置灰） */
  autoNextSentence?: boolean
  onAutoNextSentenceChange?: (value: boolean) => void
  /** 可选：字幕显示模式（原文/译文/双语/不显示） */
  displayMode?: DisplayMode
  onDisplayModeChange?: (value: DisplayMode) => void
  /** 可选：原文模式下，当前播放/选择句下方是否显示译文 */
  showCurrentTranslation?: boolean
  onShowCurrentTranslationChange?: (checked: boolean) => void
}) {
  const { t } = useTranslation()
  const showGapSection = gapSeconds !== undefined && onGapSecondsChange
  const showAutoNextSection = autoNextSentence !== undefined && onAutoNextSentenceChange
  const showDisplaySection = displayMode !== undefined && onDisplayModeChange
  const autoNextDisabled = loopMode === 'infinite'
  const gapColumns = Math.min(4, Math.max(2, gapOptions.length))

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        // Above practice shells (writing/listening Dialog uses !z-[10000]).
        overlayClassName="!z-[10001]"
        className="!z-[10001] w-[90vw] max-w-sm gap-0 overflow-hidden rounded-2xl border-0 p-0"
      >
        <DialogHeader className="px-4 pb-4 pt-4 text-left">
          <DialogTitle className="text-sm font-semibold">{t('audio.playbackSettings')}</DialogTitle>
        </DialogHeader>

        <div className="flex flex-col gap-3.5 px-4 pb-4 pt-1">
          {showGapSection ? (
            <SettingsSection
              title={t('audio.gapBetween')}
              meta={t('audio.secondsValue', { seconds: formatGapSeconds(gapSeconds) })}
            >
              <ToggleGroup
                type="single"
                value={String(gapSeconds)}
                onValueChange={(value) => {
                  if (!value) return
                  onGapSecondsChange(Number(value))
                }}
                className="grid w-full gap-0.5 rounded-md bg-muted/70 p-0.5"
                style={{ gridTemplateColumns: `repeat(${gapColumns}, minmax(0, 1fr))` }}
              >
                {gapOptions.map((option) => (
                  <ToggleGroupItem
                    key={option}
                    value={String(option)}
                    aria-label={t('audio.secondsValue', { seconds: formatGapSeconds(option) })}
                    className={segmentItemClassName}
                  >
                    {formatGapSeconds(option)}s
                  </ToggleGroupItem>
                ))}
              </ToggleGroup>
            </SettingsSection>
          ) : null}

          <SettingsSection title={t('audio.loopCount')}>
            <ToggleGroup
              type="single"
              value={loopMode}
              onValueChange={(value) => {
                if (!value) return
                onLoopModeChange(value as LoopMode)
              }}
              className="grid w-full grid-cols-4 gap-0.5 rounded-md bg-muted/70 p-0.5"
            >
              {loopOptions.map((option) => (
                <ToggleGroupItem
                  key={option.value}
                  value={option.value}
                  className={segmentItemClassName}
                >
                  {option.value === 'infinite' ? <Infinity /> : null}
                  {t(option.labelKey)}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
          </SettingsSection>

          {showAutoNextSection ? (
            <div
              className={cn(
                'flex items-center justify-between gap-3 rounded-md bg-muted/40 px-3 py-2',
                autoNextDisabled && 'opacity-50',
              )}
            >
              <Label
                htmlFor="auto-next-sentence"
                className={cn(
                  'text-xs font-medium text-foreground',
                  autoNextDisabled ? 'cursor-not-allowed' : 'cursor-pointer',
                )}
              >
                {t('audio.autoNextSentence')}
              </Label>
              <Switch
                id="auto-next-sentence"
                checked={autoNextDisabled ? false : autoNextSentence}
                disabled={autoNextDisabled}
                onCheckedChange={onAutoNextSentenceChange}
              />
            </div>
          ) : null}

          {showDisplaySection && (
            <SettingsSection title={t('audio.displayMode')}>
              <ToggleGroup
                type="single"
                value={displayMode}
                onValueChange={(value) => {
                  if (!value) return
                  onDisplayModeChange(value as DisplayMode)
                }}
                className="grid w-full grid-cols-4 gap-0.5 rounded-md bg-muted/70 p-0.5"
              >
                {displayModeOptions.map((option) => (
                  <ToggleGroupItem
                    key={option.value}
                    value={option.value}
                    className={segmentItemClassName}
                  >
                    {t(option.labelKey)}
                  </ToggleGroupItem>
                ))}
              </ToggleGroup>

              {displayMode === 'original' && showCurrentTranslation !== undefined && onShowCurrentTranslationChange ? (
                <div className="flex items-center justify-between gap-3 rounded-md bg-muted/40 px-3 py-2">
                  <Label htmlFor="show-current-translation" className="cursor-pointer text-xs font-medium text-foreground">
                    {t('audio.showCurrentTranslation')}
                  </Label>
                  <Switch
                    id="show-current-translation"
                    checked={showCurrentTranslation}
                    onCheckedChange={onShowCurrentTranslationChange}
                  />
                </div>
              ) : null}
            </SettingsSection>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}

const segmentItemClassName = cn(
  'h-9 min-w-0 flex-1 touch-manipulation rounded-md border-0 bg-transparent px-1 text-[11px] font-medium text-muted-foreground shadow-none',
  'hover:bg-transparent hover:text-foreground',
  'data-[state=on]:bg-background data-[state=on]:text-foreground data-[state=on]:shadow-sm',
)

function SettingsSection({
  title,
  meta,
  children,
}: {
  title: string
  meta?: string
  children: ReactNode
}) {
  return (
    <section className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between gap-3">
        <p className="truncate text-[11px] font-medium text-muted-foreground">{title}</p>
        {meta ? <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground">{meta}</span> : null}
      </div>
      {children}
    </section>
  )
}
