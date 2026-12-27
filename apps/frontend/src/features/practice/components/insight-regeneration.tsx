import { useEffect, useRef, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { toast } from 'sonner'
import i18n from '@/lib/i18n'
import { Button } from '@/components/ui/button'
import { useAuth } from '@/providers/auth-provider'
import { getCurrentSessionSnapshot } from '@/providers/auth-session'
import { useOnlineStatus } from '@/hooks/use-online-status'
import { post } from '@/lib/request'
import { showRequestError } from '@/lib/request-feedback'
import { cacheInsightContentPatch, readInsightContentPatch, resolveInsightContentId, type InsightContentKind, type InsightContentPatch } from '@/lib/offline/insight-content'
import { LEARNING_LIBRARY_CHANGED_EVENT } from '@/lib/offline/learning-content.repository'

export type InsightRegenerationPatch = InsightContentPatch & { meaning?: string }

export function useInsightRegeneration<T extends { kind: InsightContentKind; id: string }>(original: T, serverPreview = false) {
  const { session } = useAuth()
  const isAdmin = session?.user?.role === 'admin'
  const [edit, setEdit] = useState<{ identity: string; id: string; patch: InsightContentPatch } | null>(null)
  const identity = `${original.kind}:${original.id}`
  useEffect(() => {
    if (serverPreview) return
    // 管理员 regenerate 与用户内容纠错都会写入本地 patch；两侧都要能读到最新讲解/例句。
    let canceled = false
    const refresh = () => { void (async () => {
      const value = original as any
      const id = await resolveInsightContentId(original.kind, original.id, value.word ?? value.text ?? value.pattern)
      const patch = await readInsightContentPatch(original.kind, id)
      if (!canceled) setEdit({ identity, id, patch })
    })().catch(() => {}) }
    refresh()
    window.addEventListener(LEARNING_LIBRARY_CHANGED_EVENT, refresh)
    return () => { canceled = true; window.removeEventListener(LEARNING_LIBRARY_CHANGED_EVENT, refresh) }
  }, [identity, original, serverPreview])
  return {
    item: !serverPreview && edit?.identity === identity ? { ...original, id: edit.id, ...edit.patch } as T : original,
    isAdmin,
    onUpdated: (patch: InsightContentPatch) => setEdit(previous => ({
      identity,
      id: previous?.identity === identity ? previous.id : original.id,
      patch: { ...(previous?.identity === identity ? previous.patch : {}), ...patch },
    })),
  }
}

export function InsightRegenerateButton({ item, field, onUpdated, serverPreview = false }: {
  item: { kind: InsightContentKind; id: string }; field: string; onUpdated: (patch: InsightRegenerationPatch) => void; serverPreview?: boolean
}) {
  const { session } = useAuth()
  if (session?.user?.role !== 'admin' || !(['description', 'examples'].includes(field) || (serverPreview && field === 'meaning'))) return null
  return <AdminInsightRegenerateButton item={item} field={field} onUpdated={onUpdated} owner={session.user.id} serverPreview={serverPreview} />
}

function AdminInsightRegenerateButton({ item, field, onUpdated, owner, serverPreview }: {
  item: { kind: InsightContentKind; id: string }; field: string; onUpdated: (patch: InsightRegenerationPatch) => void; owner: string; serverPreview: boolean
}) {
  const online = useOnlineStatus()
  const [busy, setBusy] = useState(false)
  const working = useRef(false)
  const identity = `${item.kind}:${item.id}`
  const current = useRef(identity)
  current.current = identity
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  const label = field === 'meaning' ? '重新生成中文释义' : field === 'description' ? '重新生成讲解' : '重新生成例句'
  const regenerate = async () => {
    if (!online || working.current) return
    working.current = true; setBusy(true)
    let saved = false
    try {
      const textHint = (item as { word?: string; text?: string; pattern?: string }).word
        ?? (item as { text?: string }).text
        ?? (item as { pattern?: string }).pattern
      const contentId = serverPreview ? item.id : await resolveInsightContentId(item.kind, item.id, textHint)
      const pathId = contentId.replace(/^(word|chunk|pattern):/, '').replace(/^lookup:/i, '')
      const result = await post<{ kind: InsightContentKind; id: string; patch: InsightRegenerationPatch; updatedAt: string }>(
        `/admin/insight-content/${item.kind}/${encodeURIComponent(pathId)}/regenerate`, { field }, { timeout: 180_000 })
      saved = true
      if (getCurrentSessionSnapshot()?.user?.id !== owner) return
      if (serverPreview) {
        onUpdated(result.patch)
      } else {
        await cacheInsightContentPatch(result.kind, result.id, result.patch)
        if (mounted.current && current.current === identity) onUpdated(result.patch)
      }
      toast.success(field === 'meaning' ? '中文释义已更新'
        : i18n.t(field === 'description' ? 'insight.descriptionUpdated' : 'insight.examplesUpdated'))
    } catch (error) {
      if (saved) toast.error(i18n.t('insight.regenerateCacheFailed'))
      else showRequestError(error, i18n.t('insight.regenerateFailed'))
    } finally { working.current = false; if (mounted.current) setBusy(false) }
  }
  return <Button type="button" variant="ghost" size="icon" className="size-8 shrink-0" disabled={!online || busy}
    aria-label={label} title={online ? label : '离线时无法重新生成'} onClick={() => void regenerate()}>
    <RefreshCw className={busy ? 'size-4 animate-spin' : 'size-4'} />
  </Button>
}
