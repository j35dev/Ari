import { describe, expect, it } from 'vitest'
import { overPicture } from './image-flight'

describe('overPicture', () => {
  it('lies over a picture of the same shape without cropping', () => {
    expect(
      overPicture(
        { x: 100, y: 100, width: 800, height: 400 },
        { x: 0, y: 0, width: 200, height: 100 },
        10,
      ),
    ).toEqual({
      transform: 'translate3d(-400px, -250px, 0) scale(0.25)',
      clipPath: 'inset(0px 0px round 40px)',
    })
  })

  it('matches a square crop by clipping the sides', () => {
    const { transform, clipPath } = overPicture(
      { x: 0, y: 0, width: 800, height: 400 },
      { x: 350, y: 150, width: 100, height: 100 },
      0,
    )
    expect(transform).toBe('translate3d(0px, 0px, 0) scale(0.25)')
    expect(clipPath).toBe('inset(0px 200px round 0px)')
  })
})
