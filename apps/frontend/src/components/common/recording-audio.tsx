import { forwardRef, type AudioHTMLAttributes } from 'react'
import { useRecordingPlaybackUrl } from '@/hooks/use-recording-playback-url'

export const RecordingAudio = forwardRef<HTMLAudioElement, AudioHTMLAttributes<HTMLAudioElement>>(
  function RecordingAudio({ src, ...props }, ref) {
    const url = useRecordingPlaybackUrl(src)
    return <audio ref={ref} {...props} src={url} />
  },
)
