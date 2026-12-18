import { useEffect, useState } from 'react'
import { resolveFileAssetUrl } from '@/lib/file-asset-reference'
import { getCachedDisplayUrl, setCachedDisplayUrl } from '@/lib/offline/cover-cache'
import { resolvePackDisplayUrl } from '@/lib/offline/installed-pack-media'

/**
 * Cover / card image URL that prefers an installed pack's local file and falls
 * back to the API content URL when the pack is not on device.
 *
 * Wait for resolvePackDisplayUrl instead of painting a remote URL first — that
 * race used to overwrite a working content URL with a stale local file URI.
 */
export function usePackDisplayUrl(
  url?: string | null,
  packId?: string | null,
): string | null {
  const [resolvedUrl, setResolvedUrl] = useState<string | null>(() => getCachedDisplayUrl(url, packId))

  useEffect(() => {
    if (!url) {
      setResolvedUrl(null)
      return
    }

    const cached = getCachedDisplayUrl(url, packId)
    if (cached) {
      setResolvedUrl(cached)
      return
    }
    setResolvedUrl(null)

    let cancelled = false
    void resolvePackDisplayUrl(url, packId).then((next) => {
      if (cancelled) return
      const value = next || resolveFileAssetUrl(url) || url
      setCachedDisplayUrl(url, packId, value)
      setResolvedUrl(value)
    })

    return () => {
      cancelled = true
    }
  }, [packId, url])

  return resolvedUrl
}
