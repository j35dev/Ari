import { render } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { BOT_SHAPES, BOT_STYLES } from '@ari/contracts/bots'
import { ChiefAvatar } from './ChiefAvatar'

describe('ChiefAvatar', () => {
  it('wears its own style on every shape and at every size', () => {
    for (const shape of BOT_SHAPES)
      for (const size of [14, 34, 170]) {
        const { container, unmount } = render(
          <ChiefAvatar look={{ shape, colour: 3 }} size={size} />,
        )
        expect(container.querySelector('svg')).toHaveAttribute('data-shape', shape)
        expect(container.querySelectorAll('.chief-facet')).toHaveLength(8)
        unmount()
      }
    expect(BOT_STYLES).not.toContain('chief')
  })

  it('cuts each face out with its own mask', () => {
    const { container } = render(
      <>
        <ChiefAvatar look={{ shape: 'gem', colour: 0 }} size={34} />
        <ChiefAvatar look={{ shape: 'gem', colour: 0 }} size={34} />
      </>,
    )
    const ids = [...container.querySelectorAll('mask')].map((mask) => mask.id)
    expect(new Set(ids).size).toBe(2)
  })

  it('is hidden from assistive tech unless it is named', () => {
    const { container, rerender } = render(
      <ChiefAvatar look={{ shape: 'gem', colour: 0 }} size={34} mood="need" />,
    )
    const svg = container.querySelector('svg')
    expect(svg).toHaveAttribute('aria-hidden', 'true')
    expect(svg).toHaveAttribute('data-mood', 'need')
    rerender(<ChiefAvatar look={{ shape: 'gem', colour: 0 }} size={34} label="Rhea" />)
    expect(svg).toHaveAttribute('role', 'img')
    expect(svg).toHaveAttribute('aria-label', 'Rhea')
  })
})
