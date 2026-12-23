import { expect, it } from 'vitest'
import { AT_REST, clampPan, dragAim, pinched, settleZoom, turnBy, zoomAt } from './viewer-moves'

const screen = { width: 400, height: 800 }
const picture = { width: 400, height: 300 }

it('keeps what is under the finger under it while zooming', () => {
  const point = { x: 100, y: -50 }
  const at = zoomAt(AT_REST, point, 2)
  // The spot that was under the finger, moved and grown, is still there.
  expect(at.x + point.x * 2).toBe(point.x)
  expect(at.y + point.y * 2).toBe(point.y)
})

it('grows and moves with two fingers', () => {
  const at = pinched(
    AT_REST,
    [
      { x: -50, y: 0 },
      { x: 50, y: 0 },
    ],
    [
      { x: -90, y: 20 },
      { x: 110, y: 20 },
    ],
  )
  expect(at).toEqual({ scale: 2, x: 10, y: 20 })
})

it('goes back to whole when pinched small, and never past its edges', () => {
  expect(settleZoom({ scale: 0.7, x: 30, y: 4 }, picture, screen)).toEqual(AT_REST)
  expect(clampPan({ scale: 2, x: 900, y: 200 }, picture, screen)).toEqual({
    scale: 2,
    x: 200,
    y: 0,
  })
})

it('tells a swipe from a pull, and turns only when it went far or fast', () => {
  expect(dragAim({ x: 3, y: 3 })).toBe('none')
  expect(dragAim({ x: -30, y: 10 })).toBe('turn')
  expect(dragAim({ x: 5, y: 40 })).toBe('drop')
  expect(turnBy(-60, 0, 400)).toBe(0)
  expect(turnBy(-60, -0.8, 400)).toBe(1)
  expect(turnBy(230, 0, 400)).toBe(-1)
  expect(turnBy(-230, 0.8, 400)).toBe(0)
})
