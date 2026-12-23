import { expect, it } from 'vitest'
import { dayLabel, elapsed, groupByDay, shortAge } from './days'

const now = new Date(2026, 11, 23, 9, 0).getTime()
const hours = (count: number): number => now - count * 3_600_000

it('names days the way people do', () => {
  expect(dayLabel(hours(1), now)).toBe('Today')
  // Nine hours ago is last midnight; ten is yesterday, however recent it is.
  expect(dayLabel(hours(10), now)).toBe('Yesterday')
  expect(dayLabel(hours(24 * 3), now)).toBe(
    new Date(hours(24 * 3)).toLocaleDateString([], { weekday: 'long' }),
  )
  expect(dayLabel(hours(24 * 8), now)).toBe('Earlier')
})

it('splits a sorted list where the day changes', () => {
  const groups = groupByDay([hours(1), hours(2), hours(12), hours(400)], (at) => at, now)
  expect(groups.map((group) => [group.label, group.rows.length])).toEqual([
    ['Today', 2],
    ['Yesterday', 1],
    ['Earlier', 1],
  ])
})

it('keeps ages and clocks short', () => {
  expect([shortAge(now, now), shortAge(hours(2), now), shortAge(hours(49), now)]).toEqual([
    'now',
    '2h',
    '2d',
  ])
  expect(elapsed(now - 42_000, now)).toBe('0:42')
  expect(elapsed(now - 3_729_000, now)).toBe('1:02:09')
})
