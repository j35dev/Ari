import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Mock } from 'vitest'
import type {
  PhoneLinkRoute,
  PhoneLinkState,
  RemoteConnectState,
  RemoteDeviceView,
  RemoteState,
  TailscaleState,
} from '@ari/contracts/rpc'
import { RemoteSettings } from './RemoteSettings'

const rpcMocks = vi.hoisted(() => ({ invoke: vi.fn(), subscribe: vi.fn() }))
vi.mock('../../lib/rpc', () => ({ rpc: rpcMocks }))

const invoke = rpcMocks.invoke as unknown as Mock<
  (method: string, params?: unknown) => Promise<unknown>
>
const subscribe = rpcMocks.subscribe as unknown as Mock<
  (name: string, params: Record<string, unknown>, onEvent: (payload: unknown) => void) => () => void
>

const QUICK = 'https://one.trycloudflare.com'
const STABLE = 'https://studio.tail1234.ts.net'
const MANAGED = 'https://connect.example.com/?computer=computer_1'

const route = (over: Partial<PhoneLinkRoute> = {}): PhoneLinkRoute => ({
  kind: 'quick',
  status: 'online',
  step: null,
  address: QUICK,
  error: null,
  ...over,
})
const stable = (over: Partial<PhoneLinkRoute> = {}): PhoneLinkRoute =>
  route({ kind: 'stable', address: STABLE, ...over })
const link = (over: Partial<PhoneLinkState> = {}): PhoneLinkState => ({
  current: null,
  next: null,
  port: 8790,
  custom: { address: null, hasToken: false },
  ...over,
})
const device = (over: Partial<RemoteDeviceView> = {}): RemoteDeviceView => ({
  deviceId: 'dev_1',
  displayName: 'My iPhone',
  projectIds: [],
  allProjects: true,
  pairedAt: 1,
  lastSeenAt: null,
  allowTerminal: false,
  ...over,
})
const invitation = (
  origin = QUICK,
  over: Partial<NonNullable<RemoteState['invitation']>> = {},
) => ({
  invitationId: 'inv_1',
  url: origin.includes('?') ? `${origin}#pair=inv_1` : `${origin}/#pair=inv_1`,
  expiresAt: Date.now() + 300_000,
  code: '7F3K2Q9D',
  ...over,
})
const asking = () => ({
  invitationId: 'inv_1',
  displayName: 'My iPhone',
  confirmationCode: 'AB12-CD34',
  expiresAt: Date.now() + 300_000,
})

let remote: RemoteState
let tailscale: TailscaleState
let connect: RemoteConnectState
let saved: { remote: Record<string, unknown> }
/** What the main process does for a method, beyond answering with its state. */
let on: Record<string, (params: never) => unknown>

/** Changes the main process's state and sends it the way the stream does. */
function publish(over: Partial<RemoteState>): void {
  remote = { ...remote, ...over }
  const onEvent = subscribe.mock.calls[0]?.[2]
  if (onEvent === undefined) throw new Error('the page never subscribed')
  act(() => onEvent(remote))
}
const called = (method: string) => invoke.mock.calls.filter(([name]) => name === method)
const press = async (name: string | RegExp) =>
  userEvent.click(await screen.findByRole('button', { name }))

beforeEach(() => {
  remote = {
    enabled: false,
    origin: null,
    clientUrl: null,
    allowedOrigins: [],
    devices: [],
    invitation: null,
    pending: null,
    error: null,
    link: link(),
  }
  tailscale = {
    installed: true,
    dnsName: 'studio.tail1234.ts.net',
    origin: STABLE,
    serving: false,
    error: null,
  }
  connect = {
    phase: 'unconfigured',
    origin: null,
    computerName: null,
    computerId: null,
    clientUrl: null,
    error: null,
    browserUrl: null,
    expiresAt: null,
    cloudflaredAvailable: false,
  }
  saved = { remote: { enabled: false, port: 0 } }
  on = {
    'remote.link.use': ({ kind }: { kind: PhoneLinkRoute['kind'] }) => {
      const made = route({ kind, status: 'starting', address: null })
      remote = {
        ...remote,
        enabled: true,
        link:
          remote.link?.current?.status === 'online' && remote.link.current.kind !== kind
            ? { ...remote.link, next: made }
            : remote.link?.current?.kind === kind && remote.link.current.status === 'online'
              ? remote.link
              : link({ current: made }),
      }
    },
    'remote.invite': ({ method }: { method: string }) => {
      const origin = method === 'connect' ? MANAGED : (remote.link?.current?.address ?? STABLE)
      remote = { ...remote, invitation: invitation(method === 'tailscale' ? STABLE : origin) }
    },
    'remote.cancelInvite': () => (remote = { ...remote, invitation: null }),
    'remote.approve': () => (remote = { ...remote, invitation: null, pending: null }),
    'remote.deny': () => (remote = { ...remote, invitation: null, pending: null }),
    'remote.enable': () => (remote = { ...remote, enabled: true }),
    'remote.disable': () => (remote = { ...remote, enabled: false, invitation: null }),
  }
  invoke.mockReset()
  subscribe.mockReset()
  subscribe.mockImplementation(() => () => undefined)
  invoke.mockImplementation(async (method, params) => {
    const answer = await on[method]?.(params as never)
    if (method === 'remote.tailscale.status') return tailscale
    if (method === 'remote.connect.status') return connect
    if (method === 'settings.get') return saved
    if (method === 'settings.update') {
      saved = { remote: { ...saved.remote, ...(params as typeof saved).remote } }
      return saved
    }
    if (method.startsWith('remote.connect.')) return connect
    if (method === 'remote.tailscale.enable') return { remote, tailscale }
    if (method === 'remote.tailscale.disable') return tailscale
    if (method === 'shell.openUrl') return answer ?? { opened: true }
    if (method.startsWith('remote.')) return remote
    throw new Error(`unexpected method: ${method}`)
  })
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('connecting a phone', () => {
  it('offers the fixed link first and says what a quick one costs before it is picked', async () => {
    render(<RemoteSettings />)
    await press('Connect a phone')
    const names = screen
      .getAllByRole('button')
      .map((button) => button.textContent)
      .filter((name) => /link/i.test(name ?? ''))
    expect(names[0]).toMatch(/^Keep the same link.*Recommended/)
    expect(names[1]).toMatch(/^Quick link.*changes when Ari or this computer restarts/)
    expect(called('remote.link.use')).toHaveLength(0)
    await press('Not now')
    expect(screen.getByRole('button', { name: 'Connect a phone' })).toBeInTheDocument()
  })

  it('makes a quick link, and shows a code only once it answers', async () => {
    render(<RemoteSettings />)
    await press('Connect a phone')
    await press(/^Quick link/)
    expect(await screen.findByText('Asking for an address')).toBeInTheDocument()
    publish({ link: link({ current: route({ status: 'checking' }) }) })
    expect(screen.getByText('Checking that it works from outside')).toBeInTheDocument()
    expect(called('remote.invite')).toHaveLength(0)
    publish({ link: link({ current: route() }) })
    expect(await screen.findByRole('img', { name: /camera/ })).toBeInTheDocument()
    expect(screen.getByLabelText('Code to type')).toHaveTextContent('7F3K-2Q9D')
    expect(called('remote.invite')).toEqual([['remote.invite', { method: 'link' }]])
  })

  it('goes straight to a code when a link was used before', async () => {
    saved = { remote: { link: 'stable' } }
    render(<RemoteSettings />)
    await waitFor(() => expect(called('settings.get')).toHaveLength(1))
    await press('Connect a phone')
    expect(called('remote.link.use')).toEqual([['remote.link.use', { kind: 'stable' }]])
  })

  it('walks through what the fixed link needs, and looks for itself', async () => {
    remote = {
      ...remote,
      enabled: true,
      link: link({ current: stable({ status: 'waiting', step: 'install', address: null }) }),
    }
    vi.useFakeTimers({ shouldAdvanceTime: true })
    render(<RemoteSettings />)
    // Settings was closed half way: it opens at the step it was on.
    fireEvent.click(await screen.findByRole('button', { name: 'Get Tailscale' }))
    await waitFor(() => expect(called('remote.link.continue')).toHaveLength(1))
    on['remote.link.check'] = () => {
      remote = {
        ...remote,
        link: link({ current: stable({ status: 'waiting', step: 'sign-in', address: null }) }),
      }
    }
    await act(() => vi.advanceTimersByTimeAsync(2_100))
    expect(await screen.findByRole('button', { name: 'Sign in' })).toBeInTheDocument()
    expect(screen.getByText('Tailscale is on this computer')).toBeInTheDocument()
  })

  it('says why a link failed and offers the other kind', async () => {
    render(<RemoteSettings />)
    await press('Connect a phone')
    await press(/^Quick link/)
    publish({
      link: link({ current: route({ status: 'failed', address: null, error: 'No quick links.' }) }),
    })
    expect(screen.getByRole('alert')).toHaveTextContent('No quick links.')
    await press('Use another link')
    expect(screen.getByRole('button', { name: /^Keep the same link/ })).toBeInTheDocument()
  })

  it('never shows a code for the old link while its replacement is being made', async () => {
    remote = {
      ...remote,
      enabled: true,
      devices: [device()],
      link: link({ current: route() }),
    }
    render(<RemoteSettings />)
    await press('Keep the same link')
    expect(await screen.findByText(/keep working until the new link is ready/)).toBeInTheDocument()
    publish({ link: link({ current: route(), next: stable({ status: 'checking' }) }) })
    expect(called('remote.invite')).toHaveLength(0)
    publish({ link: link({ current: stable() }) })
    await screen.findByRole('img', { name: /camera/ })
    expect(remote.invitation?.url).toContain(STABLE)
  })

  it('gives up on a link and withdraws a code when cancelled', async () => {
    render(<RemoteSettings />)
    await press('Connect a phone')
    await press(/^Quick link/)
    await press('Cancel')
    await waitFor(() => expect(called('remote.link.cancel')).toHaveLength(1))

    publish({ enabled: true, link: link({ current: route() }), invitation: invitation() })
    await press('Cancel')
    await waitFor(() => expect(called('remote.cancelInvite')).toHaveLength(1))
    expect(screen.queryByRole('img', { name: /camera/ })).not.toBeInTheDocument()
  })

  it('offers another kind of link when a quick one is slow to come', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      render(<RemoteSettings />)
      await press('Connect a phone')
      await press(/^Quick link/)
      await screen.findByText('Making your link')
      expect(screen.queryByRole('button', { name: 'Use another link' })).not.toBeInTheDocument()
      act(() => void vi.advanceTimersByTime(46_000))
      await press('Use another link')
      expect(called('remote.link.cancel')).toHaveLength(1)
      expect(await screen.findByRole('button', { name: /^Keep the same link/ })).toBeInTheDocument()
    } finally {
      vi.useRealTimers()
    }
  })

  it('stops waiting when the link is turned off elsewhere', async () => {
    render(<RemoteSettings />)
    await press('Connect a phone')
    await press(/^Quick link/)
    await screen.findByText('Making your link')
    publish({ link: link() })
    expect(await screen.findByRole('button', { name: 'Connect a phone' })).toBeInTheDocument()
  })

  it('replaces a code that is on screen when the quick address changes under it', async () => {
    remote = {
      ...remote,
      enabled: true,
      link: link({ current: route() }),
      invitation: invitation(),
    }
    render(<RemoteSettings />)
    await screen.findByRole('img', { name: /camera/ })
    publish({ link: link({ current: route({ status: 'starting', address: null }) }) })
    expect(await screen.findByText('Making your link')).toBeInTheDocument()
    publish({ link: link({ current: route({ address: 'https://two.trycloudflare.com' }) }) })
    await waitFor(() => expect(called('remote.invite')).toHaveLength(1))
    expect(await screen.findByRole('img', { name: /camera/ })).toBeInTheDocument()
  })

  it('removes a code that has run out and offers another', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    remote = {
      ...remote,
      enabled: true,
      link: link({ current: route() }),
      invitation: invitation(),
    }
    render(<RemoteSettings />)
    await screen.findByRole('img', { name: /camera/ })
    await act(() => vi.advanceTimersByTimeAsync(300_100))
    expect(screen.queryByRole('img', { name: /camera/ })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Show a new code' }))
    await waitFor(() => expect(called('remote.invite')).toHaveLength(1))
  })

  it('says when wrong guesses have turned typing off', async () => {
    remote = {
      ...remote,
      enabled: true,
      link: link({ current: route() }),
      invitation: { ...invitation(), code: null },
    }
    render(<RemoteSettings />)
    expect(await screen.findByText(/typing is off. Scanning still works/)).toBeInTheDocument()
  })
})

describe('allowing a phone', () => {
  beforeEach(() => {
    remote = {
      ...remote,
      enabled: true,
      link: link({ current: route() }),
      invitation: invitation(),
      pending: asking(),
    }
  })

  it('asks with the code both screens show, and waits a moment before it can be allowed', async () => {
    render(<RemoteSettings />)
    expect(await screen.findByRole('heading', { name: 'Is this your phone?' })).toBeInTheDocument()
    expect(screen.getByLabelText('Code on your phone')).toHaveTextContent('AB12-CD34')
    const allow = screen.getByRole('button', { name: 'Allow' })
    expect(allow).toBeDisabled()
    await waitFor(() => expect(allow).toBeEnabled(), { timeout: 2_000 })
    await userEvent.click(allow)
    expect(called('remote.approve')).toEqual([
      [
        'remote.approve',
        { invitationId: 'inv_1', confirmationCode: 'AB12-CD34', allowTerminal: false },
      ],
    ])
    publish({ devices: [device({ pairedAt: 9 })] })
    expect(await screen.findByRole('heading', { name: 'My iPhone is connected' })).toBeVisible()
    expect(screen.getByText(/Add to Home Screen/)).toBeInTheDocument()
    // The app on an iPhone's home screen is connected on its own.
    await press('Show a new code')
    await waitFor(() => expect(called('remote.invite')).toHaveLength(1))
  })

  it('starts the question over, without the terminal, when another phone asks instead', async () => {
    render(<RemoteSettings />)
    const terminal = { name: /run commands in a terminal/ }
    await userEvent.click(await screen.findByRole('checkbox', terminal))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Allow' })).toBeEnabled(), {
      timeout: 2_000,
    })
    publish({ pending: { ...asking(), displayName: 'Other', confirmationCode: 'ZZ99-ZZ99' } })
    expect(screen.getByRole('checkbox', terminal)).not.toBeChecked()
    expect(screen.getByRole('button', { name: 'Allow' })).toBeDisabled()
  })

  it('does not call another computer a phone', async () => {
    remote = { ...remote, pending: { ...asking(), displayName: 'Work laptop' } }
    render(<RemoteSettings />)
    expect(await screen.findByRole('heading', { name: 'Is this yours?' })).toBeInTheDocument()
    const allow = screen.getByRole('button', { name: 'Allow' })
    await waitFor(() => expect(allow).toBeEnabled(), { timeout: 2_000 })
    await userEvent.click(allow)
    publish({ devices: [device({ displayName: 'Work laptop', pairedAt: 9 })], pending: null })
    expect(await screen.findByRole('heading', { name: 'Work laptop is connected' })).toBeVisible()
    expect(screen.queryByText(/home screen/i)).not.toBeInTheDocument()
  })

  it('lets a phone be turned away', async () => {
    render(<RemoteSettings />)
    await press('Don’t allow')
    expect(called('remote.deny')).toEqual([['remote.deny', { invitationId: 'inv_1' }]])
    expect(await screen.findByRole('button', { name: 'Connect a phone' })).toBeInTheDocument()
  })

  it('cannot allow a request that has run out', async () => {
    remote = { ...remote, pending: { ...asking(), expiresAt: Date.now() - 1 } }
    render(<RemoteSettings />)
    expect(await screen.findByText(/ran out before it was answered/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Allow' })).not.toBeInTheDocument()
  })
})

describe('connected devices', () => {
  beforeEach(() => {
    remote = { ...remote, enabled: true, devices: [device()], link: link({ current: route() }) }
  })

  it('says plainly when the link changed since a phone was last here', async () => {
    remote = { ...remote, devices: [device({ oldLink: true })] }
    render(<RemoteSettings />)
    expect(await screen.findByText('This computer’s link changed')).toBeInTheDocument()
    expect(screen.getByText('My iPhone has to scan a new code to come back.')).toBeInTheDocument()
    await press('Show a new code')
    expect(await screen.findByRole('img', { name: /camera/ })).toBeInTheDocument()
  })

  it('offers the link that stays, once, where it says a quick one changed', async () => {
    remote = {
      ...remote,
      devices: [device({ oldLink: true })],
      link: link({ current: route({ kind: 'quick' }) }),
    }
    render(<RemoteSettings />)
    await press('Keep the same link')
    expect(called('remote.link.use')).toEqual([['remote.link.use', { kind: 'stable' }]])
  })

  it('changes terminal access, and keeps the editor open when saving fails', async () => {
    on['remote.updateDeviceGrants'] = () => Promise.reject(new Error('The disk is full.'))
    render(<RemoteSettings />)
    await press('Access for My iPhone')
    await userEvent.click(screen.getByRole('checkbox', { name: 'Allow terminal access' }))
    await press('Save access for My iPhone')
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'That access could not be saved. The disk is full.',
    )
    on['remote.updateDeviceGrants'] = () =>
      (remote = { ...remote, devices: [device({ allowTerminal: true })] })
    await press('Save access for My iPhone')
    expect(await screen.findByText(/can use the terminal/)).toBeInTheDocument()
    expect(called('remote.updateDeviceGrants').at(-1)?.[1]).toEqual({
      deviceId: 'dev_1',
      allowTerminal: true,
    })
    expect(
      screen.queryByRole('button', { name: 'Save access for My iPhone' }),
    ).not.toBeInTheDocument()
  })

  it('removes a device only once that is confirmed', async () => {
    on['remote.revokeDevice'] = () => (remote = { ...remote, devices: [] })
    render(<RemoteSettings />)
    await press('Remove My iPhone')
    expect(called('remote.revokeDevice')).toHaveLength(0)
    await press('Keep My iPhone')
    await press('Remove My iPhone')
    await press('Remove My iPhone now')
    expect(called('remote.revokeDevice')).toEqual([['remote.revokeDevice', { deviceId: 'dev_1' }]])
    await waitFor(() => expect(screen.queryByText('Connected devices')).not.toBeInTheDocument())
  })
})

describe('this computer', () => {
  beforeEach(() => {
    remote = { ...remote, enabled: true, devices: [device()], link: link({ current: route() }) }
  })

  it('turns phone access off and on', async () => {
    render(<RemoteSettings />)
    await userEvent.click(await screen.findByRole('switch', { name: 'Phone access' }))
    expect(await screen.findByText(/^Off\. Your phones cannot reach/)).toBeInTheDocument()
    await waitFor(() => expect(screen.getByRole('switch', { name: 'Phone access' })).toBeEnabled())
    await userEvent.click(screen.getByRole('switch', { name: 'Phone access' }))
    await waitFor(() => expect(called('remote.enable')).toHaveLength(1))
  })

  it('can keep the computer awake for its phones', async () => {
    render(<RemoteSettings />)
    const toggle = await screen.findByRole('switch', { name: 'Keep this computer awake' })
    await waitFor(() => expect(toggle).toBeEnabled())
    await userEvent.click(toggle)
    expect(called('settings.update')).toEqual([
      ['settings.update', { remote: { stayAwake: true } }],
    ])
    await waitFor(() => expect(toggle).toBeChecked())
  })

  it('opening the page changes nothing about the link', async () => {
    render(<RemoteSettings />)
    await screen.findByText('Quick link')
    expect(invoke.mock.calls.map(([method]) => method).sort()).toEqual([
      'remote.connect.status',
      'remote.status',
      'remote.tailscale.status',
      'settings.get',
    ])
  })

  it('says why phone access could not start, and checks again', async () => {
    remote = { ...remote, error: 'Port 8787 is in use.' }
    render(<RemoteSettings />)
    expect(await screen.findByRole('alert')).toHaveTextContent('Port 8787 is in use.')
    remote = { ...remote, error: null }
    await press('Check again')
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument())
  })
})

describe('advanced', () => {
  it('uses the person’s own Cloudflare address and goes on to a code', async () => {
    on['remote.link.custom'] = () =>
      (remote = {
        ...remote,
        enabled: true,
        link: link({
          current: route({ kind: 'custom', address: 'https://ari.example.com' }),
          custom: { address: 'https://ari.example.com', hasToken: true },
        }),
      })
    render(<RemoteSettings />)
    await userEvent.click(await screen.findByText('Advanced'))
    await press('Set up')
    expect(screen.getByText('http://localhost:8790')).toBeInTheDocument()
    await press('Open Cloudflare’s guide')
    expect(called('shell.openUrl')[0]?.[1]).toEqual({
      url: expect.stringMatching(/^https:\/\/developers\.cloudflare\.com\//) as string,
    })
    await userEvent.type(screen.getByLabelText('Tunnel token'), 'secret')
    await userEvent.type(screen.getByLabelText('Public address'), 'https://ari.example.com')
    await press('Use this tunnel')
    expect(called('remote.link.custom')[0]?.[1]).toEqual({
      address: 'https://ari.example.com',
      token: 'secret',
    })
    expect(await screen.findByRole('img', { name: /camera/ })).toBeInTheDocument()
  })

  it('makes a private code for a Tailscale address that is already served', async () => {
    tailscale = { ...tailscale, serving: true }
    remote = { ...remote, enabled: true, clientUrl: STABLE }
    render(<RemoteSettings />)
    await userEvent.click(await screen.findByText('Advanced'))
    await press('Show a private code')
    expect(called('remote.invite')).toEqual([['remote.invite', { method: 'tailscale' }]])
    expect(await screen.findByRole('img', { name: /camera/ })).toBeInTheDocument()
  })

  it('serves over Tailscale and reports a refusal', async () => {
    remote = { ...remote, enabled: true }
    on['remote.tailscale.enable'] = () => Promise.reject(new Error('Serve is not allowed.'))
    render(<RemoteSettings />)
    await userEvent.click(await screen.findByText('Advanced'))
    await userEvent.click(screen.getByText('Private Tailscale'))
    await press('Serve Ari over Tailscale')
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Tailscale could not be set up. Serve is not allowed.',
    )
  })

  it('shows a managed code for this computer only', async () => {
    connect = {
      ...connect,
      phase: 'ready',
      origin: 'https://connect.example.com',
      clientUrl: MANAGED,
    }
    remote = {
      ...remote,
      enabled: true,
      invitation: invitation('https://connect.example.com/?computer=another'),
    }
    render(<RemoteSettings />)
    await userEvent.click(await screen.findByText('Advanced'))
    expect(screen.queryByRole('img', { name: /camera/ })).not.toBeInTheDocument()
    await press('Show an Ari Connect code')
    expect(called('remote.invite')).toEqual([['remote.invite', { method: 'connect' }]])
    expect(await screen.findByRole('img', { name: /camera/ })).toBeInTheDocument()
  })

  it('polls Ari Connect while its approval is open', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    connect = { ...connect, phase: 'awaiting-approval', origin: 'https://connect.example.com' }
    remote = { ...remote, enabled: true }
    render(<RemoteSettings />)
    await screen.findByText('Finish approval in your browser')
    connect = { ...connect, phase: 'ready', clientUrl: MANAGED }
    await act(() => vi.advanceTimersByTimeAsync(5_100))
    expect(await screen.findByText('Connected through Ari Connect')).toBeInTheDocument()
  })
})
