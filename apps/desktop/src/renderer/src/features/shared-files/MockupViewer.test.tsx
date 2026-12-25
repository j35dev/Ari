import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { SiteStage } from '../media-viewer/SiteStage'
import { closeSite } from '../media-viewer/media-viewer-store'
import { SharedFiles } from './SharedFileCard'

const invoke = vi.hoisted(() => vi.fn())
vi.mock('../../lib/rpc', () => ({ rpc: { invoke } }))

const SET = JSON.stringify({
  title: 'Habits',
  device: ['phone', 'desktop'],
  mockups: [
    { name: 'Calm', path: 'calm.html' },
    { name: 'Gone', path: 'gone.html' },
    { name: 'Bold', path: 'bold.html' },
  ],
})

/** The page running under this name; its tab carries the same title. */
const frame = (name: string) =>
  waitFor(() => {
    const found = document.querySelector<HTMLIFrameElement>(`iframe[title="${name}"]`)
    if (!found) throw new Error(`No page called ${name}`)
    return found
  })

beforeEach(() => {
  closeSite()
  invoke.mockReset()
  invoke.mockImplementation(async (_method: string, { path }: { path: string }) =>
    path === 'gone.html'
      ? { found: false, reason: 'Not found' }
      : {
          found: true,
          url: `ari-shared-file://f/t/${path}`,
          name: path,
          path: `C:/work/${path}`,
          size: 10,
          modifiedAt: 1,
        },
  )
})

describe('mockups in a reply', () => {
  it('runs only the designs looked at, and keeps one when it is left', async () => {
    render(<SharedFiles source={SET} pending={false} />)
    const calm = await frame('Calm')
    expect(calm).toHaveAttribute('src', 'ari-shared-file://f/t/calm.html?mockup')
    expect(calm).toHaveAttribute('sandbox', 'allow-scripts')
    expect(document.querySelectorAll('iframe')).toHaveLength(1)

    screen.getByRole('tab', { name: 'Calm' }).focus()
    await userEvent.keyboard('{ArrowLeft}')
    expect(screen.getByRole('tab', { name: 'Bold' })).toHaveAttribute('aria-selected', 'true')
    await frame('Bold')
    await userEvent.keyboard('{Home}')
    expect(screen.getByRole('tab', { name: 'Calm' })).toHaveFocus()
    expect(await frame('Calm')).toBe(calm)
    expect(document.querySelectorAll('iframe')).toHaveLength(2)
  })

  it('says a design is missing and keeps the others working', async () => {
    render(<SharedFiles source={SET} pending={false} />)
    await userEvent.click(screen.getByRole('tab', { name: 'Gone' }))
    expect(await screen.findByText('This mockup is not available')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Open Gone larger' })).toBeDisabled()
    await userEvent.click(screen.getByRole('tab', { name: 'Bold' }))
    expect(await frame('Bold')).toBeInTheDocument()
  })

  it('switches device without starting the page again, and reloads on request', async () => {
    const { container } = render(<SharedFiles source={SET} pending={false} />)
    const calm = await frame('Calm')
    await userEvent.click(screen.getByRole('radio', { name: 'Desktop' }))
    expect(container.querySelector('[data-mockup-device]')).toHaveAttribute(
      'data-mockup-device',
      'desktop',
    )
    expect(await frame('Calm')).toBe(calm)
    await userEvent.click(screen.getByRole('button', { name: 'Reload Calm' }))
    expect(await frame('Calm')).not.toBe(calm)
  })

  it('opens on the stage, where the other designs are a button away', async () => {
    render(
      <>
        <SharedFiles source={SET} pending={false} />
        <SiteStage activeSessionId={null} />
      </>,
    )
    const larger = screen.getByRole('button', { name: 'Open Calm larger' })
    await waitFor(() => expect(larger).toBeEnabled())
    await userEvent.click(larger)
    expect(await screen.findByTitle('Habits: Calm')).toHaveAttribute(
      'src',
      'ari-shared-file://f/t/calm.html?mockup',
    )
    expect(screen.getByRole('radio', { name: 'Phone width' })).toBeChecked()
    const designs = screen.getByRole('tablist', { name: 'Designs' })
    fireEvent.click(designs.querySelectorAll('[role="tab"]')[2]!)
    expect(await screen.findByTitle('Habits: Bold')).toHaveAttribute(
      'src',
      'ari-shared-file://f/t/bold.html?mockup',
    )
  })

  it('holds the device’s place while the reply streams, never raw JSON', () => {
    const { container, rerender } = render(
      <SharedFiles source={'{"title": "Habits", "device": "tablet",\n "mockups": [{"na'} pending />,
    )
    expect(screen.getByRole('status', { name: 'Preparing mockups' })).toBeInTheDocument()
    expect(container.querySelector('[data-mockup-device="tablet"]')).not.toBeNull()
    expect(container).not.toHaveTextContent('Habits')
    expect(invoke).not.toHaveBeenCalled()
    rerender(<SharedFiles source={SET} pending={false} />)
    expect(screen.getAllByRole('tab')).toHaveLength(3)
  })
})
