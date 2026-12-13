import { describe, expect, it } from 'vitest'
import {
  addBrowserPick,
  browserPicksState,
  promptForPicks,
  takeBrowserPicks,
} from './browser-picks'
import type { PickedElement } from '@ari/contracts/rpc'

const el: PickedElement = {
  url: 'https://example.com/',
  selector: 'h1',
  tag: 'h1',
  text: 'Hello',
  role: null,
  ariaLabel: null,
  html: '<h1>Hello</h1>',
  x: 0,
  y: 0,
  width: 10,
  height: 10,
}

describe('browser-picks', () => {
  it('formats taken picks as element_context for the agent', () => {
    takeBrowserPicks('sess_1')
    addBrowserPick(el, null, 'sess_1')
    const taken = takeBrowserPicks('sess_1')
    expect(taken).toHaveLength(1)
    expect(promptForPicks(taken)).toContain('<element_context>')
    expect(promptForPicks(taken)).toContain('h1')
    expect(takeBrowserPicks('sess_1')).toHaveLength(0)
  })

  it('keeps each split pane pick in its own chat draft', () => {
    takeBrowserPicks('sess_a')
    takeBrowserPicks('sess_b')
    addBrowserPick(el, null, 'sess_a')
    addBrowserPick({ ...el, text: 'Other' }, null, 'sess_b')
    expect(browserPicksState('sess_a').map((pick) => pick.element.text)).toEqual(['Hello'])
    expect(browserPicksState('sess_b').map((pick) => pick.element.text)).toEqual(['Other'])
    expect(takeBrowserPicks('sess_a')).toHaveLength(1)
    expect(browserPicksState('sess_b')).toHaveLength(1)
    takeBrowserPicks('sess_b')
  })
})
