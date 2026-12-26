import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { IconButton } from './IconButton'

describe('IconButton', () => {
  it('exposes the required aria-label as its accessible name', () => {
    render(<IconButton icon={<svg data-testid="icon" />} aria-label="Close session" />)
    expect(screen.getByRole('button', { name: 'Close session' })).toBeInTheDocument()
    expect(screen.getByTestId('icon')).toBeInTheDocument()
  })
})
