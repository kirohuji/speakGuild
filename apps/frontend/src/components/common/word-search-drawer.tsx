import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { BookmarkPlus, Loader2, Search, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Drawer, DrawerContent, DrawerTitle, setRecordDetailOverlay } from '@/components/ui/drawer'
import { Input } from '@/components/ui/input'
import { cn } from '@/lib/cn'
import { useIsMobile } from '@/hooks/use-mobile'
import { useSearchStore } from '@/stores/search.store'
import type { DictionarySearchResult } from '@/features/admin/api-dictionary'
import { buildWordLibrarySavePayload, lookupManagedDictionary, searchWordSuggestions } from '@/lib/dictionary-lookup'
import { learningContentRepository } from '@/lib/offline'
import type { DictionaryEntry } from '@/features/admin/api-dictionary'
import { SaveToNotebookDrawer } from '@/features/expression/components/save-to-notebook-drawer'
import { WordLookupDetailPanel } from '@/components/common/word-lookup-drawer'
import { toast } from 'sonner'
import { showRequestError } from '@/lib/request-feedback'

export function WordSearchDrawer() {
  const { t } = useTranslation()
  const isMobile = useIsMobile()
  const open = useSearchStore((s) => s.open)
  const query = useSearchStore((s) => s.query)
  const selectedWord = useSearchStore((s) => s.selectedWord)
  const history = useSearchStore((s) => s.history)
  const closeSearch = useSearchStore((s) => s.closeSearch)
  const setQuery = useSearchStore((s) => s.setQuery)
  const selectWord = useSearchStore((s) => s.selectWord)
  const clearSelected = useSearchStore((s) => s.clearSelected)
  const clearHistory = useSearchStore((s) => s.clearHistory)

  const inputRef = useRef<HTMLInputElement>(null)
  const [suggestions, setSuggestions] = useState<DictionarySearchResult[]>([])
  const [suggestLoading, setSuggestLoading] = useState(false)
  const [entry, setEntry] = useState<DictionaryEntry | null | 'loading'>(null)
  const [saveWord, setSaveWord] = useState<string | null>(null)
  const [savedMap, setSavedMap] = useState<Record<string, boolean>>({})

  const trimmedQuery = query.trim()
  const showInsight = Boolean(selectedWord)
  const listWords = trimmedQuery
    ? suggestions.map((item) => item.word)
    : history

  useEffect(() => {
    if (!open || !isMobile) return
    const timer = window.setTimeout(() => inputRef.current?.focus(), 80)
    return () => window.clearTimeout(timer)
  }, [isMobile, open])

  useEffect(() => {
    if (!open) {
      setSuggestions([])
      setSuggestLoading(false)
      setEntry(null)
      setSaveWord(null)
      setSavedMap({})
      return
    }
  }, [open])

  useEffect(() => {
    if (!saveWord) return
    setRecordDetailOverlay(true)
    return () => setRecordDetailOverlay(false)
  }, [saveWord])

  useEffect(() => {
    if (!open || showInsight) return
    if (!trimmedQuery) {
      setSuggestions([])
      setSuggestLoading(false)
      return
    }
    let cancelled = false
    setSuggestLoading(true)
    const timer = window.setTimeout(() => {
      void searchWordSuggestions(trimmedQuery)
        .then((items) => {
          if (!cancelled) setSuggestions(items)
        })
        .catch(() => {
          if (!cancelled) setSuggestions([])
        })
        .finally(() => {
          if (!cancelled) setSuggestLoading(false)
        })
    }, 200)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [open, showInsight, trimmedQuery])

  useEffect(() => {
    if (!open || !selectedWord) {
      setEntry(null)
      return
    }
    let cancelled = false
    setEntry('loading')
    void lookupManagedDictionary(selectedWord).then((result) => {
      if (!cancelled) setEntry(result)
    })
    return () => {
      cancelled = true
    }
  }, [open, selectedWord])

  useEffect(() => {
    if (!open || showInsight) return
    const words = (trimmedQuery ? suggestions.map((item) => item.word) : history).slice(0, 20)
    if (!words.length) {
      setSavedMap({})
      return
    }
    let cancelled = false
    void Promise.all(
      words.map(async (word) => {
        const saved = await learningContentRepository.isExpressionSaved('word', word)
        return [word, saved] as const
      }),
    ).then((pairs) => {
      if (cancelled) return
      setSavedMap(Object.fromEntries(pairs))
    })
    return () => {
      cancelled = true
    }
  }, [history, open, showInsight, suggestions, trimmedQuery])

  const onClearInput = useCallback(() => {
    setQuery('')
    clearSelected()
    window.setTimeout(() => inputRef.current?.focus(), 0)
  }, [clearSelected, setQuery])

  const onSearchFocus = useCallback(() => {
    if (selectedWord) clearSelected()
  }, [clearSelected, selectedWord])

  const blurSearchInput = useCallback(() => {
    inputRef.current?.blur()
  }, [])

  const onPickWord = useCallback((word: string) => {
    blurSearchInput()
    selectWord(word)
  }, [blurSearchInput, selectWord])

  const saveWordToNotebooks = async (notebookIds: string[]) => {
    if (!saveWord) return
    try {
      const suggestion = suggestions.find((item) => item.word === saveWord)
      const { sourceId, contentSnapshot } = await buildWordLibrarySavePayload({
        word: saveWord,
        meaning: suggestion?.primaryDefinition?.trim() || undefined,
      })
      await learningContentRepository.saveExpressionEntryAndSync({
        kind: 'word',
        text: saveWord,
        meaning: typeof contentSnapshot.meaning === 'string' ? contentSnapshot.meaning : undefined,
        contentSnapshot,
        sourceType: 'vocabulary',
        sourceId,
        notebookIds,
      })
      setSavedMap((prev) => ({ ...prev, [saveWord]: true }))
      toast.success(t('insight.savedToLibrary'))
    } catch (error) {
      showRequestError(error, t('insight.saveFailed'))
    }
  }

  if (!isMobile) return null

  return (
    <>
      <Drawer
        open={open}
        onOpenChange={(next) => {
          if (!next) closeSearch()
        }}
        direction="top"
        shouldScaleBackground={false}
      >
        <DrawerContent
          showHandle={false}
          overlayClassName="!z-[10020]"
          className={cn(
            '!z-[10021] h-[100dvh] max-h-[100dvh] p-0',
            '!rounded-none border-0 shadow-none ring-0',
            'data-[vaul-drawer-direction=top]:!rounded-none',
            'flex flex-col overflow-hidden bg-background text-foreground drawer-surface',
          )}
          data-keyboard-overlay="top"
        >
          <DrawerTitle className="sr-only">{t('wordSearch.title')}</DrawerTitle>

          <div
            className="flex shrink-0 items-center gap-2 px-5 pb-3"
            style={{ paddingTop: 'calc(0.75rem + env(safe-area-inset-top, 0px))' }}
          >
            <div className="relative min-w-0 flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                ref={inputRef}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                onFocus={onSearchFocus}
                placeholder={t('wordSearch.placeholder')}
                className="h-10 rounded-xl border-0 bg-muted/50 pl-9 pr-9 text-sm shadow-none"
                autoCapitalize="off"
                autoCorrect="off"
                spellCheck={false}
              />
              {query ? (
                <button
                  type="button"
                  onClick={onClearInput}
                  className="absolute right-2 top-1/2 flex size-6 -translate-y-1/2 items-center justify-center rounded-full text-muted-foreground hover:bg-background hover:text-foreground"
                  aria-label={t('common.close')}
                >
                  <X className="size-3.5" />
                </button>
              ) : null}
            </div>
            <Button
              type="button"
              variant="ghost"
              className="h-10 shrink-0 px-2 text-sm shadow-none"
              onClick={closeSearch}
            >
              {t('common.cancel')}
            </Button>
          </div>

          {showInsight && selectedWord ? (
            // data-vaul-no-drag: 避免顶部 Drawer 把详情区竖滑当成关抽屉
            <div
              data-vaul-no-drag
              className="min-h-0 flex-1 overflow-hidden"
              onTouchMove={blurSearchInput}
            >
              <WordLookupDetailPanel
                word={selectedWord}
                entry={entry === 'loading' ? null : entry}
                layout="tabs"
              />
            </div>
          ) : (
            <div
              data-vaul-no-drag
              className="min-h-0 flex-1 overflow-y-auto overscroll-contain"
              onScroll={blurSearchInput}
              onTouchMove={blurSearchInput}
            >
              <div className="px-5 pb-[calc(1rem+env(safe-area-inset-bottom,0px))] pt-2">
                {trimmedQuery && suggestLoading ? (
                  <div className="flex items-center justify-center gap-2 py-10 text-sm text-muted-foreground">
                    <Loader2 className="size-4 animate-spin" />
                    {t('common.loading')}
                  </div>
                ) : listWords.length === 0 ? (
                  <p className="py-10 text-center text-sm text-muted-foreground">
                    {trimmedQuery ? t('wordSearch.noResults') : t('wordSearch.emptyHistory')}
                  </p>
                ) : (
                  <ul className="space-y-0.5">
                    {listWords.map((word) => {
                      const suggestion = suggestions.find((item) => item.word === word)
                      const gloss = suggestion?.primaryDefinition?.trim() || ''
                      const saved = Boolean(savedMap[word])
                      return (
                        <li key={word}>
                          <div className="flex items-center gap-1 rounded-xl px-1 py-2 hover:bg-muted/50">
                            <button
                              type="button"
                              className="min-w-0 flex-1 text-left"
                              onClick={() => onPickWord(word)}
                            >
                              <p className="font-english text-sm font-medium text-foreground">{word}</p>
                              {gloss ? (
                                <p className="mt-0.5 line-clamp-1 text-xs text-muted-foreground">{gloss}</p>
                              ) : null}
                            </button>
                            <Button
                              type="button"
                              variant={saved ? 'secondary' : 'ghost'}
                              size="icon"
                              className="size-8 shrink-0 border-0 shadow-none"
                              aria-label={saved ? t('learning.alreadyAdded') : t('learning.addToLibrary')}
                              title={saved ? t('learning.alreadyAdded') : t('learning.addToLibrary')}
                              onClick={() => setSaveWord(word)}
                            >
                              <BookmarkPlus className="size-3.5" />
                            </Button>
                          </div>
                        </li>
                      )
                    })}
                  </ul>
                )}

                {!trimmedQuery && history.length > 0 ? (
                  <div className="mt-4 flex justify-center">
                    <Button
                      type="button"
                      variant="ghost"
                      className="h-9 text-xs text-muted-foreground shadow-none"
                      onClick={() => clearHistory()}
                    >
                      {t('wordSearch.clearHistory')}
                    </Button>
                  </div>
                ) : null}
              </div>
            </div>
          )}
        </DrawerContent>
      </Drawer>

      <SaveToNotebookDrawer
        entry={saveWord ? { kind: 'word', text: saveWord } : null}
        open={Boolean(saveWord)}
        onOpenChange={(next) => {
          if (!next) setSaveWord(null)
        }}
        onRemoved={() => {
          if (!saveWord) return
          setSavedMap((prev) => ({ ...prev, [saveWord]: false }))
        }}
        onSave={saveWordToNotebooks}
      />
    </>
  )
}
