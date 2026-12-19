import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { resetProfileStore } from '../features/profile/profile-store'
import { SidebarFooter } from './SidebarFooter'

const invoke = vi.hoisted(() => vi.fn())
vi.mock('../lib/rpc', () => ({
  rpc: { invoke, subscribe: () => () => undefined },
}))

vi.mock('../features/focus', () => ({
  FocusPill: () => <span>focus</span>,
}))

const profile = { name: 'Jay', picture: null, teams: 2 }
invoke.mockImplementation((method: string, params?: { name?: string }) => {
  if (method === 'profile.get') return Promise.resolve(profile)
  if (method === 'profile.activity')
    return Promise.resolve([{ date: '2026-12-18', prompts: 3, sessions: 1, team: 0 }])
  if (method === 'profile.save') return Promise.resolve({ ...profile, name: params?.name ?? '' })
  return Promise.resolve(null)
})
afterEach(() => {
  resetProfileStore()
  invoke.mockClear()
})

describe('SidebarFooter', () => {
  it('shows who you are, and edits your name in your profile', async () => {
    const user = userEvent.setup()
    render(<SidebarFooter onSelectTool={() => undefined} />)
    await user.click(await screen.findByRole('button', { name: 'Your profile' }))
    expect(screen.getByText('Shown in your 2 teams.')).toBeInTheDocument()
    expect(await screen.findByText(/things done in the last year/)).toBeInTheDocument()
    const field = screen.getByRole('textbox', { name: 'Your name' })
    await user.clear(field)
    await user.type(field, 'Jay Lee')
    await user.click(screen.getByRole('button', { name: 'Save' }))
    expect(invoke).toHaveBeenCalledWith('profile.save', { name: 'Jay Lee' })
    expect(await screen.findByText('Jay Lee')).toBeInTheDocument()
  })

  it('holds the app destinations: usage and settings', async () => {
    const onSelect = vi.fn()
    const user = userEvent.setup()
    render(<SidebarFooter onSelectTool={onSelect} />)

    await user.click(screen.getByRole('button', { name: 'Usage' }))
    await user.click(screen.getByRole('button', { name: 'Settings' }))
    expect(onSelect.mock.calls).toEqual([['usage'], ['settings']])
  })

  it('marks the destination that is open', () => {
    render(<SidebarFooter activeTool="usage" onSelectTool={() => undefined} />)
    expect(screen.getByRole('button', { name: 'Usage' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: 'Settings' })).toHaveAttribute(
      'aria-pressed',
      'false',
    )
  })

  it('carries the focus tools, and leaves live provider usage to the titlebar', () => {
    render(<SidebarFooter onSelectTool={() => undefined} />)
    expect(screen.getByText('focus')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /usage:/ })).not.toBeInTheDocument()
  })
})
