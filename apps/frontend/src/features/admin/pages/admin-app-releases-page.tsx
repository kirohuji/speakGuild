import { useCallback, useEffect, useState } from 'react'
import { CheckCircle2, Download, Loader2, PackagePlus, Pencil, Power, PowerOff, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { FileUploadField } from '@/features/admin/components/file-upload-field'
import { ReleaseStatisticsDialog } from '@/features/admin/components/release-statistics-dialog'
import { del, get, patch, post } from '@/lib/request'

type Platform = 'android' | 'windows' | 'mac_arm64' | 'mac_x64'

interface AppRelease {
  id: string
  platform: Platform
  version: string
  versionCode: number | null
  assetId: string
  enabled: boolean
  releaseNotes: string | null
  createdAt: string
  asset: { id: string; filename: string; size: number; mimeType: string }
}

const platforms: Array<{ value: Platform; label: string; accept: string }> = [
  { value: 'android', label: 'Android', accept: '.apk' },
  { value: 'windows', label: 'Windows', accept: '.exe' },
  { value: 'mac_arm64', label: 'macOS · Apple 芯片', accept: '.dmg' },
  { value: 'mac_x64', label: 'macOS · Intel', accept: '.dmg' },
]

const platformLabel = (value: Platform) => platforms.find((item) => item.value === value)?.label || value
const fileSize = (bytes: number) => bytes >= 1024 * 1024
  ? `${(bytes / 1024 / 1024).toFixed(1)} MB`
  : `${Math.ceil(bytes / 1024)} KB`

function ReleaseDialog({
  release,
  open,
  onOpenChange,
  onSaved,
}: {
  release: AppRelease | null
  open: boolean
  onOpenChange: (open: boolean) => void
  onSaved: () => void
}) {
  const [platform, setPlatform] = useState<Platform>('android')
  const [version, setVersion] = useState('')
  const [versionCode, setVersionCode] = useState('')
  const [assetId, setAssetId] = useState('')
  const [enabled, setEnabled] = useState(true)
  const [releaseNotes, setReleaseNotes] = useState('')
  const [saving, setSaving] = useState(false)
  const selectedPlatform = platforms.find((item) => item.value === platform)!

  useEffect(() => {
    setPlatform(release?.platform || 'android')
    setVersion(release?.version || '')
    setVersionCode(release?.versionCode ? String(release.versionCode) : '')
    setAssetId(release?.assetId || '')
    setEnabled(release?.enabled ?? true)
    setReleaseNotes(release?.releaseNotes || '')
  }, [release, open])

  const save = async () => {
    if (!release && !/^\d+\.\d+\.\d+$/.test(version)) {
      toast.error('版本号必须是 x.y.z')
      return
    }
    if (!assetId) {
      toast.error('请先上传安装包')
      return
    }
    if (platform === 'android' && (!versionCode || Number(versionCode) < 1)) {
      toast.error('Android 必须填写递增的 versionCode')
      return
    }
    setSaving(true)
    try {
      const data = {
        assetId,
        versionCode: platform === 'android' ? Number(versionCode) : undefined,
        enabled,
        releaseNotes: releaseNotes || undefined,
      }
      if (release) await patch(`/admin/app-releases/${release.id}`, data)
      else await post('/admin/app-releases', { ...data, platform, version })
      toast.success(enabled ? '已保存并设为当前下载版本' : '安装包记录已保存')
      onSaved()
      onOpenChange(false)
    } catch (error: any) {
      toast.error(error?.message || '保存失败')
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{release ? '编辑门户安装包' : '发布门户安装包'}</DialogTitle>
          <DialogDescription>这里维护原生安装文件，不会影响 OTA 热更新记录。</DialogDescription>
        </DialogHeader>
        <div className="grid gap-4 py-2 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="release-platform">平台</Label>
            <select
              id="release-platform"
              className="flex h-9 w-full rounded-md border border-input bg-background px-3 text-sm disabled:opacity-60"
              value={platform}
              disabled={Boolean(release)}
              onChange={(event) => setPlatform(event.target.value as Platform)}
            >
              {platforms.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}
            </select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="release-version">原生版本</Label>
            <Input id="release-version" value={version} disabled={Boolean(release)} placeholder="1.0.0" onChange={(event) => setVersion(event.target.value)} />
          </div>
          {platform === 'android' && (
            <div className="space-y-1.5 sm:col-span-2">
              <Label htmlFor="release-code">Android versionCode</Label>
              <Input id="release-code" type="number" min={1} value={versionCode} placeholder="必须大于历史最大值" onChange={(event) => setVersionCode(event.target.value)} />
            </div>
          )}
          <div className="space-y-2 sm:col-span-2">
            <Label>安装文件 ({selectedPlatform.accept})</Label>
            <FileUploadField
              value={assetId ? `asset://${assetId}` : ''}
              group="app_release"
              accept={selectedPlatform.accept}
              uploadLabel={`上传 ${selectedPlatform.accept}`}
              onUploaded={(_ref, id) => setAssetId(id)}
              onChange={(value) => { if (!value) setAssetId('') }}
            />
          </div>
          <div className="space-y-1.5 sm:col-span-2">
            <Label htmlFor="release-notes">发布说明（可选）</Label>
            <textarea id="release-notes" className="min-h-24 w-full rounded-md border border-input bg-background px-3 py-2 text-sm" value={releaseNotes} onChange={(event) => setReleaseNotes(event.target.value)} />
          </div>
          <div className="flex items-center justify-between rounded-lg border bg-muted/20 p-3 sm:col-span-2">
            <div>
              <Label>作为当前对外版本</Label>
              <p className="mt-0.5 text-xs text-muted-foreground">启用后会自动下架该平台原来的版本。</p>
            </div>
            <Switch checked={enabled} onCheckedChange={setEnabled} />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>取消</Button>
          <Button onClick={save} disabled={saving}>
            {saving && <Loader2 className="mr-2 size-4 animate-spin" />}
            保存
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export function AdminAppReleasesPage() {
  const [items, setItems] = useState<AppRelease[]>([])
  const [loading, setLoading] = useState(true)
  const [dialogOpen, setDialogOpen] = useState(false)
  const [editing, setEditing] = useState<AppRelease | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const result = await get<{ items: AppRelease[] }>('/admin/app-releases?pageSize=100')
      setItems(result.items)
    } catch (error: any) {
      toast.error(error?.message || '安装包列表加载失败')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { void load() }, [load])

  const toggle = async (release: AppRelease) => {
    try {
      await post(`/admin/app-releases/${release.id}/toggle`)
      toast.success(release.enabled ? '已下架' : '已设为当前下载版本')
      await load()
    } catch (error: any) {
      toast.error(error?.message || '操作失败')
    }
  }

  const remove = async (release: AppRelease) => {
    if (!window.confirm(`删除 ${platformLabel(release.platform)} v${release.version} 的发布记录？文件会保留。`)) return
    try {
      await del(`/admin/app-releases/${release.id}`)
      toast.success('发布记录已删除，安装文件仍保留')
      await load()
    } catch (error: any) {
      toast.error(error?.message || '删除失败')
    }
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <Download className="size-5 text-primary" />
            <h1 className="text-xl font-bold tracking-tight">门户安装包</h1>
          </div>
          <p className="mt-1 text-sm text-muted-foreground">维护 APK、EXE 与 DMG；每个平台最多一个当前对外版本。</p>
        </div>
        <Button onClick={() => { setEditing(null); setDialogOpen(true) }}>
          <PackagePlus className="mr-2 size-4" />发布安装包
        </Button>
      </div>

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {platforms.map((platform) => {
          const current = items.find((item) => item.platform === platform.value && item.enabled)
          return (
            <Card key={platform.value} className={current ? 'border-primary/30 bg-primary/[0.025]' : ''}>
              <CardHeader className="pb-2"><CardTitle className="text-sm">{platform.label}</CardTitle></CardHeader>
              <CardContent>
                {current ? (
                  <>
                    <div className="flex items-center gap-2"><CheckCircle2 className="size-4 text-emerald-500" /><span className="font-semibold">v{current.version}</span></div>
                    <p className="mt-1 truncate text-xs text-muted-foreground">{current.asset.filename}</p>
                  </>
                ) : <p className="text-sm text-muted-foreground">尚未开放</p>}
              </CardContent>
            </Card>
          )
        })}
      </div>

      <Card>
        <CardContent className="p-0">
          {loading ? (
            <div className="flex h-40 items-center justify-center"><Loader2 className="size-5 animate-spin text-muted-foreground" /></div>
          ) : items.length === 0 ? (
            <div className="py-16 text-center text-sm text-muted-foreground">还没有安装包记录</div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[850px] text-sm">
                <thead className="border-b bg-muted/30 text-left text-xs text-muted-foreground">
                  <tr><th className="px-4 py-3">平台 / 版本</th><th className="px-4 py-3">文件</th><th className="px-4 py-3">状态</th><th className="px-4 py-3">创建时间</th><th className="px-4 py-3 text-right">操作</th></tr>
                </thead>
                <tbody className="divide-y">
                  {items.map((release) => (
                    <tr key={release.id} className="hover:bg-muted/20">
                      <td className="px-4 py-3"><div className="font-medium">{platformLabel(release.platform)}</div><div className="mt-0.5 text-xs text-muted-foreground">v{release.version}{release.versionCode ? ` · code ${release.versionCode}` : ''}</div></td>
                      <td className="max-w-xs px-4 py-3"><div className="truncate" title={release.asset.filename}>{release.asset.filename}</div><div className="text-xs text-muted-foreground">{fileSize(release.asset.size)}</div></td>
                      <td className="px-4 py-3">{release.enabled ? <Badge className="bg-emerald-500/10 text-emerald-600 hover:bg-emerald-500/10">当前对外</Badge> : <Badge variant="secondary">已下架</Badge>}</td>
                      <td className="px-4 py-3 text-xs text-muted-foreground">{new Date(release.createdAt).toLocaleString('zh-CN')}</td>
                      <td className="px-4 py-3"><div className="flex justify-end gap-1">
                        <Button variant="ghost" size="icon" title={release.enabled ? '下架' : '设为当前'} onClick={() => void toggle(release)}>{release.enabled ? <PowerOff className="size-4 text-amber-500" /> : <Power className="size-4 text-emerald-500" />}</Button>
                        <ReleaseStatisticsDialog
                          kind="app-releases"
                          id={release.id}
                          label={`${platforms.find(({ value }) => value === release.platform)?.label ?? release.platform} v${release.version}`}
                        />
                        <Button variant="ghost" size="icon" title="编辑" onClick={() => { setEditing(release); setDialogOpen(true) }}><Pencil className="size-4" /></Button>
                        <Button variant="ghost" size="icon" title="删除记录" onClick={() => void remove(release)}><Trash2 className="size-4 text-destructive" /></Button>
                      </div></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>
      <ReleaseDialog release={editing} open={dialogOpen} onOpenChange={setDialogOpen} onSaved={() => void load()} />
    </div>
  )
}
