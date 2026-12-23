import { useEffect, useState } from 'react'
import { useApp } from './app-state'
import { conversationParts } from './conversation-parts'
import { activitySteps } from './activity'
import type { TranscriptSnapshot } from './transcript'

/** What a running session is doing now, and since when. */
export interface LiveStep {
  /** "Reading AppShell.tsx", or its latest words. */
  text: string | null
  since: number | null
}

const POLL_MS = 5000
/** Following more than this many at once costs the computer more than it tells the user. */
const FOLLOWED = 4

export function stepOf(snapshot: TranscriptSnapshot): LiveStep {
  const messages = snapshot.messages
  const asked = messages.findLast((message) => message.role === 'user')
  const reply = messages.at(-1)
  let text: string | null = null
  if (reply?.role === 'assistant') {
    const { parts } = conversationParts(reply.parts)
    const last = parts.at(-1)
    if (last?.part.type === 'text') text = oneLine(last.part.text)
    else if (last?.part.type === 'thinking') text = 'Thinking'
    else if (last !== undefined) {
      const step = activitySteps(parts, true).at(-1)
      if (step !== undefined) text = `${step.label} ${step.target}`.trim()
    }
  }
  return { text: text === '' ? null : text, since: asked?.createdAt ?? null }
}

function oneLine(text: string): string {
  return (
    text
      .replace(/[*_`#]/g, '')
      .split('\n')
      .map((line) => line.trim())
      .findLast((line) => line !== '')
      ?.slice(0, 160) ?? ''
  )
}

/** The current step of each running session, read while the list is on screen. */
export function useSteps(ids: readonly string[], active: boolean): ReadonlyMap<string, LiveStep> {
  const { session, connection } = useApp()
  const [steps, setSteps] = useState<ReadonlyMap<string, LiveStep>>(new Map())
  const followed = ids.slice(0, FOLLOWED).join(',')
  useEffect(() => {
    if (!active || followed === '' || session === null || connection !== 'connected') return
    let cancelled = false
    const read = async (): Promise<void> => {
      if (document.visibilityState !== 'visible') return
      const found = await Promise.all(
        followed.split(',').map(async (id) => {
          // A step that cannot be read leaves the row with its last words.
          const snapshot = await session
            .query<TranscriptSnapshot | null>('session.get', { sessionId: id, limit: 4 })
            .catch(() => null)
          return snapshot?.messages === undefined ? null : ([id, stepOf(snapshot)] as const)
        }),
      )
      if (cancelled) return
      setSteps((held) => {
        const next = new Map(held)
        for (const entry of found) if (entry !== null) next.set(entry[0], entry[1])
        return next
      })
    }
    void read()
    const timer = setInterval(() => void read(), POLL_MS)
    return () => {
      cancelled = true
      clearInterval(timer)
    }
  }, [followed, active, session, connection])
  return steps
}
