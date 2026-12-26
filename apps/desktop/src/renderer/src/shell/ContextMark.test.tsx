import { render } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { ContextMark } from './ContextMark'

const markOf = (container: HTMLElement) =>
  container.querySelector('[data-context-mark]') as HTMLElement

describe('ContextMark', () => {
  it('opens the folder while the project is expanded', () => {
    const closed = markOf(render(<ContextMark variant="project" />).container)
    const open = markOf(render(<ContextMark variant="project" open />).container)
    expect(closed).not.toHaveAttribute('data-open')
    expect(open).toHaveAttribute('data-open')
    expect(open.querySelector('svg')?.innerHTML).not.toBe(closed.querySelector('svg')?.innerHTML)
  })
})
