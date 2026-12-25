import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Dialog } from './Dialog'
import { Popover } from './Popover'
import { Sheet } from './Sheet'

function Harness({
  onOpenChange,
  onOutside,
}: {
  onOpenChange?: (open: boolean) => void
  onOutside?: () => void
}) {
  return (
    <div>
      <Popover onOpenChange={onOpenChange}>
        <Popover.Trigger>Open</Popover.Trigger>
        <Popover.Content side="bottom" align="start">
          Panel body
        </Popover.Content>
      </Popover>
      <button onClick={onOutside}>Outside</button>
      <button aria-haspopup="menu" onClick={onOutside}>
        Other menu
      </button>
    </div>
  )
}

/** A menu whose own button toggles it, anchored through the `anchor` prop. */
function AnchoredMenu() {
  const [open, setOpen] = useState(false)
  const [anchor, setAnchor] = useState<HTMLDivElement | null>(null)
  return (
    <div ref={setAnchor}>
      <button aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        Chip
      </button>
      <Popover open={open} onOpenChange={setOpen} anchor={anchor}>
        <Popover.Content bare role="listbox" aria-label="Choices" className="w-52">
          <button onClick={() => setOpen(false)}>Choice</button>
        </Popover.Content>
      </Popover>
    </div>
  )
}

describe('Popover', () => {
  it('opens on trigger click and reflects aria-expanded', async () => {
    const user = userEvent.setup()
    render(<Harness />)
    const trigger = screen.getByRole('button', { name: 'Open' })
    expect(trigger).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByText('Panel body')).not.toBeInTheDocument()

    await user.click(trigger)

    expect(screen.getByRole('dialog')).toHaveTextContent('Panel body')
    expect(trigger).toHaveAttribute('aria-expanded', 'true')
  })

  it('closes on Escape and returns focus to the trigger', async () => {
    const user = userEvent.setup()
    const onOpenChange = vi.fn()
    render(<Harness onOpenChange={onOpenChange} />)
    const trigger = screen.getByRole('button', { name: 'Open' })
    await user.click(trigger)
    expect(screen.getByRole('dialog')).toBeInTheDocument()

    await user.keyboard('{Escape}')

    expect(onOpenChange).toHaveBeenCalledWith(false)
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(trigger).toHaveFocus()
  })

  it('closes on pointerdown outside the popover', async () => {
    const user = userEvent.setup()
    render(<Harness />)
    await user.click(screen.getByRole('button', { name: 'Open' }))
    expect(screen.getByRole('dialog')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Outside' }))

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  })

  it('swallows the click that dismissed it, except on another menu trigger', async () => {
    const user = userEvent.setup()
    const onOutside = vi.fn()
    render(<Harness onOutside={onOutside} />)
    await user.click(screen.getByRole('button', { name: 'Open' }))
    await user.click(screen.getByRole('button', { name: 'Outside' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(onOutside).not.toHaveBeenCalled()

    // The swallow is one-shot: the next click goes through.
    await user.click(screen.getByRole('button', { name: 'Outside' }))
    expect(onOutside).toHaveBeenCalledOnce()

    await user.click(screen.getByRole('button', { name: 'Open' }))
    await user.click(screen.getByRole('button', { name: 'Other menu' }))
    expect(onOutside).toHaveBeenCalledTimes(2)
  })

  it('anchors to an outside element whose own trigger keeps toggling it', async () => {
    const user = userEvent.setup()
    render(<AnchoredMenu />)
    const chip = screen.getByRole('button', { name: 'Chip' })
    await user.click(chip)
    const menu = screen.getByRole('listbox', { name: 'Choices' })
    expect(menu).toHaveClass('z-popover', 'w-52')
    expect(menu).not.toHaveClass('p-1')
    expect(menu).not.toHaveClass('bg-surface-1')

    await user.click(chip)
    await waitFor(() => expect(screen.queryByRole('listbox')).not.toBeInTheDocument())
    expect(chip).toHaveAttribute('aria-expanded', 'false')

    await user.click(chip)
    await user.click(screen.getByRole('button', { name: 'Choice' }))
    await waitFor(() => expect(screen.queryByRole('listbox')).not.toBeInTheDocument())
  })

  it('renders open by default and stays closed when controlled', async () => {
    const user = userEvent.setup()
    const onOpenChange = vi.fn()
    const { rerender } = render(
      <Popover defaultOpen>
        <Popover.Trigger>Open</Popover.Trigger>
        <Popover.Content>Panel body</Popover.Content>
      </Popover>,
    )
    expect(screen.getByRole('dialog')).toBeInTheDocument()

    rerender(
      <Popover open={false} onOpenChange={onOpenChange}>
        <Popover.Trigger>Open</Popover.Trigger>
        <Popover.Content>Panel body</Popover.Content>
      </Popover>,
    )
    await user.click(screen.getByRole('button', { name: 'Open' }))

    expect(onOpenChange).toHaveBeenCalledWith(true)
    // The controlled close plays the exit animation before unmounting.
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  })

  it.each([
    ['dialog', Dialog],
    ['sheet', Sheet],
  ])('opens above the %s it is in, and Escape closes it first', async (_name, Modal) => {
    const user = userEvent.setup()
    const onModal = vi.fn()
    render(
      <Modal open onOpenChange={onModal}>
        <Modal.Content>
          <Modal.Title>Agent</Modal.Title>
          <AnchoredMenu />
        </Modal.Content>
      </Modal>,
    )
    await user.click(screen.getByRole('button', { name: 'Chip' }))

    const menu = screen.getByRole('listbox', { name: 'Choices' })
    const panel = screen.getByRole('dialog', { name: 'Agent' })
    // Inside the modal's own layer, and painted after its panel.
    expect(menu.closest('.z-overlay')).not.toBeNull()
    expect(panel).not.toContainElement(menu)
    expect(panel.compareDocumentPosition(menu)).toBe(Node.DOCUMENT_POSITION_FOLLOWING)

    await user.keyboard('{Escape}')
    expect(onModal).not.toHaveBeenCalled()
    await waitFor(() => expect(menu).not.toBeInTheDocument())

    await user.keyboard('{Escape}')
    expect(onModal).toHaveBeenCalledWith(false)
  })
})

describe('Popover in a small window', () => {
  const rect = (left: number, top: number, width: number, height: number): DOMRect =>
    ({
      x: left,
      y: top,
      left,
      top,
      width,
      height,
      right: left + width,
      bottom: top + height,
    }) as DOMRect

  /** Lays out a 32px trigger at `anchorTop` and a panel wanting 377px of height. */
  async function openAt(viewport: [number, number], anchorTop: number) {
    const [width, height] = viewport
    vi.stubGlobal('innerWidth', width)
    vi.stubGlobal('innerHeight', height)
    vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(width)
    vi.spyOn(document.documentElement, 'clientHeight', 'get').mockReturnValue(height)
    const tall = (el: HTMLElement) =>
      Math.min(377, parseFloat(el.style.getPropertyValue('--ari-popover-room')) || 377)
    const isPanel = (el: Element) => el.classList.contains('z-popover')
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (
      this: HTMLElement,
    ) {
      return isPanel(this) ? 336 : 80
    })
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (
      this: HTMLElement,
    ) {
      return isPanel(this) ? tall(this) : 32
    })
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: Element,
    ) {
      if (this.tagName === 'BUTTON') return rect(40, anchorTop, 80, 32)
      if (isPanel(this)) return rect(0, 0, 336, tall(this as HTMLElement))
      return rect(0, 0, width, height)
    })
    render(
      <Popover>
        <Popover.Trigger>Models</Popover.Trigger>
        <Popover.Content side="top" align="start">
          List
        </Popover.Content>
      </Popover>,
    )
    await userEvent.click(screen.getByRole('button', { name: 'Models' }))
    let panel: HTMLElement | null = screen.getByText('List')
    while (panel && !isPanel(panel)) panel = panel.parentElement
    if (!panel) throw new Error('no floating panel')
    const floating = panel
    await waitFor(() =>
      expect(floating.style.getPropertyValue('--ari-popover-room')).toMatch(/px$/),
    )
    return {
      room: parseFloat(floating.style.getPropertyValue('--ari-popover-room')),
      short: floating.hasAttribute('data-short'),
    }
  }

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('is no taller than the room beside its trigger', async () => {
    const { room, short } = await openAt([1280, 420], 340)
    expect(room).toBeLessThanOrEqual(340)
    expect(room).toBeGreaterThanOrEqual(240)
    expect(short).toBe(true)
  })

  it('covers its trigger rather than shrink to nothing, and still fits the window', async () => {
    const { room } = await openAt([480, 300], 140)
    expect(room).toBeGreaterThanOrEqual(240)
    expect(room).toBeLessThanOrEqual(300 - 8)
  })

  it('is left at its own size in a tall window', async () => {
    const { room, short } = await openAt([1280, 800], 720)
    expect(room).toBeGreaterThan(600)
    expect(short).toBe(false)
  })
})
