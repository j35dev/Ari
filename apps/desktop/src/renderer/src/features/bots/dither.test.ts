import { expect, it } from 'vitest'
import { ditherThreshold } from './dither'

it('spreads thresholds evenly across an 8x8 tile and repeats', () => {
  const seen = new Set<number>()
  for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) seen.add(ditherThreshold(x, y))
  expect(seen.size).toBe(64)
  expect(Math.min(...seen)).toBeGreaterThan(0)
  expect(Math.max(...seen)).toBeLessThan(1)
  expect(ditherThreshold(9, 10)).toBe(ditherThreshold(1, 2))
})
