import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { BookmarkPlus, ExternalLink, Loader2, Volume2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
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
  ensurePronunciationAudio,
  firstDictionaryZh,
  lookupManagedDictionary,
} from '@/lib/dictionary-lookup'
import { enrichWord, type WordEnrichmentResult } from '@/lib/practice-ai-api'
import { learningContentRepository } from '@/lib/offline'
import type { DictionaryEntry } from '@/features/admin/api-dictionary'
import { SaveToNotebookDrawer } from '@/features/expression/components/save-to-notebook-drawer'
import { MarkdownContent } from '@/features/system/components/markdown-content'
import { toast } from 'sonner'
import { showRequestError } from '@/lib/request-feedback'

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
  const [desktopExpanded, setDesktopExpanded] = useState(false)
  const [entry, setEntry] = useState<DictionaryEntry | null | 'loading'>(null)
  const activeWord = (word ?? '').trim()
  const isTall = isMobile ? snap === SNAP_TALL : desktopExpanded

  useEffect(() => {
    if (!open) {
      setSnap(SNAP_SHORT)
      setDesktopExpanded(false)
      setEntry(null)
      return
    }
    setSnap(SNAP_SHORT)
    setDesktopExpanded(false)
    if (!activeWord) {
      setEntry(null)
      return
    }
    let cancelled = false
    setEntry('loading')
    void lookupManagedDictionary(activeWord).then((result) => {
      if (!cancelled) setEntry(result)
    })
    return () => {
      cancelled = true
    }
  }, [activeWord, open])

  const zh = entry !== 'loading' ? firstDictionaryZh(entry) : ''
  const expandDetail = () => {
    if (isMobile) setSnap(SNAP_TALL)
    else setDesktopExpanded(true)
  }

  const summary = (
    <div className={cn('flex min-h-0 flex-1 flex-col', isMobile ? 'px-5 pb-[calc(0.75rem+env(safe-area-inset-bottom,0px))] pt-3' : 'px-5 pb-5 pt-1')}>
      {isMobile ? (
        <DrawerHeader className="space-y-1 p-0 text-left">
          <DrawerTitle className="font-english text-lg font-semibold tracking-normal text-foreground">
            {activeWord || '—'}
          </DrawerTitle>
        </DrawerHeader>
      ) : null}
      <div className="mt-2 min-h-0 flex-1">
        {entry === 'loading' ? (
          <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <Loader2 className="size-3.5 animate-spin" />
            {t('vnSettings.lookupLoading')}
          </div>
        ) : zh ? (
          <p className="text-sm leading-relaxed text-muted-foreground">{zh}</p>
        ) : (
          <p className="text-sm text-muted-foreground">{t('expressionLib.noMeaning')}</p>
        )}
      </div>
      <Button
        type="button"
        variant="secondary"
        className="mt-3 h-10 w-full border-0 shadow-none"
        onClick={expandDetail}
        disabled={!activeWord}
      >
        <ExternalLink data-icon="inline-start" />
        {t('expressionLib.viewDetail')}
      </Button>
    </div>
  )

  const detail = activeWord ? (
    <div className={cn('flex min-h-0 flex-1 flex-col', isMobile && 'pb-[env(safe-area-inset-bottom,0px)]')}>
      <WordLookupDetailPanel word={activeWord} entry={entry === 'loading' ? null : entry} />
    </div>
  ) : null

  if (!isMobile) {
    return (
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent
          overlayClassName="!z-[10001]"
          className={cn(
            '!z-[10002] flex flex-col gap-0 overflow-hidden p-0 sm:rounded-2xl',
            desktopExpanded
              ? 'h-[min(86vh,720px)] max-w-lg'
              : 'max-w-sm',
          )}
        >
          {!desktopExpanded ? (
            <>
              <DialogHeader className="shrink-0 space-y-1 px-5 pb-0 pt-5 text-left">
                <DialogTitle className="font-english text-lg font-semibold tracking-normal">
                  {activeWord || '—'}
                </DialogTitle>
              </DialogHeader>
              {summary}
            </>
          ) : (
            detail
          )}
        </DialogContent>
      </Dialog>
    )
  }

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
          'mx-auto flex h-full w-full max-w-[520px] flex-col overflow-hidden rounded-t-[28px] border-0 bg-background px-0 text-foreground drawer-surface',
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

function WordLookupDetailPanel({
  word,
  entry,
}: {
  word: string
  entry: DictionaryEntry | null
}) {
  const { t } = useTranslation()
  const { play: playCachedAudio, activeUrl: playingUrl, stop: stopAudio } = useCachedAudio()
  const [activeTab, setActiveTab] = useState('description')
  const [enrichData, setEnrichData] = useState<WordEnrichmentResult | null | 'loading'>(null)
  const [liveEntry, setLiveEntry] = useState<DictionaryEntry | null>(entry)
  const [dictData, setDictData] = useState<DictionaryEntry | null | 'loading'>(entry)
  const [dictionaryRequested, setDictionaryRequested] = useState(false)
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)
  const [saveDrawerOpen, setSaveDrawerOpen] = useState(false)
  const [pronouncing, setPronouncing] = useState(false)
  const [exampleLoadingKey, setExampleLoadingKey] = useState<string | null>(null)
  const [playingExampleKey, setPlayingExampleKey] = useState<string | null>(null)
  const [playingPronunciation, setPlayingPronunciation] = useState(false)

  useEffect(() => {
    setActiveTab('description')
    setEnrichData(null)
    setLiveEntry(entry)
    setDictData(entry)
    setDictionaryRequested(false)
    setSaveDrawerOpen(false)
    setPronouncing(false)
    setExampleLoadingKey(null)
    setPlayingExampleKey(null)
    setPlayingPronunciation(false)
    stopAudio()
    void learningContentRepository.isExpressionSaved('word', word).then(setSaved)
  }, [entry, stopAudio, word])

  useEffect(() => {
    if (!playingUrl) {
      setPlayingExampleKey(null)
      setPlayingPronunciation(false)
    }
  }, [playingUrl])

  useEffect(() => {
    if (!saveDrawerOpen) return
    setRecordDetailOverlay(true)
    return () => setRecordDetailOverlay(false)
  }, [saveDrawerOpen])

  // 讲解 / 例句：语料 AI 学习卡（词典仅作证据）；音标 / 词典 tab：managed dictionary
  useEffect(() => {
    let cancelled = false
    setEnrichData('loading')
    void enrichWord(word)
      .then((result) => {
        if (!cancelled) setEnrichData(result)
      })
      .catch(() => {
        if (!cancelled) setEnrichData(null)
      })
    return () => {
      cancelled = true
    }
  }, [word])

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

  const enriched = enrichData !== 'loading' ? enrichData : null
  const descriptionText = enriched?.description?.trim() || ''
  const gloss = (enriched?.chineseTranslation?.trim() ?? '')
    || firstDictionaryZh(liveEntry)
    || enriched?.meanings?.[0]?.chineseGloss
    || ''
  const managedPhonetic = dictionaryPhonetic(liveEntry, 'us')
  const phonetic = managedPhonetic || enriched?.phonetic?.trim() || ''
  const canPlayPronunciation = Boolean(managedPhonetic)
  const examples = enriched?.examples ?? []
  const resolvedDict = dictData !== 'loading' ? dictData : liveEntry
  const explanationLoading = enrichData === 'loading'
  const examplesLoading = enrichData === 'loading'

  const changeTab = useCallback((value: string) => {
    setActiveTab(value)
    if (value === 'dictionary') setDictionaryRequested(true)
  }, [])

  const playPronunciation = useCallback(async () => {
    if (!canPlayPronunciation || pronouncing) return
    setPronouncing(true)
    setPlayingExampleKey(null)
    try {
      const result = await ensurePronunciationAudio(word, 'us')
      setLiveEntry(result.entry)
      setDictData(result.entry)
      setPlayingPronunciation(true)
      await playCachedAudio(result.audioUrl, null, 'dictionary_pronunciation')
    } catch (error) {
      setPlayingPronunciation(false)
      showRequestError(error, t('learning.audioUnavailable'))
    } finally {
      setPronouncing(false)
    }
  }, [canPlayPronunciation, playCachedAudio, pronouncing, t, word])

  const playExample = useCallback(async (exampleText: string) => {
    const key = exampleText.trim().toLowerCase()
    if (!key || exampleLoadingKey) return
    setExampleLoadingKey(key)
    setPlayingPronunciation(false)
    try {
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

  return (
    <Tabs value={activeTab} onValueChange={changeTab} className="flex h-full min-h-0 flex-col">
      <div className="shrink-0 space-y-3 px-5 pt-2">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h2 className="font-english text-xl font-bold leading-tight text-foreground">{word}</h2>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="size-8 shrink-0 border-0 shadow-none"
                disabled={!canPlayPronunciation || pronouncing}
                onClick={() => void playPronunciation()}
                aria-label={t('insight.pronunciation')}
                title={t('insight.pronunciation')}
              >
                {pronouncing ? (
                  <Loader2 className="size-3.5 animate-spin" />
                ) : (
                  <Volume2 className={cn('size-3.5', playingPronunciation && 'text-primary')} />
                )}
              </Button>
            </div>
            {phonetic ? (
              <p className="mt-1 font-ipa text-xs text-muted-foreground">/{phonetic}/</p>
            ) : null}
            {gloss ? (
              <p className="mt-1.5 text-sm leading-6 text-muted-foreground">{gloss}</p>
            ) : null}
          </div>
          <Button
            type="button"
            onClick={() => setSaveDrawerOpen(true)}
            disabled={saving}
            variant={saved ? 'secondary' : 'default'}
            size="icon"
            className="size-8 shrink-0 border-0 shadow-none"
            aria-label={saved ? t('learning.alreadyAdded') : t('learning.addToLibrary')}
            title={saved ? t('learning.alreadyAdded') : t('learning.addToLibrary')}
          >
            {saving ? <Loader2 className="size-3.5 animate-spin" /> : <BookmarkPlus className="size-3.5" />}
          </Button>
        </div>
        <TabsList>
          <TabsTrigger value="description">{t('insight.explanation')}</TabsTrigger>
          <TabsTrigger value="examples">{t('insight.examples')}</TabsTrigger>
          <TabsTrigger value="dictionary">{t('insight.dictionary')}</TabsTrigger>
        </TabsList>
      </div>

      <div className="relative min-h-0 flex-1">
        <TabsContent value="description" className="absolute inset-0 mt-0 overflow-hidden px-5 data-[state=inactive]:hidden">
          <ScrollArea className="h-full">
            <div className="py-4">
              {explanationLoading ? (
                <Skeleton className="h-16 w-full rounded-md" />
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
              )}
            </div>
          </ScrollArea>
        </TabsContent>

        <TabsContent value="examples" className="absolute inset-0 mt-0 overflow-hidden px-5 data-[state=inactive]:hidden">
          <ScrollArea className="h-full">
            <div className="space-y-3 py-4">
              {examplesLoading ? (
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
                          onClick={() => void playExample(example.en)}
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
              )}
            </div>
          </ScrollArea>
        </TabsContent>

        <TabsContent value="dictionary" className="absolute inset-0 mt-0 overflow-hidden px-5 data-[state=inactive]:hidden">
          <ScrollArea className="h-full">
            <div className="space-y-3 py-4">
              {dictData === 'loading' ? (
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
              )}
            </div>
          </ScrollArea>
        </TabsContent>
      </div>

      <SaveToNotebookDrawer
        entry={{ kind: 'word', text: word }}
        onRemoved={() => {
          void learningContentRepository.isExpressionSaved('word', word).then(setSaved)
        }}
        open={saveDrawerOpen}
        onOpenChange={setSaveDrawerOpen}
        onSave={saveWordToNotebooks}
      />
    </Tabs>
  )
}
