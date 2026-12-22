import { useEffect, useState } from 'react'
import type { TriageCase } from '@ari/contracts/triage'
import { rpc } from '../../lib/rpc'

/** Which half of a triage a session does: finding out what is wrong, or fixing it. */
export type TriageRole = 'issue' | 'pr'

export function roleOf(item: TriageCase, sessionId: string): TriageRole {
  return item.fixSessionId === sessionId ? 'pr' : 'issue'
}

/** A draft nobody has written yet: the outline every case starts with. */
export function isOutline(item: TriageCase, role: TriageRole): boolean {
  return role === 'pr'
    ? item.prDraft.body === '## Problem and fix\n\n## Verification\n\n'
    : item.issueDraft.body.includes('## Steps to reproduce\n\n1. \n\n## Expected\n\n## Actual\n')
}

/** The triage a session belongs to; null for any other session, or until it is known. */
export function useTriageCase(
  sessionId: string | null,
): [TriageCase | null, (next: TriageCase) => void] {
  const [item, setItem] = useState<TriageCase | null>(null)
  useEffect(() => {
    setItem(null)
    if (sessionId === null) return
    let alive = true
    rpc
      .invoke('triage.list')
      .then((cases) => {
        if (!alive) return
        setItem(
          cases.find(
            (entry) =>
              entry.investigationSessionId === sessionId || entry.fixSessionId === sessionId,
          ) ?? null,
        )
      })
      .catch(() => undefined)
    return () => {
      alive = false
    }
  }, [sessionId])
  return [item, setItem]
}

export function triageError(error: unknown): string {
  return error instanceof Error ? error.message : 'That did not work. Nothing was lost; try again.'
}
