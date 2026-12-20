import { createContext, useContext, useMemo, useState, type ReactNode } from 'react'

interface DialogueDisplayValue {
  showChinese: boolean
  setShowChinese: (value: boolean) => void
}

const DialogueDisplayContext = createContext<DialogueDisplayValue | null>(null)

export function DialogueDisplayProvider({
  children,
  showChinese,
  setShowChinese,
}: DialogueDisplayValue & { children: ReactNode }) {
  const value = useMemo(() => ({ showChinese, setShowChinese }), [showChinese, setShowChinese])
  return <DialogueDisplayContext.Provider value={value}>{children}</DialogueDisplayContext.Provider>
}

export function useDialogueDisplay() {
  return useContext(DialogueDisplayContext)
}

export function useLocalDialogueDisplay() {
  const [showChinese, setShowChinese] = useState(false)
  return { showChinese, setShowChinese }
}
