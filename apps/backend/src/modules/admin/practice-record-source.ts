export type PracticeRecordSource = 'today' | 'topic';

export function classifyPracticeRecordSource(
  clientRunId?: string | null,
  stats?: Record<string, unknown> | null,
): PracticeRecordSource {
  const id = String(clientRunId ?? '').trim();
  if (!id) return 'topic';
  if (id.startsWith('guided:')) return 'topic';
  if (id.startsWith('activity:') || id.startsWith('daily-active:') || id === 'daily:active-pack') {
    return 'topic';
  }
  if (stats?.source === 'guided_warmup') return 'topic';
  return 'today';
}
