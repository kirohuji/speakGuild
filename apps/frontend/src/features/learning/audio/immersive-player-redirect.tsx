import { useEffect, useRef } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { useImmersiveSessionStore } from '@/features/learning/components/immersive-player'

/** Restore the original dialog for links created by the withdrawn replacement page. */
export function ImmersivePlayerRedirect() {
  const navigate = useNavigate()
  const [query] = useSearchParams()
  const notebookId = query.get('notebookId') || ''
  const reviewState = query.get('reviewState') || 'all'
  const search = query.get('search') || ''
  const sort = query.get('sort') === 'oldest' ? 'oldest' : 'newest'
  const handled = useRef(false)

  useEffect(() => {
    if (!notebookId) { navigate('/expressions', { replace: true }); return }
    if (handled.current) return
    handled.current = true
    useImmersiveSessionStore.getState().startSession({
      notebookId, absoluteIndex: 0, libraryTab: 'words', reviewState, search, sort,
    })
    navigate('/expressions/' + encodeURIComponent(notebookId), { replace: true })
  }, [navigate, notebookId, reviewState, search, sort])
  return null
}
