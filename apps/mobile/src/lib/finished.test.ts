import { expect, it } from 'vitest'
import type { RemoteSessionSummary } from '@ari/contracts/remote'
import { afterList } from './finished'

const row = (id: string, status: RemoteSessionSummary['status'], more = {}) => ({
  id,
  status,
  ...more,
})
const none = { running: [], fresh: [] }

it('marks a chat it saw working once that chat is done', () => {
  const held = afterList(none, [row('a', 'running'), row('b', 'idle')], null)
  expect(held).toEqual({ running: ['a'], fresh: [] })
  expect(afterList(held, [row('a', 'idle'), row('b', 'idle')], null).fresh).toEqual(['a'])
})
it('leaves the chat on screen unmarked, since its end was seen', () => {
  expect(afterList({ running: ['a'], fresh: [] }, [row('a', 'idle')], 'a').fresh).toEqual([])
})
it('counts waiting for an answer as still going', () => {
  const held = afterList({ running: ['a'], fresh: [] }, [row('a', 'waiting-approval')], null)
  expect(held).toEqual({ running: ['a'], fresh: [] })
  expect(afterList(held, [row('a', 'idle')], null).fresh).toEqual(['a'])
})
it('drops the mark when work starts again, or the chat is archived or gone', () => {
  const held = { running: [], fresh: ['a', 'b', 'c'] }
  const next = afterList(held, [row('a', 'running'), row('b', 'idle', { archived: true })], null)
  expect(next).toEqual({ running: ['a'], fresh: [] })
})
it('changes nothing when nothing changed', () => {
  const held = { running: ['a'], fresh: ['b'] }
  expect(afterList(held, [row('a', 'running'), row('b', 'idle')], null)).toBe(held)
})
