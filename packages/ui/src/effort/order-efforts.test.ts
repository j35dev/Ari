import { describe, expect, it } from 'vitest'
import { orderEfforts } from './order-efforts'

const named = (...ids: string[]) => ids.map((id) => ({ id, label: id }))
const ids = (levels: { id: string }[]) => levels.map((level) => level.id)

describe('orderEfforts', () => {
  it('puts familiar names lowest first, whatever order they were sent in', () => {
    expect(ids(orderEfforts(named('max', 'high', 'medium', 'xhigh', 'low')))).toEqual([
      'low',
      'medium',
      'high',
      'xhigh',
      'max',
    ])
  })

  it('recognises a level by its label when the id is opaque', () => {
    const levels = [
      { id: 'opt-a', label: 'X-High' },
      { id: 'opt-b', label: 'Low' },
    ]
    expect(ids(orderEfforts(levels))).toEqual(['opt-b', 'opt-a'])
  })

  it("keeps an agent's own vocabulary in the order it was given", () => {
    expect(ids(orderEfforts(named('think', 'high', 'low')))).toEqual(['think', 'high', 'low'])
  })
})
