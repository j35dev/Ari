// @vitest-environment node
import { EventEmitter } from 'node:events'
import type { WebContents } from 'electron'
import { expect, it, vi } from 'vitest'
import { guardWidgetFrames } from './widget-protocol'

vi.mock('electron', () => ({ protocol: { handle: vi.fn() } }))

const page = 'ari-shared-file://f/token/page.html'

function navigate(from: string | undefined, url: string): boolean {
  const contents = Object.assign(new EventEmitter(), {
    session: { webRequest: { onBeforeRequest: vi.fn() } },
  })
  guardWidgetFrames(contents as unknown as WebContents)
  const preventDefault = vi.fn()
  contents.emit('will-frame-navigate', {
    url,
    isMainFrame: false,
    initiator: from === undefined ? undefined : { url: from },
    preventDefault,
  })
  return preventDefault.mock.calls.length === 0
}

it('keeps a live page or mockup from reopening itself with the network', () => {
  expect(navigate(`${page}?live`, page)).toBe(false)
  expect(navigate(`${page}?mockup=1`, `${page}?other`)).toBe(false)
  // Reloading stays sealed, and the app may put any page in the frame.
  expect(navigate(`${page}?live`, `${page}?live`)).toBe(true)
  expect(navigate('file:///app/index.html', page)).toBe(true)
  expect(navigate(undefined, page)).toBe(true)
})
