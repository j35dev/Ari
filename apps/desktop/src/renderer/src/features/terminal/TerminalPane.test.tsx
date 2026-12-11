import { act, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defaultSettings } from '@ari/contracts/settings'
import { applyAppearance } from '../../lib/appearance'
import { TerminalPane } from './TerminalPane'

const { ctorOptions, liveOptions, invokeFn, subscribeFn, wire, writelnFn } = vi.hoisted(() => ({
  ctorOptions: [] as Record<string, unknown>[],
  liveOptions: [] as Record<string, unknown>[],
  invokeFn: vi.fn(),
  subscribeFn: vi.fn<
    (name: string, params: { id: string }, receive: (frame: unknown) => void) => () => void
  >(() => () => undefined),
  wire: {} as { input?: (data: string) => void; frameParsed?: () => void },
  writelnFn: vi.fn(),
}))

vi.mock('@xterm/xterm', () => ({
  Terminal: class {
    options: Record<string, unknown>
    cols = 80
    rows = 24
    constructor(options: Record<string, unknown>) {
      ctorOptions.push(options)
      this.options = { ...options }
      liveOptions.push(this.options)
    }
    loadAddon(): void {}
    open(): void {}
    write(_data: string, callback?: () => void): void {
      wire.frameParsed = callback
    }
    writeln(data: string): void {
      writelnFn(data)
    }
    focus(): void {}
    dispose(): void {}
    getSelection(): string {
      return ''
    }
    paste(): void {}
    input(): void {}
    attachCustomKeyEventHandler(): void {}
    onSelectionChange(): { dispose: () => void } {
      return { dispose: () => undefined }
    }
    onData(callback: (data: string) => void): { dispose: () => void } {
      wire.input = callback
      return { dispose: () => undefined }
    }
  },
}))

vi.mock('@xterm/addon-fit', () => ({
  FitAddon: class {
    activate(): void {}
    dispose(): void {}
    fit(): void {}
  },
}))

vi.mock('../../lib/rpc', () => ({
  rpc: { invoke: invokeFn, subscribe: subscribeFn },
}))

function mount(): Record<string, unknown> {
  render(<TerminalPane terminalId="term_1" cwd="/repo" active />)
  const options = ctorOptions[0]
  if (options === undefined) throw new Error('Terminal was never constructed')
  return options
}

describe('TerminalPane', () => {
  afterEach(() => applyAppearance(defaultSettings.appearance))
  beforeEach(() => {
    applyAppearance(defaultSettings.appearance)
    ctorOptions.length = 0
    liveOptions.length = 0
    invokeFn.mockReset()
    invokeFn.mockResolvedValue(undefined)
    subscribeFn.mockClear()
    wire.input = undefined
    wire.frameParsed = undefined
    writelnFn.mockClear()
  })

  it('hands xterm a concrete font stack, never a CSS variable', () => {
    const fontFamily = String(mount()['fontFamily'])

    // xterm measures the character cell by assigning `ctx.font` on a canvas,
    // where `var(...)` is rejected outright — the grid would silently end up
    // measured against 10px sans-serif while the rows render in the real font.
    expect(fontFamily).not.toContain('var(')
    expect(fontFamily).toMatch(/monospace$/)
  })

  it('refuses a remote UI terminal ID before local create, resize, subscription or input', () => {
    const onError = vi.fn()
    render(<TerminalPane terminalId="rterm_1_remote" cwd="/remote" active onError={onError} />)
    expect(invokeFn).not.toHaveBeenCalled()
    expect(ctorOptions).toHaveLength(0)
    expect(onError).toHaveBeenCalledWith('Reconnect this terminal to its owning machine.')
  })

  it('gives rows room to breathe at a legible size', () => {
    const options = mount()

    expect(options['fontSize']).toBe(13)
    expect(options['lineHeight']).toBeGreaterThan(1)
  })

  it('updates an open terminal font while chat sizing leaves its grid unchanged', async () => {
    mount()
    applyAppearance({ ...defaultSettings.appearance, codeFont: 'jetbrains-mono', fontSize: 18 })
    await vi.waitFor(() => {
      expect(liveOptions[0]?.['fontFamily']).toContain('JetBrains Mono Variable')
      expect(liveOptions[0]?.['fontSize']).toBe(13)
    })
    expect(ctorOptions).toHaveLength(1)
    expect(invokeFn.mock.calls.filter(([method]) => method === 'terminal.create')).toHaveLength(1)
  })

  it('spawns the pty for its own id in the given cwd', () => {
    mount()

    expect(invokeFn).toHaveBeenCalledWith('terminal.create', { id: 'term_1', cwd: '/repo' })
  })

  it('attaches to a host-created login without restarting or repeating it', () => {
    const { unmount } = render(
      <TerminalPane
        terminalId="setup_1"
        cwd="/home/person"
        attachOnly
        active
        initialCommand="must-not-run"
      />,
    )
    expect(invokeFn).not.toHaveBeenCalledWith('terminal.create', expect.anything())
    expect(invokeFn).not.toHaveBeenCalledWith('terminal.write', expect.anything())
    expect(ctorOptions).toHaveLength(1)
    unmount()
  })

  it('clips the xterm host so a stacked pane cannot paint over its neighbour', () => {
    const { container } = render(<TerminalPane terminalId="term_1" cwd="/repo" active />)
    const host = container.firstElementChild
    expect(host?.className).toMatch(/overflow-hidden/)
    expect(host?.className).toMatch(/min-h-0/)
  })

  it('lets the desktop host pick the working directory when no project is available', () => {
    render(<TerminalPane terminalId="term_2" cwd={null} active />)

    expect(invokeFn).toHaveBeenCalledWith('terminal.create', { id: 'term_2', cwd: null })
  })

  it('runs a launch command once when a pane reattaches to its PTY', async () => {
    invokeFn.mockResolvedValueOnce({ created: true })
    const pane = <TerminalPane terminalId="term_run" cwd="/repo" initialCommand="pnpm dev" active />
    const { unmount } = render(pane)
    await vi.waitFor(() =>
      expect(invokeFn).toHaveBeenCalledWith('terminal.write', {
        id: 'term_run',
        data: 'pnpm dev\r',
      }),
    )
    unmount()

    invokeFn.mockResolvedValueOnce({ created: false })
    await act(async () => {
      render(pane)
    })

    expect(invokeFn.mock.calls.filter(([method]) => method === 'terminal.create')).toHaveLength(2)
    expect(invokeFn.mock.calls.filter(([method]) => method === 'terminal.write')).toHaveLength(1)
  })

  it('suppresses terminal replies while parsing restored output', async () => {
    await act(async () => {
      render(<TerminalPane terminalId="term_4" cwd="/repo" active />)
    })
    const receive = subscribeFn.mock.calls[0]?.[2]
    if (!receive) throw new Error('Terminal did not subscribe to output')
    const reply = '\x1b[1;2R'
    receive({ id: 'term_4', data: '\x1b[6n', replay: true })
    wire.input?.(reply)
    expect(invokeFn).not.toHaveBeenCalledWith('terminal.write', expect.anything())
    wire.frameParsed?.()
    wire.input?.(reply)
    expect(invokeFn).toHaveBeenCalledWith('terminal.write', { id: 'term_4', data: reply })
  })

  it('names a rejected create in the pane and reports it for retry', async () => {
    invokeFn.mockRejectedValueOnce(new Error('terminal backend unavailable'))
    const onError = vi.fn()
    render(<TerminalPane terminalId="term_3" cwd="/repo" active onError={onError} />)

    await vi.waitFor(() => expect(onError).toHaveBeenCalledWith('terminal backend unavailable'))
    expect(writelnFn).toHaveBeenCalledOnce()
    expect(String(writelnFn.mock.calls[0]?.[0])).toContain('terminal backend unavailable')
  })
})
