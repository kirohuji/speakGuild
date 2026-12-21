import { useEffect, useState } from 'react'
import { readQueryInt, readQueryText, useAdminQueryPatch } from '@/features/admin/lib/admin-query'
import { Loader2, Search } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from '@/components/ui/table'
import { cn } from '@/lib/cn'
import { AdminPagination } from '@/features/admin/components/admin-pagination'
import {
  getUserLearningNotebookItems,
  getUserLearningNotebooks,
  type AdminLearningNotebook,
  type AdminLearningNotebookItemType,
  type AdminLearningNotebookItemsResult,
  type AdminLearningNotebookListResult,
} from '@/features/admin/api'

const TYPE_FILTERS: Array<{ id: '' | AdminLearningNotebookItemType; label: string }> = [
  { id: '', label: '全部' },
  { id: 'word', label: '单词' },
  { id: 'chunk', label: '句块' },
  { id: 'pattern', label: '句型' },
]

const MASTERY_LABELS: Record<string, string> = {
  learning: '学习中',
  activated: '学习中',
  reviewing: '复习中',
  mastered: '已掌握',
}

function fmtDateTime(value?: string | null) {
  if (!value) return '—'
  return new Date(value).toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
}

function notebookTitle(notebook: Pick<AdminLearningNotebook, 'name' | 'kind'>) {
  return notebook.kind === 'uncategorized' ? '待整理' : notebook.name
}

function itemTypeLabel(type: string) {
  if (type === 'word') return '单词'
  if (type === 'chunk') return '句块'
  return '句型'
}

function masteryLabel(status: string) {
  return MASTERY_LABELS[status] ?? status
}

function itemPrimaryText(item: AdminLearningNotebookItemsResult['list'][number]) {
  if (item.expression.type === 'word') return item.expression.original || item.expression.corrected || '—'
  return item.expression.chunkText || item.expression.corrected || item.expression.original || '—'
}

function itemSecondaryText(item: AdminLearningNotebookItemsResult['list'][number]) {
  if (item.expression.type === 'word') return item.expression.corrected || ''
  if (item.expression.sceneName) return item.expression.sceneName
  const primary = itemPrimaryText(item)
  return item.expression.original && item.expression.original !== primary ? item.expression.original : ''
}

export function UserLearningNotebooksPanel({ userId }: { userId: string }) {
  const { searchParams, updateQuery } = useAdminQueryPatch()
  const includeDeleted = searchParams.get('ndeleted') !== '0'
  const notebookQuery = readQueryText(searchParams.get('nq'))
  const notebookPage = readQueryInt(searchParams.get('npage'), 1)
  const notebookPageSize = readQueryInt(searchParams.get('npageSize'), 20)
  const selectedId = readQueryText(searchParams.get('notebook')) || null
  const itemTypeRaw = readQueryText(searchParams.get('itype'))
  const itemType: '' | AdminLearningNotebookItemType = itemTypeRaw === 'word' || itemTypeRaw === 'chunk' || itemTypeRaw === 'pattern' ? itemTypeRaw : ''
  const itemQuery = readQueryText(searchParams.get('iq'))
  const itemPage = readQueryInt(searchParams.get('ipage'), 1)
  const itemPageSize = readQueryInt(searchParams.get('ipageSize'), 20)
  const [notebookKeyword, setNotebookKeyword] = useState(notebookQuery)
  const [notebooks, setNotebooks] = useState<AdminLearningNotebookListResult | null>(null)
  const [notebooksLoading, setNotebooksLoading] = useState(false)
  const [itemKeyword, setItemKeyword] = useState(itemQuery)
  const [items, setItems] = useState<AdminLearningNotebookItemsResult | null>(null)
  const [itemsLoading, setItemsLoading] = useState(false)

  useEffect(() => { setNotebookKeyword(notebookQuery) }, [notebookQuery])
  useEffect(() => { setItemKeyword(itemQuery) }, [itemQuery])

  const loadNotebooks = async (page = notebookPage, pageSize = notebookPageSize) => {
    setNotebooksLoading(true)
    try {
      const result = await getUserLearningNotebooks(userId, {
        page,
        pageSize,
        keyword: notebookQuery || undefined,
        includeDeleted,
      })
      setNotebooks(result)
      const nextId = selectedId && result.list.some((notebook) => notebook.id === selectedId)
        ? selectedId
        : (result.list[0]?.id ?? null)
      if (nextId !== selectedId) updateQuery({ notebook: nextId, ipage: 1 }, { npageSize: '20', ipageSize: '20' })
    } finally {
      setNotebooksLoading(false)
    }
  }

  const loadItems = async (
    notebookId: string,
    page = itemPage,
    pageSize = itemPageSize,
    type = itemType,
    keyword = itemQuery,
  ) => {
    setItemsLoading(true)
    try {
      setItems(await getUserLearningNotebookItems(userId, notebookId, {
        page,
        pageSize,
        keyword: keyword || undefined,
        includeDeleted,
        type: type || undefined,
      }))
    } finally {
      setItemsLoading(false)
    }
  }

  useEffect(() => {
    void loadNotebooks(notebookPage, notebookPageSize)
    // Reload when the inspected user or deleted-item visibility changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId, includeDeleted, notebookQuery, notebookPage, notebookPageSize])

  useEffect(() => {
    if (!selectedId) {
      setItems(null)
      return
    }
    void loadItems(selectedId, itemPage, itemPageSize, itemType, itemQuery)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId, includeDeleted, itemType, itemQuery, itemPage, itemPageSize])

  const selected = notebooks?.list.find((notebook) => notebook.id === selectedId) ?? null

  return (
    <div className="flex h-[calc(88vh-11.5rem)] min-h-[420px] flex-col gap-2">
      <div className="flex items-center justify-between gap-3">
        <p className="text-xs text-muted-foreground">
          系统学习本和用户自建学习本，按单词 / 句块 / 句型查看内容
        </p>
        <label className="flex shrink-0 items-center gap-2 text-xs text-muted-foreground">
          含已删除
          <Switch checked={includeDeleted} onCheckedChange={(checked) => updateQuery({ ndeleted: checked ? null : '0', npage: 1, ipage: 1 }, { npageSize: '20', ipageSize: '20' })} />
        </label>
      </div>

      <div className="grid min-h-0 flex-1 gap-2 lg:grid-cols-[188px_minmax(0,1fr)]">
        <div className="flex min-h-0 flex-col overflow-hidden rounded-md border">
          <form
            className="flex items-center gap-1 border-b p-1.5"
            onSubmit={(event) => {
              event.preventDefault()
              updateQuery({ nq: notebookKeyword.trim(), npage: 1 }, { npageSize: '20', ipageSize: '20' })
            }}
          >
            <div className="relative min-w-0 flex-1">
              <Search className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={notebookKeyword}
                onChange={(event) => setNotebookKeyword(event.target.value)}
                placeholder="搜索学习本"
                className="h-7 pl-7 text-xs"
              />
            </div>
            <span className="shrink-0 px-1 text-[11px] tabular-nums text-muted-foreground">
              {notebooks?.total ?? 0}
            </span>
          </form>
          <div className="min-h-0 flex-1 overflow-y-auto">
            {notebooksLoading ? (
              <div className="flex items-center justify-center py-8 text-xs text-muted-foreground">
                <Loader2 className="mr-1.5 size-3.5 animate-spin" />
                加载中
              </div>
            ) : notebooks?.list.length ? notebooks.list.map((notebook) => (
              <button
                key={notebook.id}
                type="button"
                onClick={() => updateQuery({ notebook: notebook.id, ipage: 1 }, { npageSize: '20', ipageSize: '20' })}
                className={cn(
                  'flex w-full flex-col gap-0.5 border-b px-2 py-1.5 text-left hover:bg-muted/40',
                  selectedId === notebook.id && 'bg-muted/50',
                )}
              >
                <div className="flex items-center gap-1">
                  <span className="min-w-0 flex-1 truncate text-xs font-medium">{notebookTitle(notebook)}</span>
                  <span className="shrink-0 text-[10px] text-muted-foreground">
                    {notebook.kind === 'uncategorized' ? '系统' : '自建'}
                  </span>
                </div>
                <p className="truncate text-[10px] text-muted-foreground">
                  {notebook.counts.word}词 · {notebook.counts.chunk}块 · {notebook.counts.pattern}型
                  {notebook.deletedAt ? ' · 已删除' : ''}
                </p>
              </button>
            )) : (
              <p className="px-2 py-8 text-center text-xs text-muted-foreground">暂无学习本</p>
            )}
          </div>
          {notebooks && (
            <AdminPagination
              compact
              total={notebooks.total}
              page={notebooks.page}
              pageSize={notebooks.pageSize}
              pageSizes={[20, 50]}
              onPageChange={(page) => updateQuery({ npage: page }, { npageSize: '20', ipageSize: '20' })}
              onPageSizeChange={(pageSize) => updateQuery({ npageSize: pageSize, npage: 1 }, { npageSize: '20', ipageSize: '20' })}
            />
          )}
        </div>

        <div className="flex min-h-0 flex-col overflow-hidden rounded-md border">
          <div className="flex flex-col gap-1.5 border-b p-1.5 sm:flex-row sm:items-center">
            <div className="flex min-w-0 items-center gap-1.5">
              <p className="truncate text-xs font-medium">{selected ? notebookTitle(selected) : '学习本内容'}</p>
              {selected && (
                <span className="shrink-0 text-[10px] text-muted-foreground">
                  {selected.kind === 'uncategorized' ? '系统' : '自建'}
                </span>
              )}
              {selected?.deletedAt && (
                <Badge variant="secondary" className="h-5 px-1.5 text-[10px]">已删除</Badge>
              )}
              <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground">{items?.total ?? 0} 条</span>
            </div>
            <div className="flex min-w-0 flex-1 items-center gap-1 sm:justify-end">
              <div className="flex shrink-0 gap-0.5">
                {TYPE_FILTERS.map((filter) => (
                  <Button
                    key={filter.id || 'all'}
                    type="button"
                    size="sm"
                    variant={itemType === filter.id ? 'default' : 'ghost'}
                    className="h-7 px-2 text-xs"
                    onClick={() => updateQuery({ itype: filter.id, ipage: 1 }, { npageSize: '20', ipageSize: '20' })}
                  >
                    {filter.label}
                  </Button>
                ))}
              </div>
              <form
                className="relative min-w-0 flex-1 sm:max-w-[220px]"
                onSubmit={(event) => {
                  event.preventDefault()
                  updateQuery({ iq: itemKeyword.trim(), ipage: 1 }, { npageSize: '20', ipageSize: '20' })
                }}
              >
                <Search className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground" />
                <Input
                  value={itemKeyword}
                  onChange={(event) => setItemKeyword(event.target.value)}
                  placeholder="搜索内容"
                  className="h-7 pl-7 text-xs"
                />
              </form>
            </div>
          </div>

          <div className="min-h-0 flex-1 overflow-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="h-8 w-14 px-2 text-xs">类型</TableHead>
                  <TableHead className="h-8 px-2 text-xs">内容</TableHead>
                  <TableHead className="h-8 w-16 px-2 text-xs">掌握</TableHead>
                  <TableHead className="h-8 w-[108px] px-2 text-xs">更新</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {!selectedId ? (
                  <TableRow>
                    <TableCell colSpan={4} className="py-8 text-center text-xs text-muted-foreground">
                      请选择左侧学习本
                    </TableCell>
                  </TableRow>
                ) : itemsLoading ? (
                  <TableRow>
                    <TableCell colSpan={4} className="py-8 text-center text-xs text-muted-foreground">
                      <Loader2 className="mr-1.5 inline size-3.5 animate-spin" />
                      加载中
                    </TableCell>
                  </TableRow>
                ) : items?.list.length ? items.list.map((item) => {
                  const deleted = Boolean(item.deletedAt || item.expression.deletedAt)
                  const secondary = itemSecondaryText(item)
                  return (
                    <TableRow key={item.id} className={cn(deleted && 'bg-muted/20 text-muted-foreground')}>
                      <TableCell className="px-2 py-1.5 align-top">
                        <span className="text-[11px]">{itemTypeLabel(item.expression.type)}</span>
                      </TableCell>
                      <TableCell className="px-2 py-1.5 align-top">
                        <p className="text-xs font-medium text-foreground">{itemPrimaryText(item)}</p>
                        {secondary && (
                          <p className="mt-0.5 truncate text-[11px] text-muted-foreground">{secondary}</p>
                        )}
                        {deleted && (
                          <p className="mt-0.5 text-[10px] text-muted-foreground">已删除</p>
                        )}
                      </TableCell>
                      <TableCell className="px-2 py-1.5 align-top text-[11px]">
                        {masteryLabel(item.masteryStatus)}
                      </TableCell>
                      <TableCell className="px-2 py-1.5 align-top text-[11px] text-muted-foreground">
                        {fmtDateTime(item.updatedAt)}
                      </TableCell>
                    </TableRow>
                  )
                }) : (
                  <TableRow>
                    <TableCell colSpan={4} className="py-8 text-center text-xs text-muted-foreground">
                      这本学习本暂无匹配内容
                    </TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
          </div>

          {items && selectedId && (
            <AdminPagination
              total={items.total}
              page={items.page}
              pageSize={items.pageSize}
              pageSizes={[10, 20, 50, 100]}
              className="gap-2 px-2 py-1.5 sm:px-2"
              onPageChange={(page) => updateQuery({ ipage: page }, { npageSize: '20', ipageSize: '20' })}
              onPageSizeChange={(pageSize) => updateQuery({ ipageSize: pageSize, ipage: 1 }, { npageSize: '20', ipageSize: '20' })}
            />
          )}
        </div>
      </div>
    </div>
  )
}
