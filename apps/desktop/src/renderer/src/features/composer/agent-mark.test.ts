import { describe, expect, it } from 'vitest'
import { driverLabel, kindFromGroup } from './agent-mark'

describe('driverLabel', () => {
  it('title-cases known kinds and keeps unknown ids', () => {
    expect(driverLabel('claude')).toBe('Claude')
    expect(driverLabel('ari-core')).toBe('Ari Core')
    expect(driverLabel('mystery')).toBe('mystery')
  })
})

describe('kindFromGroup', () => {
  it('round-trips picker group labels', () => {
    expect(kindFromGroup('Ari Core')).toBe('ari-core')
    expect(kindFromGroup('claude')).toBe('claude')
  })
})
