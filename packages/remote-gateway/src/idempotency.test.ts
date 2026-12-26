import { describe, expect, it } from 'vitest'
import { IdempotencyStore } from './idempotency'

const COMMAND = { op: 'session.prompt', sessionId: 'sess_1', text: 'hello' }

describe('idempotency store', () => {
  it('pins unresolved claims through expiry and refuses admission rather than evicting them', () => {
    let now = 1000
    const store = new IdempotencyStore({ maxEntries: 2, ttlMs: 1, now: () => now })
    store.begin('pending-a', COMMAND)
    store.begin('pending-b', COMMAND)
    now += 10000
    expect(store.prune()).toBe(0)
    expect(store.begin('new', COMMAND)).toEqual({ outcome: 'capacity' })
    expect(store.begin('pending-a', COMMAND)).toEqual({ outcome: 'in_flight' })
    store.complete('pending-b', { accepted: true })
    expect(store.begin('new', COMMAND)).toEqual({ outcome: 'fresh' })
    expect(store.lookup('pending-a')).toBeDefined()
  })

  it.each([
    'broken',
    '{}',
    '[null]',
    '[["key", {}]]',
    JSON.stringify([
      ['key', { fingerprint: 'a'.repeat(64), at: 1 }],
      ['key', { fingerprint: 'a'.repeat(64), at: 1 }],
    ]),
  ])('refuses corrupt history instead of forgetting executed work: %s', (json) => {
    expect(() => IdempotencyStore.fromJSON(json)).toThrow()
  })

  it('validates restored outcomes rather than replaying damaged payloads', () => {
    const store = new IdempotencyStore()
    store.begin('key', COMMAND)
    store.complete('key', 'damaged')
    expect(() =>
      IdempotencyStore.fromJSON(
        store.toJSON(),
        (value): value is number => typeof value === 'number',
      ),
    ).toThrow('outcome')
  })

  it('ignores key order when fingerprinting the payload', () => {
    const store = new IdempotencyStore()
    store.begin('key-1', { op: 'a', sessionId: 's', text: 't' })
    expect(store.begin('key-1', { text: 't', sessionId: 's', op: 'a' })).not.toEqual({
      outcome: 'conflict',
    })
  })

  it('records a failure so a retry does not silently succeed later', () => {
    const store = new IdempotencyStore()
    store.begin('key-1', COMMAND)
    store.fail('key-1')
    expect(store.begin('key-1', COMMAND)).toEqual({ outcome: 'replay', result: undefined })
  })

  it('survives a round trip through its serialized form', () => {
    // Records outlive a desktop restart, so a client retrying after a crash
    // still gets the original outcome rather than a second execution.
    const store = new IdempotencyStore()
    store.begin('key-1', COMMAND)
    store.complete('key-1', { accepted: true, commandId: 'cmd_1' })
    const restored = IdempotencyStore.fromJSON(store.toJSON())
    expect(restored.begin('key-1', COMMAND)).toEqual({
      outcome: 'replay',
      result: { accepted: true, commandId: 'cmd_1' },
    })
  })

  it('bounds how much it remembers', () => {
    const store = new IdempotencyStore({ maxEntries: 2 })
    store.begin('a', { ...COMMAND, text: 'a' })
    store.complete('a', { accepted: true })
    store.begin('b', { ...COMMAND, text: 'b' })
    store.complete('b', { accepted: true })
    store.begin('c', { ...COMMAND, text: 'c' })
    store.complete('c', { accepted: true })
    expect(store.size).toBe(2)
    expect(store.lookup('a')).toBeUndefined()
  })
})
