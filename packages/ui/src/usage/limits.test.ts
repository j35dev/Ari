import { describe, expect, it } from 'vitest'
import { groupResets, headlineLimit, limitName, resetDeadline, resetTime, timeLeft } from './limits'

const DAY = 864e5
const window = (label: string, usedPercent: number) => ({ label, usedPercent, resetsAt: null })

describe('usage limit words', () => {
  it.each([
    ['5h', '5-hour limit', null, '5-hour reset', '5h'],
    ['Weekly', 'Weekly limit', null, 'Weekly reset', 'Week'],
    ['Weekly · Opus', 'Weekly limit', 'Opus', 'Weekly reset', 'Opus'],
    ['Monthly', 'Monthly limit', null, 'Monthly reset', 'Month'],
    ['Anthropic 7d', 'Weekly limit', 'Anthropic', 'Weekly reset', 'Week'],
    ['Codex 5h', '5-hour limit', 'Codex', '5-hour reset', '5h'],
    ['30m', '30-minute limit', null, '30-minute reset', '30m'],
    ['Allowance', 'Allowance', null, 'Reset', ''],
  ])('names %s', (label, title, scope, reset, short) => {
    expect(limitName(label)).toEqual({ title, scope, reset, short })
  })

  it('leads with the 5-hour limit until a longer one is nearly used up', () => {
    expect(headlineLimit([window('Weekly', 60), window('5h', 10)])?.label).toBe('5h')
    expect(headlineLimit([window('5h', 10), window('Weekly', 80)])?.label).toBe('Weekly')
    expect(headlineLimit([window('5h', 90), window('Weekly', 80)])?.label).toBe('5h')
    expect(headlineLimit([])).toBeUndefined()
  })

  it('writes time left in at most two units', () => {
    expect([30e3, 59 * 60e3, 60 * 60e3, 134 * 60e3, DAY, 4.25 * DAY].map(timeLeft)).toEqual([
      '1m',
      '59m',
      '1h',
      '2h 14m',
      '1d',
      '4d 6h',
    ])
  })

  it('says when a limit comes back, whatever the provider reported', () => {
    const now = new Date(2026, 11, 23, 12).getTime()
    expect(resetTime({ resetsAt: now + 2 * DAY }, now).left).toBe('in 2d')
    expect(resetTime({ resetsAt: now - 1 }, now)).toEqual({ when: 'due now', left: null })
    expect(resetTime({ resetsAt: null, resetText: 'Dec 25 at 3pm (Europe/Lisbon)' }, now)).toEqual({
      when: 'Dec 25 at 3pm',
      left: null,
    })
    expect(resetTime({ resetsAt: null }, now).when).toBe('time not reported')
  })

  it('says the date and time a saved reset expires', () => {
    const now = new Date(2026, 11, 23, 12).getTime()
    const at = (day: number) => resetDeadline(new Date(2026, 11, day, 15, 5).getTime(), now)
    expect(at(23)?.text).toMatch(/^Expires today, .*05/)
    expect(at(24)?.text).toMatch(/^Expires tomorrow, .*05/)
    expect(at(26)?.text).toMatch(/^Expires .*26.*05/)
    expect(at(31)?.text).toMatch(/^Expires .*31.*05/)
    expect([at(24)?.soon, at(26)?.soon]).toEqual([true, false])
    expect(resetDeadline(now, now)).toBeNull()
    expect(resetDeadline(null, now)).toBeNull()
  })

  it('groups saved resets by kind and expiry, the next one first', () => {
    expect(
      groupResets(
        [
          { expiresAt: 5, kind: 'session' },
          { expiresAt: 9, kind: 'weekly', next: true },
          { expiresAt: 5, kind: 'session' },
          { expiresAt: 5, kind: 'weekly' },
        ],
        5,
      ),
    ).toEqual([
      { expiresAt: 9, kind: 'weekly', next: true, count: 1 },
      { expiresAt: 5, kind: 'session', count: 2 },
      { expiresAt: 5, kind: 'weekly', count: 1 },
      { expiresAt: null, count: 1 },
    ])
    expect(groupResets(undefined, 2, 7)).toEqual([{ expiresAt: 7, count: 2 }])
  })
})
