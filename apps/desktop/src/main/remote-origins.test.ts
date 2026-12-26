// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import type { TailscaleState } from '@ari/contracts/rpc'
import { RemoteOrigins } from './remote-origins'

const TAILNET = 'https://ari.tailnet.ts.net'
const CONNECT = 'https://connect.example.com'

function state(overrides: Partial<TailscaleState> = {}): TailscaleState {
  return {
    installed: true,
    dnsName: 'ari.tailnet.ts.net',
    origin: TAILNET,
    serving: true,
    error: null,
    ...overrides,
  }
}

function origins(options: {
  status: TailscaleState
  configured?: string[]
  remember?: (origin: string) => Promise<void>
}) {
  const remember = options.remember ?? vi.fn(async () => undefined)
  const configured = options.configured ?? [CONNECT]
  const store = { configured }
  const instance = new RemoteOrigins({
    status: async () => options.status,
    configured: () => store.configured,
    remember: async (origin) => {
      await remember(origin)
      store.configured = [...store.configured, origin]
    },
  })
  return { instance, remember, store }
}

describe('RemoteOrigins', () => {
  it('offers no address and the configured origins while Serve is off', async () => {
    const { instance, remember } = origins({ status: state({ serving: false }) })
    await instance.refresh()

    expect(instance.clientOrigin()).toBeNull()
    expect(instance.allowedOrigins()).toEqual([CONNECT])
    expect(remember).not.toHaveBeenCalled()
  })

  it('keeps serving when the origin cannot be persisted', async () => {
    const { instance } = origins({
      status: state(),
      remember: async () => {
        throw new Error('disk is full')
      },
    })

    await expect(instance.refresh()).resolves.toEqual(state())
    expect(instance.clientOrigin()).toBe(TAILNET)
    expect(instance.allowedOrigins()).toContain(TAILNET)
  })

  it('uses and persists the exact alternate HTTPS origin across restart', async () => {
    const alternate = `${TAILNET}:8443`
    const first = origins({ status: state({ origin: alternate, httpsPort: 8443 }) })
    await first.instance.refresh()
    expect(first.instance.clientOrigin()).toBe(alternate)
    expect(first.instance.allowedOrigins()).toEqual([CONNECT, alternate])
    expect(first.instance.allowedOrigins()).not.toContain(TAILNET)
    expect(first.remember).toHaveBeenCalledWith(alternate)
    const restarted = origins({
      status: state({ origin: alternate, httpsPort: 8443 }),
      configured: first.store.configured,
    })
    await restarted.instance.refresh()
    expect(restarted.instance.clientOrigin()).toBe(alternate)
    expect(restarted.instance.allowedOrigins()).toEqual([CONNECT, alternate])
    expect(restarted.remember).not.toHaveBeenCalled()
  })

  it('retries a failed origin write on the next refresh', async () => {
    const remember = vi
      .fn()
      .mockRejectedValueOnce(new Error('disk is full'))
      .mockResolvedValue(undefined)
    const { instance } = origins({ status: state({ origin: `${TAILNET}:8443` }), remember })
    await instance.refresh()
    await instance.refresh()
    await instance.refresh()
    expect(remember).toHaveBeenCalledTimes(2)
    expect(instance.clientOrigin()).toBe(`${TAILNET}:8443`)
  })
})
