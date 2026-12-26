import React, { useEffect, useState, useCallback, useRef } from 'react'
import { useNavigate } from 'react-router-dom'
import { readQueryInt, readQueryText, useAdminQueryPatch } from '@/features/admin/lib/admin-query'
import {
  Bell, Plus, Send, Search, Users, Globe, X, Eye, Pencil, Trash2,
  Loader2, ArrowLeft, UserPlus, ImageIcon, Library, Check,
  Megaphone, Target, MessageSquare,
} from 'lucide-react'
import MDEditor from '@uiw/react-md-editor'
import '@uiw/react-md-editor/markdown-editor.css'
import { VirtuosoGrid } from 'react-virtuoso'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter,
} from '@/components/ui/dialog'
import {
  Popover, PopoverContent, PopoverTrigger,
} from '@/components/ui/popover'
import { Separator } from '@/components/ui/separator'
import { cn } from '@/lib/cn'
import {
  listNotifications, createNotification, updateNotification, deleteNotification, getNotification,
  searchUsers, uploadNotificationImage, listNotificationImages, getNotificationStats,
  type AdminNotificationItem, type SearchUserResult, type NotificationImageItem, type NotificationStats,
} from '@/features/admin/api-notifications'
import { toast } from 'sonner'
import { MarkdownRenderer } from '@/components/common/markdown-renderer'
import { useMarkdownColorMode } from '@/components/common/markdown-editor'
import { useAuth } from '@/providers/auth-provider'
import { AdminPagination } from '@/features/admin/components/admin-pagination'
import { NotificationAiWriter } from '@/features/admin/components/notification-ai-writer'
import { NotificationStickerPreview } from '@/features/notification/components/notification-sticker'

const noRingInput = 'focus-visible:ring-0 focus-visible:ring-offset-0 focus-visible:outline-none'

// ========== 图片库弹窗（不变） ==========
function ImageLibraryPopover({
  onSelect,
}: {
  onSelect: (url: string, filename: string) => void
}) {
  const [open, setOpen] = useState(false)
  const [images, setImages] = useState<NotificationImageItem[]>([])
  const [loading, setLoading] = useState(false)
  const [page, setPage] = useState(1)
  const [hasMore, setHasMore] = useState(true)
  const pageSize = 20

  const loadImages = useCallback(async (pg: number, append: boolean) => {
    setLoading(true)
    try {
      const res = await listNotificationImages({ page: pg, pageSize })
      if (append) setImages((prev) => [...prev, ...res.list])
      else setImages(res.list)
      setHasMore(res.list.length === pageSize)
    } catch { if (!append) setImages([]) }
    finally { setLoading(false) }
  }, [])

  useEffect(() => {
    if (open) { setPage(1); setImages([]); setHasMore(true); loadImages(1, false) }
  }, [open, loadImages])

  const loadMore = useCallback(() => {
    if (loading || !hasMore) return
    const nextPage = page + 1; setPage(nextPage); loadImages(nextPage, true)
  }, [loading, hasMore, page, loadImages])

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button type="button" variant="ghost" size="sm" className="h-6 gap-1 text-[10px] text-muted-foreground hover:text-foreground">
          <Library className="h-3 w-3" />图片库
        </Button>
      </PopoverTrigger>
      <PopoverContent side="bottom" align="end" className="w-[380px] p-0" sideOffset={8}>
        <div className="flex items-center justify-between px-4 pt-3 pb-2">
          <span className="text-xs font-medium">已上传图片</span>
          <span className="text-[10px] text-muted-foreground">{images.length} 张 · 点击插入</span>
        </div>
        <div className="h-[320px]">
          {loading && images.length === 0 ? (
            <div className="flex items-center justify-center h-full"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
          ) : images.length === 0 ? (
            <div className="flex flex-col items-center justify-center h-full text-muted-foreground">
              <ImageIcon className="h-8 w-8 mb-2 opacity-30" /><p className="text-xs">暂无图片</p>
            </div>
          ) : (
            <VirtuosoGrid style={{ height: '100%' }} totalCount={images.length} endReached={loadMore} overscan={200}
              components={{ List: React.forwardRef<HTMLDivElement, React.HTMLAttributes<HTMLDivElement>>((props, ref) => (<div ref={ref} {...props} className="grid grid-cols-3 gap-2 px-4" />)) as any }}
              itemContent={(index) => {
                const img = images[index]
                return (
                  <button type="button" onClick={() => { onSelect(img.url, img.filename); setOpen(false) }}
                    className="group relative aspect-square rounded-lg overflow-hidden border border-border/60 bg-muted/30 hover:border-primary/40 transition-colors" title={img.filename}>
                    <img src={img.url} alt={img.filename} className="h-full w-full object-cover" loading="lazy" />
                    <div className="absolute inset-0 bg-black/0 group-hover:bg-black/20 transition-colors flex items-center justify-center">
                      <Check className="h-4 w-4 text-white opacity-0 group-hover:opacity-100 transition-opacity" />
                    </div>
                  </button>
                )
              }}
            />
          )}
        </div>
      </PopoverContent>
    </Popover>
  )
}

// ========== 查看通知弹窗 ==========
function ViewNotificationDialog({ item, open, onClose }: { item: AdminNotificationItem | null; open: boolean; onClose: () => void }) {
  if (!item) return null
  return (
    <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="sm:max-w-2xl max-h-[85vh] flex flex-col p-0 overflow-hidden">
        <DialogHeader className="flex-shrink-0 px-5 pt-4 pb-0">
          <DialogTitle className="text-base">{item.title}</DialogTitle>
          <DialogDescription className="flex items-center gap-2 mt-1">
            <Badge variant={item.type === 'broadcast' ? 'default' : 'secondary'} className="text-[10px]">
              {item.type === 'broadcast' ? '广播' : '定向'}
            </Badge>
            <span className="text-xs">发送者：{item.sentBy.name || item.sentBy.email}</span>
            <span className="text-xs">{new Date(item.createdAt).toLocaleString('zh-CN')}</span>
          </DialogDescription>
        </DialogHeader>

        {/* 统计数据 */}
        <div className="grid grid-cols-3 gap-3 px-5 py-3 border-b border-border">
          <div className="rounded-xl border border-border/60 p-3 text-center">
            <p className="text-2xl font-bold text-blue-500">{item._count.reads}</p>
            <p className="text-xs text-muted-foreground">已读次数</p>
          </div>
          <div className="rounded-xl border border-border/60 p-3 text-center">
            <p className="text-2xl font-bold text-purple-500">
              {item.type === 'broadcast' ? '全部' : item._count.targets}
            </p>
            <p className="text-xs text-muted-foreground">目标用户</p>
          </div>
          <div className="rounded-xl border border-border/60 p-3 text-center">
            <p className="text-lg font-bold text-emerald-500 leading-tight">
              {new Date(item.createdAt).toLocaleDateString('zh-CN')}
            </p>
            <p className="text-xs text-muted-foreground">创建日期</p>
          </div>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
          {item.imageUrl && (
            <NotificationStickerPreview src={item.imageUrl} alt={item.title} />
          )}
          <MarkdownRenderer content={item.content} />
        </div>
      </DialogContent>
    </Dialog>
  )
}

// ========== 编辑通知弹窗 ==========
function EditNotificationDialog({
  item, open, onClose, onSaved,
}: {
  item: AdminNotificationItem | null; open: boolean; onClose: () => void; onSaved: () => void
}) {
  const colorMode = useMarkdownColorMode()
  const [title, setTitle] = useState('')
  const [content, setContent] = useState('')
  const [type, setType] = useState<'broadcast' | 'targeted'>('broadcast')
  const [isSpecial, setIsSpecial] = useState(false)
  const [imageUrl, setImageUrl] = useState('')
  const [saving, setSaving] = useState(false)
  const [uploadingEditImage, setUploadingEditImage] = useState(false)
  const editImageInputRef = useRef<HTMLInputElement>(null)
  const [searchKeyword, setSearchKeyword] = useState('')
  const [searchResults, setSearchResults] = useState<SearchUserResult[]>([])
  const [selectedUsers, setSelectedUsers] = useState<SearchUserResult[]>([])
  const [searching, setSearching] = useState(false)

  const handleEditImageUpload = async (file: File) => {
    if (!file.type.startsWith('image/')) return
    setUploadingEditImage(true)
    try {
      const { url } = await uploadNotificationImage(file)
      setImageUrl(url)
      toast.success('活动图片上传成功')
    } catch {
      toast.error('活动图片上传失败，请重试')
    } finally { setUploadingEditImage(false) }
  }

  useEffect(() => {
    if (!item) return
    setTitle(item.title)
    setContent(item.content)
    setType(item.type)
    setIsSpecial(item.isSpecial ?? false)
    setImageUrl(item.imageUrl ?? '')
    setSearchKeyword('')
    setSearchResults([])
    setSelectedUsers([])
    void getNotification(item.id)
      .then((detail) => setSelectedUsers(detail.targets.map((target) => target.user)))
      .catch(() => setSelectedUsers([]))
  }, [item])

  const handleSearchUsers = async () => {
    if (!searchKeyword.trim()) return
    setSearching(true)
    try {
      const results = await searchUsers(searchKeyword.trim())
      setSearchResults(results.filter((user) => !selectedUsers.some((selected) => selected.id === user.id)))
    } catch {
      setSearchResults([])
    } finally {
      setSearching(false)
    }
  }

  const handleSave = async () => {
    if (!item || !title.trim() || !content.trim() || (type === 'targeted' && selectedUsers.length === 0)) return
    setSaving(true)
    try {
      await updateNotification(item.id, {
        title: title.trim(),
        content: content.trim(),
        type,
        targetUserIds: type === 'targeted' ? selectedUsers.map((user) => user.id) : [],
        isSpecial,
        imageUrl: imageUrl || null,
      })
      onSaved()
      onClose()
    } catch {} finally { setSaving(false) }
  }

  if (!item) return null
  return (
    <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="sm:max-w-5xl max-h-[90vh] flex flex-col p-0">
        <DialogHeader className="flex-shrink-0 px-6 pt-5 pb-0">
          <DialogTitle>编辑通知</DialogTitle>
          <DialogDescription>修改通知的标题、内容和发送范围</DialogDescription>
        </DialogHeader>
        <div className="flex-1 space-y-4 overflow-y-auto px-6 py-4">
          <NotificationAiWriter onGenerated={(title, content) => { setTitle(title); setContent(content) }} />
          <div className="space-y-1.5">
            <label className="text-xs font-medium">标题</label>
            <Input placeholder="通知标题" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={100} className={noRingInput} />
          </div>
          <div className="space-y-1.5">
            <label className="text-xs font-medium">内容（Markdown）</label>
            <div data-color-mode={colorMode} className="[&_.w-md-editor]:shadow-none [&_.w-md-editor]:border [&_.w-md-editor]:border-border [&_.w-md-editor]:rounded-lg">
              <MDEditor value={content} onChange={(val) => setContent(val || '')} height={300} preview="live" visibleDragbar={false} hideToolbar={false} />
            </div>
          </div>
          {/* 活动贴图 */}
          <div className="space-y-1.5">
            <label className="text-xs font-medium">首页活动贴图（可选）</label>
            <p className="text-[11px] text-muted-foreground">
              建议上传透明底 PNG/WebP；首页会按贴纸浮层展示，不规则边缘由素材透明度决定。
            </p>
            {imageUrl ? (
              <div className="relative">
                <NotificationStickerPreview src={imageUrl} alt="活动贴图预览" />
                <button
                  type="button"
                  onClick={() => setImageUrl('')}
                  className="absolute right-2 top-2 z-10 flex size-6 items-center justify-center rounded-full bg-black/40 text-white backdrop-blur-sm transition-colors hover:bg-black/60"
                >
                  <X className="size-3.5" />
                </button>
              </div>
            ) : (
              <>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-8 gap-1.5 text-xs"
                  disabled={uploadingEditImage}
                  onClick={() => editImageInputRef.current?.click()}
                >
                  {uploadingEditImage ? (
                    <Loader2 className="size-3.5 animate-spin" />
                  ) : (
                    <ImageIcon className="size-3.5" />
                  )}
                  {uploadingEditImage ? '上传中...' : '上传贴图'}
                </Button>
                <input
                  ref={editImageInputRef}
                  type="file"
                  accept="image/png,image/webp,image/jpeg,image/*"
                  className="hidden"
                  onChange={(e) => { const f = e.target.files?.[0]; if (f) handleEditImageUpload(f); e.target.value = '' }}
                />
              </>
            )}
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-medium">发送范围</label>
            <div className="flex rounded-lg bg-muted p-0.5">
              {([{ value: 'broadcast' as const, label: '全部用户', icon: Globe }, { value: 'targeted' as const, label: '指定用户', icon: Users }]).map(({ value, label, icon: Icon }) => (
                <button key={value} type="button" onClick={() => setType(value)}
                  className={cn('flex flex-1 items-center justify-center gap-1.5 rounded-md py-2 text-xs font-medium transition-all',
                    type === value ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground')}>
                  <Icon className="h-3.5 w-3.5" />{label}
                </button>
              ))}
            </div>
          </div>
          {type === 'targeted' && (
            <div className="space-y-2">
              <div className="flex gap-2">
                <div className="relative flex-1">
                  <Search className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
                  <Input placeholder="搜索用户邮箱或姓名..." value={searchKeyword} onChange={(e) => setSearchKeyword(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && handleSearchUsers()} className={cn('pl-8 h-8 text-xs', noRingInput)} />
                </div>
                <Button size="sm" onClick={handleSearchUsers} disabled={searching} className="h-8 text-xs">{searching ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : '搜索'}</Button>
              </div>
              {selectedUsers.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {selectedUsers.map((user) => <Badge key={user.id} variant="secondary" className="gap-1 pr-1 text-xs">{user.name || user.email}<button type="button" onClick={() => setSelectedUsers((prev) => prev.filter((selected) => selected.id !== user.id))}><X className="h-3 w-3" /></button></Badge>)}
                </div>
              )}
              {searchResults.length > 0 && (
                <div className="rounded-lg border border-border/60 max-h-40 overflow-y-auto">
                  {searchResults.map((user) => <button key={user.id} type="button" onClick={() => { setSelectedUsers((prev) => [...prev, user]); setSearchResults((prev) => prev.filter((result) => result.id !== user.id)) }} className="flex w-full items-center gap-2 px-3 py-2 text-sm hover:bg-muted transition-colors border-b border-border/40 last:border-b-0"><UserPlus className="h-3.5 w-3.5 text-muted-foreground" /><span>{user.name || user.email}</span><span className="text-xs text-muted-foreground">{user.email}</span></button>)}
                </div>
              )}
            </div>
          )}
          <div className="flex items-center gap-3 rounded-lg border border-amber-500/20 bg-amber-500/[0.04] px-4 py-3">
            <Megaphone className="size-4 text-amber-500" />
            <div className="flex-1">
              <p className="text-sm font-medium">特殊消息</p>
              <p className="text-[11px] text-muted-foreground">首页弹出贴图/横幅，查看后自动消失</p>
            </div>
            <button
              type="button"
              onClick={() => setIsSpecial(!isSpecial)}
              className={cn(
                'relative inline-flex h-5 w-9 shrink-0 rounded-full transition-colors',
                isSpecial ? 'bg-amber-500' : 'bg-muted-foreground/25',
              )}
            >
              <span className={cn(
                'absolute top-0.5 size-4 rounded-full bg-white shadow-sm transition-transform',
                isSpecial ? 'translate-x-[1.125rem]' : 'translate-x-0.5',
              )} />
            </button>
          </div>
        </div>
        <DialogFooter className="flex-shrink-0 px-6 pb-5 pt-2">
          <Button variant="outline" onClick={onClose}>取消</Button>
          <Button onClick={handleSave} disabled={saving || !title.trim() || !content.trim() || (type === 'targeted' && selectedUsers.length === 0)}>
            {saving ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Pencil className="mr-2 h-4 w-4" />}保存修改
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

// ========== 主页面 ==========
export function AdminNotificationsPage() {
  const navigate = useNavigate()
  const { session } = useAuth()
  const colorMode = useMarkdownColorMode()

  const { searchParams, updateQuery } = useAdminQueryPatch()
  const page = readQueryInt(searchParams.get('page'), 1)
  const pageSize = readQueryInt(searchParams.get('pageSize'), 10)
  const keyword = readQueryText(searchParams.get('q'))
  const filterUserId = readQueryText(searchParams.get('userId'))
  const [data, setData] = useState<AdminNotificationItem[]>([])
  const [loading, setLoading] = useState(true)
  const [total, setTotal] = useState(0)

  // Search
  const [searchInput, setSearchInput] = useState(keyword)

  // User filter
  const [filterUserName, setFilterUserName] = useState(() => readQueryText(searchParams.get('userName')))
  const [filterUserInput, setFilterUserInput] = useState('')
  const [filterUserResults, setFilterUserResults] = useState<SearchUserResult[]>([])
  const [filterUserSearching, setFilterUserSearching] = useState(false)
  const [filterUserPopoverOpen, setFilterUserPopoverOpen] = useState(false)

  // Stats
  const [stats, setStats] = useState<NotificationStats | null>(null)

  // Create
  const [createOpen, setCreateOpen] = useState(false)
  const [sending, setSending] = useState(false)
  const [formTitle, setFormTitle] = useState('')
  const [formContent, setFormContent] = useState('')
  const [formType, setFormType] = useState<'broadcast' | 'targeted'>('broadcast')
  const [formIsSpecial, setFormIsSpecial] = useState(false)
  const [formImageUrl, setFormImageUrl] = useState('')
  const [searchKeyword, setSearchKeyword] = useState('')
  const [searchResults, setSearchResults] = useState<SearchUserResult[]>([])
  const [selectedUsers, setSelectedUsers] = useState<SearchUserResult[]>([])
  const [searching, setSearching] = useState(false)
  const [uploadingImage, setUploadingImage] = useState(false)
  const [uploadingActivityImage, setUploadingActivityImage] = useState(false)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const activityImageInputRef = useRef<HTMLInputElement>(null)

  // View / Edit / Delete
  const [viewItem, setViewItem] = useState<AdminNotificationItem | null>(null)
  const [editItem, setEditItem] = useState<AdminNotificationItem | null>(null)
  const [deleteItem, setDeleteItem] = useState<AdminNotificationItem | null>(null)
  const [deleting, setDeleting] = useState(false)

  const fetchList = useCallback(async () => {
    setLoading(true)
    try {
      const result = await listNotifications({ page, pageSize, keyword: keyword || undefined, userId: filterUserId || undefined })
      setData(result.list)
      setTotal(result.total)
    } catch { setData([]) }
    finally { setLoading(false) }
  }, [page, pageSize, keyword, filterUserId])

  const fetchStats = useCallback(async () => {
    try { setStats(await getNotificationStats()) } catch {}
  }, [])

  useEffect(() => { fetchList() }, [fetchList])
  useEffect(() => { fetchStats() }, [fetchStats])
  useEffect(() => { setSearchInput(keyword) }, [keyword])
  useEffect(() => {
    const name = readQueryText(searchParams.get('userName'))
    if (name) setFilterUserName(name)
    if (!filterUserId) setFilterUserName('')
  }, [filterUserId, searchParams])

  const handleSearch = () => {
    updateQuery({ q: searchInput, page: 1 }, { pageSize: '10' })
  }

  const handleSearchKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter') handleSearch()
  }

  const handleFilterUserSearch = async () => {
    if (!filterUserInput.trim()) return
    setFilterUserSearching(true)
    try {
      const results = await searchUsers(filterUserInput.trim())
      setFilterUserResults(results)
      setFilterUserPopoverOpen(true)
    } catch { setFilterUserResults([]) }
    finally { setFilterUserSearching(false) }
  }

  const selectFilterUser = (user: SearchUserResult) => {
    setFilterUserName(user.name || user.email)
    setFilterUserInput('')
    setFilterUserResults([])
    setFilterUserPopoverOpen(false)
    updateQuery({ userId: user.id, userName: user.name || user.email, page: 1 }, { pageSize: '10' })
  }

  const clearFilterUser = () => {
    setFilterUserName('')
    setFilterUserInput('')
    setFilterUserResults([])
    updateQuery({ userId: null, userName: null, page: 1 }, { pageSize: '10' })
  }

  const handleDelete = async () => {
    if (!deleteItem) return
    setDeleting(true)
    try {
      await deleteNotification(deleteItem.id)
      setDeleteItem(null)
      fetchList()
      fetchStats()
    } catch {} finally { setDeleting(false) }
  }

  // ----- Create helpers -----
  const handleImageFile = async (file: File) => {
    if (!file.type.startsWith('image/')) return
    setUploadingImage(true)
    try {
      const { url } = await uploadNotificationImage(file)
      setFormContent((prev) => prev + `\n![${file.name}](${url})\n`)
    } catch {} finally { setUploadingImage(false) }
  }

  const handleActivityImageUpload = async (file: File) => {
    if (!file.type.startsWith('image/')) return
    setUploadingActivityImage(true)
    try {
      const { url } = await uploadNotificationImage(file)
      setFormImageUrl(url)
      toast.success('活动图片上传成功')
    } catch {
      toast.error('活动图片上传失败，请重试')
    } finally { setUploadingActivityImage(false) }
  }

  const handleEditorPaste = useCallback(async (e: React.ClipboardEvent) => {
    const items = e.clipboardData?.items
    if (!items) return
    for (let i = 0; i < items.length; i++) {
      if (items[i].type.startsWith('image/')) {
        e.preventDefault()
        const file = items[i].getAsFile()
        if (file) await handleImageFile(file)
        return
      }
    }
  }, [])

  const handleSearchUsers = async () => {
    if (!searchKeyword.trim()) return
    setSearching(true)
    try {
      const results = await searchUsers(searchKeyword.trim())
      setSearchResults(results.filter((u) => !selectedUsers.find((s) => s.id === u.id)))
    } catch { setSearchResults([]) }
    finally { setSearching(false) }
  }

  const addUser = (user: SearchUserResult) => {
    setSelectedUsers((prev) => [...prev, user])
    setSearchResults((prev) => prev.filter((u) => u.id !== user.id))
  }

  const removeUser = (userId: string) => {
    setSelectedUsers((prev) => prev.filter((u) => u.id !== userId))
  }

  const handleCreate = async () => {
    if (!formTitle.trim() || !formContent.trim()) return
    setSending(true)
    try {
      await createNotification({ title: formTitle.trim(), content: formContent.trim(), type: formType, targetUserIds: formType === 'targeted' ? selectedUsers.map((u) => u.id) : undefined, isSpecial: formIsSpecial, imageUrl: formImageUrl || undefined })
      setCreateOpen(false); resetForm(); fetchList(); fetchStats()
    } catch {} finally { setSending(false) }
  }

  const resetForm = () => {
    setFormTitle(''); setFormContent(''); setFormType('broadcast'); setFormIsSpecial(false); setFormImageUrl(''); setSelectedUsers([]); setSearchKeyword(''); setSearchResults([])
  }

  if (session && session.user.role !== 'admin') {
    return (
      <div className="flex flex-col items-center py-20 text-center">
        <p className="text-lg font-semibold text-muted-foreground">需要管理员权限</p>
        <Button variant="outline" className="mt-4" onClick={() => navigate('/')}><ArrowLeft className="mr-2 h-4 w-4" />返回首页</Button>
      </div>
    )
  }

  return (
    <div className="space-y-6">
      {/* 头部 */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">消息通知管理</h1>
          <p className="text-sm text-muted-foreground">创建和管理系统通知</p>
        </div>
        <Button onClick={() => { resetForm(); setCreateOpen(true) }}><Plus className="mr-2 h-4 w-4" />新建通知</Button>
      </div>

      {/* 统计卡片 */}
      <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
        <Card className="shadow-none">
          <CardContent className="p-4">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-blue-500/10">
                <Megaphone className="h-5 w-5 text-blue-500" />
              </div>
              <div>
                <p className="text-2xl font-bold">{stats?.total ?? '--'}</p>
                <p className="text-xs text-muted-foreground">通知总数</p>
              </div>
            </div>
          </CardContent>
        </Card>
        <Card className="shadow-none">
          <CardContent className="p-4">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-500/10">
                <Globe className="h-5 w-5 text-emerald-500" />
              </div>
              <div>
                <p className="text-2xl font-bold">{stats?.broadcast ?? '--'}</p>
                <p className="text-xs text-muted-foreground">广播通知</p>
              </div>
            </div>
          </CardContent>
        </Card>
        <Card className="shadow-none">
          <CardContent className="p-4">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-purple-500/10">
                <Target className="h-5 w-5 text-purple-500" />
              </div>
              <div>
                <p className="text-2xl font-bold">{stats?.targeted ?? '--'}</p>
                <p className="text-xs text-muted-foreground">定向通知</p>
              </div>
            </div>
          </CardContent>
        </Card>
        <Card className="shadow-none">
          <CardContent className="p-4">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-amber-500/10">
                <MessageSquare className="h-5 w-5 text-amber-500" />
              </div>
              <div>
                <p className="text-2xl font-bold">{stats?.totalReads ?? '--'}</p>
                <p className="text-xs text-muted-foreground">总阅读数</p>
              </div>
            </div>
          </CardContent>
        </Card>
      </div>

      {/* 搜索栏 */}
      <div className="admin-filters flex items-center gap-3 flex-wrap">
        <div className="relative flex-1 max-w-sm">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            placeholder="搜索通知标题或内容..."
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            onKeyDown={handleSearchKeyDown}
            className="pl-9"
          />
        </div>
        {/* 用户过滤 */}
        <Popover open={filterUserPopoverOpen} onOpenChange={setFilterUserPopoverOpen}>
          <PopoverTrigger asChild>
            <div className="relative flex-1 max-w-[200px]">
              <Users className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                placeholder="按用户过滤..."
                value={filterUserInput}
                onChange={(e) => {
                  setFilterUserInput(e.target.value)
                  if (e.target.value.trim()) {
                    setFilterUserPopoverOpen(true)
                  }
                }}
                onKeyDown={(e) => e.key === 'Enter' && handleFilterUserSearch()}
                className="pl-9"
              />
            </div>
          </PopoverTrigger>
          <PopoverContent className="w-[280px] p-0" align="start" sideOffset={4} onOpenAutoFocus={(e) => e.preventDefault()}>
            {filterUserSearching ? (
              <div className="flex items-center justify-center py-4"><Loader2 className="h-4 w-4 animate-spin text-muted-foreground" /></div>
            ) : filterUserResults.length > 0 ? (
              <div className="max-h-[200px] overflow-y-auto">
                {filterUserResults.map((user) => (
                  <button
                    key={user.id}
                    type="button"
                    onClick={() => selectFilterUser(user)}
                    className="flex w-full items-center gap-2 px-3 py-2 text-sm hover:bg-muted transition-colors"
                  >
                    <span className="font-medium">{user.name || '未命名'}</span>
                    <span className="text-xs text-muted-foreground truncate">{user.email}</span>
                  </button>
                ))}
              </div>
            ) : filterUserInput.trim() ? (
              <div className="flex items-center justify-between px-3 py-2">
                <span className="text-xs text-muted-foreground">按 Enter 搜索用户</span>
                <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={handleFilterUserSearch}>搜索</Button>
              </div>
            ) : (
              <div className="px-3 py-2 text-xs text-muted-foreground">输入用户名或邮箱搜索</div>
            )}
          </PopoverContent>
        </Popover>
        <Button onClick={handleSearch} size="sm">搜索</Button>
        {(keyword || filterUserId) && (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              setSearchInput('')
              clearFilterUser()
              updateQuery({ q: null, page: 1 }, { pageSize: '10' })
            }}
          >
            清除
          </Button>
        )}
      </div>

      {/* 当前过滤条件提示 */}
      {filterUserId && (
        <div className="flex items-center gap-2">
          <Badge variant="secondary" className="gap-1.5">
            <Users className="h-3 w-3" />
            用户：{filterUserName}
            <button type="button" onClick={clearFilterUser}><X className="h-3 w-3" /></button>
          </Badge>
          <span className="text-xs text-muted-foreground">
            显示该用户收到的广播及定向通知
          </span>
        </div>
      )}

      {/* 表格卡片 */}
      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-base">通知列表</CardTitle></CardHeader>
        <CardContent className="p-0">
          {loading ? (
            <div className="space-y-2 p-4">{[1,2,3].map((i) => <Skeleton key={i} className="h-20 w-full" />)}</div>
          ) : data.length === 0 ? (
            <div className="flex flex-col items-center py-16 text-muted-foreground">
              <Bell className="h-12 w-12 opacity-20" />
              <p className="mt-4 text-sm font-medium">{keyword ? '没有匹配的通知' : '暂无通知'}</p>
              <p className="mt-1 text-xs text-muted-foreground/60">
                {keyword ? '尝试更换搜索关键词' : '创建通知后会显示在这里'}
              </p>
            </div>
          ) : (
            <div className="divide-y divide-border">
              {data.map((item) => (
                <div key={item.id} className="px-4 py-3 flex items-start justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <p className="text-sm font-semibold">{item.title}</p>
                      <Badge variant={item.type === 'broadcast' ? 'default' : 'secondary'} className="text-[10px]">
                        {item.type === 'broadcast' ? <Globe className="mr-0.5 h-3 w-3 inline" /> : <Users className="mr-0.5 h-3 w-3 inline" />}
                        {item.type === 'broadcast' ? '广播' : '定向'}
                      </Badge>
                      {item.isSpecial && (
                        <Badge variant="outline" className="text-[10px] border-amber-500/40 text-amber-600">
                          <Megaphone className="mr-0.5 h-3 w-3 inline" />特殊
                        </Badge>
                      )}
                    </div>
                    <p className="mt-0.5 text-xs text-muted-foreground line-clamp-1">
                      {item.content.replace(/[#*`>\[\]()!\-]/g, '').substring(0, 100)}
                    </p>
                    <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] text-muted-foreground/60">
                      <span className="inline-flex items-center gap-1">
                        <span className="font-medium text-muted-foreground/80">类型：</span>
                        {item.type === 'broadcast' ? '广播通知（全部用户）' : '定向通知'}
                      </span>
                      <span className="inline-flex items-center gap-1">
                        <span className="font-medium text-muted-foreground/80">发起人：</span>
                        {item.sentBy.name || item.sentBy.email}
                      </span>
                      {item.type === 'targeted' && item.targets && item.targets.length > 0 && (
                        <span className="inline-flex items-center gap-1">
                          <span className="font-medium text-muted-foreground/80">接收人：</span>
                          <span className="truncate max-w-[200px]">
                            {item.targets.map((t) => t.user.name || t.user.email).join('、')}
                            {item._count.targets > item.targets.length && ` 等${item._count.targets}人`}
                          </span>
                        </span>
                      )}
                      {item.type === 'targeted' && (!item.targets || item.targets.length === 0) && (
                        <span className="inline-flex items-center gap-1">
                          <span className="font-medium text-muted-foreground/80">接收人：</span>
                          {item._count.targets} 人
                        </span>
                      )}
                      <span>阅读 {item._count.reads}</span>
                      <span>{new Date(item.createdAt).toLocaleDateString('zh-CN')}</span>
                    </div>
                  </div>
                  {/* 操作按钮 */}
                  <div className="flex items-center gap-1 flex-shrink-0">
                    <Button variant="ghost" size="sm" className="h-7 px-2 text-xs" onClick={() => setViewItem(item)}>
                      <Eye className="h-3.5 w-3.5 mr-1" />查看
                    </Button>
                    <Button variant="ghost" size="sm" className="h-7 px-2 text-xs" onClick={() => setEditItem(item)}>
                      <Pencil className="h-3.5 w-3.5 mr-1" />编辑
                    </Button>
                    <Button variant="ghost" size="sm" className="h-7 px-2 text-xs text-destructive hover:text-destructive hover:bg-destructive/10" onClick={() => setDeleteItem(item)}>
                      <Trash2 className="h-3.5 w-3.5 mr-1" />删除
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* 分页 */}
          {total > 0 && (
            <AdminPagination total={total} page={page} pageSize={pageSize} onPageChange={(nextPage) => updateQuery({ page: nextPage }, { pageSize: '10' })}
              onPageSizeChange={(size) => updateQuery({ pageSize: size, page: 1 }, { pageSize: '10' })} />
          )}
        </CardContent>
      </Card>

      {/* ====== 新建通知 ====== */}
      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent className="sm:max-w-5xl max-h-[92vh] flex flex-col p-0">
          <DialogHeader className="flex-shrink-0 px-6 pt-5 pb-0">
            <DialogTitle>新建通知</DialogTitle>
            <DialogDescription>向用户发送系统通知，支持 Markdown 与图片嵌入</DialogDescription>
          </DialogHeader>
          <div className="flex-1 space-y-4 overflow-y-auto px-6 py-4">
            <NotificationAiWriter isSpecial={formIsSpecial} onGenerated={(title, content) => { setFormTitle(title); setFormContent(content) }} />
            <div className="space-y-1.5">
              <label className="text-xs font-medium">标题</label>
              <Input placeholder="通知标题" value={formTitle} onChange={(e) => setFormTitle(e.target.value)} maxLength={100} className={noRingInput} />
            </div>
            <div className="space-y-1.5" onPaste={handleEditorPaste}>
              <div className="flex items-center justify-between">
                <label className="text-xs font-medium">内容（Markdown）</label>
                <div className="flex items-center gap-1.5">
                  {uploadingImage && <span className="text-[10px] text-muted-foreground flex items-center gap-1"><Loader2 className="h-3 w-3 animate-spin" />上传中...</span>}
                  <Button type="button" variant="ghost" size="sm" className="h-6 gap-1 text-[10px] text-muted-foreground hover:text-foreground" onClick={() => fileInputRef.current?.click()} disabled={uploadingImage}>
                    <ImageIcon className="h-3 w-3" />上传图片
                  </Button>
                  <ImageLibraryPopover onSelect={(url, filename) => setFormContent((prev) => prev + `\n![${filename}](${url})\n`)} />
                </div>
              </div>
              <input ref={fileInputRef} type="file" accept="image/*" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) handleImageFile(f); e.target.value = '' }} />
              <div data-color-mode={colorMode} className="[&_.w-md-editor]:shadow-none [&_.w-md-editor]:border [&_.w-md-editor]:border-border [&_.w-md-editor]:rounded-lg [&_.w-md-editor-toolbar]:rounded-t-lg [&_.w-md-editor-text-pre>code]:!text-sm [&_.w-md-editor-text-input]:!text-sm">
                <MDEditor value={formContent} onChange={(val) => setFormContent(val || '')} height={360} preview="live" visibleDragbar={false} hideToolbar={false} />
              </div>
            </div>
            {/* 活动贴图 */}
            <div className="space-y-1.5">
              <label className="text-xs font-medium">首页活动贴图（可选）</label>
              <p className="text-[11px] text-muted-foreground">
                建议上传透明底 PNG/WebP；开启「特殊消息」后会在用户首页以贴纸浮层展示。
              </p>
              {formImageUrl ? (
                <div className="relative">
                  <NotificationStickerPreview src={formImageUrl} alt="活动贴图预览" />
                  <button
                    type="button"
                    onClick={() => setFormImageUrl('')}
                    className="absolute right-2 top-2 z-10 flex size-6 items-center justify-center rounded-full bg-black/40 text-white backdrop-blur-sm transition-colors hover:bg-black/60"
                  >
                    <X className="size-3.5" />
                  </button>
                </div>
              ) : (
                <>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-8 gap-1.5 text-xs"
                    disabled={uploadingActivityImage}
                    onClick={() => activityImageInputRef.current?.click()}
                  >
                    {uploadingActivityImage ? (
                      <Loader2 className="size-3.5 animate-spin" />
                    ) : (
                      <ImageIcon className="size-3.5" />
                    )}
                    {uploadingActivityImage ? '上传中...' : '上传贴图'}
                  </Button>
                  <input
                    ref={activityImageInputRef}
                    type="file"
                    accept="image/png,image/webp,image/jpeg,image/*"
                    className="hidden"
                    onChange={(e) => { const f = e.target.files?.[0]; if (f) handleActivityImageUpload(f); e.target.value = '' }}
                  />
                </>
              )}
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-medium">发送范围</label>
              <div className="flex rounded-lg bg-muted p-0.5">
                {([{ value: 'broadcast' as const, label: '全部用户', icon: Globe }, { value: 'targeted' as const, label: '指定用户', icon: Users }]).map(({ value, label, icon: Icon }) => (
                  <button key={value} type="button" onClick={() => setFormType(value)}
                    className={cn('flex flex-1 items-center justify-center gap-1.5 rounded-md py-2 text-xs font-medium transition-all', formType === value ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground')}>
                    <Icon className="h-3.5 w-3.5" />{label}
                  </button>
                ))}
              </div>
            </div>
            {formType === 'targeted' && (
              <div className="space-y-2">
                <div className="flex gap-2">
                  <div className="relative flex-1"><Search className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
                    <Input placeholder="搜索用户邮箱或姓名..." value={searchKeyword} onChange={(e) => setSearchKeyword(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && handleSearchUsers()} className={cn('pl-8 h-8 text-xs', noRingInput)} />
                  </div>
                  <Button size="sm" onClick={handleSearchUsers} disabled={searching} className="h-8 text-xs">{searching ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : '搜索'}</Button>
                </div>
                {selectedUsers.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {selectedUsers.map((u) => (<Badge key={u.id} variant="secondary" className="gap-1 pr-1 text-xs">{u.name || u.email}<button type="button" onClick={() => removeUser(u.id)}><X className="h-3 w-3" /></button></Badge>))}
                  </div>
                )}
                {searchResults.length > 0 && (
                  <div className="rounded-lg border border-border/60 max-h-40 overflow-y-auto">
                    {searchResults.map((u) => (<button key={u.id} type="button" onClick={() => addUser(u)} className="flex w-full items-center gap-2 px-3 py-2 text-sm hover:bg-muted transition-colors border-b border-border/40 last:border-b-0"><UserPlus className="h-3.5 w-3.5 text-muted-foreground" /><span>{u.name || u.email}</span><span className="text-xs text-muted-foreground">{u.email}</span></button>))}
                  </div>
                )}
              </div>
            )}
            <div className="flex items-center gap-3 rounded-lg border border-amber-500/20 bg-amber-500/[0.04] px-4 py-3">
              <Megaphone className="size-4 text-amber-500" />
              <div className="flex-1">
                <p className="text-sm font-medium">特殊消息</p>
                <p className="text-[11px] text-muted-foreground">设为特殊消息后，用户首页会出现贴图浮层或横幅，查看后自动消失</p>
              </div>
              <button
                type="button"
                onClick={() => setFormIsSpecial(!formIsSpecial)}
                className={cn(
                  'relative inline-flex h-5 w-9 shrink-0 rounded-full transition-colors',
                  formIsSpecial ? 'bg-amber-500' : 'bg-muted-foreground/25',
                )}
              >
                <span className={cn(
                  'absolute top-0.5 size-4 rounded-full bg-white shadow-sm transition-transform',
                  formIsSpecial ? 'translate-x-[1.125rem]' : 'translate-x-0.5',
                )} />
              </button>
            </div>
          </div>
          <DialogFooter className="flex-shrink-0 px-6 pb-5 pt-2">
            <Button variant="outline" onClick={() => setCreateOpen(false)}>取消</Button>
            <Button onClick={handleCreate} disabled={sending || !formTitle.trim() || !formContent.trim() || (formType === 'targeted' && selectedUsers.length === 0)}>{sending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Send className="mr-2 h-4 w-4" />}发送通知</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ====== 查看 / 编辑 / 删除 弹窗 ====== */}
      <ViewNotificationDialog item={viewItem} open={!!viewItem} onClose={() => setViewItem(null)} />

      <EditNotificationDialog item={editItem} open={!!editItem} onClose={() => setEditItem(null)} onSaved={() => { fetchList(); fetchStats() }} />

      <Dialog open={!!deleteItem} onOpenChange={(v) => !v && setDeleteItem(null)}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>确认删除</DialogTitle>
            <DialogDescription>确定要删除通知「{deleteItem?.title}」吗？此操作不可撤销。</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDeleteItem(null)}>取消</Button>
            <Button variant="destructive" onClick={handleDelete} disabled={deleting}>{deleting ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Trash2 className="mr-2 h-4 w-4" />}确认删除</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
