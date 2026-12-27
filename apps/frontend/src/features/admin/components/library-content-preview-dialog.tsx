import { useEffect, useRef, useState } from 'react'
import { Eye } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { LearningInsightDialog, type LearningInsightItem } from '@/features/practice/components/learning-insight-dialog'
import type { InsightRegenerationPatch } from '@/features/practice/components/insight-regeneration'
import { get } from '@/lib/request'
import type { DictionaryEntry } from '../api-dictionary'
import type { ChunkFull, SentencePatternFull, VocabularyFull } from '../api-content-admin'

type LibraryPreviewItem =
  | ({ kind: 'word' } & VocabularyFull)
  | ({ kind: 'chunk' } & ChunkFull)
  | ({ kind: 'pattern' } & SentencePatternFull)

function toInsightItem(item: LibraryPreviewItem, patch: InsightRegenerationPatch): LearningInsightItem {
  const meaning = patch.meaning ?? item.meaning ?? undefined
  const description = patch.description ?? item.description
  if (item.kind === 'word') {
    return { ...item, meaning, description, examples: patch.examples ?? item.examples }
  }
  if (item.kind === 'chunk') {
    return { ...item, meaning: meaning ?? '', description, examples: Array.isArray(patch.examples) ? patch.examples : item.examples }
  }
  return {
    ...item,
    meaning,
    description,
    slots: Array.isArray(item.slots) ? item.slots : undefined,
    examples: patch.examples ?? item.examples,
  }
}

export function LibraryContentPreviewButton({ item, getPlaylist, onUpdated }: {
  item: LibraryPreviewItem
  getPlaylist?: () => LibraryPreviewItem[]
  onUpdated: () => void
}) {
  const [open, setOpen] = useState(false)
  const [playlist, setPlaylist] = useState<LibraryPreviewItem[]>([])
  const [index, setIndex] = useState(0)
  const [patches, setPatches] = useState<Record<string, InsightRegenerationPatch>>({})
  const [dictionary, setDictionary] = useState<DictionaryEntry | null | 'loading' | 'error'>('loading')
  const trigger = useRef<HTMLButtonElement>(null)
  const openRef = useRef(false)
  const changed = useRef(false)
  const { id, kind } = playlist[index] ?? item
  const title = item.kind === 'word' ? item.word : item.kind === 'chunk' ? item.text : item.pattern

  const changeIndex = (next: number) => {
    if (next === index) return
    setDictionary('loading')
    setIndex(next)
  }

  useEffect(() => {
    if (!open || kind !== 'word') return
    let canceled = false
    get<DictionaryEntry | null>(`/admin/content/library/vocabularies/${encodeURIComponent(id)}/dictionary`)
      .then(entry => { if (!canceled) setDictionary(entry ?? null) })
      .catch(() => { if (!canceled) setDictionary('error') })
    return () => { canceled = true }
  }, [open, kind, id])

  const changeOpen = (next: boolean) => {
    openRef.current = next
    setOpen(next)
    if (next) {
      const rows = getPlaylist?.() ?? [item]
      const selected = rows.findIndex(row => row.id === item.id)
      setPlaylist(selected >= 0 ? rows : [item])
      setDictionary('loading')
      setIndex(Math.max(selected, 0))
    } else if (changed.current) {
      changed.current = false
      onUpdated()
    } else {
      requestAnimationFrame(() => trigger.current?.focus())
    }
  }

  return (
    <>
      <Button ref={trigger} size="icon-xs" variant="ghost" aria-label={`预览 ${title}`} title="预览学习内容"
        onClick={() => changeOpen(true)}>
        <Eye data-icon="inline-start" />
      </Button>
      {open && (
        <LearningInsightDialog
          items={playlist.map(row => toInsightItem(row, patches[row.id] ?? {}))}
          index={index}
          open={open}
          onOpenChange={changeOpen}
          onIndexChange={changeIndex}
          serverPreview={{
            dictionary,
            onUpdated: update => {
              setPatches(previous => ({ ...previous, [id]: { ...previous[id], ...update } }))
              if (openRef.current) changed.current = true
              else onUpdated()
            },
          }}
        />
      )}
    </>
  )
}
