import { useSpeakerAvatar } from '@/components/common/dialogue-playback'
import { speakerAvatarSrc } from '@/lib/dialogue-speaker'
import { cn } from '@/lib/cn'

export function DialogueAvatar({
  speaker,
  className,
}: {
  speaker: string
  className?: string
}) {
  const bound = useSpeakerAvatar(speaker)
  return (
    <img
      src={bound || speakerAvatarSrc(speaker)}
      alt=""
      className={cn(
        'size-8 shrink-0 self-start rounded-full bg-[#f6efe4] object-cover object-[center_22%] ring-1 ring-black/5',
        className,
      )}
    />
  )
}
