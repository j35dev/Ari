import { describe, expect, it } from 'vitest'
import {
  machineViewSchema,
} from './machines'

describe('Machines renderer contracts', () => {
  it('defaults terminal access false independently of public terminal capabilities', () => {
    const view = machineViewSchema.parse({
      id: 'machine_a',
      name: 'A',
      routes: [{ kind: 'tailscale', origin: 'https://a.tailnet.ts.net' }],
      status: 'unpaired',
      identity: { protocolVersion: 1, capabilities: ['terminal.create'] },
      lastSeenAt: null,
      error: null,
    })
    expect(view.allowTerminal).toBe(false)
  })
})
