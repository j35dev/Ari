import { describe, expect, it } from 'vitest'
import type { WebContents } from 'electron'
import { isTrustedIpcSender } from './ipc-methods'

describe('isTrustedIpcSender', () => {
  const contents = (destroyed: boolean): WebContents =>
    ({ isDestroyed: () => destroyed }) as WebContents

  it('trusts the main window contents invoking itself', () => {
    const main = contents(false)
    expect(isTrustedIpcSender(main, main)).toBe(true)
  })

  it('rejects a foreign webContents (popup, second window, stray context)', () => {
    expect(isTrustedIpcSender(contents(false), contents(false))).toBe(false)
  })

  it('serves nothing once the window is destroyed', () => {
    const main = contents(true)
    expect(isTrustedIpcSender(main, main)).toBe(false)
  })
})
