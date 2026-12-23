import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MotionConfig } from 'motion/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defaultSettings } from '@ari/contracts/settings'
import { OnboardingWizard } from './OnboardingWizard'

const { invoke, setMode, listeners, terminal } = vi.hoisted(() => ({
  invoke: vi.fn<(method: string, params?: unknown) => Promise<unknown>>(),
  setMode: vi.fn(),
  listeners: new Set<(frame: unknown) => void>(),
  terminal: { exit: () => undefined as void },
}))
vi.mock('../../lib/rpc', () => ({
  rpc: {
    invoke,
    subscribe: (_name: string, _params: unknown, listener: (frame: unknown) => void) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  },
}))
vi.mock('@ari/ui/theme-provider', () => ({
  useTheme: () => ({ resolvedScheme: 'dark', setMode }),
}))
vi.mock('../terminal/TerminalPane', () => ({
  TerminalPane: ({ terminalId, onExit }: { terminalId: string; onExit?: () => void }) => {
    terminal.exit = () => onExit?.()
    return <div data-testid="terminal">{terminalId}</div>
  },
}))

const onFinished = vi.fn()
const onLeave = vi.fn()
const mount = (returning = false, reduced = true) =>
  render(
    <MotionConfig reducedMotion={reduced ? 'always' : 'never'}>
      <OnboardingWizard
        settings={defaultSettings}
        returning={returning}
        onFinished={onFinished}
        onLeave={onLeave}
      />
    </MotionConfig>,
  )
const key = (name: 'Enter' | 'Escape') =>
  fireEvent.keyDown(document.activeElement ?? document.body, { key: name })
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }))
const heading = (name: string) => screen.findByRole('heading', { name })
const emit = (frame: unknown) => act(async () => listeners.forEach((listener) => listener(frame)))
const calls = (method: string) => invoke.mock.calls.filter(([name]) => name === method)

/** The computer under test: which agents it has, and who is signed in. */
let computer: {
  installed: string[]
  app: string | null
  signedIn: Record<string, boolean | null>
  folders: string[]
  tool: { label: string; url: string } | null
}
const settle = (kind: string, ok: boolean, details = '') =>
  emit({
    type: 'install.settled',
    kind,
    operation: 'install',
    ok,
    reason: ok ? null : 'exit code 1',
    truncated: false,
    details,
  })

afterEach(cleanup)
beforeEach(() => {
  computer = { installed: [], app: null, signedIn: {}, folders: [], tool: null }
  listeners.clear()
  onFinished.mockReset()
  onLeave.mockReset()
  setMode.mockReset()
  invoke.mockReset()
  invoke.mockImplementation(async (method, params) => {
    const kind = (params as { kind?: string } | undefined)?.kind ?? ''
    switch (method) {
      case 'settings.get':
      case 'settings.update':
        return defaultSettings
      case 'providers.detect':
      case 'providers.rescan':
        return ['claude', 'codex', 'opencode'].map((name) => ({
          kind: name,
          installed: computer.installed.includes(name),
          // What an installer leaves on disk reads as signed in; the agent knows better.
          authStatus: computer.installed.includes(name) ? 'authenticated' : 'unknown',
          ...(name === 'claude' && computer.app ? { desktopApp: computer.app } : {}),
        }))
      case 'providers.accounts': {
        const signedIn = computer.signedIn[kind] ?? null
        return {
          accounts: [
            {
              id: 'a',
              active: true,
              identity:
                signedIn === null
                  ? null
                  : { signedIn, email: signedIn ? 'sam@example.com' : null },
            },
          ],
        }
      }
      case 'providers.plan':
        return { kind, prerequisite: computer.tool }
      case 'providers.install':
        return { started: true }
      case 'providers.setupTerminal':
        return { ok: true, id: 'term_1', cwd: '/home/sam' }
      case 'project.discover':
        return {
          projects: computer.folders.map((name) => ({
            path: `/work/${name}`,
            name,
            sources: ['claude'],
            lastUsedAt: 1,
            branch: 'main',
          })),
          truncated: false,
          warnings: [],
        }
      case 'project.open':
        return { id: (params as { path: string }).path, status: 'ok' }
      case 'endpoints.probe':
        throw new Error('unreachable')
      case 'providers.cancelInstall':
      case 'terminal.kill':
      case 'terminal.write':
      case 'shell.openUrl':
        return { ok: true }
      default:
        throw new Error(method)
    }
  })
})

describe('setup with an agent that is ready', () => {
  beforeEach(() => {
    computer.installed = ['claude']
    computer.signedIn = { claude: true }
  })

  it('answers its own question, so one press finishes', async () => {
    mount()
    expect(await heading('What do you already use?')).toHaveFocus()
    expect(await screen.findByText('Ready. Signed in as sam@example.com')).toBeInTheDocument()
    expect(screen.getByRole('radio', { name: 'Claude' })).toBeChecked()
    expect(calls('settings.update')).toHaveLength(0)
    press('Start')
    await waitFor(() =>
      expect(onFinished).toHaveBeenCalledWith(
        { sessionId: null, projectId: null, driverKind: 'claude' },
        { animate: false },
      ),
    )
    expect(calls('providers.install')).toHaveLength(0)
    expect(calls('project.open')).toHaveLength(0)
    expect(calls('settings.update')[0]![1]).toMatchObject({
      sessions: { defaultDriverKind: 'claude' },
    })
  })

  it('takes the same press from the keyboard', async () => {
    mount()
    await screen.findByText(/^Ready/)
    key('Enter')
    await waitFor(() => expect(onFinished).toHaveBeenCalled())
  })

  it('says it is ready before opening Ari when motion is allowed', async () => {
    mount(false, false)
    await screen.findByText(/^Ready/)
    press('Start')
    expect(await heading('Claude is ready')).toBeInTheDocument()
    await waitFor(
      () => expect(onFinished).toHaveBeenCalledWith(expect.anything(), { animate: true }),
      { timeout: 4000 },
    )
  })

  it('adds known folders only when asked to', async () => {
    computer.folders = ['ari', 'site', 'notes']
    mount()
    await screen.findByText(/^Ready/)
    const box = screen.getByRole('checkbox', { name: 'Also add your folders ari and 2 more' })
    expect(box).not.toBeChecked()
    fireEvent.click(box)
    press('Start')
    await waitFor(() =>
      expect(onFinished).toHaveBeenCalledWith(
        { sessionId: null, projectId: '/work/ari', driverKind: 'claude' },
        { animate: false },
      ),
    )
    expect(calls('project.open')).toHaveLength(3)
  })

  it('keeps the first run open when saving fails, and tries again', async () => {
    const base = invoke.getMockImplementation()!
    invoke.mockImplementation((method, params) =>
      method === 'settings.update' ? Promise.reject(new Error('disk')) : base(method, params),
    )
    mount()
    await screen.findByText(/^Ready/)
    press('Start')
    expect(await screen.findByRole('alert')).toHaveTextContent('couldn’t save your setup')
    expect(onFinished).not.toHaveBeenCalled()
    invoke.mockImplementation(base)
    press('Try again')
    await waitFor(() => expect(onFinished).toHaveBeenCalled())
  })
})

describe('setup with nothing installed', () => {
  it('installs, signs in and moves on by itself', async () => {
    mount()
    fireEvent.click(await screen.findByRole('radio', { name: 'Claude' }))
    press('Set up Claude')
    expect(await heading('Getting Claude ready')).toBeInTheDocument()
    await waitFor(() => expect(calls('providers.install')).toHaveLength(1))
    expect(screen.getByRole('progressbar')).toBeInTheDocument()

    computer.installed = ['claude']
    computer.signedIn = { claude: false }
    await settle('claude', true)
    expect(await heading('Sign in to Claude')).toBeInTheDocument()
    expect(calls('providers.setupTerminal')).toHaveLength(1)
    // The program that opens the browser runs out of sight.
    expect(screen.getByTestId('terminal').closest('[inert]')).not.toBeNull()

    computer.signedIn = { claude: true }
    await emit({ type: 'accounts', kind: 'claude', active: true })
    await waitFor(() =>
      expect(onFinished).toHaveBeenCalledWith(
        { sessionId: null, projectId: null, driverKind: 'claude' },
        { animate: false },
      ),
    )
    expect(calls('terminal.kill')).toHaveLength(1)
    // Everything else that lists agents hears about the new sign-in.
    expect(calls('providers.rescan')).toHaveLength(1)
  })

  it('says what stopped a download, and one press tries again', async () => {
    mount()
    fireEvent.click(await screen.findByRole('radio', { name: 'ChatGPT or Codex' }))
    press('Set up ChatGPT')
    await waitFor(() => expect(calls('providers.install')).toHaveLength(1))
    await settle('codex', false, 'curl: (6) Could not resolve host: chatgpt.com')
    expect(await heading('ChatGPT isn’t set up yet')).toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent('Check your internet connection')
    press('Try again')
    await waitFor(() => expect(calls('providers.install')).toHaveLength(2))
    await settle('codex', false)
    fireEvent.click(await screen.findByRole('button', { name: 'Choose something else' }))
    expect(await heading('What do you already use?')).toBeInTheDocument()
  })

  it('stops the install on Cancel and ignores how it ends', async () => {
    mount()
    fireEvent.click(await screen.findByRole('radio', { name: 'Claude' }))
    press('Set up Claude')
    await waitFor(() => expect(calls('providers.install')).toHaveLength(1))
    press('Cancel')
    expect(await heading('What do you already use?')).toBeInTheDocument()
    expect(calls('providers.cancelInstall')).toHaveLength(1)
    await settle('claude', false)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('names the one thing a computer is missing', async () => {
    computer.tool = { label: 'Node.js', url: 'https://nodejs.org' }
    mount()
    fireEvent.click(await screen.findByRole('button', { name: 'Something else' }))
    fireEvent.click(await screen.findByRole('radio', { name: 'OpenCode' }))
    press('Set up OpenCode')
    expect(await heading('OpenCode needs one more thing')).toBeInTheDocument()
    press('Get Node.js')
    expect(calls('shell.openUrl')[0]![1]).toEqual({ url: 'https://nodejs.org' })
    expect(calls('providers.install')).toHaveLength(0)
  })

  it('offers a free way in to someone who uses nothing', async () => {
    mount()
    fireEvent.click(await screen.findByRole('button', { name: 'None of these' }))
    expect(await heading('Pick a way to start')).toBeInTheDocument()
    expect(screen.getByRole('radio', { name: /free ChatGPT account/ })).toBeChecked()
    press('Set up ChatGPT')
    await waitFor(() => expect(calls('providers.install')[0]![1]).toMatchObject({ kind: 'codex' }))
  })

  it('suggests Claude to someone with only its app', async () => {
    computer.app = 'Claude'
    mount()
    expect(
      await screen.findByText('You have the Claude app. Use the same account.'),
    ).toBeInTheDocument()
    expect(screen.getByRole('radio', { name: 'Claude' })).toBeChecked()
  })

  it.each([
    ['the question', async () => undefined],
    ['the ways to start', async () => press('None of these')],
    ['the other agents', async () => press('Something else')],
    [
      'an install',
      async () => {
        fireEvent.click(screen.getByRole('radio', { name: 'Claude' }))
        press('Set up Claude')
        await screen.findByRole('progressbar')
      },
    ],
  ])('can be skipped from %s', async (_where, arrive) => {
    mount()
    await screen.findByRole('radio', { name: 'Claude' })
    await arrive()
    press('Skip for now')
    await waitFor(() =>
      expect(onFinished).toHaveBeenCalledWith(
        { sessionId: null, projectId: null, driverKind: null },
        { animate: false },
      ),
    )
  })
})

describe('setup with an agent nobody is signed in to', () => {
  beforeEach(() => {
    computer.installed = ['claude']
    computer.signedIn = { claude: false }
  })

  it('goes straight to the browser, and says so when it came back empty-handed', async () => {
    mount()
    expect(
      await screen.findByText('Found on this computer. You only need to sign in.'),
    ).toBeInTheDocument()
    press('Sign in to Claude')
    await heading('Sign in to Claude')
    expect(calls('providers.install')).toHaveLength(0)
    await act(async () => terminal.exit())
    expect(await heading('Sign-in didn’t finish')).toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent('You’re not signed in to Claude yet.')
  })

  it('passes on a code from the browser', async () => {
    mount()
    await screen.findByText(/only need to sign in/)
    press('Sign in to Claude')
    fireEvent.click(await screen.findByRole('button', { name: 'The page gave me a code' }))
    fireEvent.change(screen.getByLabelText('Code from the browser'), {
      target: { value: ' abc#123 ' },
    })
    press('Send')
    expect(calls('terminal.write')[0]![1]).toEqual({ id: 'term_1', data: 'abc#123\r' })
  })
})

describe('getting around', () => {
  it('goes back on Esc, and leaves Enter to a text field', async () => {
    mount()
    fireEvent.click(await screen.findByRole('button', { name: 'None of these' }))
    fireEvent.click(await screen.findByRole('radio', { name: /API key/ }))
    press('Continue')
    const field = await screen.findByLabelText('API key')
    field.focus()
    key('Enter')
    expect(calls('settings.update')).toHaveLength(0)
    key('Escape')
    expect(await heading('Pick a way to start')).toHaveFocus()
    key('Escape')
    expect(await heading('What do you already use?')).toHaveFocus()
  })

  it('changes the look from any step', async () => {
    mount()
    await heading('What do you already use?')
    press('Use the light look')
    expect(setMode).toHaveBeenCalledWith('porcelain')
  })

  it('leaves without saving when setup is run again', async () => {
    mount(true)
    await heading('What do you already use?')
    press('Back to Ari')
    expect(onLeave).toHaveBeenCalled()
    expect(calls('settings.update')).toHaveLength(0)
  })
})
