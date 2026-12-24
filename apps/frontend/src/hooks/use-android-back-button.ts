import { useEffect, useRef } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { App } from '@capacitor/app'
import type { PluginListenerHandle } from '@capacitor/core'
import { toast } from 'sonner'
import i18n from '@/lib/i18n'
import { isAndroid } from '@/lib/native'
import { dismissTopOverlay, isAndroidExitRoute } from '@/lib/native/android-back'

const EXIT_CONFIRM_MS = 2000

export function useAndroidBackButton() {
  const navigate = useNavigate()
  const { pathname } = useLocation()
  const pathnameRef = useRef(pathname)
  const lastExitPromptAtRef = useRef(0)

  pathnameRef.current = pathname

  useEffect(() => {
    if (!isAndroid()) return

    let handle: PluginListenerHandle | undefined
    let cancelled = false

    void App.addListener('backButton', ({ canGoBack }) => {
      if (dismissTopOverlay()) return

      if (!isAndroidExitRoute(pathnameRef.current) && canGoBack) {
        navigate(-1)
        return
      }

      const now = Date.now()
      if (now - lastExitPromptAtRef.current < EXIT_CONFIRM_MS) {
        void App.exitApp()
        return
      }

      lastExitPromptAtRef.current = now
      toast.message(i18n.t('common.pressBackAgainToExit'))
    }).then((listener) => {
      if (cancelled) {
        void listener.remove()
        return
      }
      handle = listener
    })

    return () => {
      cancelled = true
      void handle?.remove()
    }
  }, [navigate])
}
