import { beforeEach, describe, expect, it } from 'vitest'
import { loadLastPick, saveLastPick } from './last-pick'

describe('last pick', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  it('round-trips through storage', () => {
    saveLastPick({ driverKind: 'claude', modelId: 'opus', effort: 'xhigh' })
    expect(loadLastPick()).toEqual({ driverKind: 'claude', modelId: 'opus', effort: 'xhigh' })
  })

  it('ignores a missing, corrupt or unknown-agent entry', () => {
    expect(loadLastPick()).toBeNull()
    localStorage.setItem('ari.composer.last-pick', '{not json')
    expect(loadLastPick()).toBeNull()
    localStorage.setItem('ari.composer.last-pick', JSON.stringify({ driverKind: 'gone' }))
    expect(loadLastPick()).toBeNull()
  })
})
