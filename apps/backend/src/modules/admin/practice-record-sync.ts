const LOCAL_RECORDING_SCHEME = 'user-recording://';
const ASSET_SCHEME = 'asset://';

export type RecordingSyncState = 'synced' | 'local' | 'missing';

export interface PracticeRecordSyncSummary {
  itemCount: number;
  recordingCount: number;
  syncedRecordingCount: number;
  localRecordingCount: number;
  missingRecordingCount: number;
  syncStatus: 'synced' | 'incomplete' | 'empty';
}

function collectStrings(value: unknown, into: string[]) {
  if (typeof value === 'string') {
    into.push(value);
    if (/^[\[{]/.test(value)) {
      try { collectStrings(JSON.parse(value), into); } catch { /* ignore malformed json */ }
    }
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectStrings(item, into);
    return;
  }
  if (value && typeof value === 'object') {
    for (const child of Object.values(value as Record<string, unknown>)) collectStrings(child, into);
  }
}

function classifyRecording(value: string): RecordingSyncState | null {
  if (value.startsWith(ASSET_SCHEME) || /^https?:\/\//i.test(value)) return 'synced';
  if (value.startsWith(LOCAL_RECORDING_SCHEME) || value.startsWith('blob:')) return 'local';
  return null;
}

function expectedDecompositionLevels(item: Record<string, unknown>) {
  if (item.stepType !== 'sentence_decomposition' && item.type !== 'sentence_decomposition') return 0;
  if (typeof item.correction === 'string') {
    try {
      const levels = JSON.parse(item.correction);
      if (Array.isArray(levels) && levels.length > 0) return levels.length;
    } catch { /* ignore */ }
  }
  return item.passed ? 1 : 0;
}

export function inspectPracticeRecordItems(items: unknown): PracticeRecordSyncSummary {
  const list = Array.isArray(items) ? items : [];
  let recordingCount = 0;
  let syncedRecordingCount = 0;
  let localRecordingCount = 0;
  let missingRecordingCount = 0;

  for (const raw of list) {
    if (!raw || typeof raw !== 'object') continue;
    const item = raw as Record<string, unknown>;
    const strings: string[] = [];
    collectStrings(item.audioUrl, strings);
    collectStrings(item.levelAudios, strings);
    collectStrings(item.userAnswer, strings);
    const unique = [...new Set(strings)];
    const states = unique.map(classifyRecording).filter((state): state is RecordingSyncState => Boolean(state));
    recordingCount += states.length;
    syncedRecordingCount += states.filter((state) => state === 'synced').length;
    localRecordingCount += states.filter((state) => state === 'local').length;

    const expected = expectedDecompositionLevels(item);
    if (expected > 0) {
      const present = new Set(
        Object.values((item.levelAudios && typeof item.levelAudios === 'object') ? item.levelAudios as Record<string, unknown> : {})
          .filter((value) => typeof value === 'string' && classifyRecording(value)),
      ).size;
      if (present < expected) missingRecordingCount += expected - present;
    }
  }

  const incomplete = localRecordingCount > 0 || missingRecordingCount > 0;
  return {
    itemCount: list.length,
    recordingCount,
    syncedRecordingCount,
    localRecordingCount,
    missingRecordingCount,
    syncStatus: list.length === 0 ? 'empty' : incomplete ? 'incomplete' : 'synced',
  };
}
