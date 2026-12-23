// @vitest-environment node
import { expect, it } from 'vitest'
import { paceFor } from './voice-phonon'

it('turns a speed into the setting the voice was measured with', () => {
  expect(paceFor(1)).toBe(0)
  expect(paceFor(1.13)).toBe(-0.15)
  expect(paceFor(0.95)).toBe(0.15)
  expect(paceFor(1.155)).toBeCloseTo(-0.225)
  expect(paceFor(0.5)).toBe(0.6)
  expect(paceFor(2)).toBe(-0.6)
  for (let speed = 0.8; speed < 1.3; speed += 0.05)
    expect(paceFor(speed)).toBeGreaterThanOrEqual(paceFor(speed + 0.05))
})
