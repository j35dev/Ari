/** The sums behind the picture viewer's gestures, measured from the middle of the screen. */
export interface Point {
  x: number
  y: number
}
export interface Placed extends Point {
  scale: number
}
interface Size {
  width: number
  height: number
}

export const AT_REST: Placed = { x: 0, y: 0, scale: 1 }
export const DOUBLE_TAP_MS = 260
/** Pulled down this far, the picture goes back to the chat. */
export const LEAVE_PX = 110
const MOST = 5
const SLOP_PX = 8
const FLICK_PX_PER_MS = 0.35

/** What a finger that has moved this far is doing to a picture shown whole. */
export function dragAim(by: Point): 'none' | 'turn' | 'drop' {
  if (Math.hypot(by.x, by.y) < SLOP_PX) return 'none'
  return Math.abs(by.x) > Math.abs(by.y) ? 'turn' : 'drop'
}

/** Which way a swipe turns: to the next picture, the one before, or not at all. */
export function turnBy(by: number, speed: number, width: number): -1 | 0 | 1 {
  if (speed < -FLICK_PX_PER_MS && by < 0) return 1
  if (speed > FLICK_PX_PER_MS && by > 0) return -1
  if (Math.abs(speed) > FLICK_PX_PER_MS) return 0
  return by < -width / 2 ? 1 : by > width / 2 ? -1 : 0
}

/** Grows the picture to `scale` while what is under `point` stays under it. */
export function zoomAt(from: Placed, point: Point, scale: number): Placed {
  const by = scale / from.scale
  return { scale, x: point.x - (point.x - from.x) * by, y: point.y - (point.y - from.y) * by }
}

/** Two fingers moved from `start` to `now`: the picture follows the point between them. */
export function pinched(from: Placed, start: [Point, Point], now: [Point, Point]): Placed {
  const apart = ([a, b]: [Point, Point]): number => Math.hypot(a.x - b.x, a.y - b.y) || 1
  const middle = ([a, b]: [Point, Point]): Point => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 })
  const scale = Math.min(MOST * 1.2, Math.max(0.6, (from.scale * apart(now)) / apart(start)))
  const grown = zoomAt(from, middle(start), scale)
  const [was, is] = [middle(start), middle(now)]
  return { scale, x: grown.x + is.x - was.x, y: grown.y + is.y - was.y }
}

/** Keeps the picture's edges at the screen's, giving `slack` pixels past them. */
export function clampPan(at: Placed, picture: Size, screen: Size, slack = 0): Placed {
  const reach = (size: number, room: number): number =>
    Math.max(0, (size * at.scale - room) / 2) + (at.scale > 1 ? slack : 0)
  const x = reach(picture.width, screen.width)
  const y = reach(picture.height, screen.height)
  return {
    scale: at.scale,
    x: Math.min(x, Math.max(-x, at.x)) || 0,
    y: Math.min(y, Math.max(-y, at.y)) || 0,
  }
}

/** Where the picture comes to rest once the fingers are gone. */
export function settleZoom(at: Placed, picture: Size, screen: Size): Placed {
  if (at.scale <= 1.02) return AT_REST
  const scale = Math.min(MOST, at.scale)
  return clampPan(scale === at.scale ? at : zoomAt(at, { x: 0, y: 0 }, scale), picture, screen)
}
