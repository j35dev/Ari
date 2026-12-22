import { useCallback, useEffect, useState } from 'react'
import type { GitScope } from '@ari/contracts/rpc'
import { createLogger } from '@ari/shared/logger'
import { useToast } from '@ari/ui/toast'
import { rpc } from '../../lib/rpc'

const log = createLogger('ui:editors')
const LAST_EDITOR_KEY = 'ari.editor.last'

export interface Editor {
  id: string
  label: string
}

/** Installed code editors, the last one used first, and how to open a workspace in one. */
export function useEditors(): {
  editors: readonly Editor[]
  openEditor: (scope: GitScope, editor: Editor) => void
} {
  const { toast } = useToast()
  const [editors, setEditors] = useState<readonly Editor[]>([])
  const [last, setLast] = useState(() => localStorage.getItem(LAST_EDITOR_KEY))

  useEffect(() => {
    let live = true
    void (async () => {
      try {
        const found = await rpc.invoke('editors.list')
        if (live) setEditors(found.editors)
      } catch (error) {
        log.warn('could not list editors', { error: String(error) })
      }
    })()
    return () => {
      live = false
    }
  }, [])

  const openEditor = useCallback(
    (scope: GitScope, editor: Editor): void => {
      const failed = (description: string): void => {
        toast({ tone: 'danger', title: `Couldn’t open ${editor.label}`, description })
      }
      void rpc
        .invoke('editors.open', { ...scope, editor: editor.id })
        .then((result) => {
          if (!result.opened) return failed(result.reason)
          localStorage.setItem(LAST_EDITOR_KEY, editor.id)
          setLast(editor.id)
        })
        .catch((error: unknown) => {
          log.warn('could not open the editor', { error: String(error) })
          failed('The workspace folder is unavailable.')
        })
    },
    [toast],
  )
  const recent = editors.find((editor) => editor.id === last)
  return {
    editors: recent ? [recent, ...editors.filter((editor) => editor !== recent)] : editors,
    openEditor,
  }
}
