import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { defaultSettings } from '@ari/contracts/settings'
import type { Settings } from '@ari/contracts/settings'
import { delegationSettingsSchema } from '@ari/contracts/agent-control'
import { ThemeProvider } from '@ari/ui/theme-provider'
import { SettingsWorkspace, SETTINGS_SECTIONS } from './SettingsWorkspace'
import { createLeaveGuardStore } from './settings-leave-guard'

const mocks = vi.hoisted(() => ({
  update: vi.fn(),
  holder: { settings: null as Settings | null },
  invoke: vi.fn(),
}))

vi.mock('./useEngineSettings', () => ({
  useEngineSettings: () => ({ settings: mocks.holder.settings, update: mocks.update }),
}))

vi.mock('../../lib/rpc', () => ({
  rpc: {
    invoke: mocks.invoke,
    subscribe: vi.fn(() => () => undefined),
  },
}))

const engineSettings: Settings = {
  ariaVoice: defaultSettings.ariaVoice,
  snapshots: defaultSettings.snapshots,
  experimental: { ariaEnabled: false },
  speech: defaultSettings.speech,
  version: 1,
  delegation: delegationSettingsSchema.parse({}),
  appearance: {
    ...defaultSettings.appearance,
    themeId: 'obsidian',
    mode: 'system',
    reducedMotion: false,
    wallpaper: 'none',
  },
  sessions: { defaultDriverKind: null, defaultPermissionMode: 'ask' },
  ariCore: defaultSettings.ariCore,
  providers: defaultSettings.providers,
  sourceControl: {
    confirmDefaultPush: true,
    draftPullRequests: false,
    fetchIntervalSeconds: 60,
    diffView: 'split',
    wrapDiffLines: false,
  },
  notifications: { settleSound: true, desktop: true, discordPresence: true },
  permissions: { allowlist: [] },
  remote: { enabled: false, port: 8787, allowedOrigins: [] },
  window: null,
}

function renderWorkspace(onBack: () => void) {
  return render(
    <ThemeProvider>
      <SettingsWorkspace onBack={onBack} />
    </ThemeProvider>,
  )
}

describe('SettingsWorkspace', () => {
  beforeEach(() => {
    mocks.update.mockReset()
    mocks.update.mockResolvedValue(engineSettings)
    mocks.holder.settings = engineSettings
    mocks.invoke.mockReset()
    mocks.invoke.mockResolvedValue([])
  })

  it('uses a sidebar of sections, not a dump of every setting', () => {
    renderWorkspace(() => undefined)

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(screen.getByRole('navigation', { name: 'Settings sections' })).toBeInTheDocument()
    for (const section of SETTINGS_SECTIONS) {
      expect(screen.getByRole('button', { name: section.label })).toBeInTheDocument()
    }
    expect(screen.queryByRole('button', { name: 'Experimental' })).not.toBeInTheDocument()
    expect(screen.queryByText('Detected providers')).not.toBeInTheDocument()
    expect(screen.queryByText('Export diagnostics')).not.toBeInTheDocument()
    expect(screen.getByRole('radiogroup', { name: 'Dark' })).toBeInTheDocument()
  })

  it('turns Aria on from her own page', async () => {
    const user = userEvent.setup()
    renderWorkspace(() => undefined)

    await user.click(screen.getByRole('button', { name: 'Aria' }))
    await user.click(screen.getByRole('switch', { name: 'Turn on Aria' }))
    expect(mocks.update).toHaveBeenCalledWith({ experimental: { ariaEnabled: true } })
  })

  it('switches the page from the sidebar', async () => {
    const user = userEvent.setup()
    renderWorkspace(() => undefined)

    await user.click(screen.getByRole('button', { name: 'Keybindings' }))
    expect(screen.getByRole('button', { name: 'Keybindings' })).toHaveAttribute(
      'aria-current',
      'page',
    )
    expect(screen.getByText(/Every shortcut the workspace responds to/)).toBeInTheDocument()
    expect(screen.queryByRole('radiogroup', { name: 'Dark' })).not.toBeInTheDocument()
  })

  it('holds section changes and closing while a page guards unsaved edits', async () => {
    const onBack = vi.fn()
    const user = userEvent.setup()
    const leaveGuard = createLeaveGuardStore()
    const held: (() => void)[] = []
    leaveGuard.current = (proceed) => {
      held.push(proceed)
      return true
    }
    render(
      <ThemeProvider>
        <SettingsWorkspace onBack={onBack} leaveGuard={leaveGuard} />
      </ThemeProvider>,
    )

    await user.click(screen.getByRole('button', { name: 'Keybindings' }))
    await user.click(screen.getByRole('button', { name: 'Close settings' }))
    expect(screen.getByRole('button', { name: 'Appearance' })).toHaveAttribute(
      'aria-current',
      'page',
    )
    expect(onBack).not.toHaveBeenCalled()

    // Discarding runs the held navigation.
    act(() => held[0]?.())
    expect(screen.getByRole('button', { name: 'Keybindings' })).toHaveAttribute(
      'aria-current',
      'page',
    )
  })

  it('closes from the close button', async () => {
    const onBack = vi.fn()
    const user = userEvent.setup()
    renderWorkspace(onBack)

    await user.click(screen.getByRole('button', { name: 'Close settings' }))
    expect(onBack).toHaveBeenCalledOnce()
  })
})
