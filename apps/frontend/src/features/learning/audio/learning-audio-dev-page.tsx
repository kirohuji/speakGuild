import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { useSearchParams } from 'react-router-dom'
import { Pause, Play, RotateCcw, SkipBack, SkipForward, Square } from 'lucide-react'
import { DEFAULT_PLAYBACK_SETTINGS, type PlaybackSettings, type PlaybackSnapshot } from '@manyu/learning-audio'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Label } from '@/components/ui/label'
import { Select, SelectItem } from '@/components/ui/select'
import { Slider } from '@/components/ui/slider'
import { learningNotebookRepository } from '@/lib/offline/learning-notebook.repository'
import { useBgmSuppress } from '@/lib/bgm-suppress'
import { buildSessionManifest } from './build-session-manifest'
import { learningAudioClient } from './learning-audio.client'

const statusLabels: Record<string, string> = {
  idle: '未载入', preparing: '准备当前词', paused: '已暂停',
  playing: '播放中', waiting: '等待音频', ended: '已播完', failed: '需要重试',
}
function seconds(ms: number) { return (Math.max(0, ms) / 1000).toFixed(1) + 's' }

function Choice({ id, label, value, options, onChange, disabled = false }: {
  id: string; label: string; value: string; options: { value: string; label: string }[]
  onChange: (value: string) => void; disabled?: boolean
}) {
  return <div className="flex min-w-0 flex-col gap-2">
    <Label htmlFor={id}>{label}</Label>
    <Select id={id} value={value} onChange={event => onChange(event.target.value)} disabled={disabled}>
      {options.map(option =>
        <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>,
      )}
    </Select>
  </div>
}

function PlaybackProgress({ snapshot, onSeek }: { snapshot: PlaybackSnapshot; onSeek: (ms: number) => Promise<boolean> }) {
  const [position, setPosition] = useState(snapshot.positionMs)
  const [drag, setDrag] = useState<number | null>(null)
  const pendingSeek = useRef<number | null>(null)
  useEffect(() => {
    const anchor = performance.now()
    let lastFrameAt = anchor
    let frame = 0
    const draw = () => {
      const now = performance.now()
      // A fresh native snapshot restarts interpolation after background/suspension.
      if (document.hidden || now - lastFrameAt > 1000) return
      lastFrameAt = now
      const elapsed = snapshot.status === 'playing' && !snapshot.isSeeking ? now - anchor : 0
      setPosition(Math.min(snapshot.durationMs, snapshot.positionMs + elapsed))
      if (snapshot.status === 'playing' && !document.hidden) frame = requestAnimationFrame(draw)
    }
    draw()
    return () => cancelAnimationFrame(frame)
  }, [snapshot])
  useEffect(() => { pendingSeek.current = null; setDrag(null) }, [snapshot.runId])
  useEffect(() => {
    if (pendingSeek.current == null || snapshot.isSeeking) return
    if (Math.abs(snapshot.positionMs - pendingSeek.current) < 300 || snapshot.status === 'failed') {
      pendingSeek.current = null
      setDrag(null)
    }
  }, [snapshot])
  const value = drag ?? position
  const span = snapshot.spans.find(span => value >= span.startMs && value < span.endMs)
  const phase = span?.kind === 'word' ? '单词' : span?.kind === 'example' ? '例句' : span?.kind === 'gap' ? '停顿' : '准备'
  return <div className="flex flex-col gap-4">
    <div className="flex items-center justify-between text-sm text-muted-foreground">
      <span>{phase}</span><span className="font-mono tabular-nums">{seconds(value)} / {seconds(snapshot.durationMs)}</span>
    </div>
    <Slider aria-label="当前词组合进度" min={0} max={Math.max(1, snapshot.durationMs)} step={10}
      value={[value]} disabled={!snapshot.runId || snapshot.durationMs <= 0}
      onValueChange={([ms]) => { pendingSeek.current = null; setDrag(ms) }}
      onValueCommit={([ms]) => {
        pendingSeek.current = ms
        setDrag(ms)
        void onSeek(ms).then(accepted => {
          if (!accepted && pendingSeek.current === ms) { pendingSeek.current = null; setDrag(null) }
        })
      }} />
    <div className="flex h-2 overflow-hidden rounded-full bg-muted" aria-hidden="true">
      {snapshot.spans.map((span, index) => <div key={index}
        className={span.kind === 'gap' ? 'bg-muted' : 'bg-primary'}
        style={{ width: ((span.endMs - span.startMs) / Math.max(1, snapshot.durationMs) * 100) + '%',
          opacity: span.kind === 'example' ? 0.5 : 1 }} />)}
    </div>
  </div>
}

export function LearningAudioDevPage() {
  useBgmSuppress('native-learning-audio-dev', true)
  const [search] = useSearchParams()
  const snapshot = useSyncExternalStore(learningAudioClient.subscribe, learningAudioClient.getSnapshot, () => null)
  const [notebooks, setNotebooks] = useState<{ id: string; name: string }[]>([])
  const [notebookId, setNotebookId] = useState(search.get('notebookId') || '')
  const [settings, setSettings] = useState<PlaybackSettings>({ ...DEFAULT_PLAYBACK_SETTINGS })
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState('')
  const [error, setError] = useState('')
  const controller = useRef<AbortController | null>(null)
  const [targetIndex, setTargetIndex] = useState('1')
  const entryIds = useRef<string[]>([])
  const nativeSettingsKey = snapshot?.sessionId ? JSON.stringify(snapshot.pendingSettings ?? snapshot.activeSettings) : ''
  useEffect(() => { if (nativeSettingsKey) setSettings(JSON.parse(nativeSettingsKey)) }, [nativeSettingsKey])
  useEffect(() => {
    void learningAudioClient.connect().catch(error => setError(error.message))
    void learningNotebookRepository.listCached().then(result => {
      const books = result.items.filter(book => book.counts.word > 0)
      setNotebooks(books)
      setNotebookId(current => current || books[0]?.id || '')
    }).catch(error => setError(error.message))
    return () => controller.current?.abort()
  }, [])
  const execute = async (action: Parameters<typeof learningAudioClient.command>[0]) => {
    setError('')
    try { await learningAudioClient.command(action); return true }
    catch (error) { setError(error instanceof Error ? error.message : String(error)); return false }
  }
  const updateSettings = (patch: Partial<PlaybackSettings>) => {
    setSettings(current => ({ ...current, ...patch }))
    if (snapshot?.sessionId) void execute({ type: 'updateSettings', settings: patch })
  }
  const load = async () => {
    controller.current?.abort()
    const work = new AbortController()
    controller.current = work
    setBusy(true)
    setError('')
    setProgress('正在准备收听…')
    try {
      await learningAudioClient.connect()
      work.signal.throwIfAborted()
      const prepared = await buildSessionManifest(
        { notebookId, type: 'word', sort: 'oldest' },
        (loaded, total) => setProgress('整理内容 ' + loaded + ' / ' + total),
        work.signal,
      )
      work.signal.throwIfAborted()
      entryIds.current = prepared.manifest.entries.map(entry => entry.id)
      await learningAudioClient.load(prepared.relativePath, settings)
      if (!work.signal.aborted) setProgress('完整清单已交给原生；音频按需准备')
    } catch (error) {
      if (!work.signal.aborted) setError(error instanceof Error ? error.message : String(error))
    } finally { if (!work.signal.aborted) setBusy(false) }
  }
  const canControl = !!snapshot?.sessionId
  const isPlaying = snapshot?.desiredPlaying && !['ended', 'failed'].includes(snapshot.status)
  return <main className="mx-auto flex w-full max-w-2xl flex-col gap-8 px-5 pb-32 pt-8">
    <header className="flex flex-col gap-3">
      <div className="flex items-center gap-3"><Badge variant="outline">iOS 开发验证</Badge>
        <span className="font-mono text-xs text-muted-foreground">COMPOSITION / 01</span></div>
      <h1 className="text-2xl font-semibold tracking-tight">原生听力播放器</h1>
      <p className="text-sm leading-relaxed text-muted-foreground">整套词句共用一条时间轴。载入后保持暂停，可以锁屏再按播放。</p>
    </header>
    <section className="flex flex-col gap-4" aria-label="载入学习本">
      <Choice id="audio-notebook" label="学习本" value={notebookId} options={notebooks.map(book => ({ value: book.id, label: book.name }))}
        onChange={setNotebookId} disabled={busy} />
      <Button onClick={() => void load()} disabled={!notebookId || busy}>{busy ? '正在准备…' : '载入学习本'}</Button>
    </section>
    {busy ? <p role="status" className="text-xs text-muted-foreground">{progress || '正在准备收听…'}</p>
      : progress && <p className="text-xs text-muted-foreground" role="status">{progress}</p>}
    <section className="flex flex-col gap-6 border-y border-border py-7" aria-label="播放控制">
      <div className="flex items-center justify-between gap-4">
        <p className="text-xs text-muted-foreground">{snapshot?.itemCount ? (snapshot.itemIndex + 1) + ' / ' + snapshot.itemCount : '选择学习本开始'}</p>
        <Badge variant="secondary">{statusLabels[snapshot?.status || 'idle']}</Badge>
      </div>
      <div className="flex min-h-20 flex-col items-center justify-center gap-3">
        <h2 className="break-words text-center font-serif text-4xl leading-tight">{snapshot?.title || '准备收听'}</h2>
        {snapshot?.meaning && <p className="text-center text-sm text-muted-foreground">{snapshot.meaning}</p>}
        {snapshot?.exampleText && snapshot.activeSettings.contentMode !== 'word' && (
          <p className="max-w-prose text-center text-base leading-relaxed">{snapshot.exampleText}</p>
        )}
      </div>
      {snapshot && <PlaybackProgress snapshot={snapshot} onSeek={async positionMs => {
        if (snapshot.runId) return execute({ type: 'seek', runId: snapshot.runId, positionMs })
        return false
      }} />}
      <div className="flex items-center justify-center gap-4">
        <Button variant="outline" size="icon" aria-label="上一词" disabled={!canControl || snapshot.itemIndex === 0}
          onClick={() => void execute({ type: 'previousItem' })}><SkipBack /></Button>
        <Button size="icon" aria-label={isPlaying ? '暂停' : '播放'} disabled={!canControl}
          onClick={() => void execute({ type: isPlaying ? 'pause' : 'play' })}>{isPlaying ? <Pause /> : <Play />}</Button>
        <Button variant="outline" size="icon" aria-label="下一词" disabled={!canControl || snapshot.itemIndex + 1 >= snapshot.itemCount}
          onClick={() => void execute({ type: 'nextItem' })}><SkipForward /></Button>
        <Button variant="ghost" size="icon" aria-label="重听当前词" disabled={!canControl}
          onClick={() => void execute({ type: 'replayItem' })}><RotateCcw /></Button>
        <Button variant="ghost" size="icon" aria-label="结束收听" disabled={!canControl}
          onClick={() => void execute({ type: 'stop' })}><Square /></Button>
      </div>
      {snapshot?.pendingSettings && <p className="text-center text-xs text-muted-foreground">新设置将在下个词或下一遍生效</p>}
      {snapshot?.error && <p role="alert" className="text-sm text-destructive">{snapshot.error.message}
        <Button variant="link" onClick={() => void execute({ type: 'retry' })}>重试</Button></p>}
    </section>
    <section className="grid grid-cols-2 gap-5" aria-label="播放设置">
      <Choice id="audio-content" label="播放内容" value={settings.contentMode}
        options={[{ value: 'word', label: '单词' }, { value: 'wordExample', label: '单词和例句' }, { value: 'example', label: '例句' }]}
        onChange={value => updateSettings({ contentMode: value as PlaybackSettings['contentMode'] })} />
      <Choice id="audio-loop" label="循环模式" value={settings.loopMode}
        options={[{ value: 'off', label: '顺序播放' }, { value: 'item', label: '单词循环' }, { value: 'all', label: '列表循环' }]}
        onChange={value => updateSettings({ loopMode: value as PlaybackSettings['loopMode'] })} />
      <Choice id="audio-rate" label="语速" value={String(settings.speechRate)}
        options={[0.75, 1, 1.25, 1.5].map(rate => ({ value: String(rate), label: rate + ' 倍' }))}
        onChange={value => updateSettings({ speechRate: Number(value) as PlaybackSettings['speechRate'] })} />
      <Choice id="audio-gap" label="词间停顿" value={String(settings.itemGapMs)}
        options={[1000, 2000, 3000, 5000].map(gap => ({ value: String(gap), label: gap / 1000 + ' 秒' }))}
        onChange={value => updateSettings({ itemGapMs: Number(value) as PlaybackSettings['itemGapMs'] })} />
      <Choice id="audio-accent" label="发音" value={settings.accent}
        options={[{ value: 'us', label: '美音' }, { value: 'uk', label: '英音' }]}
        onChange={value => updateSettings({ accent: value as PlaybackSettings['accent'] })} />
      <Choice id="audio-sleep" label="睡眠定时" value={String(snapshot?.sleepDeadlineEpochMs ? 'active' : 0)}
        options={[{ value: '0', label: '关闭' }, ...(snapshot?.sleepDeadlineEpochMs ? [{ value: 'active', label: '已设置' }] : []),
          ...[15, 30, 60].map(minutes => ({ value: String(minutes), label: minutes + ' 分钟后' }))]}
        disabled={!canControl} onChange={value => { if (value !== 'active') void execute({ type: 'setSleepTimer', minutes: Number(value) as 0 | 15 | 30 | 60 }) }} />
    </section>
    <section className="flex flex-col gap-3">
      <Label htmlFor="audio-jump">跳到第几个词</Label>
      <div className="flex gap-3"><input id="audio-jump" type="number" min="1" max={snapshot?.itemCount || 1}
        value={targetIndex} onChange={event => setTargetIndex(event.target.value)}
        className="h-10 min-w-0 flex-1 rounded-md border border-input bg-background px-3 text-sm" />
        <Button variant="outline" disabled={!canControl || !entryIds.current.length} onClick={() => {
          const id = entryIds.current[Number(targetIndex) - 1]
          if (id) void execute({ type: 'selectItem', itemId: id })
        }}>定位</Button></div>
    </section>
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    <details className="text-xs text-muted-foreground"><summary className="cursor-pointer">原生快照</summary>
      <pre className="mt-3 overflow-auto font-mono">{JSON.stringify(snapshot, null, 2)}</pre></details>
  </main>
}

