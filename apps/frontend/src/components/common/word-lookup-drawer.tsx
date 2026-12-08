import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowLeftRight, BookmarkPlus, Loader2, Volume2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { Drawer, DrawerContent, DrawerHeader, DrawerTitle, setRecordDetailOverlay } from '@/components/ui/drawer'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Skeleton } from '@/components/ui/skeleton'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { cn } from '@/lib/cn'
import { useIsMobile } from '@/hooks/use-mobile'
import { useCachedAudio } from '@/hooks/use-cached-audio'
import {
  dictionaryPhonetic,
  ensureExampleAudio,
  firstDictionaryZh,
  formatWordLookupMeaning,
  loadOfflineWordPack,
  lookupManagedDictionary,
  type OfflineWordPack,
} from '@/lib/dictionary-lookup'
import { enrichWord, type WordEnrichmentResult } from '@/lib/practice-ai-api'
import { learningContentRepository } from '@/lib/offline'
import type { DictionaryEntry, DictionaryPronunciation } from '@/features/admin/api-dictionary'
import { SaveToNotebookDrawer } from '@/features/expression/components/save-to-notebook-drawer'
import { MarkdownContent } from '@/features/system/components/markdown-content'
import { WordMeaningLines } from '@/features/learning/components/word-meaning-lines'
import { toast } from 'sonner'
import { showRequestError } from '@/lib/request-feedback'

function preferredAccent(
  entry: DictionaryEntry | null | undefined,
  type: 'us' | 'uk',
): DictionaryPronunciation | null {
  const list = Array.isArray(entry?.pronunciations) ? entry!.pronunciations : []
  const variants = list.filter((item) => item?.type === type)
  return variants.find((item) => item.isPreferred) ?? variants[0] ?? null
}

function LookupPhoneticPill({
  label,
  value,
  audioUrl,
  onPlay,
  isPlaying = false,
}: {
  label: string
  value: string
  audioUrl?: string | null
  onPlay: (url: string) => void
  isPlaying?: boolean
}) {
  const { t } = useTranslation()
  const canPlay = Boolean(audioUrl)

  if (!canPlay) {
    return (
      <span className="inline-flex h-8 items-center gap-1.5 rounded-md bg-muted px-2.5 font-ipa text-xs text-muted-foreground">
        <span className="font-sans text-[11px] font-semibold text-foreground/70">{label}</span>
        <span>{value}</span>
      </span>
    )
  }

  return (
    <button
      type="button"
      onClick={() => onPlay(audioUrl!)}
      aria-label={t('insight.pronunciation')}
      aria-pressed={isPlaying}
      className="inline-flex h-8 items-center gap-1.5 rounded-md bg-muted px-2.5 font-ipa text-xs text-muted-foreground transition-colors hover:text-foreground"
    >
      <span className="font-sans text-[11px] font-semibold text-foreground/70">{label}</span>
      <span>{value}</span>
      <Volume2
        className={cn('size-3.5 shrink-0', isPlaying ? 'animate-pulse text-primary' : 'text-muted-foreground')}
        aria-hidden="true"
      />
    </button>
  )
}

/** Align insight-style section headings in AI 讲解. */
function separateInsightSections(markdown: string) {
  return markdown
    .replace(/([^\n])\n?(?=\*\*[^*\n]+[：:]\*\*)/g, '$1\n\n')
    .replace(/\n{3,}/g, '\n\n')
}

const SNAP_SHORT = 0.32
const SNAP_TALL = 0.88
const SNAP_POINTS = [SNAP_SHORT, SNAP_TALL] as const

export function WordLookupDrawer({
  word,
  open,
  onOpenChange,
}: {
  word: string | null
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const { t } = useTranslation()
  const isMobile = useIsMobile()
  const [snap, setSnap] = useState<number | string | null>(SNAP_SHORT)
  const [entry, setEntry] = useState<DictionaryEntry | null | 'loading'>(null)
  const [pack, setPack] = useState<OfflineWordPack | null | 'loading'>('loading')
  const activeWord = (word ?? '').trim()
  const isTall = snap === SNAP_TALL

  useEffect(() => {
    if (!open) {
      setSnap(SNAP_SHORT)
      setEntry(null)
      setPack('loading')
      return
    }
    setSnap(SNAP_SHORT)
    if (!activeWord) {
      setEntry(null)
      setPack(null)
      return
    }
    let cancelled = false
    setEntry('loading')
    setPack('loading')
    // Offline pack first, then managed dictionary — same sources as search detail header.
    void loadOfflineWordPack(activeWord)
      .catch(() => null)
      .then(async (offline) => {
        if (cancelled) return
        setPack(offline)
        const managed = await lookupManagedDictionary(activeWord).catch(() => null)
        if (!cancelled) setEntry(managed)
      })
    return () => {
      cancelled = true
    }
  }, [activeWord, open])

  const resolvedEntry = entry === 'loading' ? null : entry
  const offline = pack && pack !== 'loading' ? pack : null
  const summaryLoading = pack === 'loading'
  // Same meaning formatter as search/detail header (POS-prefixed for 名/动 labels).
  const summaryGloss = formatWordLookupMeaning({
    packMeaning: offline?.meaning,
    entry: resolvedEntry,
  })
  const summaryPhoneticUs = offline?.phoneticUs
    || (resolvedEntry ? dictionaryPhonetic(resolvedEntry, 'us') : '')
  const summaryPhoneticUk = offline?.phoneticUk
    || (resolvedEntry ? dictionaryPhonetic(resolvedEntry, 'uk') : '')
  const summaryAudioUs = offline?.audioUsUrl || preferredAccent(resolvedEntry, 'us')?.audioUrl || null
  const summaryAudioUk = offline?.audioUkUrl || preferredAccent(resolvedEntry, 'uk')?.audioUrl || null

  // Desktop: full split layout immediately — no “view detail” gate
  if (!isMobile) {
    return (
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent
          overlayClassName="!z-[10001]"
          className="!z-[10002] flex h-[min(68vh,520px)] max-w-2xl flex-col gap-0 overflow-hidden p-0 sm:rounded-2xl"
        >
          <DialogTitle className="sr-only">{activeWord || t('insight.dictionary')}</DialogTitle>
          {activeWord ? (
            <WordLookupDetailPanel
              word={activeWord}
              entry={resolvedEntry}
              layout="split"
            />
          ) : null}
        </DialogContent>
      </Dialog>
    )
  }

  const summary = (
    <div className="flex flex-col pb-[calc(0.75rem+env(safe-area-inset-bottom,0px))]">
      <DrawerHeader className="sr-only">
        <DrawerTitle>{activeWord || t('insight.dictionary')}</DrawerTitle>
      </DrawerHeader>
      {summaryLoading ? (
        <div className="flex items-center gap-1.5 px-5 pt-3 text-xs text-muted-foreground">
          <Loader2 className="size-3.5 animate-spin" />
          {t('vnSettings.lookupLoading')}
        </div>
      ) : activeWord ? (
        <WordLookupWordHeader
          word={activeWord}
          entry={resolvedEntry}
          gloss={summaryGloss || undefined}
          phoneticUs={summaryPhoneticUs || undefined}
          phoneticUk={summaryPhoneticUk || undefined}
          audioUsUrl={summaryAudioUs}
          audioUkUrl={summaryAudioUk}
        />
      ) : null}
      {!summaryLoading && activeWord && !summaryGloss && !summaryPhoneticUs && !summaryPhoneticUk ? (
        <p className="px-5 pb-2 text-sm text-muted-foreground">{t('expressionLib.noMeaning')}</p>
      ) : null}
    </div>
  )

  const detail = activeWord ? (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden pb-[env(safe-area-inset-bottom,0px)]">
      <WordLookupDetailPanel
        word={activeWord}
        entry={resolvedEntry}
        layout="tabs"
      />
    </div>
  ) : null

  return (
    <Drawer
      open={open}
      onOpenChange={onOpenChange}
      snapPoints={[...SNAP_POINTS]}
      activeSnapPoint={snap}
      setActiveSnapPoint={setSnap}
      fadeFromIndex={0}
      shouldScaleBackground={false}
    >
      <DrawerContent
        showHandle={false}
        className={cn(
          'mx-auto flex h-full max-h-[97%] w-full max-w-[520px] flex-col overflow-hidden rounded-t-[28px] border-0 bg-background px-0 text-foreground drawer-surface',
          '!z-[10001]',
        )}
        overlayClassName="!z-[10001]"
      >
        <div className="mx-auto mt-2 h-1 w-10 shrink-0 rounded-full bg-foreground/20" />
        {!isTall ? summary : detail}
      </DrawerContent>
    </Drawer>
  )
}

/** Lookup/search header: word + meaning + phonetic pills (no insight icon/badge/close). */
export function WordLookupWordHeader({
  word,
  entry,
  phoneticUs: phoneticUsOverride,
  phoneticUk: phoneticUkOverride,
  audioUsUrl: audioUsOverride,
  audioUkUrl: audioUkOverride,
  gloss,
  compact = false,
  className,
}: {
  word: string
  entry: DictionaryEntry | null
  phoneticUs?: string
  phoneticUk?: string
  audioUsUrl?: string | null
  audioUkUrl?: string | null
  gloss?: string
  compact?: boolean
  className?: string
}) {
  const { t } = useTranslation()
  const { play: playCachedAudio, stop: stopAudio, isPlaying } = useCachedAudio()
  const [showUk, setShowUk] = useState(false)

  useEffect(() => {
    setShowUk(false)
    stopAudio()
  }, [entry, stopAudio, word])

  const usPron = preferredAccent(entry, 'us')
  const ukPron = preferredAccent(entry, 'uk')
  const phoneticUs = phoneticUsOverride?.trim() || usPron?.ipa?.trim() || dictionaryPhonetic(entry, 'us')
  const phoneticUk = phoneticUkOverride?.trim() || ukPron?.ipa?.trim() || dictionaryPhonetic(entry, 'uk')
  const audioUsUrl = audioUsOverride?.trim() || usPron?.audioUrl?.trim() || null
  const audioUkUrl = audioUkOverride?.trim() || ukPron?.audioUrl?.trim() || null
  const hasBothPhonetics = Boolean(phoneticUs && phoneticUk)
  const meaning = gloss?.trim() || firstDictionaryZh(entry) || ''

  const playAudio = useCallback(async (url?: string | null) => {
    if (!url) return
    await playCachedAudio(url, null, 'dictionary_pronunciation')
  }, [playCachedAudio])

  return (
    <div className={cn('shrink-0', compact ? 'px-1 pb-3 pt-1' : 'px-5 pb-4 pt-2 md:px-6', className)}>
      <div className="min-w-0">
        <h2 className={cn('break-words font-english font-bold leading-tight text-foreground', compact ? 'text-lg' : 'text-xl')}>
          {word}
        </h2>
        <WordMeaningLines meaning={meaning} />
        {(phoneticUs || phoneticUk) ? (
          <div className="mt-2 flex items-center gap-1.5">
            {hasBothPhonetics ? (
              <>
                <button
                  type="button"
                  onClick={() => {
                    stopAudio()
                    setShowUk((prev) => !prev)
                  }}
                  className="flex size-6 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                  aria-label={showUk ? t('insight.switchToUs') : t('insight.switchToUk')}
                >
                  <ArrowLeftRight className="size-3.5" />
                </button>
                <LookupPhoneticPill
                  label={showUk ? t('insight.accentUk') : t('insight.accentUs')}
                  value={showUk ? phoneticUk! : phoneticUs!}
                  audioUrl={showUk ? audioUkUrl : audioUsUrl}
                  onPlay={playAudio}
                  isPlaying={isPlaying}
                />
              </>
            ) : (
              <LookupPhoneticPill
                label={phoneticUs ? t('insight.accentUs') : t('insight.accentUk')}
                value={(phoneticUs || phoneticUk)!}
                audioUrl={phoneticUs ? audioUsUrl : audioUkUrl}
                onPlay={playAudio}
                isPlaying={isPlaying}
              />
            )}
          </div>
        ) : null}
      </div>
    </div>
  )
}

export function WordLookupDetailPanel({
  word,
  entry,
  layout,
}: {
  word: string
  entry: DictionaryEntry | null
  layout: 'tabs' | 'split'
}) {
  const { t } = useTranslation()
  const { play: playCachedAudio, activeUrl: playingUrl, stop: stopAudio } = useCachedAudio()
  const [activeTab, setActiveTab] = useState('description')
  const [pack, setPack] = useState<OfflineWordPack | null | 'loading'>('loading')
  const [enrichData, setEnrichData] = useState<WordEnrichmentResult | null | 'loading'>(null)
  const [liveEntry, setLiveEntry] = useState<DictionaryEntry | null>(entry)
  const [dictData, setDictData] = useState<DictionaryEntry | null | 'loading'>(entry)
  const [dictionaryRequested, setDictionaryRequested] = useState(layout === 'split')
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)
  const [saveDrawerOpen, setSaveDrawerOpen] = useState(false)
  const [exampleLoadingKey, setExampleLoadingKey] = useState<string | null>(null)
  const [playingExampleKey, setPlayingExampleKey] = useState<string | null>(null)

  useEffect(() => {
    setActiveTab('description')
    setPack('loading')
    setEnrichData(null)
    setLiveEntry(entry)
    setDictData(entry)
    setDictionaryRequested(layout === 'split')
    setSaveDrawerOpen(false)
    setExampleLoadingKey(null)
    setPlayingExampleKey(null)
    stopAudio()
    void learningContentRepository.isExpressionSaved('word', word).then(setSaved)
  }, [entry, layout, stopAudio, word])

  useEffect(() => {
    if (!playingUrl) {
      setPlayingExampleKey(null)
    }
  }, [playingUrl])

  useEffect(() => {
    if (!saveDrawerOpen) return
    setRecordDetailOverlay(true)
    return () => setRecordDetailOverlay(false)
  }, [saveDrawerOpen])

  // Offline pack / library first (stable getVocabulary — read only).
  useEffect(() => {
    let cancelled = false
    setPack('loading')
    void loadOfflineWordPack(word)
      .then((result) => {
        if (!cancelled) setPack(result)
      })
      .catch(() => {
        if (!cancelled) setPack(null)
      })
    return () => {
      cancelled = true
    }
  }, [word])

  // enrich only fills gaps after offline pack is known.
  useEffect(() => {
    if (pack === 'loading') return
    const offline = pack && pack !== 'loading' ? pack : null
    const needsEnrich = !offline?.description
      || offline.examples.length === 0
      || (!offline.meaning && !offline.phoneticUs && !offline.phoneticUk)
    if (!needsEnrich) {
      setEnrichData(null)
      return
    }
    let cancelled = false
    setEnrichData('loading')
    const summary = [offline?.meaning].filter(Boolean).join(' | ')
    void enrichWord(word, summary || undefined)
      .then((result) => {
        if (!cancelled) setEnrichData(result)
      })
      .catch(() => {
        if (!cancelled) setEnrichData(null)
      })
    return () => {
      cancelled = true
    }
  }, [pack, word])

  useEffect(() => {
    if (!dictionaryRequested) return
    if (dictData && dictData !== 'loading') return
    let cancelled = false
    setDictData('loading')
    void lookupManagedDictionary(word)
      .then((result) => {
        if (!cancelled) {
          setDictData(result)
          if (result) setLiveEntry(result)
        }
      })
      .catch(() => {
        if (!cancelled) setDictData(null)
      })
    return () => {
      cancelled = true
    }
  }, [dictData, dictionaryRequested, word])

  const offline = pack && pack !== 'loading' ? pack : null
  const enriched = enrichData !== 'loading' ? enrichData : null
  const descriptionText = offline?.description?.trim()
    || enriched?.description?.trim()
    || ''
  const gloss = formatWordLookupMeaning({
    packMeaning: offline?.meaning,
    entry: liveEntry,
    enrichTranslation: enriched?.chineseTranslation,
    enrichMeanings: enriched?.meanings,
  })
  const phoneticUs = offline?.phoneticUs
    || dictionaryPhonetic(liveEntry, 'us')
    || enriched?.phonetic?.trim()
    || ''
  const phoneticUk = offline?.phoneticUk || dictionaryPhonetic(liveEntry, 'uk')
  const audioUsUrl = offline?.audioUsUrl || preferredAccent(liveEntry, 'us')?.audioUrl || null
  const audioUkUrl = offline?.audioUkUrl || preferredAccent(liveEntry, 'uk')?.audioUrl || null
  const packExamples = offline?.examples ?? []
  const enrichExamples = (enriched?.examples ?? []).map((example) => ({
    en: example.en,
    zh: example.zh,
    note: example.note,
    audioUrl: null as string | null,
  }))
  const examples = packExamples.length ? packExamples : enrichExamples
  const resolvedDict = dictData !== 'loading' ? dictData : liveEntry
  const explanationLoading = pack === 'loading' || (enrichData === 'loading' && !descriptionText)
  const examplesLoading = pack === 'loading' || (enrichData === 'loading' && examples.length === 0)

  const changeTab = useCallback((value: string) => {
    setActiveTab(value)
    if (value === 'dictionary') setDictionaryRequested(true)
  }, [])

  const playExample = useCallback(async (exampleText: string, localAudioUrl?: string | null) => {
    const key = exampleText.trim().toLowerCase()
    if (!key || exampleLoadingKey) return
    setExampleLoadingKey(key)
    try {
      if (localAudioUrl?.trim()) {
        setPlayingExampleKey(key)
        await playCachedAudio(localAudioUrl, null, 'dictionary_example')
        return
      }
      const result = await ensureExampleAudio(word, exampleText, 'us')
      setLiveEntry(result.entry)
      setDictData(result.entry)
      setPlayingExampleKey(key)
      await playCachedAudio(result.audioUrl, null, 'dictionary_example')
    } catch (error) {
      setPlayingExampleKey(null)
      showRequestError(error, t('learning.audioUnavailable'))
    } finally {
      setExampleLoadingKey(null)
    }
  }, [exampleLoadingKey, playCachedAudio, t, word])

  const saveWordToNotebooks = async (notebookIds: string[]) => {
    setSaving(true)
    try {
      await learningContentRepository.saveExpressionEntryAndSync({
        kind: 'word',
        text: word,
        meaning: gloss || undefined,
        contentSnapshot: { word, meaning: gloss },
        sourceType: 'vocabulary',
        sourceId: `word:lookup:${word}`,
        notebookIds,
      })
      setSaved(true)
      toast.success(t('insight.savedToLibrary'))
    } finally {
      setSaving(false)
    }
  }

  const header = (
    <WordLookupWordHeader
      word={word}
      entry={liveEntry}
      phoneticUs={phoneticUs}
      phoneticUk={phoneticUk}
      audioUsUrl={audioUsUrl}
      audioUkUrl={audioUkUrl}
      gloss={gloss}
      className={layout === 'split' ? 'p-0' : undefined}
    />
  )

  const saveButton = (
    <Button
      type="button"
      onClick={() => setSaveDrawerOpen(true)}
      disabled={saving}
      variant={saved ? 'secondary' : 'default'}
      size="icon"
      className="size-8 shrink-0"
      aria-label={saved ? t('learning.alreadyAdded') : t('learning.addToLibrary')}
      title={saved ? t('learning.alreadyAdded') : t('learning.addToLibrary')}
    >
      {saving ? <Loader2 className="size-3.5 animate-spin" /> : <BookmarkPlus className="size-3.5" />}
    </Button>
  )

  const explanationBody = explanationLoading ? (
    <div className="space-y-2">
      <Skeleton className="h-16 w-full rounded-md" />
      <Skeleton className="h-24 w-full rounded-md" />
    </div>
  ) : descriptionText ? (
    <MarkdownContent
      content={separateInsightSections(descriptionText)}
      className="flex flex-col gap-6 [&_ol]:!mb-0 [&_p]:!mb-0 [&_ul]:!mb-0"
    />
  ) : enriched?.memoryTip ? (
    <p className="text-sm leading-6 text-muted-foreground">{enriched.memoryTip}</p>
  ) : enriched?.meanings?.length ? (
    <ul className="space-y-2">
      {enriched.meanings.map((meaning) => (
        <li key={`${meaning.partOfSpeech}-${meaning.chineseGloss}`} className="text-sm leading-6 text-muted-foreground">
          {meaning.partOfSpeech ? (
            <span className="mr-1.5 font-medium text-foreground/70">{meaning.partOfSpeech}</span>
          ) : null}
          {meaning.chineseGloss}
        </li>
      ))}
    </ul>
  ) : (
    <p className="text-sm text-muted-foreground">{t('insight.noExplanation')}</p>
  )

  const examplesBody = examplesLoading ? (
    <div className="space-y-2">
      {[1, 2].map((i) => <Skeleton key={i} className="h-20 w-full" />)}
    </div>
  ) : examples.length ? (
    examples.slice(0, 6).map((example, index) => {
      const exampleKey = example.en.trim().toLowerCase()
      const loading = exampleLoadingKey === exampleKey
      const playing = playingExampleKey === exampleKey
      return (
        <div key={`${example.en}-${index}`} className={cn('rounded-md p-3', playing ? 'bg-primary/10' : 'bg-muted/60')}>
          <div className="flex items-start gap-2">
            <p className="min-w-0 flex-1 font-english text-sm font-medium leading-relaxed text-foreground">{example.en}</p>
            <button
              type="button"
              onClick={() => void playExample(example.en, example.audioUrl)}
              disabled={loading || !example.en.trim()}
              className={cn(
                'mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full transition-colors hover:bg-background hover:text-foreground',
                playing ? 'bg-primary/15 text-primary' : 'text-muted-foreground',
              )}
              aria-label={t('insight.playExample')}
              aria-pressed={playing}
            >
              {loading ? <Loader2 className="size-3.5 animate-spin" /> : <Volume2 className="size-3.5" />}
            </button>
          </div>
          {example.zh ? <p className="mt-1 text-xs text-muted-foreground">{example.zh}</p> : null}
          {example.note ? <p className="mt-1 text-xs text-muted-foreground">{example.note}</p> : null}
        </div>
      )
    })
  ) : (
    <p className="rounded-md bg-muted p-4 text-sm text-muted-foreground">{t('insight.noExamples')}</p>
  )

  const dictionaryBody = dictData === 'loading' ? (
    <div className="space-y-2">
      {[1, 2, 3].map((i) => <Skeleton key={i} className="h-16 w-full" />)}
    </div>
  ) : resolvedDict?.senseClusters?.length ? (
    resolvedDict.senseClusters
      .slice()
      .sort((a, b) => a.rank - b.rank)
      .slice(0, 6)
      .map((cluster) => (
        <section key={cluster.id} className="space-y-2">
          <p className="text-xs font-semibold text-muted-foreground">
            {cluster.posBucket || t('insight.dictionary')}
          </p>
          {(cluster.senses ?? [])
            .filter((sense) => sense.frequency !== 'uncommon')
            .slice(0, 4)
            .map((sense, index) => (
              <div key={sense.id} className="rounded-md bg-muted/50 px-3 py-2">
                <p className="text-sm text-foreground">
                  <span className="mr-1.5 text-xs tabular-nums text-muted-foreground">{index + 1}.</span>
                  {sense.translations?.zh || sense.definition}
                </p>
                {sense.definition && sense.translations?.zh ? (
                  <p className="mt-1 font-english text-xs leading-5 text-muted-foreground">{sense.definition}</p>
                ) : null}
              </div>
            ))}
        </section>
      ))
  ) : (
    <p className="text-sm text-muted-foreground">{t('insight.noDictionary')}</p>
  )

  const saveDrawer = (
    <SaveToNotebookDrawer
      entry={{ kind: 'word', text: word }}
      onRemoved={() => {
        void learningContentRepository.isExpressionSaved('word', word).then(setSaved)
      }}
      open={saveDrawerOpen}
      onOpenChange={setSaveDrawerOpen}
      onSave={saveWordToNotebooks}
    />
  )

  if (layout === 'split') {
    return (
      <div className="flex h-full min-h-0 flex-col">
        <div className="flex shrink-0 items-start gap-3 border-b border-border/60 px-6 py-4 pr-14">
          <div className="min-w-0 flex-1">{header}</div>
          {saveButton}
        </div>
        <div className="grid min-h-0 flex-1 grid-cols-2">
          <section className="flex min-h-0 flex-col border-r border-border/60">
            <div className="shrink-0 px-6 pb-1 pt-4">
              <h3 className="text-xs font-semibold tracking-wide text-muted-foreground">
                {t('insight.explanation')}
              </h3>
            </div>
            <ScrollArea className="min-h-0 flex-1">
              <div className="space-y-3 px-6 pb-6 pt-2">{explanationBody}</div>
            </ScrollArea>
          </section>
          <section className="min-h-0">
            <ScrollArea className="h-full">
              <div className="space-y-6 px-6 py-4">
                <div className="space-y-3">
                  <h3 className="text-xs font-semibold tracking-wide text-muted-foreground">
                    {t('insight.examples')}
                  </h3>
                  <div className="space-y-3">{examplesBody}</div>
                </div>
                <div className="space-y-3">
                  <h3 className="text-xs font-semibold tracking-wide text-muted-foreground">
                    {t('insight.dictionary')}
                  </h3>
                  <div className="space-y-3">{dictionaryBody}</div>
                </div>
              </div>
            </ScrollArea>
          </section>
        </div>
        {saveDrawer}
      </div>
    )
  }

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden">
      {header}
      <Tabs value={activeTab} onValueChange={changeTab} className="flex min-h-0 flex-1 flex-col overflow-hidden">
        <div className="flex shrink-0 items-center gap-2 px-5 pt-3 md:px-6">
          <div className="scrollbar-hide min-w-0 flex-1 overflow-x-auto">
            <TabsList>
              <TabsTrigger value="description">{t('insight.explanation')}</TabsTrigger>
              <TabsTrigger value="examples">{t('insight.examples')}</TabsTrigger>
              <TabsTrigger value="dictionary">{t('insight.dictionary')}</TabsTrigger>
            </TabsList>
          </div>
          {saveButton}
        </div>

        {/* Native overflow so Vaul snap drawers don't steal vertical scroll from Radix ScrollArea. */}
        <div className="relative min-h-0 flex-1 overflow-hidden">
          <TabsContent
            value="description"
            className="absolute inset-0 mt-0 overflow-y-auto overscroll-contain px-5 pb-6 md:px-6 data-[state=inactive]:hidden"
          >
            <div className="py-4">{explanationBody}</div>
          </TabsContent>

          <TabsContent
            value="examples"
            className="absolute inset-0 mt-0 overflow-y-auto overscroll-contain px-5 pb-6 md:px-6 data-[state=inactive]:hidden"
          >
            <div className="space-y-3 py-4">{examplesBody}</div>
          </TabsContent>

          <TabsContent
            value="dictionary"
            className="absolute inset-0 mt-0 overflow-y-auto overscroll-contain px-5 pb-6 md:px-6 data-[state=inactive]:hidden"
          >
            <div className="space-y-3 py-4">{dictionaryBody}</div>
          </TabsContent>
        </div>
      </Tabs>
      {saveDrawer}
    </div>
  )
}
