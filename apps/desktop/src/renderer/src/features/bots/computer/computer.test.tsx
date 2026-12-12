import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BOT_COMPUTER_IDLE_PAUSE_MS, type BotComputerState } from '@ari/contracts/bot-computer'
import { BotComputer } from './BotComputer'
import { ComputerSettings } from './ComputerSettings'
import { statusLine } from './computer-format'
import { COMPUTER_IDLE_POLL_MS } from './use-bot-computer'

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }))
vi.mock('../../../lib/rpc', () => ({ rpc: { invoke, subscribe: () => () => undefined } }))

const BOT = 'bot_ada0001'
const KEY = 'boat_typed-by-the-user'

function computerState(patch: Partial<BotComputerState> = {}): BotComputerState {
  return {
    botId: BOT,
    config: { cloud: false },
    provider: { provider: 'boat', keySet: false },
    local: { open: true, url: 'https://github.com/ari/issues', title: 'Issues' },
    cloud: { status: 'off', sandboxId: null, startedAt: null, lastUsedAt: null, error: null },
    ...patch,
  }
}

let current: BotComputerState
beforeEach(() => {
  current = computerState()
  invoke.mockReset()
  invoke.mockImplementation(async (method: string, params: Record<string, unknown>) => {
    if (method === 'bots.computer.get') return current
    if (method === 'bots.computer.screenshot')
      return { dataUrl: `data:image/jpeg;base64,${String(params['source'])}`, at: 1 }
    if (method === 'bots.computer.takeOver') return { tabId: `bot:${BOT}` }
    if (method === 'bots.computer.setCloud') {
      current = { ...current, config: { cloud: params['cloud'] as boolean } }
      return current
    }
    if (method === 'computers.settings.setKey') {
      current = { ...current, provider: { provider: 'boat', keySet: params['key'] !== '' } }
      return current.provider
    }
    throw new Error(`unexpected ${method}`)
  })
})
afterEach(() => {
  vi.useRealTimers()
})

describe('statusLine', () => {
  it('says where the bot is and when its desktop pauses', () => {
    expect(statusLine(computerState(), 'local', 0)).toBe('Own browser · github.com/ari/issues')
    const running = computerState({
      config: { cloud: true },
      cloud: { status: 'running', sandboxId: 's', startedAt: 0, lastUsedAt: 0, error: null },
    })
    expect(statusLine(running, 'cloud', BOT_COMPUTER_IDLE_PAUSE_MS - 60_000 * 8.5)).toBe(
      'Cloud desktop · running · pauses in 9 min',
    )
  })
})

describe('BotComputer', () => {
  it('previews the bot browser and takes it over', async () => {
    render(<BotComputer botId={BOT} />)
    expect(await screen.findByRole('status')).toHaveTextContent(
      'Own browser · github.com/ari/issues',
    )
    expect(await screen.findByRole('img')).toHaveAttribute('src', 'data:image/jpeg;base64,local')
    // Without a cloud desktop there is nothing to choose between.
    expect(screen.queryByRole('tablist')).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Take over' }))
    expect(invoke).toHaveBeenCalledWith('bots.computer.takeOver', { botId: BOT, source: 'local' })
  })

  it('shows the running cloud desktop with quiet controls', async () => {
    current = computerState({
      config: { cloud: true },
      provider: { provider: 'boat', keySet: true },
      cloud: {
        status: 'running',
        sandboxId: 'sbx',
        startedAt: 1,
        lastUsedAt: Date.now(),
        error: null,
      },
    })
    render(<BotComputer botId={BOT} />)
    expect(await screen.findByRole('status')).toHaveTextContent(
      /Cloud desktop · running · pauses in/,
    )
    expect(await screen.findByRole('img')).toHaveAttribute('src', 'data:image/jpeg;base64,cloud')
    expect(screen.getByRole('tab', { name: 'Cloud desktop' })).toHaveAttribute(
      'aria-selected',
      'true',
    )
    expect(screen.getByRole('button', { name: 'Pause the cloud desktop' })).toBeInTheDocument()

    // Deleting asks twice.
    await userEvent.click(screen.getByRole('button', { name: 'Delete the cloud desktop' }))
    expect(invoke).not.toHaveBeenCalledWith('bots.computer.stop', expect.anything())
  })

  it('polls slowly while idle and stops when unmounted', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const { unmount } = render(<BotComputer botId={BOT} />)
    await screen.findByRole('status')
    const reads = (): number =>
      invoke.mock.calls.filter(([method]) => method === 'bots.computer.get').length
    const before = reads()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(COMPUTER_IDLE_POLL_MS)
    })
    expect(reads()).toBe(before + 1)
    unmount()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(COMPUTER_IDLE_POLL_MS * 3)
    })
    expect(reads()).toBe(before + 1)
  })
})

describe('ComputerSettings', () => {
  it('turns the cloud computer on and connects boat.dev inline', async () => {
    render(<ComputerSettings botId={BOT} />)
    const toggle = await screen.findByRole('switch', { name: 'Cloud computer' })
    await waitFor(() => expect(toggle).toBeEnabled())
    expect(screen.queryByLabelText('boat.dev API key')).toBeNull()

    await userEvent.click(toggle)
    expect(invoke).toHaveBeenCalledWith('bots.computer.setCloud', { botId: BOT, cloud: true })
    const field = await screen.findByLabelText('boat.dev API key')
    expect(screen.getByRole('link', { name: /Get a key/ })).toHaveAttribute(
      'href',
      'https://boat.dev/dashboard?tab=api-keys',
    )

    await userEvent.type(field, KEY)
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(invoke).toHaveBeenCalledWith('computers.settings.setKey', { provider: 'boat', key: KEY })
    expect(await screen.findByText('boat.dev connected')).toBeInTheDocument()
    expect(screen.queryByLabelText('boat.dev API key')).toBeNull()
    expect(document.body.innerHTML).not.toContain(KEY)
  })
})
