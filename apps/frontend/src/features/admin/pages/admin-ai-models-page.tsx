import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { readQueryText, useAdminQueryPatch } from '@/features/admin/lib/admin-query';
import {
  AlertCircle,
  Brain,
  Check,
  CheckCircle2,
  Clock3,
  Cpu,
  FileAudio,
  Eye,
  EyeOff,
  Loader2,
  Mic,
  Play,
  Plus,
  RefreshCw,
  Settings2,
  TestTube2,
  Trash2,
  Volume2,
  Wand2,
} from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectItem } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import { cn } from '@/lib/cn';
import {
  activateAiProvider,
  createAiProvider,
  deleteAiProvider,
  listAiProviders,
  testLlmProvider,
  testSttProvider,
  testTtsProvider,
  updateAiProvider,
  type AiProviderItem,
  type AiWordTimestamp,
  type LlmTestResult,
  type SttTestResult,
  type TtsTestResult,
} from '@/features/admin/api-ai-models';
import { deepseekPriceSummary, deepseekPricingConfig, resolveDeepSeekPrice } from '@/features/admin/deepseek-pricing';

const TABS = [
  { key: 'stt', label: 'Speech to Text', short: 'STT', icon: Mic, accent: 'text-sky-500', tint: 'bg-sky-500/10' },
  { key: 'tts', label: 'Text to Speech', short: 'TTS', icon: Volume2, accent: 'text-emerald-500', tint: 'bg-emerald-500/10' },
  { key: 'llm', label: 'Language Model', short: 'LLM', icon: Brain, accent: 'text-amber-500', tint: 'bg-amber-500/10' },
] as const;

const TYPE_LABELS: Record<string, string> = { stt: 'STT', tts: 'TTS', llm: 'LLM' };
const BUILT_IN_PROVIDERS = new Set(['whisper', 'tencent', 'groq', 'minimax', 'paraformer', 'cartesia', 'hume', 'elevenlabs', 'entts', 'deepseek', 'openai', 'bailian']);
const GROQ_STT_MODELS = ['whisper-large-v3-turbo', 'whisper-large-v3'] as const;
const MINIMAX_STT_MODELS = ['asr-1.0'] as const;
const PARAFORMER_STT_MODELS = ['paraformer-v2', 'paraformer-8k-v2', 'paraformer-mtl-v2'] as const;

const DEEPSEEK_MODELS = [
  { value: 'deepseek-flash', label: 'DeepSeek Flash', hint: '官方现用名。DeepSeek-V4.1-Flash，按 Flash 价格计费。' },
  { value: 'deepseek-v4-pro', label: 'DeepSeek V4 Pro', hint: 'DeepSeek-V4-Pro，按 Pro 价格计费。' },
  { value: 'deepseek-v4-flash', label: 'deepseek-v4-flash（旧名）', hint: '旧模型名仍可调用，由 DeepSeek-V4.1-Flash 提供服务，按 Flash 价格计费。' },
  { value: 'deepseek-chat', label: 'deepseek-chat（旧名）', hint: '旧别名。按 Flash 价格估算。官方曾标注将于 2026-07-24 15:59 UTC 停用。' },
  { value: 'deepseek-reasoner', label: 'deepseek-reasoner（旧名）', hint: '旧别名。按 Flash 价格估算。官方曾标注将于 2026-07-24 15:59 UTC 停用。' },
];

const BAILIAN_MODELS = [
  { value: 'qwen3.7-flash', label: 'Qwen3.7 Flash', hint: '阿里云百炼高速模型，适合排版、生成等日常调用。' },
  { value: 'qwen3.7-plus', label: 'Qwen3.7 Plus', hint: 'Qwen3.7 系列增强模型。' },
  { value: 'qwen-plus', label: 'Qwen Plus', hint: '均衡效果与成本。' },
  { value: 'qwen-max', label: 'Qwen Max', hint: '更高质量，适合复杂推理。' },
];

const MINIMAX_MODELS = [
  'speech-2.8-hd',
  'speech-2.8-turbo',
  'speech-2.6-hd',
  'speech-2.6-turbo',
  'speech-02-hd',
  'speech-02-turbo',
  'speech-01-hd',
  'speech-01-turbo',
];

const MINIMAX_ENGLISH_VOICES = [
  { id: 'English_expressive_narrator', label: 'Expressive Narrator', tone: 'balanced' },
  { id: 'English_radiant_girl', label: 'Radiant Girl', tone: 'bright' },
  { id: 'English_magnetic_voiced_man', label: 'Magnetic-voiced Male', tone: 'balanced' },
  { id: 'English_compelling_lady1', label: 'Compelling Lady', tone: 'balanced' },
  { id: 'English_Aussie_Bloke', label: 'Aussie Bloke', tone: 'character' },
  { id: 'English_captivating_female1', label: 'Captivating Female', tone: 'balanced' },
  { id: 'English_Upbeat_Woman', label: 'Upbeat Woman', tone: 'bright' },
  { id: 'English_Trustworth_Man', label: 'Trustworthy Man', tone: 'balanced' },
  { id: 'English_CalmWoman', label: 'Calm Woman', tone: 'balanced' },
  { id: 'English_UpsetGirl', label: 'Upset Girl', tone: 'character' },
  { id: 'English_Gentle-voiced_man', label: 'Gentle-voiced Man', tone: 'balanced' },
  { id: 'English_Whispering_girl', label: 'Whispering Girl', tone: 'extreme' },
  { id: 'English_Diligent_Man', label: 'Diligent Man', tone: 'balanced' },
  { id: 'English_Graceful_Lady', label: 'Graceful Lady', tone: 'balanced' },
  { id: 'English_ReservedYoungMan', label: 'Reserved Young Man', tone: 'balanced' },
  { id: 'English_PlayfulGirl', label: 'Playful Girl', tone: 'bright' },
  { id: 'English_ManWithDeepVoice', label: 'Man With Deep Voice', tone: 'extreme' },
  { id: 'English_MaturePartner', label: 'Mature Partner', tone: 'balanced' },
  { id: 'English_FriendlyPerson', label: 'Friendly Guy', tone: 'balanced' },
  { id: 'English_MatureBoss', label: 'Bossy Lady', tone: 'character' },
  { id: 'English_Debator', label: 'Male Debater', tone: 'character' },
  { id: 'English_LovelyGirl', label: 'Lovely Girl', tone: 'bright' },
  { id: 'English_Steadymentor', label: 'Reliable Man', tone: 'balanced' },
  { id: 'English_Deep-VoicedGentleman', label: 'Deep-voiced Gentleman', tone: 'extreme' },
  { id: 'English_Wiselady', label: 'Wise Lady', tone: 'balanced' },
  { id: 'English_CaptivatingStoryteller', label: 'Captivating Storyteller', tone: 'character' },
  { id: 'English_DecentYoungMan', label: 'Decent Young Man', tone: 'balanced' },
  { id: 'English_SentimentalLady', label: 'Sentimental Lady', tone: 'character' },
  { id: 'English_ImposingManner', label: 'Imposing Queen', tone: 'extreme' },
  { id: 'English_SadTeen', label: 'Teen Boy', tone: 'extreme' },
  { id: 'English_PassionateWarrior', label: 'Passionate Warrior', tone: 'character' },
  { id: 'English_WiseScholar', label: 'Wise Scholar', tone: 'balanced' },
  { id: 'English_Soft-spokenGirl', label: 'Soft-Spoken Girl', tone: 'bright' },
  { id: 'English_SereneWoman', label: 'Serene Woman', tone: 'balanced' },
  { id: 'English_ConfidentWoman', label: 'Confident Woman', tone: 'balanced' },
  { id: 'English_PatientMan', label: 'Patient Man', tone: 'balanced' },
  { id: 'English_Comedian', label: 'Comedian', tone: 'character' },
  { id: 'English_BossyLeader', label: 'Bossy Leader', tone: 'character' },
  { id: 'English_Strong-WilledBoy', label: 'Strong-Willed Boy', tone: 'extreme' },
  { id: 'English_StressedLady', label: 'Stressed Lady', tone: 'character' },
  { id: 'English_AssertiveQueen', label: 'Assertive Queen', tone: 'character' },
  { id: 'English_AnimeCharacter', label: 'Female Narrator', tone: 'extreme' },
  { id: 'English_Jovialman', label: 'Jovial Man', tone: 'character' },
  { id: 'English_WhimsicalGirl', label: 'Whimsical Girl', tone: 'bright' },
  { id: 'English_Kind-heartedGirl', label: 'Kind-Hearted Girl', tone: 'bright' },
] as const;

const MINIMAX_BALANCED_ENGLISH_VOICE_IDS = MINIMAX_ENGLISH_VOICES
  .filter((voice) => voice.tone === 'balanced')
  .map((voice) => voice.id);

const HUME_MODELS = [
  { value: '2', label: 'Octave 2' },
  { value: '1', label: 'Octave 1' },
];

const ELEVENLABS_MODELS = [
  'eleven_multilingual_v2',
  'eleven_turbo_v2_5',
  'eleven_flash_v2_5',
  'eleven_v3',
];

const ENTTS_VOICES = [
  { value: 'en-us-female', label: 'American English · Female' },
  { value: 'en-us-male', label: 'American English · Male' },
  { value: 'en-gb-female', label: 'British English · Female' },
  { value: 'en-gb-male', label: 'British English · Male' },
];

const SAMPLE_TEXT = 'Please read this sentence clearly and naturally for a language-learning exercise.';
const SAMPLE_PROMPT = 'Write one natural English sentence for ordering coffee at A2 level, then explain it in Chinese.';

type TestState = {
  text: string;
  prompt: string;
  language: string;
  temperature: string;
  enableTimestamps: boolean;
  voiceId: string;
  params: Record<string, string>;
  file: File | null;
};

type TtsTestField = {
  key: string;
  label: string;
  type: 'number' | 'select' | 'boolean';
  value: string;
  min?: number;
  max?: number;
  step?: number;
  options?: string[];
};

const DEFAULT_TEST_STATE: TestState = {
  text: SAMPLE_TEXT,
  prompt: SAMPLE_PROMPT,
  language: '',
  temperature: '0.2',
  enableTimestamps: true,
  voiceId: '',
  params: {},
  file: null,
};

function nsToSeconds(value?: number) {
  return typeof value === 'number' ? value / 1_000_000_000 : 0;
}

function makeAudioUrl(audioBase64: string, mimeType: string) {
  const binary = atob(audioBase64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return URL.createObjectURL(new Blob([bytes], { type: mimeType }));
}

function formatLatency(ms: number | null) {
  if (ms === null) return '-';
  if (ms < 1000) return `${ms} ms`;
  return `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)} s`;
}

function getLatencyTone(ms: number | null) {
  if (ms === null) return 'text-muted-foreground';
  if (ms < 1500) return 'text-emerald-600';
  if (ms < 6000) return 'text-amber-600';
  return 'text-destructive';
}

function getLatencyLabel(ms: number | null) {
  if (ms === null) return 'Not tested';
  if (ms < 1500) return 'Fast response';
  if (ms < 6000) return 'Normal response';
  return 'Slow response';
}

function getProviderInitials(item: AiProviderItem) {
  return item.label
    .split(/\s+/)
    .map((part) => part[0])
    .join('')
    .slice(0, 2)
    .toUpperCase() || item.provider.slice(0, 2).toUpperCase();
}

function getProviderPrimaryLine(item: AiProviderItem) {
  if (item.provider === 'whisper') return item.baseUrl || 'Local inference URL not configured';
  if (item.provider === 'tencent') {
    const region = (item.config as Record<string, unknown> | undefined)?.region;
    return typeof region === 'string' && region ? `Region ${region}` : 'Tencent credentials not configured';
  }
  if (item.provider === 'groq') return item.model || 'whisper-large-v3-turbo';
  if (item.type === 'stt' && item.provider === 'minimax') return item.model || 'asr-1.0';
  if (item.provider === 'paraformer') return item.model || 'paraformer-v2';
  return item.model || 'Not set';
}

function getProviderPrimaryLabel(item: AiProviderItem) {
  if (item.provider === 'whisper') return 'Service';
  if (item.provider === 'tencent') return 'Region';
  if (item.provider === 'groq') return 'Model';
  if (item.type === 'stt' && item.provider === 'minimax') return 'Model';
  if (item.provider === 'paraformer') return 'Model';
  return 'Model';
}

function canDeleteProvider(item: AiProviderItem) {
  return item.type === 'llm' && !item.isActive && !BUILT_IN_PROVIDERS.has(item.provider);
}

function getTtsFields(item: AiProviderItem): TtsTestField[] {
  if (item.provider === 'entts') {
    return [];
  }
  if (item.provider === 'cartesia') {
    return [
      { key: 'speed', label: 'Speed', type: 'number', min: 0.6, max: 1.5, step: 0.1, value: '1' },
      { key: 'volume', label: 'Volume', type: 'number', min: 0.5, max: 2, step: 0.1, value: '1' },
      { key: 'emotion', label: 'Emotion', type: 'select', value: 'neutral', options: ['neutral', 'excited', 'content', 'sad', 'angry', 'scared'] },
    ];
  }
  if (item.provider === 'minimax') {
    return [
      { key: 'speed', label: 'Speed', type: 'number', min: 0.5, max: 2, step: 0.1, value: '1' },
      { key: 'vol', label: 'Volume', type: 'number', min: 0, max: 10, step: 0.1, value: '1' },
      { key: 'pitch', label: 'Pitch', type: 'number', min: -12, max: 12, step: 1, value: '0' },
      { key: 'emotion', label: 'Emotion', type: 'select', value: 'auto', options: ['auto', 'happy', 'sad', 'angry', 'fearful', 'disgusted', 'surprised', 'neutral', 'calm', 'fluent'] },
      { key: 'language_boost', label: 'Language', type: 'select', value: 'auto', options: ['auto', 'Chinese', 'Chinese,Yue', 'English', 'Japanese', 'Korean', 'Spanish', 'French', 'German'] },
      { key: 'format', label: 'Format', type: 'select', value: 'mp3', options: ['mp3', 'wav', 'flac'] },
      { key: 'sample_rate', label: 'Sample rate', type: 'select', value: '32000', options: ['16000', '24000', '32000', '44100'] },
      { key: 'bitrate', label: 'Bitrate', type: 'select', value: '128000', options: ['64000', '128000', '256000'] },
      { key: 'channel', label: 'Channel', type: 'number', min: 1, max: 2, step: 1, value: '1' },
      { key: 'output_format', label: 'Response', type: 'select', value: 'hex', options: ['hex', 'url'] },
      { key: 'subtitle_enable', label: 'Subtitle', type: 'boolean', value: 'false' },
      { key: 'subtitle_type', label: 'Subtitle type', type: 'select', value: 'sentence', options: ['sentence', 'word'] },
    ];
  }
  if (item.provider === 'hume') {
    return [
      { key: 'speed', label: 'Speed', type: 'number', min: 0.75, max: 1.5, step: 0.05, value: '1' },
      { key: 'temperature', label: 'Temperature', type: 'number', min: 0, max: 1, step: 0.05, value: item.model === '1' ? '0.8' : '0.75' },
      { key: 'trailing_silence', label: 'Silence', type: 'number', min: 0, max: 5, step: 0.1, value: '0' },
      { key: 'format', label: 'Format', type: 'select', value: 'mp3', options: ['mp3', 'wav'] },
      { key: 'voice_provider', label: 'Voice provider', type: 'select', value: 'HUME_AI', options: ['HUME_AI', 'CUSTOM_VOICE'] },
      { key: 'voice_kind', label: 'Voice kind', type: 'select', value: 'name', options: ['name', 'id'] },
    ];
  }
  if (item.provider === 'elevenlabs') {
    return [
      { key: 'stability', label: 'Stability', type: 'number', min: 0, max: 1, step: 0.05, value: '0.5' },
      { key: 'similarity_boost', label: 'Similarity', type: 'number', min: 0, max: 1, step: 0.05, value: '0.75' },
      { key: 'style', label: 'Style', type: 'number', min: 0, max: 1, step: 0.05, value: '0' },
      { key: 'speed', label: 'Speed', type: 'number', min: 0.7, max: 1.2, step: 0.05, value: '1' },
      { key: 'output_format', label: 'Format', type: 'select', value: 'mp3_44100_128', options: ['mp3_44100_128', 'mp3_22050_32', 'mp3_44100_192', 'wav_44100'] },
      { key: 'language_code', label: 'Language', type: 'select', value: 'auto', options: ['auto', 'en', 'zh', 'ja', 'ko', 'es', 'fr', 'de'] },
      { key: 'apply_text_normalization', label: 'Text norm', type: 'select', value: 'auto', options: ['auto', 'on', 'off'] },
      { key: 'use_speaker_boost', label: 'Speaker boost', type: 'boolean', value: 'true' },
      { key: 'enable_logging', label: 'Logging', type: 'boolean', value: 'true' },
    ];
  }
  return [
    { key: 'speed', label: 'Speed', type: 'number', min: 0.5, max: 2, step: 0.1, value: '1' },
    { key: 'pitch', label: 'Pitch', type: 'number', min: -12, max: 12, step: 0.5, value: '0' },
    { key: 'vol', label: 'Volume', type: 'number', min: 0.1, max: 2, step: 0.1, value: '1' },
  ];
}

function WordTimeline({ words, currentTime }: { words: AiWordTimestamp[] | null | undefined; currentTime: number }) {
  if (!words?.length) {
    return (
      <div className="flex h-16 items-center justify-center gap-1.5 rounded-lg border border-dashed bg-muted/20">
        {Array.from({ length: 18 }).map((_, index) => (
          <span
            key={index}
            className="w-1 animate-pulse rounded-full bg-muted-foreground/30"
            style={{ height: 8 + ((index * 7) % 28), animationDelay: `${index * 45}ms` }}
          />
        ))}
      </div>
    );
  }

  return (
    <div className="rounded-lg border bg-background/70 p-3">
      <div className="mb-3 flex h-12 items-end gap-1 overflow-hidden">
        {words.slice(0, 80).map((word, index) => {
          const start = nsToSeconds(word.start_time);
          const end = nsToSeconds(word.end_time) || start + 0.25;
          const active = currentTime >= start && currentTime <= end;
          const passed = currentTime > end;
          return (
            <span
              key={`${word.text}-${word.start_time}-${index}`}
              className={cn('min-w-1 flex-1 rounded-t transition-all duration-150', active ? 'bg-primary' : passed ? 'bg-primary/35' : 'bg-muted')}
              style={{ height: active ? '100%' : `${22 + ((index * 11) % 54)}%` }}
            />
          );
        })}
      </div>
      <div className="flex flex-wrap gap-1.5">
        {words.slice(0, 120).map((word, index) => {
          const start = nsToSeconds(word.start_time);
          const end = nsToSeconds(word.end_time) || start + 0.25;
          const active = currentTime >= start && currentTime <= end;
          return (
            <span
              key={`${word.text}-${word.start_time}-token-${index}`}
              className={cn('rounded px-1.5 py-0.5 text-xs transition-colors', active ? 'bg-primary text-primary-foreground' : 'bg-muted/70 text-muted-foreground')}
            >
              {word.text}
            </span>
          );
        })}
      </div>
    </div>
  );
}

function DeepSeekPricingNote({ model }: { model: string }) {
  const price = resolveDeepSeekPrice(model);
  const saved = deepseekPricingConfig(model);
  if (!price || !saved) {
    return <p className="text-[11px] text-muted-foreground">这个模型名没有对应的 DeepSeek 官方价目，任务中心不会估算费用。</p>;
  }
  const rows = [
    { label: '输入 · 缓存命中', offPeak: price.cacheHit.offPeak, peak: price.cacheHit.peak },
    { label: '输入 · 缓存未命中', offPeak: price.offPeak.input, peak: price.peak.input },
    { label: '输出', offPeak: price.offPeak.output, peak: price.peak.output },
  ];
  return (
    <div className="flex flex-col gap-2 rounded-md bg-muted/40 p-3 text-[11px] leading-5 text-muted-foreground">
      <p className="font-medium text-foreground">费用说明 · 核对于 {saved.checkedAt}</p>
      <p>{saved.note}</p>
      <div className="grid grid-cols-[minmax(0,1.4fr)_1fr_1fr] gap-x-2 gap-y-1">
        <span />
        <span className="text-right">空闲</span>
        <span className="text-right">高峰</span>
        {rows.map((row) => (
          <React.Fragment key={row.label}>
            <span>{row.label}</span>
            <span className="text-right font-mono text-foreground">¥{row.offPeak}</span>
            <span className="text-right font-mono text-foreground">¥{row.peak}</span>
          </React.Fragment>
        ))}
      </div>
      <p>单位：元 / 百万 token。{saved.peakHours}。</p>
      <p>{saved.estimateBasis}。任务中心当前按：空闲 输入 ¥{price.offPeak.input} / 输出 ¥{price.offPeak.output}，高峰 输入 ¥{price.peak.input} / 输出 ¥{price.peak.output}。</p>
    </div>
  );
}

function ProviderCard({
  item,
  onConfigure,
  onTest,
  onActivate,
  onDelete,
  activating,
}: {
  item: AiProviderItem;
  onConfigure: (item: AiProviderItem) => void;
  onTest: (item: AiProviderItem) => void;
  onActivate: (item: AiProviderItem) => void;
  onDelete: (item: AiProviderItem) => void;
  activating: boolean;
}) {
  const tabMeta = TABS.find((tab) => tab.key === item.type);
  const Icon = tabMeta?.icon ?? Cpu;
  const configured = Boolean(item.model || item.apiKey || item.baseUrl);

  return (
    <div className={cn('group relative min-w-0 overflow-hidden rounded-md bg-card p-3 transition-colors hover:bg-muted/35', item.isActive && 'bg-primary/5')}>
      <div className="flex min-w-0 items-start gap-3">
        <div className={cn('flex size-10 shrink-0 items-center justify-center rounded-md bg-background/80', item.isActive && tabMeta?.tint)}>
          <Icon className={cn('size-4', tabMeta?.accent)} />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-2">
            <h3 className="min-w-0 flex-1 truncate text-sm font-semibold">{item.label}</h3>
            <Badge variant="outline" className="h-5 shrink-0 px-1.5 text-[10px]">{getProviderInitials(item)}</Badge>
          </div>
          <p className="mt-1 truncate font-mono text-[11px] text-muted-foreground">{item.provider}</p>
        </div>
        {item.isActive && (
          <div className="flex size-6 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground">
            <Check className="size-3.5" />
          </div>
        )}
      </div>

      <div className="mt-3 grid gap-2 text-xs">
        <div className="flex min-w-0 items-center justify-between gap-3 rounded-md bg-muted/40 px-2.5 py-2">
          <span className="shrink-0 text-muted-foreground">{getProviderPrimaryLabel(item)}</span>
          <span className="min-w-0 flex-1 truncate text-right font-mono" title={getProviderPrimaryLine(item)}>{getProviderPrimaryLine(item)}</span>
        </div>
        {item.provider === 'deepseek' && (
          <div className="flex min-w-0 items-center justify-between gap-3 rounded-md bg-muted/40 px-2.5 py-2">
            <span className="shrink-0 text-muted-foreground">费用</span>
            <span className="min-w-0 flex-1 truncate text-right" title={deepseekPricingConfig(item.model)?.note}>
              {deepseekPriceSummary(item.model) || '未收录价目'}
            </span>
          </div>
        )}
        <div className="flex min-w-0 items-center justify-between gap-3 rounded-md bg-muted/40 px-2.5 py-2">
          <span className="shrink-0 text-muted-foreground">Status</span>
          <div className="flex min-w-0 items-center gap-1.5">
            <span className={cn('size-1.5 rounded-full', configured ? 'bg-emerald-500' : 'bg-muted-foreground/40')} />
            <span className="truncate">{configured ? 'Configured' : 'Needs setup'}</span>
          </div>
        </div>
      </div>

      <div className="mt-3 space-y-2">
        {item.isActive ? (
          <Badge className="flex h-8 w-full min-w-0 items-center justify-center rounded-md bg-primary/10 px-2 text-primary hover:bg-primary/10">
            <span className="truncate">Active</span>
          </Badge>
        ) : (
          <Button size="sm" variant="outline" className="h-8 w-full min-w-0 px-2" disabled={activating} onClick={() => onActivate(item)}>
            {activating ? <Loader2 className="mr-1.5 size-3.5 animate-spin" /> : <Play className="mr-1.5 size-3.5" />}
            <span className="truncate">Activate</span>
          </Button>
        )}
        <div className="grid grid-cols-2 gap-2">
          <Button size="sm" variant="secondary" className="h-8 min-w-0 px-2" onClick={() => onTest(item)}>
            <TestTube2 className="mr-1.5 size-3.5 shrink-0" />
            <span className="truncate">Test</span>
          </Button>
          <Button size="sm" variant="ghost" className="h-8 min-w-0 px-2" onClick={() => onConfigure(item)}>
            <Settings2 className="mr-1.5 size-3.5 shrink-0" />
            <span className="truncate">Config</span>
          </Button>
        </div>
        {canDeleteProvider(item) && (
          <Button size="sm" variant="ghost" className="h-8 w-full min-w-0 px-2 text-destructive hover:text-destructive" onClick={() => onDelete(item)}>
            <Trash2 className="mr-1.5 size-3.5 shrink-0" />
            <span className="truncate">Delete</span>
          </Button>
        )}
      </div>
    </div>
  );
}

function SecretInput({
  value,
  onChange,
  placeholder,
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
}) {
  const [visible, setVisible] = useState(false);
  return (
    <div className="relative">
      <Input
        type={visible ? 'text' : 'password'}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className="pr-10 font-mono text-sm"
        placeholder={placeholder}
      />
      <button
        type="button"
        onClick={() => setVisible((current) => !current)}
        className="absolute right-1.5 top-1/2 flex size-7 -translate-y-1/2 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        aria-label={visible ? 'Hide API key' : 'Show API key'}
        title={visible ? 'Hide API key' : 'Show API key'}
      >
        {visible ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}
      </button>
    </div>
  );
}

function ConfigDialog({ open, onOpenChange, item, onSaved }: { open: boolean; onOpenChange: (open: boolean) => void; item: AiProviderItem | null; onSaved: () => void }) {
  const [model, setModel] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [baseUrl, setBaseUrl] = useState('');
  const [groupId, setGroupId] = useState('');
  const [randomVoiceIds, setRandomVoiceIds] = useState('');
  const [voiceName, setVoiceName] = useState('Ava Song');
  const [voiceProvider, setVoiceProvider] = useState('HUME_AI');
  const [elevenLabsVoiceId, setElevenLabsVoiceId] = useState('JBFqnCBsd6RMkjVDRZzb');
  const [enttsVoiceId, setEnttsVoiceId] = useState('en-us-female');
  const [timeoutMs, setTimeoutMs] = useState('3600000');
  const [region, setRegion] = useState('ap-guangzhou');
  const [temperature, setTemperature] = useState('0.2');
  const [enableTimestamps, setEnableTimestamps] = useState(true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    if (!item) return;
    const cfg = item.config ?? {};
    setModel(
      item.provider === 'deepseek'
        ? (item.model || 'deepseek-v4-pro')
        : item.provider === 'bailian'
          ? (item.model || 'qwen3.7-flash')
          : item.provider === 'minimax'
            ? (item.model || 'speech-2.8-hd')
            : item.provider === 'hume'
              ? (item.model || '2')
              : item.provider === 'elevenlabs'
                ? (item.model || 'eleven_multilingual_v2')
                : item.provider === 'entts'
                  ? (item.model || 'standard')
                : item.provider === 'groq'
                  ? (item.model || 'whisper-large-v3-turbo')
                : item.type === 'stt' && item.provider === 'minimax'
                  ? (item.model || 'asr-1.0')
                : item.provider === 'paraformer'
                  ? (item.model || 'paraformer-v2')
                : (item.model ?? ''),
    );
    setApiKey(item.apiKey ?? '');
    setBaseUrl(
      item.provider === 'deepseek'
        ? (item.baseUrl || 'https://api.deepseek.com')
        : item.provider === 'bailian'
          ? (item.baseUrl || 'https://dashscope.aliyuncs.com/compatible-mode/v1')
          : item.provider === 'elevenlabs'
            ? (item.baseUrl || 'https://api.elevenlabs.io')
            : item.provider === 'entts'
              ? (item.baseUrl || 'https://www.entts.com')
            : item.provider === 'minimax'
              ? (item.baseUrl || 'https://api.minimax.io')
              : item.provider === 'groq'
                ? (item.baseUrl || 'https://api.groq.com/openai/v1')
              : item.provider === 'paraformer'
                ? (item.baseUrl || 'https://dashscope.aliyuncs.com')
              : (item.baseUrl ?? ''),
    );
    setGroupId(String((cfg as Record<string, unknown>).groupId ?? ''));
    const configuredVoices = (cfg as Record<string, unknown>).randomVoiceIds ?? (cfg as Record<string, unknown>).voiceIds ?? '';
    setRandomVoiceIds(Array.isArray(configuredVoices) ? configuredVoices.join('\n') : String(configuredVoices ?? ''));
    setVoiceName(String((cfg as Record<string, unknown>).voiceName ?? 'Ava Song'));
    setVoiceProvider(String((cfg as Record<string, unknown>).voiceProvider ?? 'HUME_AI'));
    setElevenLabsVoiceId(String((cfg as Record<string, unknown>).voiceId ?? 'JBFqnCBsd6RMkjVDRZzb'));
    setEnttsVoiceId(String((cfg as Record<string, unknown>).voiceId ?? 'en-us-female'));
    const defaultTimeout = item.provider === 'whisper'
      ? 3_600_000
      : item.provider === 'groq' || item.provider === 'paraformer' || (item.type === 'stt' && item.provider === 'minimax')
        ? 600_000
        : 300_000;
    setTimeoutMs(String((cfg as Record<string, unknown>).timeoutMs ?? defaultTimeout));
    setRegion(String((cfg as Record<string, unknown>).region ?? 'ap-guangzhou'));
    setTemperature(String((cfg as Record<string, unknown>).temperature ?? (item.provider === 'groq' ? 0 : 0.2)));
    setEnableTimestamps((cfg as Record<string, unknown>).enableTimestamps !== false);
    setMessage(null);
  }, [item]);

  if (!item) return null;

  const isStt = item.type === 'stt';
  const isWhisper = item.type === 'stt' && item.provider === 'whisper';
  const isTencentAsr = item.type === 'stt' && item.provider === 'tencent';
  const isGroqStt = item.type === 'stt' && item.provider === 'groq';
  const isMinimaxStt = item.type === 'stt' && item.provider === 'minimax';
  const isParaformerStt = item.type === 'stt' && item.provider === 'paraformer';
  const isDeepSeek = item.type === 'llm' && item.provider === 'deepseek';
  const isBailian = item.type === 'llm' && item.provider === 'bailian';
  const isMiniMax = item.type === 'tts' && item.provider === 'minimax';
  const isHume = item.type === 'tts' && item.provider === 'hume';
  const isElevenLabs = item.type === 'tts' && item.provider === 'elevenlabs';
  const isEntts = item.type === 'tts' && item.provider === 'entts';
  const selectedRandomVoiceIds = randomVoiceIds.split(/[\n,，]/).map((voice) => voice.trim()).filter(Boolean);

  const setSelectedRandomVoiceIds = (voices: string[]) => {
    setRandomVoiceIds(Array.from(new Set(voices)).join('\n'));
  };

  const toggleRandomVoice = (voiceId: string) => {
    const selected = new Set(selectedRandomVoiceIds);
    if (selected.has(voiceId)) selected.delete(voiceId);
    else selected.add(voiceId);
    setSelectedRandomVoiceIds([...selected]);
  };

  const handleSave = async () => {
    setSaving(true);
    setMessage(null);
    try {
      const config: Record<string, unknown> = {};
      if (isWhisper) {
        const timeout = Number(timeoutMs);
        if (Number.isFinite(timeout)) config.timeoutMs = timeout;
      } else if (isTencentAsr) {
        config.region = region.trim() || 'ap-guangzhou';
      } else if (isGroqStt || isMinimaxStt || isParaformerStt) {
        const t = Number(temperature);
        if (Number.isFinite(t)) config.temperature = t;
        config.enableTimestamps = enableTimestamps;
        if (isMinimaxStt) config.timestampLevel = 'word';
        if (isParaformerStt) {
          config.timestampAlignmentEnabled = true;
          config.languageHints = ['zh', 'en'];
        }
        const timeout = Number(timeoutMs);
        if (Number.isFinite(timeout)) config.timeoutMs = timeout;
      } else if (isStt) {
        const t = Number(temperature);
        if (Number.isFinite(t)) config.temperature = t;
        config.enableTimestamps = enableTimestamps;
      } else if (isMiniMax) {
        config.groupId = groupId.trim();
        const voiceIds = randomVoiceIds.split(/[\n,，]/).map((voice) => voice.trim()).filter(Boolean);
        if (voiceIds.length) config.randomVoiceIds = voiceIds;
      } else if (isHume) {
        config.voiceName = voiceName.trim() || 'Ava Song';
        config.voiceProvider = voiceProvider === 'CUSTOM_VOICE' ? 'CUSTOM_VOICE' : 'HUME_AI';
      } else if (isElevenLabs) {
        config.voiceId = elevenLabsVoiceId.trim() || 'JBFqnCBsd6RMkjVDRZzb';
      } else if (isEntts) {
        config.voiceId = ENTTS_VOICES.some((voice) => voice.value === enttsVoiceId) ? enttsVoiceId : 'en-us-female';
        config.voiceIds = ENTTS_VOICES.map((voice) => voice.value);
      } else if (isDeepSeek) {
        const pricing = deepseekPricingConfig(model);
        if (pricing) config.pricing = pricing;
      }
      await updateAiProvider(item.id, { model: model.trim(), apiKey, baseUrl, ...(Object.keys(config).length ? { config } : {}) });
      setMessage('Saved');
      onSaved();
      setTimeout(() => onOpenChange(false), 450);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Save failed');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogTitle className="flex items-center gap-2"><Settings2 className="size-4" />Configure {item.label}</DialogTitle>
        <DialogDescription>{TYPE_LABELS[item.type]} provider · {item.provider}</DialogDescription>
        {message && <div className={cn('rounded-md px-3 py-2 text-xs', message.includes('failed') ? 'bg-destructive/10 text-destructive' : 'bg-emerald-500/10 text-emerald-600')}>{message}</div>}

        <div className="space-y-4 py-2">
          {isWhisper ? (
            <>
              <div className="space-y-2"><Label>WHISPER_INFERENCE_URL</Label><Input value={baseUrl} onChange={(event) => setBaseUrl(event.target.value)} className="font-mono text-sm" placeholder="http://127.0.0.1:9000/v1/audio/transcriptions" /></div>
              <div className="space-y-2">
                <Label>WHISPER_TIMEOUT_MS</Label>
                <Input type="number" min="1000" step="1000" value={timeoutMs} onChange={(event) => setTimeoutMs(event.target.value)} className="font-mono text-sm" />
                <p className="text-[11px] text-muted-foreground">长音频建议 3600000（1 小时）。本地 .env 的 WHISPER_TIMEOUT_MS 会优先生效。</p>
              </div>
            </>
          ) : isTencentAsr ? (
            <>
              <div className="space-y-2"><Label>TENCENT_SECRET_ID</Label><Input value={baseUrl} onChange={(event) => setBaseUrl(event.target.value)} className="font-mono text-sm" placeholder="AKID..." /></div>
              <div className="space-y-2"><Label>TENCENT_SECRET_KEY</Label><Input type="password" value={apiKey} onChange={(event) => setApiKey(event.target.value)} className="font-mono text-sm" placeholder="Use env var when empty" /></div>
              <div className="space-y-2"><Label>TENCENT_REGION</Label><Input value={region} onChange={(event) => setRegion(event.target.value)} className="font-mono text-sm" placeholder="ap-guangzhou" /></div>
            </>
          ) : isGroqStt ? (
            <>
              <div className="space-y-2">
                <Label>Groq Whisper model</Label>
                <Select value={model} onChange={(event) => setModel(event.target.value)}>
                  {GROQ_STT_MODELS.map((option) => <SelectItem key={option} value={option}>{option}</SelectItem>)}
                  {model && !GROQ_STT_MODELS.includes(model as typeof GROQ_STT_MODELS[number]) && (
                    <SelectItem value={model}>{model}</SelectItem>
                  )}
                </Select>
                <p className="text-[11px] text-muted-foreground">
                  Docs: whisper-large-v3-turbo（更快更便宜）或 whisper-large-v3（更准）。见{' '}
                  <a className="underline" href="https://console.groq.com/docs/speech-to-text" target="_blank" rel="noreferrer">Groq Speech to Text</a>
                </p>
              </div>
              <div className="space-y-2"><Label>Base URL</Label><Input value={baseUrl} onChange={(event) => setBaseUrl(event.target.value)} className="font-mono text-sm" placeholder="https://api.groq.com/openai/v1" /></div>
              <div className="space-y-2"><Label>GROQ_API_KEY</Label><SecretInput value={apiKey} onChange={setApiKey} placeholder="Use env var when empty" /></div>
              <div className="space-y-2">
                <Label>Timeout (ms)</Label>
                <Input type="number" min="1000" step="1000" value={timeoutMs} onChange={(event) => setTimeoutMs(event.target.value)} className="font-mono text-sm" />
              </div>
            </>
          ) : isMinimaxStt ? (
            <>
              <div className="space-y-2">
                <Label>MiniMax ASR model</Label>
                <Select value={model} onChange={(event) => setModel(event.target.value)}>
                  {MINIMAX_STT_MODELS.map((option) => <SelectItem key={option} value={option}>{option}</SelectItem>)}
                  {model && !MINIMAX_STT_MODELS.includes(model as typeof MINIMAX_STT_MODELS[number]) && (
                    <SelectItem value={model}>{model}</SelectItem>
                  )}
                </Select>
                <p className="text-[11px] text-muted-foreground">
                  调用 <code className="rounded bg-muted px-1">/v1/speech_to_text</code>，词级时间戳需
                  {' '}<code className="rounded bg-muted px-1">response_format=verbose_json</code>
                  {' '}+ <code className="rounded bg-muted px-1">timestamp_level=word</code>。
                  单次上限 500 秒 / 50MB。见{' '}
                  <a className="underline" href="https://platform.minimax.io/docs/api-reference/speech-to-text" target="_blank" rel="noreferrer">MiniMax Speech to Text</a>
                </p>
              </div>
              <div className="space-y-2"><Label>Base URL</Label><Input value={baseUrl} onChange={(event) => setBaseUrl(event.target.value)} className="font-mono text-sm" placeholder="https://api.minimax.io" /></div>
              <div className="space-y-2"><Label>MINIMAX_API_KEY</Label><SecretInput value={apiKey} onChange={setApiKey} placeholder="可与 TTS 共用；空则读 env" /></div>
              <div className="space-y-2">
                <Label>Timeout (ms)</Label>
                <Input type="number" min="1000" step="1000" value={timeoutMs} onChange={(event) => setTimeoutMs(event.target.value)} className="font-mono text-sm" />
              </div>
            </>
          ) : isParaformerStt ? (
            <>
              <div className="space-y-2">
                <Label>Paraformer model</Label>
                <Select value={model} onChange={(event) => setModel(event.target.value)}>
                  {PARAFORMER_STT_MODELS.map((option) => <SelectItem key={option} value={option}>{option}</SelectItem>)}
                  {model && !PARAFORMER_STT_MODELS.includes(model as typeof PARAFORMER_STT_MODELS[number]) && (
                    <SelectItem value={model}>{model}</SelectItem>
                  )}
                </Select>
                <p className="text-[11px] text-muted-foreground">
                  百炼异步转写：提交 file_url → 轮询 task → 下载结果 JSON（含 words.begin_time/end_time）。
                  需华北2（北京）API Key。见{' '}
                  <a className="underline" href="https://help.aliyun.com/zh/model-studio/paraformer-recorded-speech-recognition-restful-api" target="_blank" rel="noreferrer">Paraformer HTTP API</a>
                </p>
              </div>
              <div className="space-y-2"><Label>Base URL</Label><Input value={baseUrl} onChange={(event) => setBaseUrl(event.target.value)} className="font-mono text-sm" placeholder="https://dashscope.aliyuncs.com" /></div>
              <div className="space-y-2"><Label>DASHSCOPE_API_KEY</Label><SecretInput value={apiKey} onChange={setApiKey} placeholder="可与百炼 LLM 共用；空则读 env" /></div>
              <div className="space-y-2">
                <Label>Timeout (ms)</Label>
                <Input type="number" min="1000" step="1000" value={timeoutMs} onChange={(event) => setTimeoutMs(event.target.value)} className="font-mono text-sm" />
              </div>
            </>
          ) : isMiniMax ? (
            <>
              <div className="space-y-2"><Label>MiniMax model</Label><Select value={model} onChange={(event) => setModel(event.target.value)}>{MINIMAX_MODELS.map((option) => <SelectItem key={option} value={option}>{option}</SelectItem>)}</Select></div>
              <div className="space-y-2"><Label>Base URL</Label><Input value={baseUrl} onChange={(event) => setBaseUrl(event.target.value)} className="font-mono text-sm" placeholder="https://api.minimax.io" /></div>
              <div className="space-y-2"><Label>MINIMAX_API_KEY</Label><SecretInput value={apiKey} onChange={setApiKey} placeholder="Use env var when empty" /></div>
              <div className="space-y-2"><Label>MINIMAX_GROUP_ID</Label><Input value={groupId} onChange={(event) => setGroupId(event.target.value)} className="font-mono text-sm" placeholder="1943473439796896389" /></div>
              <div className="space-y-2">
                <Label>Random voice IDs</Label>
                <div className="rounded-md border border-border/70 bg-muted/10">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/70 px-2.5 py-2">
                    <span className="text-xs text-muted-foreground">Selected {selectedRandomVoiceIds.length}/{MINIMAX_ENGLISH_VOICES.length}</span>
                    <div className="flex gap-1.5">
                      <Button type="button" size="sm" variant="outline" className="h-7 text-[11px]" onClick={() => setSelectedRandomVoiceIds(MINIMAX_BALANCED_ENGLISH_VOICE_IDS)}>Balanced</Button>
                      <Button type="button" size="sm" variant="outline" className="h-7 text-[11px]" onClick={() => setSelectedRandomVoiceIds(MINIMAX_ENGLISH_VOICES.map((voice) => voice.id))}>All styles</Button>
                      <Button type="button" size="sm" variant="ghost" className="h-7 text-[11px]" onClick={() => setSelectedRandomVoiceIds([])}>Clear</Button>
                    </div>
                  </div>
                  <div className="max-h-56 overflow-y-auto p-2">
                    <div className="grid gap-1.5 sm:grid-cols-2">
                      {MINIMAX_ENGLISH_VOICES.map((voice) => {
                        const selected = selectedRandomVoiceIds.includes(voice.id);
                        return (
                          <button
                            key={voice.id}
                            type="button"
                            onClick={() => toggleRandomVoice(voice.id)}
                            className={cn(
                              'flex min-h-9 items-center gap-2 rounded-md border px-2 py-1.5 text-left transition-colors',
                              selected ? 'border-primary/50 bg-primary/5 text-foreground' : 'border-border/60 bg-background hover:bg-muted/40',
                            )}
                          >
                            <span className={cn('flex size-4 shrink-0 items-center justify-center rounded border', selected ? 'border-primary bg-primary text-primary-foreground' : 'border-border bg-muted/20')}>
                              {selected && <Check className="size-3" />}
                            </span>
                            <span className="min-w-0">
                              <span className="block truncate text-xs font-medium">{voice.label}</span>
                              <span className="mt-0.5 flex min-w-0 items-center gap-1.5">
                                <Badge variant={voice.tone === 'balanced' ? 'secondary' : voice.tone === 'extreme' ? 'destructive' : 'outline'} className="h-4 px-1 text-[9px] capitalize">{voice.tone}</Badge>
                                <span className="truncate font-mono text-[10px] text-muted-foreground">{voice.id}</span>
                              </span>
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>
                <Textarea
                  value={randomVoiceIds}
                  onChange={(event) => setRandomVoiceIds(event.target.value)}
                  className="min-h-16 font-mono text-xs"
                  placeholder={'English_Trustworth_Man\nEnglish_CalmWoman'}
                />
                <p className="text-[11px] text-muted-foreground">Official MiniMax English system voices are listed above. You can also edit the final saved list manually.</p>
                <p className="text-[11px] text-muted-foreground">Use Balanced for learning exercises. All styles includes bright, child, deep, whisper, and character voices, so pitch may vary a lot.</p>
              </div>
            </>
          ) : isHume ? (
            <>
              <div className="space-y-2"><Label>Hume Octave version</Label><Select value={model} onChange={(event) => setModel(event.target.value)}>{HUME_MODELS.map((option) => <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>)}</Select></div>
              <div className="space-y-2"><Label>HUME_API_KEY</Label><Input type="password" value={apiKey} onChange={(event) => setApiKey(event.target.value)} className="font-mono text-sm" placeholder="Use env var when empty" /></div>
              <div className="grid grid-cols-[minmax(0,1fr)_9rem] gap-2">
                <div className="space-y-2"><Label>Default voice</Label><Input value={voiceName} onChange={(event) => setVoiceName(event.target.value)} className="font-mono text-sm" placeholder="Ava Song" /></div>
                <div className="space-y-2"><Label>Provider</Label><Select value={voiceProvider} onChange={(event) => setVoiceProvider(event.target.value)}><SelectItem value="HUME_AI">Hume</SelectItem><SelectItem value="CUSTOM_VOICE">Custom</SelectItem></Select></div>
              </div>
            </>
          ) : isElevenLabs ? (
            <>
              <div className="space-y-2"><Label>ElevenLabs model</Label><Select value={model} onChange={(event) => setModel(event.target.value)}>{ELEVENLABS_MODELS.map((option) => <SelectItem key={option} value={option}>{option}</SelectItem>)}</Select></div>
              <div className="space-y-2"><Label>Base URL</Label><Input value={baseUrl} onChange={(event) => setBaseUrl(event.target.value)} className="font-mono text-sm" placeholder="https://api.elevenlabs.io" /></div>
              <div className="space-y-2"><Label>ELEVENLABS_API_KEY</Label><Input type="password" value={apiKey} onChange={(event) => setApiKey(event.target.value)} className="font-mono text-sm" placeholder="Use env var when empty" /></div>
              <div className="space-y-2"><Label>Default voice ID</Label><Input value={elevenLabsVoiceId} onChange={(event) => setElevenLabsVoiceId(event.target.value)} className="font-mono text-sm" placeholder="JBFqnCBsd6RMkjVDRZzb" /></div>
            </>
          ) : isEntts ? (
            <>
              <div className="flex flex-col gap-2"><Label>ENTTS model</Label><Input value={model} readOnly className="font-mono text-sm" /></div>
              <div className="flex flex-col gap-2"><Label>Base URL</Label><Input value={baseUrl} onChange={(event) => setBaseUrl(event.target.value)} className="font-mono text-sm" placeholder="https://www.entts.com" /></div>
              <div className="flex flex-col gap-2">
                <Label>Default English voice</Label>
                <Select value={enttsVoiceId} onChange={(event) => setEnttsVoiceId(event.target.value)}>
                  {ENTTS_VOICES.map((voice) => <SelectItem key={voice.value} value={voice.value}>{voice.label}</SelectItem>)}
                </Select>
                <p className="text-[11px] text-muted-foreground">ENTTS is keyless and provides four fixed American/British English voices. The base URL remains configurable for service changes.</p>
              </div>
            </>
          ) : isDeepSeek ? (
            <>
              <div className="flex flex-col gap-2">
                <Label>DeepSeek model</Label>
                <Select value={model} onChange={(event) => setModel(event.target.value)}>
                  {DEEPSEEK_MODELS.map((option) => <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>)}
                  {model && !DEEPSEEK_MODELS.some((option) => option.value === model) && (
                    <SelectItem value={model}>{model}</SelectItem>
                  )}
                </Select>
                <p className="text-[11px] text-muted-foreground">{DEEPSEEK_MODELS.find((option) => option.value === model)?.hint}</p>
                <DeepSeekPricingNote model={model} />
              </div>
              <div className="space-y-2"><Label>Base URL</Label><Input value={baseUrl} onChange={(event) => setBaseUrl(event.target.value)} className="font-mono text-sm" placeholder="https://api.deepseek.com" /></div>
              <div className="space-y-2"><Label>DEEPSEEK_API_KEY</Label><Input type="password" value={apiKey} onChange={(event) => setApiKey(event.target.value)} className="font-mono text-sm" placeholder="Use env var when empty" /></div>
            </>
          ) : isBailian ? (
            <>
              <div className="space-y-2">
                <Label>模型名</Label>
                <Input value={model} onChange={(event) => setModel(event.target.value)} className="font-mono text-sm" placeholder="qwen3.7-plus" />
                <div className="flex flex-wrap gap-1.5">
                  {BAILIAN_MODELS.map((option) => (
                    <Button key={option.value} type="button" size="sm" variant={model.trim() === option.value ? 'secondary' : 'outline'} className="h-7 text-[11px]" onClick={() => setModel(option.value)}>
                      {option.label}
                    </Button>
                  ))}
                </div>
                <p className="text-[11px] text-muted-foreground">
                  {BAILIAN_MODELS.find((option) => option.value === model.trim())?.hint || '填写百炼控制台里的模型名。预设之外的自定义模型也可以直接保存，例如 qwen3.7-plus。'}
                </p>
              </div>
              <div className="space-y-2"><Label>Base URL</Label><Input value={baseUrl} onChange={(event) => setBaseUrl(event.target.value)} className="font-mono text-sm" placeholder="https://dashscope.aliyuncs.com/compatible-mode/v1" /></div>
              <div className="space-y-2"><Label>DASHSCOPE_API_KEY</Label><Input type="password" value={apiKey} onChange={(event) => setApiKey(event.target.value)} className="font-mono text-sm" placeholder="Use env var when empty" /></div>
            </>
          ) : (
            <>
              <div className="space-y-2"><Label>Model</Label><Input value={model} onChange={(event) => setModel(event.target.value)} placeholder="deepseek-v4-pro / gpt-4o" /></div>
              <div className="space-y-2"><Label>Base URL</Label><Input value={baseUrl} onChange={(event) => setBaseUrl(event.target.value)} className="font-mono text-sm" placeholder="https://api.example.com/v1" /></div>
              <div className="space-y-2"><Label>API Key</Label><Input type="password" value={apiKey} onChange={(event) => setApiKey(event.target.value)} className="font-mono text-sm" placeholder="Use env var when empty" /></div>
            </>
          )}

          {isStt && !isWhisper && !isTencentAsr && (
            <div className="rounded-lg border bg-muted/20 p-3">
              <div className="space-y-3">
                {!isMinimaxStt && !isParaformerStt && (
                  <div className="space-y-2"><Label>Temperature ({temperature})</Label><Input type="range" min="0" max="1" step="0.1" value={temperature} onChange={(event) => setTemperature(event.target.value)} /></div>
                )}
                <div className="flex items-center justify-between rounded-md bg-background px-3 py-2"><div><Label className="text-sm">Word timestamps</Label><p className="text-[11px] text-muted-foreground">{isMinimaxStt ? 'Maps to timestamp_level=word + verbose_json.' : isParaformerStt ? 'Paraformer 固定返回词时间戳（ms）。' : 'Required for listening sentence timelines. Groq supports word + segment.'}</p></div><Switch checked={enableTimestamps} onCheckedChange={setEnableTimestamps} /></div>
              </div>
            </div>
          )}
        </div>

        <DialogFooter><Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button><Button onClick={handleSave} disabled={saving}>{saving && <Loader2 className="mr-1.5 size-3.5 animate-spin" />}Save</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function AddLlmDialog({ open, onOpenChange, onCreated }: { open: boolean; onOpenChange: (open: boolean) => void; onCreated: () => void }) {
  const [provider, setProvider] = useState('');
  const [label, setLabel] = useState('');
  const [model, setModel] = useState('');
  const [baseUrl, setBaseUrl] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setProvider('');
    setLabel('');
    setModel('');
    setBaseUrl('');
    setApiKey('');
    setMessage(null);
  }, [open]);

  const handleCreate = async () => {
    setSaving(true);
    setMessage(null);
    try {
      await createAiProvider({ type: 'llm', provider, label, model, baseUrl, apiKey });
      onCreated();
      onOpenChange(false);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Create failed');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogTitle className="flex items-center gap-2"><Plus className="size-4" />Add LLM model</DialogTitle>
        <DialogDescription>Add an OpenAI-compatible LLM provider.</DialogDescription>
        {message && <div className="rounded-md bg-destructive/10 px-3 py-2 text-xs text-destructive">{message}</div>}
        <div className="space-y-4 py-2">
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-2"><Label>Provider key</Label><Input value={provider} onChange={(event) => setProvider(event.target.value)} className="font-mono text-sm" placeholder="openrouter" /></div>
            <div className="space-y-2"><Label>Display name</Label><Input value={label} onChange={(event) => setLabel(event.target.value)} placeholder="OpenRouter" /></div>
          </div>
          <div className="space-y-2"><Label>Model</Label><Input value={model} onChange={(event) => setModel(event.target.value)} className="font-mono text-sm" placeholder="provider/model-name" /></div>
          <div className="space-y-2"><Label>Base URL</Label><Input value={baseUrl} onChange={(event) => setBaseUrl(event.target.value)} className="font-mono text-sm" placeholder="https://api.example.com/v1" /></div>
          <div className="space-y-2"><Label>API Key</Label><Input type="password" value={apiKey} onChange={(event) => setApiKey(event.target.value)} className="font-mono text-sm" placeholder="sk-..." /></div>
        </div>
        <DialogFooter><Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button><Button onClick={handleCreate} disabled={saving || !provider.trim() || !label.trim()}>{saving && <Loader2 className="mr-1.5 size-3.5 animate-spin" />}Add</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function DeleteProviderDialog({ item, open, onOpenChange, onDeleted }: { item: AiProviderItem | null; open: boolean; onOpenChange: (open: boolean) => void; onDeleted: () => void }) {
  const [deleting, setDeleting] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    if (open) setMessage(null);
  }, [open]);

  if (!item) return null;

  const handleDelete = async () => {
    setDeleting(true);
    setMessage(null);
    try {
      await deleteAiProvider(item.id);
      onDeleted();
      onOpenChange(false);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Delete failed');
    } finally {
      setDeleting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogTitle className="flex items-center gap-2"><Trash2 className="size-4 text-destructive" />Delete model</DialogTitle>
        <DialogDescription>Built-in or active providers cannot be deleted.</DialogDescription>
        <div className="rounded-md bg-muted/40 p-3 text-sm"><p className="font-medium">{item.label}</p><p className="mt-1 truncate font-mono text-xs text-muted-foreground">{item.provider} · {item.model || 'no model'}</p></div>
        {message && <div className="rounded-md bg-destructive/10 px-3 py-2 text-xs text-destructive">{message}</div>}
        <DialogFooter><Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button><Button variant="destructive" onClick={handleDelete} disabled={deleting}>{deleting && <Loader2 className="mr-1.5 size-3.5 animate-spin" />}Delete</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function TestDialog({ item, open, onOpenChange }: { item: AiProviderItem | null; open: boolean; onOpenChange: (open: boolean) => void }) {
  const [state, setState] = useState<TestState>(DEFAULT_TEST_STATE);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sttResult, setSttResult] = useState<SttTestResult | null>(null);
  const [ttsResult, setTtsResult] = useState<TtsTestResult | null>(null);
  const [llmResult, setLlmResult] = useState<LlmTestResult | null>(null);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [currentTime, setCurrentTime] = useState(0);
  const [elapsedMs, setElapsedMs] = useState<number | null>(null);

  useEffect(() => {
    if (!item || !open) return;
    const ttsDefaults = Object.fromEntries(getTtsFields(item).map((field) => [field.key, field.value]));
    const config = item.config as Record<string, unknown> | undefined;
    setState({
      ...DEFAULT_TEST_STATE,
      voiceId: item.provider === 'hume' && typeof config?.voiceName === 'string'
        ? config.voiceName
        : item.provider === 'elevenlabs' && typeof config?.voiceId === 'string'
          ? config.voiceId
          : item.provider === 'entts' && typeof config?.voiceId === 'string'
            ? config.voiceId
          : '',
      params: {
        ...ttsDefaults,
        ...(item.provider === 'hume' && typeof config?.voiceProvider === 'string' ? { voice_provider: config.voiceProvider } : {}),
      },
      temperature: String(config?.temperature ?? '0.2'),
      enableTimestamps: config?.enableTimestamps !== false,
    });
    setError(null);
    setSttResult(null);
    setTtsResult(null);
    setLlmResult(null);
    setCurrentTime(0);
    setElapsedMs(null);
  }, [item, open]);

  useEffect(() => () => {
    if (audioUrl) URL.revokeObjectURL(audioUrl);
  }, [audioUrl]);

  const setNewAudioUrl = (url: string | null) => {
    setAudioUrl((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return url;
    });
  };

  if (!item) return null;

  const words = sttResult?.wordTimestamps ?? ttsResult?.wordTimestamps ?? null;
  const supportsWordTimestamps = item.type !== 'stt' || item.provider !== 'tencent';
  const supportsTemperature = item.type !== 'stt' || (item.provider !== 'tencent' && item.provider !== 'minimax' && item.provider !== 'paraformer');

  const runTest = async () => {
    setRunning(true);
    setError(null);
    setSttResult(null);
    setTtsResult(null);
    setLlmResult(null);
    setCurrentTime(0);
    setElapsedMs(null);
    const startedAt = performance.now();
    try {
      if (item.type === 'stt') {
        if (!state.file) throw new Error('Please upload an audio file first.');
        setNewAudioUrl(URL.createObjectURL(state.file));
        const result = await testSttProvider(item, state.file, { language: state.language || undefined, temperature: supportsTemperature ? Number(state.temperature) : undefined, enableTimestamps: state.enableTimestamps });
        setElapsedMs(Math.round(performance.now() - startedAt));
        setSttResult(result);
        return;
      }
      if (item.type === 'tts') {
        if (!item.model) throw new Error('Please configure model first.');
        const params: Record<string, unknown> = {};
        for (const [key, value] of Object.entries(state.params)) {
          const numeric = Number(value);
          params[key] = value !== '' && Number.isFinite(numeric) ? numeric : value;
        }
        const result = await testTtsProvider(item, { text: state.text.trim(), voiceId: state.voiceId.trim(), params });
        setElapsedMs(Math.round(performance.now() - startedAt));
        setTtsResult(result);
        setNewAudioUrl(makeAudioUrl(result.audioBase64, result.mimeType));
        return;
      }
      const result = await testLlmProvider(item.id, state.prompt.trim());
      setElapsedMs(result.elapsedMs ?? Math.round(performance.now() - startedAt));
      setLlmResult(result);
      setNewAudioUrl(null);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Test failed');
    } finally {
      setRunning(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[88vh] overflow-y-auto sm:max-w-3xl">
        <DialogTitle className="flex items-center gap-2"><TestTube2 className="size-4" />Test {item.label}</DialogTitle>
        <DialogDescription>Run the selected provider with the current card config and test inputs.</DialogDescription>
        <div className="grid gap-4 lg:grid-cols-[minmax(0,0.95fr)_minmax(0,1.05fr)]">
          <div className="space-y-4">
            <div className="rounded-lg border bg-muted/20 p-3">
              <div className="mb-3 flex items-center gap-2"><Wand2 className="size-4 text-muted-foreground" /><span className="text-sm font-medium">Input</span></div>

              {item.type === 'stt' && (
                <div className="space-y-3">
                  <Label className="block">Audio file</Label>
                  <Input type="file" accept="audio/*,.webm,.m4a,.mp3,.wav,.ogg" onChange={(event) => setState((prev) => ({ ...prev, file: event.target.files?.[0] ?? null }))} />
                  <div className={cn('grid gap-2', supportsTemperature ? 'grid-cols-2' : 'grid-cols-1')}>
                    <div className="space-y-2"><Label>Language</Label><Select value={state.language} onChange={(event) => setState((prev) => ({ ...prev, language: event.target.value }))}><SelectItem value="">Auto detect</SelectItem><SelectItem value="en">English</SelectItem><SelectItem value="zh-CN">Chinese</SelectItem></Select></div>
                    {supportsTemperature && <div className="space-y-2"><Label>Temperature</Label><Input type="number" min="0" max="1" step="0.1" value={state.temperature} onChange={(event) => setState((prev) => ({ ...prev, temperature: event.target.value }))} /></div>}
                  </div>
                  {supportsWordTimestamps ? (
                    <div className="flex items-center justify-between rounded-md bg-background px-3 py-2"><span className="text-sm">Word timestamps</span><Switch checked={state.enableTimestamps} onCheckedChange={(value) => setState((prev) => ({ ...prev, enableTimestamps: value }))} /></div>
                  ) : (
                    <div className="rounded-md bg-background px-3 py-2 text-xs text-muted-foreground">Tencent SentenceRecognition does not return word timestamps.</div>
                  )}
                </div>
              )}

              {item.type === 'tts' && (
                <div className="space-y-3">
                  <div className="space-y-2"><Label>Text</Label><Textarea value={state.text} onChange={(event) => setState((prev) => ({ ...prev, text: event.target.value }))} className="min-h-28" /></div>
                  {item.provider === 'entts' ? (
                    <div className="flex flex-col gap-2"><Label>English voice</Label><Select value={state.voiceId || 'en-us-female'} onChange={(event) => setState((prev) => ({ ...prev, voiceId: event.target.value }))}>{ENTTS_VOICES.map((voice) => <SelectItem key={voice.value} value={voice.value}>{voice.label}</SelectItem>)}</Select></div>
                  ) : (
                    <div className="space-y-2"><Label>{item.provider === 'hume' ? 'Voice name / ID' : 'Voice ID'}</Label><Input value={state.voiceId} onChange={(event) => setState((prev) => ({ ...prev, voiceId: event.target.value }))} placeholder={item.provider === 'cartesia' ? 'Required by Cartesia' : item.provider === 'hume' ? 'Ava Song' : item.provider === 'elevenlabs' ? 'JBFqnCBsd6RMkjVDRZzb' : 'Leave empty to use default voice'} /></div>
                  )}
                  <div className="grid grid-cols-2 gap-2 lg:grid-cols-3">
                    {getTtsFields(item).map((field) => (
                      <div key={field.key} className="space-y-2">
                        <Label>{field.label}</Label>
                        {field.type === 'select' && field.options ? (
                          <Select value={state.params[field.key] ?? field.value} onChange={(event) => setState((prev) => ({ ...prev, params: { ...prev.params, [field.key]: event.target.value } }))}>{field.options.map((option) => <SelectItem key={option} value={option}>{option}</SelectItem>)}</Select>
                        ) : field.type === 'boolean' ? (
                          <div className="flex h-9 items-center justify-between rounded-md bg-background px-3"><span className="text-xs text-muted-foreground">{(state.params[field.key] ?? field.value) === 'true' ? 'On' : 'Off'}</span><Switch checked={(state.params[field.key] ?? field.value) === 'true'} onCheckedChange={(value) => setState((prev) => ({ ...prev, params: { ...prev.params, [field.key]: String(value) } }))} /></div>
                        ) : (
                          <Input type="number" min={field.min} max={field.max} step={field.step} value={state.params[field.key] ?? field.value} onChange={(event) => setState((prev) => ({ ...prev, params: { ...prev.params, [field.key]: event.target.value } }))} />
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {item.type === 'llm' && <div className="space-y-2"><Label>Prompt</Label><Textarea value={state.prompt} onChange={(event) => setState((prev) => ({ ...prev, prompt: event.target.value }))} className="min-h-40" /></div>}
            </div>

            <Button className="w-full" onClick={runTest} disabled={running}>{running ? <Loader2 className="mr-2 size-4 animate-spin" /> : <Wand2 className="mr-2 size-4" />}{running ? 'Testing...' : 'Run test'}</Button>
            {error && <div className="flex gap-2 rounded-lg border border-destructive/25 bg-destructive/10 p-3 text-sm text-destructive"><AlertCircle className="mt-0.5 size-4 shrink-0" /><span>{error}</span></div>}
          </div>

          <div className="space-y-4">
            <div className="rounded-lg border bg-background p-3">
              <div className="mb-3 flex items-center justify-between">
                <div className="flex items-center gap-2 text-sm font-medium"><FileAudio className="size-4 text-muted-foreground" />Result</div>
                <div className="flex items-center gap-2">
                  {elapsedMs !== null && <Badge variant="outline" className={cn('gap-1 font-mono', getLatencyTone(elapsedMs))}><Clock3 className="size-3" />{formatLatency(elapsedMs)}</Badge>}
                  {(sttResult || ttsResult || llmResult) && <Badge variant="secondary" className="gap-1"><CheckCircle2 className="size-3" />Returned</Badge>}
                </div>
              </div>

              {elapsedMs !== null && (
                <div className="mb-3 grid grid-cols-[auto_minmax(0,1fr)] items-center gap-3 rounded-md bg-muted/40 px-3 py-2">
                  <div className="flex size-8 items-center justify-center rounded bg-background"><Clock3 className={cn('size-4', getLatencyTone(elapsedMs))} /></div>
                  <div className="min-w-0">
                    <div className="flex items-center justify-between gap-3"><span className="text-xs text-muted-foreground">Latency</span><span className={cn('font-mono text-sm font-semibold', getLatencyTone(elapsedMs))}>{formatLatency(elapsedMs)}</span></div>
                    <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-background"><div className={cn('h-full rounded-full transition-all', elapsedMs < 1500 ? 'bg-emerald-500' : elapsedMs < 6000 ? 'bg-amber-500' : 'bg-destructive')} style={{ width: `${Math.min(100, Math.max(8, (elapsedMs / 10_000) * 100))}%` }} /></div>
                    <p className={cn('mt-1 text-[11px]', getLatencyTone(elapsedMs))}>{getLatencyLabel(elapsedMs)}</p>
                  </div>
                </div>
              )}

              {audioUrl && <audio className="mb-3 w-full" controls src={audioUrl} onTimeUpdate={(event) => setCurrentTime(event.currentTarget.currentTime)} onSeeked={(event) => setCurrentTime(event.currentTarget.currentTime)} />}
              {(item.type === 'tts' || (item.type === 'stt' && supportsWordTimestamps)) && <WordTimeline words={words} currentTime={currentTime} />}
              {item.type === 'stt' && !supportsWordTimestamps && <div className="rounded-lg border border-dashed bg-muted/20 px-3 py-6 text-center text-sm text-muted-foreground">This provider does not return word timestamps.</div>}
              {sttResult && <div className="mt-3 rounded-md bg-muted/40 p-3"><p className="mb-1 text-xs text-muted-foreground">Transcript</p><p className="whitespace-pre-wrap text-sm">{sttResult.text || 'No text recognized'}</p></div>}
              {ttsResult && <div className="mt-3 grid grid-cols-2 gap-2 text-xs"><div className="rounded-md bg-muted/40 p-2"><p className="text-muted-foreground">Audio MIME</p><p className="font-mono">{ttsResult.mimeType}</p></div><div className="rounded-md bg-muted/40 p-2"><p className="text-muted-foreground">Timestamps</p><p>{ttsResult.wordTimestamps?.length ?? 0}</p></div></div>}
              {llmResult && <div className="space-y-3"><div className="flex flex-wrap gap-2 text-xs"><Badge variant="outline" className="gap-1"><Clock3 className="size-3" />{formatLatency(elapsedMs ?? llmResult.elapsedMs)}</Badge><Badge variant="outline">{llmResult.provider}</Badge><Badge variant="outline">{llmResult.model}</Badge></div><div className="rounded-md bg-muted/40 p-3"><p className="mb-1 text-xs text-muted-foreground">Reply</p><p className="whitespace-pre-wrap text-sm leading-relaxed">{llmResult.text}</p></div></div>}
              {!sttResult && !ttsResult && !llmResult && !running && <div className="flex min-h-40 items-center justify-center rounded-lg border border-dashed text-sm text-muted-foreground">Run a test to see audio, timestamps, latency, or model output.</div>}
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function AdminAiModelsPage() {
  const [grouped, setGrouped] = useState<Record<string, AiProviderItem[]>>({});
  const [loading, setLoading] = useState(true);
  const { searchParams, updateQuery } = useAdminQueryPatch();
  const activeTab = ['stt', 'tts', 'llm'].includes(readQueryText(searchParams.get('tab'))) ? readQueryText(searchParams.get('tab')) : 'stt';
  const [configItem, setConfigItem] = useState<AiProviderItem | null>(null);
  const [testItem, setTestItem] = useState<AiProviderItem | null>(null);
  const [deleteItem, setDeleteItem] = useState<AiProviderItem | null>(null);
  const [addLlmOpen, setAddLlmOpen] = useState(false);
  const [activatingId, setActivatingId] = useState<string | null>(null);

  const fetchData = useCallback(async () => {
    setLoading(true);
    try {
      setGrouped(await listAiProviders());
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  const activeByType = useCallback((type: string) => grouped[type]?.find((item) => item.isActive), [grouped]);
  const currentLine = useMemo(() => TABS.map((tab) => ({ tab, item: activeByType(tab.key) })), [activeByType]);

  const handleActivate = async (item: AiProviderItem) => {
    setActivatingId(item.id);
    try {
      await activateAiProvider(item.id);
      await fetchData();
    } finally {
      setActivatingId(null);
    }
  };

  if (loading) {
    return <div className="space-y-3"><Skeleton className="h-8 w-56" /><Skeleton className="h-80 w-full" /></div>;
  }

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-3 border-b pb-3">
        <div><h1 className="text-xl font-semibold tracking-normal">AI Models</h1><p className="mt-0.5 text-xs text-muted-foreground">Configure STT / TTS / LLM providers and run provider-specific tests.</p></div>
        <Button variant="outline" size="sm" onClick={fetchData} className="h-8 shrink-0"><RefreshCw className="mr-1.5 size-3.5" />Refresh</Button>
      </div>

      <Tabs value={activeTab} onValueChange={(value) => updateQuery({ tab: value }, { tab: 'stt' })} className="min-w-0">
        <TabsList className="grid h-10 w-full grid-cols-3 rounded-md bg-muted/50 p-1">
          {TABS.map((tab) => {
            const active = activeByType(tab.key);
            return (
              <TabsTrigger key={tab.key} value={tab.key} className="h-8 gap-2 rounded">
                <tab.icon className={cn('size-4', activeTab === tab.key && tab.accent)} />
                <span className="hidden sm:inline">{tab.label}</span>
                <span className="sm:hidden">{tab.short}</span>
                {active && <span className="hidden max-w-24 truncate rounded bg-background px-1.5 py-0.5 text-[10px] text-muted-foreground md:inline">{active.label}</span>}
              </TabsTrigger>
            );
          })}
        </TabsList>

        <div className="mt-2 flex flex-wrap items-center gap-1.5 rounded-md bg-muted/30 px-2 py-1.5">
          <span className="mr-1 text-[11px] text-muted-foreground">Current</span>
          {currentLine.map(({ tab, item }) => (
            <Badge key={tab.key} variant="secondary" className="h-6 gap-1 rounded px-1.5 text-[10px]"><tab.icon className={cn('size-3', tab.accent)} />{tab.short}: {item ? item.label : 'None'}</Badge>
          ))}
        </div>

        {activeTab === 'llm' && <div className="mt-2 flex justify-end"><Button size="sm" className="h-8" onClick={() => setAddLlmOpen(true)}><Plus className="mr-1.5 size-3.5" />Add model</Button></div>}

        {TABS.map((tab) => (
          <TabsContent key={tab.key} value={tab.key} className="mt-3">
            {(grouped[tab.key] ?? []).length ? (
              <div className="grid min-w-0 gap-3 sm:grid-cols-2 xl:grid-cols-[repeat(3,minmax(0,1fr))]">
                {(grouped[tab.key] ?? []).map((item) => (
                  <ProviderCard key={item.id} item={item} activating={activatingId === item.id} onActivate={handleActivate} onConfigure={setConfigItem} onTest={setTestItem} onDelete={setDeleteItem} />
                ))}
              </div>
            ) : (
              <div className="rounded-md border border-dashed py-12 text-center text-sm text-muted-foreground">No {tab.label} providers</div>
            )}
          </TabsContent>
        ))}
      </Tabs>

      <ConfigDialog open={!!configItem} onOpenChange={(open) => { if (!open) setConfigItem(null); }} item={configItem} onSaved={fetchData} />
      <TestDialog open={!!testItem} onOpenChange={(open) => { if (!open) setTestItem(null); }} item={testItem} />
      <AddLlmDialog open={addLlmOpen} onOpenChange={setAddLlmOpen} onCreated={fetchData} />
      <DeleteProviderDialog open={!!deleteItem} onOpenChange={(open) => { if (!open) setDeleteItem(null); }} item={deleteItem} onDeleted={fetchData} />
    </div>
  );
}
