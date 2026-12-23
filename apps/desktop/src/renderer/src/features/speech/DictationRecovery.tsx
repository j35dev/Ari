import { createContext, useCallback, useContext, type ReactNode } from 'react'
import { useToast } from '@ari/ui/toast'

/** `drafted` says the text already is in the draft of the chat it was spoken in. */
type Keep = (text: string, drafted?: boolean) => void
const RecoveryContext = createContext<Keep>(() => undefined)

export function useKeepDictation() {
  return useContext(RecoveryContext)
}

/** Keeps the result accessible even when the composer is hidden or unmounted. */
export function DictationRecoveryProvider({ children }: { children: ReactNode }) {
  const { toast, update, dismiss } = useToast()
  const keep = useCallback<Keep>(
    (text, drafted = false) => {
      if (drafted) {
        toast({
          title: 'Dictation saved',
          description: 'It is waiting in the message box of the chat you were in.',
        })
        return
      }
      const copy = async () => {
        try {
          await navigator.clipboard.writeText(text)
          dismiss(id)
        } catch {
          update(id, { description: 'Couldn’t copy the text. Try copying again.' })
        }
      }
      const id = toast({
        title: 'Dictation kept for review',
        description: 'Couldn’t insert into the original field. Copy the text to paste it yourself.',
        durationMs: 0,
        dismissOnAction: false,
        action: {
          label: 'Copy text',
          onClick: () => void copy(),
        },
      })
    },
    [toast, dismiss, update],
  )
  return <RecoveryContext.Provider value={keep}>{children}</RecoveryContext.Provider>
}
