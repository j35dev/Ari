import { fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { CommandPalette } from './CommandPalette'
import type { PaletteCommand } from './useCommands'

function makeCommands(): PaletteCommand[] {
  return [
    { id: 'sessions', label: 'Go to Sessions', run: vi.fn() },
    { id: 'settings', label: 'Go to Settings', hint: 'G S', run: vi.fn() },
    { id: 'gallery', label: 'Browse component gallery', run: vi.fn() },
  ]
}

describe('CommandPalette', () => {
  it('renders nothing when closed', () => {
    const { container } = render(
      <CommandPalette open={false} onClose={vi.fn()} commands={makeCommands()} />,
    )
    expect(container).toBeEmptyDOMElement()
  })

  it('lists every command for an empty query and marks the first active', () => {
    render(<CommandPalette open onClose={vi.fn()} commands={makeCommands()} />)
    const options = screen.getAllByRole('option')
    expect(options).toHaveLength(3)
    expect(options[0]).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByText('Go to Settings')).toBeInTheDocument()
  })

  it('separates recent sessions from commands until something is typed', async () => {
    const user = userEvent.setup()
    const commands: PaletteCommand[] = [
      { id: 'session.a', label: 'Go fix the cart', session: true, run: vi.fn() },
      ...makeCommands(),
    ]
    render(<CommandPalette open onClose={vi.fn()} commands={commands} />)
    expect(screen.getByText('Recent')).toBeInTheDocument()
    expect(screen.getByText('Commands')).toBeInTheDocument()
    expect(screen.getAllByRole('option')).toHaveLength(4)
    await user.type(screen.getByLabelText('Search commands'), 'go')
    expect(screen.queryByText('Recent')).toBeNull()
  })

  it('renders the kbd hint chip on items that declare one', () => {
    render(<CommandPalette open onClose={vi.fn()} commands={makeCommands()} />)
    expect(screen.getByText('G S').tagName).toBe('KBD')
  })

  it('filters the list as the user types', async () => {
    const user = userEvent.setup()
    render(<CommandPalette open onClose={vi.fn()} commands={makeCommands()} />)
    await user.type(screen.getByLabelText('Search commands'), 'sett')
    expect(screen.getAllByRole('option')).toHaveLength(1)
    expect(screen.getByText('Go to Settings')).toBeInTheDocument()
  })

  it('shows an empty state when nothing matches', async () => {
    const user = userEvent.setup()
    render(<CommandPalette open onClose={vi.fn()} commands={makeCommands()} />)
    await user.type(screen.getByLabelText('Search commands'), 'zzz')
    expect(screen.getByText('No matching commands')).toBeInTheDocument()
  })

  it('cycles the highlight with ArrowDown/ArrowUp and runs with Enter', () => {
    const commands = makeCommands()
    render(<CommandPalette open onClose={vi.fn()} commands={commands} />)

    fireEvent.keyDown(window, { key: 'ArrowDown' })
    expect(screen.getAllByRole('option')[1]).toHaveAttribute('aria-selected', 'true')

    fireEvent.keyDown(window, { key: 'ArrowUp' })
    expect(screen.getAllByRole('option')[0]).toHaveAttribute('aria-selected', 'true')

    fireEvent.keyDown(window, { key: 'Enter' })
    expect(commands[0]!.run).toHaveBeenCalledOnce()
  })

  it('closes after running a command', () => {
    const onClose = vi.fn()
    const commands = makeCommands()
    render(<CommandPalette open onClose={onClose} commands={commands} />)
    fireEvent.keyDown(window, { key: 'Enter' })
    expect(onClose).toHaveBeenCalledOnce()
    expect(commands[0]!.run).toHaveBeenCalledOnce()
  })

  it('wraps the highlight at both ends of the list', () => {
    render(<CommandPalette open onClose={vi.fn()} commands={makeCommands()} />)
    fireEvent.keyDown(window, { key: 'ArrowUp' })
    expect(screen.getAllByRole('option')[2]).toHaveAttribute('aria-selected', 'true')
    fireEvent.keyDown(window, { key: 'ArrowDown' })
    expect(screen.getAllByRole('option')[0]).toHaveAttribute('aria-selected', 'true')
  })

  describe('with more matches than it draws', () => {
    const many = Array.from({ length: 500 }, (_, i): PaletteCommand => ({
      id: `session.${String(i)}`,
      label: `Session ${String(i)}`,
      session: true,
      run: vi.fn(),
    }))
    const highlighted = () => screen.getByRole('option', { selected: true })

    it('draws a window of rows but tells the whole count', async () => {
      const user = userEvent.setup()
      render(<CommandPalette open onClose={vi.fn()} commands={many} />)
      await user.type(screen.getByLabelText('Search commands'), 's')
      const options = screen.getAllByRole('option')
      expect(options).toHaveLength(60)
      expect(options[0]).toHaveAttribute('aria-setsize', '500')
      expect(options[0]).toHaveAttribute('aria-posinset', '1')
    })

    it('reaches every match with the arrow keys and runs the right one', async () => {
      const user = userEvent.setup()
      render(<CommandPalette open onClose={vi.fn()} commands={many} />)
      await user.type(screen.getByLabelText('Search commands'), 's')
      for (let i = 0; i < 130; i++) fireEvent.keyDown(window, { key: 'ArrowDown' })
      expect(highlighted()).toHaveTextContent('Session 130')
      expect(highlighted()).toHaveAttribute('aria-posinset', '131')

      for (let i = 0; i < 131; i++) fireEvent.keyDown(window, { key: 'ArrowUp' })
      expect(highlighted()).toHaveTextContent('Session 499')
      expect(screen.getAllByRole('option')).toHaveLength(60)

      fireEvent.keyDown(window, { key: 'Enter' })
      expect(many[499]!.run).toHaveBeenCalledOnce()
    })

    it('goes back to the first match when the highlighted one is filtered out', async () => {
      const user = userEvent.setup()
      render(<CommandPalette open onClose={vi.fn()} commands={many} />)
      const input = screen.getByLabelText('Search commands')
      await user.type(input, 's')
      fireEvent.keyDown(window, { key: 'ArrowUp' })
      expect(highlighted()).toHaveTextContent('Session 499')
      await user.type(input, 'ession 1')
      expect(highlighted()).toHaveAttribute('aria-posinset', '1')
    })

    it('draws the rows the list is scrolled to', async () => {
      const user = userEvent.setup()
      // jsdom lays nothing out, so the rows and the list get their real sizes here.
      const rowHeight = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(36)
      try {
        render(<CommandPalette open onClose={vi.fn()} commands={many} />)
        const input = screen.getByLabelText('Search commands')
        await user.type(input, 's')
        const list = screen.getByRole('listbox')
        Object.defineProperty(list, 'clientHeight', { value: 360 })
        list.scrollTop = 300 * 36
        fireEvent.scroll(list)
        expect(screen.getByText('Session 300')).toBeInTheDocument()
        expect(screen.getByText('Session 309')).toBeInTheDocument()
        expect(screen.getAllByRole('option')).toHaveLength(60)

        // The browser puts a list that got short back at its top.
        await user.clear(input)
        list.scrollTop = 0
        await user.type(input, 's')
        expect(screen.getByText('Session 0')).toBeInTheDocument()
      } finally {
        rowHeight.mockRestore()
      }
    })
  })

  it('closes on Escape', () => {
    const onClose = vi.fn()
    render(<CommandPalette open onClose={onClose} commands={makeCommands()} />)
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('runs a command on click without treating it as a backdrop click', async () => {
    const user = userEvent.setup()
    const onClose = vi.fn()
    const commands = makeCommands()
    render(<CommandPalette open onClose={onClose} commands={commands} />)
    await user.click(screen.getByText('Browse component gallery'))
    expect(commands[2]!.run).toHaveBeenCalledOnce()
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('closes on backdrop click', () => {
    const onClose = vi.fn()
    render(<CommandPalette open onClose={onClose} commands={makeCommands()} />)
    // The palette portals out of the render container, into the layer root.
    fireEvent.click(screen.getByRole('dialog').parentElement!)
    expect(onClose).toHaveBeenCalledOnce()
  })
})
