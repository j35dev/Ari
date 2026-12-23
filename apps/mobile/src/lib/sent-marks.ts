import type { RemoteSessionSummary } from '@ari/contracts/remote'

/**
 * Chats a message has just left for. They go first before the computer has said
 * so, and stay there until its list shows the chat has moved.
 */
export type SentMarks = ReadonlyMap<string, { at: number; was: number | undefined }>
export const NO_MARKS: SentMarks = new Map()

type Row = Pick<RemoteSessionSummary, 'id' | 'updatedAt'>

export function markSent(marks: SentMarks, listed: readonly Row[], id: string): SentMarks {
  // The two clocks may disagree, so first place is measured against the list too.
  const newest = Math.max(
    0,
    ...listed.map((row) => row.updatedAt),
    ...[...marks.values()].map((mark) => mark.at),
  )
  const was = marks.get(id)?.was ?? listed.find((row) => row.id === id)?.updatedAt
  return new Map(marks).set(id, { at: Math.max(Date.now(), newest + 1), was })
}

export function unmarkSent(marks: SentMarks, id: string): SentMarks {
  if (!marks.has(id)) return marks
  const next = new Map(marks)
  next.delete(id)
  return next
}

/** Drops the marks a list has caught up with. One read before the message landed changes nothing. */
export function settleMarks(marks: SentMarks, listed: readonly Row[]): SentMarks {
  const settled = [...marks].filter(([id, mark]) => {
    const row = listed.find((entry) => entry.id === id)
    return row !== undefined && row.updatedAt !== mark.was
  })
  return settled.reduce((next, [id]) => unmarkSent(next, id), marks)
}

/** The list with the marked chats' times moved up; the same array when none are. */
export function withMarks(
  listed: RemoteSessionSummary[],
  marks: SentMarks,
): RemoteSessionSummary[] {
  if (marks.size === 0) return listed
  return listed.map((row) => {
    const mark = marks.get(row.id)
    return mark === undefined || mark.at <= row.updatedAt || row.updatedAt !== mark.was
      ? row
      : { ...row, updatedAt: mark.at }
  })
}
