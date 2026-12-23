import { useEffect, useState } from 'react'
import { getChangePasswordRequirements } from '@/features/auth/api'

export function usePasswordStatus(open: boolean) {
  const [hasPassword, setHasPassword] = useState<boolean | null>(null)

  useEffect(() => {
    if (!open) return

    let cancelled = false
    setHasPassword(null)

    getChangePasswordRequirements()
      .then((requirements) => {
        if (!cancelled) setHasPassword(requirements.hasPassword)
      })
      .catch(() => {
        if (!cancelled) setHasPassword(true)
      })

    return () => {
      cancelled = true
    }
  }, [open])

  return hasPassword
}
