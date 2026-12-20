import { useEffect, useState } from 'react'
import { useSpeakerAvatar } from '@/components/common/dialogue-playback'
import { speakerAvatarSrc } from '@/lib/dialogue-speaker'
import { resolveFileAssetUrl } from '@/lib/file-asset-reference'
import { resolvePackDisplayUrl } from '@/lib/offline/installed-pack-media'
import { cn } from '@/lib/cn'

export function DialogueAvatar({
  speaker,
  className,
}: {
  speaker: string
  className?: string
}) {
  const bound = useSpeakerAvatar(speaker)
  const fallback = speakerAvatarSrc(speaker)
  const [src, setSrc] = useState(() => bound || fallback)

  useEffect(() => {
    if (!bound) {
      setSrc(fallback)
      return
    }
    let cancelled = false
    void resolvePackDisplayUrl(bound).then((resolved) => {
      if (cancelled) return
      setSrc(resolved || resolveFileAssetUrl(bound) || bound || fallback)
    }).catch(() => {
      if (!cancelled) setSrc(resolveFileAssetUrl(bound) || bound || fallback)
    })
    return () => {
      cancelled = true
    }
  }, [bound, fallback])

  return (
    <img
      src={src || fallback}
      alt=""
      className={cn(
        'size-8 shrink-0 self-start rounded-full bg-[#f6efe4] object-cover object-[center_22%] ring-1 ring-black/5',
        className,
      )}
    />
  )
}
