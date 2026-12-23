import { expect, it } from 'vitest'
import type { MobileRoute } from '../lib/routes'
import { follow, isRoot } from './trail'

const home: MobileRoute = { destination: 'home', sessionId: null }
const aria: MobileRoute = { destination: 'aria', sessionId: null }
const session: MobileRoute = { destination: 'aria', sessionId: 's1' }

it('keeps only Home and the bot roster under the bar', () => {
  expect(isRoot(home)).toBe(true)
  expect(isRoot({ destination: 'bots', sessionId: null })).toBe(true)
  expect(isRoot({ destination: 'bots', sessionId: null, botId: 'b' })).toBe(false)
  expect(isRoot(session)).toBe(false)
})

it('follows the browser back to a screen it came from', () => {
  expect(follow([home, aria, session], aria)).toEqual([home, aria])
  expect(follow([home, aria, session], home)).toEqual([home])
})

it('goes on to a screen it has not seen, and to a bare root from a link', () => {
  expect(follow([home], aria)).toEqual([home, aria])
  expect(follow([session], home)).toEqual([home])
})
