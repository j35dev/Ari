import { createContext, useContext, useEffect, useMemo, useSyncExternalStore } from 'react'
import { useApp } from '../../lib/app-state'
import type { Picture, PictureShelf, PictureState } from '../../lib/chat-pictures'

/** A shared file on its way to a page of its own. */
export interface OpenedFile {
  sessionId: string
  path: string
  title?: string
}

/** Opens a file's page over the chat; the shell provides it, since it owns the screens. */
export const OpenFileContext = createContext<((file: OpenedFile) => void) | null>(null)

/** What a reply needs to show its pictures and files; absent where words are drawn on their own. */
export interface ChatFiles {
  sessionId: string
  shelf: PictureShelf
  openPicture: (picture: Picture) => void
}
export const ChatFilesContext = createContext<ChatFiles | null>(null)
export const useChatFiles = (): ChatFiles | null => useContext(ChatFilesContext)

const NEVER = (): (() => void) => () => undefined

/** One picture, fetched while it is drawn, and again when the computer comes back. */
export function usePicture(
  files: ChatFiles,
  picture: Picture,
  asked = false,
): { state: PictureState; offered: boolean; load: () => void } {
  const { session, connection } = useApp()
  const state = useSyncExternalStore(files.shelf.watch ?? NEVER, () =>
    files.shelf.state(picture.key),
  )
  const offered =
    session?.supports(picture.source.kind === 'file' ? 'sharedFile.read' : 'attachments.read') ===
    true
  const { shelf, sessionId } = files
  const load = useMemo(
    () => () => {
      if (session !== null && offered) void shelf.load(session, sessionId, picture, true)
    },
    [session, offered, shelf, sessionId, picture],
  )
  useEffect(() => {
    if (session !== null && offered && connection === 'connected')
      void shelf.load(session, sessionId, picture, asked)
  }, [session, offered, connection, shelf, sessionId, picture, asked])
  return { state, offered, load }
}
