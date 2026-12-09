/** Managed pronunciation audio: asset:// or /file-assets/:id/content only. */

export function isManagedPronunciationAudioUrl(value?: string | null): boolean {
  const raw = value?.trim();
  if (!raw) return false;
  if (raw.startsWith('asset://')) {
    const id = raw.slice('asset://'.length).split(/[?#]/)[0];
    if (!id || id.includes('/')) return false;
    try {
      return Boolean(decodeURIComponent(id));
    } catch {
      return false;
    }
  }
  try {
    const parsed = new URL(raw, 'http://manyu.local');
    return /\/file-assets\/[^/]+\/content\/?$/.test(parsed.pathname);
  } catch {
    return false;
  }
}

/** Drop non-managed audioUrl so FreeDict/Wiktionary links never persist as "has audio". */
export function stripUnmanagedPronunciationAudio<T extends { audioUrl?: string }>(item: T): T {
  if (!item.audioUrl || isManagedPronunciationAudioUrl(item.audioUrl)) return item;
  const { audioUrl: _drop, ...rest } = item;
  return rest as T;
}
