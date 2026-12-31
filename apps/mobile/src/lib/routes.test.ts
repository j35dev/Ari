import { describe, expect, it } from 'vitest'
import { readRoute, routeUrl } from './routes'

describe('workspace routes', () => {
  it('opens on the session list, including from a link to a screen that no longer exists', () => {
    for (const view of ['bogus', 'projects', 'now', 'sessions'])
      expect(readRoute(`https://computer/?view=${view}`)).toEqual({
        destination: 'home',
        sessionId: null,
      })
    expect(readRoute('https://computer/?view=settings').destination).toBe('settings')
    expect(readRoute('https://computer/?view=new').destination).toBe('new')
  })
  it('preserves the serving path, account computer selection, and invitation fragment', () => {
    const href = 'https://connect.example/app?computer=computer_1#pair=private'
    const url = routeUrl({ destination: 'settings', sessionId: 'session & space' }, href)
    expect(url).toBe(
      '/app?computer=computer_1&view=settings&session=session+%26+space#pair=private',
    )
    expect(readRoute(new URL(url, href).href)).toEqual({
      destination: 'settings',
      sessionId: 'session & space',
    })
    expect(routeUrl({ destination: 'home', sessionId: null }, new URL(url, href).href)).toBe(
      '/app?computer=computer_1#pair=private',
    )
  })
  it('opens a bot over the Bots list, and drops a bot id anywhere else', () => {
    const url = routeUrl(
      { destination: 'bots', sessionId: null, botId: 'bot_scout1' },
      'https://c/',
    )
    expect(url).toBe('/?view=bots&bot=bot_scout1')
    expect(readRoute(`https://c${url}`)).toEqual({
      destination: 'bots',
      sessionId: null,
      botId: 'bot_scout1',
    })
    expect(readRoute('https://c/?view=bots')).toEqual({ destination: 'bots', sessionId: null })
    expect(readRoute('https://c/?view=aria&bot=bot_scout1')).toEqual({
      destination: 'aria',
      sessionId: null,
    })
  })
  it('opens a Chief by its id, and Home when the address names none', () => {
    const route = { destination: 'chief', sessionId: null, chiefId: 'chief_atlas1' } as const
    const url = routeUrl(route, 'https://c/')
    expect(url).toBe('/?view=chief&chief=chief_atlas1')
    expect(readRoute(`https://c${url}`)).toEqual(route)
    expect(readRoute('https://c/?view=chief')).toEqual({ destination: 'home', sessionId: null })
  })
})
