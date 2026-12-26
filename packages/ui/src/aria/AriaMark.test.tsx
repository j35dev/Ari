import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { AriaMark } from './AriaMark'

describe('AriaMark', () => {
  it.each([
    ['idle', 'Ready'],
    ['thinking', 'Thinking'],
    ['working', 'Sessions running'],
    ['attention', 'Needs you'],
  ] as const)('renders %s with an accessible name and state', (state, description) => {
    render(<AriaMark state={state} />)
    const mark = screen.getByRole('img', { name: 'Aria' })
    expect(mark).toHaveAttribute('data-state', state)
    expect(mark).toHaveAttribute('aria-description', description)
    expect(mark).toHaveAttribute('width', '16')
    expect(mark).toHaveAttribute('height', '16')
  })

  it('accepts a name, size and row styling', () => {
    render(<AriaMark size={12} title="Aria needs your input" className="row-mark" />)
    const mark = screen.getByRole('img', { name: 'Aria needs your input' })
    expect(mark).toHaveClass('row-mark')
    expect(mark).toHaveAttribute('width', '12')
    expect(mark.querySelector('title')).toHaveTextContent('Aria needs your input')
  })
})
