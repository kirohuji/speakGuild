import { useEffect, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { learningAudioClient } from './learning-audio.client'
import { useListeningPracticeSessionStore } from './listening-practice-session.store'

function listeningTargetPath(topicId: string) {
  return `/learning/listening/${topicId}`
}

/**
 * App-level restore for listening-pack practice: after cold start / rehydrate,
 * land on the active topic's listening route. UI stays page-owned.
 *
 * Restore navigates at most once per openGeneration so leaving the route
 * clears the session instead of yanking the user back.
 */
export function ListeningPracticeSessionHost() {
  const navigate = useNavigate()
  const location = useLocation()
  const active = useListeningPracticeSessionStore((s) => s.active)
  const topicId = useListeningPracticeSessionStore((s) => s.topicId)
  const unitId = useListeningPracticeSessionStore((s) => s.unitId)
  const openGeneration = useListeningPracticeSessionStore((s) => s.openGeneration)
  const clearSession = useListeningPracticeSessionStore((s) => s.clearSession)

  const [hydrated, setHydrated] = useState(() => useListeningPracticeSessionStore.persist.hasHydrated())
  const pendingRestoreRef = useRef(false)
  const restoredGenerationRef = useRef<number | null>(null)

  useEffect(() => {
    if (hydrated) return
    const unsub = useListeningPracticeSessionStore.persist.onFinishHydration(() => {
      setHydrated(true)
    })
    if (useListeningPracticeSessionStore.persist.hasHydrated()) setHydrated(true)
    return unsub
  }, [hydrated])

  // Cold start / rehydrate: land on the active listening route once per generation.
  useEffect(() => {
    if (!hydrated || !active || !topicId || !unitId) {
      pendingRestoreRef.current = false
      return
    }

    const targetPath = listeningTargetPath(topicId)
    const onTarget =
      location.pathname === targetPath
      || location.pathname === `${targetPath}/`
    const params = new URLSearchParams(location.search)
    const unitMatches = params.get('unitId') === unitId

    if (onTarget && unitMatches) {
      pendingRestoreRef.current = false
      restoredGenerationRef.current = openGeneration
      return
    }

    // Already restored this generation — user left; do not navigate again.
    if (restoredGenerationRef.current === openGeneration) return
    if (pendingRestoreRef.current) return
    pendingRestoreRef.current = true
    navigate(`${targetPath}?unitId=${encodeURIComponent(unitId)}`, { replace: true })
  }, [active, hydrated, location.pathname, location.search, navigate, openGeneration, topicId, unitId])

  // After restore completed, leaving listening routes clears the practice session.
  useEffect(() => {
    if (!hydrated || !active || !topicId) return
    if (pendingRestoreRef.current) return
    if (restoredGenerationRef.current !== openGeneration) return
    if (location.pathname.startsWith('/learning/listening/')) return

    clearSession()
    const sessionId = learningAudioClient.getSnapshot()?.sessionId
    if (sessionId) {
      void learningAudioClient.commandInSession(sessionId, { type: 'stop' }).catch(() => undefined)
    }
  }, [active, clearSession, hydrated, location.pathname, openGeneration, topicId])

  return null
}
