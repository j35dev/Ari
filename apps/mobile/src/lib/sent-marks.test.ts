import { expect, it } from 'vitest'
import type { RemoteSessionSummary } from '@ari/contracts/remote'
import { markSent, NO_MARKS, settleMarks, unmarkSent, withMarks } from './sent-marks'

const row = (id: string, updatedAt: number): RemoteSessionSummary =>
  ({ id, projectId: 'p', title: id, status: 'idle', updatedAt }) as RemoteSessionSummary
const first = (rows: RemoteSessionSummary[]): string =>
  [...rows].sort((a, b) => b.updatedAt - a.updatedAt)[0]!.id
// Times ahead of this phone's clock, as a computer's may be.
const far = Date.now() + 1e9
const list = [row('new', far), row('old', far - 5000)]

it('moves a chat to the top as its message leaves, whatever the two clocks say', () => {
  expect(first(withMarks(list, markSent(NO_MARKS, list, 'old')))).toBe('old')
})
it('keeps it there when a list read earlier arrives late', () => {
  const marks = settleMarks(markSent(NO_MARKS, list, 'old'), list)
  expect(first(withMarks(list, marks))).toBe('old')
})
it('leaves the order to the computer once its list has caught up', () => {
  const caughtUp = [row('new', far + 9000), row('old', far + 10)]
  const marks = settleMarks(markSent(NO_MARKS, list, 'old'), caughtUp)
  expect(marks.size).toBe(0)
  expect(first(withMarks(caughtUp, marks))).toBe('new')
})
it('puts it back when the message turns out not to have arrived', () => {
  expect(withMarks(list, unmarkSent(markSent(NO_MARKS, list, 'old'), 'old'))).toBe(list)
})
it('waits for a new chat the list does not have yet', () => {
  const marks = settleMarks(markSent(NO_MARKS, list, 'started'), list)
  expect(marks.size).toBe(1)
  expect(settleMarks(marks, [...list, row('started', 1)]).size).toBe(0)
})
