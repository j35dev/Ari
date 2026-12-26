import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { Button } from './Button'

describe('Button', () => {
  it('renders the shortcut chip', () => {
    render(<Button shortcut="Ctrl+K">Palette</Button>)
    expect(screen.getByText('Ctrl+K')).toBeInTheDocument()
  })

  it('marks itself busy and inert to pointers while loading', () => {
    render(<Button loading>Go</Button>)
    const button = screen.getByRole('button')
    expect(button).toHaveAttribute('aria-busy', 'true')
    expect(button).toHaveClass('pointer-events-none')
  })
})
