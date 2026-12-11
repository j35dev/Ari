import { useEffect, useState } from 'react'
import type { RpcResults } from '@ari/contracts/rpc'
import { rpc } from '../../lib/rpc'

type Resolution = RpcResults['sharedFile.resolve']

export type SharedFileState = Resolution | { found: null }

/** Last answer per file, so a card scrolled back into view does not flicker. */
const last = new Map<string, Resolution>()
const MAX_REMEMBERED = 500
const LOADING: SharedFileState = { found: null }
const REMOTE: SharedFileState = {
  found: false,
  reason: 'This file is on the computer that ran the chat.',
}

/**
 * Where the main process found a file named in chat; `found: null` while it
 * looks. Resolved on every mount: an agent often rewrites a file it already
 * shared.
 */
export function useSharedFile(
  path: string,
  sessionId: string | null,
  /** False for a chat on another computer: its files are not here. */
  local = true,
): SharedFileState {
  const key = JSON.stringify([sessionId, path])
  const [state, setState] = useState<SharedFileState>(() =>
    local ? (last.get(key) ?? LOADING) : REMOTE,
  )
  useEffect(() => {
    if (!local) {
      setState(REMOTE)
      return
    }
    let cancelled = false
    setState(last.get(key) ?? LOADING)
    rpc
      .invoke('sharedFile.resolve', { path, ...(sessionId ? { sessionId } : {}) })
      .then((result) => {
        last.delete(key)
        last.set(key, result)
        if (last.size > MAX_REMEMBERED) last.delete(last.keys().next().value as string)
        if (!cancelled) setState(result)
      })
      .catch(() => {
        if (!cancelled) setState({ found: false, reason: 'Ari could not look up this file.' })
      })
    return () => {
      cancelled = true
    }
  }, [key, path, sessionId, local])
  return state
}
