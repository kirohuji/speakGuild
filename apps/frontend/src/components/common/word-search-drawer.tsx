import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { BookmarkPlus, Loader2, Search, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Drawer, DrawerContent, DrawerTitle, setRecordDetailOverlay } from '@/components/ui/drawer'
import { Input } from '@/components/ui/input'
import { cn } from '@/lib/cn'
import { useIsMobile } from '@/hooks/use-mobile'
import { isNative } from '@/lib/native'
import { useSearchStore } from '@/stores/search.store'
import type { DictionarySearchResult } from '@/features/admin/api-dictionary'
import { buildWordLibrarySavePayload, lookupManagedDictionary, searchWordSuggestions } from '@/lib/dictionary-lookup'
import { learningContentRepository } from '@/lib/offline'
import type { DictionaryEntry } from '@/features/admin/api-dictionary'
import { SaveToNotebookDrawer } from '@/features/expression/components/save-to-notebook-drawer'
import { WordLookupDetailPanel } from '@/components/common/word-lookup-drawer'
import { toast } from 'sonner'
import { showRequestError } from '@/lib/request-feedback'

async function hideNativeKeyboard() {
  if (!isNative()) return
  try {
    const { Keyboard } = await import('@capacitor/keyboard')
    await Keyboard.hide()
  } catch {
    // plugin unavailable in web / mock
  }
}

/**
 * 搜词键盘：iOS WebView 上「只 blur」经常光标没了键盘还在。
 * 可靠做法：浏览列表时把 input 设为 readOnly + blur + Keyboard.hide()；
 * 点回搜索框再解除 readOnly 并 focus。
 */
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
  const listCleanupRef = useRef<(() => void) | null>(null)
  const browsingRef = useRef(false)
  /** true = 正在看列表，键盘应收起；false = 正在输入 */
  const [browsingList, setBrowsingList] = useState(false)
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

  const enterBrowseMode = useCallback(() => {
    const input = inputRef.current
    // 先锁住输入再 blur：iOS 上仅 blur 经常留着软键盘
    if (input) {
      input.readOnly = true
      input.blur()
    }
    void hideNativeKeyboard()
    if (browsingRef.current) return
    browsingRef.current = true
    setBrowsingList(true)
  }, [])

  const enterTypeMode = useCallback(() => {
    browsingRef.current = false
    setBrowsingList(false)
    const input = inputRef.current
    if (!input) return
    input.readOnly = false
    // 下一帧再 focus，避开和 readOnly 切换抢焦点
    window.requestAnimationFrame(() => {
      input.focus()
    })
  }, [])

  const exitAndClose = useCallback(() => {
    browsingRef.current = false
    setBrowsingList(false)
    const input = inputRef.current
    if (input) {
      input.readOnly = false
      input.blur()
    }
    void hideNativeKeyboard()
    closeSearch()
  }, [closeSearch])

  // 打开抽屉：进入输入态并拉起键盘
  useEffect(() => {
    if (!open || !isMobile) {
      browsingRef.current = false
      setBrowsingList(false)
      return
    }
    browsingRef.current = false
    setBrowsingList(false)
    const timer = window.setTimeout(() => {
      const input = inputRef.current
      if (!input) return
      input.readOnly = false
      input.focus()
    }, 120)
    return () => window.clearTimeout(timer)
  }, [isMobile, open])

  // 关闭时清状态 + 收键盘
  useEffect(() => {
    if (open) return
    setSuggestions([])
    setSuggestLoading(false)
    setEntry(null)
    setSaveWord(null)
    setSavedMap({})
    browsingRef.current = false
    setBrowsingList(false)
    void hideNativeKeyboard()
  }, [open])

  // callback ref：Drawer 内容晚挂载时也能绑上触摸/滚动收键盘
  const setListNode = useCallback((node: HTMLDivElement | null) => {
    listCleanupRef.current?.()
    listCleanupRef.current = null
    if (!node) return

    const onInteract = () => {
      enterBrowseMode()
    }
    node.addEventListener('touchstart', onInteract, { passive: true })
    node.addEventListener('pointerdown', onInteract)
    node.addEventListener('scroll', onInteract, { passive: true })
    listCleanupRef.current = () => {
      node.removeEventListener('touchstart', onInteract)
      node.removeEventListener('pointerdown', onInteract)
      node.removeEventListener('scroll', onInteract)
    }
  }, [enterBrowseMode])

  useEffect(() => () => {
    listCleanupRef.current?.()
    listCleanupRef.current = null
  }, [])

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
    enterTypeMode()
  }, [clearSelected, enterTypeMode, setQuery])

  const onSearchFocus = useCallback(() => {
    if (selectedWord) clearSelected()
    setBrowsingList(false)
    if (inputRef.current) inputRef.current.readOnly = false
  }, [clearSelected, selectedWord])

  const onPickWord = useCallback((word: string) => {
    enterBrowseMode()
    selectWord(word)
  }, [enterBrowseMode, selectWord])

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
          if (!next) exitAndClose()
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
            onTouchStart={(event) => {
              // 点搜索栏 → 回到输入态；点取消留给按钮自己处理
              const target = event.target as HTMLElement | null
              if (target?.closest('button')) return
              enterTypeMode()
            }}
          >
            <div className="relative min-w-0 flex-1">
              <Search className="pointer-events-none absolute left-3.5 top-1/2 size-[1.125rem] -translate-y-1/2 text-muted-foreground" />
              <Input
                ref={inputRef}
                value={query}
                readOnly={browsingList}
                onChange={(event) => setQuery(event.target.value)}
                onFocus={onSearchFocus}
                onClick={enterTypeMode}
                placeholder={t('wordSearch.placeholder')}
                className="h-12 rounded-xl border-0 bg-muted/50 pl-10 pr-10 text-base shadow-none"
                autoCapitalize="off"
                autoCorrect="off"
                spellCheck={false}
                inputMode="search"
                enterKeyHint="search"
              />
              {query ? (
                <button
                  type="button"
                  onClick={onClearInput}
                  className="absolute right-2.5 top-1/2 flex size-7 -translate-y-1/2 items-center justify-center rounded-full text-muted-foreground hover:bg-background hover:text-foreground"
                  aria-label={t('common.close')}
                >
                  <X className="size-4" />
                </button>
              ) : null}
            </div>
            <Button
              type="button"
              variant="ghost"
              className="h-12 shrink-0 px-2 text-base shadow-none"
              onClick={exitAndClose}
            >
              {t('common.cancel')}
            </Button>
          </div>

          {showInsight && selectedWord ? (
            <div
              data-vaul-no-drag
              className="min-h-0 flex-1 overflow-hidden"
              ref={setListNode}
            >
              <WordLookupDetailPanel
                word={selectedWord}
                entry={entry === 'loading' ? null : entry}
                layout="tabs"
              />
            </div>
          ) : (
            <div
              ref={setListNode}
              data-vaul-no-drag
              className="min-h-0 flex-1 overflow-y-auto overscroll-contain"
            >
              <div className="px-5 pb-[calc(1rem+env(safe-area-inset-bottom,0px))] pt-2">
                {trimmedQuery && suggestLoading && listWords.length === 0 ? (
                  <div className="flex items-center justify-center gap-2 py-10 text-sm text-muted-foreground">
                    <Loader2 className="size-4 animate-spin" />
                    {t('common.loading')}
                  </div>
                ) : listWords.length === 0 ? (
                  <p className="py-10 text-center text-sm text-muted-foreground">
                    {trimmedQuery ? t('wordSearch.noResults') : t('wordSearch.emptyHistory')}
                  </p>
                ) : (
                  <ul className={cn('space-y-0.5', suggestLoading && 'opacity-70')}>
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
