import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { defaultSettings } from '@ari/contracts/settings'
import type { Settings } from '@ari/contracts/settings'
import { delegationSettingsSchema } from '@ari/contracts/agent-control'
import { NotificationsSettings } from './NotificationsSettings'

const mocks = vi.hoisted(() => ({
  update: vi.fn(),
  holder: { settings: null as Settings | null },
}))

vi.mock('./useEngineSettings', () => ({
  useEngineSettings: () => ({ settings: mocks.holder.settings, update: mocks.update }),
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
  pentest: { mode: 'normal' },
  window: null,
}

describe('NotificationsSettings', () => {
  beforeEach(() => {
    mocks.update.mockReset()
    mocks.update.mockResolvedValue(engineSettings)
    mocks.holder.settings = engineSettings
  })

  it('defaults the switch to on while settings load', () => {
    mocks.holder.settings = null
    render(<NotificationsSettings />)
    expect(screen.getByRole('switch', { name: 'Completion sound' })).toHaveAttribute(
      'aria-checked',
      'true',
    )
  })

  it('reflects the engine-backed value and toggles via update', async () => {
    mocks.holder.settings = {
      ...engineSettings,
      notifications: { settleSound: false, desktop: true, discordPresence: true },
    }
    render(<NotificationsSettings />)
    const toggle = screen.getByRole('switch', { name: 'Completion sound' })
    expect(toggle).toHaveAttribute('aria-checked', 'false')

    const user = userEvent.setup()
    await user.click(toggle)
    await waitFor(() =>
      expect(mocks.update).toHaveBeenCalledWith({ notifications: { settleSound: true } }),
    )
  })

  it('turns desktop notifications off without touching the sound preference', async () => {
    render(<NotificationsSettings />)
    const toggle = screen.getByRole('switch', { name: 'Desktop notifications' })
    expect(toggle).toHaveAttribute('aria-checked', 'true')
    await userEvent.setup().click(toggle)
    await waitFor(() =>
      expect(mocks.update).toHaveBeenCalledWith({ notifications: { desktop: false } }),
    )
  })

  it('turns the Discord status off on its own', async () => {
    render(<NotificationsSettings />)
    const toggle = screen.getByRole('switch', { name: 'Discord status' })
    expect(toggle).toHaveAttribute('aria-checked', 'true')
    await userEvent.setup().click(toggle)
    await waitFor(() =>
      expect(mocks.update).toHaveBeenCalledWith({ notifications: { discordPresence: false } }),
    )
  })
})
