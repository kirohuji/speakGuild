import { type ReactNode, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ExternalLink } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { cn } from '@/lib/cn'
import type { DictionaryCluster, DictionaryEntry, DictionarySense } from '@/features/admin/api-dictionary'

const POS_LABELS_CN: Record<string, string> = {
  noun: '名',
  verb: '动',
  adj: '形',
  adv: '副',
  pronoun: '代',
  preposition: '介',
  conjunction: '连',
  interjection: '叹',
  determiner: '限',
  article: '冠',
  other: '',
}

const POS_LABELS: Record<string, string> = {
  noun: 'n.',
  verb: 'v.',
  adj: 'adj.',
  adv: 'adv.',
  pronoun: 'pron.',
  preposition: 'prep.',
  conjunction: 'conj.',
  interjection: 'interj.',
  determiner: 'det.',
  article: 'art.',
  other: '',
}

function parseZhQualifiers(zh: string): { qualifiers: string[]; text: string } {
  const match = zh.match(/^（([^）]+)）\s*/)
  if (!match) return { qualifiers: [], text: zh }
  return {
    qualifiers: match[1].split(/[，,、]/).map((item) => item.trim()).filter(Boolean),
    text: zh.slice(match[0].length),
  }
}

function parseEnQualifiers(en: string): { qualifiers: string[]; text: string } {
  const match = en.match(/^\(([^)]+)\)\s*/)
  if (!match) return { qualifiers: [], text: en }
  return {
    qualifiers: match[1].split(/[,，、]/).map((item) => item.trim()).filter(Boolean),
    text: en.slice(match[0].length),
  }
}

function highlightWord(text: string, word: string): ReactNode {
  if (!word || !text) return text
  const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const isCJK = /^[\u4e00-\u9fff]+$/.test(word)
  const pattern = isCJK ? escaped : `\\b${escaped}\\b`
  const regex = new RegExp(`(${pattern})`, 'gi')
  return text.split(regex).map((part, index) =>
    regex.test(part) ? <strong key={index} className="font-semibold text-foreground">{part}</strong> : part,
  )
}

function clusterName(cluster: DictionaryCluster) {
  const zh = cluster.senses?.[0]?.translations?.zh
  if (zh && zh.length <= 12) return zh
  if (zh) return `${zh.substring(0, 10)}...`
  return cluster.label.length > 40 ? `${cluster.label.substring(0, 37)}...` : cluster.label
}

function DictionaryEmptyState({ text }: { text: string }) {
  return <p className="text-sm text-muted-foreground">{text}</p>
}

function DictionarySenseRow({ sense, index }: { sense: DictionarySense; index: number }) {
  const { qualifiers: zhQuals, text: cleanZh } = parseZhQualifiers(sense.translations?.zh ?? '')
  const { qualifiers: enQuals, text: cleanEn } = parseEnQualifiers(sense.definition ?? '')

  return (
    <div className="space-y-2">
      <div className="flex items-start gap-2">
        <span className="mt-0.5 min-w-5 text-right text-xs tabular-nums text-muted-foreground/45">{index}.</span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
            <p className={cn('text-sm font-medium leading-6 text-foreground', !cleanZh && 'font-english')}>
              {cleanZh || sense.definition.substring(0, 80)}
            </p>
            {zhQuals.map((qualifier) => (
              <span key={qualifier} className="rounded px-1 py-0 text-[10px] leading-4 text-muted-foreground">
                {qualifier}
              </span>
            ))}
            {sense.frequency === 'uncommon' && (
              <span className="rounded px-1 py-0 text-[10px] leading-4 text-muted-foreground/65">不常用</span>
            )}
          </div>
          {sense.definition && (
            <div className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-1">
              <p className="font-english text-xs leading-5 text-muted-foreground">{cleanEn}</p>
              {enQuals.map((qualifier) => (
                <span key={qualifier} className="rounded px-1 py-0 text-[10px] leading-4 text-muted-foreground">
                  {qualifier}
                </span>
              ))}
            </div>
          )}
        </div>
      </div>

      {(sense.synonyms.length > 0 || sense.antonyms.length > 0) && (
        <div className="ml-7 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground/60">
          {sense.synonyms.length > 0 && (
            <span>
              <span className="font-medium">近</span> {sense.synonyms.slice(0, 5).join(' · ')}
            </span>
          )}
          {sense.antonyms.length > 0 && (
            <span>
              <span className="font-medium">反</span> {sense.antonyms.slice(0, 5).join(' · ')}
            </span>
          )}
        </div>
      )}
    </div>
  )
}

function DictionaryClusterSection({ cluster, showUncommon }: { cluster: DictionaryCluster; showUncommon: boolean }) {
  const { t } = useTranslation()
  const commonSenses = cluster.senses.filter((sense) => sense.frequency !== 'uncommon')
  const senses = showUncommon ? cluster.senses : commonSenses
  const cnLabel = cluster.posBucket
    ? t(`insight.pos.${cluster.posBucket}`, { defaultValue: POS_LABELS_CN[cluster.posBucket] ?? '' })
    : ''
  const enLabel = POS_LABELS[cluster.posBucket] ?? cluster.posBucket

  return (
    <section>
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <Badge variant="secondary" className="rounded-md px-1.5 py-0.5 text-xs font-bold">
          {cnLabel || enLabel}
        </Badge>
        <span className="text-[11px] leading-4 text-muted-foreground/70">{clusterName(cluster)}</span>
        {cluster.senses.length > 1 && (
          <span className="text-[11px] text-muted-foreground/45">
            {t('insight.senseShort', { count: cluster.senses.length })}
          </span>
        )}
      </div>
      {senses.length > 0 ? (
        <div className="space-y-3">
          {senses.map((sense, index) => (
            <DictionarySenseRow key={sense.id} sense={sense} index={index + 1} />
          ))}
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">{t('insight.noCommonMeaning')}</p>
      )}
    </section>
  )
}

export function ManagedDictionaryView({
  entry,
  showUncommon,
  onToggleUncommon,
}: {
  entry: DictionaryEntry
  showUncommon: boolean
  onToggleUncommon: () => void
}) {
  const { t } = useTranslation()
  const clusters = (entry.senseClusters ?? []).slice().sort((a, b) => a.rank - b.rank)
  const allSenseCount = clusters.reduce((sum, cluster) => sum + (cluster.senses?.length ?? 0), 0)
  const dictionaryExamples = clusters
    .flatMap((cluster) => cluster.senses ?? [])
    .filter((sense) => showUncommon || sense.frequency !== 'uncommon')
    .flatMap((sense) => sense.examples ?? [])
    .filter((example) => example.en?.trim())
  const uncommonCount = clusters
    .flatMap((cluster) => cluster.senses ?? [])
    .filter((sense) => sense.frequency === 'uncommon').length

  return (
    <div className="space-y-4">
      <section className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h3 className="font-english text-xl font-bold leading-tight text-foreground">{entry.word}</h3>
          {uncommonCount > 0 && (
            <button
              type="button"
              onClick={onToggleUncommon}
              className="shrink-0 rounded border border-border/60 px-1.5 py-0.5 text-[11px] text-muted-foreground transition-colors hover:border-primary/40 hover:text-foreground"
            >
              {showUncommon ? t('insight.hideUncommon') : t('insight.showUncommon', { count: uncommonCount })}
            </button>
          )}
        </div>

        {entry.wordForms?.length > 0 && (
          <div className="flex items-baseline gap-2">
            <span className="shrink-0 text-xs font-medium text-muted-foreground/60">{t('insight.wordForms')}</span>
            <div className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1">
              {entry.wordForms.slice(0, 10).map((form) => (
                <span key={`${form.word}-${form.tags.join('-')}`} className="inline-flex items-baseline gap-1.5">
                  <span className="font-english text-sm font-semibold text-foreground/85">{form.word}</span>
                  {form.tags?.length > 0 && (
                    <span className="text-[11px] text-muted-foreground/55">{form.tags.join(', ')}</span>
                  )}
                </span>
              ))}
            </div>
          </div>
        )}

        {entry.entrySynonyms?.length > 0 && (
          <div className="flex items-baseline gap-2">
            <span className="shrink-0 text-xs font-medium text-muted-foreground/60">{t('insight.synonyms')}</span>
            <p className="font-english text-[13px] leading-5 text-foreground/70">
              {entry.entrySynonyms.slice(0, 16).join(', ')}
              {entry.entrySynonyms.length > 16 && (
                <span className="text-muted-foreground/45"> +{entry.entrySynonyms.length - 16}</span>
              )}
            </p>
          </div>
        )}
      </section>

      {clusters.length > 0 ? (
        <div className="space-y-4">
          {clusters.map((cluster) => (
            <DictionaryClusterSection key={cluster.id} cluster={cluster} showUncommon={showUncommon} />
          ))}
        </div>
      ) : (
        <DictionaryEmptyState text={t('insight.noMeaning')} />
      )}

      {dictionaryExamples.length > 0 && (
        <section className="space-y-3">
          <h4 className="text-sm font-semibold text-foreground">{t('insight.dictExamples')}</h4>
          <div className="space-y-3">
            {dictionaryExamples.slice(0, 6).map((example, index) => (
              <div key={`${example.en}-${index}`} className="rounded-md bg-muted/60 p-3">
                <p className="font-english text-sm font-medium leading-relaxed text-foreground">
                  {highlightWord(example.en, entry.word)}
                </p>
                {example.zh && (
                  <p className="mt-1 text-xs text-muted-foreground">{highlightWord(example.zh, entry.word)}</p>
                )}
              </div>
            ))}
          </div>
        </section>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground/55">
        <span>{t('insight.senseCount', { count: allSenseCount })}</span>
        {entry.sourceUrl ? (
          <a
            href={entry.sourceUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 transition-colors hover:text-foreground"
          >
            <ExternalLink className="size-3" />
            Wiktionary CC BY-SA 4.0
          </a>
        ) : (
          <span>{t('insight.fromDictionary')}</span>
        )}
      </div>
    </div>
  )
}

/** Controlled wrapper with local uncommon toggle for simple call sites. */
export function ManagedDictionaryPanel({ entry }: { entry: DictionaryEntry }) {
  const [showUncommon, setShowUncommon] = useState(false)
  return (
    <ManagedDictionaryView
      entry={entry}
      showUncommon={showUncommon}
      onToggleUncommon={() => setShowUncommon((value) => !value)}
    />
  )
}
